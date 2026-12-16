CREATE TABLE focus_sessions (
  id TEXT PRIMARY KEY NOT NULL,
  task_id TEXT REFERENCES tasks (id) ON DELETE SET NULL,
  kind TEXT NOT NULL CHECK (kind IN ('work', 'break', 'stopwatch')),
  started_at INTEGER NOT NULL CHECK (started_at > 0),
  running_since INTEGER CHECK (running_since >= started_at),
  elapsed_ms INTEGER NOT NULL DEFAULT 0 CHECK (elapsed_ms >= 0),
  target_ms INTEGER CHECK (target_ms > 0 AND elapsed_ms <= target_ms),
  ended_at INTEGER CHECK (ended_at IS NULL OR (ended_at >= started_at AND running_since IS NULL)),
  revision INTEGER NOT NULL DEFAULT 0 CHECK (revision >= 0),
  CHECK ((kind = 'stopwatch' AND target_ms IS NULL) OR (kind <> 'stopwatch' AND target_ms IS NOT NULL)),
  CHECK (kind <> 'break' OR task_id IS NULL)
);

CREATE UNIQUE INDEX focus_sessions_active ON focus_sessions ((1)) WHERE ended_at IS NULL;
CREATE INDEX focus_sessions_history ON focus_sessions (ended_at DESC, id DESC) WHERE ended_at IS NOT NULL;
CREATE INDEX focus_sessions_task ON focus_sessions (task_id);
