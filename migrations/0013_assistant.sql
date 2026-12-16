CREATE TABLE assistant_commands (
  id TEXT PRIMARY KEY NOT NULL,
  prompt TEXT NOT NULL,
  created_at INTEGER NOT NULL
) STRICT;

CREATE TABLE assistant_changes (
  id TEXT PRIMARY KEY NOT NULL,
  command_id TEXT NOT NULL REFERENCES assistant_commands(id) ON DELETE CASCADE,
  resource TEXT NOT NULL,
  record_id TEXT NOT NULL,
  label TEXT NOT NULL,
  before_json TEXT,
  after_json TEXT,
  move_id TEXT REFERENCES calendar_moves(id) ON DELETE SET NULL,
  undone_at INTEGER,
  -- A conditional write that changed zero rows must abort the entire D1 batch.
  verified INTEGER NOT NULL CHECK(verified = 1),
  UNIQUE(command_id, resource, record_id)
) STRICT;

CREATE INDEX assistant_changes_command ON assistant_changes(command_id);

CREATE TABLE assistant_settings (
  id INTEGER PRIMARY KEY CHECK (id=1),
  provider TEXT,
  revision INTEGER NOT NULL DEFAULT 0
) STRICT;
INSERT INTO assistant_settings (id) VALUES (1);

CREATE TABLE assistant_turns (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  chat TEXT NOT NULL,
  provider TEXT NOT NULL,
  prompt TEXT NOT NULL,
  reply TEXT NOT NULL,
  created_at INTEGER NOT NULL
) STRICT;
CREATE INDEX assistant_conversation ON assistant_turns(chat,seq);
CREATE TABLE assistant_memory (
  id TEXT PRIMARY KEY NOT NULL,
  body TEXT NOT NULL CHECK(length(body) BETWEEN 1 AND 2000)
) STRICT;

-- Abort a batch on stale preconditions, even when a history row was cleared.
CREATE TABLE assistant_guard (id INTEGER PRIMARY KEY CHECK(id=1), valid INTEGER NOT NULL CHECK(valid=1));
INSERT INTO assistant_guard VALUES (1,1);

-- Journal keys are dates. Reusing a date must never reuse a deleted revision.
CREATE TABLE journal_retired (day TEXT PRIMARY KEY, revision INTEGER NOT NULL);
CREATE TRIGGER journal_retire AFTER DELETE ON journal_entries
BEGIN
  INSERT INTO journal_retired VALUES (OLD.day, OLD.revision)
  ON CONFLICT(day) DO UPDATE SET revision=max(revision,excluded.revision);
END;
CREATE TRIGGER journal_generation AFTER INSERT ON journal_entries
WHEN NEW.revision <= (SELECT revision FROM journal_retired WHERE day=NEW.day)
BEGIN
  UPDATE journal_entries SET revision=(SELECT revision+1 FROM journal_retired WHERE day=NEW.day) WHERE day=NEW.day;
END;

-- Guard the gap between expanding recurring occurrences and committing the schedule.
CREATE TABLE calendar_clock (id INTEGER PRIMARY KEY CHECK(id = 1), version INTEGER NOT NULL);
INSERT INTO calendar_clock VALUES (1, 0);
CREATE TRIGGER calendar_added AFTER INSERT ON calendar_entries
BEGIN
  UPDATE calendar_clock SET version = version + 1;
END;
CREATE TRIGGER calendar_changed AFTER UPDATE ON calendar_entries
BEGIN
  UPDATE calendar_clock SET version = version + 1;
END;
CREATE TRIGGER calendar_removed AFTER DELETE ON calendar_entries
BEGIN
  UPDATE calendar_clock SET version = version + 1;
END;
CREATE TRIGGER calendar_visibility AFTER UPDATE OF completed_at ON tasks
WHEN NEW.completed_at IS NOT OLD.completed_at
BEGIN
  UPDATE calendar_clock SET version = version + 1;
END;

-- Extend the existing replay protection to newly deletable UUID resources.
CREATE TRIGGER tasks_retire AFTER DELETE ON tasks
BEGIN
  INSERT INTO retired_personal_ids VALUES ('tasks', OLD.id);
END;
CREATE TRIGGER tasks_prevent_replay BEFORE INSERT ON tasks
WHEN EXISTS (SELECT 1 FROM retired_personal_ids WHERE resource='tasks' AND id=NEW.id)
BEGIN
  SELECT RAISE(ABORT, 'retired workspace ID');
END;

CREATE TRIGGER milestones_retire AFTER DELETE ON milestones
BEGIN
  INSERT INTO retired_personal_ids VALUES ('milestones', OLD.id);
END;
CREATE TRIGGER milestones_prevent_replay BEFORE INSERT ON milestones
WHEN EXISTS (SELECT 1 FROM retired_personal_ids WHERE resource='milestones' AND id=NEW.id)
BEGIN
  SELECT RAISE(ABORT, 'retired workspace ID');
END;

CREATE TRIGGER projects_retire AFTER DELETE ON projects
BEGIN
  INSERT INTO retired_personal_ids VALUES ('projects', OLD.id);
END;
CREATE TRIGGER projects_prevent_replay BEFORE INSERT ON projects
WHEN EXISTS (SELECT 1 FROM retired_personal_ids WHERE resource='projects' AND id=NEW.id)
BEGIN
  SELECT RAISE(ABORT, 'retired workspace ID');
END;

CREATE TRIGGER focus_sessions_retire AFTER DELETE ON focus_sessions
BEGIN
  INSERT INTO retired_personal_ids VALUES ('focus_sessions', OLD.id);
END;
CREATE TRIGGER focus_sessions_prevent_replay BEFORE INSERT ON focus_sessions
WHEN EXISTS (SELECT 1 FROM retired_personal_ids WHERE resource='focus_sessions' AND id=NEW.id)
BEGIN
  SELECT RAISE(ABORT, 'retired workspace ID');
END;

CREATE TRIGGER calendar_entries_retire AFTER DELETE ON calendar_entries
BEGIN
  INSERT INTO retired_personal_ids VALUES ('calendar_entries', OLD.id);
END;
CREATE TRIGGER calendar_entries_prevent_replay BEFORE INSERT ON calendar_entries
WHEN EXISTS (SELECT 1 FROM retired_personal_ids WHERE resource='calendar_entries' AND id=NEW.id)
BEGIN
  SELECT RAISE(ABORT, 'retired workspace ID');
END;
