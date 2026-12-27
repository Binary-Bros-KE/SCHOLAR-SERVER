import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import webpush from "web-push";
import { transaction } from "./database.js";

// Web push ("VAPID") keys identify this server to browser push services. Production sets
// VAPID_PUBLIC_KEY and VAPID_PRIVATE_KEY; local development creates a key pair in data/.
export function loadPushKeys({ production, env = process.env, logger = console } = {}) {
  const subject = env.VAPID_SUBJECT || "mailto:support@schooldesk.app";
  if (env.VAPID_PUBLIC_KEY && env.VAPID_PRIVATE_KEY)
    return { publicKey: env.VAPID_PUBLIC_KEY, privateKey: env.VAPID_PRIVATE_KEY, subject };
  if (production) {
    logger.warn("Push notifications are off: set VAPID_PUBLIC_KEY and VAPID_PRIVATE_KEY (npm run push:keys).");
    return null;
  }
  const file = fileURLToPath(new URL("../data/vapid-keys.json", import.meta.url));
  if (!existsSync(file)) {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, JSON.stringify(webpush.generateVAPIDKeys()), { flag: "wx", mode: 0o600 });
  }
  const keys = JSON.parse(readFileSync(file, "utf8"));
  return { publicKey: keys.publicKey, privateKey: keys.privateKey, subject };
}

// Only real browser push services are contacted, never an address a client made up.
const PUSH_HOSTS = [".googleapis.com", ".push.services.mozilla.com", ".push.apple.com", ".notify.windows.com"];
export function pushEndpoint(value) {
  let url;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" || url.port || url.username || url.password) return null;
  return PUSH_HOSTS.some((h) => url.hostname.endsWith(h)) && value.length <= 1000 ? url.href : null;
}

// Sends each new in-app notification to its person's devices once it has been committed.
export function createPushSender(pool, { keys, logger = console, send = webpush.sendNotification } = {}) {
  let timer,
    current = Promise.resolve();
  async function deliverDue(limit = 100) {
    const due = await transaction(pool, async (c) => {
      const rows = (
        await c.query(
          "SELECT school_id,id,user_id,kind,title,body,page FROM notifications WHERE pushed_at IS NULL ORDER BY created_at LIMIT $1 FOR UPDATE SKIP LOCKED",
          [limit],
        )
      ).rows;
      for (const r of rows)
        await c.query("UPDATE notifications SET pushed_at=now() WHERE school_id=$1 AND id=$2", [r.school_id, r.id]);
      return rows;
    });
    if (!keys) return due.length;
    for (const n of due) {
      const devices = (
        await pool.query("SELECT endpoint,p256dh,auth FROM push_subscriptions WHERE school_id=$1 AND user_id=$2", [n.school_id, n.user_id])
      ).rows;
      const payload = JSON.stringify({ title: n.title, body: n.body, page: n.page, kind: n.kind, id: n.id, school: n.school_id });
      for (const d of devices) {
        try {
          await send({ endpoint: d.endpoint, keys: { p256dh: d.p256dh, auth: d.auth } }, payload, {
            vapidDetails: keys,
            TTL: 24 * 60 * 60,
            urgency: "normal",
          });
        } catch (error) {
          // 404/410: the person uninstalled the app or turned notifications off on that device.
          if ([404, 410].includes(error?.statusCode))
            await pool.query("DELETE FROM push_subscriptions WHERE school_id=$1 AND endpoint=$2", [n.school_id, d.endpoint]);
          else logger.warn("Push delivery failed", { status: error?.statusCode, kind: n.kind });
        }
      }
    }
    return due.length;
  }
  const tick = () => (current = current.then(() => deliverDue()).catch((error) => logger.error("Push sender failed", { message: error?.message })));
  return {
    deliverDue,
    async flush() {
      await new Promise((resolve) => setImmediate(resolve));
      await current;
      await tick();
    },
    start(intervalMs = 4000) {
      timer = setInterval(() => void tick(), intervalMs);
      timer.unref();
      void tick();
    },
    stop() {
      clearInterval(timer);
    },
  };
}
