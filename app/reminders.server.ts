import { write } from "./form.server";
import { isCalendarStart, manilaNow, occurrences, type CalendarEntry } from "./calendar";
import { nextSubscriptionPayment, type SubscriptionRecurrence } from "./finances";
import { readInteger } from "./form.server";
import { isPersonalReminderFeature, reminderFeatures, type Alert, type ReminderFeature, type ReminderSetting } from "./reminders";

type ScheduledSource = Omit<CalendarEntry, "kind" | "recurrence">;
export type ReminderSource = CalendarEntry
  | (ScheduledSource & { kind: "task"; recurrence: "none" })
  | (ScheduledSource & { kind: "habit" | "journal"; recurrence: "daily" })
  | (ScheduledSource & { kind: "subscription"; recurrence: SubscriptionRecurrence });
type Completion = { feature: "habit" | "journal"; source_id: string; day: string };
type ReminderActionResult = { saved: true } | { error: string; status: number };

const saved = { saved: true } as const;
const timePattern = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
const inAppHistoryMinutes = 24 * 60;
const inAppLimit = 30;

function isFeature(value: unknown): value is ReminderFeature {
  return reminderFeatures.some((feature) => feature === value);
}

export function shiftReminderTime(local: string, minutes: number): string {
  // UTC arithmetic shifts the Manila wall-clock fields without using the worker's time zone.
  const shifted = new Date(Date.parse(`${local}:00Z`) + minutes * 60_000).toISOString();
  if (shifted.startsWith("+")) return "9999-12-31T23:59";
  if (shifted.startsWith("0000") || shifted.startsWith("-")) return "0001-01-01T00:00";
  return shifted.slice(0, 16);
}

function occurrenceStarts(source: ReminderSource, from: string, to: string): string[] {
  if (from > to) return [];
  if (source.recurrence === "none") {
    return isCalendarStart(source.starts_at) && source.starts_at >= from && source.starts_at <= to
      ? [source.starts_at] : [];
  }
  const fromDay = from.slice(0, 10);
  const toDay = to.slice(0, 10);
  let starts: string[];
  if (source.kind === "subscription") {
    if (!isCalendarStart(source.starts_at)) return [];
    const schedule = { starts_on: source.starts_at.slice(0, 10), recurrence: source.recurrence };
    const time = source.starts_at.slice(10);
    starts = [];
    let day = nextSubscriptionPayment(schedule, fromDay);
    while (day && day <= toDay) {
      starts.push(day + time);
      if (day === toDay) break;
      day = nextSubscriptionPayment(schedule, shiftReminderTime(day + "T00:00", 1440).slice(0, 10));
    }
  } else {
    starts = occurrences(source, fromDay, toDay);
  }
  return starts.filter((start) => start >= from && start <= to);
}

export function hasReminderOccurrence(source: ReminderSource, start: string): boolean {
  return occurrenceStarts(source, start, start).length > 0;
}

export function makeReminderAlert(source: ReminderSource, startsAt: string): Alert {
  return {
    id: JSON.stringify([source.kind, source.id, startsAt]),
    title: source.title,
    starts_at: startsAt,
    feature: source.kind,
    read_at: null,
  };
}

export async function findReminderOccurrences(
  db: D1Database, settings: ReminderSetting[], from: string, clock: string,
): Promise<{ source: ReminderSource; setting: ReminderSetting; startsAt: string }[]> {
  if (!settings.length) return [];
  const byFeature = new Map(settings.map((setting) => [setting.feature, {
    setting, horizon: shiftReminderTime(clock, setting.lead_minutes),
  }]));
  const to = shiftReminderTime(clock, Math.max(...settings.map((setting) => setting.lead_minutes)));
  const features = JSON.stringify(settings.map((setting) => setting.feature));
  const sourceQuery = db.prepare(
    `SELECT * FROM workspace_reminder_sources WHERE recurrence = 'none' AND starts_at BETWEEN ? AND ?
       AND kind IN (SELECT value FROM json_each(?))
     UNION ALL
     SELECT * FROM workspace_reminder_sources WHERE recurrence <> 'none' AND starts_at <= ?
       AND coalesce(until_date, '9999-12-31') >= ? AND kind IN (SELECT value FROM json_each(?))`,
  ).bind(from, to, features, to, from.slice(0, 10), features);
  const completionQuery = db.prepare(
    `SELECT feature, source_id, day FROM workspace_reminder_completions WHERE day BETWEEN ? AND ?
       AND feature IN (SELECT value FROM json_each(?))`,
  ).bind(from.slice(0, 10), to.slice(0, 10), features);
  const [sources, completions] = await Promise.all([
    sourceQuery.all<ReminderSource>(),
    byFeature.has("habit") || byFeature.has("journal") ? completionQuery.all<Completion>() : null,
  ]);
  const completed = new Set(completions?.results.map(({ feature, source_id, day }) =>
    JSON.stringify([feature, source_id, day])));

  return sources.results.flatMap((source) => {
    const config = byFeature.get(source.kind);
    if (!config) return [];
    const { setting, horizon } = config;
    return occurrenceStarts(source, from, horizon)
      .filter((startsAt) => !completed.has(JSON.stringify([source.kind, source.id, startsAt.slice(0, 10)])))
      .map((startsAt) => ({ source, setting, startsAt }));
  });
}

export async function loadReminders(db: D1Database, requestedPage: number | null = 1) {
  const { results: settings } = await db.prepare("SELECT * FROM workspace_reminder_settings ORDER BY feature")
    .all<ReminderSetting>();
  const clock = manilaNow();
  const from = shiftReminderTime(clock, -inAppHistoryMinutes);
  const today = clock.slice(0, 10);
  const due = await findReminderOccurrences(db, settings.filter((setting) => setting.in_app), from, clock);
  const inbox = due
    .filter(({ source, startsAt }) => (source.kind !== "habit" && source.kind !== "journal") || startsAt.slice(0, 10) >= today)
    .map(({ source, startsAt }) => makeReminderAlert(source, startsAt));
  // The navigation badge needs the same occurrence IDs, but no ordering or read timestamps.
  if (requestedPage === null) {
    const read = inbox.length ? await db.prepare(
      "SELECT count(*) n FROM reminder_reads WHERE alert_id IN (SELECT value FROM json_each(?))",
    ).bind(JSON.stringify(inbox.map(alert => alert.id))).first<number>("n") : 0;
    return { settings, alerts: [], unread: inbox.length - (read ?? 0), page: 1, pages: 1 };
  }
  inbox.sort((a, b) => {
      const past = a.starts_at < clock;
      if (past !== (b.starts_at < clock)) return past ? 1 : -1;
      const order = a.starts_at.localeCompare(b.starts_at);
      return (past ? -order : order) || a.id.localeCompare(b.id);
    });
  const pages = Math.max(1, Math.ceil(inbox.length / inAppLimit));
  const page = Number.isSafeInteger(requestedPage) && requestedPage > 0 ? Math.min(requestedPage, pages) : 1;
  const alerts = inbox.slice((page - 1) * inAppLimit, page * inAppLimit);
  let unread = inbox.length;
  if (inbox.length) {
    const { results } = await db.prepare(
      "SELECT alert_id, read_at FROM reminder_reads WHERE alert_id IN (SELECT value FROM json_each(?))",
    ).bind(JSON.stringify(inbox.map((alert) => alert.id))).all<{ alert_id: string; read_at: string }>();
    unread -= results.length;
    const reads = new Map(results.map((row) => [row.alert_id, row.read_at]));
    for (const alert of alerts) alert.read_at = reads.get(alert.id) ?? null;
  }
  return { settings, alerts, unread, page, pages };
}

async function saveSettings(db: D1Database, form: FormData): Promise<ReminderActionResult> {
  const feature = form.get("feature");
  const flags = [form.get("in_app"), form.get("push"), form.get("email")];
  if (!isFeature(feature) || !flags.every((value) => value === "0" || value === "1")) {
    return { error: "Choose a reminder type and valid delivery channels.", status: 400 };
  }
  const lead = form.get("lead_minutes");
  if (typeof lead !== "string" || !/^\d{1,5}$/.test(lead) || Number(lead) < 1 || Number(lead) > 10080) {
    return { error: "Enter a lead time between 1 and 10080 whole minutes.", status: 400 };
  }
  const start = form.get("quiet_start");
  const end = form.get("quiet_end");
  if (typeof start !== "string" || typeof end !== "string" ||
      ((start !== "" || end !== "") && (!timePattern.test(start) || !timePattern.test(end)))) {
    return { error: "Enter both quiet times in HH:mm format or clear both times.", status: 400 };
  }
  const revision = readInteger(form.get("revision"));
  if (revision === null) {
    return { error: "Refresh the workspace to get the current reminder settings.", status: 400 };
  }

  const table = isPersonalReminderFeature(feature) ? "personal_reminder_settings" : "reminder_settings";
  const changed = await write(form, db.prepare(
    `UPDATE ${table} SET in_app = ?, push = ?, email = ?, lead_minutes = ?,
       quiet_start = ?, quiet_end = ?, revision = revision + 1 WHERE feature = ? AND revision = ?`,
  ).bind(...flags.map(Number), Number(lead), start || null, end || null, feature, revision));
  return changed ? saved : { error: "These reminder settings have changed. Refresh and try again.", status: 409 };
}

async function markRead(db: D1Database, value: FormDataEntryValue | null): Promise<ReminderActionResult> {
  const invalid = { error: "Choose a valid alert.", status: 400 };
  if (typeof value !== "string" || value.length > 1024) return invalid;
  let id: unknown;
  try {
    id = JSON.parse(value);
  } catch {
    return invalid;
  }
  if (!Array.isArray(id) || id.length !== 3 || JSON.stringify(id) !== value) return invalid;
  const [feature, sourceId, startsAt] = id;
  if (!isFeature(feature) || typeof sourceId !== "string" || !sourceId || !isCalendarStart(startsAt)) return invalid;
  const source = await db.prepare(
    `SELECT * FROM workspace_reminder_sources AS source WHERE kind = ? AND id = ?
       AND NOT EXISTS (SELECT 1 FROM workspace_reminder_completions
                       WHERE feature = source.kind AND source_id = source.id AND day = ?)`,
  ).bind(feature, sourceId, startsAt.slice(0, 10)).first<ReminderSource>();
  // A move or completion since the page was loaded can make the alert disappear.
  if (source && hasReminderOccurrence(source, startsAt)) {
    await db.prepare("INSERT INTO reminder_reads (alert_id, read_at) VALUES (?, ?) ON CONFLICT DO NOTHING")
      .bind(value, new Date().toISOString()).run();
  }
  return saved;
}

export function pushEndpoint(value: unknown): string | null {
  if (typeof value !== "string" || value.length > 2048 || /[^\x21-\x7e]|[\\#]/.test(value) ||
      !/^https:\/\/[a-z0-9.-]+(?::443)?\//i.test(value)) return null;
  try {
    const url = new URL(value);
    const host = url.hostname;
    const knownHost = host === "fcm.googleapis.com" || host === "updates.push.services.mozilla.com" ||
      host.endsWith(".push.apple.com") || host.endsWith(".notify.windows.com");
    return knownHost && url.pathname !== "/" ? url.href : null;
  } catch {
    return null;
  }
}

function decodePushKey(value: unknown, length: number): Uint8Array<ArrayBuffer> | null {
  if (typeof value !== "string" || value.length !== Math.ceil(length * 8 / 6) || !/^[\w-]+$/.test(value)) return null;
  const bytes = atob(value.replace(/-/g, "+").replace(/_/g, "/"));
  const canonical = btoa(bytes).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  return canonical === value ? Uint8Array.from(bytes, (byte) => byte.charCodeAt(0)) : null;
}

async function subscribe(db: D1Database, form: FormData): Promise<ReminderActionResult> {
  const endpoint = pushEndpoint(form.get("endpoint"));
  const p256dh = form.get("p256dh");
  const auth = form.get("auth");
  const publicKey = decodePushKey(p256dh, 65);
  const invalid = { error: "This browser supplied an invalid push subscription.", status: 400 };
  if (!endpoint || !publicKey || publicKey[0] !== 4 || !decodePushKey(auth, 16)) return invalid;
  try {
    await crypto.subtle.importKey("raw", publicKey, { name: "ECDH", namedCurve: "P-256" }, false, []);
  } catch {
    return invalid;
  }
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(endpoint));
  const id = Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, "0")).join("");
  await db.prepare(
    `INSERT INTO reminder_push_devices (id, endpoint, p256dh, auth, version) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET p256dh = excluded.p256dh, auth = excluded.auth, version = excluded.version
     WHERE p256dh <> excluded.p256dh OR auth <> excluded.auth`,
  ).bind(id, endpoint, p256dh, auth, crypto.randomUUID()).run();
  return saved;
}

export async function reminderAction(db: D1Database, form: FormData): Promise<ReminderActionResult> {
  try {
    switch (form.get("intent")) {
      case "reminder-settings":
        return await saveSettings(db, form);
      case "reminder-read":
        return await markRead(db, form.get("id"));
      case "reminder-subscribe":
        return await subscribe(db, form);
      case "reminder-unsubscribe": {
        const endpoint = pushEndpoint(form.get("endpoint"));
        if (!endpoint) return { error: "Choose a valid push subscription.", status: 400 };
        await db.prepare("DELETE FROM reminder_push_devices WHERE endpoint = ?").bind(endpoint).run();
        return saved;
      }
      default:
        return { error: "Unknown reminder action.", status: 400 };
    }
  } catch {
    return { error: "The reminder change could not be saved. Try again.", status: 503 };
  }
}
