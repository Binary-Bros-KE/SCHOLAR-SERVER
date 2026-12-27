// A one-page A5 PDF of a fee receipt, written directly (text and lines in the standard Helvetica
// fonts), so no PDF library is needed. Text outside Latin-1 is replaced with "?".
// Written the way the app shows money, e.g. KES 2,000.00.
const kes = (minor) =>
  "KES " + (Number(minor) / 100).toLocaleString("en-KE", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const day = (iso) =>
  new Date(iso + "T00:00:00Z").toLocaleDateString("en-KE", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
const latin1 = (s) => String(s ?? "").replace(/[^\x20-\x7e\xa0-\xff]/g, "?");
const escape = (s) => latin1(s).replace(/[\\()]/g, (x) => "\\" + x);
// Approximate Helvetica width, enough to right-align short values and wrap long ones.
const width = (s, size) => latin1(s).length * size * 0.53;

function wrap(text, size, max) {
  const lines = [];
  let line = "";
  for (const word of latin1(text).split(/\s+/).filter(Boolean)) {
    const next = line ? line + " " + word : word;
    if (width(next, size) > max && line) {
      lines.push(line);
      line = word;
    } else line = next;
  }
  if (line) lines.push(line);
  return lines.length ? lines : [""];
}

export function receiptPdf({ institution, receipt, student, balanceMinor }) {
  const W = 420,
    H = 595,
    left = 40,
    right = W - 40,
    ops = [];
  const text = (x, y, s, size = 10, bold = false, gray = false) =>
    ops.push(`BT /${bold ? "F2" : "F1"} ${size} Tf ${gray ? "0.42 0.45 0.5 rg" : "0.07 0.09 0.15 rg"} ${x.toFixed(1)} ${y.toFixed(1)} Td (${escape(s)}) Tj ET`);
  const rule = (y) => ops.push(`0.86 0.88 0.91 RG 0.8 w ${left} ${y} m ${right} ${y} l S`);
  let y = H - 56;
  for (const line of wrap(institution, 17, right - left)) {
    text(left, y, line, 17, true);
    y -= 21;
  }
  text(left, y, "PAYMENT RECEIPT", 9, true, true);
  const number = "No. " + receipt.number;
  text(right - width(number, 10), y, number, 10, true);
  y -= 16;
  rule(y);
  y -= 30;
  text(left, y, "Amount received", 9, false, true);
  y -= 24;
  text(left, y, kes(receipt.amountMinor), 22, true);
  if (receipt.cancelled) text(right - width("CANCELLED", 12), y, "CANCELLED", 12, true);
  y -= 26;
  rule(y);
  y -= 22;
  const rows = [
    ["Received from", student.name],
    ["Admission no.", student.admissionNumber],
    ["Course", student.course],
    ["Date", day(receipt.paidOn)],
    ["Paid by", receipt.paymentMethod],
    ["Reference", receipt.reference],
    ["For", receipt.description],
    ["Balance now", kes(balanceMinor)],
  ];
  for (const [label, value] of rows) {
    text(left, y, label, 9, false, true);
    for (const line of wrap(value || "-", 10, right - left - 110)) {
      text(left + 110, y, line, 10, label === "Balance now");
      y -= 14;
    }
    y -= 8;
  }
  rule(y + 4);
  y -= 14;
  for (const line of wrap("Recorded by the institution. This receipt is not a payment-provider confirmation.", 8, right - left)) {
    text(left, y, line, 8, false, true);
    y -= 11;
  }
  const content = ops.join("\n");
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${W} ${H}] /Resources << /Font << /F1 4 0 R /F2 5 0 R >> >> /Contents 6 0 R >>`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>",
    `<< /Length ${Buffer.byteLength(content, "latin1")} >>\nstream\n${content}\nendstream`,
    `<< /Title (${escape("Receipt " + receipt.number)}) /Producer (School Desk) >>`,
  ];
  let out = "%PDF-1.4\n";
  const offsets = objects.map((o, i) => {
    const at = Buffer.byteLength(out, "latin1");
    out += `${i + 1} 0 obj\n${o}\nendobj\n`;
    return at;
  });
  const xref = Buffer.byteLength(out, "latin1");
  out +=
    `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n` +
    offsets.map((o) => String(o).padStart(10, "0") + " 00000 n \n").join("") +
    `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R /Info 7 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, "latin1");
}
