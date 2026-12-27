import * as v from "../validation.js";
import { fail } from "../errors.js";
const fields = {
  firstName: 80,
  lastName: 80,
  email: 254,
  phone: 40,
  birthDate: 10,
  gender: 30,
  nationality: 80,
  nationalId: 40,
  religion: 80,
  address: 300,
  qualification: 80,
  grade: 80,
  previousInstitution: 200,
  completionYear: 4,
  qualificationOther: 300,
  intakeMonth: 20,
  intakeYear: 4,
  preferredStartDate: 10,
  classTime: 30,
  trainingMode: 30,
  referralOther: 300,
  feePayer: 30,
  feePayerName: 160,
  feePayerPhone: 40,
  feePayerEmail: 254,
  feePayerOther: 300,
  nextOfKinName: 160,
  nextOfKinRelationship: 80,
  nextOfKinPhone: 40,
  nextOfKinEmail: 254,
  emergencyFirstName: 80,
  emergencyLastName: 80,
  emergencyRelationship: 80,
  emergencyPhone: 40,
  message: 2000,
};
const required = [
  "firstName",
  "lastName",
  "email",
  "phone",
  "birthDate",
  "gender",
  "nationality",
  "nationalId",
  "qualification",
  "grade",
  "intakeMonth",
  "intakeYear",
  "preferredStartDate",
  "classTime",
  "trainingMode",
  "feePayer",
  "feePayerName",
  "feePayerPhone",
  "nextOfKinName",
  "nextOfKinRelationship",
  "nextOfKinPhone",
  "emergencyFirstName",
  "emergencyLastName",
  "emergencyRelationship",
  "emergencyPhone",
];
const choices = {
  gender: ["Male", "Female", "Other", "Prefer not to say"],
  qualification: [
    "Primary education",
    "Secondary education / KCSE",
    "Certificate",
    "Diploma",
    "Bachelor’s degree",
    "Postgraduate qualification",
    "Other",
  ],
  intakeMonth: [
    "January",
    "February",
    "March",
    "April",
    "May",
    "June",
    "July",
    "August",
    "September",
    "October",
    "November",
    "December",
  ],
  classTime: ["Morning", "Afternoon", "Evening", "Weekend", "Other"],
  trainingMode: ["Physical classes", "Online classes", "Hybrid / blended"],
  feePayer: ["Self", "Parent / guardian", "Employer", "Sponsor", "Other"],
};
export function applicationInput(input) {
  const expected = [
    "operationId",
    "courseId",
    ...Object.keys(fields),
    "referralSources",
    "consent",
    "rulesAccepted",
    "mediaConsent",
    "website",
  ];
  // classTimeOther was removed from the form; older cached forms may still send it, and it is ignored.
  // emergencySameAsNextOfKin is optional so forms from before it was added still submit.
  v.fields(
    input,
    [...expected, "classTimeOther", "emergencySameAsNextOfKin"],
    expected,
  );
  const operationId = v.uuid(input.operationId),
    courseId = v.uuid(input.courseId),
    payload = {};
  const invalid = (key) =>
    fail(400, "APPLICATION_INVALID_" + key.toUpperCase());
  if (
    input.emergencySameAsNextOfKin !== undefined &&
    typeof input.emergencySameAsNextOfKin !== "boolean"
  )
    invalid("emergencySameAsNextOfKin");
  const sameAsNextOfKin = input.emergencySameAsNextOfKin === true;
  // The next of kin becomes the emergency contact; a single-word name has no last name.
  const source = { ...input };
  // The preferred start date alone decides the intake month and year; sent values are ignored.
  if (
    typeof input.preferredStartDate === "string" &&
    /^\d{4}-\d{2}-\d{2}$/.test(input.preferredStartDate)
  )
    Object.assign(source, {
      intakeMonth:
        choices.intakeMonth[Number(input.preferredStartDate.slice(5, 7)) - 1] ??
        "",
      intakeYear: input.preferredStartDate.slice(0, 4),
    });
  if (sameAsNextOfKin && typeof input.nextOfKinName === "string") {
    const [first = "", ...rest] = input.nextOfKinName.trim().split(/\s+/);
    Object.assign(source, {
      emergencyFirstName: first,
      emergencyLastName: rest.join(" "),
      emergencyRelationship: input.nextOfKinRelationship,
      emergencyPhone: input.nextOfKinPhone,
    });
  }
  for (const [key, max] of Object.entries(fields)) {
    if (typeof source[key] !== "string" || source[key].trim().length > max)
      invalid(key);
    payload[key] = source[key].trim();
    if (
      required.includes(key) &&
      !payload[key] &&
      !(sameAsNextOfKin && key === "emergencyLastName")
    )
      invalid(key);
  }
  payload.emergencySameAsNextOfKin = sameAsNextOfKin;
  for (const [key, allowed] of Object.entries(choices))
    if (!allowed.includes(payload[key])) invalid(key);
  for (const key of ["email", "feePayerEmail", "nextOfKinEmail"])
    if (payload[key]) {
      try {
        payload[key] = v.email(payload[key]);
      } catch {
        invalid(key);
      }
    }
  for (const key of [
    "phone",
    "feePayerPhone",
    "nextOfKinPhone",
    "emergencyPhone",
  ])
    if (!/^\+?[0-9]{7,15}$/.test(payload[key].replace(/[\s().-]/g, "")))
      invalid(key);
  const date = (key) => {
    const value = payload[key],
      d = new Date(value + "T00:00:00Z");
    if (
      !/^\d{4}-\d{2}-\d{2}$/.test(value) ||
      Number.isNaN(d.getTime()) ||
      d.toISOString().slice(0, 10) !== value
    )
      invalid(key);
  };
  date("birthDate");
  date("preferredStartDate");
  const today = new Date().toISOString().slice(0, 10),
    year = Number(today.slice(0, 4));
  if (payload.birthDate < "1900-01-01" || payload.birthDate >= today)
    invalid("birthDate");
  if (
    !/^\d{4}$/.test(payload.intakeYear) ||
    Number(payload.intakeYear) < year ||
    Number(payload.intakeYear) > year + 10
  )
    invalid("intakeYear");
  if (payload.preferredStartDate < today) invalid("preferredStartDate");
  if (
    payload.completionYear &&
    (!/^\d{4}$/.test(payload.completionYear) ||
      Number(payload.completionYear) < 1900 ||
      Number(payload.completionYear) > year)
  )
    invalid("completionYear");
  const sources = [
    "Instagram",
    "Facebook",
    "TikTok",
    "Through a friend",
    "Website / search engine",
    "Other",
  ];
  if (
    !Array.isArray(input.referralSources) ||
    input.referralSources.length < 1 ||
    input.referralSources.length > sources.length ||
    new Set(input.referralSources).size !== input.referralSources.length ||
    input.referralSources.some((s) => !sources.includes(s))
  )
    invalid("referralSources");
  payload.referralSources = [...input.referralSources].sort();
  if (
    input.consent !== true ||
    input.rulesAccepted !== true ||
    typeof input.mediaConsent !== "boolean" ||
    input.website !== ""
  )
    invalid("consent");
  for (const key of ["consent", "rulesAccepted", "mediaConsent"])
    payload[key] = input[key];
  payload.formVersion = 2;
  return { operationId, courseId, payload };
}
