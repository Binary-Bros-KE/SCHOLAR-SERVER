import { authorizeWebAdmin } from "./web-context.js";
import { admissionSettingsInput } from "./domain/admission-settings.js";
import { loadAdmissionSettings, sealMailPassword } from "./application-mail.js";
import { fail } from "./errors.js";
import * as v from "./validation.js";

// The admission deposit rule and the institution's outgoing mail server.
export function createAdmissionSettingsService(pool, { withSchool, securityKey, mailer }) {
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
  const view = ({ version, settings, sealed }) => ({ version, settings, passwordSet: Boolean(sealed) });
  return {
    admissionSettings(token, s, context) {
      return within(token, s, context, async (c) => view(await loadAdmissionSettings(c, s)));
    },
    admissionSettingsSave(token, s, context, input) {
      v.fields(input, ["version", "settings"]);
      if (!Number.isSafeInteger(input.version) || input.version < 0 || input.version >= 2147483646)
        fail(400, "INVALID_INPUT");
      const { settings, password } = admissionSettingsInput(input.settings);
      return within(token, s, context, async (c, actor) => {
        await c.query("SELECT pg_advisory_xact_lock(hashtextextended($1,916))", [s]);
        const before = await loadAdmissionSettings(c, s);
        if (before.version !== input.version) fail(409, "STALE_ADMISSION_SETTINGS");
        // An empty or missing password keeps the saved one; no username means no login.
        const sealed = !settings.mail.username
          ? null
          : password
            ? sealMailPassword(securityKey, s, password)
            : before.sealed;
        await c.query(
          "INSERT INTO institution_admission_settings(school_id,payload,mail_password_sealed,updated_by) VALUES($1,$2,$3,$4) ON CONFLICT(school_id) DO UPDATE SET version=institution_admission_settings.version+1,payload=$2,mail_password_sealed=$3,updated_by=$4,updated_at=now()",
          [s, settings, sealed, actor],
        );
        // Emails waiting for a mail server are tried again with the new settings.
        await c.query(
          "UPDATE application_emails SET next_attempt_at=now() WHERE school_id=$1 AND status='queued'",
          [s],
        );
        await c.query(
          "INSERT INTO audit_events(school_id,actor_id,event,entity_id,details) VALUES($1,$2,'institution.admission-settings-updated',$1,$3)",
          [s, actor, { before: before.settings, after: settings, passwordChanged: Boolean(password) }],
        );
        return view({ version: before.version + 1, settings, sealed });
      }).then((result) => {
        mailer.kick();
        return result;
      });
    },
    async admissionSettingsTest(token, s, context, input) {
      v.fields(input, ["to"]);
      const to = v.email(input.to);
      const saved = await within(token, s, context, (c) => loadAdmissionSettings(c, s));
      return mailer.sendTest(s, saved.settings, saved.sealed, to);
    },
  };
}
