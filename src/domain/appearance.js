import * as v from "../validation.js";
import { fail } from "../errors.js";
export const DEFAULT_APPEARANCE = Object.freeze({
  primary: "#08745d",
  accent: "#139c70",
  background: "#f5f8f6",
  surface: "#ffffff",
  font: "dm-sans",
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
  return { version: r?.version ?? 0, theme: r?.payload ?? DEFAULT_APPEARANCE };
}
