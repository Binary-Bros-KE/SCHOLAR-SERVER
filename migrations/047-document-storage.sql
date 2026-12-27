-- Student documents can live in an S3-compatible bucket (Cloudflare R2, Backblaze B2): the row then
-- keeps the object key and the bytes column stays empty. Rows from before keep their bytes until moved.
ALTER TABLE student_documents ALTER COLUMN data DROP NOT NULL;
ALTER TABLE student_documents ADD COLUMN storage_key TEXT;
ALTER TABLE student_documents ADD CONSTRAINT student_documents_has_file CHECK (data IS NOT NULL OR storage_key IS NOT NULL);
