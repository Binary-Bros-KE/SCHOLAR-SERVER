import { readFileSync, existsSync } from "node:fs";
export function readSecret(name, env = process.env) {
  if (env[name] && env[`${name}_FILE`])
    throw new Error(`SET_ONLY_ONE_${name}_SOURCE`);
  return env[`${name}_FILE`]
    ? readFileSync(env[`${name}_FILE`], "utf8").trim()
    : env[name];
}
export function serverConfig(env = process.env) {
  const port = Number(env.PORT || 3000),
    production = env.NODE_ENV === "production";
  if (!Number.isInteger(port) || port < 1 || port > 65535)
    throw new Error("INVALID_SERVER_PORT");
  const databaseUrl = readSecret("DATABASE_URL", env),
    keyFile = env.OFFLINE_SIGNING_KEY_FILE,
    webOnly = env.SCHOLAR_WEB_ONLY === "true";
  const webOrigin = env.WEB_ORIGIN || "http://127.0.0.1:5173";
  const adminOrigin = env.ADMIN_ORIGIN || "http://127.0.0.1:5174";
  let parsedAdmin;
  try {
    parsedAdmin = new URL(adminOrigin);
  } catch {
    throw new Error("INVALID_ADMIN_ORIGIN");
  }
  if (
    parsedAdmin.origin !== adminOrigin ||
    parsedAdmin.username ||
    parsedAdmin.password ||
    !["http:", "https:"].includes(parsedAdmin.protocol)
  )
    throw new Error("INVALID_ADMIN_ORIGIN");
  let parsedOrigin;
  try {
    parsedOrigin = new URL(webOrigin);
  } catch {
    throw new Error("INVALID_WEB_ORIGIN");
  }
  if (
    parsedOrigin.origin !== webOrigin ||
    parsedOrigin.username ||
    parsedOrigin.password ||
    !["http:", "https:"].includes(parsedOrigin.protocol)
  )
    throw new Error("INVALID_WEB_ORIGIN");
  if (
    production &&
    webOnly &&
    (!env.WEB_ORIGIN || parsedOrigin.protocol !== "https:")
  )
    throw new Error("PRODUCTION_HTTPS_WEB_ORIGIN_REQUIRED");
  if (production && webOnly && !databaseUrl)
    throw new Error("PRODUCTION_DATABASE_REQUIRED");
  if (
    production &&
    webOnly &&
    (!env.ADMIN_ORIGIN ||
      parsedAdmin.protocol !== "https:" ||
      adminOrigin === webOrigin)
  )
    throw new Error("PRODUCTION_DISTINCT_HTTPS_ADMIN_ORIGIN_REQUIRED");
  if (
    production &&
    !webOnly &&
    (!databaseUrl || !keyFile || !existsSync(keyFile))
  )
    throw new Error("PRODUCTION_DATABASE_AND_EXISTING_SIGNING_KEY_REQUIRED");
  return {
    host: env.HOST || "127.0.0.1",
    port,
    databaseUrl,
    keyFile,
    production,
    trustProxy: env.TRUST_PROXY === "true",
    webOnly,
    webOrigin,
    adminOrigin,
  };
}
