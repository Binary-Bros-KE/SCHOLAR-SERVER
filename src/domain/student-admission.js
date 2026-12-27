import * as v from "../validation.js";
import { fail } from "../errors.js";
export const GENDERS = ["male", "female"];
export const RELIGIONS = ["christian", "muslim", "hindu", "other", "undisclosed"];
const invalid = (field) => fail(400, "STUDENT_ADMISSION_INVALID_" + field);
const name = (value, field, max = 100) =>
  typeof value === "string" && value.trim() && value.trim().length <= max
    ? value.trim()
    : invalid(field);
const optional = (value, max, field) => {
  if (value === undefined || value === null || value === "") return "";
  return name(value, field, max);
};
export const phone = (value, field = "PHONE") => {
  const p = typeof value === "string" ? value.replace(/[\s-]/g, "") : "";
  return /^\+?[0-9]{9,15}$/.test(p) ? p : invalid(field);
};
export function civilDate(value, field) {
  if (
    typeof value !== "string" ||
    !/^\d{4}-\d{2}-\d{2}$/.test(value) ||
    new Date(value + "T00:00:00Z").toISOString().slice(0, 10) !== value
  )
    invalid(field);
  return value;
}
// Validates the admission form; the course, fee and admission number come from the database.
export function admissionInput(input, today) {
  // The cohort is optional: students can be placed in one now or later.
  const required = [
    "courseId",
    "admissionDate",
    "cohortStartDate",
    "upfrontFeeMinor",
    "paymentMethod",
    "transactionCode",
    "firstName",
    "lastName",
    "gender",
    "birthDate",
    "religion",
    "nationality",
    "email",
    "phone",
    "nationalId",
    "emergencyContact",
  ];
  v.fields(input, [...required, "cohortId"], required);
  const cohortId = input.cohortId ? v.uuid(input.cohortId) : null;
  const courseId = v.uuid(input.courseId);
  const admissionDate = civilDate(input.admissionDate, "ADMISSION_DATE");
  if (admissionDate > today) invalid("ADMISSION_DATE");
  const cohortStartDate = input.cohortStartDate
    ? civilDate(input.cohortStartDate, "COHORT_DATE")
    : "";
  const birthDate = civilDate(input.birthDate, "BIRTH_DATE");
  if (birthDate >= today || birthDate < "1900-01-01") invalid("BIRTH_DATE");
  if (!GENDERS.includes(input.gender)) invalid("GENDER");
  if (input.religion && !RELIGIONS.includes(input.religion)) invalid("RELIGION");
  if (
    !Number.isSafeInteger(input.upfrontFeeMinor) ||
    input.upfrontFeeMinor < 0
  )
    invalid("FEE");
  // The institution's payment method (Payment methods tab); admitStudent checks it is active.
  if (typeof input.paymentMethod !== "string" || !/^[0-9a-f-]{36}$/i.test(input.paymentMethod)) invalid("PAYMENT_METHOD");
  const transactionCode =
    typeof input.transactionCode === "string"
      ? input.transactionCode.trim().toUpperCase()
      : "";
  if (!/^[A-Z0-9-]{0,40}$/.test(transactionCode)) invalid("TRANSACTION_CODE");
  let email;
  try {
    email = v.email(input.email);
  } catch {
    invalid("EMAIL");
  }
  const nationalId =
    typeof input.nationalId === "string" ? input.nationalId.trim().toUpperCase() : "";
  if (!/^[A-Z0-9-]{4,30}$/.test(nationalId)) invalid("NATIONAL_ID");
  const e = input.emergencyContact;
  v.fields(e, ["firstName", "lastName", "relation", "phone"]);
  return {
    courseId,
    cohortId,
    student: {
      firstName: name(input.firstName, "NAME"),
      lastName: name(input.lastName, "NAME"),
      birthDate,
      active: true,
    },
    details: {
      admissionDate,
      cohortStartDate,
      upfrontFeeMinor: input.upfrontFeeMinor,
      paymentMethod: input.paymentMethod,
      transactionCode,
      gender: input.gender,
      religion: input.religion || "",
      nationality: optional(input.nationality, 60, "NATIONALITY"),
      email,
      phone: phone(input.phone),
      nationalId,
      emergencyContact: {
        firstName: name(e.firstName, "EMERGENCY_CONTACT"),
        lastName: name(e.lastName, "EMERGENCY_CONTACT"),
        relation: name(e.relation, "EMERGENCY_CONTACT", 60),
        phone: phone(e.phone, "EMERGENCY_CONTACT"),
      },
    },
  };
}
