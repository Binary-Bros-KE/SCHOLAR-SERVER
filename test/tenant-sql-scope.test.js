import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";

// Every SQL statement touching an institution table must filter by school_id.
// Row-level security is the database backstop; this check keeps the application honest.
const src = new URL("../src/", import.meta.url),
  migrations = new URL("../migrations/", import.meta.url);

// Platform-operator modules work across institutions by design, behind operator() and MFA,
// or run as local operator tooling. Institution-facing modules never belong here.
const platformModules = new Set([
  "account-crypto.js",
  "account-security.js",
  "platform-billing.js",
  "platform-bootstrap.js",
  "platform-monitoring.js",
  "platform.js",
  "tenants.js",
]);

// Deliberate exceptions: [file, distinctive SQL fragment, why it is safe].
const allowed = [
  ["web-service.js", "SELECT count(*) FROM memberships WHERE user_id=$1", "Counts the identity's institutions to refuse shared-identity recovery."],
  ["workspaces.js", "SELECT count(*) FROM memberships WHERE user_id=$1", "Counts the identity's institutions to refuse shared-identity recovery."],
  ["staff.js", "SELECT count(*) FROM memberships WHERE user_id=$1", "Counts the identity's institutions so a shared login's email or password is never changed from one tenant."],
  ["workspaces.js", "UPDATE devices SET revoked_at=COALESCE(revoked_at,now()) WHERE user_id=$1", "Password recovery revokes the identity's devices everywhere."],
  ["workspaces.js", "UPDATE memberships SET access_revision=access_revision+1 WHERE user_id=$1", "Password recovery invalidates the identity's offline grants everywhere."],
  // The account outbox is the identity-level delivery queue (school_id may be NULL); the sender
  // runs as the owning role and picks the recipient's own institution to send through.
  ["application-mail.js", "FROM account_outbox WHERE kind='password-recovery' AND sent_at IS NULL", "Claims due recovery codes across institutions for delivery."],
  ["application-mail.js", "UPDATE account_outbox SET attempts=attempts+1 WHERE id=$1", "Counts a delivery attempt on a claimed outbox row."],
  ["application-mail.js", "UPDATE account_outbox SET sent_at=now(),last_error=NULL WHERE id=$1", "Records a sent outbox row."],
  ["application-mail.js", "UPDATE account_outbox SET last_error=$2 WHERE id=$1", "Records why an outbox row could not be sent."],
];

function tenantTables() {
  const tables = new Set();
  for (const name of readdirSync(migrations).filter((n) => n.endsWith(".sql"))) {
    const sql = readFileSync(new URL(name, migrations), "utf8");
    for (const m of sql.matchAll(/CREATE TABLE (?:IF NOT EXISTS )?([a-z_]+)\s*\(([\s\S]*?)\);/gi)) {
      const like = /^\s*LIKE ([a-z_]+)/i.exec(m[2]);
      if (/\bschool_id\b/.test(m[2]) || (like && tables.has(like[1]))) tables.add(m[1]);
    }
    for (const m of sql.matchAll(/ALTER TABLE ([a-z_]+) ADD COLUMN school_id/gi)) tables.add(m[1]);
  }
  // Accounts belong to one institution, but are mostly read by the signed-in account's own id;
  // lookups by email are checked separately below, and row-level security backs both.
  tables.delete("users");
  return tables;
}

// Collects string and template literals, skipping comments and following nested `${...}`.
function literals(code) {
  const out = [];
  let i = 0;
  function string(quote) {
    const start = i++;
    let text = "";
    while (i < code.length && code[i] !== quote) {
      if (code[i] === "\\") {
        text += code.slice(i, i + 2);
        i += 2;
      } else if (quote === "`" && code.startsWith("${", i)) {
        const from = i;
        i += 2;
        expression();
        text += code.slice(from, i);
      } else text += code[i++];
    }
    i++;
    out.push({ index: start, text });
  }
  function expression() {
    let depth = 0;
    while (i < code.length) {
      if (code.startsWith("//", i) || code.startsWith("/*", i)) {
        const end = code.indexOf(code[i + 1] === "/" ? "\n" : "*/", i + 2);
        i = end < 0 ? code.length : end + 1;
      } else if (`"'\``.includes(code[i])) string(code[i]);
      else if (code[i] === "}" && depth-- === 0) return void i++;
      else if (code[i++] === "{") depth++;
    }
  }
  while (i < code.length) expression();
  return out;
}

function statements() {
  const found = [];
  for (const file of readdirSync(src).filter((n) => n.endsWith(".js") && !platformModules.has(n))) {
    const code = readFileSync(new URL(file, src), "utf8");
    for (const { index, text } of literals(code)) {
      const sql = text.replace(/\s+/g, " ").trim();
      if (!/^(SELECT|INSERT|UPDATE|DELETE|WITH)\b/i.test(sql)) continue;
      found.push({ file, line: code.slice(0, index).split("\n").length, sql });
    }
  }
  return found;
}

test("tenant tables are discovered from migrations", () => {
  const tables = tenantTables();
  for (const t of ["sync_records", "finance_invoices", "audit_events", "completion_history", "memberships"])
    assert.ok(tables.has(t), t);
  assert.ok(!tables.has("users") && !tables.has("schools"));
});

test("every account lookup by email names its institution, or operators", () => {
  const unscoped = [];
  for (const file of readdirSync(src).filter((n) => n.endsWith(".js"))) {
    const code = readFileSync(new URL(file, src), "utf8");
    for (const { index, text } of literals(code)) {
      const sql = text.replace(/\s+/g, " ").trim();
      if (/\bFROM users\b[^;]*\bemail ?= ?\$/i.test(sql) && !/school_id/.test(sql))
        unscoped.push(`${file}:${code.slice(0, index).split("\n").length} ${sql.slice(0, 120)}`);
    }
  }
  assert.deepEqual(unscoped, [], "Scope the email lookup to school_id (or school_id IS NULL for operators)");
});

test("the scanner reads statements through comments and nested templates", () => {
  const found = statements();
  assert.ok(found.length > 300, `only ${found.length} statements found`);
  assert.ok(found.some((s) => s.sql.startsWith("UPDATE memberships SET role = COALESCE($3, role)")));
  assert.deepEqual(
    literals("// it's\nq(`a ${x ? `SELECT 1` : 'b'} c`); /* \" */ q(\"SELECT 2\")").map((l) => l.text),
    ["SELECT 1", "b", "a ${x ? `SELECT 1` : 'b'} c", "SELECT 2"],
  );
});

test("every SQL statement on an institution table filters by school_id", () => {
  const tables = tenantTables(),
    used = new Set(),
    violations = [];
  for (const s of statements()) {
    if (/\bschool_id\b/.test(s.sql)) continue;
    const touched = [...s.sql.matchAll(/\b(?:FROM|JOIN|UPDATE|INTO)\s+([a-z_]+)/gi)]
      .map((x) => x.at(1))
      .filter((t) => tables.has(t));
    if (!touched.length) continue;
    const exception = allowed.findIndex(([file, fragment]) => file === s.file && s.sql.includes(fragment));
    if (exception >= 0) used.add(exception);
    else violations.push(`${s.file}:${s.line} [${touched.join(",")}] ${s.sql.slice(0, 160)}`);
  }
  assert.deepEqual(violations, [], "Add a school_id predicate, or document a reviewed exception:\n" + violations.join("\n"));
  const stale = allowed.filter((_, i) => !used.has(i)).map(([f, s]) => `${f}: ${s}`);
  assert.deepEqual(stale, [], "Remove exceptions that no longer match any statement");
});
