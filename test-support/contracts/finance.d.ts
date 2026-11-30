export interface FinanceStudent {
  id: string;
  firstName: string;
  lastName: string;
  admissionNumber: string;
}
export interface FinanceSummary {
  invoiced: string;
  collected: string;
  allocated: string;
  outstanding: string;
  unallocated: string;
  balance: string;
}
export interface FinanceCapabilities {
  post: boolean;
  manageFees: boolean;
  reverse: boolean;
}
export interface FeeItem {
  code: string;
  description: string;
  amountMinor: number;
}
export interface FeePayload {
  name: string;
  programId: string;
  periodId: string;
  items: FeeItem[];
  status: "draft" | "active" | "archived";
  currency: "KES";
}
export interface FeeRecord {
  id: string;
  kind: string;
  version: number;
  payload: FeePayload;
}
export interface FinanceInvoice {
  id: string;
  number: string;
  registration_id: string;
  fee_id: string;
  period_id: string;
  amount_minor: string;
  allocated_minor: string;
  outstanding_minor: string;
  status: "issued" | "reversed";
  version: number;
  issued_on: string;
  payload: { name: string; items: FeeItem[]; currency: "KES"; dueOn: string };
}
export interface FinancePayment {
  id: string;
  number: string;
  amount_minor: string;
  allocated_minor: string;
  unallocated_minor: string;
  method: "cash" | "bank" | "mobile_money";
  reference: string;
  paid_on: string;
  reason: string;
  status: "posted" | "reversed";
  version: number;
}
export interface FinanceAllocation {
  id: string;
  payment_id: string;
  invoice_id: string;
  amount_minor: string;
  status: "active" | "voided";
  version: number;
  reason: string;
  void_reason: string | null;
}
export interface FinanceStatementRow {
  id: string;
  kind: string;
  source_id: string;
  entry_date: string;
  description: string;
  movement_minor: string;
  balance_minor: string;
  created_at: string;
}
export interface FinanceAccount {
  student: FinanceStudent;
  summary: FinanceSummary;
  registrations: {
    id: string;
    program_id: string;
    intake_id: string;
    status: string;
  }[];
  invoices: FinanceInvoice[];
  payments: FinancePayment[];
  allocations: FinanceAllocation[];
  statement: FinanceStatementRow[];
}
