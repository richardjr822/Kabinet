CREATE TABLE habits (
  id TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 100),
  weekly_goal INTEGER NOT NULL CHECK (weekly_goal BETWEEN 1 AND 7),
  started_on TEXT NOT NULL CHECK (length(started_on) = 10),
  created_at INTEGER NOT NULL,
  prompt_time TEXT CHECK (prompt_time GLOB '[0-2][0-9]:[0-5][0-9]' AND prompt_time < '24:00'),
  revision INTEGER NOT NULL DEFAULT 0 CHECK (revision >= 0)
);

CREATE INDEX habits_created ON habits (created_at, id);

CREATE TABLE habit_checkins (
  habit_id TEXT NOT NULL REFERENCES habits (id) ON DELETE CASCADE,
  day TEXT NOT NULL CHECK (length(day) = 10),
  completed INTEGER NOT NULL CHECK (completed IN (0, 1)),
  revision INTEGER NOT NULL CHECK (revision > 0),
  PRIMARY KEY (habit_id, day)
);

CREATE INDEX habit_checkins_completed ON habit_checkins (day, habit_id) WHERE completed = 1;

CREATE TABLE journal_entries (
  day TEXT PRIMARY KEY NOT NULL CHECK (length(day) = 10),
  body TEXT NOT NULL CHECK (length(body) BETWEEN 1 AND 30000),
  updated_at INTEGER NOT NULL,
  revision INTEGER NOT NULL CHECK (revision > 0)
);

CREATE TABLE journal_settings (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  prompt_time TEXT CHECK (prompt_time GLOB '[0-2][0-9]:[0-5][0-9]' AND prompt_time < '24:00'),
  revision INTEGER NOT NULL DEFAULT 0 CHECK (revision >= 0)
);

INSERT INTO journal_settings (id) VALUES (1);
