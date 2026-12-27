import { createServer } from "node:http";
import { ApiError, fail } from "./errors.js";
import { isIP } from "node:net";
import { createWebRoutes } from "./web-routes.js";

function readBody(request, maxBytes = 32768) {
  if (
    !/^application\/json(?:\s*;.*)?$/i.test(
      request.headers["content-type"] || "",
    )
  )
    fail(415, "JSON_REQUIRED");
  return new Promise((resolve, reject) => {
    let bytes = 0;
    let chunks = [];
    let rejected = false;
    request.on("data", (chunk) => {
      bytes += chunk.length;
      if (bytes > maxBytes) {
        if (!rejected) reject(new ApiError(413, "BODY_TOO_LARGE"));
        rejected = true;
        chunks = [];
      } else if (!rejected) chunks.push(chunk);
    });
    request.on("end", () => {
      if (rejected) return;
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")));
      } catch {
        reject(new ApiError(400, "INVALID_JSON"));
      }
    });
    request.on("error", reject);
    request.on("aborted", () => reject(new ApiError(400, "REQUEST_ABORTED")));
  });
}

export function createApp({
  service,
  authLimit = 20,
  logger = console,
  trustProxy = false,
  webOrigin = "http://127.0.0.1:5173",
  adminOrigin = webOrigin,
  secureCookies = false,
  webOnly = false,
  tenantBaseDomain = "scholarmanagement.app",
} = {}) {
  const buckets = new Map();
  function limitAuth(address) {
    const now = Date.now();
    for (const [key, bucket] of buckets)
      if (bucket.until <= now) buckets.delete(key);
    let bucket = buckets.get(address);
    if (!bucket) {
      if (buckets.size >= 10_000) fail(429, "RATE_LIMITED");
      bucket = { count: 0, until: now + 60_000 };
      buckets.set(address, bucket);
    }
    if (++bucket.count > authLimit) fail(429, "RATE_LIMITED");
  }
  const webRoutes = createWebRoutes({
    service,
    origin: webOrigin,
    trustProxy,
    tenantBaseDomain,
    secureCookies,
    readBody,
    limitAuth: (request) => {
      const forwarded = String(request.headers["x-forwarded-for"] || "")
        .split(",")
        .at(-1)
        .trim();
      limitAuth(
        trustProxy && isIP(forwarded)
          ? forwarded
          : request.socket.remoteAddress,
      );
    },
  });
  const adminRoutes = createWebRoutes({
    service,
    origin: adminOrigin,
    secureCookies,
    readBody,
    surface: "platform",
    limitAuth: (request) => limitAuth(request.socket.remoteAddress),
  });
  // The frontends are hosted separately and call this API directly, so the browser
  // needs CORS approval. Only the configured app origins (and school subdomains) get it;
  // the per-route origin checks still decide whether a request is allowed.
  function corsOrigin(origin, path) {
    if (!origin) return null;
    if (path.startsWith("/admin/")) return origin === adminOrigin ? origin : null;
    if (!path.startsWith("/web/")) return null;
    if (origin === webOrigin) return origin;
    try {
      const page = new URL(origin),
        configured = new URL(webOrigin);
      if (page.origin !== origin) return null;
      if (
        !secureCookies &&
        page.protocol === "http:" &&
        page.port === configured.port &&
        page.hostname.endsWith(".localhost")
      )
        return origin;
      if (
        page.protocol === "https:" &&
        page.port === "" &&
        page.hostname.endsWith("." + tenantBaseDomain)
      )
        return origin;
    } catch {}
    return null;
  }
  const server = createServer(async (request, response) => {
    response.setHeader("Content-Type", "application/json; charset=utf-8");
    response.setHeader("Cache-Control", "no-store");
    response.setHeader("X-Content-Type-Options", "nosniff");
    function send(status, body) {
      response.writeHead(status);
      response.end(body === undefined ? undefined : JSON.stringify(body));
    }
    try {
      const url = new URL(request.url, "http://localhost");
      const path = url.pathname;
      const method = request.method;
      const allowed = corsOrigin(request.headers.origin, path);
      response.setHeader("Vary", "Origin");
      if (allowed) {
        response.setHeader("Access-Control-Allow-Origin", allowed);
        response.setHeader("Access-Control-Allow-Credentials", "true");
      }
      if (method === "OPTIONS") {
        if (!allowed) fail(403, "ORIGIN_FORBIDDEN");
        response.setHeader("Access-Control-Allow-Methods", "GET, POST");
        response.setHeader(
          "Access-Control-Allow-Headers",
          "Accept, Content-Type, X-Scholar-CSRF",
        );
        response.setHeader("Access-Control-Max-Age", "600");
        send(204);
        return;
      }
      if (await webRoutes(request, response, url, send)) return;
      if (await adminRoutes(request, response, url, send)) return;
      if (webOnly && !["/health", "/ready"].includes(path))
        fail(404, "NOT_FOUND");
      if (method === "GET" && path === "/health") {
        send(200, {
          service: "scholar-server",
          status: "ok",
          database: service ? "configured" : "not-configured",
        });
        return;
      }
      if (method === "GET" && path === "/ready") {
        if (!service) fail(503, "DATABASE_NOT_CONFIGURED");
        try {
          await service.ready();
        } catch {
          fail(503, "DATABASE_UNAVAILABLE");
        }
        send(200, { status: "ready" });
        return;
      }
      if (
        method === "POST" &&
        ["/v1/auth/login", "/v1/auth/recover"].includes(path)
      ) {
        if (!service) fail(503, "DATABASE_NOT_CONFIGURED");
        const forwarded = String(request.headers["x-forwarded-for"] || "")
          .split(",")
          .at(-1)
          .trim();
        limitAuth(
          trustProxy && isIP(forwarded)
            ? forwarded
            : request.socket.remoteAddress,
        );
        const input = await readBody(request);
        send(
          200,
          await (path.endsWith("login")
            ? service.login(input)
            : service.recoverPassword(input)),
        );
        return;
      }
      const schoolRoute = path.match(/^\/v1\/schools\/([^/]+)(?:\/(.*))?$/);
      if (
        path !== "/v1/me" &&
        path !== "/v1/me/workspaces" &&
        path !== "/v1/auth/recovery-token" &&
        path !== "/v1/auth/logout" &&
        !schoolRoute
      )
        fail(404, "NOT_FOUND");
      if (!service) fail(503, "DATABASE_NOT_CONFIGURED");
      const match = /^Bearer ([A-Za-z0-9_-]{43})$/.exec(
        request.headers.authorization || "",
      );
      if (!match) fail(401, "UNAUTHORIZED");
      const accessToken = match[1];
      if (method === "GET" && path === "/v1/me/workspaces") {
        send(200, await service.workspaces(accessToken));
        return;
      }
      if (method === "POST" && path === "/v1/auth/recovery-token") {
        const input = await readBody(request);
        send(200, await service.issueRecovery(accessToken, input.email));
        return;
      }
      if (method === "GET" && path === "/v1/me") {
        send(200, await service.me(accessToken));
        return;
      }
      if (method === "POST" && path === "/v1/auth/logout") {
        await service.logout(accessToken);
        send(204);
        return;
      }
      if (schoolRoute) {
        const [, schoolId, resource = ""] = schoolRoute;
        const deviceId = request.headers["x-scholar-device-id"];
        const deviceToken = request.headers["x-scholar-device-token"];
        const accessContext = {
          workspace: request.headers["x-scholar-workspace"],
          deviceId,
          deviceToken,
        };
        if (method === "GET" && resource === "admissions/directory") {
          send(
            200,
            await service.admissionDirectory(
              accessToken,
              schoolId,
              accessContext,
              {
                after: url.searchParams.get("after"),
                revision: url.searchParams.get("revision"),
              },
            ),
          );
          return;
        }
        if (method === "GET" && /^admissions\/duplicates\//.test(resource)) {
          send(
            200,
            await service.admissionDuplicates(
              accessToken,
              schoolId,
              accessContext,
              resource.slice("admissions/duplicates/".length),
            ),
          );
          return;
        }
        if (method === "POST" && resource === "admissions/commands") {
          send(
            200,
            await service.admissionCommand(
              accessToken,
              schoolId,
              accessContext,
              await readBody(request, 131072),
            ),
          );
          return;
        }
        if (method === "GET" && resource === "academics/catalog") {
          send(
            200,
            await service.academicCatalog(
              accessToken,
              schoolId,
              accessContext,
              {
                after: url.searchParams.get("after") ?? null,
                ...(url.searchParams.has("revision")
                  ? { revision: url.searchParams.get("revision") }
                  : {}),
              },
            ),
          );
          return;
        }
        if (method === "POST" && resource === "academics/commands") {
          send(
            200,
            await service.academicCommand(
              accessToken,
              schoolId,
              accessContext,
              await readBody(request, 1048576),
            ),
          );
          return;
        }
        if (method === "GET" && resource === "people") {
          send(
            200,
            await service.peopleDirectory(
              accessToken,
              schoolId,
              accessContext,
              {
                search: url.searchParams.get("search") ?? "",
                after: url.searchParams.get("after") ?? null,
              },
            ),
          );
          return;
        }
        if (method === "GET" && resource === "people/accounts") {
          send(200, {
            accounts: await service.peopleAccounts(
              accessToken,
              schoolId,
              accessContext,
              url.searchParams.get("search") ?? "",
            ),
          });
          return;
        }
        if (method === "GET" && /^people\/employees\/[^/]+$/.test(resource)) {
          send(
            200,
            await service.peopleEmployee(
              accessToken,
              schoolId,
              accessContext,
              resource.split("/")[2],
            ),
          );
          return;
        }
        if (method === "POST" && resource === "people/commands") {
          send(
            200,
            await service.peopleCommand(
              accessToken,
              schoolId,
              accessContext,
              await readBody(request),
            ),
          );
          return;
        }
        if (method === "PUT" && /^workspace-members\/[^/]+$/.test(resource)) {
          send(
            200,
            await service.assignWorkspace(
              accessToken,
              schoolId,
              resource.split("/")[1],
              await readBody(request),
              accessContext,
            ),
          );
          return;
        }
        const workspaceRoute =
          /^workspaces\/(admin|tutor|student)\/(device|snapshot)$/.exec(
            resource,
          );
        if (method === "POST" && workspaceRoute) {
          const input = await readBody(request);
          send(
            200,
            workspaceRoute[2] === "device"
              ? await service.workspaceDevice(
                  accessToken,
                  schoolId,
                  workspaceRoute[1],
                  input,
                )
              : await service.workspaceSnapshot(
                  accessToken,
                  schoolId,
                  workspaceRoute[1],
                  deviceId,
                  deviceToken,
                  input,
                ),
          );
          return;
        }
        if (method === "POST" && resource === "offline-grant") {
          send(
            200,
            await service.offlineGrant(
              accessToken,
              schoolId,
              deviceId,
              deviceToken,
            ),
          );
          return;
        }
        if (method === "POST" && resource === "sync/push") {
          send(
            200,
            await service.syncPush(
              accessToken,
              schoolId,
              deviceId,
              deviceToken,
              await readBody(request),
            ),
          );
          return;
        }
        if (method === "GET" && resource === "sync/pull") {
          send(
            200,
            await service.syncPull(
              accessToken,
              schoolId,
              deviceId,
              deviceToken,
              url.searchParams.get("after") ?? "0",
              Number(url.searchParams.get("limit") ?? 100),
            ),
          );
          return;
        }
        if (
          method === "POST" &&
          /^devices\/[^/]+\/credential$/.test(resource)
        ) {
          send(
            200,
            await service.rotateDevice(
              accessToken,
              schoolId,
              resource.split("/")[1],
            ),
          );
          return;
        }
        if (method === "GET" && !resource) {
          send(200, await service.getSchool(accessToken, schoolId));
          return;
        }
        if (method === "GET" && resource === "members") {
          send(200, {
            members: await service.listMembers(accessToken, schoolId),
          });
          return;
        }
        if (method === "PATCH" && /^members\/[^/]+$/.test(resource)) {
          send(
            200,
            await service.changeMember(
              accessToken,
              schoolId,
              resource.split("/")[1],
              await readBody(request),
            ),
          );
          return;
        }
        if (method === "POST" && resource === "devices") {
          send(
            201,
            await service.registerDevice(
              accessToken,
              schoolId,
              await readBody(request),
            ),
          );
          return;
        }
        if (method === "GET" && resource === "devices") {
          send(200, {
            devices: await service.listDevices(accessToken, schoolId),
          });
          return;
        }
        if (method === "DELETE" && /^devices\/[^/]+$/.test(resource)) {
          await service.revokeDevice(
            accessToken,
            schoolId,
            resource.split("/")[1],
          );
          send(204);
          return;
        }
        if (method === "GET" && resource === "device") {
          send(
            200,
            await service.checkDevice(
              accessToken,
              schoolId,
              request.headers["x-scholar-device-id"],
              request.headers["x-scholar-device-token"],
            ),
          );
          return;
        }
        if (method === "GET" && resource === "audit") {
          send(200, {
            events: await service.listAudit(
              accessToken,
              schoolId,
              url.searchParams.get("after") ?? "0",
            ),
          });
          return;
        }
      }
      fail(404, "NOT_FOUND");
    } catch (error) {
      if (response.destroyed) return;
      if (error instanceof ApiError) {
        if (error.status === 429) response.setHeader("Retry-After", "60");
        if (error.status === 413) response.setHeader("Connection", "close");
        send(error.status, { error: error.code });
      } else if (error.code === "23505") send(409, { error: "CONFLICT" });
      else if (error.code === "40P01" || error.code === "40001")
        send(409, { error: "RETRY_TRANSACTION" });
      else {
        logger.error("Scholar API request failed", {
          code: error.code || "INTERNAL",
        });
        send(500, { error: "INTERNAL_ERROR" });
      }
    }
  });
  server.requestTimeout = 15_000;
  server.headersTimeout = 10_000;
  server.maxHeadersCount = 50;
  return server;
}
