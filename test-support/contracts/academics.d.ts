export type AcademicKind =
  | "campus"
  | "department"
  | "program"
  | "unit"
  | "curriculum"
  | "year"
  | "period"
  | "intake"
  | "cohort"
  | "offering"
  | "legacyMap";
export interface AcademicRecord {
  id: string;
  kind: AcademicKind;
  version: number;
  payload: Record<string, unknown>;
}
export interface CurriculumUnit {
  unitId: string;
  semester: number;
  creditHundredths: number | null;
  requirement: "required" | "elective";
  electiveGroup: string | null;
  prerequisiteIds: string[];
}
export interface Curriculum {
  programId: string;
  versionNumber: number;
  name: string;
  semesterCount: number;
  units: CurriculumUnit[];
  status: "draft" | "published" | "archived";
}
export interface AcademicCommand {
  operationId: string;
  action:
    | "create"
    | "update"
    | "legacy.adoptYear"
    | "legacy.adoptTerm"
    | "legacy.mapClass";
  subjectId: string;
  input: Record<string, unknown>;
}
