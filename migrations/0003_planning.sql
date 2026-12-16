CREATE TABLE projects (
  id TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 160),
  repository_url TEXT,
  revision INTEGER NOT NULL DEFAULT 0
);

ALTER TABLE tasks ADD COLUMN priority TEXT NOT NULL DEFAULT 'medium'
  CHECK (priority IN ('low', 'medium', 'high'));
ALTER TABLE tasks ADD COLUMN deadline TEXT;
ALTER TABLE tasks ADD COLUMN project_id TEXT REFERENCES projects (id);
ALTER TABLE tasks ADD COLUMN in_progress INTEGER NOT NULL DEFAULT 0
  CHECK (in_progress IN (0, 1) AND (in_progress = 0 OR completed_at IS NULL));

CREATE INDEX tasks_project_id ON tasks (project_id);

CREATE TABLE milestones (
  id TEXT PRIMARY KEY NOT NULL,
  project_id TEXT NOT NULL REFERENCES projects (id),
  title TEXT NOT NULL CHECK (length(title) BETWEEN 1 AND 160),
  completed_at TEXT,
  revision INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX milestones_project_id ON milestones (project_id);
