export interface RegistrationHistory {
  actor: string;
  action: string;
  reason: string;
  at: string;
}
export interface StudentContact {
  name: string;
  phone: string | null;
  email: string | null;
  relationship?: string | null;
  isEmergency?: boolean;
  reference?: string | null;
}
export interface StudentProfile {
  preferredName: string | null;
  email: string | null;
  phone: string | null;
  address: string | null;
  contacts: StudentContact[];
  sponsors: StudentContact[];
}
export interface StudentProgramRegistration {
  id: string;
  student_id: string;
  intake_id: string;
  program_id: string;
  curriculum_id: string;
  cohort_id: string | null;
  status: "pending_registration" | "active" | "withdrawn" | "transferred";
  version: number;
  history: RegistrationHistory[];
  previous_registration_id: string | null;
}
export interface CourseRegistration {
  id: string;
  registration_id: string;
  unit_id: string;
  offering_id: string;
  period_id: string;
  status: "registered" | "withdrawn";
  version: number;
  history: RegistrationHistory[];
}
export interface StudentPriorLearning {
  id: string;
  registration_id: string;
  unit_id: string;
  valid: boolean;
  version: number;
  payload: { completedOn: string; evidence: string };
  history: RegistrationHistory[];
}
