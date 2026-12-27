import { randomUUID } from "node:crypto";
import { authorizeWebRoles } from "./web-context.js";
import { fail } from "./errors.js";
import * as v from "./validation.js";

// Documents kept on a student's record (ID copy, certificates, sponsor letters), uploaded from
// the student's profile. Files are PDFs or images up to 3 MB; deleting hides a file but keeps it.
const MANAGERS = ["super_admin", "registrar"];
export const DOCUMENT_KINDS = ["national_id", "birth_certificate", "academic_certificate", "passport_photo", "sponsor_letter", "medical", "other"];
const MAX_BYTES = 3 * 1024 * 1024;
// The file must really be what it says: its first bytes are checked, not just the name.
const SIGNATURES = {
  "application/pdf": (b) => b.subarray(0, 5).toString("latin1") === "%PDF-",
  "image/jpeg": (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff,
  "image/png": (b) => b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])),
  "image/webp": (b) => b.subarray(0, 4).toString("latin1") === "RIFF" && b.subarray(8, 12).toString("latin1") === "WEBP",
};
const listSelect = `d.id,d.kind,d.name,d.content_type AS "contentType",d.size_bytes AS "sizeBytes",d.created_at AS "createdAt",NULLIF(u.name,'') AS "uploadedBy"`;

// `files` is the bucket from file-store.js, or null to keep the bytes in the database.
export function createStudentDocumentService(pool, { withSchool, files = null }) {
  const one = async (c, sql, args) => (await c.query(sql, args)).rows[0];
  const within = (token, s, context, work) =>
    withSchool(
      token,
      s,
      false,
      async (c, user, m) => {
        await authorizeWebRoles(c, token, s, user.user_id, m, context, MANAGERS);
        return work(c, user.user_id);
      },
      true,
    );
  const student = async (c, s, id) => {
    if (!(await one(c, "SELECT 1 FROM sync_records WHERE school_id=$1 AND entity_type='student' AND entity_id=$2 AND NOT deleted", [s, id])))
      fail(404, "STUDENT_NOT_FOUND");
  };
  const list = async (c, s, studentId) =>
    (
      await c.query(
        `SELECT ${listSelect} FROM student_documents d LEFT JOIN users u ON u.id=d.uploaded_by
         WHERE d.school_id=$1 AND d.student_id=$2 AND d.deleted_at IS NULL ORDER BY d.created_at DESC LIMIT 100`,
        [s, studentId],
      )
    ).rows;
  return {
    studentDocuments(token, s, context, studentId) {
      studentId = v.uuid(studentId);
      return within(token, s, context, async (c) => {
        await student(c, s, studentId);
        return { rows: await list(c, s, studentId) };
      });
    },
    // The file itself, for download or preview.
    studentDocumentFile(token, s, context, id) {
      id = v.uuid(id);
      return within(token, s, context, async (c) => {
        const d = await one(c, "SELECT name,content_type,data,storage_key FROM student_documents WHERE school_id=$1 AND id=$2 AND deleted_at IS NULL", [s, id]);
        if (!d) fail(404, "DOCUMENT_NOT_FOUND");
        let data = d.data;
        if (!data) {
          if (!files) fail(503, "FILE_STORAGE_UNAVAILABLE");
          data = await files.get(d.storage_key).catch(() => fail(503, "FILE_STORAGE_UNAVAILABLE"));
        }
        return { name: d.name, contentType: d.content_type, data };
      });
    },
    studentDocumentCommand(token, s, context, input) {
      v.fields(input, ["action", "input"]);
      const body = input.input;
      if (!body || typeof body !== "object" || Array.isArray(body)) fail(400, "INVALID_INPUT");
      return within(token, s, context, async (c, actor) => {
        if (input.action === "document.upload") {
          v.fields(body, ["studentId", "kind", "name", "contentType", "data"]);
          const studentId = v.uuid(body.studentId);
          if (!DOCUMENT_KINDS.includes(body.kind)) fail(400, "DOCUMENT_INVALID_KIND");
          const name = typeof body.name === "string" ? body.name.trim().replace(/[\\/\0-\x1f]/g, "_") : "";
          if (!name || name.length > 160) fail(400, "DOCUMENT_INVALID_NAME");
          if (!SIGNATURES[body.contentType]) fail(400, "DOCUMENT_INVALID_TYPE");
          if (typeof body.data !== "string" || !/^[A-Za-z0-9+/]+=*$/.test(body.data)) fail(400, "DOCUMENT_INVALID_FILE");
          const data = Buffer.from(body.data, "base64");
          if (!data.length || data.length > MAX_BYTES) fail(400, "DOCUMENT_TOO_LARGE");
          if (!SIGNATURES[body.contentType](data)) fail(400, "DOCUMENT_INVALID_FILE");
          await student(c, s, studentId);
          const id = randomUUID();
          // In a bucket the object is named by institution and document, never by the student's name.
          const key = files ? `schools/${s}/student-documents/${id}` : null;
          if (files) await files.put(key, data, body.contentType).catch(() => fail(503, "FILE_STORAGE_UNAVAILABLE"));
          await c.query(
            "INSERT INTO student_documents(school_id,id,student_id,kind,name,content_type,size_bytes,data,storage_key,uploaded_by) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)",
            [s, id, studentId, body.kind, name, body.contentType, data.length, files ? null : data, key, actor],
          );
          await c.query("INSERT INTO audit_events(school_id,actor_id,event,entity_id,details) VALUES($1,$2,'student.document_uploaded',$3,$4)", [
            s,
            actor,
            studentId,
            { documentId: id, kind: body.kind, name, sizeBytes: data.length },
          ]);
          return { id, rows: await list(c, s, studentId) };
        }
        if (input.action === "document.delete") {
          v.fields(body, ["id"]);
          const id = v.uuid(body.id);
          const d = await one(c, "SELECT student_id,name,kind FROM student_documents WHERE school_id=$1 AND id=$2 AND deleted_at IS NULL FOR UPDATE", [s, id]);
          if (!d) fail(404, "DOCUMENT_NOT_FOUND");
          await c.query("UPDATE student_documents SET deleted_at=now(),deleted_by=$3 WHERE school_id=$1 AND id=$2", [s, id, actor]);
          await c.query("INSERT INTO audit_events(school_id,actor_id,event,entity_id,details) VALUES($1,$2,'student.document_deleted',$3,$4)", [
            s,
            actor,
            d.student_id,
            { documentId: id, kind: d.kind, name: d.name },
          ]);
          return { id, rows: await list(c, s, d.student_id) };
        }
        fail(400, "INVALID_INPUT");
      });
    },
  };
}
