import { createHash } from "node:crypto";
import { authorizeWebAdmin } from "./web-context.js";
import { canonicalAcademic } from "./domain/academics.js";
import { institutionProfile, institutionRecord } from "./domain/institution-profile.js";
import { fail } from "./errors.js";
import * as v from "./validation.js";

export function createInstitutionService(pool, { withSchool }) {
  const within = (token, s, context, work) =>
    withSchool(
      token,
      s,
      false,
      async (c, user, m) => {
        await authorizeWebAdmin(c, token, s, user.user_id, m, context);
        return work(c, user.user_id);
      },
      true,
    );
  return {
    institution(token, s, context) {
      return within(token, s, context, (c) => institutionRecord(c, s));
    },
    institutionSave(token, s, context, input) {
      v.fields(input, ["operationId", "version", "profile"]);
      v.uuid(input.operationId);
      if (
        !Number.isSafeInteger(input.version) ||
        input.version < 0 ||
        input.version >= 2147483646
      )
        fail(400, "INVALID_INPUT");
      const profile = institutionProfile(input.profile);
      const requestHash = createHash("sha256")
        .update(JSON.stringify(canonicalAcademic(input)))
        .digest("hex");
      return within(token, s, context, async (c, actor) => {
        await c.query("SELECT pg_advisory_xact_lock(hashtextextended($1,913))", [s]);
        const old = (
          await c.query(
            "SELECT * FROM institution_profile_commands WHERE school_id=$1 AND operation_id=$2",
            [s, input.operationId],
          )
        ).rows[0];
        if (old) {
          if (old.actor_id !== actor || old.request_hash !== requestHash)
            fail(409, "OPERATION_REUSED");
          return { ...old.response, replayed: true };
        }
        const before = await institutionRecord(c, s);
        if (before.version !== input.version) fail(409, "STALE_INSTITUTION_PROFILE");
        await c.query(
          "INSERT INTO institution_profiles(school_id,payload,updated_by) VALUES($1,$2,$3) ON CONFLICT(school_id) DO UPDATE SET version=institution_profiles.version+1,payload=$2,updated_by=$3,updated_at=now()",
          [s, profile, actor],
        );
        const result = { version: before.version + 1, profile };
        // Images are omitted from the audit trail to keep it compact.
        const summary = ({ logo, favicon, ...rest }) => ({ ...rest, logo: !!logo, favicon: !!favicon });
        await c.query(
          "INSERT INTO audit_events(school_id,actor_id,event,entity_id,details) VALUES($1,$2,'institution.profile-updated',$1,$3)",
          [s, actor, { before: summary(before.profile), after: summary(profile) }],
        );
        // The command log keeps the response small; clients reload the profile after saving.
        await c.query(
          "INSERT INTO institution_profile_commands(school_id,operation_id,actor_id,request_hash,response) VALUES($1,$2,$3,$4,$5)",
          [s, input.operationId, actor, requestHash, { version: result.version }],
        );
        return result;
      });
    },
  };
}
