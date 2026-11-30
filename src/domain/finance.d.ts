export const MAX_FINANCE_MINOR: number;
export function minorAmount(value: unknown): number;
export function parseKES(value: string): number;
export function formatKES(value: number | string | bigint): string;
export function feeItems(
  items: unknown,
): { code: string; description: string; amountMinor: number }[];
