import test from "node:test";
import assert from "node:assert/strict";
import { studentProfile } from "../../src/domain/registration.js";
test("student contact profiles reject malformed, excessive and unrecognized data", () => {
  const profile = {
    preferredName: null,
    email: null,
    phone: null,
    address: null,
    contacts: [],
    sponsors: [],
  };
  assert.equal(
    studentProfile({ ...profile, email: " USER@Example.org " }).email,
    "user@example.org",
  );
  assert.throws(() => studentProfile({ ...profile, schoolId: "forged" }));
  assert.throws(() =>
    studentProfile({ ...profile, contacts: Array(11).fill({}) }),
  );
  assert.throws(() => studentProfile({ ...profile, email: "invalid" }));
  assert.throws(() =>
    studentProfile({
      ...profile,
      contacts: [
        {
          name: "Contact",
          email: null,
          phone: null,
          relationship: "Parent",
          isEmergency: "true",
        },
      ],
    }),
  );
});
