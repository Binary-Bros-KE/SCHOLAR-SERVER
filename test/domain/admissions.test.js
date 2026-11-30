import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import {
  applicationDraft,
  admissionPolicy,
  admissionTransition,
} from "../../src/domain/admissions.js";
test("admission drafts and checklists reject invalid identity and ambiguous requirements", () => {
  const p = {
    firstName: "Brian",
    lastName: "Mwangi",
    birthDate: "2000-01-01",
    email: "BRIAN@example.org",
    phone: null,
    intakeId: randomUUID(),
    cohortId: null,
  };
  assert.equal(applicationDraft(p).email, "brian@example.org");
  for (const birthDate of ["bad", "2026-02-30", "3000-01-01"])
    assert.throws(() => applicationDraft({ ...p, birthDate }), /BIRTH_DATE/);
  assert.throws(
    () => applicationDraft({ ...p, state: "admitted" }),
    /INVALID_INPUT/,
  );
  assert.throws(
    () =>
      admissionPolicy({
        documents: [
          { code: "id", name: "ID", required: true },
          { code: "ID", name: "Identity", required: false },
        ],
      }),
    /DUPLICATE_DOCUMENT/,
  );
  assert.throws(
    () => admissionTransition("draft", "admitted"),
    /INVALID_TRANSITION/,
  );
  assert.throws(
    () => admissionTransition("rejected", "offered"),
    /INVALID_TRANSITION/,
  );
});
