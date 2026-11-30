import { timingSafeEqual } from "node:crypto";
import { fail } from "./errors.js";
import { webContext } from "./web-context.js";
import { tenantRequestOrigin } from "./tenant-origin.js";
const tokenPattern = /^[A-Za-z0-9_-]{43}$/;
export function createWebRoutes({
  service,
  origin,
  secureCookies,
  readBody,
  limitAuth,
  surface = "tenant",
  tenantBaseDomain = "scholarmanagement.app",
  trustProxy = false,
}) {
  const platform = surface === "platform";
  const baseCookie = platform ? "scholar_platform" : "scholar_web";
  const cookieName = secureCookies ? "__Host-" + baseCookie : baseCookie;
  const cookie = (value, clear = false) =>
    `${cookieName}=${value}; Path=/; HttpOnly; SameSite=Strict${secureCookies ? "; Secure" : ""}${clear ? "; Max-Age=0" : ""}`;
  return async (request, response, url, send) => {
    const path = platform
        ? url.pathname.replace(/^\/admin\//, "/web/")
        : url.pathname,
      method = request.method;
    if (!url.pathname.startsWith(platform ? "/admin/" : "/web/")) return false;
    if (
      platform &&
      ![
        "/web/session",
        "/web/auth/login",
        "/web/auth/logout",
        "/web/auth/request-recovery",
        "/web/auth/recover",
        "/web/mfa/begin",
        "/web/mfa/verify",
        "/web/platform",
        "/web/platform/commands",
        "/web/tenants",
        "/web/tenants/commands",
        "/web/tenants/detail",
        "/web/monitoring/summary",
        "/web/monitoring/tenants",
        "/web/monitoring/tenant",
      ].includes(path)
    )
      fail(404, "NOT_FOUND");
    if (
      !platform &&
      (path.startsWith("/web/platform") || path.startsWith("/web/monitoring"))
    )
      fail(404, "NOT_FOUND");
    response.setHeader(
      "Content-Security-Policy",
      "default-src 'none'; frame-ancestors 'none'",
    );
    response.setHeader("Vary", "Cookie");
    const tenantRequest = platform
      ? { origin, slug: null }
      : tenantRequestOrigin(
          request,
          origin,
          tenantBaseDomain,
          secureCookies,
          trustProxy,
        );
    const expectedOrigin = tenantRequest.origin;
    if (request.headers.origin && request.headers.origin !== expectedOrigin)
      fail(403, "ORIGIN_FORBIDDEN");
    if (platform && !request.headers.origin) {
      let refererOrigin;
      try {
        refererOrigin = new URL(request.headers.referer).origin;
      } catch {}
      if (refererOrigin !== origin) fail(403, "ORIGIN_REQUIRED");
    }
    if (["cross-site"].includes(request.headers["sec-fetch-site"]))
      fail(403, "ORIGIN_FORBIDDEN");
    if (!service) fail(503, "DATABASE_NOT_CONFIGURED");
    const tenant = tenantRequest.slug
      ? await service.tenantResolve(tenantRequest.slug)
      : null;
    if (
      tenant &&
      url.searchParams.has("schoolId") &&
      url.searchParams.get("schoolId") !== tenant.id
    )
      fail(403, "TENANT_CONTEXT_MISMATCH");
    if (!platform && path.startsWith("/web/mfa/")) fail(404, "NOT_FOUND");
    const matches = String(request.headers.cookie ?? "")
      .split(";")
      .map((x) => x.trim().split("="))
      .filter(([k]) => k === cookieName);
    if (matches.length > 1) fail(401, "UNAUTHORIZED");
    const token = matches[0]?.[1];
    if (method === "POST" && request.headers.origin !== expectedOrigin)
      fail(403, "ORIGIN_REQUIRED");
    if (method === "POST" && path === "/web/auth/request-recovery") {
      limitAuth(request);
      send(200, await service.requestAccountRecovery(await readBody(request)));
      return true;
    }
    if (
      method === "POST" &&
      [
        "/web/auth/activate",
        "/web/auth/recover",
        "/web/auth/activate-owner",
      ].includes(path)
    ) {
      limitAuth(request);
      const input = await readBody(request);
      send(
        200,
        await (path.endsWith("activate-owner")
          ? service.activateOwner(input)
          : path.endsWith("activate")
            ? service.acceptInvitation(input)
            : service.recoverPassword(input)),
      );
      return true;
    }
    if (method === "POST" && path === "/web/auth/login") {
      limitAuth(request);
      const input = await readBody(request);
      const auth = await service.login(input);
      try {
        if (
          tenant &&
          !(await service.workspaces(auth.accessToken)).choices.some(
            (c) => c.schoolId === tenant.id,
          )
        )
          fail(403, "TENANT_CONTEXT_MISMATCH");
        await service.openBrowserSession(auth.accessToken, surface);
      } catch (error) {
        await service.logout(auth.accessToken);
        throw error;
      }
      if (tokenPattern.test(token ?? "")) await service.logout(token);
      response.setHeader("Set-Cookie", cookie(auth.accessToken));
      send(200, { authenticated: true });
      return true;
    }
    if (method === "GET" && path === "/web/session" && !token) {
      send(200, {
        authenticated: false,
        ...(tenant
          ? {
              tenant: {
                id: tenant.id,
                name: tenant.name,
                slug: tenant.slug,
                appearance: tenant.appearance,
              },
            }
          : {}),
      });
      return true;
    }
    if (!tokenPattern.test(token ?? "")) fail(401, "UNAUTHORIZED");
    const browser = await service.browserSession(token, surface);
    if (method !== "GET") {
      const csrf = request.headers["x-scholar-csrf"];
      if (
        typeof csrf !== "string" ||
        !tokenPattern.test(csrf) ||
        !timingSafeEqual(Buffer.from(csrf), Buffer.from(browser.csrfToken))
      )
        fail(403, "CSRF_REQUIRED");
    }
    if (method === "GET" && path === "/web/session") {
      if (platform) {
        if (!(await service.platformAccess(token)))
          fail(403, "PLATFORM_FORBIDDEN");
        send(200, {
          authenticated: true,
          user: browser.user,
          csrfToken: browser.csrfToken,
          platformOperator: true,
          mfaRequired: false,
        });
        return true;
      }
      const result = await service.workspaces(token);
      send(200, {
        authenticated: true,
        user: browser.user,
        csrfToken: browser.csrfToken,
        platformOperator: false,
        choices: result.choices.filter(
          (c) =>
            (!c.legacy || c.role === "owner") &&
            (!tenant || c.schoolId === tenant.id),
        ),
        ...(tenant
          ? {
              tenant: {
                id: tenant.id,
                name: tenant.name,
                slug: tenant.slug,
                appearance: tenant.appearance,
              },
            }
          : {}),
      });
      return true;
    }
    if (method === "POST" && path === "/web/auth/logout") {
      await service.logout(token);
      response.setHeader("Set-Cookie", cookie("", true));
      send(204);
      return true;
    }
    if (platform && method === "POST" && path === "/web/mfa/begin") {
      limitAuth(request);
      await readBody(request);
      send(200, await service.platformMfaBegin(token));
      return true;
    }
    if (platform && method === "POST" && path === "/web/mfa/verify") {
      limitAuth(request);
      send(
        200,
        await service.platformMfaVerify(token, await readBody(request)),
      );
      return true;
    }
    if (platform && method === "GET" && path === "/web/tenants") {
      send(
        200,
        await service.tenants(token, {
          search: url.searchParams.get("search") ?? "",
          after: url.searchParams.get("after"),
        }),
      );
      return true;
    }
    if (platform && method === "GET" && path === "/web/tenants/detail") {
      send(200, await service.tenantDetail(token, url.searchParams.get("id")));
      return true;
    }
    if (platform && method === "POST" && path === "/web/tenants/commands") {
      send(200, await service.tenantCommand(token, await readBody(request)));
      return true;
    }
    if (method === "GET" && path === "/web/platform") {
      send(
        200,
        await service.platformCatalog(token, {
          section: url.searchParams.get("section") ?? "institutions",
          after: url.searchParams.get("after"),
        }),
      );
      return true;
    }
    if (method === "GET" && path === "/web/monitoring/summary") {
      send(200, await service.platformSummary(token));
      return true;
    }
    if (method === "GET" && path === "/web/monitoring/tenants") {
      send(
        200,
        await service.platformTenants(token, {
          search: url.searchParams.get("search") ?? "",
          status: url.searchParams.get("status") ?? "all",
          subscription: url.searchParams.get("subscription") ?? "all",
          after: url.searchParams.get("after"),
        }),
      );
      return true;
    }
    if (method === "GET" && path === "/web/monitoring/tenant") {
      send(
        200,
        await service.platformTenant(token, {
          schoolId: url.searchParams.get("schoolId"),
          section: url.searchParams.get("section") ?? "audit",
          after: url.searchParams.get("after"),
        }),
      );
      return true;
    }
    if (method === "POST" && path === "/web/platform/commands") {
      send(200, await service.platformCommand(token, await readBody(request)));
      return true;
    }
    if (method === "POST" && path === "/web/subscription/redeem") {
      limitAuth(request);
      send(200, await service.redeemLicence(token, await readBody(request)));
      return true;
    }
    const context = webContext(
      url.searchParams.get("workspace"),
      url.searchParams.get("legacy") === "true",
    );
    const schoolId = url.searchParams.get("schoolId");
    if (method === "GET" && path === "/web/appearance") {
      send(200, await service.appearance(token, schoolId, context));
      return true;
    }
    if (method === "POST" && path === "/web/appearance/commands") {
      send(
        200,
        await service.appearanceSave(
          token,
          schoolId,
          context,
          await readBody(request, 8192),
        ),
      );
      return true;
    }
    if (method === "GET" && path === "/web/student-portal") {
      send(200, await service.studentPortal(token, schoolId, context));
      return true;
    }
    if (method === "GET" && path === "/web/teaching/operations") {
      send(
        200,
        await service.teachingOperations(
          token,
          schoolId,
          context,
          Object.fromEntries(
            ["day", "after", "search"]
              .filter((k) => url.searchParams.has(k))
              .map((k) => [k, url.searchParams.get(k)]),
          ),
        ),
      );
      return true;
    }
    if (method === "GET" && path === "/web/work-queues") {
      send(
        200,
        await service.workQueue(
          token,
          schoolId,
          context,
          Object.fromEntries(
            ["queue", "after", "search", "status"]
              .filter((k) => url.searchParams.has(k))
              .map((k) => [k, url.searchParams.get(k)]),
          ),
        ),
      );
      return true;
    }
    if (method === "GET" && path === "/web/journey") {
      send(
        200,
        await service.studentJourney(
          token,
          schoolId,
          context,
          Object.fromEntries(
            ["kind", "id", "after", "search", "registrationId"]
              .filter((k) => url.searchParams.has(k))
              .map((k) => [k, url.searchParams.get(k)]),
          ),
        ),
      );
      return true;
    }
    if (method === "GET" && path === "/web/setup/readiness") {
      send(
        200,
        await service.institutionSetup(token, schoolId, context, {
          intakeId: url.searchParams.get("intakeId"),
          after: url.searchParams.get("after"),
        }),
      );
      return true;
    }
    if (method === "GET" && path === "/web/completion/catalog") {
      send(200, await service.completionCatalog(token, schoolId, context));
      return true;
    }
    if (method === "GET" && path === "/web/completion") {
      send(
        200,
        await service.completionReview(token, schoolId, context, {
          registrationId: url.searchParams.get("registrationId"),
          search: url.searchParams.get("search") ?? "",
          after: url.searchParams.get("after"),
        }),
      );
      return true;
    }
    if (method === "POST" && path === "/web/completion/commands") {
      send(
        200,
        await service.completionCommand(
          token,
          schoolId,
          context,
          await readBody(request, 16384),
        ),
      );
      return true;
    }
    if (method === "GET" && path === "/web/grading-policies") {
      send(200, await service.gradingPolicies(token, schoolId, context));
      return true;
    }
    if (
      method === "POST" &&
      [
        "/web/grading-policies/commands",
        "/web/grading-policies/preview",
      ].includes(path)
    ) {
      const input = await readBody(request, 32768);
      send(
        200,
        await (path.endsWith("/preview")
          ? service.gradingPreview(token, schoolId, context, input)
          : service.gradingCommand(token, schoolId, context, input)),
      );
      return true;
    }
    if (method === "GET" && path === "/web/academic-records") {
      send(
        200,
        await service.academicRecord(token, schoolId, context, {
          studentId: url.searchParams.get("studentId"),
          search: url.searchParams.get("search"),
          after: url.searchParams.get("after"),
        }),
      );
      return true;
    }
    if (
      method === "GET" &&
      path.startsWith("/web/academic-records/transcript/")
    ) {
      send(
        200,
        await service.academicTranscript(
          token,
          schoolId,
          context,
          path.slice("/web/academic-records/transcript/".length),
        ),
      );
      return true;
    }
    if (method === "POST" && path === "/web/academic-records/commands") {
      send(
        200,
        await service.academicTranscriptCommand(
          token,
          schoolId,
          context,
          await readBody(request),
        ),
      );
      return true;
    }
    if (method === "GET" && path === "/web/progression/closure") {
      send(
        200,
        await service.progressionClosure(
          token,
          schoolId,
          context,
          url.searchParams.get("periodId"),
        ),
      );
      return true;
    }
    if (method === "POST" && path === "/web/progression/close") {
      send(
        200,
        await service.progressionClose(
          token,
          schoolId,
          context,
          await readBody(request),
        ),
      );
      return true;
    }
    if (method === "GET" && path === "/web/progression") {
      send(
        200,
        await service.progressionReview(token, schoolId, context, {
          periodId: url.searchParams.get("periodId"),
          after: url.searchParams.get("after"),
          search: url.searchParams.get("search"),
        }),
      );
      return true;
    }
    if (method === "POST" && path === "/web/progression/commands") {
      send(
        200,
        await service.progressionCommand(
          token,
          schoolId,
          context,
          await readBody(request),
        ),
      );
      return true;
    }
    if (method === "GET" && path === "/web/reports") {
      const query = Object.fromEntries(
        ["kind", "after", "search", "status", "from", "to"].map((k) => [
          k,
          url.searchParams.get(k) ?? undefined,
        ]),
      );
      send(
        200,
        await service.institutionReport(token, schoolId, context, query),
      );
      return true;
    }
    if (method === "GET" && path === "/web/operations/report") {
      send(200, await service.operationalReport(token, schoolId, context));
      return true;
    }
    if (method === "GET" && path === "/web/operations/audit") {
      send(
        200,
        await service.operationalAudit(token, schoolId, context, {
          after: url.searchParams.get("after"),
          through: url.searchParams.get("through"),
        }),
      );
      return true;
    }
    if (method === "POST" && path === "/web/students/access") {
      send(
        200,
        await service.webStudentAccess(
          token,
          schoolId,
          context,
          await readBody(request),
        ),
      );
      return true;
    }
    if (method === "GET" && path === "/web/teaching") {
      send(
        200,
        await service.teachingCatalog(token, schoolId, context, {
          after: url.searchParams.get("after"),
          revision: url.searchParams.get("revision"),
        }),
      );
      return true;
    }
    if (method === "GET" && path.startsWith("/web/teaching/offering/")) {
      send(
        200,
        await service.teachingDetail(
          token,
          schoolId,
          context,
          path.slice("/web/teaching/offering/".length),
          { day: url.searchParams.get("day") ?? undefined },
        ),
      );
      return true;
    }
    if (method === "POST" && path === "/web/teaching/commands") {
      send(
        200,
        await service.teachingCommand(
          token,
          schoolId,
          context,
          await readBody(request, 131072),
        ),
      );
      return true;
    }
    if (
      method === "GET" &&
      ["/web/finance", "/web/finance/students"].includes(path)
    ) {
      const query = {
        after: url.searchParams.get("after"),
        revision: url.searchParams.get("revision"),
        search: url.searchParams.get("search"),
      };
      send(
        200,
        await (path === "/web/finance"
          ? service.financeCatalog(token, schoolId, context, query)
          : service.financeStudents(token, schoolId, context, query)),
      );
      return true;
    }
    if (method === "GET" && path.startsWith("/web/finance/student/")) {
      send(
        200,
        await service.financeStudent(
          token,
          schoolId,
          context,
          path.slice("/web/finance/student/".length),
        ),
      );
      return true;
    }
    if (method === "POST" && path === "/web/finance/commands") {
      send(
        200,
        await service.financeCommand(
          token,
          schoolId,
          context,
          await readBody(request, 65536),
        ),
      );
      return true;
    }
    if (method === "GET" && path === "/web/students") {
      send(
        200,
        await service.studentDirectory(token, schoolId, context, {
          after: url.searchParams.get("after"),
          revision: url.searchParams.get("revision"),
          search: url.searchParams.get("search"),
        }),
      );
      return true;
    }
    if (method === "GET" && path.startsWith("/web/students/detail/")) {
      send(
        200,
        await service.studentDetail(
          token,
          schoolId,
          context,
          path.slice("/web/students/detail/".length),
        ),
      );
      return true;
    }
    if (method === "POST" && path === "/web/students/commands") {
      send(
        200,
        await service.registrationCommand(
          token,
          schoolId,
          context,
          await readBody(request, 65536),
        ),
      );
      return true;
    }
    if (
      method === "GET" &&
      ["/web/academics", "/web/admissions"].includes(path)
    ) {
      const query = {
        after: url.searchParams.get("after"),
        revision: url.searchParams.get("revision") ?? undefined,
      };
      send(
        200,
        await (path === "/web/academics"
          ? service.academicCatalog(token, schoolId, context, query)
          : service.admissionDirectory(token, schoolId, context, query)),
      );
      return true;
    }
    if (method === "GET" && path.startsWith("/web/admissions/duplicates/")) {
      send(
        200,
        await service.admissionDuplicates(
          token,
          schoolId,
          context,
          path.slice("/web/admissions/duplicates/".length),
        ),
      );
      return true;
    }
    if (
      method === "POST" &&
      ["/web/academics/commands", "/web/admissions/commands"].includes(path)
    ) {
      const academic = path === "/web/academics/commands";
      const input = await readBody(request, academic ? 1048576 : 131072);
      send(
        200,
        await (academic
          ? service.academicCommand(token, schoolId, context, input)
          : service.admissionCommand(token, schoolId, context, input)),
      );
      return true;
    }
    if (method === "GET" && path === "/web/records") {
      send(
        200,
        await service.webRecords(token, schoolId, {
          workspace: context.workspace,
          legacy: context.legacy,
          type: url.searchParams.get("type"),
          after: url.searchParams.get("after"),
          search: url.searchParams.get("search") ?? "",
        }),
      );
      return true;
    }
    if (method === "GET" && path === "/web/people") {
      send(
        200,
        await service.peopleDirectory(token, schoolId, context, {
          search: url.searchParams.get("search") ?? "",
          after: url.searchParams.get("after"),
        }),
      );
      return true;
    }
    if (method === "GET" && path === "/web/people/accounts") {
      send(200, {
        accounts: await service.peopleAccounts(
          token,
          schoolId,
          context,
          url.searchParams.get("search") ?? "",
        ),
      });
      return true;
    }
    if (method === "GET" && path.startsWith("/web/people/employee/")) {
      send(
        200,
        await service.peopleEmployee(
          token,
          schoolId,
          context,
          path.slice("/web/people/employee/".length),
        ),
      );
      return true;
    }
    if (method === "POST" && path === "/web/people/commands") {
      send(
        200,
        await service.peopleCommand(
          token,
          schoolId,
          context,
          await readBody(request),
        ),
      );
      return true;
    }
    if (method === "POST" && path === "/web/people/recovery") {
      send(
        200,
        await service.webIssueRecovery(
          token,
          schoolId,
          context,
          await readBody(request),
        ),
      );
      return true;
    }
    if (method === "GET" && path === "/web/workspace") {
      send(
        200,
        await service.webWorkspace(token, url.searchParams.get("schoolId"), {
          workspace: url.searchParams.get("workspace"),
          legacy: url.searchParams.get("legacy") === "true",
        }),
      );
      return true;
    }
    fail(404, "NOT_FOUND");
  };
}
