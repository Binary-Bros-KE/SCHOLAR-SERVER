import { createHash } from "node:crypto";
import { WEB_CONTEXT, authorizeWebAdmin } from "./web-context.js";
import { hashToken } from "./security.js";
import { canonicalAcademic } from "./domain/academics.js";
import { appearanceRecord, appearanceTheme } from "./domain/appearance.js";
import { fail } from "./errors.js";
import * as v from "./validation.js";
import { transaction } from "./database.js";
const MAX_SIGN_IN_IMAGE = 2621440;
// Only real JPEG, PNG and WebP files are stored: the declared type must match the file's bytes.
export const IMAGE_SIGNATURES = {
  "image/jpeg": (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff,
  "image/png": (b) => b.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])),
  "image/webp": (b) => b.subarray(0, 4).toString("latin1") === "RIFF" && b.subarray(8, 12).toString("latin1") === "WEBP",
};
function signInImage(input) {
  if (input === null) return null;
  if (!input || typeof input !== "object") fail(400, "INVALID_SIGN_IN_IMAGE");
  v.fields(input, ["contentType", "data"]);
  if (!IMAGE_SIGNATURES[input.contentType] || typeof input.data !== "string" || !/^[A-Za-z0-9+/]+={0,2}$/.test(input.data))
    fail(400, "INVALID_SIGN_IN_IMAGE");
  const data = Buffer.from(input.data, "base64");
  if (data.length > MAX_SIGN_IN_IMAGE) fail(413, "SIGN_IN_IMAGE_TOO_LARGE");
  if (!IMAGE_SIGNATURES[input.contentType](data)) fail(400, "INVALID_SIGN_IN_IMAGE");
  return { contentType: input.contentType, data };
}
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
    // Upload ({ contentType, data: base64 }) or remove (null) the school's sign-in photo.
    signInImageSave(token, s, context, input) {
      v.fields(input, ["operationId", "image"]);
      v.uuid(input.operationId);
      const image = signInImage(input.image);
      const requestHash = createHash("sha256")
        .update(JSON.stringify({ operationId: input.operationId, type: image?.contentType ?? null }))
        .update(image?.data ?? Buffer.alloc(0))
        .digest("hex");
      return within(token, s, context, true, async (c, actor) => {
        await c.query("SELECT pg_advisory_xact_lock(hashtextextended($1,910))", [s]);
        const old = (
          await c.query("SELECT * FROM appearance_commands WHERE school_id=$1 AND operation_id=$2", [s, input.operationId])
        ).rows[0];
        if (old) {
          if (old.actor_id !== actor || old.request_hash !== requestHash) fail(409, "OPERATION_REUSED");
          return { ...old.response, replayed: true };
        }
        const before = (
          await c.query("SELECT version,data IS NOT NULL AS custom FROM sign_in_images WHERE school_id=$1", [s])
        ).rows[0];
        const version = (
          await c.query(
            "INSERT INTO sign_in_images(school_id,content_type,data,updated_by) VALUES($1,$2,$3,$4) ON CONFLICT(school_id) DO UPDATE SET version=sign_in_images.version+1,content_type=$2,data=$3,updated_by=$4,updated_at=now() RETURNING version",
            [s, image?.contentType ?? null, image?.data ?? null, actor],
          )
        ).rows[0].version;
        const result = { signInImage: image ? version : null };
        await c.query(
          "INSERT INTO audit_events(school_id,actor_id,event,entity_id,details) VALUES($1,$2,'appearance.sign-in-image',$1,$3)",
          [s, actor, { before: before?.custom ? before.version : null, after: result.signInImage, bytes: image?.data.length ?? 0 }],
        );
        await c.query(
          "INSERT INTO appearance_commands(school_id,operation_id,actor_id,request_hash,response) VALUES($1,$2,$3,$4,$5)",
          [s, input.operationId, actor, requestHash, result],
        );
        return result;
      });
    },
    // Public: the sign-in page shows it before anyone signs in.
    publicSignInImage(schoolId) {
      v.uuid(schoolId);
      return transaction(pool, async (c) => {
        const school = (await c.query("SELECT id FROM schools WHERE id=$1 AND status='active'", [schoolId])).rows[0];
        if (!school) fail(404, "TENANT_NOT_FOUND");
        const image = (
          await c.query(
            "SELECT content_type,data,version FROM sign_in_images WHERE school_id=$1 AND data IS NOT NULL",
            [school.id],
          )
        ).rows[0];
        if (!image) fail(404, "NOT_FOUND");
        return { contentType: image.content_type, data: image.data, version: image.version };
      });
    },
    // Public: the school's logo or favicon from System > Institution, shown before sign-in too.
    publicBrandImage(schoolId, kind) {
      v.uuid(schoolId);
      if (!["logo", "favicon"].includes(kind)) fail(400, "INVALID_INPUT");
      return transaction(pool, async (c) => {
        const school = (await c.query("SELECT id FROM schools WHERE id=$1 AND status='active'", [schoolId])).rows[0];
        if (!school) fail(404, "TENANT_NOT_FOUND");
        const row = (
          await c.query("SELECT version,payload->>$2 AS image FROM institution_profiles WHERE school_id=$1", [school.id, kind])
        ).rows[0];
        // Stored as validated data URLs (PNG, JPEG or WebP only).
        const m = /^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/]+={0,2})$/.exec(row?.image ?? "");
        if (!m) fail(404, "NOT_FOUND");
        return { contentType: m[1], data: Buffer.from(m[2], "base64"), version: row.version };
      });
    },
  };
}
