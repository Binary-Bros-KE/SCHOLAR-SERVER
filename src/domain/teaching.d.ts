export interface Assessment {
  id: string;
  name: string;
  date: string;
  maxScoreMinor: number;
  weightBasisPoints: number;
}
export function teachingPlan(value: unknown): Assessment[];
export function weightedResult(
  assessments: Assessment[],
  marks: { assessment_id: string; state: string; score_minor: number | null }[],
): number;
export function enrollmentOnDay(
  course: { history: { at: string; action: string }[] },
  day: string,
  toDay: (date: Date) => string,
): boolean;
