ALTER TABLE finance_journals ADD COLUMN created_tx BIGINT NOT NULL DEFAULT txid_current();
CREATE FUNCTION scholar_finance_sealed() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NOT EXISTS(SELECT 1 FROM finance_journals WHERE school_id=NEW.school_id AND id=NEW.journal_id AND created_tx=txid_current()) THEN
  RAISE EXCEPTION 'posted finance journal is sealed' USING ERRCODE='23514';
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER finance_entry_sealed BEFORE INSERT ON finance_entries FOR EACH ROW EXECUTE FUNCTION scholar_finance_sealed();
