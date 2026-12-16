import { isCalendarStart, occurrences, type CalendarEntry } from "../app/calendar";
import { loadCalendar, moveStatements } from "../app/calendar.server";
import type { Call, Tool } from "./assistant-provider";

export const moveTool: Tool = {
  name: "move_session",
  description: "Move the selected work session to a specific Manila date and time. Ask if ambiguous.",
  parameters: {
    type: "object",
    additionalProperties: false,
    required: ["id", "revision", "starts_at"],
    properties: { id: { type: "string" }, revision: { type: "integer" }, starts_at: { type: "string" } },
  },
};

export class RequestError extends Error {}

const calendarMinute = (value: string) => Date.parse(value + "Z") / 60_000;
const calendarDay = (minute: number) => new Date(minute * 60_000).toISOString().slice(0, 10);
const lastCalendarMinute = calendarMinute("9999-12-31T23:59");

export function assertFree(entries: CalendarEntry[], id: string, start: string, duration: number) {
  const first = calendarMinute(start);
  const end = first + duration;
  for (const entry of entries) {
    if (entry.id === id) continue;
    const from = Math.max(calendarMinute(entry.starts_at), first - entry.duration + 1);
    // Even a monthly event on the 31st starts again within 62 days, if it repeats at all.
    const to = Math.min(end - 1, lastCalendarMinute, from + 62 * 24 * 60);
    if (from > to) continue;
    if (
      occurrences(entry, calendarDay(from), calendarDay(to)).some((at) => {
        const minute = calendarMinute(at);
        return minute >= from && minute <= to;
      })
    ) {
      throw new RequestError("That time overlaps another calendar entry. Choose a different time.");
    }
  }
}

export async function planMove(db: D1Database, entry: CalendarEntry, call: Call, command: string) {
  const args = call.arguments;
  if (
    call.name !== moveTool.name ||
    !args ||
    typeof args !== "object" ||
    Object.keys(args).length !== 3 ||
    !("id" in args) ||
    args.id !== entry.id ||
    !("revision" in args) ||
    args.revision !== entry.revision ||
    !("starts_at" in args) ||
    !isCalendarStart(args.starts_at) ||
    args.starts_at === entry.starts_at ||
    entry.kind !== "session"
  )
    throw new RequestError("Invalid move. Check the session and time.");
  const start = args.starts_at;
  const version = await db.prepare("SELECT version FROM calendar_clock").first<number>("version");
  if (version === null) throw new RequestError("Calendar availability could not be checked. Try again.");
  const { entries } = await loadCalendar(db);
  if (!entries.some((row) => row.id === entry.id && row.revision === entry.revision)) {
    throw new RequestError("This session changed. Refresh and try again.");
  }
  assertFree(entries, entry.id, start, entry.duration);
  const move = crypto.randomUUID();
  const after = { ...entry, starts_at: start, revision: entry.revision + 1 };
  return {
    count: 1,
    reply:
      "Moved “" +
      entry.title +
      "” to " +
      start.replace("T", " ") +
      " Manila time. The task deadline is unchanged.",
    statements: [
      ...moveStatements(db, entry, start, move, version),
      discardQueuedSession(db, entry.id, entry.starts_at),
      db
        .prepare(
          `INSERT INTO assistant_changes
        (id,command_id,resource,record_id,label,before_json,after_json,move_id,verified)
        VALUES (?,?,'calendar_entries',?,?,?,?,?,EXISTS(
          SELECT 1 FROM calendar_entries e JOIN calendar_moves m ON m.entry_id=e.id
          WHERE m.id=? AND e.revision=m.entry_revision AND e.starts_at=m.new_start))`,
        )
        .bind(
          crypto.randomUUID(),
          command,
          entry.id,
          entry.title,
          JSON.stringify(entry),
          JSON.stringify(after),
          move,
          move,
        ),
    ],
  };
}

// The existing reminder view computes the new lead time from starts_at immediately.
// Invalidate only unclaimed leases. Cron will reserve the replacement when due.
export function discardQueuedSession(db: D1Database, id: string, start: string) {
  return db
    .prepare(
      `DELETE FROM reminder_deliveries
    WHERE feature='session' AND source_id=? AND starts_at=? AND state='queued'`,
    )
    .bind(id, start);
}
