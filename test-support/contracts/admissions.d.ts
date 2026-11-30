export type AdmissionState =
  | "enquiry"
  | "draft"
  | "submitted"
  | "under_review"
  | "awaiting_information"
  | "offered"
  | "accepted"
  | "admitted"
  | "rejected"
  | "withdrawn"
  | "deferred"
  | "declined"
  | "expired";
export interface ApplicantDraft {
  firstName: string;
  lastName: string;
  birthDate: string | null;
  email: string | null;
  phone: string | null;
  intakeId: string;
  cohortId: string | null;
}
export interface AdmissionDocument {
  code: string;
  name: string;
  required: boolean;
  verified: boolean;
  evidence: string | null;
  verifiedBy?: string | null;
  verifiedAt?: string | null;
}
export interface AdmissionConversion {
  studentId: string;
  admissionNumber: string;
  registrationId: string;
  programId: string;
  curriculumId: string;
  intakeId: string;
  cohortId: string | null;
  status: "pending_registration";
}
export interface AdmissionApplication extends ApplicantDraft {
  state: AdmissionState;
  reference: string;
  policyVersion: number;
  academicSnapshot: {
    programId: string;
    curriculumId: string;
    campusId: string;
    entryPeriodId: string;
  };
  documents: AdmissionDocument[];
  conditions: {
    text: string;
    satisfied: boolean;
    evidence: string | null;
    reviewedBy?: string;
  }[];
  history: {
    action: string;
    state?: AdmissionState;
    actor: string;
    at: string;
    reason: string | null;
    applicationId?: string;
  }[];
  offerExpiresOn?: string;
  conversion: AdmissionConversion | null;
  previousApplicationId?: string;
  nextApplicationId?: string;
}
export interface AdmissionRecord {
  id: string;
  version: number;
  payload: AdmissionApplication;
}
export interface AdmissionCommand {
  operationId: string;
  subjectId: string;
  action:
    | "policy"
    | "create"
    | "edit"
    | "document"
    | "conditions"
    | "transition"
    | "defer"
    | "admit";
  input: Record<string, unknown>;
}
