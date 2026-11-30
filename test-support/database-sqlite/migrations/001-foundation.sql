CREATE TABLE schools (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL CHECK(length(trim(name)) BETWEEN 1 AND 200),
  server_version INTEGER NOT NULL DEFAULT 0 CHECK(server_version >= 0),
  local_revision INTEGER NOT NULL DEFAULT 1 CHECK(local_revision > 0),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
) STRICT;

CREATE TABLE installation (
  singleton INTEGER PRIMARY KEY CHECK(singleton = 1),
  device_id TEXT NOT NULL UNIQUE,
  school_id TEXT UNIQUE REFERENCES schools(id),
  created_at TEXT NOT NULL
) STRICT;

CREATE TABLE outbox (
  sequence INTEGER PRIMARY KEY AUTOINCREMENT,
  operation_id TEXT NOT NULL UNIQUE,
  school_id TEXT NOT NULL REFERENCES schools(id),
  device_id TEXT NOT NULL REFERENCES installation(device_id),
  entity_type TEXT NOT NULL CHECK(entity_type = 'school'),
  entity_id TEXT NOT NULL,
  operation TEXT NOT NULL CHECK(operation IN ('upsert', 'delete')),
  base_version INTEGER NOT NULL CHECK(base_version >= 0),
  local_revision INTEGER NOT NULL CHECK(local_revision > 0),
  payload TEXT CHECK(payload IS NULL OR json_valid(payload)),
  created_at TEXT NOT NULL,
  acknowledged_at TEXT
) STRICT;
CREATE INDEX outbox_pending ON outbox(sequence) WHERE acknowledged_at IS NULL;

CREATE TABLE sync_state (
  school_id TEXT PRIMARY KEY REFERENCES schools(id),
  pull_cursor TEXT,
  last_success_at TEXT
) STRICT;
