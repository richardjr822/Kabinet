CREATE TABLE library_folders (
  id TEXT PRIMARY KEY NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('note', 'bookmark')),
  name TEXT NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 80),
  name_key TEXT NOT NULL,
  revision INTEGER NOT NULL DEFAULT 0 CHECK (revision >= 0),
  UNIQUE (kind, name_key)
);

CREATE TABLE library_notes (
  id TEXT PRIMARY KEY NOT NULL,
  folder_id TEXT REFERENCES library_folders (id) ON DELETE RESTRICT,
  title TEXT NOT NULL CHECK (length(trim(title)) BETWEEN 1 AND 160),
  body TEXT NOT NULL CHECK (length(body) <= 50000),
  updated_at INTEGER NOT NULL CHECK (updated_at > 0),
  revision INTEGER NOT NULL DEFAULT 0 CHECK (revision >= 0)
);

CREATE TABLE library_bookmarks (
  id TEXT PRIMARY KEY NOT NULL,
  folder_id TEXT REFERENCES library_folders (id) ON DELETE RESTRICT,
  title TEXT NOT NULL CHECK (length(trim(title)) BETWEEN 1 AND 160),
  url TEXT NOT NULL CHECK (length(url) BETWEEN 1 AND 2048),
  description TEXT NOT NULL CHECK (length(description) <= 500),
  tags TEXT NOT NULL CHECK (json_valid(tags) AND json_type(tags) = 'array' AND json_array_length(tags) <= 12),
  updated_at INTEGER NOT NULL CHECK (updated_at > 0),
  revision INTEGER NOT NULL DEFAULT 0 CHECK (revision >= 0)
);

CREATE INDEX library_notes_recent ON library_notes (updated_at DESC, id DESC);
CREATE INDEX library_notes_folder ON library_notes (folder_id, updated_at DESC, id DESC);
CREATE INDEX library_bookmarks_recent ON library_bookmarks (updated_at DESC, id DESC);
CREATE INDEX library_bookmarks_folder ON library_bookmarks (folder_id, updated_at DESC, id DESC);
