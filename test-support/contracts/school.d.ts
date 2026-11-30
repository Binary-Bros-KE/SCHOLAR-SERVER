export type SchoolEntityType = 'academicYear' | 'term' | 'class' | 'student' | 'guardian' | 'studentGuardian' | 'enrollment' | 'attendanceSettings' | 'attendance';
export interface AcademicYearPayload { name: string; startDate: string; endDate: string; status: 'open' | 'closed' }
export interface TermPayload { academicYearId: string; name: string; startDate: string; endDate: string; active: boolean }
export interface ClassPayload { academicYearId: string; name: string; capacity: number | null; active: boolean }
export interface StudentPayload { admissionNumber: string; firstName: string; lastName: string; birthDate: string | null; active: boolean }
export interface GuardianPayload { name: string; phone: string | null; email: string | null; active: boolean }
export interface StudentGuardianPayload { studentId: string; guardianId: string; relationship: string; active: boolean }
export interface EnrollmentPayload {
  studentId: string; classId: string; academicYearId: string;
  status: 'active' | 'withdrawn' | 'completed'; enrolledOn: string; endedOn: string | null;
  placements?: { classId:string; from:string; to:string|null }[];
}
export interface AttendanceSettingsPayload { timeZone:string }
export interface AttendancePayload {studentId:string; enrollmentId:string; academicYearId:string; classId:string; settingsId:string; date:string; status:'present'|'absent'|'late'|'excused'; note:string|null; voided:boolean}
export interface SchoolPayloadMap {
  academicYear: AcademicYearPayload; term: TermPayload; class: ClassPayload; student: StudentPayload;
  guardian: GuardianPayload; studentGuardian: StudentGuardianPayload; enrollment: EnrollmentPayload;
  attendanceSettings:AttendanceSettingsPayload; attendance:AttendancePayload;
}
export type SchoolPayload = SchoolPayloadMap[SchoolEntityType];
export interface OfflineAccessStatus {
  unlocked: boolean; pinConfigured: boolean; role: import('./server.js').SchoolRole | null;
  expiresAt: string | null; lockedUntil: number | null; reason: string | null;
}
