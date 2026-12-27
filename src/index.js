import { createApp } from "./app.js";
import { fileStore } from "./file-store.js";
import { loadPushKeys } from "./push.js";
import { createPool, migrate } from "./database.js";
import { createService } from "./service.js";
import { loadOfflineSigner } from "./offline-signer.js";
import { fileURLToPath } from "node:url";
import { serverConfig } from "./config.js";
import { loadDatabaseAccountKey } from "./account-crypto.js";

const config = serverConfig();
const { host, port } = config;
const pool = config.databaseUrl ? createPool(config.databaseUrl) : undefined;
if (pool) {
  try {
    await migrate(pool);
  } catch {
    console.error(
      "PostgreSQL migration/startup failed; verify configuration and schema history",
    );
    await pool.end();
    process.exit(1);
  }
}
const offlineSigner =
  pool && !config.webOnly
    ? loadOfflineSigner(
        config.keyFile ||
          fileURLToPath(
            new URL("../data/offline-signing-key.pem", import.meta.url),
          ),
      )
    : undefined;
const service = pool
  ? createService(pool, {
      offlineSigner,
      securityKey: await loadDatabaseAccountKey(
        pool,
        process.env.ACCOUNT_SECURITY_KEY_FILE ||
          fileURLToPath(
            new URL("../data/account-security.key", import.meta.url),
          ),
        { production: config.production },
      ),
      production: config.production,
      files: fileStore(),
      push: loadPushKeys({ production: config.production }),
    })
    : undefined;
const server = createApp({
  service,
  trustProxy: config.trustProxy,
  webOnly: config.webOnly,
  webOrigin: config.webOrigin,
  adminOrigin: config.adminOrigin,
  secureCookies: config.production,
  tenantBaseDomain: process.env.TENANT_BASE_DOMAIN || "scholarmanagement.app",
});
// Sends applicant emails (acknowledgements, rejections) in the background.
service?.applicationMailer.start();
// Pushes new in-app notifications to the devices people turned notifications on for.
service?.pushSender.start();
server.listen(port, host, () =>
  console.log(`Scholar server: http://${host}:${port}/health`),
);
server.on("error", (error) => {
  console.error("Scholar server failed to listen", { code: error.code });
  void pool?.end();
  process.exitCode = 1;
});
let shuttingDown = false;
for (const signal of ["SIGTERM", "SIGINT"]) {
  process.on(signal, () => {
    if (shuttingDown) return;
    shuttingDown = true;
    const deadline = setTimeout(() => {
      server.closeAllConnections();
    }, 10000);
    deadline.unref();
    service?.applicationMailer.stop();
    service?.pushSender.stop();
    server.close(() => {
      clearTimeout(deadline);
      void pool?.end();
    });
    server.closeIdleConnections();
  });
}
