CREATE TABLE reminder_settings (
  feature TEXT PRIMARY KEY NOT NULL CHECK (feature IN ('task', 'event', 'session')),
  in_app INTEGER NOT NULL DEFAULT 1 CHECK (in_app IN (0, 1)),
  push INTEGER NOT NULL DEFAULT 0 CHECK (push IN (0, 1)),
  email INTEGER NOT NULL DEFAULT 0 CHECK (email IN (0, 1)),
  lead_minutes INTEGER NOT NULL DEFAULT 15 CHECK (typeof(lead_minutes) = 'integer' AND lead_minutes BETWEEN 1 AND 10080),
  quiet_start TEXT,
  quiet_end TEXT,
  revision INTEGER NOT NULL DEFAULT 0 CHECK (typeof(revision) = 'integer' AND revision >= 0),
  CHECK ((quiet_start IS NULL AND quiet_end IS NULL) OR (
    quiet_start IS NOT NULL AND quiet_end IS NOT NULL
    AND quiet_start GLOB '[0-2][0-9]:[0-5][0-9]' AND quiet_start < '24:00'
    AND quiet_end GLOB '[0-2][0-9]:[0-5][0-9]' AND quiet_end < '24:00'
  ))
);

INSERT INTO reminder_settings (feature) VALUES ('task'), ('event'), ('session');

CREATE TABLE reminder_reads (
  alert_id TEXT PRIMARY KEY NOT NULL,
  read_at TEXT NOT NULL
);

CREATE TABLE reminder_push_devices (
  id TEXT PRIMARY KEY NOT NULL,
  endpoint TEXT NOT NULL UNIQUE,
  p256dh TEXT NOT NULL,
  auth TEXT NOT NULL,
  version TEXT NOT NULL
);

CREATE TABLE reminder_deliveries (
  feature TEXT NOT NULL,
  source_id TEXT NOT NULL,
  starts_at TEXT NOT NULL,
  channel TEXT NOT NULL CHECK (channel IN ('email', 'push')),
  device_id TEXT NOT NULL CHECK ((channel = 'email') = (device_id = '')),
  token TEXT NOT NULL UNIQUE,
  state TEXT NOT NULL CHECK (state IN ('queued', 'sending', 'sent', 'gone', 'unknown')),
  enqueue_after INTEGER NOT NULL,
  PRIMARY KEY (feature, source_id, starts_at, channel, device_id)
);

CREATE INDEX tasks_reminder_deadline ON tasks (deadline) WHERE completed_at IS NULL AND deadline IS NOT NULL;
CREATE INDEX calendar_entries_reminder_recurrence
  ON calendar_entries (coalesce(until_date, '9999-12-31'), starts_at)
  WHERE deleted_at IS NULL AND recurrence <> 'none';

-- Pending occurrences follow the same committed source and undo state as the calendar.
CREATE VIEW reminder_sources AS
  SELECT id, 'task' AS kind, title, NULL AS task_id, deadline AS starts_at, 0 AS duration,
         'none' AS recurrence, NULL AS until_date, revision
  FROM tasks WHERE completed_at IS NULL AND deadline IS NOT NULL
  UNION ALL
  SELECT id, kind, title, task_id, starts_at, duration, recurrence, until_date, revision
  FROM calendar_entries AS entry
  WHERE deleted_at IS NULL AND (kind = 'event' OR EXISTS (
    SELECT 1 FROM tasks WHERE id = entry.task_id AND completed_at IS NULL
  ));
