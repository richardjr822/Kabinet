-- null layout follows the application defaults until the owner customizes it.
CREATE TABLE workspace_preferences (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  theme TEXT NOT NULL DEFAULT 'forest' CHECK (theme IN ('forest', 'lake', 'plum')),
  appearance TEXT NOT NULL DEFAULT 'light' CHECK (appearance IN ('light', 'dark')),
  wallpaper TEXT NOT NULL DEFAULT 'hills' CHECK (wallpaper IN ('hills', 'tide', 'plain')),
  layout TEXT CHECK (layout IS NULL OR (json_valid(layout) AND json_type(layout) = 'array')),
  revision INTEGER NOT NULL DEFAULT 0 CHECK (revision >= 0)
);
INSERT INTO workspace_preferences (id) VALUES (1);

CREATE INDEX dashboard_open_tasks ON tasks ((deadline IS NULL), deadline, created_at DESC, id)
  WHERE completed_at IS NULL;
