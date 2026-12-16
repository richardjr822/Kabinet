CREATE TABLE personal_reminder_settings (
  feature TEXT PRIMARY KEY NOT NULL CHECK (feature IN ('habit', 'journal', 'subscription')),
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

INSERT INTO personal_reminder_settings (feature) VALUES ('habit'), ('journal'), ('subscription');

CREATE VIEW workspace_reminder_settings AS
  SELECT * FROM reminder_settings
  UNION ALL
  SELECT * FROM personal_reminder_settings;

CREATE VIEW workspace_reminder_sources AS
  SELECT * FROM reminder_sources
  UNION ALL
  SELECT id, 'habit', name, NULL, started_on || 'T' || prompt_time, 0, 'daily', NULL, revision
  FROM habits WHERE prompt_time IS NOT NULL
  UNION ALL
  SELECT CAST(id AS TEXT), 'journal', 'Write in your journal', NULL, '0001-01-01T' || prompt_time,
         0, 'daily', NULL, revision
  FROM journal_settings WHERE prompt_time IS NOT NULL
  UNION ALL
  SELECT id, 'subscription', name, NULL, starts_on || 'T' || reminder_time, 0, recurrence, NULL, revision
  FROM finance_subscriptions WHERE reminder_time IS NOT NULL;

CREATE VIEW workspace_reminder_completions AS
  SELECT 'habit' AS feature, habit_id AS source_id, day
  FROM habit_checkins WHERE completed = 1
  UNION ALL
  SELECT 'journal', '1', day FROM journal_entries;
