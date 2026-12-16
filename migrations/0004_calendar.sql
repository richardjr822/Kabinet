CREATE TABLE calendar_entries (
  id TEXT PRIMARY KEY NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('event', 'session')),
  title TEXT NOT NULL CHECK (length(title) BETWEEN 1 AND 160),
  task_id TEXT REFERENCES tasks (id),
  starts_at TEXT NOT NULL CHECK (
    starts_at NOT LIKE '0000-%' AND starts_at IS strftime('%Y-%m-%dT%H:%M', starts_at, '+0 days')
  ),
  duration INTEGER NOT NULL CHECK (typeof(duration) = 'integer' AND duration BETWEEN 1 AND 9007199254740991),
  recurrence TEXT NOT NULL CHECK (recurrence IN ('none', 'daily', 'weekly', 'monthly')),
  until_date TEXT CHECK (until_date IS NULL OR (
    recurrence <> 'none' AND until_date NOT LIKE '0000-%' AND until_date IS date(until_date, '+0 days')
    AND until_date >= substr(starts_at, 1, 10)
  )),
  revision INTEGER NOT NULL DEFAULT 0 CHECK (typeof(revision) = 'integer' AND revision BETWEEN 0 AND 9007199254740991),
  deleted_at TEXT,
  CHECK ((kind = 'event' AND task_id IS NULL) OR (kind = 'session' AND task_id IS NOT NULL AND recurrence = 'none'))
);

CREATE INDEX calendar_entries_starts_at ON calendar_entries (starts_at, id) WHERE deleted_at IS NULL;
CREATE INDEX calendar_entries_task_id ON calendar_entries (task_id);

CREATE TABLE calendar_moves (
  id TEXT PRIMARY KEY NOT NULL,
  entry_id TEXT NOT NULL REFERENCES calendar_entries (id),
  previous_start TEXT NOT NULL,
  new_start TEXT NOT NULL CHECK (new_start <> previous_start),
  entry_revision INTEGER NOT NULL CHECK (typeof(entry_revision) = 'integer' AND entry_revision > 0),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  undone_at TEXT,
  UNIQUE (entry_id, entry_revision)
);
