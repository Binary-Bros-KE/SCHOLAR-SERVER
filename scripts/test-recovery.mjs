import { spawn } from "node:child_process";
const child = spawn(
  process.execPath,
  [
    "--test",
    "--test-concurrency=1",
    "integration/web-finance.test.js",
    "integration/web-operations.test.js",
    "integration/web-platform.test.js",
    "integration/platform-billing.test.js",
    "integration/account-security.test.js",
  ],
  {
    stdio: "inherit",
    windowsHide: true,
    env: { ...process.env, SCHOLAR_RECOVERY_E2E: "1" },
  },
);
child.on("error", () => {
  console.error("Recovery test process could not start");
  process.exitCode = 1;
});
child.on("exit", (code) => (process.exitCode = code ?? 1));
