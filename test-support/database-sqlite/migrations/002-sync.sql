ALTER TABLE outbox RENAME TO outbox_legacy;
CREATE TABLE outbox (
  sequence INTEGER PRIMARY KEY AUTOINCREMENT,
  operation_id TEXT NOT NULL UNIQUE,
  school_id TEXT NOT NULL REFERENCES schools(id),
  device_id TEXT NOT NULL REFERENCES installation(device_id),
  entity_type TEXT NOT NULL CHECK(entity_type IN ('school', 'note')),
  entity_id TEXT NOT NULL,
  operation TEXT NOT NULL CHECK(operation IN ('upsert', 'delete')),
  base_version INTEGER NOT NULL CHECK(base_version >= 0),
  local_revision INTEGER NOT NULL CHECK(local_revision > 0),
  payload TEXT CHECK(payload IS NULL OR json_valid(payload)),
  created_at TEXT NOT NULL,
  acknowledged_at TEXT,
  wire_payload TEXT CHECK(wire_payload IS NULL OR json_valid(wire_payload)),
  discarded_at TEXT,
  discard_reason TEXT
) STRICT;
INSERT INTO outbox(sequence, operation_id, school_id, device_id, entity_type, entity_id, operation,
  base_version, local_revision, payload, created_at, acknowledged_at)
  SELECT sequence, operation_id, school_id, device_id, entity_type, entity_id, operation,
    base_version, local_revision, payload, created_at, acknowledged_at FROM outbox_legacy;
DROP TABLE outbox_legacy;
CREATE INDEX outbox_pending ON outbox(sequence) WHERE acknowledged_at IS NULL AND discarded_at IS NULL;
CREATE TABLE cloud_binding (
  singleton INTEGER PRIMARY KEY CHECK(singleton = 1),
  school_id TEXT NOT NULL REFERENCES schools(id),
  server_origin TEXT NOT NULL
) STRICT;
CREATE TABLE local_notes (
  id TEXT PRIMARY KEY,
  school_id TEXT NOT NULL REFERENCES schools(id),
  payload TEXT,
  deleted INTEGER NOT NULL DEFAULT 0 CHECK(deleted IN (0, 1)),
  server_version INTEGER NOT NULL DEFAULT 0,
  local_revision INTEGER NOT NULL DEFAULT 1,
  updated_at TEXT NOT NULL
) STRICT;
CREATE TABLE server_records (
  entity_type TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  record TEXT NOT NULL CHECK(json_valid(record)),
  PRIMARY KEY(entity_type, entity_id)
) STRICT;
CREATE TABLE sync_conflicts (
  operation_id TEXT PRIMARY KEY REFERENCES outbox(operation_id),
  created_at TEXT NOT NULL
) STRICT;
