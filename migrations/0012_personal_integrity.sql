-- A lost response can cause a create request to be replayed after another device deletes it.
-- Retain only the resource type and UUID. Never retain the deleted content.
CREATE TABLE retired_personal_ids (
  resource TEXT NOT NULL,
  id TEXT NOT NULL,
  PRIMARY KEY (resource, id)
) WITHOUT ROWID;

CREATE INDEX habits_with_prompts ON habits (started_on) WHERE prompt_time IS NOT NULL;

CREATE TRIGGER library_notes_retire AFTER DELETE ON library_notes
BEGIN
  INSERT INTO retired_personal_ids VALUES ('library_notes', OLD.id);
END;

CREATE TRIGGER library_notes_prevent_replay BEFORE INSERT ON library_notes
WHEN EXISTS (SELECT 1 FROM retired_personal_ids WHERE resource = 'library_notes' AND id = NEW.id)
BEGIN
  SELECT RAISE(ABORT, 'retired personal ID');
END;

CREATE TRIGGER library_bookmarks_retire AFTER DELETE ON library_bookmarks
BEGIN
  INSERT INTO retired_personal_ids VALUES ('library_bookmarks', OLD.id);
END;

CREATE TRIGGER library_bookmarks_prevent_replay BEFORE INSERT ON library_bookmarks
WHEN EXISTS (SELECT 1 FROM retired_personal_ids WHERE resource = 'library_bookmarks' AND id = NEW.id)
BEGIN
  SELECT RAISE(ABORT, 'retired personal ID');
END;

CREATE TRIGGER library_folders_retire AFTER DELETE ON library_folders
BEGIN
  INSERT INTO retired_personal_ids VALUES ('library_folders', OLD.id);
END;

CREATE TRIGGER library_folders_prevent_replay BEFORE INSERT ON library_folders
WHEN EXISTS (SELECT 1 FROM retired_personal_ids WHERE resource = 'library_folders' AND id = NEW.id)
BEGIN
  SELECT RAISE(ABORT, 'retired personal ID');
END;

CREATE TRIGGER finance_transactions_retire AFTER DELETE ON finance_transactions
BEGIN
  INSERT INTO retired_personal_ids VALUES ('finance_transactions', OLD.id);
END;

CREATE TRIGGER finance_transactions_prevent_replay BEFORE INSERT ON finance_transactions
WHEN EXISTS (SELECT 1 FROM retired_personal_ids WHERE resource = 'finance_transactions' AND id = NEW.id)
BEGIN
  SELECT RAISE(ABORT, 'retired personal ID');
END;

CREATE TRIGGER finance_budgets_retire AFTER DELETE ON finance_budgets
BEGIN
  INSERT INTO retired_personal_ids VALUES ('finance_budgets', OLD.id);
END;

CREATE TRIGGER finance_budgets_prevent_replay BEFORE INSERT ON finance_budgets
WHEN EXISTS (SELECT 1 FROM retired_personal_ids WHERE resource = 'finance_budgets' AND id = NEW.id)
BEGIN
  SELECT RAISE(ABORT, 'retired personal ID');
END;

CREATE TRIGGER finance_subscriptions_retire AFTER DELETE ON finance_subscriptions
BEGIN
  INSERT INTO retired_personal_ids VALUES ('finance_subscriptions', OLD.id);
END;

CREATE TRIGGER finance_subscriptions_prevent_replay BEFORE INSERT ON finance_subscriptions
WHEN EXISTS (SELECT 1 FROM retired_personal_ids WHERE resource = 'finance_subscriptions' AND id = NEW.id)
BEGIN
  SELECT RAISE(ABORT, 'retired personal ID');
END;

CREATE TRIGGER finance_categories_retire AFTER DELETE ON finance_categories
BEGIN
  INSERT INTO retired_personal_ids VALUES ('finance_categories', OLD.id);
END;

CREATE TRIGGER finance_categories_prevent_replay BEFORE INSERT ON finance_categories
WHEN EXISTS (SELECT 1 FROM retired_personal_ids WHERE resource = 'finance_categories' AND id = NEW.id)
BEGIN
  SELECT RAISE(ABORT, 'retired personal ID');
END;

CREATE TRIGGER habits_retire AFTER DELETE ON habits
BEGIN
  INSERT INTO retired_personal_ids VALUES ('habits', OLD.id);
END;

CREATE TRIGGER habits_prevent_replay BEFORE INSERT ON habits
WHEN EXISTS (SELECT 1 FROM retired_personal_ids WHERE resource = 'habits' AND id = NEW.id)
BEGIN
  SELECT RAISE(ABORT, 'retired personal ID');
END;
