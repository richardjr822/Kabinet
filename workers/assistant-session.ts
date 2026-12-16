import { occurrences, type CalendarEntry } from "../app/calendar";
import { calendarOccupancy, type OccupiedEntry } from "../app/calendar.server";
import { RequestError } from "./assistant-error";
import { guard } from "./assistant-records";

type SessionWindow = Pick<CalendarEntry, "starts_at" | "duration">;
type SessionPlacement = SessionWindow & {
  id: string;
  current?: SessionWindow;
  currentRevision?: number;
};

const calendarMinute = (value: string) => Date.parse(value + "Z") / 60_000;
const calendarDay = (minute: number) => new Date(minute * 60_000).toISOString().slice(0, 10);
const lastCalendarMinute = calendarMinute("9999-12-31T23:59");

function assertFree(entries: OccupiedEntry[], placement: SessionPlacement) {
  const first = calendarMinute(placement.starts_at);
  const end = first + placement.duration;
  for (const entry of entries) {
    if (entry.id === placement.id) continue;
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

// Put these statements before the calendar writes in the same atomic D1 batch.
export async function guardSessionPlacements(db: D1Database, placements: SessionPlacement[]) {
  const changed = placements.filter(({ current, starts_at, duration }) =>
    !current || current.starts_at !== starts_at || current.duration < duration,
  );
  if (!changed.length) return [];

  const { version, entries } = await calendarOccupancy(db);
  if (typeof version !== "number") throw new RequestError("Calendar availability could not be checked. Try again.");
  for (const placement of changed) {
    const { id, currentRevision } = placement;
    if (currentRevision !== undefined && !entries.some((entry) => entry.id === id && entry.revision === currentRevision)) {
      throw new RequestError("This session changed. Refresh and try again.");
    }
    assertFree(entries, placement);
  }
  return [guard(db, "(SELECT version FROM calendar_clock)=?", version)];
}

// The reminder view computes the new lead time from starts_at immediately.
// Invalidate only unclaimed leases. Cron will reserve the replacement when due.
export function discardQueuedSession(db: D1Database, id: string, start: string) {
  return db
    .prepare(
      `DELETE FROM reminder_deliveries
    WHERE feature='session' AND source_id=? AND starts_at=? AND state='queued'`,
    )
    .bind(id, start);
}
