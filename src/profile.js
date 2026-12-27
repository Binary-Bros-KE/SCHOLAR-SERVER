import { fail } from "./errors.js";
import * as v from "./validation.js";
import { hashPassword, hashToken, verifyPassword } from "./security.js";
import { WEB_CONTEXT } from "./web-context.js";

// Everyone's own account settings: their display name and password, whatever dashboard they use.
export function createProfileService(pool, { withSchool }) {
  const one = async (c, sql, args) => (await c.query(sql, args)).rows[0];
  const within = (token, s, context, work) =>
    withSchool(
      token,
      s,
      false,
      async (c, user) => {
        if (!context?.[WEB_CONTEXT]) fail(403, "FORBIDDEN");
        if (!(await one(c, "SELECT 1 FROM browser_sessions WHERE token_hash=$1", [hashToken(token)]))) fail(401, "UNAUTHORIZED");
        return work(c, user);
      },
      true,
    );
  return {
    profile(token, s, context) {
      return within(token, s, context, async (c, user) => {
        const a = await one(c, "SELECT workspace,role,scope_ids FROM workspace_assignments WHERE school_id=$1 AND user_id=$2 LIMIT 1", [s, user.user_id]);
        const employee = await one(
          c,
          "SELECT employee_number AS number,phone,position FROM employees WHERE school_id=$1 AND user_id=$2",
          [s, user.user_id],
        );
        const student =
          a?.workspace === "student"
            ? await one(
                c,
                `SELECT r.payload->>'admissionNumber' AS number,
                  (SELECT a.payload->>'phone' FROM student_admissions a WHERE a.school_id=r.school_id AND a.student_id=r.entity_id ORDER BY a.created_at DESC LIMIT 1) AS phone
                 FROM sync_records r WHERE r.school_id=$1 AND r.entity_type='student' AND r.entity_id=$2`,
                [s, a.scope_ids[0]],
              )
            : null;
        const school = await one(c, "SELECT name FROM schools WHERE id=$1", [s]);
        const photo = (await one(c, "SELECT photo FROM users WHERE id=$1", [user.user_id]))?.photo ?? null;
        return {
          name: user.name,
          email: user.email,
          institution: school?.name ?? "",
          workspace: a?.workspace ?? null,
          role: a?.role ?? null,
          number: student?.number ?? employee?.number ?? null,
          phone: student?.phone ?? employee?.phone ?? null,
          position: employee?.position ?? null,
          photo,
        };
      });
    },
    profileCommand(token, s, context, input) {
      v.fields(input, ["action", "input"]);
      const body = input.input;
      if (!body || typeof body !== "object" || Array.isArray(body)) fail(400, "INVALID_INPUT");
      return within(token, s, context, async (c, user) => {
        if (input.action === "profile.update") {
          v.fields(body, ["name"]);
          const name = typeof body.name === "string" ? body.name.trim().replace(/\s+/g, " ") : "";
          if (!name || name.length > 120) fail(400, "PROFILE_INVALID_NAME");
          await c.query("UPDATE users SET name=$2 WHERE id=$1", [user.user_id, name]);
          await c.query("INSERT INTO audit_events(school_id,actor_id,event,entity_id,details) VALUES($1,$2,$3,$4,$5)", [s, user.user_id, "profile.updated", user.user_id, {}]);
          return { name };
        }
        if (input.action === "photo.update") {
          v.fields(body, ["photo"]);
          // A small image the browser has already resized; null removes it.
          const photo = body.photo;
          if (photo !== null && (typeof photo !== "string" || photo.length > 200000 || !/^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/]+=*$/.test(photo)))
            fail(400, "PROFILE_INVALID_PHOTO");
          await c.query("UPDATE users SET photo=$2 WHERE id=$1", [user.user_id, photo]);
          await c.query("INSERT INTO audit_events(school_id,actor_id,event,entity_id,details) VALUES($1,$2,$3,$4,$5)", [s, user.user_id, photo ? "profile.photo-changed" : "profile.photo-removed", user.user_id, {}]);
          return { photo };
        }
        if (input.action === "password.change") {
          v.fields(body, ["currentPassword", "newPassword"]);
          if (typeof body.currentPassword !== "string" || !body.currentPassword) fail(400, "INVALID_INPUT");
          const next = v.password(body.newPassword);
          const row = await one(c, "SELECT password_hash FROM users WHERE id=$1 FOR UPDATE", [user.user_id]);
          if (!(await verifyPassword(body.currentPassword, row.password_hash))) fail(400, "PROFILE_WRONG_PASSWORD");
          await c.query("UPDATE users SET password_hash=$2 WHERE id=$1", [user.user_id, await hashPassword(next)]);
          // Other signed-in devices sign out; this one stays signed in.
          await c.query("UPDATE sessions SET revoked_at=now() WHERE user_id=$1 AND token_hash<>$2 AND revoked_at IS NULL", [user.user_id, hashToken(token)]);
          await c.query("INSERT INTO audit_events(school_id,actor_id,event,entity_id,details) VALUES($1,$2,$3,$4,$5)", [s, user.user_id, "profile.password-changed", user.user_id, {}]);
          return { changed: true };
        }
        fail(400, "INVALID_INPUT");
      });
    },
  };
}
