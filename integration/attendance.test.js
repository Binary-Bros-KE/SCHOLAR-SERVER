import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { postgresFixture } from "./postgres-fixture.js";
import { migrate } from "../src/database.js";
import { createService } from "../src/service.js";
import { createOfflineSigner } from "../src/offline-signer.js";
import { createApp } from "../src/app.js";
import { openLocalStore } from "../test-support/database-sqlite/src/index.js";
import { members } from "./member-fixture.js";
import {
  createCloudAccount,
  createHttpTransport,
} from "../test-support/sync-engine/src/index.js";

test(
  "Attendance across independent SQLite devices and real PostgreSQL",
  { timeout: 180000 },
  async (t) => {
    const { pool, directory, cleanup } = await postgresFixture(t);
    await migrate(pool);
    const service = createService(pool, {
      offlineSigner: createOfflineSigner(),
    });
    const password = "Scholar Attendance Test Password!";
    const school = await service.provision({
      schoolName: "Attendance School",
      email: "owner@attendance.test",
      name: "Owner",
      password,
    });
    const other = await service.provision({
      schoolName: "Other school",
      email: "other@attendance.test",
      name: "Other",
      password,
    });
    const server = createApp({
      service,
      authLimit: 100,
      logger: { error() {} },
    });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    cleanup.push(async () => {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    });
    const origin = `http://127.0.0.1:${server.address().port}`;
    function device(name) {
      let saved;
      const vault = {
        read: () => (saved ? structuredClone(saved) : null),
        write: (v) => {
          saved = structuredClone(v);
        },
        clear: () => {
          saved = null;
        },
      };
      const d = {
        filename: join(directory, `${name}.sqlite`),
        vault,
        store: null,
        account: null,
      };
      d.reopen = () => {
        d.store?.close();
        d.store = openLocalStore(d.filename);
        d.account = createCloudAccount({ store: d.store, vault });
      };
      d.reopen();
      cleanup.push(() => d.store.close());
      d.connect = (email = "owner@attendance.test") =>
        d.account.connect({
          serverUrl: origin,
          email,
          password,
          schoolId: school.schoolId,
          deviceName: name,
        });
      return d;
    }
    const a = device("attendance-a"),
      b = device("attendance-b");
    await a.connect();
    await a.account.sync();
    const invitation = await members(pool).invite(
      a.vault.read().accessToken,
      school.schoolId,
      { email: "staff@attendance.test", role: "staff" },
    );
    await members(pool).acceptInvitation({
      invitationToken: invitation.invitationToken,
      name: "Attendance staff",
      password,
    });
    await b.connect("staff@attendance.test");
    await b.account.sync();
    await b.account.setOfflinePin("583941");
    const save = (type, payload, id) =>
      a.store.saveSchoolRecord(type, payload, id);
    const year = save("academicYear", {
      name: "2026",
      startDate: "2026-01-01",
      endDate: "2026-12-31",
      status: "open",
    });
    const east = save("class", {
      academicYearId: year.entityId,
      name: "East",
      capacity: 30,
      active: true,
    });
    const west = save("class", {
      academicYearId: year.entityId,
      name: "West",
      capacity: 30,
      active: true,
    });
    const student = save("student", {
      admissionNumber: "ATT-001",
      firstName: "School",
      lastName: "Learner",
      birthDate: null,
      active: true,
    });
    const enrollment = save("enrollment", {
      studentId: student.entityId,
      classId: east.entityId,
      academicYearId: year.entityId,
      status: "active",
      enrolledOn: "2026-01-01",
      endedOn: null,
      placements: [{ classId: east.entityId, from: "2026-01-01", to: null }],
    });
    const settings = save("attendanceSettings", { timeZone: "Africa/Nairobi" });
    await a.account.sync();
    await b.account.sync();
    const payload = (date, status = "present") => ({
      studentId: student.entityId,
      enrollmentId: enrollment.entityId,
      academicYearId: year.entityId,
      classId: east.entityId,
      settingsId: settings.entityId,
      date,
      status,
      note: null,
      voided: false,
    });
    await t.test(
      "two offline daily marks share an identity, retain a conflict, and converge after explicit correction",
      async () => {
        const left = a.store.saveSchoolRecord(
          "attendance",
          payload("2026-02-02"),
        );
        const right = b.store.saveSchoolRecord(
          "attendance",
          payload("2026-02-02", "absent"),
        );
        assert.equal(left.entityId, right.entityId);
        assert.equal((await a.account.sync()).state, "synced");
        assert.equal((await b.account.sync()).state, "conflicts");
        const conflict = b.store.listConflicts()[0];
        assert.equal(conflict.remote.payload.status, "present");
        assert.equal(conflict.local.payload.status, "absent");
        b.reopen();
        assert.throws(
          () => b.account.authorize("attendance"),
          /LOCAL_ACCESS_LOCKED/,
        );
        await b.account.unlockOffline("583941");
        b.store.resolveConflict(conflict.operationId, "local");
        assert.equal((await b.account.sync()).state, "synced");
        await a.account.sync();
        assert.equal(
          a.store.listSchoolRecords("attendance")[0].payload.status,
          "absent",
        );
        assert.equal(
          (
            await pool.query(
              "SELECT count(*)::int AS n FROM sync_records WHERE school_id=$1 AND entity_type='attendance'",
              [school.schoolId],
            )
          ).rows[0].n,
          1,
        );
      },
    );
    await t.test(
      "lost attendance acknowledgements retry identically without creating another mark",
      async () => {
        const mark = save("attendance", payload("2026-02-03", "late")),
          wire = a.store.prepareNextChange(),
          transport = createHttpTransport(a.vault.read());
        const first = await transport.request(
          `/v1/schools/${school.schoolId}/sync/push`,
          { method: "POST", body: { protocolVersion: 1, change: wire } },
        );
        const retry = await transport.request(
          `/v1/schools/${school.schoolId}/sync/push`,
          { method: "POST", body: { protocolVersion: 1, change: wire } },
        );
        assert.deepEqual(retry, first);
        assert.equal(first.record.entityId, mark.entityId);
        a.store.applyPushResponse(retry);
        await a.account.sync();
        await b.account.sync();
      },
    );
    await t.test(
      "a concurrent historical transfer is refused when it would invalidate accepted marks",
      async () => {
        const transfer = {
          ...enrollment.payload,
          classId: west.entityId,
          placements: [
            { classId: east.entityId, from: "2026-01-01", to: "2026-01-31" },
            { classId: west.entityId, from: "2026-02-01", to: null },
          ],
        };
        // The local guard also protects records already present on this device.
        assert.throws(
          () =>
            b.store.saveSchoolRecord(
              "enrollment",
              transfer,
              enrollment.entityId,
            ),
          /ATTENDANCE_HISTORY_IN_USE/,
        );
        const credentials = b.vault.read(),
          response = await createHttpTransport(credentials).request(
            `/v1/schools/${school.schoolId}/sync/push`,
            {
              method: "POST",
              body: {
                protocolVersion: 1,
                change: {
                  operationId: randomUUID(),
                  schoolId: school.schoolId,
                  deviceId: credentials.deviceId,
                  entityType: "enrollment",
                  entityId: enrollment.entityId,
                  operation: "upsert",
                  baseVersion: 1,
                  localRevision: 2,
                  payload: transfer,
                },
              },
            },
          );
        assert.equal(response.outcome, "rejected");
        assert.equal(response.reason, "ATTENDANCE_HISTORY_IN_USE");
      },
    );
    await t.test(
      "server rejects future/cross-school marks and staff cannot change attendance settings",
      async () => {
        const credentials = b.vault.read(),
          transport = createHttpTransport(credentials);
        function push(type, id, payload, baseVersion = 0) {
          return transport.request(`/v1/schools/${school.schoolId}/sync/push`, {
            method: "POST",
            body: {
              protocolVersion: 1,
              change: {
                operationId: randomUUID(),
                schoolId: school.schoolId,
                deviceId: credentials.deviceId,
                entityType: type,
                entityId: id,
                operation: "upsert",
                baseVersion,
                localRevision: 1,
                payload,
              },
            },
          });
        }
        await assert.rejects(
          () =>
            push(
              "attendanceSettings",
              settings.entityId,
              { timeZone: "UTC" },
              1,
            ),
          (error) => error.status === 403,
        );
        const { attendanceId } = await import(
          "../src/domain/index.js"
        );
        const future = await push(
          "attendance",
          attendanceId(student.entityId, "2099-01-01"),
          payload("2099-01-01"),
        );
        assert.equal(future.reason, "FUTURE_ATTENDANCE");
    const foreignYearId=randomUUID();
    await pool.query("INSERT INTO sync_records(school_id,entity_type,entity_id,version,payload) VALUES($1,'academicYear',$2,1,$3)",[other.schoolId,foreignYearId,{name:'Other school year',startDate:'2026-01-01',endDate:'2026-12-31',status:'open'}]);
    const scoped = await push(
          "attendance",
          attendanceId(student.entityId, "2026-02-04"),
      { ...payload("2026-02-04"), academicYearId: foreignYearId },
        );
        assert.equal(scoped.reason, "REFERENCE_NOT_FOUND");
        const audits = (
          await pool.query(
            "SELECT details FROM audit_events WHERE school_id=$1 AND event='sync.applied'",
            [school.schoolId],
          )
        ).rows;
        assert.ok(audits.some((r) => r.details.entityType === "attendance"));
        assert.ok(
          audits.every(
            (r) => !JSON.stringify(r.details).includes("School Learner"),
          ),
        );
      },
    );
  },
);
