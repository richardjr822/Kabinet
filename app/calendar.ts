export type CalendarEntry = {
  id: string;
  kind: "event" | "session";
  title: string;
  task_id: string | null;
  /** Asia/Manila local time in YYYY-MM-DDTHH:mm format. */
  starts_at: string;
  duration: number;
  recurrence: "none" | "daily" | "weekly" | "monthly";
  /** Inclusive Asia/Manila date in YYYY-MM-DD format. */
  until_date: string | null;
  revision: number;
};

export type CalendarMove = {
  id: string;
  entry_id: string;
  previous_start: string;
  new_start: string;
  /** Entry revision immediately after the move. */
  entry_revision: number;
};

const datePattern = /^\d{4}-\d{2}-\d{2}$/;
const startPattern = /^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d$/;
const dayInMilliseconds = 86_400_000;

export function isCalendarDate(value: unknown): value is string {
  if (typeof value !== "string" || !datePattern.test(value) || value.startsWith("0000")) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

export function isCalendarStart(value: unknown): value is string {
  return typeof value === "string" && value.length === 16 && startPattern.test(value) &&
    isCalendarDate(value.slice(0, 10));
}

function monthIndex(date: string): number {
  return Number(date.slice(0, 4)) * 12 + Number(date.slice(5, 7)) - 1;
}

export function occurrences(
  entry: Pick<CalendarEntry, "starts_at" | "until_date" | "recurrence">,
  from: string, to: string, limit = Infinity,
): string[] {
  if (!isCalendarStart(entry.starts_at) || !isCalendarDate(from) || !isCalendarDate(to)) return [];

  const startDate = entry.starts_at.slice(0, 10);
  const rangeStart = from > startDate ? from : startDate;
  const until = entry.until_date;
  if (until !== null && !isCalendarDate(until)) return [];
  const rangeEnd = until !== null && until < to ? until : to;
  if (rangeStart > rangeEnd || limit <= 0) return [];

  if (entry.recurrence === "none") return startDate >= from ? [entry.starts_at] : [];

  const starts: string[] = [];
  const time = entry.starts_at.slice(10);
  if (entry.recurrence === "monthly") {
    const day = startDate.slice(8, 10);
    const endMonth = monthIndex(rangeEnd);
    for (let month = monthIndex(rangeStart); month <= endMonth && starts.length < limit; month++) {
      const year = String(Math.floor(month / 12)).padStart(4, "0");
      const monthOfYear = String(month % 12 + 1).padStart(2, "0");
      const date = `${year}-${monthOfYear}-${day}`;
      if (date >= rangeStart && date <= rangeEnd && isCalendarDate(date)) starts.push(date + time);
    }
    return starts;
  }

  // UTC midnights provide a date count while the stored Manila clock time stays fixed.
  const anchor = Date.parse(`${startDate}T00:00:00Z`);
  const first = Date.parse(`${rangeStart}T00:00:00Z`);
  const end = Date.parse(`${rangeEnd}T00:00:00Z`);
  const interval = (entry.recurrence === "weekly" ? 7 : 1) * dayInMilliseconds;
  const offset = Math.ceil((first - anchor) / interval) * interval;
  for (let day = anchor + offset; day <= end && starts.length < limit; day += interval) {
    starts.push(new Date(day).toISOString().slice(0, 10) + time);
  }
  return starts;
}

const manilaFormatter = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Asia/Manila",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

export function manilaNow(date = new Date()): string {
  const { year, month, day, hour, minute } = Object.fromEntries(
    manilaFormatter.formatToParts(date).map(({ type, value }) => [type, value]),
  );
  return `${year.padStart(4, "0")}-${month}-${day}T${hour}:${minute}`;
}
