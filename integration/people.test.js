import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { postgresFixture } from "./postgres-fixture.js";
import { migrate } from "../src/database.js";
import { createService } from "../src/service.js";
import { createOfflineSigner } from "../src/offline-signer.js";
import { createApp } from "../src/app.js";
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { mkdir, copyFile } from "node:fs/promises";

test(
  "employee lifecycle and access administration against PostgreSQL",
  { timeout: 300000 },
  async (t) => {
    const { pool, directory, cleanup } = await postgresFixture(t);
    await migrate(pool);
    const service = createService(pool, {
      offlineSigner: createOfflineSigner(),
    });
    const password = "Scholar Employee Test Password!";
    const school = await service.provision({
      schoolName: "Scholar Institute",
      email: "owner@people.test",
      name: "Owner",
      password,
    });
    const token = (
      await service.login({ email: "owner@people.test", password })
    ).accessToken;
    const call = (
      action,
      subjectId,
      input,
      operationId = randomUUID(),
      actor = token,
      context = {},
    ) =>
      service.peopleCommand(actor, school.schoolId, context, {
        operationId,
        action,
        subjectId,
        input,
      });
    const id = randomUUID(),
      department = randomUUID();
    await call("department.create", department, { name: "Computing" });
    const data = {
      employeeNumber: "EMP-001",
      firstName: "Amina",
      lastName: "Otieno",
      email: "amina@people.test",
      phone: "0700123456",
      departmentId: department,
      position: "Tutor",
      startDate: "2025-01-01",
      reason: "Initial staff registration",
      effectiveOn: "2025-01-01",
    };
    let employee;
    await t.test(
      "create is idempotent, employee numbers unique, and stale edits preserve history",
      async () => {
        const operation = randomUUID();
        employee = await call("employee.create", id, data, operation);
        assert.deepEqual(
          await call("employee.create", id, data, operation),
          employee,
        );
        await assert.rejects(
          call("employee.create", randomUUID(), data),
          (error) => error.code === "23505",
        );
        const updated = await call("employee.update", id, {
          ...data,
          position: "Lecturer",
          version: employee.version,
        });
        await assert.rejects(
          call("employee.update", id, { ...data, version: employee.version }),
          /STALE_EMPLOYEE/,
        );
        assert.equal(
          (await service.peopleEmployee(token, school.schoolId, {}, id)).history
            .length,
          2,
        );
        employee = updated;
      },
    );
    await t.test(
      "active employment is required before invitation and activation links account atomically",
      async () => {
        await assert.rejects(
          call("account.invite", id, {
            version: employee.version,
            reason: "Invite draft",
            email: data.email,
            assignment: { workspace: "admin", role: "reception", scopeIds: [] },
          }),
          /EMPLOYEE_NOT_INVITABLE/,
        );
        employee = await call("employee.status", id, {
          version: employee.version,
          status: "active",
          effectiveOn: "2025-01-01",
          reason: "Employment approved",
        });
        const request = {
          version: employee.version,
          reason: "Reception workspace",
          email: data.email,
          assignment: { workspace: "admin", role: "reception", scopeIds: [] },
        };
        const op = randomUUID(),
          invite = await call("account.invite", id, request, op);
        assert.equal(
          (await call("account.invite", id, request, op)).invitationToken,
          undefined,
          "receipt stores no plaintext handoff token",
        );
        const accepted = await service.acceptInvitation({
          invitationToken: invite.invitationToken,
          name: "Amina",
          password,
        });
        const profile = await service.peopleEmployee(
          token,
          school.schoolId,
          {},
          id,
        );
        employee = profile.employee;
        assert.equal(employee.userId, accepted.userId);
        assert.equal(profile.assignments[0].role, "reception");
        const audit = JSON.stringify(
          (
            await pool.query(
              "SELECT details FROM audit_events WHERE school_id=$1",
              [school.schoolId],
            )
          ).rows,
        );
        assert.equal(audit.includes(invite.invitationToken), false);
        assert.equal(audit.includes(data.phone), false);
      },
    );
    let staffToken, device;
    await t.test(
      "staff cannot manage people; a Tutor device cannot exercise a separate Admin grant",
      async () => {
        staffToken = (await service.login({ email: data.email, password }))
          .accessToken;
        await assert.rejects(
          service.peopleDirectory(staffToken, school.schoolId, {}),
          /ADMIN_CONTEXT_REQUIRED/,
        );
        await call("assignment.set", id, {
          version: employee.version,
          reason: "Access administrator appointment",
          assignment: { workspace: "admin", role: "super_admin", scopeIds: [] },
        });
        employee = (
          await service.peopleEmployee(token, school.schoolId, {}, id)
        ).employee;
        await call("assignment.set", id, {
          version: employee.version,
          reason: "Tutor appointment",
          assignment: { workspace: "tutor", role: "tutor", scopeIds: [] },
        });
        employee = (
          await service.peopleEmployee(token, school.schoolId, {}, id)
        ).employee;
        const tutorId = randomUUID(),
          tutor = await service.workspaceDevice(
            staffToken,
            school.schoolId,
            "tutor",
            { deviceId: tutorId, name: "Tutor workstation" },
          );
        await assert.rejects(
          service.peopleDirectory(staffToken, school.schoolId, {
            workspace: "admin",
            deviceId: tutorId,
            deviceToken: tutor.deviceToken,
          }),
          /FORBIDDEN/,
        );
        const adminId = randomUUID();
        device = {
          deviceId: adminId,
          ...(await service.workspaceDevice(
            staffToken,
            school.schoolId,
            "admin",
            { deviceId: adminId, name: "Admin workstation" },
          )),
          workspace: "admin",
        };
        assert.equal(
          (await service.peopleDirectory(staffToken, school.schoolId, device))
            .employees.length,
          1,
        );
        await assert.rejects(
          call(
            "account.status",
            id,
            { version: employee.version, reason: "Self change", active: false },
            randomUUID(),
            staffToken,
            device,
          ),
          /CANNOT_CHANGE_SELF/,
        );
      },
    );
    await t.test(
      "suspension revokes employee workspaces/devices; reinstatement does not resurrect access",
      async () => {
        employee = await call("employee.status", id, {
          version: employee.version,
          status: "suspended",
          effectiveOn: "2025-06-01",
          reason: "Employment suspended",
        });
        let profile = await service.peopleEmployee(
          token,
          school.schoolId,
          {},
          id,
        );
        assert.equal(profile.membership.active, false);
        assert.deepEqual(profile.assignments, []);
        assert.equal(
          profile.devices.every((d) => d.revokedAt),
          true,
        );
        await assert.rejects(
          service.peopleDirectory(staffToken, school.schoolId, device),
          /FORBIDDEN/,
        );
        await assert.rejects(
          service.changeMember(token, school.schoolId, employee.userId, {
            active: true,
          }),
          /EMPLOYEE_INACTIVE/,
        );
        employee = await call("employee.status", id, {
          version: employee.version,
          status: "active",
          effectiveOn: "2025-07-01",
          reason: "Employment reinstated",
        });
        profile = await service.peopleEmployee(token, school.schoolId, {}, id);
        assert.equal(profile.membership.active, false);
        assert.deepEqual(profile.assignments, []);
        await call("account.status", id, {
          version: employee.version,
          active: true,
          reason: "Explicit account restoration",
        });
        employee = (
          await service.peopleEmployee(token, school.schoolId, {}, id)
        ).employee;
      },
    );
    await t.test(
      "termination and rehire preserve the original employment snapshot",
      async () => {
        employee = await call("employee.status", id, {
          version: employee.version,
          status: "ended",
          effectiveOn: "2025-08-01",
          reason: "Contract ended",
        });
        await assert.rejects(
          call("employee.status", id, {
            version: employee.version,
            status: "active",
            effectiveOn: "2025-09-01",
            reason: "Invalid reinstatement",
          }),
          /INVALID_EMPLOYEE_TRANSITION/,
        );
        await call("employee.rehire", id, {
          version: employee.version,
          departmentId: department,
          position: "Senior Tutor",
          effectiveOn: "2025-09-01",
          reason: "New contract",
        });
        const profile = await service.peopleEmployee(
          token,
          school.schoolId,
          {},
          id,
        );
        employee = profile.employee;
        assert.equal(employee.startDate, "2025-09-01");
        assert.equal(employee.endDate, null);
        assert.equal(
          profile.history.some((e) => e.snapshot.endDate === "2025-08-01"),
          true,
        );
      },
    );
    await t.test(
      "owner protections, tenant isolation, command rollback and cross-institution links",
      async () => {
        const ownerEmployee = randomUUID();
        await call("employee.create", ownerEmployee, {
          ...data,
          employeeNumber: "OWNER",
          email: "owner@people.test",
        });
        let row = (
          await service.peopleEmployee(
            token,
            school.schoolId,
            {},
            ownerEmployee,
          )
        ).employee;
        row = await call("employee.status", ownerEmployee, {
          version: row.version,
          status: "active",
          effectiveOn: "2025-01-01",
          reason: "Owner employment",
        });
        await call("account.link", ownerEmployee, {
          version: row.version,
          userId: school.ownerId,
          reason: "Explicit owner link",
        });
        row = (
          await service.peopleEmployee(
            token,
            school.schoolId,
            {},
            ownerEmployee,
          )
        ).employee;
        await assert.rejects(
          call("account.status", ownerEmployee, {
            version: row.version,
            active: false,
            reason: "Cannot remove owner",
          }),
          /CANNOT_CHANGE_SELF|OWNER_PROTECTED/,
        );
        const other = await service.provision({
          schoolName: "Other Institute",
          email: "other@people.test",
          name: "Other",
          password,
        });
        const otherToken = (
          await service.login({ email: "other@people.test", password })
        ).accessToken;
        await assert.rejects(
          service.peopleEmployee(otherToken, other.schoolId, {}, id),
          /NOT_FOUND/,
        );
        await assert.rejects(
          service.peopleDirectory(staffToken, other.schoolId, {}),
          /FORBIDDEN/,
        );
        const before = (
          await service.peopleEmployee(token, school.schoolId, {}, id)
        ).employee;
        await pool.query(
          "CREATE FUNCTION fail_people_audit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.event='employee.update' THEN RAISE EXCEPTION 'test audit failure'; END IF; RETURN NEW; END $$; CREATE TRIGGER fail_people_audit BEFORE INSERT ON audit_events FOR EACH ROW EXECUTE FUNCTION fail_people_audit()",
        );
        await assert.rejects(
          call("employee.update", id, {
            ...data,
            employeeNumber: "NOT-COMMITTED",
            version: before.version,
          }),
        );
        await pool.query(
          "DROP TRIGGER fail_people_audit ON audit_events; DROP FUNCTION fail_people_audit()",
        );
        assert.equal(
          (await service.peopleEmployee(token, school.schoolId, {}, id))
            .employee.employeeNumber,
          before.employeeNumber,
        );
      },
    );
    await t.test(
      "pending invitations cannot reactivate suspended employment, while separate Student access survives",
      async () => {
        const pendingId = randomUUID();
        await call("employee.create", pendingId, {
          ...data,
          employeeNumber: "PENDING",
          email: "pending@people.test",
        });
        let pending = (
          await service.peopleEmployee(token, school.schoolId, {}, pendingId)
        ).employee;
        pending = await call("employee.status", pendingId, {
          version: pending.version,
          status: "active",
          effectiveOn: "2025-01-01",
          reason: "Active employment",
        });
        const issued = await call("account.invite", pendingId, {
          version: pending.version,
          reason: "Employee invitation",
          email: "pending@people.test",
          assignment: { workspace: "admin", role: "reception", scopeIds: [] },
        });
        pending = (
          await service.peopleEmployee(token, school.schoolId, {}, pendingId)
        ).employee;
        await call("employee.status", pendingId, {
          version: pending.version,
          status: "suspended",
          effectiveOn: "2025-02-01",
          reason: "Suspended before activation",
        });
        await assert.rejects(
          service.acceptInvitation({
            invitationToken: issued.invitationToken,
            name: "Pending Employee",
            password,
          }),
          /INVITATION_UNAVAILABLE|EMPLOYEE_NOT_INVITABLE/,
        );
        const dualId = randomUUID();
        await call("employee.create", dualId, {
          ...data,
          employeeNumber: "DUAL",
          email: "dual@people.test",
        });
        let dual = (
          await service.peopleEmployee(token, school.schoolId, {}, dualId)
        ).employee;
        dual = await call("employee.status", dualId, {
          version: dual.version,
          status: "active",
          effectiveOn: "2025-01-01",
          reason: "Active employment",
        });
        const invitation = await call("account.invite", dualId, {
          version: dual.version,
          reason: "Employee invitation",
          email: "dual@people.test",
          assignment: { workspace: "admin", role: "reception", scopeIds: [] },
        });
        const member = await service.acceptInvitation({
          invitationToken: invitation.invitationToken,
          name: "Dual Identity",
          password,
        });
        const studentId = randomUUID();
        await pool.query(
          "INSERT INTO sync_records(school_id,entity_type,entity_id,version,payload) VALUES($1,'student',$2,1,$3)",
          [
            school.schoolId,
            studentId,
            {
              admissionNumber: "DUAL-STUDENT",
              firstName: "Dual",
              lastName: "Identity",
              birthDate: null,
              active: true,
            },
          ],
        );
        await service.assignWorkspace(token, school.schoolId, member.userId, {
          workspace: "student",
          role: "student",
          scopeIds: [studentId],
        });
        dual = (
          await service.peopleEmployee(token, school.schoolId, {}, dualId)
        ).employee;
        await call("employee.status", dualId, {
          version: dual.version,
          status: "suspended",
          effectiveOn: "2025-03-01",
          reason: "Employee duties suspended",
        });
        const profile = await service.peopleEmployee(
          token,
          school.schoolId,
          {},
          dualId,
        );
        assert.equal(profile.membership.active, true);
        assert.deepEqual(
          profile.assignments.map((a) => a.workspace),
          ["student"],
        );
      },
    );
    await t.test(
      "concurrent duplicate employee numbers cannot create two people",
      async () => {
        const results = await Promise.allSettled([
          call("employee.create", randomUUID(), {
            ...data,
            employeeNumber: "CONCURRENT",
          }),
          call("employee.create", randomUUID(), {
            ...data,
            employeeNumber: "CONCURRENT",
          }),
        ]);
        assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
        assert.equal(
          Number(
            (
              await pool.query(
                "SELECT count(*) FROM employees WHERE school_id=$1 AND employee_number='CONCURRENT'",
                [school.schoolId],
              )
            ).rows[0].count,
          ),
          1,
        );
      },
    );
    
  },
);
