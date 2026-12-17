import type { CalendarProposal, Target, Turn } from "../app/assistant";
import { isCalendarDate } from "../app/calendar";
import { calendarAgenda } from "../app/calendar.server";
import { RequestError } from "./assistant-error";
import type { Call } from "./assistant-provider";
import { calendarAvailability } from "./assistant-search";

const days = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"];
const weekday = /^(?:mon(?:day)?|tue(?:s|sday)?|wed(?:nesday)?|thu(?:r|rs|rsday)?|fri(?:day)?|sat(?:urday)?|sun(?:day)?)\.?$/i;

const dayMs = 86_400_000;
function weekStart(today: Date, offset: number) {
  return today.getTime() + (offset * 7 - (today.getUTCDay() + 6) % 7) * dayMs;
}

const defaultAgendaPeriod = "this week";
const dayOffsets = new Map([["today", 0], ["tomorrow", 1], ["yesterday", -1]]);
const weekOffsets = new Map([["this week", 0], ["next week", 1], ["last week", -1]]);
const periodPattern = [...dayOffsets.keys(), ...weekOffsets.keys(), "\\d{4}-\\d{2}-\\d{2}"].join("|");
const wholePeriod = new RegExp("^(" + periodPattern + ")$", "i");
const periodsInMessage = new RegExp("\\b(" + periodPattern + ")\\b", "gi");
const periodAtEnd = new RegExp(" (?:for |on )?(" + periodPattern + ")$");
const followupPeriod = new RegExp("^(?:(?:what|how) about |and )?(" + periodPattern + ")$");

// Match whole read requests so planning, edits and questions about specific items
// still follow the selected assistant action.
function agendaRequest(prompt: string) {
  const text = prompt.toLowerCase().trim().replace(/’/g, "'").replace(/\s+/g, " ")
    .replace(/[?!.]+$/, "").replace(/^(?:(?:can|could|would) you )?(?:please )?/, "");
  const followup = followupPeriod.exec(text);
  if (followup || /^(?:(?:check|show(?: me)?|look)(?: it)? again|refresh(?: it| again)?)$/.test(text))
    return { period: followup?.[1], followup: true };
  const message = text.replace(/ again$/, "");
  const period = periodAtEnd.exec(message);
  const question = (period ? message.slice(0, period.index) : message).replace(/ again$/, "");
  const lookup = /^(?:check|refresh|show(?: me)?|list|read|tell me|what(?:'s| is| are)(?: on| in)?|what do i have on) (?:my |the )?(?:schedule|agenda|calendar|appointments|events)(?: like)?$/;
  const overview = /^what does my (?:schedule|calendar|agenda) look like$/;
  const dated = /^(?:what do i have(?: scheduled| going on)?|what(?:'s| is) scheduled|my (?:schedule|agenda|calendar))$/;
  if (lookup.test(question) || overview.test(question) || (period && dated.test(question)))
    return { period: period?.[1], followup: false };
  return null;
}

function directAgendaPeriod(prompt: string, now: string, turns: Turn[]) {
  const request = agendaRequest(prompt);
  if (!request) return null;
  if (request.period && !request.followup) return request.period;
  let hasAgendaContext = false;
  for (let index = turns.length - 1; index >= 0; index--) {
    const turn = turns[index];
    // Only consecutive turns answered by the local agenda count as context.
    const previous = turn.provider === "Pip" ? agendaRequest(turn.prompt) : null;
    if (!previous || (previous.period && !agendaRange(previous.period, now))) break;
    hasAgendaContext = true;
    const period = request.period ?? previous.period;
    if (period) return period;
  }
  return !request.followup || hasAgendaContext ? defaultAgendaPeriod : null;
}

const dateLabel = new Intl.DateTimeFormat("en-US", { timeZone: "UTC", month: "short", day: "numeric", year: "numeric" });
const dayLabel = new Intl.DateTimeFormat("en-US", { timeZone: "UTC", weekday: "short", month: "short", day: "numeric" });
const timeLabel = new Intl.DateTimeFormat("en-US", { timeZone: "UTC", hour: "numeric", minute: "2-digit" });
const day = (value: number) => new Date(value).toISOString().slice(0, 10);
const lastMinute = Date.parse("9999-12-31T23:59Z");

function timeRange(at: number, duration: number) {
  const until = at + duration * 60_000;
  const start = timeLabel.format(at);
  if (until > lastMinute) return start;
  const nextDay = day(until) !== day(at) ? " (" + dayLabel.format(until) + ")" : "";
  return start + " – " + timeLabel.format(until) + nextDay;
}

function agendaRange(period: string, now: string) {
  if (isCalendarDate(period)) return { start: period, end: period };
  const week = weekOffsets.get(period);
  const offset = dayOffsets.get(period) ?? week;
  if (offset === undefined) return null;
  // UTC midnight here represents a date on the Manila calendar.
  const today = new Date(now.slice(0, 10) + "T00:00Z");
  const first = week === undefined ? today.getTime() + offset * dayMs : weekStart(today, week);
  const start = day(first);
  const end = day(first + (week === undefined ? 0 : 6 * dayMs));
  return isCalendarDate(start) && isCalendarDate(end) ? { start, end } : null;
}

export async function directAgendaReply(db: D1Database, prompt: string, now: string, turns: Turn[], refs?: Target[]) {
  const period = directAgendaPeriod(prompt, now, turns);
  return period ? agendaReply(db, period, now, refs) : null;
}

// A routed lookup can ask about multiple periods. Resolve them once from the
// current message, without letting a provider choose dates or disclose titles for availability.
export async function calendarLookup(db: D1Database, prompt: string, now: string, query: string) {
  const busyOnly = /\b(free|busy|availability|available)\b/i.test(prompt);
  if (!busyOnly && query && !wholePeriod.test(query)) return null;
  const periods = [...new Set(prompt.toLowerCase().match(periodsInMessage))];
  if (periods.length > 5) throw new RequestError("Please name up to five calendar periods.");
  if (busyOnly) {
    if (!periods.length) throw new RequestError("Include the date or week to check availability.");
    const results = await Promise.all(periods.map(period => {
      const range = agendaRange(period, now);
      if (!range) throw new RequestError("Please use a valid calendar date in YYYY-MM-DD format.");
      return calendarAvailability(db, range.start, range.end);
    }));
    return { availability: results.length === 1 ? results[0] : results };
  }
  if (!periods.length) periods.push(defaultAgendaPeriod);
  const replies = await Promise.all(periods.map(period => agendaReply(db, period, now)));
  return { agenda: replies.join("\n\n") };
}

async function agendaReply(db: D1Database, period: string, now: string, refs?: Target[]) {
  const range = agendaRange(period, now);
  if (!range) return "Please use a valid calendar date in YYYY-MM-DD format.";
  const { start, end } = range;
  const limit = 50;
  const items = await calendarAgenda(db, start + "T00:00", end, limit + 1);
  const lines = [dateLabel.formatRange(Date.parse(start + "T00:00Z"), Date.parse(end + "T00:00Z")) + " · Manila time"];
  if (!items.length) lines.push("Nothing scheduled on your calendar.");
  let lastDay = "";
  for (const item of items.slice(0, limit)) {
    refs?.push({ area:item.kind === "deadline" ? "tasks" : "calendar_entries", id:item.id, revision:item.revision, label:item.title });
    const date = item.start.slice(0, 10);
    const at = Date.parse(item.start + "Z");
    if (date !== lastDay) lines.push("", dayLabel.format(at));
    lastDay = date;
    const time = item.kind === "deadline" ? timeLabel.format(at) + " deadline" : timeRange(at, item.duration);
    lines.push(time + " · " + item.title + (item.kind === "session" ? " (work session)" : ""));
  }
  if (items.length > limit) lines.push("", "Showing the first " + limit + " items. Open Calendar for the full list.");
  return lines.join("\n");
}

function dayNumbers(value: string) {
  const result: number[] = [];
  for (const group of value.split(/\s*(?:,|&|\band\b)\s*/i)) {
    const bounds = group.split(/\s*(?:[-–—]|\bto\b|\bthrough\b)\s*/i);
    if (bounds.length > 2 || !bounds.every(day => weekday.test(day))) return [];
    const [first, last = first] = bounds.map(day => days.indexOf(day.slice(0, 3).toLowerCase()));
    if (last < first) return null;
    for (let day = first; day <= last; day++) result.push(day);
  }
  return result;
}

function minutes(clock: string) {
  const match = /^(1[0-2]|0?[1-9])(?::([0-5]\d))?\s*([ap])\.?m\.?$/i.exec(clock.trim());
  if (!match) return null;
  return (Number(match[1]) % 12 + (match[3].toLowerCase() === "p" ? 12 : 0)) * 60 + Number(match[2] ?? 0);
}

// Only accept a complete list with a shared, explicit time range. Never apply a
// subset of a partially understood request. Manila calendar weeks start Monday.
export function weeklySchedule(prompt: string, now: string): CalendarProposal[] | null {
  const lines = prompt.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  const header = /^(?:please\s+)?(?:add|put|schedule)\s+(?:(?:these|this|the following)\s+)?(?:events?\s+)?(?:to|on|in)\s+(?:my\s+)?calendar\s+(this|next)\s+week[.:!]?$/i.exec(lines.shift() ?? "");
  if (!header || lines.length < 2 || lines.length > 8 || lines.some(line => line.length > 300)) return null;
  const times = lines.pop()!.replace(/^(?:from|at)\s+/i, "").replace(/\s+(?:for\s+)?(?:both|all|each)\.?$/i, "")
    .split(/\s*(?:[-–—]|\bto\b)\s*/i);
  if (times.length !== 2) return null;
  const [start, end] = times.map(minutes);
  if (start === null || end === null || start === end) return null;
  const duration = (end - start + 1440) % 1440;
  const time = new Date(start * 60000).toISOString().slice(11, 16);
  const today = new Date(now.slice(0, 10) + "T00:00:00Z");
  const monday = weekStart(today, header[1].toLowerCase() === "next" ? 1 : 0);
  const events = new Map<number, CalendarProposal>();
  for (const line of lines) {
    // Try each separator so "Thu - Fri - Practice" consumes the full day range.
    const row = line.replace(/^[-*•]\s+/, "");
    let found = false;
    for (const separator of [...row.matchAll(/\s+[-–—]\s+|:\s+/g)].reverse()) {
      const dates = dayNumbers(row.slice(0, separator.index).trim());
      if (dates === null) return null;
      if (!dates.length) continue;
      const title = row.slice(separator.index + separator[0].length).trim();
      if (!title || title.length > 160 || title.includes("\0")) return null;
      for (const day of dates) {
        if (events.has(day)) return null;
        const date = new Date(monday + day * dayMs).toISOString().slice(0, 10);
        events.set(day, { title, starts_at: date + "T" + time, duration });
      }
      found = true;
      break;
    }
    if (!found) return null;
  }
  return [...events.values()].sort((a,b) => a.starts_at.localeCompare(b.starts_at));
}

export function calendarCall(schedule: CalendarProposal[]): Call {
  return {
    name: "change_records",
    arguments: {
      changes: schedule.map(({title, starts_at, duration}) => ({
        id: null, revision: null,
        fields: Object.entries({ kind: "event", title, starts_at, duration: String(duration) })
          .map(([name, value]) => ({name, value})),
      })),
    },
  };
}
