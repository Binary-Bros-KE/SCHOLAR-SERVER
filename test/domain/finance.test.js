import test from "node:test";
import assert from "node:assert/strict";
import { parseKES, formatKES, feeItems, minorAmount } from "../../src/domain/finance.js";
test("KES parsing is exact, bounded and never rounds excessive decimals", () => {
  assert.equal(parseKES("0.10") + parseKES("0.20"), 30);
  assert.equal(parseKES("100.05"), 10005);
  assert.equal(formatKES("-10005"), "-KES 100.05");
  assert.equal(formatKES("900719925474099300"), "KES 9,007,199,254,740,993.00");
  for (const value of [
    "0",
    "-1",
    "1.001",
    "1e2",
    "NaN",
    "1,000",
    "10000000000.01",
    "01.00",
  ])
    assert.throws(() => parseKES(value));
  for (const value of [0, -1, 1.5, Number.MAX_SAFE_INTEGER, "100"])
    assert.throws(() => minorAmount(value));
});
test("fee items reject repeated codes, unsafe totals and unrecognized fields", () => {
  const item = {
    code: "tuition",
    description: " Tuition ",
    amountMinor: 10005,
  };
  assert.deepEqual(feeItems([item]), [
    { code: "TUITION", description: "Tuition", amountMinor: 10005 },
  ]);
  assert.throws(() => feeItems([item, { ...item, code: "TUITION" }]));
  assert.throws(() =>
    feeItems([
      { ...item, amountMinor: 1e12 },
      { ...item, code: "OTHER" },
    ]),
  );
  assert.throws(() => feeItems([{ ...item, tax: 0 }]));
  assert.throws(() => feeItems([]));
});
