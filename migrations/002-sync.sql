CREATE TABLE sync_heads (
  school_id UUID PRIMARY KEY REFERENCES schools(id),
  sequence BIGINT NOT NULL DEFAULT 0 CHECK(sequence >= 0)
);
CREATE TABLE sync_records (
  school_id UUID NOT NULL REFERENCES schools(id),
  entity_type TEXT NOT NULL CHECK(entity_type IN ('school', 'note')),
  entity_id UUID NOT NULL,
  version INTEGER NOT NULL CHECK(version > 0),
  deleted BOOLEAN NOT NULL DEFAULT false,
  payload JSONB,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY(school_id, entity_type, entity_id),
  CHECK((deleted AND payload IS NULL) OR (NOT deleted AND payload IS NOT NULL))
);
CREATE TABLE sync_changes (
  school_id UUID NOT NULL REFERENCES schools(id),
  sequence BIGINT NOT NULL,
  record JSONB NOT NULL,
  operation_id UUID,
  device_id UUID,
  PRIMARY KEY(school_id, sequence)
);
CREATE TABLE sync_receipts (
  school_id UUID NOT NULL REFERENCES schools(id),
  operation_id UUID NOT NULL,
  device_id UUID NOT NULL,
  request_hash TEXT NOT NULL,
  response JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY(school_id, operation_id)
);
INSERT INTO sync_heads(school_id, sequence) SELECT id, 1 FROM schools;
INSERT INTO sync_records(school_id, entity_type, entity_id, version, payload)
  SELECT id, 'school', id, 1, jsonb_build_object('name', name) FROM schools;
INSERT INTO sync_changes(school_id, sequence, record)
  SELECT school_id, 1, jsonb_build_object('schoolId', school_id, 'entityType', entity_type,
    'entityId', entity_id, 'version', version, 'deleted', deleted, 'payload', payload, 'updatedAt', updated_at)
  FROM sync_records;
