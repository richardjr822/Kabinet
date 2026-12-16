import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { build } from "esbuild";
import { convertV4MiniflareOptions, Miniflare } from "miniflare";
import { unstable_splitSqlQuery } from "wrangler";

const root = new URL("../", import.meta.url);
const { outputFiles: [bundle] } = await build({
  stdin: {
    contents: `
      export * from './app/planning.server.ts';
      export * from './app/calendar.server.ts';
      export * from './app/calendar.ts';
      export * from './app/focus.server.ts';
      export * from './app/dashboard.server.ts';
      export * from './app/dashboard.ts';
      export * from './app/finances.server.ts';
      export * from './app/reminders.server.ts';
      export * from './app/routines.server.ts';
      export * from './workers/assistant.ts';
    `,
    resolveDir: fileURLToPath(root),
  },
  bundle: true, format: "esm", platform: "node", write: false,
});
const api = await import(`data:text/javascript;base64,${Buffer.from(bundle.contents).toString("base64")}`);
const migrations = new URL("migrations/", root);
const files = (await readdir(migrations)).filter((name) => name.endsWith(".sql")).sort();

async function fixture(t, baseline = files.length) {
  const mf = new Miniflare(convertV4MiniflareOptions({
    modules: true,
    script: "export default { fetch() { return new Response() } }",
    d1Databases: ["DB"],
  }));
  t.after(() => mf.dispose());
  const [a, b] = await Promise.all([mf.getD1Database("DB"), mf.getD1Database("DB")]);
  const upgrade = async (from, to) => {
    for (const name of files.slice(from, to)) {
      const sql = unstable_splitSqlQuery(await readFile(new URL(name, migrations), "utf8"));
      await a.batch(sql.map((statement) => a.prepare(statement)));
    }
  };
  await upgrade(0, baseline);
  return { a, b, upgrade };
}

function action(handler, db, intent, fields) {
  const form = new FormData();
  form.set("intent", intent);
  for (const [name, value] of Object.entries(fields)) form.set(name, String(value));
  return api[handler](db, form);
}

async function assistant(db, body, adapter = async () => assert.fail("Unexpected adapter request")) {
  const request = new Request("https://synthetic.invalid/api/assistant", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  });
  const response = await api.assistantRequest(db, new Map([["Demo A", adapter]]), request);
  if (response.headers.get("Content-Type") === "application/x-ndjson") {
    return (await response.text()).trim().split("\n").map((line) => JSON.parse(line)).at(-1);
  }
  return response.json();
}

test("independent clients share project, milestone, task, calendar and focus state through retries", async (t) => {
  const { a, b } = await fixture(t);
  const project = randomUUID(), milestone = randomUUID(), task = randomUUID(), session = randomUUID();
  const deadline = "2030-01-01T17:00";
  const createTask = { id: task, title: "Draft", project_id: project, deadline, priority: "high" };
  assert.equal((await action("planningAction", a, "create-project", {
    id: project, name: "Portfolio", repository_url: "https://example.invalid/portfolio",
  })).saved, true);
  assert.equal((await action("planningAction", b, "create-milestone", {
    id: milestone, title: "Publish", project_id: project,
  })).saved, true);
  const duplicate = await Promise.all([a, b].map((db) => action("planningAction", db, "create", createTask)));
  assert.ok(duplicate.every(({ saved }) => saved));
  const planning = await api.loadPlanning(b);
  assert.deepEqual(planning.tasks.map(({ id, project_id, deadline: due, revision }) => [id, project_id, due, revision]),
    [[task, project, deadline, 0]]);
  assert.equal(planning.milestones[0].project_id, project);
  const edits = await Promise.all([a, b].map((db, index) => action("planningAction", db, "edit", {
    id: task, revision: 0, title: `Draft ${index}`,
  })));
  assert.deepEqual(edits.map((result) => result.status ?? 200).sort(), [200, 409]);
  const changeStatus = { id: task, revision: 1, status: "doing" };
  assert.equal((await action("planningAction", a, "status", changeStatus)).saved, true);
  assert.equal((await action("planningAction", b, "status", changeStatus)).saved, true);
  const currentTask = (await api.loadPlanning(b)).tasks[0];
  assert.equal(currentTask.in_progress, 1);
  assert.equal(currentTask.revision, 2);
  assert.equal((await action("planningAction", a, "toggle-milestone", { id: milestone, revision: 0 })).saved, true);
  assert.equal((await action("planningAction", b, "toggle-milestone", { id: milestone, revision: 0 })).status, 409);

  const start = "2030-01-01T10:00", moved = "2030-01-01T14:00";
  assert.equal((await action("calendarAction", b, "calendar-create", {
    id: session, kind: "session", title: "Writing", task_id: task, starts_at: start, duration: 60,
  })).saved, true);
  const settings = (await a.prepare("SELECT * FROM workspace_reminder_settings").all()).results;
  const dashboard = () => api.loadDashboard(b, api.defaultLayout, "2030-01-01T09:00", settings);
  let summary = await dashboard();
  assert.deepEqual(summary.agenda.map(({ kind, start }) => [kind, start]), [["session", start], ["deadline", deadline]]);
  assert.deepEqual(summary.projects.map(({ id, total, completed }) => [id, total, completed]), [[project, 1, 0]]);
  assert.equal(summary.tasks[0].id, task);
  assert.equal((await action("calendarAction", a, "calendar-move", { id: session, revision: 0, starts_at: moved })).saved, true);
  summary = await dashboard();
  assert.equal(summary.upcoming.find(({ feature }) => feature === "session").notifyAt, "2030-01-01T13:45");
  const [move] = (await api.loadCalendar(b)).moves;
  assert.equal((await action("calendarAction", b, "calendar-undo", { id: session, revision: 1, move_id: move.id })).saved, true);
  summary = await dashboard();
  assert.equal(summary.upcoming.find(({ feature }) => feature === "session").notifyAt, "2030-01-01T09:45");
  assert.equal(summary.tasks[0].deadline, deadline);

  t.mock.timers.enable({ apis: ["Date"], now: new Date("2029-12-31T16:00:00Z") });
  const focusId = randomUUID(), competingFocus = randomUUID();
  const [first, second] = await Promise.all([
    action("focusAction", a, "focus-start", { id: focusId, kind: "work", task_id: task }),
    action("focusAction", b, "focus-start", { id: competingFocus, kind: "stopwatch", task_id: task }),
  ]);
  assert.deepEqual([first, second].map((result) => result.status ?? 200).sort(), [200, 409]);
  const [active] = (await api.loadFocus(b)).sessions;
  assert.equal(active.task_id, task);
  assert.equal(active.task_title, currentTask.title);
  t.mock.timers.setTime(Date.parse("2029-12-31T16:01:00Z"));
  assert.equal((await action("focusAction", a, "focus-pause", { id: active.id, revision: 0 })).saved, true);
  assert.equal((await action("focusAction", b, "focus-end", { id: active.id, revision: 0 })).status, 409);
  assert.equal((await action("focusAction", b, "focus-end", { id: active.id, revision: 1 })).saved, true);
  assert.equal((await api.loadFocus(a)).sessions[0].task_id, task);
  assert.deepEqual((await dashboard()).focus, { count: 1, elapsed: 60000 });
  assert.equal((await action("planningAction", b, "complete", { id: task, revision: 2 })).saved, true);
  summary = await dashboard();
  assert.deepEqual(summary.tasks, []);
  assert.deepEqual(summary.agenda, []);
  assert.deepEqual(summary.upcoming, []);
  assert.equal(summary.projects[0].completed, 1);
  assert.equal((await api.loadPlanning(a)).tasks[0].deadline, deadline);
  await assert.rejects(a.prepare("DELETE FROM tasks WHERE id=?").bind(task).run(), /FOREIGN KEY/);
});

test("journal recreation returns its own committed generation even if another client edits immediately", async (t) => {
  const { a, b, upgrade } = await fixture(t, 12);
  const day = "2025-12-31";
  const write = (db, body, revision, generation = 0) => action("routineAction", db, "routine-journal-save", { day, body, revision, generation });
  await a.prepare("INSERT INTO journal_entries VALUES (?,'Phase 3 original',1,1)").bind(day).run();
  assert.deepEqual(await write(b, "Phase 3 edited", 1), { saved: true, revision: 2 });
  await upgrade(12, 13);
  assert.deepEqual(await a.prepare("SELECT body,revision FROM journal_entries WHERE day=?").bind(day).first(),
    { body: "Phase 3 edited", revision: 2 });
  await b.prepare("DELETE FROM journal_entries WHERE day=? AND revision=2").bind(day).run();

  assert.equal((await write(a, "Phase 3 original", 0)).status, 409);
  const blank = await api.loadRoutines(b, new URLSearchParams({ view: "journal", day }), day);
  assert.equal(blank.entry, null);
  assert.equal(blank.generation, 2);
  let interleaved = false;
  const delayed = new Proxy(a, {
    get(db, property) {
      if (property === "prepare") return (sql) => {
        const statement = db.prepare(sql);
        if (!sql.includes("INSERT INTO journal_entries")) return statement;
        return {
          bind(...args) {
            const bound = statement.bind(...args);
            return new Proxy(bound, {
              get(bound, method) {
                if (method !== "run") return Reflect.get(bound, method);
                return async () => {
                  const result = await bound.run();
                  interleaved = true;
                  assert.deepEqual(await write(b, "Other client edit", 3), { saved: true, revision: 4 });
                  return result;
                };
              },
            });
          },
        };
      };
      if (property === "batch") return async (statements) => {
        const results = await db.batch(statements);
        interleaved = true;
        assert.deepEqual(await write(b, "Other client edit", 3), { saved: true, revision: 4 });
        return results;
      };
      return Reflect.get(db, property);
    },
  });
  assert.deepEqual(await write(delayed, "Recreated entry", 0, blank.generation), { saved: true, revision: 3 });
  assert.equal(interleaved, true);
  assert.equal((await write(a, "Delayed pre-deletion draft", 2)).status, 409);
  assert.deepEqual(await a.prepare("SELECT body,revision FROM journal_entries WHERE day=?").bind(day).first(),
    { body: "Other client edit", revision: 4 });
});

test("concurrent retries consume one assistant receipt atomically with the task and turn", async (t) => {
  const { a, b } = await fixture(t);
  const request = { op: "send", area: "tasks", mode: "create", prompt: "Create one", providerRevision: 0 };
  assert.match((await assistant(a, request)).error, /Reload/);
  const command = { ...request, requestId: randomUUID() };
  const barrier = Promise.withResolvers();
  let arrivals = 0;
  const provider = async () => {
    if (++arrivals === 2) barrier.resolve();
    await barrier.promise;
    return { name: "change_records", arguments: { changes: [
      { id: null, revision: null, fields: [{ name: "title", value: "Only one" }] },
    ] } };
  };
  const replies = await Promise.all([assistant(a, command, provider), assistant(b, command, provider)]);
  assert.equal(replies.filter(r => r.done && r.receipt === command.requestId).length, 1);
  assert.equal(replies.filter(r => r.error).length, 1);
  for (const table of ["tasks", "assistant_commands", "assistant_turns", "assistant_changes", "retired_personal_ids"])
    assert.equal(await a.prepare("SELECT count(*) n FROM " + table).first("n"), 1);
});

function beforeCalendarWrite(db, interleave) {
  const writes = new WeakSet();
  return {
    prepare(sql) {
      const statement = db.prepare(sql);
      if (!/^\s*(?:INSERT INTO|UPDATE) calendar_entries\b/i.test(sql)) return statement;
      return {
        bind(...values) {
          const bound = statement.bind(...values);
          writes.add(bound);
          return bound;
        },
      };
    },
    async batch(statements) {
      if (statements.some((statement) => writes.has(statement))) await interleave();
      return db.batch(statements);
    },
  };
}

function sessionChange(mode, fields, targets, target) {
  return {
    request: {
      op: "send", requestId: randomUUID(), providerRevision: 0, area: "calendar_entries",
      mode, targets, prompt: `${mode} the writing session`,
    },
    provider: async () => ({
      name: "change_records",
      arguments: { changes: [{
        id: target?.id ?? null,
        revision: target?.revision ?? null,
        fields: Object.entries(fields).map(([name, value]) => ({ name, value })),
      }] },
    }),
  };
}

async function assertNoAssistantWrite(db, requestId) {
  for (const table of ["assistant_commands", "assistant_turns", "assistant_changes"]) {
    assert.equal(await db.prepare(`SELECT count(*) AS n FROM ${table}`).first("n"), 0);
  }
  assert.equal(await db.prepare("SELECT id FROM retired_personal_ids WHERE id=?").bind(requestId).first(), null);
}

test("Pip session creation rolls back when an overnight recurrence arrives before the write", async (t) => {
  const { a, b } = await fixture(t);
  const task = randomUUID(), event = randomUUID();
  const start = "2030-01-09T00:00";
  await a.prepare("INSERT INTO tasks(id,title) VALUES (?,'Draft')").bind(task).run();
  const { request, provider } = sessionChange("create", {
    kind: "session", title: "Writing", task_id: task, starts_at: start, duration: "60",
  }, [{ area: "tasks", id: task, revision: 0 }]);

  const racingClient = beforeCalendarWrite(a, async () => {
    assert.equal((await action("calendarAction", b, "calendar-create", {
      id: event, kind: "event", title: "Overnight", starts_at: "2030-01-01T23:30", duration: 60,
      recurrence: "weekly", until_date: "2030-01-29",
    })).saved, true);
  });
  assert.match((await assistant(racingClient, request, provider)).error, /Could not confirm/);
  await assertNoAssistantWrite(b, request.requestId);
  assert.deepEqual((await api.loadCalendar(b)).entries.map(({ id }) => id), [event]);
  assert.match((await assistant(a, request, provider)).error, /overlaps/);

  assert.equal((await action("calendarAction", b, "calendar-delete", { id: event, revision: 0 })).saved, true);
  assert.equal((await assistant(a, request, provider)).receipt, request.requestId);
  const [session] = (await api.loadCalendar(b)).entries;
  assert.deepEqual([session.title, session.task_id, session.starts_at, session.duration, session.revision],
    ["Writing", task, start, 60, 0]);
});

test("Pip session extension guards new occupancy and leaves title-only edits available", async (t) => {
  const { a, b } = await fixture(t);
  const task = randomUUID(), session = randomUUID(), event = randomUUID();
  const startsAt = "2030-01-09T10:00";
  await a.batch([
    a.prepare("INSERT INTO tasks(id,title) VALUES (?,'Draft')").bind(task),
    a.prepare(`INSERT INTO calendar_entries(id,kind,title,task_id,starts_at,duration,recurrence)
      VALUES (?,'session','Writing',?,?,30,'none')`).bind(session, task, startsAt),
  ]);
  const area = "calendar_entries";
  const target = { area, id: session, revision: 0 };
  const { request, provider } = sessionChange("edit", { duration: "60" }, [target], target);
  const readSession = () => b.prepare("SELECT title, starts_at, duration, revision FROM calendar_entries WHERE id=?")
    .bind(session).first();
  const addEvent = (id) => action("calendarAction", b, "calendar-create", {
    id, kind: "event", title: "Review", starts_at: "2030-01-09T10:30", duration: 30,
  });
  const racingClient = beforeCalendarWrite(a, async () => assert.equal((await addEvent(event)).saved, true));
  assert.match((await assistant(racingClient, request, provider)).error, /Could not confirm/);
  await assertNoAssistantWrite(b, request.requestId);
  assert.deepEqual(await readSession(), { title: "Writing", starts_at: startsAt, duration: 30, revision: 0 });
  assert.match((await assistant(a, request, provider)).error, /overlaps/);

  assert.equal((await action("calendarAction", b, "calendar-delete", { id: event, revision: 0 })).saved, true);
  assert.equal((await assistant(a, request, provider)).receipt, request.requestId);
  assert.deepEqual(await readSession(), { title: "Writing", starts_at: startsAt, duration: 60, revision: 1 });

  assert.equal((await addEvent(randomUUID())).saved, true);
  const current = { ...target, revision: 1 };
  const rename = sessionChange("edit", { title: "Revising" }, [current], current);
  assert.equal((await assistant(a, rename.request, rename.provider)).receipt, rename.request.requestId);
  assert.deepEqual(await readSession(), { title: "Revising", starts_at: startsAt, duration: 60, revision: 2 });
  const [command] = (await assistant(b, { op: "state" })).history;
  assert.equal((await assistant(a, { op: "undo", command: command.id, ids: [command.changes[0].id] })).saved, true);
  assert.deepEqual(await readSession(), { title: "Writing", starts_at: startsAt, duration: 60, revision: 3 });
});

test("assistant recovery cannot move work over an event added by another client", async (t) => {
  const { a, b } = await fixture(t);
  const task = randomUUID(), session = randomUUID(), event = randomUUID();
  const original = "2030-01-02T00:00", moved = "2030-01-02T14:00", deadline = "2030-01-02T17:00";
  await a.batch([
    a.prepare("INSERT INTO tasks(id,title,deadline) VALUES (?,'Draft',?)").bind(task, deadline),
    a.prepare("INSERT INTO calendar_entries(id,kind,title,task_id,starts_at,duration,recurrence) VALUES (?,'session','Writing',?,?,60,'none')")
      .bind(session, task, original),
  ]);
  const response = await assistant(a, {
    op: "send", requestId: randomUUID(), providerRevision: 0, area: "calendar_entries", mode: "move", id: session, revision: 0, prompt: "Move writing",
  }, async () => ({ name: "move_session", arguments: { id: session, revision: 0, starts_at: moved } }));
  assert.ok(response.done);
  const [command] = (await assistant(b, { op: "state" })).history;
  const undo = { op: "undo", command: command.id, ids: [command.changes[0].id] };

  const addOverlap = (id) => action("calendarAction", b, "calendar-create", {
    id, kind: "event", title: "Overnight", starts_at: "2030-01-01T23:30", duration: 60,
    recurrence: "weekly", until_date: "2030-01-29",
  });
  assert.equal((await addOverlap(event)).saved, true);
  assert.match((await assistant(a, undo)).error, /overlaps/);
  assert.equal((await assistant(b, { op: "state" })).history[0].changes[0].undone, false);
  assert.equal((await api.loadCalendar(b)).entries.find(({ id }) => id === session).starts_at, moved);
  assert.equal((await action("calendarAction", b, "calendar-delete", { id: event, revision: 0 })).saved, true);

  const racingEvent = randomUUID();
  const racingClient = beforeCalendarWrite(a, async () => assert.equal((await addOverlap(racingEvent)).saved, true));
  assert.match((await assistant(racingClient, undo)).error, /No changes saved/);
  assert.equal((await assistant(b, { op: "state" })).history[0].changes[0].undone, false);
  assert.equal((await api.loadCalendar(b)).entries.find(({ id }) => id === session).starts_at, moved);
  assert.equal((await action("calendarAction", b, "calendar-delete", { id: racingEvent, revision: 0 })).saved, true);
  assert.equal((await assistant(a, undo)).saved, true);
  assert.equal((await api.loadCalendar(b)).entries.find(({ id }) => id === session).starts_at, original);
  assert.equal((await api.loadPlanning(b)).tasks[0].deadline, deadline);
});

test("0013 blocks delayed UUID creates and makes legacy journal updates use reloaded revisions", async (t) => {
  const { a, b, upgrade } = await fixture(t, 12);
  const day = "2025-12-31", task = randomUUID(), note = randomUUID();
  await a.batch([
    a.prepare("INSERT INTO tasks(id,title,revision) VALUES (?,'Draft',5)").bind(task),
    a.prepare("INSERT INTO library_notes(id,title,body,updated_at) VALUES (?,'Note','Sample',1)").bind(note),
    a.prepare("INSERT INTO journal_entries VALUES (?,'Bootstrapped entry',1,7)").bind(day),
  ]);
  await a.prepare("DELETE FROM library_notes WHERE id=?").bind(note).run();
  await upgrade(12, 13);
  assert.equal(await b.prepare("SELECT version FROM calendar_clock").first("version"), 0);
  assert.equal(await b.prepare("SELECT valid FROM assistant_guard").first("valid"), 1);
  assert.equal((await b.prepare("SELECT * FROM assistant_settings WHERE id=1").first()).revision, 0);
  assert.equal((await action("planningAction", b, "complete", { id: task, revision: 5 })).saved, true);
  assert.equal(await a.prepare("SELECT version FROM calendar_clock").first("version"), 1);
  assert.equal((await action("planningAction", a, "reopen", { id: task, revision: 5 })).status, 409);
  await assert.rejects(a.batch([
    a.prepare("DELETE FROM tasks WHERE id=? AND revision=6").bind(task),
    a.prepare("UPDATE assistant_guard SET valid=0 WHERE id=1"),
  ]), /CHECK constraint failed/);
  assert.equal(await b.prepare("SELECT revision FROM tasks WHERE id=?").bind(task).first("revision"), 6);
  assert.equal(await b.prepare("SELECT count(*) AS count FROM retired_personal_ids WHERE id=?").bind(task).first("count"), 0);
  await a.prepare("DELETE FROM tasks WHERE id=? AND revision=6").bind(task).run();
  await assert.rejects(b.prepare("INSERT INTO tasks(id,title) VALUES (?,'Delayed')").bind(task).run(), /retired workspace ID/);
  await assert.rejects(b.prepare("INSERT INTO library_notes(id,title,body,updated_at) VALUES (?,'Note','Sample',1)").bind(note).run(),
    /retired personal ID/);
  await assert.rejects(b.prepare("INSERT INTO milestones(id,project_id,title) VALUES (?,?,'Orphan')").bind(randomUUID(), randomUUID()).run(),
    /FOREIGN KEY/);
  assert.deepEqual((await b.prepare("PRAGMA foreign_key_check").all()).results, []);

  // Replay the legacy SQL shape and its revision-one assumption after a Worker-only rollback.
  await a.prepare("DELETE FROM journal_entries WHERE day=? AND revision=7").bind(day).run();
  const result = await b.prepare(`INSERT INTO journal_entries (day,body,updated_at,revision)
    VALUES (?,'Legacy recreation',2,1) ON CONFLICT DO NOTHING RETURNING revision`).bind(day).first();
  assert.deepEqual(result, { revision: 1 });
  const update = (revision) => b.prepare(`UPDATE journal_entries SET body='Updated',revision=revision+1
    WHERE day=? AND revision=?`).bind(day, revision).run();
  assert.equal((await update(1)).meta.changes, 0);
  assert.equal((await update(7)).meta.changes, 0);
  const loaded = await api.loadRoutines(b, new URLSearchParams({ view: "journal", day }), day);
  assert.deepEqual(loaded.entry, { day, body: "Legacy recreation", revision: 8 });
  assert.equal((await update(loaded.entry.revision)).meta.changes, 1);
  assert.equal(await a.prepare("SELECT revision FROM journal_entries WHERE day=?").bind(day).first("revision"), 9);
});

test("dashboard includes ongoing multi-day events and keeps Manila New Year totals and recurrence aligned", async (t) => {
  const { a, b } = await fixture(t);
  const event = a.prepare(`INSERT INTO calendar_entries (id,kind,title,starts_at,duration,recurrence,until_date)
    VALUES (?,'event',?,?,?,?,?)`);
  await a.batch([
    event.bind(randomUUID(), "Expired", "2029-12-28T00:00", 4 * 1440, "none", null),
    event.bind(randomUUID(), "Multi-day event", "2029-12-28T00:00", 5 * 1440, "none", null),
    event.bind(randomUUID(), "Last weekly occurrence", "2029-12-22T00:00", 4 * 1440, "weekly", "2029-12-29"),
    a.prepare(`INSERT INTO finance_transactions(id,kind,name,amount_minor,posted_on) VALUES
      ('december','expense','Sample',1,'2029-12-31'),('january','expense','Sample',2,'2030-01-01')`),
  ]);
  const before = api.manilaNow(new Date("2029-12-31T15:59:59Z"));
  const midnight = api.manilaNow(new Date("2029-12-31T16:00:00Z"));
  assert.equal(before, "2029-12-31T23:59");
  assert.equal(midnight, "2030-01-01T00:00");
  assert.equal((await api.loadFinanceSummary(b, before.slice(0, 10))).expenses, 1);
  assert.equal((await api.loadFinanceSummary(b, midnight.slice(0, 10))).expenses, 2);
  const agenda = await api.calendarSummary(b, midnight, "2030-01-07");
  assert.deepEqual(agenda.map(({ title, start }) => [title, start]), [
    ["Multi-day event", "2029-12-28T00:00"], ["Last weekly occurrence", "2029-12-29T00:00"],
  ]);
  assert.deepEqual(api.occurrences({ starts_at: "2027-12-31T23:50", recurrence: "monthly", until_date: "2028-03-31" },
    "2027-12-01", "2028-04-30"), ["2027-12-31T23:50", "2028-01-31T23:50", "2028-03-31T23:50"]);
});

function createPipEvents(db, chat, requestId, events) {
  return assistant(db, {
    op: "send", mode: "auto", view: "calendar", providerRevision: 0, chat, requestId, prompt: "Add these calendar events.",
  }, async ({ tool }) => {
    if (tool.name === "prepare_workspace") return {
      name: tool.name, arguments: { mode: "create", lookups: [{ area: "calendar_entries", query: "" }] },
    };
    assert.equal(tool.name, "change_records");
    return { name: tool.name, arguments: { changes: events.map(([title, starts_at]) => ({
      id: null, revision: null,
      fields: Object.entries({ kind: "event", title, starts_at, duration: "30" }).map(([name, value]) => ({ name, value })),
    })) } };
  });
}

test("Pip rejects case-insensitive event duplicates in a proposal and against saved events", async (t) => {
  const { a, b } = await fixture(t);
  const chat = randomUUID(), savedId = randomUUID();
  const start = "2030-02-01T10:00", later = "2030-02-01T10:01";
  const create = (events, requestId = randomUUID()) => createPipEvents(a, chat, requestId, events);
  const state = () => assistant(b, { op: "state", chat });
  const events = async () => (await b.prepare(
    "SELECT id,title,starts_at FROM calendar_entries WHERE deleted_at IS NULL ORDER BY starts_at",
  ).all()).results;

  assert.match((await create([["Lunch", start], ["  Studio ", start], ["studio", start]])).error, /duplicate event/);
  assert.deepEqual(await events(), []);
  const empty = await state();
  assert.deepEqual(empty.history, []);
  assert.deepEqual(empty.turns, []);

  assert.equal((await create([["  Studio ", start], ["studio", later]], savedId)).receipt, savedId);
  const saved = await events();
  assert.deepEqual(saved.map(({ title, starts_at }) => [title, starts_at]), [["Studio", start], ["studio", later]]);
  assert.match((await create([["Lunch", later], [" STUDIO ", start]])).error, /already exists\. No events were added/);
  assert.deepEqual(await events(), saved);
  const afterFailure = await state();
  assert.deepEqual(afterFailure.history.map(({ id, changes }) => [id, changes.length]), [[savedId, 2]]);
  assert.equal(afterFailure.turns.length, 1);

  assert.equal((await action("calendarAction", b, "calendar-delete", { id: saved[0].id, revision: 0 })).saved, true);
  assert.ok((await create([["STUDIO", start]])).done);
  assert.deepEqual((await events()).map(({ title }) => title), ["STUDIO", "studio"]);
});

test("Pip uses SQLite NOCASE when comparing event titles", async (t) => {
  const { a, b } = await fixture(t);
  const chat = randomUUID(), start = "2030-02-01T10:00";
  assert.ok((await createPipEvents(a, chat, randomUUID(), [["Étage", start], ["étage", start]])).done);
  assert.match((await createPipEvents(a, chat, randomUUID(), [["éTAGE", start]])).error, /already exists/);
  const rows = await b.prepare("SELECT title FROM calendar_entries ORDER BY rowid").all();
  assert.deepEqual(rows.results.map(({ title }) => title), ["Étage", "étage"]);
});

test("Pip compares the same normalized titles that Calendar saves", async (t) => {
  const { a, b } = await fixture(t);
  const chat = randomUUID(), start = "2030-02-01T10:00";
  const create = (events) => createPipEvents(a, chat, randomUUID(), events);
  const rawTitle = "  Studio \uD800 ";
  const savedTitle = "Studio \uFFFD";
  assert.match((await create([[rawTitle, start], [savedTitle, start]])).error, /duplicate event/);
  assert.ok((await create([[savedTitle, start]])).done);
  assert.match((await create([[rawTitle, start]])).error, /already exists/);
  const rows = await b.prepare("SELECT title FROM calendar_entries").all();
  assert.deepEqual(rows.results, [{ title: savedTitle }]);
});

test("Pip rolls back the whole event proposal when another client commits a duplicate first", async (t) => {
  const { a, b } = await fixture(t);
  const chat = randomUUID(), loser = randomUUID(), winner = randomUUID();
  const start = "2030-02-01T10:00", later = "2030-02-01T11:00";
  const racingClient = {
    prepare: (sql) => a.prepare(sql),
    async batch(statements) {
      // The competing request commits after the first client has checked its proposal.
      const reply = await createPipEvents(b, chat, winner, [["studio", start]]);
      assert.equal(reply.receipt, winner);
      return a.batch(statements);
    },
  };

  const reply = await createPipEvents(racingClient, chat, loser, [["Lunch", later], ["Studio", start]]);
  assert.match(reply.error, /Could not confirm the result/);
  const rows = await b.prepare("SELECT title,starts_at FROM calendar_entries").all();
  assert.deepEqual(rows.results, [{ title: "studio", starts_at: start }]);
  const state = await assistant(b, { op: "state", chat });
  assert.deepEqual(state.history.map(({ id, changes }) => [id, changes.length]), [[winner, 1]]);
  assert.equal(state.turns.length, 1);
  assert.equal(await b.prepare("SELECT id FROM retired_personal_ids WHERE resource='assistant_send' AND id=?").bind(loser).first(), null);
});
