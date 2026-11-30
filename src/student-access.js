import { randomUUID, createHash } from "node:crypto";
import { issueToken, hashToken } from "./security.js";
import * as v from "./validation.js";
import { fail } from "./errors.js";
import { authorizeWebAdmin } from "./web-context.js";
import { canonicalAcademic } from "./domain/academics.js";
export function createStudentAccessService(pool, { withSchool, deliver }) {
  return {
    async webStudentAccess(token, s, context, input) {
      v.fields(
        input,
        ["operationId", "studentId", "action", "email", "reason"],
        ["operationId", "studentId", "action", "reason"],
      );
      v.uuid(input.operationId);
      v.uuid(input.studentId);
      if (!["invite", "link", "revoke"].includes(input.action))
        fail(400, "INVALID_INPUT");
      v.text(input.reason, 2000);
      return withSchool(
        token,
        s,
        false,
        async (c, user, m) => {
          await authorizeWebAdmin(c, token, s, user.user_id, m, context);
          await c.query(
            "INSERT INTO admission_heads(school_id) VALUES($1) ON CONFLICT DO NOTHING",
            [s],
          );
          await c.query(
            "SELECT revision FROM admission_heads WHERE school_id=$1 FOR UPDATE",
            [s],
          );
          const person = (
            await c.query(
              "SELECT payload FROM sync_records WHERE school_id=$1 AND entity_type='student' AND entity_id=$2 AND NOT deleted",
              [s, input.studentId],
            )
          ).rows[0];
          if (!person) fail(404, "NOT_FOUND");
          const request = { action: "student.access", input },
            hash = createHash("sha256")
              .update(JSON.stringify(canonicalAcademic(request)))
              .digest("hex");
          const old = (
            await c.query(
              "SELECT * FROM registration_commands WHERE school_id=$1 AND operation_id=$2",
              [s, input.operationId],
            )
          ).rows[0];
          if (old) {
            if (old.actor_id !== user.user_id || old.request_hash !== hash)
              fail(409, "OPERATION_REUSED");
            return { ...old.response, replayed: true };
          }
          const linked = (
            await c.query(
              "SELECT user_id FROM workspace_assignments WHERE school_id=$1 AND workspace='student' AND scope_ids=ARRAY[$2::uuid]",
              [s, input.studentId],
            )
          ).rows[0];
          let result = {};
          await c.query(
            "UPDATE invitations SET revoked_at=now() WHERE school_id=$1 AND accepted_at IS NULL AND revoked_at IS NULL AND workspace_payload->>'workspace'='student' AND workspace_payload->'scopeIds' @> $2::jsonb",
            [s, JSON.stringify([input.studentId])],
          );
          if (input.action === "revoke") {
            if (linked) {
              await c.query(
                "DELETE FROM workspace_assignments WHERE school_id=$1 AND user_id=$2 AND workspace='student'",
                [s, linked.user_id],
              );
              await c.query(
                "UPDATE memberships SET access_revision=access_revision+1 WHERE school_id=$1 AND user_id=$2",
                [s, linked.user_id],
              );
              await c.query(
                "UPDATE school_sessions SET revoked_at=now() WHERE school_id=$1 AND session_id IN (SELECT id FROM sessions WHERE user_id=$2)",
                [s, linked.user_id],
              );
            }
            result = { revoked: true };
          } else {
            if (linked) fail(409, "STUDENT_ACCOUNT_EXISTS");
            if (!person.payload.active)
              fail(409, "REGISTRATION_STUDENT_INACTIVE");
            const email = v.email(input.email);
            if (input.action === "invite") {
              if (
                (
                  await c.query(
                    "SELECT 1 FROM users u JOIN memberships m ON m.user_id=u.id WHERE m.school_id=$1 AND u.email=$2",
                    [s, email],
                  )
                ).rowCount
              )
                fail(409, "MEMBERSHIP_EXISTS");
              const invitationToken = issueToken(),
                invitationId = randomUUID();
              await c.query(
                "INSERT INTO invitations(id,school_id,email,role,token_hash,created_by,expires_at,workspace_payload) VALUES($1,$2,$3,'staff',$4,$5,now()+interval '24 hours',$6)",
                [
                  invitationId,
                  s,
                  email,
                  hashToken(invitationToken),
                  user.user_id,
                  {
                    workspace: "student",
                    role: "student",
                    scopeIds: [input.studentId],
                  },
                ],
              );
              await deliver(c, {
                recipient: email,
                kind: "student-activation",
                token: invitationToken,
                schoolId: s,
                expiresAt: new Date(Date.now() + 86400000),
              });
              result = {
                invitationId,
                invitationToken,
                delivery: "operator-handoff",
              };
            } else {
              const target = (
                await c.query(
                  "SELECT u.id FROM users u JOIN memberships m ON m.user_id=u.id WHERE m.school_id=$1 AND m.active AND u.email=$2",
                  [s, email],
                )
              ).rows[0];
              if (!target) fail(404, "NOT_FOUND");
              if (
                (
                  await c.query(
                    "SELECT 1 FROM workspace_assignments WHERE school_id=$1 AND user_id=$2 AND workspace='student'",
                    [s, target.id],
                  )
                ).rowCount
              )
                fail(409, "STUDENT_ACCOUNT_EXISTS");
              await c.query(
                "INSERT INTO workspace_assignments(school_id,user_id,workspace,role,scope_ids) VALUES($1,$2,'student','student',ARRAY[$3::uuid])",
                [s, target.id, input.studentId],
              );
              await c.query(
                "UPDATE memberships SET access_revision=access_revision+1 WHERE school_id=$1 AND user_id=$2",
                [s, target.id],
              );
              result = { linked: true };
            }
          }
          await c.query(
            "INSERT INTO audit_events(school_id,actor_id,event,entity_id,details) VALUES($1,$2,$3,$4,$5)",
            [
              s,
              user.user_id,
              "student.access." + input.action,
              input.studentId,
              { reason: input.reason },
            ],
          );
          const stored = { ...result };
          delete stored.invitationToken;
          await c.query(
            "INSERT INTO registration_commands(school_id,operation_id,actor_id,request_hash,response) VALUES($1,$2,$3,$4,$5)",
            [s, input.operationId, user.user_id, hash, stored],
          );
          return result;
        },
        true,
      );
    },
  };
}
