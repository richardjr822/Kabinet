import { isCalendarDate } from "./calendar";

export const maxFinanceNameLength = 120;
export const maxCategoryNameLength = 80;
export const maxFinanceAmount = 99_999_999_999;

export type FinanceKind = "income" | "expense";
export type SubscriptionRecurrence = "weekly" | "monthly" | "yearly";
export type SubscriptionSchedule = { starts_on: string; recurrence: SubscriptionRecurrence };

export type FinanceCategory = {
  id: string;
  kind: FinanceKind;
  name: string;
  revision: number;
};

export type FinanceTransaction = {
  id: string;
  kind: FinanceKind;
  name: string;
  amount_minor: number;
  category_id: string | null;
  posted_on: string;
  revision: number;
};

export type FinanceBudget = {
  id: string;
  month: string;
  category_id: string;
  amount_minor: number;
  revision: number;
};

export type FinanceSubscription = SubscriptionSchedule & {
  id: string;
  name: string;
  amount_minor: number;
  category_id: string | null;
  reminder_time: string | null;
  revision: number;
};

const pesoFormatter = new Intl.NumberFormat("en-PH", { style: "currency", currency: "PHP" });
const monthFormatter = new Intl.DateTimeFormat("en-PH", { month: "long", year: "numeric", timeZone: "UTC" });
const dateFormatter = new Intl.DateTimeFormat("en-PH", { month: "short", day: "numeric", timeZone: "UTC" });
const fullDateFormatter = new Intl.DateTimeFormat("en-PH", { dateStyle: "medium", timeZone: "UTC" });
const dayMilliseconds = 86_400_000;

export function parseFinanceAmount(value: unknown): number | null {
  if (typeof value !== "string" || !/^\d{1,9}(?:\.\d{1,2})?$/.test(value) || /\s/.test(value)) return null;
  const [pesos, cents = ""] = value.split(".");
  const amount = Number(pesos) * 100 + Number(cents.padEnd(2, "0"));
  return amount > 0 && amount <= maxFinanceAmount ? amount : null;
}

export function amountInputValue(minor: number): string {
  const integer = BigInt(minor);
  const magnitude = integer < 0n ? -integer : integer;
  return `${integer < 0n ? "-" : ""}${magnitude / 100n}.${String(magnitude % 100n).padStart(2, "0")}`;
}

export function formatMoney(minor: number): string {
  const [pesos, cents] = amountInputValue(minor).split(".");
  return pesoFormatter.formatToParts(Number(pesos))
    .map(({ type, value }) => type === "fraction" ? cents : value).join("");
}

export function isFinanceMonth(value: unknown): value is string {
  return typeof value === "string" && value.length === 7 && isCalendarDate(`${value}-01`);
}

function monthIndex(date: string) {
  return Number(date.slice(0, 4)) * 12 + Number(date.slice(5, 7)) - 1;
}

function monthAt(index: number) {
  if (index < 12 || index >= 120_000) return null;
  return `${String(Math.floor(index / 12)).padStart(4, "0")}-${String(index % 12 + 1).padStart(2, "0")}`;
}

export function shiftFinanceMonth(month: string, offset: number): string | null {
  return monthAt(monthIndex(month) + offset);
}

export function financeMonthEnd(month: string): string {
  const date = new Date(`${month}-01T00:00:00Z`);
  date.setUTCMonth(date.getUTCMonth() + 1, 0);
  return `${month}-${date.getUTCDate()}`;
}

export function formatFinanceMonth(month: string): string {
  return monthFormatter.format(new Date(`${month}-01T00:00:00Z`));
}

export function formatFinanceDate(date: string, includeYear = false): string {
  return (includeYear ? fullDateFormatter : dateFormatter).format(new Date(`${date}T00:00:00Z`));
}

export function nextSubscriptionPayment(subscription: SubscriptionSchedule, onOrAfter: string): string | null {
  const { starts_on: start, recurrence } = subscription;
  if (!isCalendarDate(start) || !isCalendarDate(onOrAfter)) return null;
  if (recurrence !== "weekly" && recurrence !== "monthly" && recurrence !== "yearly") return null;
  if (onOrAfter <= start) return start;

  if (recurrence === "weekly") {
    const anchor = Date.parse(`${start}T00:00:00Z`);
    const target = Date.parse(`${onOrAfter}T00:00:00Z`);
    const interval = 7 * dayMilliseconds;
    const payment = new Date(anchor + Math.ceil((target - anchor) / interval) * interval).toISOString().slice(0, 10);
    return isCalendarDate(payment) ? payment : null;
  }

  const anchor = monthIndex(start);
  const interval = recurrence === "monthly" ? 1 : 12;
  const target = monthIndex(onOrAfter);
  const paymentMonth = anchor + Math.floor((target - anchor) / interval) * interval;
  const originalDay = Number(start.slice(8));
  function paymentAt(index: number) {
    const month = monthAt(index);
    if (month === null) return null;
    const day = Math.min(originalDay, Number(financeMonthEnd(month).slice(8)));
    return `${month}-${String(day).padStart(2, "0")}`;
  }

  const payment = paymentAt(paymentMonth);
  return payment && payment >= onOrAfter ? payment : paymentAt(paymentMonth + interval);
}
