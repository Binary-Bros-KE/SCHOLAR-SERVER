import { createAppearanceService } from './appearance.js';
import { createCompletionService } from "./completion.js";
import { createGradingService } from "./grading.js";
import { createAcademicRecordService } from "./academic-records.js";
import { createProgressionService } from "./progression.js";
import { createInstitutionReportService } from "./institution-reports.js";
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
import { createInstitutionSetupService } from "./institution-setup.js";
import { createStudentJourneyService } from "./student-journey.js";
import { createWorkQueueService } from "./work-queues.js";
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
  { offlineSigner, securityKey = randomBytes(32) } = {},
) {
  const deliver = accountDelivery(securityKey);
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
        `SELECT m.role, m.legacy_access, m.access_revision, s.id, s.name, COALESCE(to_jsonb(s)->>'status','active') AS tenant_status FROM memberships m JOIN schools s ON s.id = m.school_id
        WHERE m.school_id = $1 AND m.user_id = $2 AND m.active = true FOR SHARE OF m`,
        [schoolId, user.user_id],
      );
      if (!rows[0]) fail(403, "FORBIDDEN");
      if (rows[0].tenant_status !== "active") fail(423, "TENANT_SUSPENDED");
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
    ...createAppearanceService(pool, {withSchool}),
    ...createRegistrationService(pool, { withSchool }),
    ...createProgressionService(pool, { withSchool }),
    ...createAcademicRecordService(pool, { withSchool }),
    ...createGradingService(pool, { withSchool }),
    ...createCompletionService(pool, { withSchool }),
    ...createFinanceService(pool, { withSchool }),
    ...createTeachingService(pool, { withSchool }),
    ...createStudentAccessService(pool, { withSchool, deliver }),
    ...createOperationsService(pool, { withSchool }),
    ...createInstitutionReportService(pool, { withSchool }),
    ...createInstitutionSetupService(pool, { withSchool }),
    ...createStudentJourneyService(pool, { withSchool }),
    ...createWorkQueueService(pool, { withSchool }),
    ...createPlatformService(pool, { session, deliver }),
    ...createAccountSecurity(pool, { session, securityKey, deliver }),
    ...createLicenceService(pool, { session }),
    ...createWorkspaceService(pool, {
      withSchool,
      session,
      offlineSigner,
      deliver,
    }),
    ...createPeopleService(pool, { withSchool, deliver }),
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
        let user = (
          await client.query(
            "SELECT id, password_hash FROM users WHERE email = $1 FOR UPDATE",
            [email],
          )
        ).rows[0];
        if (user) {
          if (!(await verifyPassword(password, user.password_hash)))
            fail(401, "INVALID_CREDENTIALS");
        } else {
          user = { id: randomUUID() };
          await client.query(
            "INSERT INTO users(id, email, name, password_hash) VALUES ($1, $2, $3, $4)",
            [user.id, email, name, await hashPassword(password)],
          );
        }
        await client.query("INSERT INTO schools(id, name) VALUES ($1, $2)", [
          schoolId,
          schoolName,
        ]);
        await seedSchoolSync(client, schoolId, schoolName);
        await client.query(
          "INSERT INTO memberships(school_id, user_id, role) VALUES ($1, $2, 'owner')",
          [schoolId, user.id],
        );
        await audit(client, schoolId, user.id, "school.provisioned", schoolId);
        return { schoolId, ownerId: user.id };
      });
    },

    async login(input) {
      validate.fields(input, ["email", "password"]);
      const email = validate.email(input.email);
      const password = validate.password(input.password);
      const user = (
        await pool.query(
          "SELECT id, password_hash FROM users WHERE email = $1",
          [email],
        )
      ).rows[0];
      const valid = await verifyPassword(password, user?.password_hash);
      if (!user || !valid) fail(401, "INVALID_CREDENTIALS");
      const accessToken = issueToken();
      const result = await pool.query(
        `INSERT INTO sessions(token_hash, user_id, expires_at)
        VALUES ($1, $2, now() + interval '8 hours') RETURNING expires_at`,
        [hashToken(accessToken), user.id],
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
          await client.query(
            "UPDATE invitations SET revoked_at = COALESCE(revoked_at, now()) WHERE school_id = $1 AND created_by = $2",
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

    async invite(accessToken, schoolId, input) {
      validate.fields(input, ["email", "role"]);
      const email = validate.email(input.email);
      const role = validate.role(input.role);
      return withSchool(accessToken, schoolId, true, async (client, user) => {
        const invitationToken = issueToken();
        const id = randomUUID();
        const result = await client.query(
          `INSERT INTO invitations(id, school_id, email, role, token_hash, created_by, expires_at)
          VALUES ($1, $2, $3, $4, $5, $6, now() + interval '24 hours') RETURNING expires_at`,
          [id, schoolId, email, role, hashToken(invitationToken), user.user_id],
        );
        await audit(client, schoolId, user.user_id, "invitation.created", id, {
          role,
        });
        return {
          id,
          invitationToken,
          expiresAt: result.rows[0].expires_at.toISOString(),
        };
      });
    },

    async revokeInvitation(accessToken, schoolId, invitationId) {
      validate.uuid(invitationId);
      return withSchool(accessToken, schoolId, true, async (client, user) => {
        const result = await client.query(
          `UPDATE invitations SET revoked_at = COALESCE(revoked_at, now())
          WHERE school_id = $1 AND id = $2 RETURNING id`,
          [schoolId, invitationId],
        );
        if (!result.rowCount) fail(404, "NOT_FOUND");
        await audit(
          client,
          schoolId,
          user.user_id,
          "invitation.revoked",
          invitationId,
        );
      });
    },

    async acceptInvitation(input) {
      validate.fields(input, ["invitationToken", "name", "password"]);
      validate.token(input.invitationToken);
      const name = validate.text(input.name, 100);
      const password = validate.password(input.password);
      return transaction(pool, async (client) => {
        const invitation = (
          await client.query(
            `SELECT * FROM invitations WHERE token_hash = $1
          AND accepted_at IS NULL AND revoked_at IS NULL AND expires_at > now() FOR UPDATE`,
            [hashToken(input.invitationToken)],
          )
        ).rows[0];
        if (!invitation) fail(409, "INVITATION_UNAVAILABLE");
        await client.query(
          "SELECT pg_advisory_xact_lock_shared(hashtextextended($1,808))",
          [invitation.school_id],
        );
        const tenant = (
          await client.query(
            "SELECT COALESCE(to_jsonb(s)->>'status','active') AS status FROM schools s WHERE id=$1",
            [invitation.school_id],
          )
        ).rows[0];
        if (!tenant || tenant.status !== "active")
          fail(423, "TENANT_SUSPENDED");
        if (invitation.workspace_payload?.workspace === "student") {
          const studentId = invitation.workspace_payload.scopeIds?.[0];
          if (
            !studentId ||
            !(
              await client.query(
                "SELECT 1 FROM sync_records WHERE school_id=$1 AND entity_type='student' AND entity_id=$2 AND NOT deleted AND payload->>'active'='true'",
                [invitation.school_id, studentId],
              )
            ).rowCount
          )
            fail(409, "REGISTRATION_STUDENT_INACTIVE");
        }
        if (invitation.employee_id) {
          const employee = (
            await client.query(
              "SELECT status,user_id FROM employees WHERE school_id=$1 AND id=$2 FOR UPDATE",
              [invitation.school_id, invitation.employee_id],
            )
          ).rows[0];
          if (!employee || employee.status !== "active" || employee.user_id)
            fail(409, "EMPLOYEE_NOT_INVITABLE");
        }
        const issuer = (
          await client.query(
            `SELECT role,legacy_access FROM memberships WHERE school_id = $1 AND user_id = $2 AND active = true FOR SHARE`,
            [invitation.school_id, invitation.created_by],
          )
        ).rows[0];
        const scopedIssuer =
          invitation.workspace_payload &&
          (
            await client.query(
              "SELECT 1 FROM workspace_assignments WHERE school_id=$1 AND user_id=$2 AND workspace='admin' AND role='super_admin'",
              [invitation.school_id, invitation.created_by],
            )
          ).rowCount;
        if (
          !issuer ||
          (!(issuer.legacy_access && administrators.includes(issuer.role)) &&
            !scopedIssuer)
        )
          fail(409, "INVITATION_UNAVAILABLE");
        let user = (
          await client.query(
            "SELECT id, password_hash FROM users WHERE email = $1 FOR UPDATE",
            [invitation.email],
          )
        ).rows[0];
        if (user) {
          if (!(await verifyPassword(password, user.password_hash)))
            fail(401, "INVALID_CREDENTIALS");
        } else {
          user = { id: randomUUID() };
          await client.query(
            "INSERT INTO users(id, email, name, password_hash) VALUES ($1, $2, $3, $4)",
            [user.id, invitation.email, name, await hashPassword(password)],
          );
        }
        // Existing/deactivated members must be managed explicitly, never reactivated by an old invitation.
        if (
          (
            await client.query(
              "SELECT 1 FROM memberships WHERE school_id = $1 AND user_id = $2",
              [invitation.school_id, user.id],
            )
          ).rowCount
        ) {
          fail(409, "MEMBERSHIP_EXISTS");
        }
        await client.query(
          "INSERT INTO memberships(school_id, user_id, role) VALUES ($1, $2, $3)",
          [invitation.school_id, user.id, invitation.role],
        );
        if (invitation.workspace_payload) {
          const a = invitation.workspace_payload;
          await client.query(
            "UPDATE memberships SET legacy_access=false WHERE school_id=$1 AND user_id=$2",
            [invitation.school_id, user.id],
          );
          await client.query(
            "INSERT INTO workspace_assignments(school_id,user_id,workspace,role,scope_ids) VALUES($1,$2,$3,$4,$5)",
            [invitation.school_id, user.id, a.workspace, a.role, a.scopeIds],
          );
        }
        await client.query(
          "UPDATE invitations SET accepted_at = now() WHERE id = $1",
          [invitation.id],
        );
        if (invitation.employee_id) {
          await client.query(
            "UPDATE employees SET user_id=$3,version=version+1,updated_at=now() WHERE school_id=$1 AND id=$2",
            [invitation.school_id, invitation.employee_id, user.id],
          );
          await audit(
            client,
            invitation.school_id,
            user.id,
            "employee.account-activated",
            invitation.employee_id,
            {},
          );
        }
        await audit(
          client,
          invitation.school_id,
          user.id,
          "invitation.accepted",
          invitation.id,
        );
        return {
          userId: user.id,
          schoolId: invitation.school_id,
          role: invitation.role,
        };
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
