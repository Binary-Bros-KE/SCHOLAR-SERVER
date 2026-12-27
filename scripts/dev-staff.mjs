// Adds sample employees with sign-in access to a development tenant, one or more per role.
// Each signs in as firstnamelastname@scholar.test with the password 12345.
// Usage: npm run dev:staff -- [slug]            (default scholar-dev)
//        npm run dev:staff -- --remove [slug]   removes them again
import { randomUUID } from "node:crypto";
import pg from "pg";
import { hashPassword } from "../src/security.js";

const args = process.argv.slice(2),
  remove = args.includes("--remove"),
  slug = args.find((a) => a !== "--remove") ?? "scholar-dev",
  domain = "scholar.test",
  password = "12345";
if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is not set.");

// [first, last, role key, department, job title, employment type]
const people = [
  ["Grace", "Wambui", "super_admin", "Management", "Director", "official"],
  ["Brian", "Otieno", "registrar", "Management", "Registrar", "official"],
  ["Faith", "Njeri", "registrar", "Non-teaching", "Admissions officer", "official"],
  ["David", "Kamau", "accountant", "Non-teaching", "Accountant", "official"],
  ["Mercy", "Achieng", "accountant", "Non-teaching", "Fees clerk", "casual"],
  ["Sharon", "Mutua", "reception", "Non-teaching", "Receptionist", "official"],
  ["Kevin", "Barasa", "reception", "Non-teaching", "Front desk assistant", "casual"],
  ["Irene", "Chege", "academic_admin", "Teaching", "Head of training", "official"],
  ["Moses", "Kiprop", "auditor", "Management", "Internal auditor", "casual"],
  ["James", "Odhiambo", "tutor", "Teaching", "Barista trainer", "official"],
  ["Lilian", "Wafula", "tutor", "Training", "Roasting trainer", "official"],
  ["Hassan", "Ali", "tutor", "Training", "Latte art trainer", "casual"],
];
const emailOf = (first, last) => `${first}${last}@${domain}`.toLowerCase();

const c = new pg.Client(process.env.DATABASE_URL);
await c.connect();
try {
  const school = (await c.query("SELECT id FROM schools WHERE slug=$1", [slug])).rows[0];
  if (!school) throw new Error(`No institution with slug ${slug}.`);
  const s = school.id;
  await c.query("BEGIN");
  const users = (
    await c.query("SELECT id,email FROM users WHERE school_id=$2 AND email LIKE '%@' || $1", [domain, s])
  ).rows;
  if (remove) {
    const ids = users.map((u) => u.id);
    await c.query("DELETE FROM employee_events WHERE school_id=$1 AND employee_id IN (SELECT id FROM employees WHERE school_id=$1 AND email LIKE '%@' || $2)", [s, domain]);
    await c.query("DELETE FROM employees WHERE school_id=$1 AND email LIKE '%@' || $2", [s, domain]);
    await c.query("DELETE FROM workspace_assignments WHERE school_id=$1 AND user_id=ANY($2::uuid[])", [s, ids]);
    await c.query("DELETE FROM memberships WHERE school_id=$1 AND user_id=ANY($2::uuid[])", [s, ids]);
    console.log(`Removed ${ids.length} sample staff logins from ${slug}.`);
  } else {
    // Built-in roles normally appear the first time the Employees page loads.
    for (const key of ["super_admin", "registrar", "accountant", "reception", "academic_admin", "auditor", "tutor"])
      await c.query(
        "INSERT INTO staff_roles(school_id,id,key,name,access) VALUES($1,$2,$3,$4,$3) ON CONFLICT DO NOTHING",
        [s, randomUUID(), key, key.replace("_", " ").replace(/^./, (x) => x.toUpperCase())],
      );
    const roles = Object.fromEntries(
      (await c.query("SELECT key,id FROM staff_roles WHERE school_id=$1 AND key IS NOT NULL", [s])).rows.map((r) => [r.key, r.id]),
    );
    const departments = new Map(
      (await c.query("SELECT lower(name) AS name,id FROM employee_departments WHERE school_id=$1 AND active", [s])).rows.map((d) => [d.name, d.id]),
    );
    const departmentOf = async (name) => {
      if (!departments.has(name.toLowerCase())) {
        const id = randomUUID();
        await c.query("INSERT INTO employee_departments(id,school_id,name) VALUES($1,$2,$3)", [id, s, name]);
        departments.set(name.toLowerCase(), id);
      }
      return departments.get(name.toLowerCase());
    };
    let number = Number(
      (await c.query("SELECT max((substring(employee_number FROM '^EMP-([0-9]+)$'))::int) AS n FROM employees WHERE school_id=$1", [s])).rows[0].n ?? 0,
    );
    const hash = await hashPassword(password);
    let added = 0;
    for (const [first, last, key, department, position, type] of people) {
      const email = emailOf(first, last);
      if (users.some((u) => u.email === email)) continue;
      const userId = randomUUID(),
        workspace = key === "tutor" ? "tutor" : "admin";
      await c.query("INSERT INTO users(id,email,name,password_hash,school_id) VALUES($1,$2,$3,$4,$5)", [userId, email, `${first} ${last}`, hash, s]);
      await c.query("INSERT INTO memberships(school_id,user_id,role,legacy_access) VALUES($1,$2,'staff',false)", [s, userId]);
      await c.query(
        "INSERT INTO workspace_assignments(school_id,user_id,workspace,role,scope_ids,staff_role_id) VALUES($1,$2,$3,$4,'{}',$5)",
        [s, userId, workspace, key, roles[key]],
      );
      await c.query(
        "INSERT INTO employees(id,school_id,employee_number,first_name,last_name,email,phone,department_id,position,start_date,status,user_id,employment_type) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,current_date - (random()*400)::int,'active',$10,$11)",
        [randomUUID(), s, "EMP-" + String(++number).padStart(3, "0"), first, last, email, "+2547" + String(10000000 + added * 7654321).slice(0, 8), await departmentOf(department), position, userId, type],
      );
      added++;
    }
    console.log(`Added ${added} sample staff to ${slug}. Each signs in as firstnamelastname@${domain} with password ${password}.`);
  }
  await c.query("COMMIT");
} catch (error) {
  await c.query("ROLLBACK");
  throw error;
} finally {
  await c.end();
}
