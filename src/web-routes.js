import { timingSafeEqual } from "node:crypto";
import { receiptPdf } from "./receipt-pdf.js";
import { SESSION_HOURS } from "./service.js";
import { fail } from "./errors.js";
import { operatorPassword } from "./validation.js";
import { webContext } from "./web-context.js";
import { tenantRequestOrigin } from "./tenant-origin.js";
const tokenPattern = /^[A-Za-z0-9_-]{43}$/;
// One dashboard per person and institution: the owner's own access first, then admin, tutor, student.
function singleDashboard(choices) {
  const rank = (c) => (c.legacy ? 0 : ["admin", "tutor", "student"].indexOf(c.workspace) + 1);
  return [...choices]
    .sort((x, y) => rank(x) - rank(y))
    .filter((c, i, all) => all.findIndex((d) => d.schoolId === c.schoolId) === i);
}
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
  // Each school address keeps its own sign-in: an account belongs to one school, and every
  // school's pages call the same API host, so one shared cookie would carry one school's login
  // onto another school's address. The generic app address and the operator console keep theirs.
  const cookieNameFor = (tenant) => (secureCookies ? "__Host-" : "") + baseCookie + (tenant ? "_" + tenant.slug : "");
  // School sign-ins keep their cookie when the app or browser closes (it lasts as long as the
  // session); the operator console's cookie ends with the browser.
  const cookieFor = (tenant) => (value, clear = false) =>
    `${cookieNameFor(tenant)}=${value}; Path=/; HttpOnly; SameSite=Strict${secureCookies ? "; Secure" : ""}${
      clear ? "; Max-Age=0" : platform ? "" : `; Max-Age=${SESSION_HOURS * 3600}`
    }`;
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
    response.setHeader("Vary", "Origin, Cookie");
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
    const cookieName = cookieNameFor(tenant),
      cookie = cookieFor(tenant);
    const matches = String(request.headers.cookie ?? "")
      .split(";")
      .map((x) => x.trim().split("="))
      .filter(([k]) => k === cookieName);
    if (matches.length > 1) fail(401, "UNAUTHORIZED");
    const token = matches[0]?.[1];
    if (method === "POST" && request.headers.origin !== expectedOrigin)
      fail(403, "ORIGIN_REQUIRED");
    // The school's sign-in photo is shown before anyone signs in. The URL carries the version,
    // so a new upload gets a new address and browsers may keep each version for a long time.
    if (!platform && method === "GET" && path === "/web/public/sign-in-image") {
      const school = url.searchParams.get("school");
      if (tenant && tenant.id !== school) fail(403, "TENANT_CONTEXT_MISMATCH");
      const image = await service.publicSignInImage(school);
      response.setHeader("Content-Type", image.contentType);
      response.setHeader("Content-Length", image.data.length);
      response.setHeader(
        "Cache-Control",
        url.searchParams.get("v") === String(image.version)
          ? "public, max-age=31536000, immutable"
          : "no-cache",
      );
      response.setHeader("Cross-Origin-Resource-Policy", "same-site");
      response.writeHead(200);
      response.end(image.data);
      return true;
    }
    // School logo and favicon, versioned by the institution profile like the sign-in photo.
    if (!platform && method === "GET" && path === "/web/public/brand-image") {
      const school = url.searchParams.get("school");
      if (tenant && tenant.id !== school) fail(403, "TENANT_CONTEXT_MISMATCH");
      const image = await service.publicBrandImage(school, url.searchParams.get("kind"));
      response.setHeader("Content-Type", image.contentType);
      response.setHeader("Content-Length", image.data.length);
      response.setHeader(
        "Cache-Control",
        url.searchParams.get("v") === String(image.version) ? "public, max-age=31536000, immutable" : "no-cache",
      );
      response.setHeader("Cross-Origin-Resource-Policy", "same-site");
      response.writeHead(200);
      response.end(image.data);
      return true;
    }
    // Course cover photos, versioned like the sign-in photo.
    if (!platform && method === "GET" && path === "/web/public/course-image") {
      const school = url.searchParams.get("school");
      if (tenant && tenant.id !== school) fail(403, "TENANT_CONTEXT_MISMATCH");
      const image = await service.publicCourseImage(school, url.searchParams.get("course"));
      response.setHeader("Content-Type", image.contentType);
      response.setHeader("Content-Length", image.data.length);
      response.setHeader(
        "Cache-Control",
        url.searchParams.get("v") === String(image.version) ? "public, max-age=31536000, immutable" : "no-cache",
      );
      response.setHeader("Cross-Origin-Resource-Policy", "same-site");
      response.writeHead(200);
      response.end(image.data);
      return true;
    }
    // The installed app of a branded school: its manifest and square icons, at public URLs that
    // Android fetches (without an Origin) to build a real installed app.
    if (!platform && method === "GET" && (path === "/web/public/manifest" || path === "/web/public/app-icon")) {
      const school = url.searchParams.get("school");
      if (tenant && tenant.id !== school) fail(403, "TENANT_CONTEXT_MISMATCH");
      response.setHeader("Cross-Origin-Resource-Policy", "cross-origin");
      if (path === "/web/public/app-icon") {
        const icon = await service.publicAppIcon(school, Number(url.searchParams.get("size")));
        response.setHeader("Content-Type", "image/png");
        response.setHeader("Content-Length", icon.data.length);
        response.setHeader(
          "Cache-Control",
          url.searchParams.get("v") === String(icon.version) ? "public, max-age=31536000, immutable" : "no-cache",
        );
        response.writeHead(200);
        response.end(icon.data);
        return true;
      }
      const m = await service.publicAppManifest(school);
      const configured = new URL(origin);
      const app = secureCookies
        ? `https://${m.slug}.${tenantBaseDomain}`
        : `${configured.protocol}//${m.slug}.localhost${configured.port ? ":" + configured.port : ""}`;
      const api = `${secureCookies ? "https" : "http"}://${request.headers.host}`;
      const icon = (size) => `${api}/web/public/app-icon?${new URLSearchParams({ school, size: String(size), v: String(m.version) })}`;
      const body = JSON.stringify({
        id: app + "/",
        name: m.name,
        short_name: m.shortName.slice(0, 30),
        description: `${m.name}, on School Desk.`,
        start_url: app + "/",
        scope: app + "/",
        display: "standalone",
        background_color: "#ffffff",
        theme_color: "#ffffff",
        icons: m.branded
          ? [
              { src: icon(192), sizes: "192x192", type: "image/png", purpose: "any" },
              { src: icon(512), sizes: "512x512", type: "image/png", purpose: "any" },
              { src: icon(512), sizes: "512x512", type: "image/png", purpose: "maskable" },
            ]
          : [192, 512].map((n) => ({ src: `${app}/icon-${n}.png`, sizes: `${n}x${n}`, type: "image/png", purpose: "any" })),
      });
      response.setHeader("Content-Type", "application/manifest+json; charset=utf-8");
      response.setHeader("Content-Length", Buffer.byteLength(body));
      response.setHeader("Cache-Control", "public, max-age=300");
      response.writeHead(200);
      response.end(body);
      return true;
    }
    // Anyone can check a certificate number, e.g. an employer reading a CV.
    if (!platform && method === "GET" && path === "/web/public/certificates") {
      const slug = url.searchParams.get("slug");
      if (tenant && tenant.slug !== slug) fail(403, "TENANT_CONTEXT_MISMATCH");
      limitAuth(request);
      send(200, await service.verifyCertificate(slug, url.searchParams.get("number")));
      return true;
    }
    // A fee receipt shared by link: the page reads it as JSON, the PDF opens or downloads.
    if (!platform && method === "GET" && (path === "/web/public/receipts" || path === "/web/public/receipts/pdf")) {
      limitAuth(request);
      const receipt = await service.publicReceipt(url.searchParams.get("token"), tenant?.id ?? null);
      if (path === "/web/public/receipts") {
        send(200, receipt);
        return true;
      }
      const pdf = receiptPdf(receipt);
      // The browser's own PDF viewer needs more than the API's default policy allows.
      response.setHeader("Content-Security-Policy", "frame-ancestors 'none'");
      response.setHeader("Content-Type", "application/pdf");
      response.setHeader("Content-Length", pdf.length);
      response.setHeader(
        "Content-Disposition",
        `${url.searchParams.get("download") === "1" ? "attachment" : "inline"}; filename="receipt-${receipt.receipt.number.replace(/[^A-Za-z0-9-]/g, "")}.pdf"`,
      );
      response.setHeader("Cache-Control", "no-store");
      response.writeHead(200);
      response.end(pdf);
      return true;
    }
    if (
      !platform &&
      path === "/web/public/applications" &&
      ["GET", "POST"].includes(method)
    ) {
      const slug = url.searchParams.get("slug");
      if (tenant && tenant.slug !== slug) fail(403, "TENANT_CONTEXT_MISMATCH");
      if (method === "POST") limitAuth(request);
      send(
        method === "POST" ? 201 : 200,
        await (method === "POST"
          ? service.submitPublicApplication(
              slug,
              await readBody(request, 32768),
            )
          : service.publicApplicationForm(slug)),
      );
      return true;
    }
    if (method === "POST" && path === "/web/auth/request-recovery") {
      limitAuth(request);
      send(200, await service.requestAccountRecovery(await readBody(request), platform ? { platform: true } : { schoolId: tenant?.id }));
      return true;
    }
    // Accounts are created ready to use, so the only token flow left is password recovery.
    if (method === "POST" && path === "/web/auth/recover") {
      limitAuth(request);
      const input = await readBody(request);
      // Operators reset their own password here too; theirs must stay long.
      if (platform) operatorPassword(input?.password);
      send(200, await service.recoverPassword(input));
      return true;
    }
    if (method === "POST" && path === "/web/auth/login") {
      limitAuth(request);
      const input = await readBody(request);
      const auth = await service.login(
        input,
        platform ? { platform: true } : { schoolId: tenant?.id },
      );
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
    if (!platform && (await service.renewSession(token))) response.setHeader("Set-Cookie", cookie(token));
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
        choices: singleDashboard(
          result.choices.filter(
            (c) =>
              (!c.legacy || c.role === "owner") &&
              (!tenant || c.schoolId === tenant.id),
          ),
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
    if (path === "/web/subscription/redeem")
      fail(410, "LICENCE_REDEMPTION_REMOVED");
    const context = webContext(
      url.searchParams.get("workspace"),
      url.searchParams.get("legacy") === "true",
    );
    const schoolId = url.searchParams.get("schoolId");
    if (method === "GET" && path === "/web/access") {
      send(
        200,
        await service.webAccess(token, schoolId, {
          workspace: context.workspace,
          legacy: context.legacy,
        }),
      );
      return true;
    }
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
    if (method === "POST" && path === "/web/appearance/sign-in-image") {
      send(200, await service.signInImageSave(token, schoolId, context, await readBody(request, 3600000)));
      return true;
    }
    if (method === "GET" && path === "/web/institution") {
      send(200, await service.institution(token, schoolId, context));
      return true;
    }
    if (method === "POST" && path === "/web/institution/commands") {
      send(
        200,
        await service.institutionSave(
          token,
          schoolId,
          context,
          await readBody(request, 1048576),
        ),
      );
      return true;
    }
    if (method === "GET" && path === "/web/student-admissions/form") {
      send(200, await service.studentAdmissionForm(token, schoolId, context));
      return true;
    }
    if (method === "GET" && path === "/web/applications") {
      send(
        200,
        await service.applications(token, schoolId, context, {
          offset: url.searchParams.get("offset"),
          search: url.searchParams.get("search") ?? "",
          status: url.searchParams.get("status") ?? "",
        }),
      );
      return true;
    }
    if (method === "GET" && path === "/web/cohorts") {
      send(
        200,
        await service.cohorts(token, schoolId, context, {
          status: url.searchParams.get("status") ?? "",
          search: url.searchParams.get("search") ?? "",
          courseId: url.searchParams.get("courseId") || null,
        }),
      );
      return true;
    }
    if (method === "GET" && path === "/web/cohorts/detail") {
      send(200, await service.cohortDetail(token, schoolId, context, url.searchParams.get("id")));
      return true;
    }
    if (method === "GET" && path === "/web/cohorts/candidates") {
      send(
        200,
        await service.cohortCandidates(token, schoolId, context, url.searchParams.get("id"), url.searchParams.get("search") ?? ""),
      );
      return true;
    }
    if (method === "POST" && path === "/web/cohorts/commands") {
      send(200, await service.cohortCommand(token, schoolId, context, await readBody(request, 32768)));
      return true;
    }
    // The tutor's classroom and the student's learning view, both built on cohorts.
    const classroomReads = {
      "/web/classroom": (q) => service.classroom(token, schoolId, context),
      "/web/classroom/cohort": (q) => service.classroomCohort(token, schoolId, context, q.get("id")),
      "/web/classroom/lessons": (q) =>
        service.classroomLessons(token, schoolId, context, { from: q.get("from"), to: q.get("to"), cohortId: q.get("cohortId") || null }),
      "/web/classroom/lesson": (q) => service.classroomLesson(token, schoolId, context, q.get("id")),
      "/web/classroom/quiz": (q) => service.classroomQuiz(token, schoolId, context, q.get("id")),
      "/web/classroom/submission": (q) => service.classroomSubmission(token, schoolId, context, q.get("id")),
      "/web/learning": (q) => service.learning(token, schoolId, context),
      "/web/learning/quiz": (q) => service.learningQuiz(token, schoolId, context, q.get("id")),
      "/web/profile": (q) => service.profile(token, schoolId, context),
      "/web/fees": (q) => service.fees(token, schoolId, context, { filter: q.get("filter") ?? "", search: q.get("search") ?? "", offset: q.get("offset") }),
      "/web/fees/statement": (q) => service.feeStatement(token, schoolId, context, q.get("id")),
      "/web/my-fees": (q) => service.myFees(token, schoolId, context),
      "/web/my-messages": () => service.myMessages(token, schoolId, context),
      "/web/messages/audience": () => service.messageAudience(token, schoolId, context),
      "/web/messages/batches": () => service.messageBatches(token, schoolId, context),
      "/web/graduation": (q) => service.graduationCohorts(token, schoolId, context),
      "/web/graduation/cohort": (q) => service.graduationCohort(token, schoolId, context, q.get("id")),
      "/web/alumni": (q) => service.alumni(token, schoolId, context, { search: q.get("search") ?? "", status: q.get("status") ?? "", offset: q.get("offset") }),
      "/web/certificates/detail": (q) => service.certificate(token, schoolId, context, q.get("id")),
      "/web/my-certificates": (q) => service.myCertificates(token, schoolId, context),
      "/web/dashboard": (q) => service.adminDashboard(token, schoolId, context),
      "/web/reports": (q) => service.reports(token, schoolId, context),
      "/web/notifications": (q) => service.notifications(token, schoolId, context),
      "/web/push/key": (q) => service.pushKey(token, schoolId, context),
      "/web/student-documents": (q) => service.studentDocuments(token, schoolId, context, q.get("studentId")),
    };
    if (method === "GET" && classroomReads[path]) {
      send(200, await classroomReads[path](url.searchParams));
      return true;
    }
    if (method === "POST" && path === "/web/classroom/commands") {
      send(200, await service.classroomCommand(token, schoolId, context, await readBody(request, 262144)));
      return true;
    }
    if (method === "POST" && path === "/web/learning/commands") {
      send(200, await service.learningCommand(token, schoolId, context, await readBody(request, 262144)));
      return true;
    }
    if (method === "GET" && path === "/web/student-documents/file") {
      const file = await service.studentDocumentFile(token, schoolId, context, url.searchParams.get("id"));
      response.setHeader("Content-Type", file.contentType);
      response.setHeader("Content-Length", file.data.length);
      response.setHeader("X-Content-Type-Options", "nosniff");
      response.setHeader("Cache-Control", "private, no-store");
      response.setHeader(
        "Content-Disposition",
        `${url.searchParams.get("download") === "1" ? "attachment" : "inline"}; filename="${file.name.replace(/[^\w.\- ]/g, "_")}"; filename*=UTF-8''${encodeURIComponent(file.name)}`,
      );
      response.writeHead(200);
      response.end(file.data);
      return true;
    }
    if (method === "POST" && path === "/web/student-documents/commands") {
      send(200, await service.studentDocumentCommand(token, schoolId, context, await readBody(request, 4718592)));
      return true;
    }
    if (method === "POST" && path === "/web/push/commands") {
      send(200, await service.pushCommand(token, schoolId, context, await readBody(request, 4096)));
      return true;
    }
    if (method === "POST" && path === "/web/notifications/commands") {
      send(200, await service.notificationCommand(token, schoolId, context, await readBody(request, 8192)));
      return true;
    }
    if (method === "POST" && path === "/web/graduation/commands") {
      send(200, await service.graduationCommand(token, schoolId, context, await readBody(request, 65536)));
      return true;
    }
    if (method === "POST" && path === "/web/fees/commands") {
      send(200, await service.feeCommand(token, schoolId, context, await readBody(request, 8192)));
      return true;
    }
    if (method === "POST" && path === "/web/profile/commands") {
      send(200, await service.profileCommand(token, schoolId, context, await readBody(request, 262144)));
      return true;
    }
    if (method === "GET" && path === "/web/staff") {
      send(
        200,
        await service.staffDirectory(token, schoolId, context, {
          offset: url.searchParams.get("offset"),
          search: url.searchParams.get("search") ?? "",
          status: url.searchParams.get("status") ?? "",
          type: url.searchParams.get("type") ?? "",
        }),
      );
      return true;
    }
    if (method === "POST" && path === "/web/staff/commands") {
      send(200, await service.staffCommand(token, schoolId, context, await readBody(request, 16384)));
      return true;
    }
    if (method === "GET" && path === "/web/student-directory") {
      send(
        200,
        await service.adminStudents(token, schoolId, context, {
          offset: url.searchParams.get("offset"),
          search: url.searchParams.get("search") ?? "",
          status: url.searchParams.get("status") ?? "",
        }),
      );
      return true;
    }
    if (method === "POST" && path === "/web/student-directory/password") {
      send(200, await service.adminStudentPassword(token, schoolId, context, await readBody(request, 4096)));
      return true;
    }
    if (method === "GET" && path === "/web/student-directory/photo") {
      const photo = await service.adminStudentPhoto(token, schoolId, context, url.searchParams.get("id"));
      response.setHeader("Content-Type", photo.contentType);
      response.setHeader("Content-Length", photo.data.length);
      response.setHeader("Cache-Control", "private, max-age=300");
      response.setHeader("Cross-Origin-Resource-Policy", "same-site");
      response.writeHead(200);
      response.end(photo.data);
      return true;
    }
    if (method === "GET" && path === "/web/student-directory/detail") {
      send(
        200,
        await service.adminStudentDetail(token, schoolId, context, url.searchParams.get("id")),
      );
      return true;
    }
    if (method === "GET" && path === "/web/applications/detail") {
      send(
        200,
        await service.applicationDetail(token, schoolId, context, url.searchParams.get("id")),
      );
      return true;
    }
    if (method === "POST" && path === "/web/applications/commands") {
      send(
        200,
        await service.applicationCommand(token, schoolId, context, await readBody(request, 16384)),
      );
      return true;
    }
    if (method === "GET" && path === "/web/transactions") {
      send(
        200,
        await service.transactions(token, schoolId, context, {
          filter: url.searchParams.get("filter") ?? "",
          period: url.searchParams.get("period") ?? "",
          search: url.searchParams.get("search") ?? "",
          offset: url.searchParams.get("offset"),
        }),
      );
      return true;
    }
    if (method === "GET" && path === "/web/payment-methods") {
      send(200, await service.paymentMethods(token, schoolId, context));
      return true;
    }
    if (method === "POST" && path === "/web/payment-methods/commands") {
      send(200, await service.paymentMethodCommand(token, schoolId, context, await readBody(request, 8192)));
      return true;
    }
    if (method === "GET" && path === "/web/admission-settings") {
      send(200, await service.admissionSettings(token, schoolId, context));
      return true;
    }
    if (method === "POST" && path === "/web/admission-settings/commands") {
      send(
        200,
        await service.admissionSettingsSave(token, schoolId, context, await readBody(request, 16384)),
      );
      return true;
    }
    if (method === "POST" && path === "/web/admission-settings/test-email") {
      send(
        200,
        await service.admissionSettingsTest(token, schoolId, context, await readBody(request, 4096)),
      );
      return true;
    }
    if (method === "POST" && path === "/web/student-admissions/commands") {
      send(
        200,
        await service.studentAdmissionCommand(
          token,
          schoolId,
          context,
          await readBody(request, 16384),
        ),
      );
      return true;
    }
    if (method === "GET" && path === "/web/courses") {
      send(200, await service.courses(token, schoolId, context));
      return true;
    }
    if (method === "POST" && path === "/web/courses/image") {
      send(200, await service.courseImageSave(token, schoolId, context, await readBody(request, 3600000)));
      return true;
    }
    if (method === "GET" && path === "/web/courses/students") {
      send(
        200,
        await service.courseStudents(token, schoolId, context, {
          courseId: url.searchParams.get("courseId"),
          search: url.searchParams.get("search") ?? "",
        }),
      );
      return true;
    }
    if (method === "GET" && path.startsWith("/web/courses/detail/")) {
      send(
        200,
        await service.courseDetail(
          token,
          schoolId,
          context,
          path.slice("/web/courses/detail/".length),
        ),
      );
      return true;
    }
    if (method === "POST" && path === "/web/courses/commands") {
      send(
        200,
        await service.courseCommand(
          token,
          schoolId,
          context,
          await readBody(request, 32768),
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
    if (method === "GET" && path === "/web/messages/context") {
      send(
        200,
        await service.messageContext(token, schoolId, context, {
          type: url.searchParams.get("type"),
          id: url.searchParams.get("id"),
        }),
      );
      return true;
    }
    if (method === "POST" && path === "/web/my-messages/read") {
      send(200, await service.myMessageRead(token, schoolId, context, await readBody(request)));
      return true;
    }
    if (method === "POST" && path === "/web/messages/commands") {
      send(200, await service.messageCommand(token, schoolId, context, await readBody(request, 65536)));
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
    // The older admissions pipeline creates the programme registrations that Finance and Attendance
    // still run on. It has no web page; it stays until those modules move to courses and cohorts.
    if (method === "GET" && path === "/web/admissions") {
      send(
        200,
        await service.admissionDirectory(token, schoolId, context, {
          after: url.searchParams.get("after"),
          revision: url.searchParams.get("revision") ?? undefined,
        }),
      );
      return true;
    }
    if (method === "GET" && path.startsWith("/web/admissions/duplicates/")) {
      send(
        200,
        await service.admissionDuplicates(token, schoolId, context, path.slice("/web/admissions/duplicates/".length)),
      );
      return true;
    }
    if (method === "POST" && path === "/web/admissions/commands") {
      send(200, await service.admissionCommand(token, schoolId, context, await readBody(request, 131072)));
      return true;
    }
    if (method === "GET" && path === "/web/academics") {
      send(
        200,
        await service.academicCatalog(token, schoolId, context, {
          after: url.searchParams.get("after"),
          revision: url.searchParams.get("revision") ?? undefined,
        }),
      );
      return true;
    }
    if (method === "POST" && path === "/web/academics/commands") {
      send(
        200,
        await service.academicCommand(token, schoolId, context, await readBody(request, 1048576)),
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
          status: url.searchParams.get("status") ?? "",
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
