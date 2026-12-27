// An institution and signed-in owner as older versions created them, for tests that start from a
// partly migrated schema (before accounts belonged to an institution) and upgrade it later.
import { randomUUID } from "node:crypto";
import { transaction } from "../src/database.js";
import { hashPassword, hashToken, issueToken } from "../src/security.js";
import { seedSchoolSync } from "../src/sync.js";

export function legacyOwner(pool, { schoolName, email, name, password }) {
  const schoolId = randomUUID(),
    ownerId = randomUUID(),
    accessToken = issueToken();
  return transaction(pool, async (c) => {
    await c.query(
      "INSERT INTO users(id,email,name,password_hash) VALUES($1,$2,$3,$4)",
      [ownerId, email, name, await hashPassword(password)],
    );
    await c.query("INSERT INTO schools(id,name) VALUES($1,$2)", [
      schoolId,
      schoolName,
    ]);
    await seedSchoolSync(c, schoolId, schoolName);
    await c.query(
      "INSERT INTO memberships(school_id,user_id,role) VALUES($1,$2,'owner')",
      [schoolId, ownerId],
    );
    await c.query(
      "INSERT INTO audit_events(school_id,actor_id,event,entity_id,details) VALUES($1,$2,'school.provisioned',$1,'{}')",
      [schoolId, ownerId],
    );
    await c.query(
      "INSERT INTO sessions(token_hash,user_id,expires_at) VALUES($1,$2,now()+interval '8 hours')",
      [hashToken(accessToken), ownerId],
    );
    return { schoolId, ownerId, accessToken };
  });
}
