import { createHash } from "node:crypto";
import { WEB_CONTEXT, authorizeWebAdmin } from "./web-context.js";
import { hashToken } from "./security.js";
import { canonicalAcademic } from "./domain/academics.js";
import { appearanceRecord, appearanceTheme } from "./domain/appearance.js";
import { fail } from "./errors.js";
import * as v from "./validation.js";
export function createAppearanceService(pool, { withSchool }) {
  const within = (token, s, context, write, work) =>
    withSchool(
      token,
      s,
      false,
      async (c, user, m) => {
        if (write)
          await authorizeWebAdmin(c, token, s, user.user_id, m, context);
        else {
          if (
            !context?.[WEB_CONTEXT] ||
            !["admin", "tutor", "student"].includes(context.workspace)
          )
            fail(403, "WORKSPACE_FORBIDDEN");
          if (
            !(
              await c.query(
                "SELECT 1 FROM browser_sessions WHERE token_hash=$1 AND audience='tenant'",
                [hashToken(token)],
              )
            ).rowCount
          )
            fail(401, "UNAUTHORIZED");
          if (context.legacy) {
            if (
              context.workspace !== "admin" ||
              m.role !== "owner" ||
              !m.legacy_access
            )
              fail(403, "FORBIDDEN");
          } else if (
            !(
              await c.query(
                "SELECT 1 FROM workspace_assignments WHERE school_id=$1 AND user_id=$2 AND workspace=$3",
                [s, user.user_id, context.workspace],
              )
            ).rowCount
          )
            fail(403, "WORKSPACE_FORBIDDEN");
        }
        return work(c, user.user_id, m);
      },
      true,
    );
  return {
    appearance(token, s, context) {
      return within(token, s, context, false, async (c, actor, m) => {
        const canManage =
          context.workspace === "admin" &&
          (context.legacy
            ? m.role === "owner"
            : (
                await c.query(
                  "SELECT 1 FROM workspace_assignments WHERE school_id=$1 AND user_id=$2 AND workspace='admin' AND role='super_admin'",
                  [s, actor],
                )
              ).rowCount > 0);
        return { ...(await appearanceRecord(c, s)), canManage };
      });
    },
    appearanceSave(token, s, context, input) {
      v.fields(input, ["operationId", "version", "theme"]);
      v.uuid(input.operationId);
      if (
        !Number.isSafeInteger(input.version) ||
        input.version < 0 ||
        input.version >= 2147483646
      )
        fail(400, "INVALID_INPUT");
      const theme = appearanceTheme(input.theme);
      const requestHash = createHash("sha256")
        .update(JSON.stringify(canonicalAcademic(input)))
        .digest("hex");
      return within(token, s, context, true, async (c, actor) => {
        await c.query(
          "SELECT pg_advisory_xact_lock(hashtextextended($1,910))",
          [s],
        );
        const old = (
          await c.query(
            "SELECT * FROM appearance_commands WHERE school_id=$1 AND operation_id=$2",
            [s, input.operationId],
          )
        ).rows[0];
        if (old) {
          if (old.actor_id !== actor || old.request_hash !== requestHash)
            fail(409, "OPERATION_REUSED");
          return { ...old.response, replayed: true };
        }
        const before = await appearanceRecord(c, s);
        if (before.version !== input.version) fail(409, "STALE_APPEARANCE");
        await c.query(
          "INSERT INTO institution_appearance(school_id,payload,updated_by) VALUES($1,$2,$3) ON CONFLICT(school_id) DO UPDATE SET version=institution_appearance.version+1,payload=$2,updated_by=$3,updated_at=now()",
          [s, theme, actor],
        );
        const result = { version: before.version + 1, theme };
        await c.query(
          "INSERT INTO audit_events(school_id,actor_id,event,entity_id,details) VALUES($1,$2,'appearance.updated',$1,$3)",
          [s, actor, { before, after: result }],
        );
        await c.query(
          "INSERT INTO appearance_commands(school_id,operation_id,actor_id,request_hash,response) VALUES($1,$2,$3,$4,$5)",
          [s, input.operationId, actor, requestHash, result],
        );
        return result;
      });
    },
  };
}
