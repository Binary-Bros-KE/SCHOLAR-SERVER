import * as v from "../validation.js";
import { fail } from "../errors.js";
export const DEFAULT_APPEARANCE = Object.freeze({
  primary: "#003e7c",
  accent: "#00a0ac",
  background: "#f5f8f6",
  surface: "#ffffff",
  font: "poppins",
});
export const APPEARANCE_FONTS = [
  "jost",
  "inter",
  "poppins",
  "manrope",
  "dm-sans",
  "space-grotesk",
  "playfair-display",
  "space-mono",
];
export function appearanceTheme(input) {
  v.fields(input, ["primary", "accent", "background", "surface", "font"]);
  const result = {};
  for (const key of ["primary", "accent", "background", "surface"]) {
    if (typeof input[key] !== "string" || !/^#[0-9a-f]{6}$/i.test(input[key]))
      fail(400, "INVALID_APPEARANCE");
    result[key] = input[key].toLowerCase();
  }
  if (!APPEARANCE_FONTS.includes(input.font)) fail(400, "INVALID_APPEARANCE");
  return { ...result, font: input.font };
}
export async function appearanceRecord(c, s) {
  const r = (
    await c.query(
      "SELECT version,payload FROM institution_appearance WHERE school_id=$1",
      [s],
    )
  ).rows[0];
  const image = (
    await c.query(
      "SELECT version FROM sign_in_images WHERE school_id=$1 AND data IS NOT NULL",
      [s],
    )
  ).rows[0];
  // The school's own name, short name, logo and favicon (from System > Institution), so the
  // sign-in page and sidebar can show them. Images are served separately by version.
  const brand = (
    await c.query(
      "SELECT version,payload->>'name' AS name,payload->>'shortName' AS short_name,COALESCE(payload->>'logo','')<>'' AS logo,COALESCE(payload->>'favicon','')<>'' AS favicon FROM institution_profiles WHERE school_id=$1",
      [s],
    )
  ).rows[0];
  return {
    version: r?.version ?? 0,
    theme: r?.payload ?? DEFAULT_APPEARANCE,
    brand: brand
      ? { version: brand.version, name: brand.name ?? "", shortName: brand.short_name ?? "", logo: brand.logo, favicon: brand.favicon }
      : null,
    // Version of the school's own sign-in photo, or null for the default.
    signInImage: image?.version ?? null,
  };
}
