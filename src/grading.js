import { createHash, randomUUID } from "node:crypto";
import { authorizeWebRoles } from "./web-context.js";
import { canonicalAcademic } from "./domain/academics.js";
import { gradingPolicy, gradeScore } from "./domain/grading.js";
import { fail } from "./errors.js";
import * as v from "./validation.js";
const one = async (c, sql, args) => (await c.query(sql, args)).rows[0];
const hash = (x) =>
  createHash("sha256")
    .update(JSON.stringify(canonicalAcademic(x)))
    .digest("hex");
export function createGradingService(pool, { withSchool }) {
  const within = (token, s, context, write, work) =>
    withSchool(
      token,
      s,
      false,
      async (c, user, m) => {
        const role = await authorizeWebRoles(
          c,
          token,
          s,
          user.user_id,
          m,
          context,
          write
            ? ["super_admin", "academic_admin"]
            : ["super_admin", "academic_admin", "registrar", "auditor"],
        );
        await c.query(
          "INSERT INTO grading_heads(school_id) VALUES($1) ON CONFLICT DO NOTHING",
          [s],
        );
        await c.query(
          `SELECT revision FROM grading_heads WHERE school_id=$1 FOR ${write ? "UPDATE" : "SHARE"}`,
          [s],
        );
        return work(c, user.user_id, role);
      },
      true,
    );
  return {
    gradingPolicies(token, s, context) {
      return within(token, s, context, false, async (c, actor, role) => {
        const policies = (
          await c.query(
            "SELECT id,version,status,payload,published_at FROM grading_policies WHERE school_id=$1 ORDER BY id LIMIT 201",
            [s],
          )
        ).rows;
        if (policies.length > 200) fail(413, "GRADING_POLICY_LIMIT");
        return {
          policies,
          canManage: ["super_admin", "academic_admin"].includes(role),
        };
      });
    },
    gradingPreview(token, s, context, input) {
      v.fields(input, ["policyId", "version", "scoreHundredths"]);
      v.uuid(input.policyId);
      if (!Number.isSafeInteger(input.version) || input.version < 1)
        fail(400, "INVALID_INPUT");
      return within(token, s, context, false, async (c) => {
        const p = await one(
          c,
          "SELECT payload,status,version FROM grading_policies WHERE school_id=$1 AND id=$2",
          [s, input.policyId],
        );
        if (!p) fail(404, "NOT_FOUND");
        if (p.version !== input.version) fail(409, "STALE_GRADING_POLICY");
        return {
          ...gradeScore(p.payload, input.scoreHundredths),
          status: p.status,
          version: p.version,
        };
      });
    },
    gradingCommand(token, s, context, input) {
      v.fields(input, [
        "operationId",
        "action",
        "policyId",
        "version",
        "policy",
        "reason",
      ]);
      v.uuid(input.operationId);
      const reason = v.text(input.reason, 2000);
      if (
        !["save", "publish", "clone"].includes(input.action) ||
        !Number.isSafeInteger(input.version) ||
        input.version < 0
      )
        fail(400, "INVALID_INPUT");
      if (input.policyId !== null) v.uuid(input.policyId);
      const payload =
        input.action === "save" ? gradingPolicy(input.policy) : null;
      if (input.action !== "save" && (input.policy !== null || !input.policyId))
        fail(400, "INVALID_INPUT");
      return within(token, s, context, true, async (c, actor) => {
        const requestHash = hash(input);
        const receipt = await one(
          c,
          "SELECT * FROM grading_commands WHERE school_id=$1 AND operation_id=$2",
          [s, input.operationId],
        );
        if (receipt) {
          if (
            receipt.actor_id !== actor ||
            receipt.request_hash !== requestHash
          )
            fail(409, "OPERATION_REUSED");
          return { ...receipt.response, replayed: true };
        }
        const old = input.policyId
          ? await one(
              c,
              "SELECT * FROM grading_policies WHERE school_id=$1 AND id=$2",
              [s, input.policyId],
            )
          : null;
        if (input.policyId && !old) fail(404, "NOT_FOUND");
        if ((old?.version ?? 0) !== input.version)
          fail(409, "STALE_GRADING_POLICY");
        let result;
        if (input.action === "clone" || !old) {
          const count = await one(
            c,
            "SELECT count(*)::int AS count FROM grading_policies WHERE school_id=$1",
            [s],
          );
          if (count.count >= 200) fail(413, "GRADING_POLICY_LIMIT");
          result = await one(
            c,
            "INSERT INTO grading_policies(school_id,id,status,payload,created_by) VALUES($1,$2,'draft',$3,$4) RETURNING id,version,status",
            [s, randomUUID(), payload ?? old.payload, actor],
          );
        } else {
          if (old.status !== "draft") fail(409, "GRADING_POLICY_FROZEN");
          // Validate again at publication, even if a draft predates current validation.
          const policy = gradingPolicy(payload ?? old.payload);
          result = await one(
            c,
            "UPDATE grading_policies SET version=version+1,payload=$3,status=$4,published_by=$5,published_at=CASE WHEN $4='published' THEN now() ELSE NULL END WHERE school_id=$1 AND id=$2 RETURNING id,version,status",
            [
              s,
              old.id,
              policy,
              input.action === "publish" ? "published" : "draft",
              input.action === "publish" ? actor : null,
            ],
          );
        }
        await c.query(
          "UPDATE grading_heads SET revision=revision+1 WHERE school_id=$1",
          [s],
        );
        await c.query(
          "INSERT INTO audit_events(school_id,actor_id,event,entity_id,details) VALUES($1,$2,$3,$4,$5)",
          [
            s,
            actor,
            "grading." + input.action,
            result.id,
            {
              reason,
              before: old
                ? {
                    id: old.id,
                    version: old.version,
                    status: old.status,
                    payload: old.payload,
                  }
                : null,
              after: { ...result, payload: payload ?? old.payload },
            },
          ],
        );
        await c.query(
          "INSERT INTO grading_commands(school_id,operation_id,actor_id,request_hash,response) VALUES($1,$2,$3,$4,$5)",
          [s, input.operationId, actor, requestHash, result],
        );
        return result;
      });
    },
  };
}
