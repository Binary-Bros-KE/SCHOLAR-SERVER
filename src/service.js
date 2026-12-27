import { createAppearanceService } from "./appearance.js";
import { createCourseService } from "./courses.js";
import { createStudentAdmissionService } from "./student-admissions.js";
import { createApplicationService } from "./applications.js";
import { createInstitutionService } from "./institution.js";
import { createAdmissionSettingsService } from "./application-settings.js";
import { createStudentDirectoryService } from "./student-directory.js";
import { createStaffService } from "./staff.js";
import { createCohortService } from "./cohorts.js";
import { createClassroomService } from "./classroom.js";
import { createProfileService } from "./profile.js";
import { createFeeService } from "./fees.js";
import { createGraduationService } from "./graduations.js";
import { createMessageService } from "./messages.js";
import { createAppInstallService } from "./app-install.js";
import { createInsightService } from "./insights.js";
import { createNotificationService } from "./notifications.js";
import { createPushSender } from "./push.js";
import { createStudentDocumentService } from "./student-documents.js";
import { createPaymentMethodService } from "./payment-methods.js";
import { createTransactionService } from "./transactions.js";
import { createApplicationMailer } from "./application-mail.js";
import { randomUUID, randomBytes } from "node:crypto";
import { transaction } from "./database.js";
import {
  hashPassword,
  verifyPassword,
  issueToken,
  hashToken,
} from "./security.js";
import { fail } from "./errors.js";
import * as validate from "./validation.js";
import { seedSchoolSync, pushChange, pullChanges } from "./sync.js";
import { createWorkspaceService } from "./workspaces.js";
import { createPeopleService } from "./people.js";
import { createAcademicService } from "./academics.js";
import { createAdmissionService } from "./admissions.js";
import { createWebService } from "./web-service.js";
import { createRegistrationService } from "./registration.js";
import { createFinanceService } from "./finance.js";
import { createTeachingService } from "./teaching.js";
import { createStudentAccessService } from "./student-access.js";
import { createOperationsService } from "./operations.js";
import { createPlatformService } from "./platform.js";
import { requireSubscription } from "./subscriptions.js";
import { createLicenceService } from "./platform-billing.js";
import { createAccountSecurity, accountDelivery } from "./account-security.js";

const administrators = ["owner", "admin"];

async function authorizeDevice(client, user, schoolId, deviceId, deviceToken) {
  deviceId = validate.uuid(deviceId);
  validate.token(deviceToken);
  const result = await client.query(
    `SELECT id FROM devices WHERE school_id = $1 AND id = $2 AND user_id = $3
    AND token_hash = $4 AND revoked_at IS NULL FOR SHARE`,
    [schoolId, deviceId, user.user_id, hashToken(deviceToken)],
  );
  if (!result.rowCount) fail(401, "INVALID_DEVICE");
  return deviceId;
}

async function audit(client, schoolId, actorId, event, entityId, details = {}) {
  await client.query(
    `INSERT INTO audit_events(school_id, actor_id, event, entity_id, details) VALUES ($1, $2, $3, $4, $5)`,
    [schoolId, actorId, event, entityId, details],
  );
}

// How long a school sign-in lasts after it was last used.
export const SESSION_HOURS = 24;
async function session(client, accessToken) {
  validate.token(accessToken);
  const { rows } = await client.query(
    `SELECT s.user_id, s.id AS session_id, u.email, u.name FROM sessions s JOIN users u ON u.id = s.user_id
    WHERE s.token_hash = $1 AND s.revoked_at IS NULL AND s.expires_at > now() FOR SHARE OF s`,
    [hashToken(accessToken)],
  );
  if (!rows[0]) fail(401, "UNAUTHORIZED");
  return rows[0];
}

export function createService(
  pool,
  { offlineSigner, securityKey = randomBytes(32), production = false, files = null, push = null } = {},
) {
  const deliver = accountDelivery(securityKey);
  const applicationMailer = createApplicationMailer(pool, { securityKey, production });
  // Web push: `push` holds the VAPID keys (null turns sending off, notifications stay in-app).
  const pushSender = createPushSender(pool, { keys: push });
  async function withSchool(
    accessToken,
    schoolId,
    adminOnly,
    work,
    scoped = false,
  ) {
    validate.uuid(schoolId);
    return transaction(pool, async (client) => {
      const user = await session(client, accessToken);
      await client.query(
        "SELECT pg_advisory_xact_lock_shared(hashtextextended($1,808))",
        [schoolId],
      );
      const { rows } = await client.query(
        `SELECT m.role, m.legacy_access, m.access_revision, s.id, s.name, COALESCE(to_jsonb(s)->>'status','active') AS tenant_status, EXISTS(SELECT 1 FROM tenant_licences l WHERE l.school_id=s.id) AS licensed FROM memberships m JOIN schools s ON s.id = m.school_id
        WHERE m.school_id = $1 AND m.user_id = $2 AND m.active = true FOR SHARE OF m`,
        [schoolId, user.user_id],
      );
      if (!rows[0]) fail(403, "FORBIDDEN");
      if (rows[0].tenant_status !== "active") fail(423, "TENANT_SUSPENDED");
      if (!rows[0].licensed) fail(423, "TENANT_LICENCE_INVALID");
      // Row-level security: the rest of this transaction only sees this institution's rows.
      await client.query("SELECT set_config('app.school_id',$1,true)", [
        schoolId,
      ]);
      await client.query("SET LOCAL ROLE scholar_tenant");
      await requireSubscription(client, schoolId);
      if (!scoped && !rows[0].legacy_access)
        fail(403, "SCOPED_WORKSPACE_REQUIRED");
      if (adminOnly && !administrators.includes(rows[0].role))
        fail(403, "FORBIDDEN");
      await client.query(
        "INSERT INTO school_sessions(school_id,session_id) VALUES($1,$2) ON CONFLICT DO NOTHING",
        [schoolId, user.session_id],
      );
      const used = (
        await client.query(
          "SELECT revoked_at FROM school_sessions WHERE school_id=$1 AND session_id=$2 FOR SHARE",
          [schoolId, user.session_id],
        )
      ).rows[0];
      if (used.revoked_at) fail(401, "SCHOOL_SESSION_REVOKED");
      return work(client, user, rows[0]);
    });
  }

  return {
    ...createWebService(pool, { withSchool, session, deliver }),
    ...createAppearanceService(pool, { withSchool }),
    ...createCourseService(pool, { withSchool, files }),
    ...createStudentAdmissionService(pool, { withSchool }),
    ...createApplicationService(pool, { withSchool, mailer: applicationMailer }),
    ...createAdmissionSettingsService(pool, { withSchool, securityKey, mailer: applicationMailer }),
    applicationMailer,
    ...createStudentDirectoryService(pool, { withSchool }),
    ...createStaffService(pool, { withSchool }),
    ...createCohortService(pool, { withSchool }),
    ...createClassroomService(pool, { withSchool }),
    ...createProfileService(pool, { withSchool }),
    ...createFeeService(pool, { withSchool }),
    ...createGraduationService(pool, { withSchool }),
    ...createMessageService(pool, { withSchool, mailer: applicationMailer }),
    ...createAppInstallService(pool),
    ...createInsightService(pool, { withSchool }),
    ...createNotificationService(pool, { withSchool, pushPublicKey: push?.publicKey ?? null }),
    pushSender,
    ...createStudentDocumentService(pool, { withSchool, files }),
    ...createPaymentMethodService(pool, { withSchool }),
    ...createTransactionService(pool, { withSchool }),
    ...createInstitutionService(pool, { withSchool }),
    ...createRegistrationService(pool, { withSchool }),
    ...createFinanceService(pool, { withSchool }),
    ...createTeachingService(pool, { withSchool }),
    ...createStudentAccessService(pool, { withSchool }),
    ...createOperationsService(pool, { withSchool }),
    ...createPlatformService(pool, { session }),
    ...createAccountSecurity(pool, { session, securityKey, deliver }),
    ...createLicenceService(pool, { session }),
    ...createWorkspaceService(pool, {
      withSchool,
      session,
      offlineSigner,
      deliver,
    }),
    ...createPeopleService(pool, { withSchool }),
    ...createAcademicService(pool, { withSchool }),
    ...createAdmissionService(pool, { withSchool }),
    async offlineGrant(accessToken, schoolId, deviceId, deviceToken) {
      schoolId = validate.uuid(schoolId);
      if (!offlineSigner) fail(503, "OFFLINE_SIGNER_NOT_CONFIGURED");
      return withSchool(
        accessToken,
        schoolId,
        false,
        async (client, user, school) => {
          deviceId = await authorizeDevice(
            client,
            user,
            schoolId,
            deviceId,
            deviceToken,
          );
          const grant = offlineSigner.issue({
            userId: user.user_id,
            schoolId,
            deviceId,
            role: school.role,
          });
          await audit(
            client,
            schoolId,
            user.user_id,
            "offline-grant.issued",
            deviceId,
            { hours: 72, role: school.role },
          );
          return grant;
        },
      );
    },
    async syncPush(accessToken, schoolId, deviceId, deviceToken, input) {
      schoolId = validate.uuid(schoolId);
      return withSchool(
        accessToken,
        schoolId,
        false,
        async (client, user, school) => {
          deviceId = await authorizeDevice(
            client,
            user,
            schoolId,
            deviceId,
            deviceToken,
          );
          return pushChange(
            client,
            schoolId,
            { ...user, role: school.role },
            deviceId,
            input,
          );
        },
      );
    },
    async syncPull(accessToken, schoolId, deviceId, deviceToken, after, limit) {
      schoolId = validate.uuid(schoolId);
      return withSchool(
        accessToken,
        schoolId,
        false,
        async (client, user, school) => {
          await authorizeDevice(client, user, schoolId, deviceId, deviceToken);
          return {
            ...(await pullChanges(client, schoolId, after, limit)),
            authorization: { role: school.role },
          };
        },
      );
    },
    async rotateDevice(accessToken, schoolId, deviceId) {
      deviceId = validate.uuid(deviceId);
      return withSchool(accessToken, schoolId, false, async (client, user) => {
        const deviceToken = issueToken();
        const result = await client.query(
          `UPDATE devices SET token_hash = $4 WHERE school_id = $1 AND id = $2
          AND user_id = $3 AND revoked_at IS NULL RETURNING id`,
          [schoolId, deviceId, user.user_id, hashToken(deviceToken)],
        );
        if (!result.rowCount) fail(403, "DEVICE_UNAVAILABLE");
        await audit(
          client,
          schoolId,
          user.user_id,
          "device.credential-rotated",
          deviceId,
        );
        return { schoolId, deviceId, deviceToken };
      });
    },
    async ready() {
      await pool.query("SELECT 1 FROM schema_migrations LIMIT 1");
    },

    async provision(input) {
      validate.fields(
        input,
        ["schoolName", "schoolId", "email", "name", "password"],
        ["schoolName", "email", "name", "password"],
      );
      const schoolId = Object.hasOwn(input, "schoolId")
        ? validate.uuid(input.schoolId)
        : randomUUID();
      const schoolName = validate.text(input.schoolName);
      const email = validate.email(input.email);
      const name = validate.text(input.name, 100);
      const password = validate.password(input.password);
      return transaction(pool, async (client) => {
        // The owner is a new account of this institution, even if the email is used elsewhere.
        const user = { id: randomUUID() };
        await client.query("INSERT INTO schools(id, name) VALUES ($1, $2)", [
          schoolId,
          schoolName,
        ]);
        await client.query(
          "INSERT INTO users(id, email, name, password_hash, school_id) VALUES ($1, $2, $3, $4, $5)",
          [user.id, email, name, await hashPassword(password), schoolId],
        );
        await seedSchoolSync(client, schoolId, schoolName);
        await client.query(
          "INSERT INTO memberships(school_id, user_id, role) VALUES ($1, $2, 'owner')",
          [schoolId, user.id],
        );
        await audit(client, schoolId, user.id, "school.provisioned", schoolId);
        return { schoolId, ownerId: user.id };
      });
    },

    // Accounts belong to one institution: on a school's address only that school's account with
    // this email is tried, on the control panel only operators. Elsewhere (app., the API) the
    // email and password must match exactly one school account, unless the client names its school.
    async login(input, scope = {}) {
      validate.fields(input, ["email", "password", "schoolId"], ["email", "password"]);
      const email = validate.email(input.email);
      const password = validate.password(input.password);
      if (!scope.platform && !scope.schoolId && input.schoolId !== undefined)
        scope = { schoolId: validate.uuid(input.schoolId) };
      const candidates = (
        await pool.query(
          scope.platform
            ? "SELECT id, password_hash FROM users WHERE email = $1 AND school_id IS NULL"
            : scope.schoolId
              ? "SELECT id, password_hash FROM users WHERE email = $1 AND school_id = $2"
              : "SELECT id, password_hash FROM users WHERE email = $1 AND school_id IS NOT NULL ORDER BY id LIMIT 10",
          scope.schoolId && !scope.platform ? [email, scope.schoolId] : [email],
        )
      ).rows;
      const matches = [];
      for (const candidate of candidates)
        if (await verifyPassword(password, candidate.password_hash))
          matches.push(candidate);
      if (!candidates.length) await verifyPassword(password, undefined);
      if (!matches.length) fail(401, "INVALID_CREDENTIALS");
      if (matches.length > 1) fail(409, "SCHOOL_ADDRESS_REQUIRED");
      const user = matches[0];
      const accessToken = issueToken();
      // School sign-ins last a day from last use (see renewSession); operators, who can reach
      // every institution, keep a fixed 8 hours.
      const result = await pool.query(
        `INSERT INTO sessions(token_hash, user_id, expires_at)
        VALUES ($1, $2, now() + make_interval(hours => $3)) RETURNING expires_at`,
        [hashToken(accessToken), user.id, scope.platform ? 8 : SESSION_HOURS],
      );
      return {
        accessToken,
        expiresAt: result.rows[0].expires_at.toISOString(),
        tokenType: "Bearer",
      };
    },

    async me(accessToken) {
      return transaction(pool, async (client) => {
        const user = await session(client, accessToken);
        const { rows } = await client.query(
          `SELECT s.id AS "schoolId", s.name, m.role FROM memberships m
          JOIN schools s ON s.id = m.school_id WHERE m.user_id = $1 AND m.active = true AND COALESCE(to_jsonb(s)->>'status','active')='active' ORDER BY s.id`,
          [user.user_id],
        );
        return {
          user: { id: user.user_id, email: user.email, name: user.name },
          schools: rows,
        };
      });
    },

    // Pushes a school sign-in back to a full day from now, at most once an hour. It runs on its
    // own, outside the request's transaction. True when renewed, so the cookie is renewed too.
    async renewSession(accessToken) {
      const r = await pool.query(
        `UPDATE sessions SET expires_at = now() + make_interval(hours => $2)
         WHERE token_hash = $1 AND revoked_at IS NULL AND expires_at > now()
           AND expires_at < now() + make_interval(hours => $2 - 1)`,
        [hashToken(accessToken), SESSION_HOURS],
      );
      return r.rowCount === 1;
    },
    async logout(accessToken) {
      validate.token(accessToken);
      await pool.query(
        "UPDATE sessions SET revoked_at = now() WHERE token_hash = $1 AND revoked_at IS NULL",
        [hashToken(accessToken)],
      );
    },

    async getSchool(accessToken, schoolId) {
      return withSchool(
        accessToken,
        schoolId,
        false,
        async (_client, _user, school) => ({
          id: school.id,
          name: school.name,
          role: school.role,
        }),
      );
    },

    async listMembers(accessToken, schoolId) {
      return withSchool(
        accessToken,
        schoolId,
        true,
        async (client) =>
          (
            await client.query(
              `SELECT u.id, u.email, u.name, m.role, m.active
        FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.school_id = $1 ORDER BY u.id`,
              [schoolId],
            )
          ).rows,
      );
    },

    async changeMember(accessToken, schoolId, userId, input) {
      userId = validate.uuid(userId);
      validate.fields(input, ["role", "active"], []);
      if (!Object.keys(input).length) fail(400, "INVALID_INPUT");
      if (Object.hasOwn(input, "role")) validate.role(input.role);
      if (Object.hasOwn(input, "active") && typeof input.active !== "boolean")
        fail(400, "INVALID_INPUT");
      // Exclude self changes to avoid upgrading our own membership row lock.
      return withSchool(accessToken, schoolId, true, async (client, actor) => {
        if (actor.user_id === userId) fail(409, "CANNOT_CHANGE_SELF");
        const target = (
          await client.query(
            "SELECT role FROM memberships WHERE school_id = $1 AND user_id = $2 FOR UPDATE",
            [schoolId, userId],
          )
        ).rows[0];
        if (!target) fail(404, "NOT_FOUND");
        if (target.role === "owner") fail(403, "OWNER_PROTECTED");
        if (
          input.active === true &&
          (
            await client.query(
              "SELECT 1 FROM employees WHERE school_id=$1 AND user_id=$2 AND status<>'active'",
              [schoolId, userId],
            )
          ).rowCount
        )
          fail(409, "EMPLOYEE_INACTIVE");
        const { rows } = await client.query(
          `UPDATE memberships SET role = COALESCE($3, role), active = COALESCE($4, active)
          WHERE school_id = $1 AND user_id = $2 RETURNING user_id AS "userId", role, active`,
          [schoolId, userId, input.role ?? null, input.active ?? null],
        );
        if (input.active === false) {
          await client.query(
            "UPDATE devices SET revoked_at = COALESCE(revoked_at, now()) WHERE school_id = $1 AND user_id = $2",
            [schoolId, userId],
          );
        }
        await audit(
          client,
          schoolId,
          actor.user_id,
          "membership.changed",
          userId,
          input,
        );
        return rows[0];
      });
    },

    async registerDevice(accessToken, schoolId, input) {
      validate.fields(input, ["deviceId", "name"]);
      const deviceId = validate.uuid(input.deviceId);
      const name = validate.text(input.name, 100);
      return withSchool(accessToken, schoolId, false, async (client, user) => {
        const deviceToken = issueToken();
        const exists = await client.query(
          "SELECT 1 FROM devices WHERE school_id = $1 AND id = $2",
          [schoolId, deviceId],
        );
        if (exists.rowCount) fail(409, "DEVICE_ALREADY_REGISTERED");
        await client.query(
          "INSERT INTO devices(school_id, id, user_id, name, token_hash) VALUES ($1, $2, $3, $4, $5)",
          [schoolId, deviceId, user.user_id, name, hashToken(deviceToken)],
        );
        await audit(
          client,
          schoolId,
          user.user_id,
          "device.registered",
          deviceId,
        );
        return { deviceId, schoolId, deviceToken };
      });
    },

    async listDevices(accessToken, schoolId) {
      return withSchool(
        accessToken,
        schoolId,
        true,
        async (client) =>
          (
            await client.query(
              `SELECT id, user_id AS "userId", name,
        created_at AS "createdAt", revoked_at AS "revokedAt" FROM devices WHERE school_id = $1 ORDER BY created_at`,
              [schoolId],
            )
          ).rows,
      );
    },

    async checkDevice(accessToken, schoolId, deviceId, deviceToken) {
      validate.uuid(deviceId);
      validate.token(deviceToken);
      return withSchool(accessToken, schoolId, false, async (client, user) => {
        const { rows } = await client.query(
          `SELECT id, name FROM devices WHERE school_id = $1 AND id = $2 AND user_id = $3
          AND token_hash = $4 AND revoked_at IS NULL`,
          [schoolId, deviceId, user.user_id, hashToken(deviceToken)],
        );
        if (!rows[0]) fail(401, "INVALID_DEVICE");
        return { deviceId: rows[0].id, name: rows[0].name, schoolId };
      });
    },

    async revokeDevice(accessToken, schoolId, deviceId) {
      validate.uuid(deviceId);
      return withSchool(accessToken, schoolId, true, async (client, user) => {
        const result = await client.query(
          `UPDATE devices SET revoked_at = COALESCE(revoked_at, now()) WHERE school_id = $1 AND id = $2 RETURNING id`,
          [schoolId, deviceId],
        );
        if (!result.rowCount) fail(404, "NOT_FOUND");
        await audit(client, schoolId, user.user_id, "device.revoked", deviceId);
      });
    },

    async listAudit(accessToken, schoolId, after = "0") {
      if (!/^\d{1,18}$/.test(after)) fail(400, "INVALID_CURSOR");
      return withSchool(
        accessToken,
        schoolId,
        true,
        async (client) =>
          (
            await client.query(
              `SELECT sequence::text, actor_id AS "actorId", event,
        entity_id AS "entityId", details, created_at AS "createdAt" FROM audit_events WHERE school_id = $1 AND sequence > $2 ORDER BY audit_events.sequence LIMIT 100`,
              [schoolId, after],
            )
          ).rows,
      );
    },
  };
}
