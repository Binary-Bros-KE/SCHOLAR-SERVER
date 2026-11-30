export type EmploymentStatus = "draft" | "active" | "suspended" | "ended";
export interface Employee {
  id: string;
  employeeNumber: string;
  firstName: string;
  lastName: string;
  email: string | null;
  phone: string | null;
  departmentId: string | null;
  position: string | null;
  startDate: string | null;
  endDate: string | null;
  status: EmploymentStatus;
  version: number;
  userId: string | null;
}
export interface EmployeeDepartment {
  id: string;
  name: string;
  active: boolean;
}
export interface EmployeeDirectory {
  employees: Employee[];
  departments: EmployeeDepartment[];
  next: string | null;
  cached?: boolean;
  asOf?: string;
}
export type PeopleAction =
  | "department.create"
  | "employee.create"
  | "employee.update"
  | "employee.status"
  | "employee.rehire"
  | "account.link"
  | "account.invite"
  | "account.status"
  | "assignment.set"
  | "assignment.remove"
  | "device.revoke"
  | "session.revoke"
  | "invitation.revoke";
export interface PeopleCommand {
  operationId: string;
  action: PeopleAction;
  subjectId: string;
  input: Record<string, unknown>;
}
