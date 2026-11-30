const error = (code) => {
  throw new Error("ADMISSION_" + code);
};
export const admissionDay = () => {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Africa/Nairobi",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(new Date());
  const value = (k) => parts.find((p) => p.type === k).value;
  return `${value("year")}-${value("month")}-${value("day")}`;
};
const fields = (p, keys) => {
  if (
    !p ||
    typeof p !== "object" ||
    Array.isArray(p) ||
    Object.keys(p).some((k) => !keys.includes(k))
  )
    error("INVALID_INPUT");
};
const text = (s, max = 200, optional = false) => {
  if (optional && (s === null || s === "")) return null;
  if (typeof s === "string") s = s.trim().normalize("NFKC");
  if (typeof s !== "string" || !s.trim() || s.trim().length > max)
    error("INVALID_TEXT");
  return s.trim();
};
export const admissionId = (s) => {
  if (
    typeof s !== "string" ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
      s,
    )
  )
    error("INVALID_ID");
  return s.toLowerCase();
};
export function applicationDraft(p) {
  fields(p, [
    "firstName",
    "lastName",
    "birthDate",
    "email",
    "phone",
    "intakeId",
    "cohortId",
  ]);
  const birthDate = text(p.birthDate, 10, true);
  if (
    birthDate &&
    (!/^\d{4}-\d{2}-\d{2}$/.test(birthDate) ||
      !Number.isFinite(Date.parse(birthDate)) ||
      new Date(birthDate).toISOString().slice(0, 10) !== birthDate ||
      birthDate > admissionDay())
  )
    error("INVALID_BIRTH_DATE");
  const email = text(p.email, 254, true)?.toLowerCase() ?? null;
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))
    error("INVALID_EMAIL");
  return {
    firstName: text(p.firstName, 100),
    lastName: text(p.lastName, 100),
    birthDate,
    email,
    phone: text(p.phone, 40, true),
    intakeId: admissionId(p.intakeId),
    cohortId: p.cohortId ? admissionId(p.cohortId) : null,
  };
}
export function admissionPolicy(p) {
  fields(p, ["documents"]);
  if (!Array.isArray(p.documents) || p.documents.length > 30)
    error("INVALID_CHECKLIST");
  const documents = p.documents.map((d) => {
    fields(d, ["code", "name", "required"]);
    const code = text(d.code, 40).toUpperCase();
    if (!/^[A-Z0-9_-]+$/.test(code) || typeof d.required !== "boolean")
      error("INVALID_CHECKLIST");
    return { code, name: text(d.name), required: d.required };
  });
  if (new Set(documents.map((d) => d.code)).size !== documents.length)
    error("DUPLICATE_DOCUMENT");
  return { documents };
}
export const applicantMatchKey = (p) =>
  [p.firstName, p.lastName, p.birthDate ?? ""]
    .map((x) => x.trim().toLowerCase())
    .join("|");
export const ADMISSION_TRANSITIONS = {
  enquiry: ["draft", "withdrawn"],
  draft: ["submitted", "withdrawn"],
  submitted: ["under_review", "withdrawn"],
  under_review: [
    "awaiting_information",
    "offered",
    "rejected",
    "withdrawn",
    "deferred",
  ],
  awaiting_information: ["submitted", "withdrawn", "deferred"],
  offered: ["accepted", "declined", "expired", "withdrawn", "deferred"],
  accepted: ["admitted", "withdrawn", "deferred"],
  expired: ["under_review"],
};
export function admissionTransition(from, to) {
  if (!ADMISSION_TRANSITIONS[from]?.includes(to)) error("INVALID_TRANSITION");
}
export const admissionReason = (s) => text(s, 2000);
