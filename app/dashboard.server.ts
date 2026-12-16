import { calendarSummary } from "./calendar.server";
import type { Widget, WidgetId } from "./dashboard";
import { loadFinanceSummary } from "./finances.server";
import { loadLibrarySummary } from "./library.server";
import { loadRoutineSummary } from "./routines.server";
import type { ReminderSetting } from "./reminders";
import { findReminderOccurrences, shiftReminderTime } from "./reminders.server";
import type { Task } from "./planning";

async function upcomingReminders(db: D1Database, settings: ReminderSetting[], clock: string) {
  const active = settings.filter((s) => s.in_app || s.push || s.email);
  // Include the next day's notification windows, including reminders already due for future events.
  const items = await findReminderOccurrences(db, active, shiftReminderTime(clock, 1), shiftReminderTime(clock, 1440));
  return items.map(({ source, setting, startsAt }) => ({
    title: source.title, startsAt, feature: source.kind, notifyAt: shiftReminderTime(startsAt, -setting.lead_minutes),
  })).sort((a, b) => a.notifyAt.localeCompare(b.notifyAt)).slice(0, 4);
}

async function projectSummary(db: D1Database) {
  const { results } = await db.prepare(`
    SELECT p.id, p.name, count(t.id) AS total, count(t.completed_at) AS completed
    FROM projects p LEFT JOIN tasks t ON t.project_id = p.id
    GROUP BY p.id ORDER BY count(t.id) > count(t.completed_at) DESC, p.name COLLATE NOCASE, p.id LIMIT 3`)
    .all<{id: string; name: string; total: number; completed: number}>();
  return results;
}

async function taskSummary(db: D1Database) {
  const { results } = await db.prepare(`
    SELECT id, title, revision, deadline FROM tasks WHERE completed_at IS NULL
    ORDER BY deadline IS NULL, deadline, created_at DESC, id LIMIT 5`)
    .all<Pick<Task, "id" | "title" | "revision" | "deadline">>();
  return results;
}

async function focusSummary(db: D1Database, today: string) {
  const start = Date.parse(today + "T00:00:00+08:00");
  return db.prepare(`
    SELECT count(*) AS count, coalesce(sum(elapsed_ms),0) AS elapsed FROM focus_sessions
    WHERE kind <> 'break' AND ended_at >= ? AND ended_at < ?`).bind(start, start + 86400000)
    .first<{count: number; elapsed: number}>();
}

export async function loadDashboard(db: D1Database, layout: Widget[], clock: string, settings: ReminderSetting[]) {
  const today = clock.slice(0, 10);
  const shown = (id: WidgetId) => layout.some((item) => item.id === id);
  const [tasks, projects, agenda, focus, finance, routines, library, upcoming] = await Promise.all([
    shown("tasks") ? taskSummary(db) : [],
    shown("projects") ? projectSummary(db) : [],
    shown("calendar") ? calendarSummary(db, clock, shiftReminderTime(clock, 6 * 1440).slice(0, 10)) : [],
    shown("focus") ? focusSummary(db, today) : null,
    shown("finances") ? loadFinanceSummary(db, today) : null,
    shown("habits") || shown("journal") ? loadRoutineSummary(db, today) : null,
    shown("notes") || shown("bookmarks") ? loadLibrarySummary(db) : null,
    shown("alerts") ? upcomingReminders(db, settings, clock) : [],
  ]);
  return {
    tasks, projects, agenda, focus, finance, upcoming, clock, nextTaskId: crypto.randomUUID(),
    habits: shown("habits") ? routines?.habits : undefined,
    completed: shown("habits") ? routines?.completed : undefined,
    total: shown("habits") ? routines?.total : undefined,
    journalDays: shown("journal") ? routines?.journalDays : undefined,
    notes: shown("notes") ? library?.notes : undefined,
    bookmarks: shown("bookmarks") ? library?.bookmarks : undefined,
  };
}
