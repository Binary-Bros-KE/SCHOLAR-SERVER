import { randomUUID } from "node:crypto";
import { transaction } from "./database.js";
import { fail } from "./errors.js";
import * as validate from "./validation.js";
import { hashToken, issueToken, hashPassword } from "./security.js";
import {
  projectWorkspace,
  workspaceActions,
  workspaceRole,
  ACCESS_POLICY_VERSION,
} from "./domain/access.js";

export function createWorkspaceService(
  pool,
  { withSchool, session, offlineSigner, deliver },
) {
  const within = (token, schoolId, work) =>
    withSchool(token, schoolId, false, work, true);
  async function audit(c, schoolId, actor, event, subject, details = {}) {
    await c.query(
      "INSERT INTO audit_events(school_id,actor_id,event,entity_id,details) VALUES($1,$2,$3,$4,$5)",
      [schoolId, actor, event, subject, details],
    );
  }
  async function manager(c, schoolId, actor, membership, context) {
    const grant = (
      await c.query(
        "SELECT 1 FROM workspace_assignments WHERE school_id=$1 AND user_id=$2 AND workspace='admin' AND role='super_admin'",
        [schoolId, actor],
      )
    ).rowCount;
    if (membership.role === "owner" && membership.legacy_access) return;
    if (!grant) fail(403, "FORBIDDEN");
    if (context?.workspace !== "admin") fail(403, "ADMIN_CONTEXT_REQUIRED");
    await device(
      c,
      schoolId,
      actor,
      context.deviceId,
      context.deviceToken,
      "admin",
    );
  }
  async function assignment(c, schoolId, userId, workspace) {
    if (!["admin", "tutor", "student"].includes(workspace))
      fail(404, "NOT_FOUND");
    const row = (
      await c.query(
        "SELECT role,scope_ids FROM workspace_assignments WHERE school_id=$1 AND user_id=$2 AND workspace=$3",
        [schoolId, userId, workspace],
      )
    ).rows[0];
    if (!row) fail(403, "WORKSPACE_FORBIDDEN");
    return { workspace, role: row.role, scopeIds: row.scope_ids };
  }
  async function device(c, schoolId, userId, deviceId, deviceToken, workspace) {
    validate.uuid(deviceId);
    validate.token(deviceToken);
    if (
      !(
        await c.query(
          "SELECT 1 FROM devices WHERE school_id=$1 AND user_id=$2 AND id=$3 AND token_hash=$4 AND revoked_at IS NULL AND workspace=$5",
          [schoolId, userId, deviceId, hashToken(deviceToken), workspace],
        )
      ).rowCount
    )
      fail(401, "INVALID_DEVICE");
  }
  async function checkedInput(c, schoolId, input) {
    validate.fields(input, ["workspace", "role", "scopeIds"]);
    if (
      !workspaceRole(input.workspace, input.role) ||
      !Array.isArray(input.scopeIds) ||
      input.scopeIds.length > 500 ||
      new Set(input.scopeIds).size !== input.scopeIds.length
    )
      fail(400, "INVALID_ASSIGNMENT");
    for (const id of input.scopeIds) validate.uuid(id);
    if (input.workspace === "student" && input.scopeIds.length !== 1)
      fail(400, "INVALID_STUDENT_LINK");
    if (
      ["super_admin", "accountant", "reception", "auditor"].includes(
        input.role,
      ) &&
      input.scopeIds.length
    )
      fail(400, "INVALID_SCOPE");
    const type =
      input.workspace === "student" || input.role === "registrar"
        ? "student"
        : "class";
    if (
      input.scopeIds.length &&
      (
        await c.query(
          "SELECT entity_id FROM sync_records WHERE school_id=$1 AND entity_type=$2 AND entity_id=ANY($3::uuid[]) AND NOT deleted",
          [schoolId, type, input.scopeIds],
        )
      ).rowCount !== input.scopeIds.length
    )
      fail(400, "INVALID_SCOPE");
    return input;
  }
  return {
    async workspaces(token) {
      return transaction(pool, async (c) => {
        const user = await session(c, token);
        const memberships = (
          await c.query(
            "SELECT m.school_id,m.role,m.legacy_access,s.name FROM memberships m JOIN schools s ON s.id=m.school_id WHERE m.user_id=$1 AND m.active AND COALESCE(to_jsonb(s)->>'status','active')='active' ORDER BY m.school_id",
            [user.user_id],
          )
        ).rows;
        const choices = [];
        for (const m of memberships) {
          if (m.legacy_access)
            choices.push({
              schoolId: m.school_id,
              institution: m.name,
              workspace: "admin",
              role: m.role,
              institutionOwner: m.role === "owner",
              legacy: true,
            });
          for (const a of (
            await c.query(
              "SELECT workspace,role FROM workspace_assignments WHERE school_id=$1 AND user_id=$2 ORDER BY workspace",
              [m.school_id, user.user_id],
            )
          ).rows)
            choices.push({
              schoolId: m.school_id,
              institution: m.name,
              ...a,
              institutionOwner: m.role === "owner",
              legacy: false,
            });
        }
        return {
          user: { id: user.user_id, name: user.name, email: user.email },
          choices,
        };
      });
    },
    async assignWorkspace(token, schoolId, userId, input, context) {
      validate.uuid(userId);
      return within(token, schoolId, async (c, actor, membership) => {
        await manager(c, schoolId, actor.user_id, membership, context);
        if (
          (
            await c.query(
              "SELECT 1 FROM employees WHERE school_id=$1 AND user_id=$2 AND status<>'active'",
              [schoolId, userId],
            )
          ).rowCount
        )
          fail(409, "EMPLOYEE_INACTIVE");
        const value = await checkedInput(c, schoolId, input);
        // Serialize changes institution-wide, including simultaneous final-admin removals.
        await c.query("SELECT id FROM schools WHERE id=$1 FOR UPDATE", [
          schoolId,
        ]);
        const target = (
          await c.query(
            "SELECT role,active FROM memberships WHERE school_id=$1 AND user_id=$2 FOR UPDATE",
            [schoolId, userId],
          )
        ).rows[0];
        if (!target) fail(404, "NOT_FOUND");
        if (target.role === "owner") fail(403, "OWNER_PROTECTED");
        if (actor.user_id === userId) fail(409, "CANNOT_CHANGE_SELF");
        await c.query(
          "INSERT INTO workspace_assignments(school_id,user_id,workspace,role,scope_ids) VALUES($1,$2,$3,$4,$5) ON CONFLICT(school_id,user_id,workspace) DO UPDATE SET role=EXCLUDED.role,scope_ids=EXCLUDED.scope_ids",
          [schoolId, userId, value.workspace, value.role, value.scopeIds],
        );
        await c.query(
          "UPDATE memberships SET legacy_access=false,access_revision=access_revision+1 WHERE school_id=$1 AND user_id=$2",
          [schoolId, userId],
        );
        await c.query(
          "DELETE FROM workspace_snapshots WHERE school_id=$1 AND user_id=$2",
          [schoolId, userId],
        );
        await audit(
          c,
          schoolId,
          actor.user_id,
          "workspace.assigned",
          userId,
          value,
        );
        return { userId, ...value };
      });
    },
    async inviteWorkspace(token, schoolId, input, context) {
      validate.fields(input, ["email", "assignment"]);
      const email = validate.email(input.email);
      return within(token, schoolId, async (c, actor, membership) => {
        await manager(c, schoolId, actor.user_id, membership, context);
        const value = await checkedInput(c, schoolId, input.assignment);
        const invitationToken = issueToken(),
          id = randomUUID();
        await c.query(
          "INSERT INTO invitations(id,school_id,email,role,token_hash,created_by,expires_at,workspace_payload) VALUES($1,$2,$3,'staff',$4,$5,now()+interval '24 hours',$6)",
          [
            id,
            schoolId,
            email,
            hashToken(invitationToken),
            actor.user_id,
            value,
          ],
        );
        await audit(c, schoolId, actor.user_id, "workspace.invited", id, {
          workspace: value.workspace,
          role: value.role,
        });
        return {
          id,
          invitationToken,
          delivery: "operator-handoff",
          expiresInHours: 24,
        };
      });
    },
    async workspaceDevice(token, schoolId, workspace, input) {
      validate.fields(input, ["deviceId", "name"]);
      validate.uuid(input.deviceId);
      const name = validate.text(input.name, 100);
      return within(token, schoolId, async (c, user) => {
        await assignment(c, schoolId, user.user_id, workspace);
        const old = (
          await c.query(
            "SELECT user_id,revoked_at,workspace FROM devices WHERE school_id=$1 AND id=$2 FOR UPDATE",
            [schoolId, input.deviceId],
          )
        ).rows[0];
        if (
          old &&
          (old.user_id !== user.user_id ||
            old.revoked_at ||
            (old.workspace && old.workspace !== workspace))
        )
          fail(403, "INVALID_DEVICE");
        const deviceToken = issueToken();
        if (old)
          await c.query(
            "UPDATE devices SET token_hash=$3,name=$4,workspace=$5 WHERE school_id=$1 AND id=$2",
            [schoolId, input.deviceId, hashToken(deviceToken), name, workspace],
          );
        else
          await c.query(
            "INSERT INTO devices(id,school_id,user_id,name,token_hash,workspace) VALUES($1,$2,$3,$4,$5,$6)",
            [
              input.deviceId,
              schoolId,
              user.user_id,
              name,
              hashToken(deviceToken),
              workspace,
            ],
          );
        await audit(
          c,
          schoolId,
          user.user_id,
          "workspace.device-authorized",
          input.deviceId,
          { workspace },
        );
        return { deviceId: input.deviceId, deviceToken };
      });
    },
    async workspaceSnapshot(
      token,
      schoolId,
      workspace,
      deviceId,
      deviceToken,
      input,
    ) {
      validate.fields(input, ["snapshotId", "offset"], []);
      const offset = input.offset ?? 0;
      if (!Number.isSafeInteger(offset) || offset < 0)
        fail(400, "INVALID_CURSOR");
      return within(token, schoolId, async (c, user, membership) => {
        await device(
          c,
          schoolId,
          user.user_id,
          deviceId,
          deviceToken,
          workspace,
        );
        const a = await assignment(c, schoolId, user.user_id, workspace);
        if (!offlineSigner) fail(503, "OFFLINE_SIGNER_NOT_CONFIGURED");
        let snapshot;
        if (input.snapshotId) {
          validate.uuid(input.snapshotId);
          snapshot = (
            await c.query(
              "SELECT id,records,revision FROM workspace_snapshots WHERE id=$1 AND school_id=$2 AND user_id=$3 AND device_id=$4 AND workspace=$5 AND revision=$6 AND expires_at>now()",
              [
                input.snapshotId,
                schoolId,
                user.user_id,
                deviceId,
                workspace,
                membership.access_revision,
              ],
            )
          ).rows[0];
          if (!snapshot) fail(409, "SNAPSHOT_EXPIRED_OR_SCOPE_CHANGED");
        } else {
          if (offset !== 0) fail(400, "INVALID_CURSOR");
          // One statement provides the roster/reference view at a consistent MVCC point.
          const rows = (
            await c.query(
              'SELECT entity_id AS "entityId",entity_type AS "entityType",version,payload,deleted FROM sync_records WHERE school_id=$1 ORDER BY entity_type,entity_id',
              [schoolId],
            )
          ).rows;
          const records = projectWorkspace(rows, a);
          snapshot = {
            id: randomUUID(),
            records,
            revision: membership.access_revision,
          };
          await c.query(
            "DELETE FROM workspace_snapshots WHERE expires_at<=now() OR (school_id=$1 AND user_id=$2 AND device_id=$3 AND workspace=$4)",
            [schoolId, user.user_id, deviceId, workspace],
          );
          await c.query(
            "INSERT INTO workspace_snapshots(id,school_id,user_id,device_id,workspace,revision,records) VALUES($1,$2,$3,$4,$5,$6,$7)",
            [
              snapshot.id,
              schoolId,
              user.user_id,
              deviceId,
              workspace,
              snapshot.revision,
              JSON.stringify(records),
            ],
          );
        }
        if (offset > snapshot.records.length) fail(400, "INVALID_CURSOR");
        const records = snapshot.records.slice(offset, offset + 100);
        const nextOffset = offset + records.length;
        const claims = {
          workspace,
          profileId: deviceId,
          policyVersion: ACCESS_POLICY_VERSION,
          revision: membership.access_revision,
          scopes: a.scopeIds,
          actions: workspaceActions(a.role),
          workspaceRole: a.role,
        };
        return {
          snapshotId: snapshot.id,
          revision: snapshot.revision,
          records,
          nextOffset,
          hasMore: nextOffset < snapshot.records.length,
          offlineGrant: offlineSigner.issue({
            userId: user.user_id,
            schoolId,
            deviceId,
            role: "viewer",
            ...claims,
          }),
        };
      });
    },
    async issueRecovery(token, emailInput) {
      // Delivered only to the account holder through the encrypted outbox.
      const email = validate.email(emailInput);
      return transaction(pool, async (c) => {
        const actor = await session(c, token);
        const target = (
          await c.query("SELECT id FROM users WHERE email=$1", [email])
        ).rows[0];
        if (!target) fail(404, "NOT_FOUND");
        const shared = (
          await c.query(
            "SELECT a.school_id FROM memberships a JOIN memberships b ON b.school_id=a.school_id WHERE a.user_id=$1 AND a.active AND a.role='owner' AND b.user_id=$2 AND b.active",
            [actor.user_id, target.id],
          )
        ).rows;
        // Global passwords affect all memberships: only self or an operator-owned single institution account.
        const count = Number(
          (
            await c.query(
              "SELECT count(*) FROM memberships WHERE user_id=$1",
              [target.id],
            )
          ).rows[0].count,
        );
        if (actor.user_id !== target.id && (shared.length !== 1 || count !== 1))
          fail(403, "FORBIDDEN");
        const recoveryToken = issueToken();
        await c.query(
          "UPDATE password_recovery SET consumed_at=now() WHERE user_id=$1 AND consumed_at IS NULL",
          [target.id],
        );
        await c.query(
          "INSERT INTO password_recovery(token_hash,user_id) VALUES($1,$2)",
          [hashToken(recoveryToken), target.id],
        );
        await deliver(c, {
          recipient: email,
          kind: "password-recovery",
          token: recoveryToken,
          schoolId: shared[0]?.school_id ?? null,
          expiresAt: new Date(Date.now() + 30 * 60000),
        });
        for (const s of shared)
          await audit(
            c,
            s.school_id,
            actor.user_id,
            "access.recovery-issued",
            target.id,
          );
        return { delivery: "queued", expiresInMinutes: 30 };
      });
    },
    async recoverPassword(input) {
      validate.fields(input, ["recoveryToken", "password"]);
      validate.token(input.recoveryToken);
      const password = validate.password(input.password);
      const passwordHash = await hashPassword(password);
      return transaction(pool, async (c) => {
        const row = (
          await c.query(
            "SELECT user_id FROM password_recovery WHERE token_hash=$1 AND consumed_at IS NULL AND expires_at>clock_timestamp() FOR UPDATE",
            [hashToken(input.recoveryToken)],
          )
        ).rows[0];
        if (!row) fail(409, "RECOVERY_UNAVAILABLE");
        await c.query("UPDATE users SET password_hash=$2 WHERE id=$1", [
          row.user_id,
          passwordHash,
        ]);
        await c.query(
          "UPDATE password_recovery SET consumed_at=now() WHERE user_id=$1",
          [row.user_id],
        );
        await c.query(
          "UPDATE sessions SET revoked_at=COALESCE(revoked_at,now()) WHERE user_id=$1",
          [row.user_id],
        );
        await c.query(
          "UPDATE devices SET revoked_at=COALESCE(revoked_at,now()) WHERE user_id=$1",
          [row.user_id],
        );
        await c.query(
          "UPDATE memberships SET access_revision=access_revision+1 WHERE user_id=$1",
          [row.user_id],
        );
        await c.query(
          "INSERT INTO audit_events(school_id,actor_id,event,entity_id,details) SELECT school_id,$1,'access.password-recovered',$1,'{}'::jsonb FROM memberships WHERE user_id=$1",
          [row.user_id],
        );
        await c.query(
          "INSERT INTO platform_audit(actor_id,event,subject_id,reason) SELECT $1,'operator.password-recovered',$1,'Account recovery token verified; sessions revoked and MFA retained' WHERE EXISTS(SELECT 1 FROM platform_operators WHERE user_id=$1)",
          [row.user_id],
        );
        return { recovered: true };
      });
    },
  };
}
