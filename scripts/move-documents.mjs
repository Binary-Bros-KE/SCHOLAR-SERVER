// Moves student documents still stored in the database into the file bucket (SCHOLAR_FILES_*),
// one at a time: upload, read back and compare, then clear the database copy.
// Usage: npm run files:move            (add -- --dry-run to only count them)
import { readSecret } from "../src/config.js";
import pg from "pg";
import { fileStore } from "../src/file-store.js";

const dry = process.argv.includes("--dry-run");
if (!readSecret("DATABASE_URL")) throw new Error("DATABASE_URL is not set.");
const files = fileStore();
if (!files) throw new Error("Set SCHOLAR_FILES_BUCKET and the other SCHOLAR_FILES_* settings first.");
const pool = new pg.Pool({ connectionString: readSecret("DATABASE_URL") });
try {
  const { rows } = await pool.query("SELECT school_id,id,content_type FROM student_documents WHERE data IS NOT NULL AND storage_key IS NULL ORDER BY created_at");
  console.log(`${rows.length} document${rows.length === 1 ? "" : "s"} to move.`);
  if (!dry)
    for (const r of rows) {
      const { data } = (await pool.query("SELECT data FROM student_documents WHERE school_id=$1 AND id=$2", [r.school_id, r.id])).rows[0];
      const key = `schools/${r.school_id}/student-documents/${r.id}`;
      await files.put(key, data, r.content_type);
      if (!(await files.get(key)).equals(data)) throw new Error(`Read-back of ${key} did not match; nothing cleared.`);
      await pool.query("UPDATE student_documents SET storage_key=$3,data=NULL WHERE school_id=$1 AND id=$2 AND storage_key IS NULL", [r.school_id, r.id, key]);
      console.log(`moved ${key} (${data.length} bytes)`);
    }
} finally {
  await pool.end();
}
