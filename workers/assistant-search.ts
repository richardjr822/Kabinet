import { areas, type Area } from "../app/assistant";
import { isCalendarDate, manilaNow, occurrences, type CalendarEntry } from "../app/calendar";
import { RequestError } from "./assistant-error";
import type { Call, Tool } from "./assistant-provider";
import { providerRecord, resolve, search } from "./assistant-records";

const dayMinutes = 1440;
const relativeDays = new Map([
  ["yesterday", -1],
  ["today", 0],
  ["tomorrow", 1],
]);
const minutes = (timestamp: string) => Date.parse(timestamp + "Z") / 60_000;
const timestamp = (minute: number) => new Date(minute * 60_000).toISOString().slice(0, 16);

function requestedDay(query: string, prompt: string, now: string) {
  const currentDay = minutes(now.slice(0, 10) + "T00:00");
  const words = prompt.toLowerCase().match(/\b(?:yesterday|today|tomorrow)\b/g) ?? [];
  const relative = query.toLowerCase();
  const datesByWord = new Map(
    words.map((word) => [word, timestamp(currentDay + relativeDays.get(word)! * dayMinutes).slice(0, 10)]),
  );
  const relativeDate = datesByWord.get(relative);
  if (relativeDate && isCalendarDate(relativeDate)) return relativeDate;
  if (!isCalendarDate(query) && !relativeDays.has(relative)) return null;
  const exactDates: string[] = prompt.match(/(?<!\d)\d{4}-\d{2}-\d{2}(?!\d)/g) ?? [];
  if (exactDates.includes(query) || [...datesByWord.values()].includes(query)) return query;
  throw new RequestError("Include the date or say today, tomorrow, or yesterday in your message.");
}

export async function calendarAvailability(db: D1Database, day: string, lastDay = day) {
  type Source = Pick<CalendarEntry, "starts_at" | "duration" | "recurrence" | "until_date">;
  const start = day + "T00:00";
  const first = minutes(start);
  const span = minutes(lastDay + "T00:00") - first + dayMinutes;
  const entries = (
    await db
      .prepare(
        `SELECT starts_at,duration,recurrence,until_date FROM calendar_entries AS entry
    WHERE deleted_at IS NULL AND starts_at<=?
      AND (kind='event' OR EXISTS(SELECT 1 FROM tasks WHERE id=entry.task_id AND
        (completed_at IS NULL OR entry.starts_at<=strftime('%Y-%m-%dT%H:%M',completed_at,'+8 hours'))))
      AND (recurrence<>'none' OR unixepoch(starts_at)+duration*60>unixepoch(?))
      AND (until_date IS NULL OR unixepoch(until_date || 'T23:59')+duration*60>unixepoch(?))`,
      )
      .bind(lastDay + "T23:59", start, start)
      .all<Source>()
  ).results;

  // Combine overlapping appointments within the requested Manila day or week.
  const changes = new Int32Array(span + 1);
  function reserve(at: string, duration: number) {
    const offset = minutes(at) - first;
    const end = Math.min(span, offset + duration);
    if (end <= 0) return;
    changes[Math.max(0, offset)]++;
    changes[end]--;
  }
  const firstSupportedDay = minutes("0001-01-01T00:00");
  for (const entry of entries) {
    if (entry.recurrence === "none") {
      reserve(entry.starts_at, entry.duration);
      continue;
    }
    for (const at of occurrences(entry, day, lastDay)) reserve(at, entry.duration);
    if (entry.starts_at >= start) continue;
    const previous = first - dayMinutes;
    const lastPossible = entry.until_date
      ? Math.min(previous, minutes(entry.until_date + "T00:00"))
      : previous;
    // One prior occurrence suffices since they all have the same duration.
    // A monthly event on the 31st can skip a month.
    const lookback = entry.recurrence === "daily" ? 0 : entry.recurrence === "weekly" ? 6 : 62;
    const earliest = Math.max(firstSupportedDay, lastPossible - lookback * dayMinutes);
    const prior = occurrences(
      entry,
      timestamp(earliest).slice(0, 10),
      timestamp(lastPossible).slice(0, 10),
    ).at(-1);
    if (prior) reserve(prior, entry.duration);
  }

  const busy = [];
  let active = 0;
  let began = 0;
  for (let minute = 0; minute <= span; minute++) {
    const next = active + changes[minute];
    if (!active && next) began = minute;
    if (active && !next) {
      const end = lastDay === "9999-12-31" && minute === span ? lastDay + "T24:00" : timestamp(first + minute);
      busy.push({ start: timestamp(first + began), end });
    }
    active = next;
  }
  if (busy.length > 100) throw new RequestError("Too many busy periods to summarize. Try a shorter time range.");
  return day === lastDay ? { day, busy } : { startDay: day, endDay: lastDay, busy };
}

export function searchTool(area: Area): Tool {
  const calendar =
    area === "calendar_entries"
      ? "For calendar availability use a YYYY-MM-DD date from the prompt, or today, tomorrow, or yesterday in Manila."
      : "";
  return {
    name: "search_workspace",
    description: `Search ${areas[area]} using one literal phrase from the current prompt. ${calendar}
      Ask a clarifying question if no suitable phrase is present.`,
    parameters: {
      type: "object",
      additionalProperties: false,
      required: ["query"],
      properties: { query: { type: "string" } },
    },
  };
}

export async function findContext(db: D1Database, area: Area, prompt: string, call: Call, now = manilaNow()) {
  const args = call.arguments;
  if (
    call.name !== "search_workspace" ||
    !args ||
    typeof args !== "object" ||
    Object.keys(args).length !== 1 ||
    !("query" in args) ||
    typeof args.query !== "string" ||
    !args.query.trim() ||
    args.query.length > 160
  ) {
    throw new RequestError("Specify a search phrase.");
  }
  const query = args.query.trim();
  if (area === "calendar_entries") {
    const day = requestedDay(query, prompt, now);
    if (day) return calendarAvailability(db, day);
  }
  if (query.length < 2 || !prompt.toLowerCase().includes(query.toLowerCase())) {
    throw new RequestError("Include the exact phrase to search for in your message.");
  }
  const matches = await search(db, area, query);
  const records = await resolve(db, matches.slice(0, 10), "search");
  return {
    query,
    more: matches.length > 10,
    matches: records.map((record) => {
      const { row } = record;
      const projected = providerRecord(record, "search");
      if (typeof row.body !== "string") return projected;
      const index = Math.max(0, row.body.toLowerCase().indexOf(query.toLowerCase()));
      return {
        ...projected,
        body: undefined,
        excerpt: row.body.slice(Math.max(0, index - 400), index + 800),
      };
    }),
  };
}
