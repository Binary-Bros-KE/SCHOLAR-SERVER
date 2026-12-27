import { randomUUID } from "node:crypto";
import { WEB_CONTEXT } from "./web-context.js";
import { hashToken } from "./security.js";
import { fail } from "./errors.js";
import * as v from "./validation.js";
import { pushEndpoint } from "./push.js";

// In-app notifications, shown under the bell in the top bar. The actions that matter to someone
// add them in the same transaction: a quiz published, results released, a payment recorded,
// a certificate issued, answers waiting to be marked. `page` is the sidebar page that opens.
export async function notifyUsers(c, s, userIds, { kind, title, body = "", page = null }) {
  const ids = [...new Set(userIds.filter(Boolean))];
  for (const id of ids)
    await c.query("INSERT INTO notifications(school_id,id,user_id,kind,title,body,page) VALUES($1,$2,$3,$4,$5,$6,$7)", [
      s,
      randomUUID(),
      id,
      kind,
      title.slice(0, 200),
      body.slice(0, 1000),
      page,
    ]);
}
// The logins of these students (a student's login is scoped to their student record).
export async function studentUsers(c, s, studentIds) {
  if (!studentIds.length) return [];
  return (
    await c.query("SELECT user_id FROM workspace_assignments WHERE school_id=$1 AND workspace='student' AND scope_ids[1]=ANY($2::uuid[])", [s, studentIds])
  ).rows.map((r) => r.user_id);
}
// The current members of a cohort, as logins.
export async function cohortStudentUsers(c, s, cohortId) {
  const ids = (await c.query("SELECT student_id FROM cohort_members WHERE school_id=$1 AND cohort_id=$2 AND left_at IS NULL", [s, cohortId])).rows.map(
    (r) => r.student_id,
  );
  return studentUsers(c, s, ids);
}
// The login of a cohort's tutor, if the tutor has one.
export async function cohortTutorUser(c, s, cohortId) {
  return (
    await c.query("SELECT e.user_id FROM cohorts z JOIN employees e ON e.school_id=z.school_id AND e.id=z.tutor_employee_id WHERE z.school_id=$1 AND z.id=$2", [
      s,
      cohortId,
    ])
  ).rows[0]?.user_id;
}
// Staff who work a page: admin logins whose level allows it and whose role shows that tab,
// plus the institution owner. E.g. new applications go to registrars and Super Admins.
export async function staffUsers(c, s, levels, tab) {
  return (
    await c.query(
      `SELECT a.user_id FROM workspace_assignments a LEFT JOIN staff_roles r ON r.school_id=a.school_id AND r.id=a.staff_role_id
       WHERE a.school_id=$1 AND a.workspace='admin' AND a.role=ANY($2) AND (r.tabs IS NULL OR $3=ANY(r.tabs))
       UNION SELECT user_id FROM memberships WHERE school_id=$1 AND role='owner'`,
      [s, levels, tab],
    )
  ).rows.map((r) => r.user_id);
}

export function createNotificationService(pool, { withSchool, pushPublicKey = null }) {
  const one = async (c, sql, args) => (await c.query(sql, args)).rows[0];
  const within = (token, s, context, work) =>
    withSchool(
      token,
      s,
      false,
      async (c, user) => {
        if (!context?.[WEB_CONTEXT]) fail(403, "FORBIDDEN");
        if (!(await one(c, "SELECT 1 FROM browser_sessions WHERE token_hash=$1", [hashToken(token)]))) fail(401, "UNAUTHORIZED");
        return work(c, user.user_id);
      },
      true,
    );
  return {
    notifications(token, s, context) {
      return within(token, s, context, async (c, userId) => {
        // Read notifications older than 60 days are dropped as the list is opened.
        await c.query("DELETE FROM notifications WHERE school_id=$1 AND user_id=$2 AND read_at IS NOT NULL AND created_at<now()-interval '60 days'", [s, userId]);
        const rows = (
          await c.query(
            `SELECT id,kind,title,body,page,read_at AS "readAt",created_at AS "createdAt" FROM notifications
             WHERE school_id=$1 AND user_id=$2 ORDER BY created_at DESC LIMIT 30`,
            [s, userId],
          )
        ).rows;
        const unread = (await one(c, "SELECT count(*)::int AS n FROM notifications WHERE school_id=$1 AND user_id=$2 AND read_at IS NULL", [s, userId])).n;
        return { rows, unread };
      });
    },
    notificationCommand(token, s, context, input) {
      v.fields(input, ["action", "ids"], ["action"]);
      if (input.action !== "read") fail(400, "INVALID_INPUT");
      const ids = input.ids === undefined ? null : input.ids;
      if (ids !== null && (!Array.isArray(ids) || ids.length > 100)) fail(400, "INVALID_INPUT");
      ids?.forEach((x) => v.uuid(x));
      return within(token, s, context, async (c, userId) => {
        const r = await c.query(
          "UPDATE notifications SET read_at=now() WHERE school_id=$1 AND user_id=$2 AND read_at IS NULL AND ($3::uuid[] IS NULL OR id=ANY($3::uuid[]))",
          [s, userId, ids],
        );
        return { read: r.rowCount };
      });
    },
    // The key a browser needs to sign up for push; null when push is turned off on this server.
    pushKey(token, s, context) {
      return within(token, s, context, async () => ({ publicKey: pushPublicKey }));
    },
    // Turn push on or off for this device (a browser or installed app) for the signed-in person.
    pushCommand(token, s, context, input) {
      v.fields(input, ["action", "subscription", "endpoint"], ["action"]);
      if (input.action === "subscribe") {
        const sub = input.subscription;
        if (!sub || typeof sub !== "object") fail(400, "INVALID_PUSH_SUBSCRIPTION");
        v.fields(sub, ["endpoint", "keys", "expirationTime"], ["endpoint", "keys"]);
        v.fields(sub.keys, ["p256dh", "auth"]);
        const endpoint = pushEndpoint(sub.endpoint);
        const key = (x, max) => typeof x === "string" && x.length <= max && /^[A-Za-z0-9_-]+={0,2}$/.test(x);
        if (!endpoint || !key(sub.keys.p256dh, 200) || !key(sub.keys.auth, 100)) fail(400, "INVALID_PUSH_SUBSCRIPTION");
        if (!pushPublicKey) fail(503, "PUSH_UNAVAILABLE");
        return within(token, s, context, async (c, userId) => {
          // A device belongs to whoever signed up on it last (e.g. a shared office computer).
          await c.query(
            "INSERT INTO push_subscriptions(school_id,user_id,endpoint,p256dh,auth) VALUES($1,$2,$3,$4,$5) ON CONFLICT(school_id,endpoint) DO UPDATE SET user_id=$2,p256dh=$4,auth=$5,created_at=now()",
            [s, userId, endpoint, sub.keys.p256dh, sub.keys.auth],
          );
          return { subscribed: true };
        });
      }
      if (input.action === "unsubscribe") {
        if (typeof input.endpoint !== "string" || input.endpoint.length > 1000) fail(400, "INVALID_PUSH_SUBSCRIPTION");
        return within(token, s, context, async (c, userId) => {
          const r = await c.query("DELETE FROM push_subscriptions WHERE school_id=$1 AND user_id=$2 AND endpoint=$3", [s, userId, input.endpoint]);
          return { subscribed: false, removed: r.rowCount };
        });
      }
      fail(400, "INVALID_INPUT");
    },
  };
}
