// Fills a development tenant with sample student applications, spread over recent months.
// Usage: npm run dev:applications -- [count] [slug]      (default 60, scholar-dev)
//        npm run dev:applications -- --remove [slug]     deletes the samples again
// Samples use @example.com addresses, which is how --remove finds them.
import { createHash, randomUUID } from "node:crypto";
import pg from "pg";
import { applicationInput } from "../src/domain/application.js";

const args = process.argv.slice(2),
  remove = args.includes("--remove"),
  rest = args.filter((a) => a !== "--remove"),
  count = remove ? 0 : Number(rest.find((a) => /^\d+$/.test(a)) ?? 60),
  slug = rest.find((a) => !/^\d+$/.test(a)) ?? "scholar-dev";
if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is not set.");
if (!Number.isSafeInteger(count) || count > 2000)
  throw new Error("Count must be between 1 and 2000.");

const first = ["Amina", "Brian", "Cynthia", "David", "Esther", "Felix", "Grace", "Hassan", "Irene", "James", "Kevin", "Lilian", "Moses", "Njeri", "Otieno", "Purity", "Rashid", "Sharon", "Tom", "Wanjiku", "Yusuf", "Zawadi", "Faith", "Collins", "Mercy", "Dennis"];
const last = ["Achieng", "Barasa", "Chege", "Kamau", "Kiprop", "Mutua", "Njoroge", "Odhiambo", "Omondi", "Otieno", "Wafula", "Wambui", "Mwangi", "Nyongesa", "Kariuki", "Cheruiyot", "Ali", "Juma"];
const towns = ["Nairobi", "Mombasa", "Kisumu", "Nakuru", "Eldoret", "Thika", "Nyeri", "Machakos", "Kakamega", "Meru"];
const kin = ["Mother", "Father", "Sister", "Brother", "Aunt", "Uncle", "Spouse", "Guardian"];
const pick = (list) => list[Math.floor(Math.random() * list.length)];
const days = (n) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);
const phone = () => "+2547" + String(Math.floor(Math.random() * 1e8)).padStart(8, "0");

function sample(courseId, i) {
  const firstName = pick(first),
    lastName = pick(last),
    email = `${firstName}.${lastName}.${i}@example.com`.toLowerCase(),
    feePayer = pick(["Self", "Self", "Parent / guardian", "Parent / guardian", "Employer", "Sponsor"]),
    kinName = pick(first) + " " + lastName,
    self = feePayer === "Self",
    sameAsKin = Math.random() < 0.8,
    contact = pick(first);
  return {
    operationId: randomUUID(),
    courseId,
    firstName,
    lastName,
    email,
    phone: phone(),
    birthDate: days(-365 * (18 + Math.floor(Math.random() * 20)) - Math.floor(Math.random() * 300)),
    gender: pick(["Male", "Female", "Female", "Male", "Prefer not to say"]),
    nationality: pick(["Kenyan", "Kenyan", "Kenyan", "Ugandan", "Tanzanian"]),
    nationalId: String(20000000 + Math.floor(Math.random() * 1e7)),
    religion: pick(["Christian", "Muslim", "", "Christian"]),
    address: `P.O. Box ${100 + Math.floor(Math.random() * 9000)}, ${pick(towns)}`,
    qualification: pick(["Secondary education / KCSE", "Secondary education / KCSE", "Certificate", "Diploma", "Bachelor’s degree"]),
    grade: pick(["C+", "B-", "B", "C", "A-", "D+", "Credit", "Pass"]),
    previousInstitution: pick(["", `${pick(towns)} High School`, `${pick(towns)} Technical Institute`]),
    completionYear: String(new Date().getFullYear() - Math.floor(Math.random() * 8)),
    qualificationOther: "",
    intakeMonth: "",
    intakeYear: "",
    preferredStartDate: days(3 + Math.floor(Math.random() * 150)),
    classTime: pick(["Morning", "Afternoon", "Evening", "Weekend"]),
    trainingMode: pick(["Physical classes", "Physical classes", "Online classes", "Hybrid / blended"]),
    referralSources: [...new Set([pick(["Instagram", "Facebook", "TikTok", "Through a friend", "Website / search engine"]), pick(["Instagram", "Through a friend"])])],
    referralOther: "",
    feePayer,
    feePayerName: self ? `${firstName} ${lastName}` : kinName,
    feePayerPhone: self ? phone() : phone(),
    feePayerEmail: self ? email : "",
    feePayerOther: feePayer === "Sponsor" ? "County bursary" : "",
    nextOfKinName: kinName,
    nextOfKinRelationship: pick(kin),
    nextOfKinPhone: phone(),
    nextOfKinEmail: "",
    emergencySameAsNextOfKin: sameAsKin,
    emergencyFirstName: sameAsKin ? "" : contact,
    emergencyLastName: sameAsKin ? "" : pick(last),
    emergencyRelationship: sameAsKin ? "" : pick(kin),
    emergencyPhone: sameAsKin ? "" : phone(),
    message: Math.random() < 0.3 ? "I would like to know about payment plans." : "",
    consent: true,
    rulesAccepted: true,
    mediaConsent: Math.random() < 0.6,
    website: "",
  };
}

const c = new pg.Client(process.env.DATABASE_URL);
await c.connect();
try {
  const school = (await c.query("SELECT id FROM schools WHERE slug=$1", [slug])).rows[0];
  if (!school) throw new Error(`No institution with slug ${slug}.`);
  if (remove) {
    // Emails belong to their application, so they go first.
    await c.query(
      "DELETE FROM application_emails WHERE school_id=$1 AND application_id IN (SELECT id FROM student_applications WHERE school_id=$1 AND payload->>'email' LIKE '%@example.com')",
      [school.id],
    );
    const r = await c.query(
      "DELETE FROM student_applications WHERE school_id=$1 AND payload->>'email' LIKE '%@example.com'",
      [school.id],
    );
    console.log(`Removed ${r.rowCount} sample applications from ${slug}.`);
  } else {
    const courses = (
      await c.query("SELECT id,payload->>'name' AS name FROM courses WHERE school_id=$1 AND status='active'", [school.id])
    ).rows;
    if (!courses.length) throw new Error(`${slug} has no active courses to apply for.`);
    await c.query("BEGIN");
    for (let i = 0; i < count; i++) {
      // Earlier courses get more applications, so the most-requested stat has a clear winner.
      const course = courses[Math.min(courses.length - 1, Math.floor(Math.random() ** 1.6 * courses.length))];
      const { operationId, courseId, payload } = applicationInput(sample(course.id, i));
      const hash = createHash("sha256").update(JSON.stringify({ courseId, ...payload })).digest("hex");
      // Received some time in the last 120 days, with more in recent weeks.
      const ago = Math.floor(Math.random() ** 1.8 * 120 * 86400);
      await c.query(
        "INSERT INTO student_applications(school_id,id,operation_id,request_hash,course_id,course_name,payload,created_at) VALUES($1,$2,$3,$4,$5,$6,$7,now()-make_interval(secs=>$8))",
        [school.id, randomUUID(), operationId, hash, courseId, course.name, payload, ago],
      );
    }
    await c.query("COMMIT");
    console.log(`Added ${count} sample applications to ${slug}.`);
  }
} finally {
  await c.end();
}
