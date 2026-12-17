import { write } from "./form.server";
import { isCalendarDate, isCalendarStart, occurrences, type CalendarEntry, type CalendarMove } from "./calendar";
import { isId, readInteger } from "./form.server";

type CalendarActionResult = { saved: true } | { error: string; status: number };

const entryColumns = "id, kind, title, task_id, starts_at, duration, recurrence, until_date, revision";
// Keep sessions that had already started when their task was completed.
const visibleEntry = `entry.deleted_at IS NULL AND (entry.kind = 'event' OR EXISTS (
  SELECT 1 FROM tasks WHERE id = entry.task_id
    AND (completed_at IS NULL OR entry.starts_at <= strftime('%Y-%m-%dT%H:%M', completed_at, '+8 hours'))
))`;
const saved = { saved: true } as const;
const conflict = { error: "This calendar entry has changed. Refresh the workspace and try again.", status: 409 };
const moveConflict = { error: "The session changed or its task was completed. Reopen the task before moving work past completion.", status: 409 };
// Recheck task eligibility in the write, even when the editor loaded an open task.
const eligibleTask = `EXISTS (SELECT 1 FROM tasks WHERE id = ?
  AND (completed_at IS NULL OR ? <= strftime('%Y-%m-%dT%H:%M', completed_at, '+8 hours')))`;

export async function calendarSummary(db: D1Database, clock: string, end: string) {
  const agenda = await calendarAgenda(db, clock, end, 4);
  return agenda.map(({ start, kind, title }) => ({ start, kind, title }));
}

export async function calendarAgenda(db: D1Database, clock: string, end: string, limit: number) {
  // Include entries already in progress, even when they started before yesterday.
  const now = Date.parse(clock + "Z");
  const firstSupportedDay = Date.parse("0001-01-01T00:00Z");
  const columns = "kind, title, starts_at, duration, recurrence, until_date, id, revision";
  type AgendaSource = Pick<CalendarEntry, "title" | "starts_at" | "duration" | "recurrence" | "until_date">
    & { kind: CalendarEntry["kind"] | "deadline"; id: string; revision: number };
  const rows = await db.prepare(`
    WITH upcoming AS (
    SELECT ${columns} FROM calendar_entries AS entry WHERE ${visibleEntry}
      AND recurrence = 'none' AND starts_at <= ?
      AND unixepoch(starts_at) + duration * 60 > unixepoch(?)
    ORDER BY starts_at, id LIMIT ?),
    deadlines AS (
      SELECT 'deadline', title, deadline, 1, 'none', NULL, id, revision FROM tasks
      WHERE completed_at IS NULL AND deadline BETWEEN ? AND ?
      ORDER BY deadline, id LIMIT ?)
    SELECT * FROM upcoming
    UNION ALL
    SELECT * FROM deadlines
    UNION ALL
    SELECT ${columns} FROM calendar_entries AS entry WHERE ${visibleEntry}
      AND recurrence <> 'none' AND starts_at <= ?
      AND (until_date IS NULL OR unixepoch(until_date) + 86400 + duration * 60 > unixepoch(?))
    ORDER BY starts_at, title`)
    .bind(end + "T23:59", clock, limit, clock, end + "T23:59", limit, end + "T23:59", clock).all<AgendaSource>();
  return rows.results.flatMap((entry) => {
    const earliest = Math.max(firstSupportedDay, now - (entry.duration - 1) * 60_000);
    const from = new Date(earliest).toISOString().slice(0, 10);
    // Only the first day can contain a start before the cutoff.
    return occurrences(entry, from, end, limit + 1).filter((start) => Date.parse(start + "Z") >= earliest)
      .map((start) => ({ start, kind: entry.kind, title: entry.title, duration: entry.duration, id: entry.id, revision: entry.revision }));
  })
    .sort((a, b) => a.start.localeCompare(b.start)).slice(0, limit);
}

export type OccupiedEntry = Pick<CalendarEntry, "id" | "revision" | "starts_at" | "duration" | "recurrence" | "until_date">;

// Capture the clock and the occupied intervals together. Even an empty calendar has a version.
export async function calendarOccupancy(db: D1Database) {
  const [clock, entries] = await db.batch<{ version: number } | OccupiedEntry>([
    db.prepare("SELECT version FROM calendar_clock WHERE id=1"),
    db.prepare(`SELECT id, revision, starts_at, duration, recurrence, until_date
                FROM calendar_entries AS entry WHERE ${visibleEntry}`),
  ]);
  const row = clock.results[0];
  return { version: row && "version" in row ? row.version : null, entries: entries.results as OccupiedEntry[] };
}

export async function loadCalendar(db: D1Database): Promise<{ entries: CalendarEntry[]; moves: CalendarMove[] }> {
  const [entries, moves] = await db.batch<CalendarEntry | CalendarMove>([
    db.prepare(`SELECT ${entryColumns} FROM calendar_entries AS entry WHERE ${visibleEntry} ORDER BY starts_at, id`),
    db.prepare(`SELECT move.id, move.entry_id, move.previous_start, move.new_start, move.entry_revision
                FROM calendar_moves AS move
                JOIN calendar_entries AS entry ON entry.id = move.entry_id
                  AND entry.revision = move.entry_revision AND entry.starts_at = move.new_start
                WHERE ${visibleEntry} AND move.undone_at IS NULL
                ORDER BY move.rowid DESC LIMIT 20`),
  ]);
  return { entries: entries.results as CalendarEntry[], moves: moves.results as CalendarMove[] };
}

export function activeSession(db: D1Database, id: string, revision: number) {
  return db.prepare(`SELECT ${entryColumns} FROM calendar_entries AS entry
    WHERE entry.id = ? AND entry.revision = ? AND entry.kind = 'session' AND ${visibleEntry}`)
    .bind(id, revision).first<CalendarEntry>();
}

function activeEntry(db: D1Database, id: string) {
  return db.prepare(`SELECT ${entryColumns} FROM calendar_entries WHERE id = ? AND deleted_at IS NULL`)
    .bind(id).first<CalendarEntry>();
}

async function saveEntry(db: D1Database, form: FormData, id: string, revision: number | null): Promise<CalendarActionResult> {
  const kind = form.get("kind");
  if (kind !== "event" && kind !== "session") return { error: "Choose a calendar entry type.", status: 400 };

  const titleValue = form.get("title");
  const title = typeof titleValue === "string" ? titleValue.trim() : "";
  if (!title || title.length > 160 || title.includes("\0")) {
    return { error: "Enter a title between 1 and 160 characters.", status: 400 };
  }

  const startsAt = form.get("starts_at");
  if (!isCalendarStart(startsAt)) return { error: "Enter a valid start date and time.", status: 400 };

  const duration = readInteger(form.get("duration"));
  if (duration === null || duration < 1) return { error: "Enter a positive duration in whole minutes.", status: 400 };

  const recurrence = form.get("recurrence") ?? "none";
  if (recurrence !== "none" && recurrence !== "daily" && recurrence !== "weekly" && recurrence !== "monthly") {
    return { error: "Choose a valid repeat schedule.", status: 400 };
  }
  if (kind === "session" && recurrence !== "none") return { error: "Work sessions cannot repeat.", status: 400 };

  const untilValue = form.get("until_date");
  const until = untilValue === "" ? null : untilValue;
  if (until !== null && (recurrence === "none" || !isCalendarDate(until) || until < startsAt.slice(0, 10))) {
    return { error: "For a repeating event, enter an end date on or after its first day.", status: 400 };
  }

  const taskValue = form.get("task_id");
  const taskId = taskValue === "" ? null : taskValue;
  if (kind === "session") {
    if (!isId(taskId) || !await db.prepare(
      `SELECT id FROM tasks WHERE id = ? AND
       (completed_at IS NULL OR ? <= strftime('%Y-%m-%dT%H:%M', completed_at, '+8 hours'))`,
    ).bind(taskId, startsAt).first("id")) {
      return { error: "Choose an open task for the work session.", status: 400 };
    }
  } else if (taskId !== null) {
    return { error: "Choose a work session to link a task.", status: 400 };
  }

  if (revision !== null) {
    const changed = await write(form, db.prepare(
      `UPDATE calendar_entries SET title = ?, task_id = ?, starts_at = ?, duration = ?,
         recurrence = ?, until_date = ?, revision = revision + 1
       WHERE id = ? AND revision = ? AND deleted_at IS NULL AND kind = ?
         AND (kind = 'event' OR (starts_at = ? AND ${eligibleTask}))`,
    ).bind(title, taskId, startsAt, duration, recurrence, until, id, revision, kind, startsAt, taskId, startsAt));
    return changed ? saved : conflict;
  }

  const changed = await write(form, db.prepare(
    `INSERT INTO calendar_entries (id, kind, title, task_id, starts_at, duration, recurrence, until_date)
     SELECT ?, ?, ?, ?, ?, ?, ?, ? WHERE ? = 'event' OR ${eligibleTask} ON CONFLICT(id) DO NOTHING`,
  ).bind(id, kind, title, taskId, startsAt, duration, recurrence, until, kind, taskId, startsAt));
  if (changed) return saved;

  const existing = await activeEntry(db, id);
  return existing?.revision === 0 && existing.kind === kind && existing.title === title &&
    existing.task_id === taskId && existing.starts_at === startsAt && existing.duration === duration &&
    existing.recurrence === recurrence && existing.until_date === until ? saved : conflict;
}

async function moveEntry(db: D1Database, id: string, revision: number, startsAt: string): Promise<CalendarActionResult> {
  const entry = await activeEntry(db, id);
  if (entry?.revision !== revision) return conflict;
  if (entry.starts_at === startsAt) return saved;
  if (entry.kind !== "session") return { error: "Choose a work session to move.", status: 400 };

  const [history, updated] = await db.batch(moveStatements(db, entry, startsAt, crypto.randomUUID()));
  return history.meta.changes && updated.meta.changes ? saved : moveConflict;
}

export function moveStatements(db: D1Database, entry: CalendarEntry, startsAt: string, moveId: string) {
  const { id, revision } = entry;
  return [
    db.prepare(`INSERT INTO calendar_moves (id, entry_id, previous_start, new_start, entry_revision)
                SELECT ?, id, starts_at, ?, revision + 1 FROM calendar_entries
                WHERE id = ? AND revision = ? AND deleted_at IS NULL AND ${eligibleTask}`)
      .bind(moveId, startsAt, id, revision, entry.task_id, startsAt),
    db.prepare(`UPDATE calendar_entries SET starts_at = ?, revision = revision + 1
                WHERE id = ? AND revision = ? AND deleted_at IS NULL
                  AND EXISTS (SELECT 1 FROM calendar_moves WHERE id = ?)`)
      .bind(startsAt, id, revision, moveId),
  ];
}

async function undoMove(db: D1Database, id: string, revision: number, moveId: string): Promise<CalendarActionResult> {
  const [history, updated] = await db.batch(undoStatements(db, id, revision, moveId));
  return history.meta.changes && updated.meta.changes ? saved : moveConflict;
}

export function undoStatements(db: D1Database, id: string, revision: number, moveId: string) {
  return [
    db.prepare(`UPDATE calendar_moves SET undone_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
                WHERE id = ? AND entry_id = ? AND entry_revision = ? AND undone_at IS NULL
                  AND EXISTS (SELECT 1 FROM calendar_entries
                              WHERE id = calendar_moves.entry_id AND revision = calendar_moves.entry_revision
                                AND starts_at = calendar_moves.new_start AND deleted_at IS NULL
                                AND EXISTS (SELECT 1 FROM tasks WHERE id = calendar_entries.task_id
                                  AND (completed_at IS NULL OR calendar_moves.previous_start <=
                                    strftime('%Y-%m-%dT%H:%M', completed_at, '+8 hours'))))`)
      .bind(moveId, id, revision),
    // changes() ties the restore to the history update immediately before it in the transaction.
    db.prepare(`UPDATE calendar_entries
                SET starts_at = (SELECT previous_start FROM calendar_moves WHERE id = ?), revision = revision + 1
                WHERE id = ? AND revision = ? AND deleted_at IS NULL AND changes() = 1`)
      .bind(moveId, id, revision),
  ];
}

export async function calendarAction(db: D1Database, form: FormData): Promise<CalendarActionResult> {
  const id = form.get("id");
  if (!isId(id)) return { error: "Refresh the workspace to get a valid calendar entry ID.", status: 400 };

  const intent = form.get("intent");
  try {
    if (intent === "calendar-create") return await saveEntry(db, form, id, null);

    const revision = readInteger(form.get("revision"));
    if (revision === null) {
      return { error: "Refresh the workspace to get the current calendar entry revision.", status: 400 };
    }

    switch (intent) {
      case "calendar-edit":
        return await saveEntry(db, form, id, revision);
      case "calendar-delete": {
        const changed = await write(form, db.prepare(
          `UPDATE calendar_entries SET deleted_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), revision = revision + 1
           WHERE id = ? AND revision = ? AND deleted_at IS NULL`,
        ).bind(id, revision));
        return changed ? saved : conflict;
      }
      case "calendar-move": {
        const startsAt = form.get("starts_at");
        if (!isCalendarStart(startsAt)) return { error: "Enter a valid start date and time.", status: 400 };
        return await moveEntry(db, id, revision, startsAt);
      }
      case "calendar-undo": {
        const moveId = form.get("move_id");
        if (!isId(moveId)) return { error: "Choose a calendar move to undo.", status: 400 };
        return await undoMove(db, id, revision, moveId);
      }
      default:
        return { error: "Unknown calendar action.", status: 400 };
    }
  } catch {
    return { error: "The calendar change could not be saved. Try again.", status: 503 };
  }
}
