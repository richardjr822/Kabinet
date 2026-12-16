import { isCalendarDate } from "./calendar";

export const journalLength = 30_000;
export const journalSearchLength = 150;
export const journalPageSize = 20;
export const journalSearchWindowLimit = 200;
export const habitNameLength = 100;

export type Habit = {
  id: string;
  history_revision: number;
  name: string;
  weekly_goal: number;
  started_on: string;
  prompt_time: string | null;
  revision: number;
};

export type HabitDay = { day: string; completed: 0 | 1; revision: number };
export type HabitProgress = Habit & {
  today: HabitDay;
  thisWeek: number;
  currentStreak: number;
  bestStreak: number;
};

export type JournalEntry = { day: string; body: string; revision: number };
export type JournalSettings = { prompt_time: string | null; revision: number };
export type JournalDays = { days: string[]; more: boolean };

export function shiftDay(day: string, offset: number) {
  const date = new Date(`${day}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + offset);
  const shifted = date.toISOString().slice(0, 10);
  return isCalendarDate(shifted) ? shifted : null;
}

export function shiftMonth(month: string, offset: number) {
  const date = new Date(`${month}-01T00:00:00Z`);
  date.setUTCMonth(date.getUTCMonth() + offset);
  const first = date.toISOString().slice(0, 10);
  return isCalendarDate(first) ? first.slice(0, 7) : null;
}

export function daysInMonth(month: string) {
  const end = new Date(`${month}-01T00:00:00Z`);
  end.setUTCMonth(end.getUTCMonth() + 1, 0);
  return end.getUTCDate();
}
