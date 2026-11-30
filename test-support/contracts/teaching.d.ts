import type { Assessment } from "../../src/domain/teaching";
export interface TeachingMeeting {
  id: string;
  offering_id: string;
  version: number;
  weekday: number;
  start_minute: number;
  end_minute: number;
  location: string;
  active: boolean;
}
export interface TeachingMark {
  id: string;
  version: number;
  course_id: string;
  assessment_id: string;
  state: "scored" | "absent";
  score_minor: number | null;
}
export interface TeachingAttendance {
  id: string;
  version: number;
  course_id: string;
  day: string;
  status: string;
}
export interface TeachingResult {
  studentId: string;
  courseId: string;
  name: string;
  admissionNumber: string;
  marks: TeachingMark[];
  totalHundredths: number;
}
export interface TeachingPublication {
  id: string;
  version: number;
  status: string;
  created_at: string;
  reason?: string;
  withdraw_reason?: string;
  payload: { assessments: Assessment[]; results: TeachingResult[] };
}
export interface TeachingDetail {
  revision: string;
  offering: {
    id: string;
    unit_name: string;
    campus_name: string;
    payload: { section: string; status: string };
    period: {
      name: string;
      startDate: string;
      endDate: string;
      status: string;
    };
  };
  roster: {
    id: string;
    studentId: string;
    name: string;
    admissionNumber: string;
    status: string;
    programStatus: string;
    active: boolean;
  }[];
  plan: { version: number; payload: Assessment[] };
  marks: TeachingMark[];
  attendance: TeachingAttendance[];
  assignments: {
    user_id?: string;
    name: string;
    active?: boolean;
    version?: number;
  }[];
  meetings: TeachingMeeting[];
  publications: TeachingPublication[];
}
