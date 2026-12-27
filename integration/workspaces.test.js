import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { postgresFixture } from "./postgres-fixture.js";
import { migrate } from "../src/database.js";
import { createService } from "../src/service.js";
import { createOfflineSigner } from "../src/offline-signer.js";
import { createApp } from "../src/app.js";
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { mkdir, copyFile } from "node:fs/promises";
import { issueOwnerRecovery } from "../src/operator-recovery.js";
import { outboxToken } from "./outbox-fixture.js";
import { members } from "./member-fixture.js";

test(
  "scoped workspaces, authorization epochs, activation and recovery against PostgreSQL",
  { timeout: 300000 },
  async (t) => {
    const { pool, directory, cleanup } = await postgresFixture(t);
    await migrate(pool);
    const securityKey = randomBytes(32);
    const service = createService(pool, {
      offlineSigner: createOfflineSigner(),
      securityKey,
    });
    const password = "Scholar Workspace Test Password!";
    const school = await service.provision({
      schoolName: "Tertiary Institute",
      email: "owner@test.example",
      name: "Owner",
      password,
    });
    const token = (
      await service.login({ email: "owner@test.example", password })
    ).accessToken;
    const studentA = randomUUID(),
      studentB = randomUUID(),
      classA = randomUUID(),
      classB = randomUUID(),
      year = randomUUID();
    async function record(type, id, payload) {
      await pool.query(
        "INSERT INTO sync_records(school_id,entity_type,entity_id,version,payload) VALUES($1,$2,$3,1,$4)",
        [school.schoolId, type, id, payload],
      );
    }
    await record("academicYear", year, {
      name: "2026",
      startDate: "2026-01-01",
      endDate: "2026-12-31",
      status: "open",
    });
    for (const [id, name] of [
      [classA, "A"],
      [classB, "B"],
    ])
      await record("class", id, {
        academicYearId: year,
        name,
        capacity: null,
        active: true,
      });
    for (const [id, c, name] of [
      [studentA, classA, "Alice"],
      [studentB, classB, "Brian"],
    ]) {
      await record("student", id, {
        admissionNumber: name,
        firstName: name,
        lastName: "Learner",
        birthDate: "2000-01-01",
        active: true,
      });
      await record("enrollment", randomUUID(), {
        studentId: id,
        classId: c,
        academicYearId: year,
        status: "active",
        enrolledOn: "2026-01-01",
        endedOn: null,
      });
      await record("guardian", randomUUID(), {
        name: `${name} secret contact`,
        phone: "123456789",
        email: null,
        active: true,
      });
    }
    async function member(email, assignment) {
      const invite = await members(pool).inviteWorkspace(token, school.schoolId, {
        email,
        assignment,
      });
      const accepted = await members(pool).acceptInvitation({
        invitationToken: invite.invitationToken,
        name: email,
        password,
      });
      const accessToken = (await service.login({ email, password }))
        .accessToken;
      const deviceId = randomUUID();
      const { deviceToken } = await service.workspaceDevice(
        accessToken,
        school.schoolId,
        assignment.workspace,
        { deviceId, name: "Test profile" },
      );
      return { userId: accepted.userId, accessToken, deviceId, deviceToken };
    }
    const a = await member("a@test.example", {
      workspace: "student",
      role: "student",
      scopeIds: [studentA],
    });
    const b = await member("b@test.example", {
      workspace: "student",
      role: "student",
      scopeIds: [studentB],
    });
    const tutor = await member("tutor@test.example", {
      workspace: "tutor",
      role: "tutor",
      scopeIds: [classA],
    });
    const snapshot = (user, workspace, input = {}) =>
      service.workspaceSnapshot(
        user.accessToken,
        school.schoolId,
        workspace,
        user.deviceId,
        user.deviceToken,
        input,
      );
    await t.test(
      "operator recovery requires the institution owner and stores only token hashes",
      async () => {
        await assert.rejects(
          issueOwnerRecovery(pool, {
            schoolId: school.schoolId,
            email: "a@test.example",
            reason: "Test owner recovery",
          }),
          /OWNER_NOT_FOUND/,
        );
        const result = await issueOwnerRecovery(pool, {
          schoolId: school.schoolId,
          email: "owner@test.example",
          reason: "Local operator recovery drill",
        });
        assert.equal(result.delivery, "operator-handoff");
        const rows = (
          await pool.query(
            "SELECT token_hash FROM password_recovery WHERE user_id=$1 AND consumed_at IS NULL",
            [school.ownerId],
          )
        ).rows;
        assert.equal(rows.length, 1);
        assert.notEqual(rows[0].token_hash, result.recoveryToken);
        assert.equal(
          JSON.stringify(
            (
              await pool.query(
                "SELECT details FROM audit_events WHERE school_id=$1",
                [school.schoolId],
              )
            ).rows,
          ).includes(result.recoveryToken),
          false,
        );
      },
    );
    await t.test(
      "student receives only own records and cannot use legacy APIs or another workspace/cursor",
      async () => {
        const own = await snapshot(a, "student");
        assert.equal(
          own.records.filter((r) => r.entityType === "student").length,
          1,
        );
        assert.equal(
          own.records.find((r) => r.entityType === "student").entityId,
          studentA,
        );
        assert.equal(JSON.stringify(own).includes("Brian"), false);
        assert.equal(
          own.records.some((r) => r.entityType === "guardian"),
          false,
        );
        await assert.rejects(
          service.syncPull(
            a.accessToken,
            school.schoolId,
            a.deviceId,
            a.deviceToken,
          ),
          /SCOPED_WORKSPACE_REQUIRED/,
        );
        await assert.rejects(
          service.getSchool(a.accessToken, school.schoolId),
          /SCOPED_WORKSPACE_REQUIRED/,
        );
        await assert.rejects(snapshot(a, "admin"), /INVALID_DEVICE/);
        await assert.rejects(
          snapshot(b, "student", { snapshotId: own.snapshotId, offset: 0 }),
          /SNAPSHOT_EXPIRED_OR_SCOPE_CHANGED/,
        );
        await assert.rejects(
          service.assignWorkspace(a.accessToken, school.schoolId, b.userId, {
            workspace: "admin",
            role: "super_admin",
            scopeIds: [],
          }),
          /FORBIDDEN/,
        );
      },
    );
    await t.test(
      "tutor roster is minimal and reassignment invalidates cursor without record edits",
      async () => {
        const first = await snapshot(tutor, "tutor");
        assert.equal(
          first.records.find((r) => r.entityType === "student").entityId,
          studentA,
        );
        assert.equal(
          JSON.stringify(first.records).includes("birthDate"),
          false,
        );
        await service.assignWorkspace(token, school.schoolId, tutor.userId, {
          workspace: "tutor",
          role: "tutor",
          scopeIds: [classB],
        });
        await assert.rejects(
          snapshot(tutor, "tutor", { snapshotId: first.snapshotId, offset: 0 }),
          /SNAPSHOT_EXPIRED_OR_SCOPE_CHANGED/,
        );
        const second = await snapshot(tutor, "tutor");
        assert.equal(second.revision > first.revision, true);
        assert.equal(
          second.records.find((r) => r.entityType === "student").entityId,
          studentB,
        );
        assert.equal(JSON.stringify(second).includes("Alice"), false);
        await assert.rejects(
          service.assignWorkspace(token, school.schoolId, school.ownerId, {
            workspace: "admin",
            role: "auditor",
            scopeIds: [],
          }),
          /OWNER_PROTECTED/,
        );
      },
    );
    await t.test(
      "recovery token is single use and revokes sessions/devices",
      async () => {
        const recovery = await service.issueRecovery(token, "a@test.example");
        assert.deepEqual(recovery, { delivery: "queued", expiresInMinutes: 30 });
        const recoveryToken = await outboxToken(
          pool,
          securityKey,
          "a@test.example",
          "password-recovery",
        );
        await service.recoverPassword({
          recoveryToken,
          password: "Changed Scholar Password!",
        });
        await assert.rejects(
          service.recoverPassword({
            recoveryToken,
            password,
          }),
          /RECOVERY_UNAVAILABLE/,
        );
        await assert.rejects(snapshot(a, "student"), /UNAUTHORIZED/);
        await assert.rejects(
          service.login({ email: "a@test.example", password }),
          /INVALID_CREDENTIALS/,
        );
        assert.ok(
          (
            await service.login({
              email: "a@test.example",
              password: "Changed Scholar Password!",
            })
          ).accessToken,
        );
      },
    );
    
  },
);
