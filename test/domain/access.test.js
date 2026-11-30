import test from "node:test";
import assert from "node:assert/strict";
import {
  projectWorkspace,
  workspaceRole,
  workspaceActions,
} from "../../src/domain/access.js";
import { verifyOfflineGrant } from "../../test-support/sync-engine/src/offline-access.js";
import { createOfflineSigner } from "../../src/offline-signer.js";

test("workspace projections remove private fields, unrelated people and unassigned classes", () => {
  const records = [
    {
      entityType: "school",
      entityId: "school",
      payload: { name: "Institute" },
    },
    {
      entityType: "student",
      entityId: "A",
      payload: {
        firstName: "Alice",
        lastName: "A",
        admissionNumber: "A",
        birthDate: "2000-01-01",
        active: true,
      },
    },
    {
      entityType: "student",
      entityId: "B",
      payload: {
        firstName: "Brian",
        lastName: "B",
        admissionNumber: "B",
        birthDate: "2001-01-01",
        active: true,
      },
    },
    {
      entityType: "enrollment",
      entityId: "EA",
      payload: {
        studentId: "A",
        classId: "CA",
        academicYearId: "Y",
        status: "active",
        placements: [{ classId: "SECRET" }],
      },
    },
    {
      entityType: "enrollment",
      entityId: "EB",
      payload: {
        studentId: "B",
        classId: "CB",
        academicYearId: "Y",
        status: "active",
      },
    },
    {
      entityType: "class",
      entityId: "CA",
      payload: { name: "Class A", academicYearId: "Y" },
    },
    {
      entityType: "guardian",
      entityId: "G",
      payload: { name: "Private contact" },
    },
    { entityType: "note", entityId: "N", payload: { text: "Private note" } },
  ];
  const tutor = projectWorkspace(records, {
    workspace: "tutor",
    role: "tutor",
    scopeIds: ["CA"],
  });
  assert.deepEqual(
    tutor.filter((r) => r.entityType === "student").map((r) => r.entityId),
    ["A"],
  );
  assert.equal(JSON.stringify(tutor).includes("birthDate"), false);
  assert.equal(JSON.stringify(tutor).includes("SECRET"), false);
  assert.equal(
    tutor.some((r) => ["guardian", "note"].includes(r.entityType)),
    false,
  );
  const student = projectWorkspace(records, {
    workspace: "student",
    role: "student",
    scopeIds: ["B"],
  });
  assert.deepEqual(
    student.filter((r) => r.entityType === "student").map((r) => r.entityId),
    ["B"],
  );
  assert.equal(workspaceRole("student", "super_admin"), false);
  assert.deepEqual(workspaceActions("invented"), []);
});

test("workspace offline grants bind context, profile and access revision without extending expiry", () => {
  const now = Date.now();
  const credentials = {
    userId: "user",
    schoolId: "school",
    deviceId: "device",
    workspace: "student",
    revision: 2,
  };
  credentials.offlineGrant = createOfflineSigner().issue(
    {
      ...credentials,
      role: "viewer",
      profileId: "device",
      policyVersion: 1,
      actions: ["workspace.read"],
      scopes: ["student-A"],
    },
    now,
  );
  assert.equal(verifyOfflineGrant(credentials, now).workspace, "student");
  for (const change of [
    { workspace: "admin" },
    { deviceId: "another" },
    { revision: 3 },
  ])
    assert.throws(
      () => verifyOfflineGrant({ ...credentials, ...change }, now),
      /SCOPE_MISMATCH/,
    );
  assert.throws(
    () => verifyOfflineGrant(credentials, now + 72 * 3600000),
    /EXPIRED/,
  );
});
