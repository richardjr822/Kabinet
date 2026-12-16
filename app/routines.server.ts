import { write } from "./form.server";
import { isCalendarDate, manilaNow } from "./calendar";
import { isId, readInteger } from "./form.server";
import {
  daysInMonth, habitNameLength, journalLength, journalPageSize, journalSearchLength, journalSearchWindowLimit, shiftDay,
  type Habit, type HabitDay, type HabitProgress, type JournalDays, type JournalEntry, type JournalSettings,
} from "./routines";

export type RoutineResult =
  | { saved: true; revision?: number; search?: JournalDays }
  | { error: string; status: number };

const saved = { saved: true } as const;
const invalid = { error: "This request was invalid. Refresh the workspace and try again.", status: 400 };
const habitConflict = { error: "This habit changed on another device. Review the current settings and try again.", status: 409 };
const dayConflict = { error: "This check-in changed. Review the day and try again.", status: 409 };
const journalConflict = { error: "This entry changed on another device. Your draft is still open.", status: 409 };
const habitColumns = "id, name, weekly_goal, started_on, prompt_time, revision";

function journalDays(rows: { day: string }[], limit = journalPageSize): JournalDays {
  return { days: rows.slice(0, limit).map(({ day }) => day), more: rows.length > limit };
}

async function loadJournal(db: D1Database, params: URLSearchParams, today: string) {
  const requestedDay = params.get("day");
  const day = isCalendarDate(requestedDay) && requestedDay <= today ? requestedDay : today;
  const cursor = params.get("before");
  const before = isCalendarDate(cursor) && cursor <= today ? cursor : null;
  const [entry, browse, settings, retired] = await db.batch<JournalEntry | { day: string } | JournalSettings>([
    db.prepare("SELECT day, body, revision FROM journal_entries WHERE day = ?").bind(day),
    db.prepare(`SELECT day FROM journal_entries WHERE day ${before ? "<" : "<="} ? ORDER BY day DESC LIMIT ?`)
      .bind(before ?? today, journalPageSize + 1),
    db.prepare("SELECT prompt_time, revision FROM journal_settings WHERE id = 1"),
    db.prepare("SELECT day, revision FROM journal_retired WHERE day = ?").bind(day),
  ]);
  return {
    view: "journal" as const,
    day,
    before,
    generation: (retired.results[0] as Pick<JournalEntry, "revision"> | undefined)?.revision ?? 0,
    entry: (entry.results[0] as JournalEntry | undefined) ?? null,
    browse: journalDays(browse.results as { day: string }[]),
    settings: settings.results[0] as JournalSettings,
  };
}

type HabitStats = Habit & { completed: 0 | 1; day_revision: number; this_week: number; current_streak: number; best_streak: number };

async function loadHabits(db: D1Database, params: URLSearchParams, today: string) {
  const weekday = (new Date(`${today}T00:00:00Z`).getUTCDay() + 6) % 7;
  const monday = shiftDay(today, -weekday) ?? "0001-01-01";
  const yesterday = shiftDay(today, -1) ?? today;
  // Consecutive dates have the same difference between their day number and row number.
  const { results } = await db.prepare(`
    WITH ranked_days AS (
      SELECT habit_id, day, julianday(day) - row_number() OVER (PARTITION BY habit_id ORDER BY day) AS run
      FROM habit_checkins WHERE completed = 1 AND day <= ?
    ), runs AS (
      SELECT habit_id, MAX(day) AS last_day, COUNT(*) AS length,
        SUM(CASE WHEN day >= ? THEN 1 ELSE 0 END) AS this_week
      FROM ranked_days GROUP BY habit_id, run
    ), stats AS (
      SELECT habit_id, SUM(this_week) AS this_week, MAX(length) AS best_streak,
        MAX(CASE WHEN last_day >= ? THEN length ELSE 0 END) AS current_streak
      FROM runs GROUP BY habit_id
    )
    SELECT h.*, (SELECT COALESCE(SUM(revision), 0) FROM habit_checkins WHERE habit_id = h.id) AS history_revision,
      COALESCE(c.completed, 0) AS completed, COALESCE(c.revision, 0) AS day_revision,
      COALESCE(s.this_week, 0) AS this_week, COALESCE(s.current_streak, 0) AS current_streak,
      COALESCE(s.best_streak, 0) AS best_streak
    FROM habits AS h LEFT JOIN habit_checkins AS c ON c.habit_id = h.id AND c.day = ?
    LEFT JOIN stats AS s ON s.habit_id = h.id ORDER BY h.created_at, h.id`
  ).bind(today, monday, yesterday, today).all<HabitStats>();
  const habits: HabitProgress[] = results.map(({ id, name, weekly_goal, started_on, prompt_time, revision, history_revision,
    completed, day_revision, this_week, current_streak, best_streak }) => ({
    id, name, weekly_goal, started_on, prompt_time, revision, history_revision,
    today: { day: today, completed, revision: day_revision },
    thisWeek: this_week, currentStreak: current_streak, bestStreak: best_streak,
  }));
  const selected = habits.find(({ id }) => id === params.get("habit")) ?? habits[0];
  const currentMonth = today.slice(0, 7);
  const requestedMonth = params.get("month");
  const hasMonth = isCalendarDate(`${requestedMonth}-01`) && requestedMonth! <= currentMonth;
  const firstMonth = selected?.started_on.slice(0, 7) ?? currentMonth;
  const month = hasMonth && requestedMonth! >= firstMonth ? requestedMonth! : currentMonth;
  const checkins = selected ? (await db.prepare(`SELECT day, completed, revision FROM habit_checkins
    WHERE habit_id = ? AND day BETWEEN ? AND ? ORDER BY day`)
    .bind(selected.id, `${month}-01`, `${month}-${daysInMonth(month)}`).all<HabitDay>()).results : [];
  return { view: "habits" as const, habits, selectedId: selected?.id ?? null, month, checkins };
}

export async function loadRoutines(db: D1Database, params: URLSearchParams, today: string) {
  return params.get("view") === "journal" ? loadJournal(db, params, today) : loadHabits(db, params, today);
}

export async function loadRoutineSummary(db: D1Database, today: string) {
  type TodayHabit = { id: string; name: string; completed: number; revision: number };
  type Counts = { total: number; completed: number };
  const [sample, counts, journal] = await db.batch<TodayHabit | Counts | { day: string }>([
    db.prepare(`SELECT h.id, h.name, COALESCE(c.completed, 0) AS completed, COALESCE(c.revision, 0) AS revision
      FROM habits AS h LEFT JOIN habit_checkins AS c ON c.habit_id = h.id AND c.day = ?
      ORDER BY h.created_at, h.id LIMIT 4`).bind(today),
    db.prepare(`SELECT (SELECT COUNT(*) FROM habits) AS total,
      (SELECT COUNT(*) FROM habit_checkins WHERE day = ? AND completed = 1) AS completed`).bind(today),
    db.prepare("SELECT day FROM journal_entries WHERE day BETWEEN ? AND ? ORDER BY day DESC")
      .bind(shiftDay(today, -6) ?? "0001-01-01", today),
  ]);
  return {
    habits: (sample.results as TodayHabit[]).map(({ id, name, completed, revision }) => ({
      id, name, done: completed === 1, revision,
    })),
    ...(counts.results[0] as Counts),
    journalDays: (journal.results as { day: string }[]).map(({ day }) => day),
  };
}

function readPrompt(value: FormDataEntryValue | null) {
  if (value === "" || value === null) return null;
  if (typeof value === "string" && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value)) return value;
  return undefined;
}

async function saveHabit(db: D1Database, form: FormData, today: string, now: number, create: boolean): Promise<RoutineResult> {
  const id = form.get("id");
  const value = form.get("name");
  const name = typeof value === "string" ? value.trim() : "";
  const goal = readInteger(form.get("weekly_goal"));
  const revision = readInteger(form.get("revision"));
  const prompt = readPrompt(form.get("prompt_time"));
  if (!isId(id) || (!create && revision === null)) return invalid;
  if (!name || name.length > habitNameLength || /[\0\r\n]/.test(name)) {
    return { error: `Enter a habit name between 1 and ${habitNameLength} characters on one line.`, status: 400 };
  }
  if (goal === null || goal < 1 || goal > 7) return { error: "Choose a weekly goal of 1 to 7 days.", status: 400 };
  if (prompt === undefined) return { error: "Enter a valid Manila reminder time or leave it blank.", status: 400 };

  const changed = await write(form, create
    ? db.prepare(`INSERT INTO habits (id, name, weekly_goal, started_on, created_at, prompt_time)
        VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING`).bind(id, name, goal, today, now, prompt)
    : db.prepare(`UPDATE habits SET name = ?, weekly_goal = ?, prompt_time = ?, revision = revision + 1
        WHERE id = ? AND revision = ?`).bind(name, goal, prompt, id, revision));
  if (changed) return saved;

  const existing = await db.prepare(`SELECT ${habitColumns} FROM habits WHERE id = ?`).bind(id).first<Omit<Habit, "history_revision">>();
  return existing?.name === name && existing.weekly_goal === goal && existing.prompt_time === prompt ? saved : habitConflict;
}

async function deleteHabit(db: D1Database, form: FormData): Promise<RoutineResult> {
  const id = form.get("id");
  const revision = readInteger(form.get("revision"));
  const history = readInteger(form.get("history_revision"));
  if (!isId(id) || revision === null || history === null) return invalid;
  // Check-ins keep a row even when unchecked, so their summed revisions only increase.
  const changed = await write(form, db.prepare(`DELETE FROM habits WHERE id = ? AND revision = ?
    AND (SELECT COALESCE(SUM(revision), 0) FROM habit_checkins WHERE habit_id = habits.id) = ?`)
    .bind(id, revision, history));
  return changed || !await db.prepare("SELECT id FROM habits WHERE id = ?").bind(id).first() ? saved : habitConflict;
}

async function checkIn(db: D1Database, form: FormData, today: string): Promise<RoutineResult> {
  const id = form.get("id");
  const day = form.get("day");
  const revision = readInteger(form.get("revision"));
  const completed = readInteger(form.get("completed"));
  if (!isId(id) || !isCalendarDate(day) || day > today || revision === null || (completed !== 0 && completed !== 1)) return invalid;

  const changed = await write(form, db.prepare(`INSERT INTO habit_checkins (habit_id, day, completed, revision)
    SELECT h.id, ?, ?, 1 FROM habits AS h LEFT JOIN habit_checkins AS c ON c.habit_id = h.id AND c.day = ?
    WHERE h.id = ? AND h.started_on <= ? AND COALESCE(c.revision, 0) = ? AND COALESCE(c.completed, 0) <> ?
    ON CONFLICT (habit_id, day) DO UPDATE SET completed = excluded.completed, revision = habit_checkins.revision + 1`)
    .bind(day, completed, day, id, day, revision, completed));
  if (changed) return saved;
  const current = await db.prepare(`SELECT COALESCE(c.completed, 0) AS completed FROM habits AS h
    LEFT JOIN habit_checkins AS c ON c.habit_id = h.id AND c.day = ? WHERE h.id = ? AND h.started_on <= ?`)
    .bind(day, id, day).first<number>("completed");
  return current === completed ? saved : dayConflict;
}

async function saveJournal(db: D1Database, form: FormData, today: string, now: number): Promise<RoutineResult> {
  const day = form.get("day");
  const revision = readInteger(form.get("revision"));
  const body = form.get("body");
  if (!isCalendarDate(day) || day > today || revision === null) return invalid;
  if (typeof body !== "string" || !body.trim() || body.length > journalLength || body.includes("\0")) {
    return { error: `Write between 1 and ${journalLength.toLocaleString("en")} characters to save this entry.`, status: 400 };
  }
  if (revision === 0) {
    // A missing generation can only create a date that has never been retired.
    const generation = readInteger(form.get("generation") ?? "0");
    if (generation === null) return invalid;
    const insert = db.prepare(`INSERT INTO journal_entries (day, body, updated_at, revision)
        SELECT ?, ?, ?, 1 WHERE COALESCE((SELECT revision FROM journal_retired WHERE day = ?), 0) = ?
        ON CONFLICT DO NOTHING`).bind(day, body, now, day, generation);
    if ("statements" in form) {
      await write(form, insert);
      return saved;
    }
    // Read the post-trigger revision in the same batch as the insert.
    const [, current] = await db.batch<Pick<JournalEntry, "revision">>([
      insert,
      db.prepare("SELECT revision FROM journal_entries WHERE day = ? AND body = ?").bind(day, body),
    ]);
    return current.results[0] ? { saved: true, revision: current.results[0].revision } : journalConflict;
  }
  const changed = await write(form, db.prepare(`UPDATE journal_entries SET body = ?, updated_at = ?, revision = revision + 1
        WHERE day = ? AND revision = ?`).bind(body, now, day, revision));
  if (changed) return { saved: true, revision: revision + 1 };
  const existing = await db.prepare("SELECT body, revision FROM journal_entries WHERE day = ?").bind(day).first<JournalEntry>();
  return existing?.body === body ? { saved: true, revision: existing.revision } : journalConflict;
}

async function saveJournalPrompt(db: D1Database, form: FormData): Promise<RoutineResult> {
  const prompt = readPrompt(form.get("prompt_time"));
  const revision = readInteger(form.get("revision"));
  if (prompt === undefined || revision === null) return invalid;
  const changed = await write(form, db.prepare("UPDATE journal_settings SET prompt_time = ?, revision = revision + 1 WHERE id = 1 AND revision = ?")
    .bind(prompt, revision));
  if (changed) return saved;
  const existing = await db.prepare("SELECT prompt_time FROM journal_settings WHERE id = 1").first<JournalSettings>();
  return existing?.prompt_time === prompt ? saved
    : { error: "The writing reminder changed on another device. Review its current time and try again.", status: 409 };
}

async function searchJournal(db: D1Database, form: FormData, today: string): Promise<RoutineResult> {
  const value = form.get("query");
  const query = typeof value === "string" ? value.trim() : "";
  const cursor = form.get("before");
  const before = cursor === "" ? null : cursor;
  const requestedLimit = form.get("limit");
  const limit = requestedLimit === null ? journalPageSize : readInteger(requestedLimit);
  if (!query || query.length > journalSearchLength || query.includes("\0") ||
      limit === null || limit < 1 || limit > journalSearchWindowLimit ||
      (before !== null && (!isCalendarDate(before) || before > today))) return invalid;

  const { results } = await db.prepare(`SELECT day FROM journal_entries
    WHERE day ${before ? "<" : "<="} ? AND instr(lower(body), lower(?)) > 0
    ORDER BY day DESC LIMIT ?`).bind(before ?? today, query, limit + 1).all<{ day: string }>();
  return { saved: true, search: journalDays(results, limit) };
}

export async function routineAction(db: D1Database, form: FormData): Promise<RoutineResult> {
  const now = new Date();
  const today = manilaNow(now).slice(0, 10);
  switch (form.get("intent")) {
    case "routine-habit-create": return saveHabit(db, form, today, +now, true).catch(unavailable);
    case "routine-habit-update": return saveHabit(db, form, today, +now, false).catch(unavailable);
    case "routine-habit-delete": return deleteHabit(db, form).catch(unavailable);
    case "routine-habit-checkin": return checkIn(db, form, today).catch(unavailable);
    case "routine-journal-save": return saveJournal(db, form, today, +now).catch(unavailable);
    case "routine-journal-prompt": return saveJournalPrompt(db, form).catch(unavailable);
    case "routine-journal-search": return searchJournal(db, form, today).catch(unavailable);
    default: return invalid;
  }
}

function unavailable(error: unknown): RoutineResult {
  if (error instanceof Error && error.message.includes("retired personal ID")) return habitConflict;
  return { error: "The workspace could not complete the request. Try again.", status: 503 };
}
