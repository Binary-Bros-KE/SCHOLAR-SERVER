import sharp from "sharp";
import { transaction } from "./database.js";
import { fail } from "./errors.js";
import * as v from "./validation.js";

// The installed app for a school with its own branding: a web app manifest with the school's
// name and short name, and square icons made from its favicon (or logo) in System > Institution.
// Both are plain public URLs, so Android can fetch them to build a real installed app (WebAPK).
export const ICON_SIZES = [192, 512];
const icons = new Map();

async function profile(c, schoolId) {
  v.uuid(schoolId);
  const row = (
    await c.query(
      `SELECT s.slug,s.name AS school,p.version,p.payload->>'name' AS name,p.payload->>'shortName' AS "shortName",
         p.payload->>'favicon' AS favicon,p.payload->>'logo' AS logo
       FROM schools s LEFT JOIN institution_profiles p ON p.school_id=s.id WHERE s.id=$1 AND s.status='active'`,
      [schoolId],
    )
  ).rows[0];
  if (!row) fail(404, "TENANT_NOT_FOUND");
  return row;
}
// Stored as validated data URLs (PNG, JPEG or WebP only).
const image = (dataUrl) => {
  const m = /^data:image\/(?:png|jpeg|webp);base64,([A-Za-z0-9+/]+={0,2})$/.exec(dataUrl ?? "");
  return m ? Buffer.from(m[1], "base64") : null;
};
// The favicon is made to be an icon, so it is used unless too small to scale up well.
async function source(p) {
  const favicon = image(p.favicon),
    logo = image(p.logo);
  if (favicon) {
    const { width = 0, height = 0 } = await sharp(favicon).metadata();
    if (Math.min(width, height) >= 128 || !logo) return favicon;
  }
  return logo;
}
// The image centred on white with a margin, so round and squircle masks do not cut it off.
async function draw(buffer, size) {
  const inner = Math.round(size * 0.76);
  const fitted = await sharp(buffer).resize(inner, inner, { fit: "contain", background: { r: 255, g: 255, b: 255, alpha: 0 } }).png().toBuffer();
  return sharp({ create: { width: size, height: size, channels: 4, background: "#ffffff" } })
    .composite([{ input: fitted, gravity: "center" }])
    .png()
    .toBuffer();
}

export function createAppInstallService(pool) {
  return {
    // What the manifest needs; branded is false when the school has no logo or favicon.
    publicAppManifest(schoolId) {
      return transaction(pool, async (c) => {
        const p = await profile(c, schoolId);
        return {
          slug: p.slug,
          name: p.name || p.school,
          shortName: p.shortName || p.name || p.school,
          version: p.version ?? 0,
          branded: Boolean(image(p.favicon) || image(p.logo)),
        };
      });
    },
    // A square PNG icon, kept in memory per school, profile version and size.
    async publicAppIcon(schoolId, size) {
      if (!ICON_SIZES.includes(size)) fail(400, "INVALID_INPUT");
      const p = await transaction(pool, (c) => profile(c, schoolId));
      const key = `${schoolId}:${p.version}:${size}`;
      if (!icons.has(key)) {
        const buffer = await source(p);
        if (!buffer) fail(404, "NOT_FOUND");
        icons.set(key, await draw(buffer, size));
        if (icons.size > 200) icons.delete(icons.keys().next().value);
      }
      return { data: icons.get(key), version: p.version };
    },
  };
}
