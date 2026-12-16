import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";
import { build } from "esbuild";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import { unstable_splitSqlQuery } from "wrangler";

const migrationDir = new URL("../migrations/", import.meta.url);
const taskId = "00000000-0000-4000-8000-000000000001";
const sessionId = "00000000-0000-4000-8000-000000000002";
const eventId = "00000000-0000-4000-8000-000000000003";
const otherEventId = "00000000-0000-4000-8000-000000000004";
const eveningEventId = "00000000-0000-4000-8000-000000000005";
const habitId = "00000000-0000-4000-8000-000000000006";
const monthlyId = "00000000-0000-4000-8000-000000000007";
const weeklyId = "00000000-0000-4000-8000-000000000008";
const yearlyId = "00000000-0000-4000-8000-000000000009";
const manila = (local) => new Date(`${local}:00+08:00`);

let actions;
let migrations;

before(async () => {
  const { outputFiles: [bundle] } = await build({
    stdin: {
      contents: `
        export { calendarAction, loadCalendar } from './app/calendar.server.ts';
        export { financeAction } from './app/finances.server.ts';
        export { planningAction, loadPlanning } from './app/planning.server.ts';
        export { reminderAction, loadReminders } from './app/reminders.server.ts';
        export { routineAction } from './app/routines.server.ts';
        export { dispatchReminders, deliverReminder } from './workers/reminders.ts';
        export { reminderProviders } from './workers/providers.ts';
      `,
      resolveDir: fileURLToPath(new URL("../", import.meta.url)),
    },
    bundle: true,
    format: "esm",
    platform: "node",
    write: false,
  });
  actions = await import(`data:text/javascript;base64,${Buffer.from(bundle.contents).toString("base64")}`);

  const files = (await readdir(migrationDir)).filter((name) => name.endsWith(".sql")).sort();
  migrations = await Promise.all(files.map(async (name) => ({
    name, statements: unstable_splitSqlQuery(await readFile(new URL(name, migrationDir), "utf8")),
  })));
});

function form(fields) {
  const data = new FormData();
  for (const [key, value] of Object.entries(fields)) data.set(key, String(value));
  return data;
}

async function fixture(t, beforePersonalMigration) {
  const mf = new Miniflare(convertV4MiniflareOptions({
    modules: true,
    script: "export default { fetch() { return new Response() } }",
    d1Databases: ["DB"],
  }));
  t.after(() => mf.dispose());
  const db = await mf.getD1Database("DB");
  for (const { name, statements } of migrations) {
    if (name === "0011_personal_reminders.sql" && beforePersonalMigration) await beforePersonalMigration(db);
    await db.batch(statements.map((sql) => db.prepare(sql)));
  }
  // The inbox loader reads the current time directly.
  t.mock.timers.enable({ apis: ["Date"], now: manila("2026-12-14T00:00") });

  const jobs = [];
  let scheduledAt;
  function enqueue(body, delaySeconds = 0) {
    jobs.push({ body: structuredClone(body), availableAt: +scheduledAt + delaySeconds * 1_000 });
  }
  const batchSizes = [];
  const queue = {
    async send(body, options) {
      enqueue(body, options?.delaySeconds);
    },
    async sendBatch(messages, options) {
      batchSizes.push(messages.length);
      for (const message of messages) enqueue(message.body, message.delaySeconds ?? options?.delaySeconds);
    },
  };
  const deliveries = [];
  const send = async (channel, alert) => {
    deliveries.push([channel, alert.title]);
    return "sent";
  };

  return {
    db,
    batchSizes,
    deliveries,
    async settings(feature, overrides = {}) {
      const result = await actions.reminderAction(db, form({
        intent: "reminder-settings", feature, in_app: 0, email: 1, push: 0,
        lead_minutes: 15, quiet_start: "", quiet_end: "", revision: 0, ...overrides,
      }));
      assert.deepEqual(result, { saved: true });
    },
    async createEntry(overrides) {
      const result = await actions.calendarAction(db, form({
        intent: "calendar-create", id: eventId, kind: "event", title: "Check-in",
        starts_at: "2026-12-14T10:00", duration: 30, recurrence: "none",
        task_id: "", until_date: "", ...overrides,
      }));
      assert.deepEqual(result, { saved: true });
    },
    cron(local) {
      scheduledAt = manila(local);
      t.mock.timers.setTime(+scheduledAt);
      return actions.dispatchReminders(db, queue, scheduledAt);
    },
    takeReady(local) {
      const ready = jobs.filter(({ availableAt }) => availableAt <= +manila(local));
      for (const job of ready) jobs.splice(jobs.indexOf(job), 1);
      return ready.map(({ body }) => body);
    },
    deliver(job, local, provider = send) {
      const now = manila(local);
      t.mock.timers.setTime(+now);
      return actions.deliverReminder(db, job, async (channel, alert, device, claim) =>
        await claim() ? provider(channel, alert, device) : "canceled", now);
    },
    async tick(local) {
      await this.cron(local);
      for (const job of this.takeReady(local)) await this.deliver(job, local);
    },
    async alertStarts() {
      return (await actions.loadReminders(db)).alerts.map((alert) => alert.starts_at).sort();
    },
  };
}

test("a one-minute window reaches more than one batch without leasing a target twice", async (t) => {
  const reminders = await fixture(t);
  await reminders.settings("task", { lead_minutes: 1 });
  await reminders.db.prepare(`WITH RECURSIVE ids(n) AS (VALUES (1) UNION ALL SELECT n+1 FROM ids WHERE n<51)
    INSERT INTO tasks (id,title,deadline) SELECT 'bulk-'||n,'Due '||n,'2026-12-14T10:00' FROM ids`).run();
  await reminders.cron("2026-12-14T09:59");
  await reminders.cron("2026-12-14T09:59");
  const jobs = reminders.takeReady("2026-12-14T09:59");
  assert.equal(jobs.length, 51);
  assert.equal(new Set(jobs.map((job) => job.token)).size, 51);
});

test("a burst reserves at most 400 targets per tick and reaches the remaining live targets next minute", async (t) => {
  const reminders = await fixture(t);
  await reminders.settings("task");
  await reminders.db.prepare(`WITH RECURSIVE ids(n) AS (VALUES (1) UNION ALL SELECT n+1 FROM ids WHERE n<407)
    INSERT INTO tasks (id,title,deadline) SELECT 'bulk-'||n,'Due '||n,'2026-12-14T10:00' FROM ids`).run();

  await reminders.cron("2026-12-14T09:45");
  const first = reminders.takeReady("2026-12-14T09:45");
  assert.equal(first.length, 400);
  assert.deepEqual(reminders.batchSizes, Array(8).fill(50));

  await reminders.cron("2026-12-14T09:46");
  const remaining = reminders.takeReady("2026-12-14T09:46");
  assert.equal(remaining.length, 7);
  assert.equal(new Set([...first, ...remaining].map((job) => job.token)).size, 407);
  for (const job of remaining) await reminders.deliver(job, "2026-12-14T09:46");
  assert.equal(reminders.deliveries.length, 7);

  await reminders.cron("2026-12-14T09:47");
  assert.deepEqual(reminders.takeReady("2026-12-14T09:47"), []);
});

test("a one-minute window survives ambiguous queue acceptance with a single provider handoff", async (t) => {
  const reminders = await fixture(t);
  await reminders.settings("event", { lead_minutes: 1 });
  await reminders.createEntry();

  const accepted = [];
  const queue = {
    async sendBatch(messages) {
      accepted.push(messages.map(({ body }) => structuredClone(body)));
      if (accepted.length === 1) throw new Error("Queue response was lost");
    },
  };
  const minute = "2026-12-14T09:59";
  await actions.dispatchReminders(reminders.db, queue, manila(minute));
  assert.equal(accepted.length, 2);
  assert.equal(accepted[0].length, 1);
  assert.deepEqual(accepted[1], accepted[0]);

  await Promise.all(accepted.flat().map((job) => reminders.deliver(job, minute)));
  assert.deepEqual(reminders.deliveries, [["email", "Check-in"]]);
});

test("two failed queue publications leave the next tick to recover the original lease", async (t) => {
  const reminders = await fixture(t);
  const { db } = reminders;
  await reminders.settings("event");
  await reminders.createEntry();
  await reminders.createEntry({ id: otherEventId });

  const now = manila("2026-12-14T09:45");
  const consumerNow = new Date(+now + 17_000);
  const failure = new Error("Queue publication failed");
  let originalJobs;
  const queue = { sendBatch: t.mock.fn(async (messages) => {
    const jobs = messages.map(({ body }) => body);
    if (!originalJobs) {
      originalJobs = jobs;
      await assert.rejects(actions.deliverReminder(db, jobs[0], async (_channel, _alert, _device, claim) =>
        await claim() ? "retry" : "canceled", consumerNow), /temporarily/);
    } else {
      assert.deepEqual(jobs, originalJobs);
    }
    throw failure;
  }) };
  await assert.rejects(actions.dispatchReminders(db, queue, now), failure);
  assert.equal(queue.sendBatch.mock.callCount(), 2);

  const { results } = await db.prepare("SELECT token, enqueue_after FROM reminder_deliveries ORDER BY source_id").all();
  assert.deepEqual(results, [
    { token: originalJobs[0].token, enqueue_after: +consumerNow + 5 * 60_000 },
    { token: originalJobs[1].token, enqueue_after: +manila("2026-12-14T09:46") },
  ]);
  await reminders.cron("2026-12-14T09:46");
  const recovered = reminders.takeReady("2026-12-14T09:46");
  assert.equal(recovered.length, 1);
  assert.notEqual(recovered[0].token, originalJobs[1].token);
  await reminders.deliver(originalJobs[1], "2026-12-14T09:46");
  await reminders.deliver(recovered[0], "2026-12-14T09:46");
  assert.deepEqual(reminders.deliveries, [["email", "Check-in"]]);
});

test("missing delivery configuration before handoff leaves a retryable job", async (t) => {
  const reminders = await fixture(t);
  await reminders.settings("event");
  await reminders.createEntry();
  await reminders.cron("2026-12-14T09:45");
  const [job] = reminders.takeReady("2026-12-14T09:45");
  await assert.rejects(actions.deliverReminder(reminders.db, job, actions.reminderProviders({}, false).send), /temporarily/);
  await reminders.deliver(job, "2026-12-14T09:46");
  await reminders.deliver(job, "2026-12-14T09:47");
  assert.deepEqual(reminders.deliveries, [["email", "Check-in"]]);
});

test("cron and Queue deliver while the workspace is closed and suppress duplicate sends after a retry", async (t) => {
  const reminders = await fixture(t);
  await reminders.settings("event");
  await reminders.createEntry();

  await reminders.tick("2026-12-14T09:44");
  assert.deepEqual(reminders.deliveries, []);
  await reminders.cron("2026-12-14T09:45");
  const jobs = reminders.takeReady("2026-12-14T09:45");
  assert.equal(jobs.length, 1);
  const [job] = jobs;

  const retry = t.mock.fn(async () => "retry");
  await assert.rejects(reminders.deliver(job, "2026-12-14T09:45", retry));
  assert.equal(retry.mock.callCount(), 1);
  await Promise.all([
    reminders.deliver(job, "2026-12-14T09:46"),
    reminders.deliver(job, "2026-12-14T09:46"),
  ]);
  await reminders.tick("2026-12-14T09:47");
  assert.deepEqual(reminders.deliveries, [["email", "Check-in"]]);
});

async function addPushDevice(db, endpoint = "https://fcm.googleapis.com/fcm/send/personal-test-device") {
  const { publicKey } = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
  assert.deepEqual(await actions.reminderAction(db, form({
    intent: "reminder-subscribe", endpoint,
    p256dh: Buffer.from(await crypto.subtle.exportKey("raw", publicKey)).toString("base64url"),
    auth: Buffer.alloc(16).toString("base64url"),
  })), { saved: true });
}

test("steady-state push dispatch stays below 3,200 D1 rows read per minute for 200 daily habits", async (t) => {
  const { db, settings } = await fixture(t);
  await addPushDevice(db);
  await settings("habit", { email: 0, push: 1, lead_minutes: 10080 });
  await db.prepare(`WITH RECURSIVE ids(n) AS (VALUES (1) UNION ALL SELECT n+1 FROM ids WHERE n<200)
    INSERT INTO habits (id, name, weekly_goal, started_on, prompt_time, created_at)
    SELECT 'habit-'||n, 'Habit '||n, 7, '2026-12-01', '10:00', 0 FROM ids`).run();
  await db.prepare(`WITH RECURSIVE days(day) AS (VALUES ('2026-12-14')
    UNION ALL SELECT date(day, '+1 day') FROM days WHERE day<'2026-12-20')
    INSERT INTO reminder_deliveries (feature, source_id, starts_at, channel, device_id, token, state, enqueue_after)
    SELECT 'habit', habit.id, days.day||'T10:00', 'push', device.id, lower(hex(randomblob(16))), 'sent', 0
    FROM habits AS habit CROSS JOIN days CROSS JOIN reminder_push_devices AS device`).run();

  let rowsRead = 0;
  const measuredDb = {
    prepare(sql) {
      return { bind: (...params) => ({
        async all() {
          const result = await db.prepare(sql).bind(...params).all();
          rowsRead += result.meta.rows_read;
          return result;
        },
      }) };
    },
  };
  const queue = { sendBatch: t.mock.fn() };
  await actions.dispatchReminders(measuredDb, queue, manila("2026-12-14T09:59"), { email: false, push: true });
  assert.equal(queue.sendBatch.mock.callCount(), 0);
  assert.ok(rowsRead > 0 && rowsRead < 3200, `Measured ${rowsRead} D1 rows read`);
  t.diagnostic(`D1 rows read per tick: ${rowsRead}`);
});

test("invalid VAPID preparation leaves a personal reminder retryable and allows a same-day time edit", async (t) => {
  const reminders = await fixture(t);
  const { db } = reminders;
  const endpoint = "https://fcm.googleapis.com/fcm/send/local-vapid-test";
  await addPushDevice(db, endpoint);
  await reminders.settings("journal", { email: 0, push: 1 });
  async function savePrompt(time, revision) {
    assert.deepEqual(await actions.routineAction(db, form({
      intent: "routine-journal-prompt", prompt_time: time, revision,
    })), { saved: true });
  }
  await savePrompt("10:00", 0);

  const vapid = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign"]);
  const { d } = await crypto.subtle.exportKey("jwk", vapid.privateKey);
  const config = { VAPID_PRIVATE_KEY: d, VAPID_SUBJECT: "mailto:owner@example.com" };
  const invalidPoint = Buffer.alloc(65);
  invalidPoint[0] = 4;
  const invalid = actions.reminderProviders({ ...config, VAPID_PUBLIC_KEY: invalidPoint.toString("base64url") }, true);
  assert.ok(invalid.pushPublicKey);
  const publicKey = Buffer.from(await crypto.subtle.exportKey("raw", vapid.publicKey)).toString("base64url");
  const valid = actions.reminderProviders({ ...config, VAPID_PUBLIC_KEY: publicKey }, true);

  const fetch = globalThis.fetch;
  const handoff = t.mock.fn(() => new Response(null, { status: 201 }));
  t.mock.method(globalThis, "fetch", (input, init) => input === endpoint ? handoff() : fetch(input, init));
  const state = (job) => db.prepare("SELECT state FROM reminder_deliveries WHERE token = ?").bind(job.token).first("state");

  await reminders.cron("2026-12-14T09:45");
  const [original] = reminders.takeReady("2026-12-14T09:45");
  assert.ok(original);
  await assert.rejects(actions.deliverReminder(db, original, invalid.send), /temporarily/);
  assert.equal(await state(original), "queued");
  assert.equal(handoff.mock.callCount(), 0);

  await savePrompt("10:05", 1);
  await reminders.cron("2026-12-14T09:50");
  const [moved] = reminders.takeReady("2026-12-14T09:50");
  assert.ok(moved);
  await actions.deliverReminder(db, original, valid.send);
  assert.equal(await state(original), null);
  await assert.rejects(actions.deliverReminder(db, moved, invalid.send), /temporarily/);
  assert.equal(await state(moved), "queued");
  assert.equal(handoff.mock.callCount(), 0);

  await actions.deliverReminder(db, moved, valid.send);
  await actions.deliverReminder(db, moved, valid.send);
  assert.equal(await state(moved), "sent");
  assert.equal(handoff.mock.callCount(), 1);
});

test("personal reminder migration keeps legacy settings, sources, reads and delivery records available", async (t) => {
  const { db } = await fixture(t, async (db) => {
    await db.batch([
      db.prepare("UPDATE reminder_settings SET lead_minutes = 30, revision = 2 WHERE feature = 'task'"),
      db.prepare("INSERT INTO reminder_reads (alert_id, read_at) VALUES ('legacy-alert', '2026-12-13T16:00:00Z')"),
      db.prepare(`INSERT INTO reminder_deliveries
        (feature, source_id, starts_at, channel, device_id, token, state, enqueue_after)
        VALUES ('task', ?, '2026-12-14T10:00', 'email', '', 'legacy-token', 'sent', 0)`).bind(taskId),
    ]);
    assert.equal((await actions.planningAction(db, form({
      intent: "create", id: taskId, title: "Existing task", deadline: "2026-12-14T10:00",
    }))).saved, true);
  });
  const { settings } = await actions.loadReminders(db);
  assert.deepEqual(settings.map(({ feature }) => feature), ["event", "habit", "journal", "session", "subscription", "task"]);
  assert.deepEqual(await db.prepare("SELECT feature, lead_minutes, revision FROM reminder_settings WHERE feature = 'task'").first(),
    { feature: "task", lead_minutes: 30, revision: 2 });
  assert.equal(await db.prepare("SELECT title FROM reminder_sources WHERE id = ?").bind(taskId).first("title"), "Existing task");
  assert.equal(await db.prepare("SELECT alert_id FROM reminder_reads").first("alert_id"), "legacy-alert");
  assert.equal(await db.prepare("SELECT state FROM reminder_deliveries WHERE token = 'legacy-token'").first("state"), "sent");
  assert.equal(await db.prepare("SELECT COUNT(*) AS count FROM reminder_settings").first("count"), 3);
});

test("daily habit and journal reminders suppress completed dates on retries and at handoff", async (t) => {
  const reminders = await fixture(t);
  const { db } = reminders;
  await addPushDevice(db);
  await reminders.settings("habit", { in_app: 1, email: 0, push: 1 });
  await reminders.settings("journal", { in_app: 1, email: 0, push: 1 });
  assert.deepEqual(await actions.routineAction(db, form({
    intent: "routine-habit-create", id: habitId, name: "Private habit", weekly_goal: 4, prompt_time: "10:00",
  })), { saved: true });
  assert.deepEqual(await actions.routineAction(db, form({
    intent: "routine-journal-prompt", prompt_time: "10:00", revision: 0,
  })), { saved: true });

  await reminders.tick("2026-12-14T09:44");
  assert.deepEqual(reminders.deliveries, []);
  await reminders.cron("2026-12-14T09:45");
  const jobs = reminders.takeReady("2026-12-14T09:45");
  assert.equal(jobs.length, 2);
  const [habit, journal] = (await db.prepare("SELECT token FROM reminder_deliveries ORDER BY feature").all()).results;
  const { alerts } = await actions.loadReminders(db);
  assert.deepEqual(alerts.map(({ feature, title }) => [feature, title]),
    [["habit", "Private habit"], ["journal", "Write in your journal"]]);
  assert.deepEqual(await actions.reminderAction(db, form({ intent: "reminder-read", id: alerts[0].id })), { saved: true });
  assert.ok((await actions.loadReminders(db)).alerts[0].read_at);
  const badge = await actions.loadReminders(db, null);
  assert.equal(badge.unread, (await actions.loadReminders(db)).unread);
  assert.deepEqual(badge.alerts, []);

  const retry = t.mock.fn(async (_channel, alert) => {
    assert.equal(alert.title, "Kabinet reminder");
    return "retry";
  });
  await assert.rejects(reminders.deliver(habit, "2026-12-14T09:45", retry), /temporarily/);
  assert.equal(retry.mock.callCount(), 1);
  assert.deepEqual(await actions.routineAction(db, form({
    intent: "routine-habit-checkin", id: habitId, day: "2026-12-14", completed: 1, revision: 0,
  })), { saved: true });
  await reminders.deliver(habit, "2026-12-14T09:46");

  const send = t.mock.fn(async () => "sent");
  await assert.rejects(actions.deliverReminder(db, journal, async (channel, alert, device, claim) => {
    assert.deepEqual(await actions.routineAction(db, form({
      intent: "routine-journal-save", day: "2026-12-14", body: "Private journal text", revision: 0,
    })), { saved: true, revision: 1 });
    return await claim() ? send(channel, alert, device) : "canceled";
  }), /changed before provider handoff/);
  assert.equal(send.mock.callCount(), 0);
  await reminders.deliver(journal, "2026-12-14T09:47");
  assert.deepEqual(await reminders.alertStarts(), []);
  assert.deepEqual(reminders.deliveries, []);

  await reminders.tick("2026-12-15T09:45");
  await reminders.tick("2026-12-15T09:46");
  assert.deepEqual(reminders.deliveries, [["push", "Kabinet reminder"], ["push", "Kabinet reminder"]]);
  assert.deepEqual(await reminders.alertStarts(), ["2026-12-15T10:00", "2026-12-15T10:00"]);
});

test("subscriptions follow weekly and clamped monthly and yearly dates without duplicate push after a time change", async (t) => {
  const reminders = await fixture(t);
  const { db } = reminders;
  await addPushDevice(db);
  await reminders.settings("subscription", { in_app: 1, email: 0, push: 1, quiet_start: "22:00", quiet_end: "09:50" });
  async function saveSubscription(id, startsOn, recurrence, edits = {}) {
    assert.deepEqual(await actions.financeAction(db, form({
      intent: "finance-save-subscription", id, name: `Private ${recurrence} subscription`, amount: "123.45",
      category_id: "", starts_on: startsOn, recurrence, reminder_time: "10:00", ...edits,
    })), { saved: true });
  }
  await saveSubscription(monthlyId, "2026-01-31", "monthly");
  await saveSubscription(weeklyId, "2026-02-21", "weekly");
  await saveSubscription(yearlyId, "2024-02-29", "yearly");

  await reminders.tick("2026-02-27T09:50");
  assert.deepEqual(await reminders.alertStarts(), []);
  await reminders.tick("2026-02-28T09:44");
  assert.deepEqual(await reminders.alertStarts(), []);
  await reminders.tick("2026-02-28T09:45");
  assert.deepEqual(reminders.deliveries, []);
  assert.deepEqual((await actions.loadReminders(db)).alerts.map(({ starts_at, title }) => [starts_at, title]), [
    ["2026-02-28T10:00", "Private monthly subscription"],
    ["2026-02-28T10:00", "Private weekly subscription"],
    ["2026-02-28T10:00", "Private yearly subscription"],
  ]);
  await reminders.cron("2026-02-28T09:50");
  const jobs = reminders.takeReady("2026-02-28T09:50");
  assert.equal(jobs.length, 3);
  await saveSubscription(monthlyId, "2026-01-31", "monthly", { revision: 0, reminder_time: "10:20" });
  for (const job of jobs) await reminders.deliver(job, "2026-02-28T09:50");
  assert.equal(reminders.deliveries.length, 2);
  await reminders.tick("2026-02-28T10:05");
  await reminders.deliver(jobs[0], "2026-02-28T10:06");
  await saveSubscription(monthlyId, "2026-01-31", "monthly", { revision: 1, reminder_time: "10:30" });
  await reminders.tick("2026-02-28T10:15");
  assert.deepEqual(reminders.deliveries, Array.from({ length: 3 }, () => ["push", "Kabinet reminder"]));
  await reminders.tick("2026-03-31T10:15");
  assert.equal(reminders.deliveries.length, 4);
});

test("the service worker hides personal details on the lock screen", async () => {
  const script = await readFile(new URL("../public/push.js", import.meta.url), "utf8");
  const listeners = new Map();
  const notifications = [];
  runInNewContext(script, {
    URL, TextEncoder, crypto, Date,
    self: {
      location: { origin: "https://example.com" },
      addEventListener: (name, handler) => listeners.set(name, handler),
      registration: {
        getNotifications: async () => [],
        showNotification: async (title, { body }) => notifications.push([title, body]),
      },
    },
  });
  const startsAt = new Date(Date.now() + 9 * 60 * 60 * 1000).toISOString().slice(0, 16);
  for (const feature of ["habit", "journal", "subscription"]) {
    let presented;
    listeners.get("push")({
      data: { json: () => ({
        id: feature, feature, title: "Private habit, writing or payment details", starts_at: startsAt, read_at: null,
      }) },
      waitUntil: (pending) => { presented = pending; },
    });
    assert.ok(presented);
    await presented;
  }
  assert.deepEqual(notifications, Array.from({ length: 3 }, () => ["Kabinet reminder", "Open Kabinet to view your reminder."]));
});

test("a queued reminder respects changed settings and an uncertain handoff is never replayed", async (t) => {
  const reminders = await fixture(t);
  await reminders.settings("event");
  await reminders.createEntry();
  await reminders.cron("2026-12-14T09:45");
  const [early] = reminders.takeReady("2026-12-14T09:45");
  assert.ok(early);
  await reminders.settings("event", { revision: 1, lead_minutes: 8 });
  await reminders.deliver(early, "2026-12-14T09:46");
  await reminders.cron("2026-12-14T09:52");
  const [due] = reminders.takeReady("2026-12-14T09:52");
  const provider = t.mock.fn(async () => "unknown");
  await reminders.deliver(due, "2026-12-14T09:52", provider);
  assert.equal(provider.mock.callCount(), 1);
  await reminders.deliver(due, "2026-12-14T09:53");
  await reminders.tick("2026-12-14T09:59");
  assert.deepEqual(reminders.deliveries, []);
});

test("a Queue job that crosses the occurrence start expires without calling a provider again", async (t) => {
  const reminders = await fixture(t);
  await reminders.settings("event");
  await reminders.createEntry();
  await reminders.cron("2026-12-14T09:45");
  const jobs = reminders.takeReady("2026-12-14T09:45");
  assert.equal(jobs.length, 1);
  const [job] = jobs;

  const retry = t.mock.fn(async () => "retry");
  await assert.rejects(reminders.deliver(job, "2026-12-14T09:59", retry));
  assert.equal(retry.mock.callCount(), 1);
  await reminders.deliver(job, "2026-12-14T10:00");
  await reminders.tick("2026-12-14T10:02");
  assert.deepEqual(reminders.deliveries, []);
});

test("moving and undoing a session replaces pending jobs and preserves the linked task deadline", async (t) => {
  const reminders = await fixture(t);
  const { db } = reminders;
  const deadline = "2026-12-14T10:02";
  assert.equal((await actions.planningAction(db, form({
    intent: "create", id: taskId, title: "File report", deadline,
  }))).saved, true);
  await reminders.createEntry({ id: sessionId, kind: "session", task_id: taskId, title: "Work on report" });
  await reminders.settings("session");
  await reminders.settings("task", { lead_minutes: 10 });

  await reminders.cron("2026-12-14T09:45");
  const original = reminders.takeReady("2026-12-14T09:45");
  assert.equal(original.length, 1);
  assert.deepEqual(await actions.calendarAction(db, form({
    intent: "calendar-move", id: sessionId, revision: 0, starts_at: "2026-12-14T10:05",
  })), { saved: true });
  await reminders.deliver(original[0], "2026-12-14T09:46");
  await reminders.tick("2026-12-14T09:49");
  assert.deepEqual(reminders.deliveries, []);
  assert.equal((await actions.loadPlanning(db)).tasks[0].deadline, deadline);

  await reminders.cron("2026-12-14T09:50");
  const moved = reminders.takeReady("2026-12-14T09:50");
  assert.equal(moved.length, 1);
  const { moves: [move] } = await actions.loadCalendar(db);
  assert.deepEqual(await actions.calendarAction(db, form({
    intent: "calendar-undo", id: sessionId, revision: move.entry_revision, move_id: move.id,
  })), { saved: true });
  await reminders.deliver(moved[0], "2026-12-14T09:51");
  assert.deepEqual(reminders.deliveries, []);
  assert.equal((await actions.loadPlanning(db)).tasks[0].deadline, deadline);

  await reminders.tick("2026-12-14T09:51");
  assert.deepEqual(reminders.deliveries, [["email", "Work on report"]]);
  await reminders.tick("2026-12-14T09:52");
  assert.deepEqual(reminders.deliveries, [["email", "Work on report"], ["email", "File report"]]);
});

test("a move during push encryption blocks the old handoff and sends for the new start", async (t) => {
  const reminders = await fixture(t);
  const { db } = reminders;
  assert.equal((await actions.planningAction(db, form({
    intent: "create", id: taskId, title: "File report", deadline: "2026-12-14T10:30",
  }))).saved, true);
  await reminders.createEntry({ id: sessionId, kind: "session", task_id: taskId });
  await reminders.settings("session", { email: 0, push: 1 });

  const curve = { namedCurve: "P-256" };
  const receiver = await crypto.subtle.generateKey({ name: "ECDH", ...curve }, true, ["deriveBits"]);
  const encodedPoint = async (key) => Buffer.from(await crypto.subtle.exportKey("raw", key)).toString("base64url");
  const endpoint = "https://fcm.googleapis.com/fcm/send/test-device";
  assert.deepEqual(await actions.reminderAction(db, form({
    intent: "reminder-subscribe", endpoint, p256dh: await encodedPoint(receiver.publicKey),
    auth: Buffer.alloc(16).toString("base64url"),
  })), { saved: true });
  const vapid = await crypto.subtle.generateKey({ name: "ECDSA", ...curve }, true, ["sign"]);
  const { d } = await crypto.subtle.exportKey("jwk", vapid.privateKey);
  const { send } = actions.reminderProviders({
    VAPID_PUBLIC_KEY: await encodedPoint(vapid.publicKey), VAPID_PRIVATE_KEY: d,
    VAPID_SUBJECT: "mailto:owner@example.com",
  }, true);

  const fetch = globalThis.fetch;
  const handoff = t.mock.fn(() => new Response(null, { status: 201 }));
  t.mock.method(globalThis, "fetch", (input, init) => input === endpoint ? handoff() : fetch(input, init));
  const encrypt = crypto.subtle.encrypt.bind(crypto.subtle);
  const move = t.mock.fn(() => actions.calendarAction(db, form({
    intent: "calendar-move", id: sessionId, revision: 0, starts_at: "2026-12-14T10:05",
  })));
  const encryption = t.mock.method(crypto.subtle, "encrypt", async (...args) => {
    await move();
    return encrypt(...args);
  });

  await reminders.cron("2026-12-14T09:45");
  const [original] = reminders.takeReady("2026-12-14T09:45");
  await assert.rejects(actions.deliverReminder(db, original, send), /changed before provider handoff/);
  assert.deepEqual(await move.mock.calls[0].result, { saved: true });
  assert.equal(handoff.mock.callCount(), 0);
  encryption.mock.restore();
  await actions.deliverReminder(db, original, send);
  assert.equal(await db.prepare("SELECT 1 FROM reminder_deliveries WHERE token = ?").bind(original.token).first(), null);

  await reminders.cron("2026-12-14T09:50");
  const [moved] = reminders.takeReady("2026-12-14T09:50");
  assert.ok(moved);
  await actions.deliverReminder(db, moved, send);
  await actions.deliverReminder(db, moved, send);
  assert.equal(handoff.mock.callCount(), 1);
});

test("overnight Manila quiet hours retain in-app alerts and release only live email and push reminders", async (t) => {
  const reminders = await fixture(t);
  const { publicKey } = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
  assert.deepEqual(await actions.reminderAction(reminders.db, form({
    intent: "reminder-subscribe", endpoint: "https://fcm.googleapis.com/fcm/send/test-device",
    p256dh: Buffer.from(await crypto.subtle.exportKey("raw", publicKey)).toString("base64url"),
    auth: Buffer.alloc(16).toString("base64url"),
  })), { saved: true });
  await reminders.settings("event", { in_app: 1, push: 1, quiet_start: "22:00", quiet_end: "07:00" });
  await reminders.createEntry({ id: eveningEventId, title: "Evening check-in", starts_at: "2026-12-13T22:10" });
  await reminders.createEntry({ title: "Early check-in", starts_at: "2026-12-14T06:55" });
  await reminders.createEntry({ id: otherEventId, title: "Morning check-in", starts_at: "2026-12-14T07:05" });

  await reminders.cron("2026-12-13T21:59");
  const queuedBeforeQuiet = reminders.takeReady("2026-12-13T21:59");
  assert.equal(queuedBeforeQuiet.length, 2);
  for (const job of queuedBeforeQuiet) await reminders.deliver(job, "2026-12-13T22:00");
  assert.deepEqual(reminders.deliveries, []);
  assert.deepEqual(await reminders.alertStarts(), ["2026-12-13T22:10"]);

  await reminders.tick("2026-12-14T06:50");
  assert.deepEqual(reminders.deliveries, []);
  assert.deepEqual(await reminders.alertStarts(), ["2026-12-13T22:10", "2026-12-14T06:55", "2026-12-14T07:05"]);
  await reminders.tick("2026-12-14T06:59");
  assert.deepEqual(reminders.deliveries, []);
  await reminders.tick("2026-12-14T07:00");
  assert.deepEqual(reminders.deliveries.toSorted(), [["email", "Morning check-in"], ["push", "Morning check-in"]]);
});

test("each recurring occurrence gets one in-app alert and one email through the repeat end date", async (t) => {
  const reminders = await fixture(t);
  await reminders.settings("event", { in_app: 1 });
  await reminders.createEntry({ recurrence: "daily", until_date: "2026-12-15" });

  await reminders.tick("2026-12-14T09:45");
  await reminders.tick("2026-12-14T09:46");
  assert.deepEqual(reminders.deliveries, [["email", "Check-in"]]);
  assert.deepEqual(await reminders.alertStarts(), ["2026-12-14T10:00"]);
  await reminders.tick("2026-12-15T09:44");
  assert.equal(reminders.deliveries.length, 1);
  await reminders.tick("2026-12-15T09:45");
  assert.equal(reminders.deliveries.length, 2);
  await reminders.tick("2026-12-15T09:46");
  assert.deepEqual(await reminders.alertStarts(), ["2026-12-14T10:00", "2026-12-15T10:00"]);
  await reminders.tick("2026-12-16T09:45");
  assert.deepEqual(reminders.deliveries, [["email", "Check-in"], ["email", "Check-in"]]);
});
