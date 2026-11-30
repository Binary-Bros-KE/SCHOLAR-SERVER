CREATE TABLE outbox_phase5 (
  sequence INTEGER PRIMARY KEY AUTOINCREMENT,
  operation_id TEXT NOT NULL UNIQUE,
  school_id TEXT NOT NULL REFERENCES schools(id),
  device_id TEXT NOT NULL REFERENCES installation(device_id),
  entity_type TEXT NOT NULL CHECK(entity_type IN ('school','note','academicYear','term','class','student','guardian','studentGuardian','enrollment')),
  entity_id TEXT NOT NULL,
  operation TEXT NOT NULL CHECK(operation IN ('upsert','delete')),
  base_version INTEGER NOT NULL CHECK(base_version >= 0),
  local_revision INTEGER NOT NULL CHECK(local_revision > 0),
  payload TEXT CHECK(payload IS NULL OR json_valid(payload)),
  created_at TEXT NOT NULL,
  acknowledged_at TEXT,
  wire_payload TEXT CHECK(wire_payload IS NULL OR json_valid(wire_payload)),
  discarded_at TEXT,
  discard_reason TEXT
) STRICT;
INSERT INTO outbox_phase5 SELECT * FROM outbox;
CREATE TABLE sync_conflicts_phase5 (
  operation_id TEXT PRIMARY KEY REFERENCES outbox_phase5(operation_id),
  created_at TEXT NOT NULL,
  reason TEXT NOT NULL DEFAULT 'VERSION_CONFLICT'
) STRICT;
INSERT INTO sync_conflicts_phase5(operation_id, created_at) SELECT operation_id, created_at FROM sync_conflicts;
DROP TABLE sync_conflicts;
DROP TABLE outbox;
ALTER TABLE outbox_phase5 RENAME TO outbox;
ALTER TABLE sync_conflicts_phase5 RENAME TO sync_conflicts;
CREATE INDEX outbox_pending ON outbox(sequence) WHERE acknowledged_at IS NULL AND discarded_at IS NULL;
CREATE INDEX outbox_entity ON outbox(entity_type, entity_id, sequence);
CREATE TABLE domain_records (
  entity_type TEXT NOT NULL CHECK(entity_type IN ('academicYear','term','class','student','guardian','studentGuardian','enrollment')),
  entity_id TEXT NOT NULL,
  school_id TEXT NOT NULL REFERENCES schools(id),
  payload TEXT CHECK(payload IS NULL OR json_valid(payload)),
  deleted INTEGER NOT NULL DEFAULT 0 CHECK(deleted IN (0,1)),
  server_version INTEGER NOT NULL DEFAULT 0,
  local_revision INTEGER NOT NULL DEFAULT 1,
  updated_at TEXT NOT NULL,
  PRIMARY KEY(entity_type, entity_id)
) STRICT;
CREATE INDEX domain_school_type ON domain_records(school_id, entity_type, deleted);
