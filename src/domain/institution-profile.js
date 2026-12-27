import * as v from "../validation.js";
import { fail } from "../errors.js";
const MONTHS = ["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"];
const invalid = (field) => fail(400, "INSTITUTION_INVALID_" + field);
const text = (value, max, field, required = false) => {
  if (value === undefined || value === null || value === "")
    return required ? invalid(field) : "";
  if (typeof value !== "string" || value.trim().length > max) invalid(field);
  if (required && !value.trim()) invalid(field);
  return value.trim();
};
// Inline raster images only; SVG is excluded because it can carry scripts.
const image = (value, maxLength, field) => {
  if (value === "" || value === undefined || value === null) return "";
  if (
    typeof value !== "string" ||
    value.length > maxLength ||
    !/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}$/.test(value)
  )
    invalid(field);
  return value;
};
export function institutionProfile(input) {
  v.fields(input, ["name", "shortName", "abbreviation", "location", "owner", "logo", "favicon"]);
  const abbreviation =
    typeof input.abbreviation === "string" ? input.abbreviation.trim().toUpperCase() : "";
  if (!/^[A-Z][A-Z0-9]{1,5}$/.test(abbreviation)) invalid("ABBREVIATION");
  v.fields(input.location, ["address", "city", "country"]);
  v.fields(input.owner, ["name", "phone", "email"]);
  const phone = text(input.owner.phone, 20, "OWNER_PHONE").replace(/[\s-]/g, "");
  if (phone && !/^\+?[0-9]{9,15}$/.test(phone)) invalid("OWNER_PHONE");
  const email = text(input.owner.email, 254, "OWNER_EMAIL").toLowerCase();
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) invalid("OWNER_EMAIL");
  return {
    name: text(input.name, 200, "NAME", true),
    shortName: text(input.shortName, 60, "SHORT_NAME"),
    abbreviation,
    location: {
      address: text(input.location.address, 200, "LOCATION"),
      city: text(input.location.city, 80, "LOCATION"),
      country: text(input.location.country, 80, "LOCATION"),
    },
    owner: {
      name: text(input.owner.name, 100, "OWNER_NAME"),
      phone,
      email,
    },
    logo: image(input.logo, 400_000, "LOGO"),
    favicon: image(input.favicon, 60_000, "FAVICON"),
  };
}
// The saved profile, or a starting point from the institution's platform record.
export async function institutionRecord(c, s) {
  const row = (
    await c.query("SELECT version,payload FROM institution_profiles WHERE school_id=$1", [s])
  ).rows[0];
  if (row) return { version: row.version, profile: row.payload };
  const school = (
    await c.query(
      "SELECT name,COALESCE(to_jsonb(s)->>'country','') AS country,COALESCE(to_jsonb(s)->>'owner_name','') AS owner_name,COALESCE(to_jsonb(s)->>'contact_phone','') AS phone,COALESCE(to_jsonb(s)->>'contact_email','') AS email FROM schools s WHERE id=$1",
      [s],
    )
  ).rows[0];
  return {
    version: 0,
    profile: {
      name: school?.name ?? "",
      shortName: "",
      abbreviation: "",
      location: { address: "", city: "", country: school?.country ?? "" },
      owner: { name: school?.owner_name ?? "", phone: school?.phone ?? "", email: school?.email ?? "" },
      logo: "",
      favicon: "",
    },
  };
}
// [ABBR]-[MON]-[COUNT], e.g. ARB-JAN-0001. The count grows past 9999 without wrapping.
export function admissionNumber(abbreviation, date, count) {
  return `${abbreviation}-${MONTHS[Number(date.slice(5, 7)) - 1]}-${String(count).padStart(4, "0")}`;
}
