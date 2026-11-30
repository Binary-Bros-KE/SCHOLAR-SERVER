# Infrastructure

VPS deployment comes after local persistence and authenticated sync are verified. Planned: PostgreSQL, Node.js service, HTTPS reverse proxy, database backups with restore drills, secret management, monitoring, and desktop release distribution.

`nginx-tenant.conf.example` is the reference reverse proxy for tenant subdomains. It overwrites `X-Scholar-Tenant-Host` from the request Host and replaces `X-Forwarded-For`; the API trusts those headers only with `TRUST_PROXY=true`, so the API port must be reachable from the proxy alone.

Phase 3 supplies `compose.postgres.yml` for an optional local PostgreSQL 17 container. Copy `.env.example` to `.env`, set a random password, and run `docker compose --env-file infra/.env -f infra/compose.postgres.yml up -d` from the repository root. Configure `apps/server/.env` to match. PostgreSQL binds to localhost and uses a persistent named volume. No VPS services have been deployed. See `docs/PHASE-3.md` for server setup.
