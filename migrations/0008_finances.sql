CREATE TABLE finance_categories (
  id TEXT PRIMARY KEY NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('income', 'expense')),
  name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 80),
  name_key TEXT NOT NULL,
  revision INTEGER NOT NULL DEFAULT 0 CHECK (revision >= 0),
  UNIQUE (id, kind),
  UNIQUE (kind, name_key)
) STRICT;

INSERT INTO finance_categories (id, kind, name, name_key) VALUES
  ('00000000-0000-4000-8000-000000000081', 'income', 'Salary', 'salary'),
  ('00000000-0000-4000-8000-000000000082', 'income', 'Freelance', 'freelance'),
  ('00000000-0000-4000-8000-000000000083', 'expense', 'Food', 'food'),
  ('00000000-0000-4000-8000-000000000084', 'expense', 'Transport', 'transport'),
  ('00000000-0000-4000-8000-000000000085', 'expense', 'Home', 'home'),
  ('00000000-0000-4000-8000-000000000086', 'expense', 'Bills', 'bills'),
  ('00000000-0000-4000-8000-000000000087', 'expense', 'Health', 'health');

CREATE TABLE finance_transactions (
  id TEXT PRIMARY KEY NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('income', 'expense')),
  name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
  amount_minor INTEGER NOT NULL CHECK (amount_minor BETWEEN 1 AND 99999999999),
  category_id TEXT,
  posted_on TEXT NOT NULL CHECK (length(posted_on) = 10 AND posted_on >= '0001-01-01' AND date(posted_on, '+0 days') IS posted_on),
  revision INTEGER NOT NULL DEFAULT 0 CHECK (revision >= 0),
  FOREIGN KEY (category_id, kind) REFERENCES finance_categories (id, kind) ON DELETE RESTRICT
) STRICT;

CREATE INDEX finance_transactions_month ON finance_transactions (posted_on DESC, id DESC);
CREATE INDEX finance_transactions_category ON finance_transactions (category_id, kind);

CREATE TABLE finance_budgets (
  id TEXT PRIMARY KEY NOT NULL,
  kind TEXT NOT NULL DEFAULT 'expense' CHECK (kind = 'expense'),
  month TEXT NOT NULL CHECK (length(month) = 7 AND month >= '0001-01' AND date(month || '-01', '+0 days') IS month || '-01'),
  category_id TEXT NOT NULL,
  amount_minor INTEGER NOT NULL CHECK (amount_minor BETWEEN 1 AND 99999999999),
  revision INTEGER NOT NULL DEFAULT 0 CHECK (revision >= 0),
  UNIQUE (month, category_id),
  FOREIGN KEY (category_id, kind) REFERENCES finance_categories (id, kind) ON DELETE RESTRICT
) STRICT;

CREATE INDEX finance_budgets_category ON finance_budgets (category_id, kind);

CREATE TABLE finance_subscriptions (
  id TEXT PRIMARY KEY NOT NULL,
  kind TEXT NOT NULL DEFAULT 'expense' CHECK (kind = 'expense'),
  name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
  amount_minor INTEGER NOT NULL CHECK (amount_minor BETWEEN 1 AND 99999999999),
  category_id TEXT,
  starts_on TEXT NOT NULL CHECK (length(starts_on) = 10 AND starts_on >= '0001-01-01' AND date(starts_on, '+0 days') IS starts_on),
  recurrence TEXT NOT NULL CHECK (recurrence IN ('weekly', 'monthly', 'yearly')),
  reminder_time TEXT CHECK (reminder_time IS NULL OR (
    reminder_time GLOB '[0-2][0-9]:[0-5][0-9]' AND reminder_time < '24:00'
  )),
  revision INTEGER NOT NULL DEFAULT 0 CHECK (revision >= 0),
  FOREIGN KEY (category_id, kind) REFERENCES finance_categories (id, kind) ON DELETE RESTRICT
) STRICT;

CREATE INDEX finance_subscriptions_category ON finance_subscriptions (category_id, kind);
CREATE INDEX finance_subscriptions_reminder ON finance_subscriptions (starts_on) WHERE reminder_time IS NOT NULL;
