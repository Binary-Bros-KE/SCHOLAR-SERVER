import { fail } from "./errors.js";
import { tenantSlug } from "./tenants.js";
export function tenantRequestOrigin(
  request,
  origin,
  baseDomain,
  secureCookies,
  trustProxy = false,
) {
  const supplied = request.headers.origin;
  let candidate = supplied;
  const loopback = ["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(
    request.socket?.remoteAddress,
  );
  const forwarded =
    trustProxy || (!secureCookies && loopback)
      ? request.headers["x-scholar-tenant-host"]
      : null;
  // Trusted proxies overwrite this from Host, including on GETs without a Referer.
  if (
    typeof forwarded === "string" &&
    !forwarded.includes(",") &&
    !/[\s/@\\]/.test(forwarded)
  ) {
    let host;
    try {
      host = new URL((secureCookies ? "https://" : "http://") + forwarded);
    } catch {
      fail(403, "ORIGIN_FORBIDDEN");
    }
    if (
      host.hostname.endsWith(".localhost") ||
      host.hostname.endsWith("." + baseDomain)
    )
      candidate = host.origin;
  }
  if (!candidate && request.headers.referer) {
    try {
      candidate = new URL(request.headers.referer).origin;
    } catch {}
  }
  const fromHost = !candidate;
  if (!candidate) {
    try {
      candidate = new URL(
        (secureCookies ? "https://" : "http://") + request.headers.host,
      ).origin;
    } catch {}
  }
  if (!candidate || candidate === origin) return { origin, slug: null };
  let parsed;
  try {
    parsed = new URL(candidate);
  } catch {
    fail(403, "ORIGIN_FORBIDDEN");
  }
  const configured = new URL(origin);
  const suffix =
    !secureCookies &&
    parsed.protocol === "http:" &&
    parsed.port === configured.port &&
    parsed.hostname.endsWith(".localhost")
      ? ".localhost"
      : parsed.protocol === "https:" && parsed.port === ""
        ? "." + baseDomain
        : null;
  if (suffix && parsed.hostname.endsWith(suffix)) {
    const slug = parsed.hostname.slice(0, -suffix.length);
    try {
      tenantSlug(slug);
    } catch {
      // Only the API's own Host (e.g. api.<domain>, a reserved name) with no Origin or Referer:
      // a direct read, such as Android fetching an app manifest, so no tenant applies.
      if (fromHost) return { origin, slug: null };
      fail(403, "ORIGIN_FORBIDDEN");
    }
    return { origin: parsed.origin, slug };
  }
  // No-Origin direct API reads remain compatible with internal/local clients.
  if (!supplied && !request.headers.referer) return { origin, slug: null };
  fail(403, "ORIGIN_FORBIDDEN");
}
