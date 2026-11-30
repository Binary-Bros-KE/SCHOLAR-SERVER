export const MAX_FINANCE_MINOR = 1_000_000_000_000;
const invalid = () => {
  throw Object.assign(new Error("FINANCE_INVALID_AMOUNT"), {
    code: "FINANCE_INVALID_AMOUNT",
  });
};
export function minorAmount(value) {
  if (!Number.isSafeInteger(value) || value <= 0 || value > MAX_FINANCE_MINOR)
    invalid();
  return value;
}
export function parseKES(value) {
  if (
    typeof value !== "string" ||
    !/^(0|[1-9]\d{0,10})(?:\.(\d{1,2}))?$/.test(value.trim())
  )
    invalid();
  const [whole, fraction = ""] = value.trim().split(".");
  const amount = BigInt(whole) * 100n + BigInt(fraction.padEnd(2, "0"));
  if (amount <= 0n || amount > BigInt(MAX_FINANCE_MINOR)) invalid();
  return Number(amount);
}
export function formatKES(value) {
  const amount = BigInt(value),
    absolute = amount < 0n ? -amount : amount;
  return `${amount < 0n ? "-" : ""}KES ${(absolute / 100n).toLocaleString("en-KE")}.${String(absolute % 100n).padStart(2, "0")}`;
}
export function feeItems(items) {
  if (!Array.isArray(items) || !items.length || items.length > 30)
    throw Object.assign(new Error("FINANCE_INVALID_ITEMS"), {
      code: "FINANCE_INVALID_ITEMS",
    });
  const codes = new Set();
  const result = items.map((item) => {
    if (
      !item ||
      Object.keys(item).sort().join(",") !== "amountMinor,code,description" ||
      typeof item.code !== "string" ||
      !/^[A-Za-z0-9][A-Za-z0-9._/-]{0,39}$/.test(item.code) ||
      typeof item.description !== "string" ||
      !item.description.trim() ||
      item.description.trim().length > 200
    )
      throw Object.assign(new Error("FINANCE_INVALID_ITEMS"), {
        code: "FINANCE_INVALID_ITEMS",
      });
    const code = item.code.toUpperCase();
    if (codes.has(code))
      throw Object.assign(new Error("FINANCE_INVALID_ITEMS"), {
        code: "FINANCE_INVALID_ITEMS",
      });
    codes.add(code);
    return {
      code,
      description: item.description.trim().normalize("NFKC"),
      amountMinor: minorAmount(item.amountMinor),
    };
  });
  minorAmount(result.reduce((sum, item) => sum + item.amountMinor, 0));
  return result;
}
