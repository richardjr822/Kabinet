-- Preserve the actual ordering and identities shown in a response.
CREATE TABLE pip_context (
  seq INTEGER PRIMARY KEY REFERENCES assistant_turns(seq) ON DELETE CASCADE,
  command TEXT REFERENCES assistant_commands(id) ON DELETE SET NULL,
  refs TEXT NOT NULL,
  sources TEXT NOT NULL,
  sensitive INTEGER NOT NULL DEFAULT 0,
  decision TEXT,
  expires TEXT,
  excluded INTEGER NOT NULL DEFAULT 0
) STRICT;
CREATE INDEX pip_decisions ON pip_context(decision) WHERE decision IS NOT NULL;

-- The index holds vectors and opaque keys only. Read text and revisions from D1.
CREATE VIEW pip_records AS
  SELECT 'library_notes' area,id,revision,title,substr(body,1,1400) excerpt FROM library_notes
  UNION ALL SELECT 'projects',id,revision,name,'' FROM projects
  UNION ALL SELECT 'tasks',id,revision,title,coalesce(deadline,'') FROM tasks WHERE completed_at IS NULL
  UNION ALL SELECT 'library_bookmarks',id,revision,title,substr(description || ' ' || tags,1,800) FROM library_bookmarks
  UNION ALL SELECT 'milestones',id,revision,title,'' FROM milestones WHERE completed_at IS NULL;
CREATE VIEW pip_documents AS
  SELECT * FROM pip_records
  UNION ALL SELECT 'chat',cast(t.seq AS TEXT),0,substr(t.prompt,1,160),substr(t.reply,1,600)
    FROM assistant_turns t JOIN pip_context c ON c.seq=t.seq
    WHERE c.sensitive=0 AND c.excluded=0 AND c.decision IS NULL;
CREATE TABLE pip_vectors (
  doc TEXT PRIMARY KEY,
  revision INTEGER NOT NULL
) STRICT;
CREATE TABLE pip_usage (
  period TEXT PRIMARY KEY,
  queries INTEGER NOT NULL
) STRICT;

-- No job runs until an explicit release comparison is queued.
CREATE TABLE pip_evaluation (
  id INTEGER PRIMARY KEY,
  status TEXT NOT NULL CHECK(status IN ('queued','running','complete')),
  results TEXT
) STRICT;
