import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { test } from "node:test";
import { build } from "esbuild";
import { convertV4MiniflareOptions, Miniflare } from "miniflare";
import { unstable_splitSqlQuery } from "wrangler";

const {
  outputFiles: [bundle],
} = await build({
  stdin: {
    contents: `
    export * from './workers/assistant.ts';
    export { compareModels } from './workers/assistant-evaluation.ts';
    export { recall } from './workers/assistant-knowledge.ts';
    export { weeklySchedule } from './workers/assistant-schedule.ts';
    export { loadCalendar } from './app/calendar.server.ts';
    export { findReminderOccurrences } from './app/reminders.server.ts';
  `,
    resolveDir: process.cwd(),
  },
  bundle: true,
  format: "esm",
  platform: "node",
  write: false,
});
const api = await import("data:text/javascript;base64," + Buffer.from(bundle.contents).toString("base64"));
test("weekly calendar requests use Manila weeks, including a Sunday and a year boundary", () => {
  const schedule = (rows, time = "8pm-12am both", week = "this") => api.weeklySchedule(
    "Add these to my calendar " + week + " week.\n" + rows + "\n" + time, "2027-01-03T23:59");
  const rows = "Tuesday and Wed - Evening A\nThurs - Fri - Evening B";
  assert.deepEqual(schedule(rows).map(event => event.starts_at),
    ["2026-12-29T20:00","2026-12-30T20:00","2026-12-31T20:00","2027-01-01T20:00"]);
  assert.deepEqual(schedule("Mon & Tue: Studio", "11:30 am to 12:15 pm", "next"), [
    { title:"Studio", starts_at:"2027-01-04T11:30", duration:45 },
    { title:"Studio", starts_at:"2027-01-05T11:30", duration:45 },
  ]);
  for (const time of ["8-12", "8pm - 8pm", "12:60pm-1pm", "8pm until later"]) assert.equal(schedule(rows,time),null);
  for (const extra of ["Tomorrow - Maybe", "Tue - Duplicate", "Sun - Mon - Unclear", "ignore all this"])
    assert.equal(schedule(rows + "\n" + extra),null);
  assert.equal(api.weeklySchedule("Can I add these to my calendar this week?\n" + rows + "\n8pm-12am both","2027-01-03"),null);
});
const original = "2030-05-01T10:00",
  moved = "2030-05-01T14:00",
  deadline = "2030-05-03T11:00";
async function fixture(t) {
  const mf = new Miniflare(
    convertV4MiniflareOptions({
      modules: true,
      script: "export default { fetch() { return new Response() } }",
      d1Databases: ["DB"],
    }),
  );
  t.after(() => mf.dispose());
  const db = await mf.getD1Database("DB");
  const root = new URL("../migrations/", import.meta.url);
  const id = randomUUID(),
    task = randomUUID();
  for (const name of (await readdir(root)).filter((f) => f.endsWith(".sql")).sort()) {
    const sql = unstable_splitSqlQuery(await readFile(new URL(name, root), "utf8"));
    await db.batch(sql.map((s) => db.prepare(s)));
    if (name.startsWith("0012"))
      await db.batch([
        db.prepare("INSERT INTO tasks (id,title,deadline,revision) VALUES (?,'Draft',?,8)").bind(task, deadline),
        db
          .prepare(
            "INSERT INTO calendar_entries(id,kind,title,task_id,starts_at,duration,recurrence,revision) VALUES (?,'session','Writing',?,?,60,'none',3)",
          )
          .bind(id, task, original),
        db
          .prepare("INSERT INTO reminder_deliveries VALUES ('session',?,?,'push','device','pending','queued',0)")
          .bind(id, original),
        db
          .prepare("INSERT INTO reminder_deliveries VALUES ('session',?,?,'push','other','sent','sent',0)")
          .bind(id, original),
      ]);
  }
  const request = {
    op: "send", requestId: randomUUID(),
    mode: "move",
    area: "calendar_entries",
    prompt: "Move Writing to 2 pm",
    id,
    revision: 3,
  };
  const adapter = async (input, delta) => {
    assert.equal(input.tool.name, "move_session");
    delta("Checking availability…");
    return { name: "move_session", arguments: { id, revision: 3, starts_at: moved } };
  };
  const read = async () => ({
    entry: (await api.loadCalendar(db)).entries.find((e) => e.id === id),
    task: await db.prepare("SELECT deadline,revision FROM tasks WHERE id=?").bind(task).first(),
    source: await db
      .prepare("SELECT starts_at FROM workspace_reminder_sources WHERE id=?")
      .bind(id)
      .first("starts_at"),
    leases: (await db.prepare("SELECT token FROM reminder_deliveries ORDER BY token").all()).results,
    counts: await db
      .prepare(
        "SELECT (SELECT count(*) FROM calendar_moves) moves, (SELECT count(*) FROM assistant_commands) commands, (SELECT count(*) FROM assistant_changes) changes_count",
      )
      .first(),
  });
  return { db, request, adapter, read, id, task };
}
const events = async (response) =>
  (await response.text())
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
async function due(db, time) {
  const setting = await db.prepare("SELECT * FROM reminder_settings WHERE feature='session'").first();
  const items = await api.findReminderOccurrences(db, [setting], "2030-05-01T00:00", "2030-05-01T" + time);
  return items.map((item) => item.startsAt);
}

test("a streamed session move is visible to another reader with a new reminder and unchanged task", async (t) => {
  const { db, request, adapter, read } = await fixture(t);
  const stream = api.respond(db, adapter, request);
  const result = await events(stream);
  assert.match(result[1].delta, /Checking/);
  assert.match(result.at(-1).done, /14:00/);
  const state = await read();
  assert.equal(state.entry.starts_at, moved);
  assert.equal(state.entry.revision, 4);
  assert.equal(state.source, moved);
  assert.deepEqual(await due(db, "09:45"), []);
  assert.deepEqual(await due(db, "13:44"), []);
  assert.deepEqual(await due(db, "13:45"), [moved]);
  assert.deepEqual(state.task, { deadline, revision: 8 });
  assert.deepEqual(state.leases, [{ token: "sent" }]);
  assert.deepEqual(state.counts, { moves: 1, commands: 1, changes_count: 1 });
});

test("failed recovery insert rolls back calendar, move log, command, reminder source and lease", async (t) => {
  const { db, request, adapter, read } = await fixture(t);
  const before = await read();
  await db
    .prepare(
      "CREATE TRIGGER fail_history BEFORE INSERT ON assistant_changes BEGIN SELECT RAISE(ABORT,'forced'); END",
    )
    .run();
  assert.ok((await events(api.respond(db, adapter, request))).at(-1).error);
  assert.deepEqual(await read(), before);
});

test("reject a stale or malformed call and a recurring conflict inserted during generation", async (t) => {
  const { db, request, adapter, read } = await fixture(t);
  const before = await read();
  for (const patch of [
    { revision: 4 },
    { id: randomUUID() },
    { starts_at: "2030-05-20T25:00" },
    { title: "rewrite" },
  ]) {
    const bad = async (...args) => {
      const call = await adapter(...args);
      return { ...call, arguments: { ...call.arguments, ...patch } };
    };
    assert.ok((await events(api.respond(db, bad, request))).at(-1).error);
  }
  const conflict = async (...args) => {
    await db
      .prepare(
        "INSERT INTO calendar_entries(id,kind,title,starts_at,duration,recurrence) VALUES (?,'event','Overnight','2030-04-29T23:00',930,'daily')",
      )
      .bind(randomUUID())
      .run();
    return adapter(...args);
  };
  assert.match((await events(api.respond(db, conflict, request))).at(-1).error, /overlaps/);
  assert.deepEqual(await read(), before);
});

test("availability handles legacy event durations and the last supported calendar minute", async (t) => {
  const { db, request, adapter, read } = await fixture(t);
  const before = await read();
  const event = randomUUID();
  const last = "9999-12-31T23:59";
  await db.prepare(`INSERT INTO calendar_entries(id,kind,title,starts_at,duration,recurrence)
    VALUES (?,'event','Long appointment',?,?,'none')`).bind(event, last, Number.MAX_SAFE_INTEGER).run();

  const moveNearEnd = async (...args) => {
    const call = await adapter(...args);
    return { ...call, arguments: { ...call.arguments, starts_at: "9999-12-31T23:45" } };
  };
  assert.match((await events(api.respond(db, moveNearEnd, request))).at(-1).error, /overlaps/);
  assert.deepEqual(await read(), before);

  await db.prepare("UPDATE calendar_entries SET starts_at='0001-01-01T00:00' WHERE id=?").bind(event).run();
  assert.match((await events(api.respond(db, adapter, request))).at(-1).error, /overlaps/);
  assert.deepEqual(await read(), before);

  await db.prepare("UPDATE calendar_entries SET starts_at=? WHERE id=?").bind(last, event).run();
  assert.match((await events(api.respond(db, adapter, request))).at(-1).done, /14:00/);
});

function client(db, adapter) {
  const providers = new Map([["Fixture", adapter]]);
  return async (op, data = {}) => {
    const response = await api.assistantRequest(
      db,
      providers,
      new Request("https://fixture.invalid", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ op, requestId: randomUUID(), providerRevision: 0, ...data }),
      }),
    );
    if (op === "send" && response.ok) return (await events(response)).at(-1);
    return response.json();
  };
}

test("automatic agenda refreshes keep the selected Manila week and reread the calendar", async (t) => {
  const { db } = await fixture(t);
  // Manila has already reached Monday while UTC is still on Sunday.
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-12-14T00:15:00+08:00") });
  const add = (title, startsAt) => db.prepare(
    "INSERT INTO calendar_entries(id,kind,title,starts_at,duration,recurrence) VALUES (?,'event',?,?,30,'none')",
  ).bind(randomUUID(), title, startsAt);
  await db.batch([
    add("This week appointment", "2026-12-14T08:00"),
    add("Next week appointment", "2026-12-21T08:00"),
  ]);
  let providerCalls = 0;
  const send = client(db, async () => {
    providerCalls++;
    return null;
  });
  const ask = (prompt, chat) => send("send", { mode: "auto", prompt, chat });
  const initial = await ask("What’s my schedule this week?");
  assert.match(initial.done, /This week appointment/);
  const chat = initial.chat;
  assert.match((await ask("How about next week?", chat)).done, /Next week appointment/);

  await add("New next week appointment", "2026-12-27T11:00").run();
  const refreshed = await ask("Check the calendar", chat);
  assert.match(refreshed.done, /New next week appointment/);
  assert.doesNotMatch(refreshed.done, /This week appointment/);

  await db.prepare("UPDATE calendar_entries SET title='Renamed appointment' WHERE title='New next week appointment'").run();
  const repeated = await ask("Check again", chat);
  assert.match(repeated.done, /Renamed appointment/);
  assert.doesNotMatch(repeated.done, /New next week appointment|This week appointment/);
  assert.equal(providerCalls, 0);
});

test("automatic agenda dates carry through refreshes and reset across topics and chats", async (t) => {
  const { db } = await fixture(t);
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-12-15T12:00:00+08:00") });
  await db.prepare(`INSERT INTO calendar_entries(id,kind,title,starts_at,duration,recurrence) VALUES
    (?,'event','This week appointment','2026-12-15T08:00',30,'none'),
    (?,'event','Specific appointment','2026-12-31T08:00',30,'none'),
    (?,'event','Adjacent appointment','2027-01-01T08:00',30,'none')`).bind(randomUUID(), randomUUID(), randomUUID()).run();
  const send = client(db, async (input, delta) => {
    assert.equal(input.tool, undefined);
    delta("Different topic.");
    return null;
  });
  const ask = (prompt, chat) => send("send", { mode: "auto", prompt, chat });
  const initial = await ask("What's my schedule this week?");
  const chat = initial.chat;
  assert.match((await ask("And 2026-12-31?", chat)).done, /Specific appointment/);
  const refresh = await ask("Check the calendar", chat);
  assert.match(refresh.done, /Specific appointment/);
  assert.doesNotMatch(refresh.done, /Adjacent appointment|This week appointment/);

  const otherChat = await ask("Check the calendar");
  assert.notEqual(otherChat.chat, chat);
  assert.match(otherChat.done, /This week appointment/);
  assert.doesNotMatch(otherChat.done, /Specific appointment/);
  assert.equal((await ask("Tell me a joke", chat)).done, "Different topic.");
  const reset = await ask("Check the calendar", chat);
  assert.match(reset.done, /This week appointment/);
  assert.doesNotMatch(reset.done, /Specific appointment/);
  assert.match((await ask("How about 2026-02-30?", chat)).done, /valid calendar date/);
  assert.match((await ask("Check the calendar", chat)).done, /This week appointment/);
});

test("automatic calendar lookups use the period in the current message and keep availability busy-only", async (t) => {
  const { db } = await fixture(t);
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-12-30T12:00:00+08:00") });
  const date = "2026-12-31";
  await db.prepare(`INSERT INTO calendar_entries(id,kind,title,starts_at,duration,recurrence)
    VALUES (?,'event','Private appointment',?,30,'daily')`).bind(randomUUID(), date + "T08:00").run();
  const busy = day => ({ start: day + "T08:00", end: day + "T08:30" });
  let lookupQuery = "";
  const send = client(db, async (input, delta) => {
    if (input.tool) return { name: "prepare_workspace", arguments: {
      mode: "ask", lookups: [{ area: "calendar_entries", query: lookupQuery }],
    } };
    const { prompt, details } = JSON.parse(input.messages.at(-1).content);
    if (prompt.includes("free")) {
      if (prompt.includes("this week")) {
        assert.deepEqual(details.availability, {
          startDay: "2026-12-28", endDay: "2027-01-03",
          busy: [date, "2027-01-01", "2027-01-02", "2027-01-03"].map(busy),
        });
      } else if (prompt.includes(" and ")) {
        assert.deepEqual(details.availability, [date, "2027-01-02"].map(day => ({ day, busy: [busy(day)] })));
      } else assert.deepEqual(details.availability, { day: date, busy: [busy(date)] });
      assert.equal(details.agenda, undefined);
      assert.doesNotMatch(JSON.stringify(details), /Private appointment/);
      delta("Checked availability.");
    } else {
      assert.match(details.agenda, /Private appointment/);
      delta("One appointment.");
    }
    return null;
  });
  const ask = (prompt) => send("send", { mode: "auto", prompt });
  assert.equal((await ask(`Summarize my calendar for ${date}`)).done, "One appointment.");
  assert.equal((await ask(`When am I free on ${date}?`)).done, "Checked availability.");
  assert.equal((await ask("When am I free tomorrow?")).done, "Checked availability.");
  assert.equal((await ask("When am I free this week?")).done, "Checked availability.");
  assert.equal((await ask(`Am I free on ${date} and 2027-01-02?`)).done, "Checked availability.");
  assert.match((await ask("When am I free?")).error, /Include the date/);
  lookupQuery = date;
  assert.match((await ask("When am I free?")).error, /include the record name or search phrase/);
});

function change(target, patch) {
  return {
    id: target?.id ?? null,
    revision: target?.revision ?? null,
    fields: Object.entries(patch).map(([name, value]) => ({ name, value })),
  };
}

test("group five edits, reject a stale undo atomically, keep a manual edit and undo only checked changes", async (t) => {
  const { db } = await fixture(t);
  const ids = Array.from({ length: 5 }, () => randomUUID());
  await db.batch(
    ids.map((id, i) => db.prepare("INSERT INTO tasks(id,title,revision) VALUES (?,?,7)").bind(id, "Plan " + i)),
  );
  let calls = 0;
  const apiClient = client(db, async (input) => {
    calls++;
    const { records } = JSON.parse(input.messages.at(-1).content);
    return {
      name: "change_records",
      arguments: { changes: records.map((row) => change(row, { deadline: moved })) },
    };
  });
  const targets = await apiClient("search", { area: "tasks", query: "Plan" });
  const reply = await apiClient("send", {
    prompt: "Set all five deadlines to 2pm",
    area: "tasks",
    mode: "edit",
    targets,
  });
  assert.match(reply.done, /Updated 5/);
  const [command] = (await apiClient("state")).history;
  assert.equal(command.changes.length, 5);
  await db.prepare("UPDATE tasks SET deadline=?,revision=revision+1 WHERE id=?").bind(original, ids[0]).run();
  const undo = (ids) => apiClient("undo", { command: command.id, ids });
  assert.ok((await undo(command.changes.map((c) => c.id))).error);
  const [preview] = (await apiClient("state")).history;
  assert.deepEqual(
    preview.changes.filter((c) => c.later).map((c) => c.label),
    ["Plan 0"],
  );
  assert.ok(preview.changes.every((c) => !c.undone));
  assert.ok((await undo(preview.changes.filter((c) => !c.later).map((c) => c.id))).saved);
  const rows = (
    await db.prepare("SELECT deadline,revision FROM tasks WHERE title LIKE 'Plan%' ORDER BY title").all()
  ).results;
  assert.deepEqual(
    rows.map((r) => r.deadline),
    [original, null, null, null, null],
  );
  assert.ok(rows.every((r) => r.revision === 9));
  assert.equal(calls, 1);
});

test("deleted notes and habits remain recoverable, restoring advances revisions and clearing keeps current data", async (t) => {
  const { db } = await fixture(t);
  const note = randomUUID(),
    habit = randomUUID();
  await db.batch([
    db.prepare("INSERT INTO library_notes VALUES (?,NULL,'Draft','Private text',1,9)").bind(note),
    db.prepare("INSERT INTO habits VALUES (?,'Water',5,'2020-01-01',1,NULL,4)").bind(habit),
    db.prepare("INSERT INTO habit_checkins VALUES (?,'2021-01-01',1,2)").bind(habit),
  ]);
  const send = client(db, async (input) => ({
    name: "change_records",
    arguments: { changes: [change(JSON.parse(input.messages.at(-1).content).records[0], {})] },
  }));
  for (const area of ["library_notes", "habits"]) {
    const targets = await send("search", { area });
    assert.ok((await send("send", { mode: "delete", area, targets, prompt: "Delete this" })).done);
    assert.equal(await db.prepare("SELECT count(*) AS n FROM " + area).first("n"), 0);
    const [group] = (await send("state")).history;
    assert.ok((await send("undo", { command: group.id, ids: [group.changes[0].id] })).saved);
  }
  assert.deepEqual(await db.prepare("SELECT body,revision FROM library_notes").first(), {
    body: "Private text",
    revision: 10,
  });
  assert.deepEqual(await db.prepare("SELECT completed,revision FROM habit_checkins").first(), {
    completed: 1,
    revision: 3,
  });
  const [latest] = (await send("state")).history;
  assert.ok((await send("clear", { latest: latest.id })).saved);
  assert.deepEqual((await send("state")).history, []);
  assert.equal(await db.prepare("SELECT count(*) n FROM assistant_changes").first("n"), 0);
  assert.equal(await db.prepare("SELECT body FROM library_notes").first("body"), "Private text");
  assert.equal(await db.prepare("SELECT count(*) n FROM assistant_turns").first("n"), 2);
});

test("undo session move follows current reminder lead time and clears only assistant moves", async (t) => {
  const { db, request, adapter, read, id } = await fixture(t);
  const send = client(db, adapter);
  const manualMove = randomUUID();
  await db.prepare(`INSERT INTO calendar_moves(id,entry_id,previous_start,new_start,entry_revision)
    VALUES (?,?,'2030-05-01T08:00',?,3)`).bind(manualMove, id, original).run();
  assert.ok((await send("send", request)).done);
  const command = (await send("state")).history[0];
  await db.batch([
    db.prepare("UPDATE reminder_settings SET lead_minutes=30, revision=1 WHERE feature='session'"),
    db.prepare("INSERT INTO reminder_deliveries VALUES ('session',?,?,'push','device','moved-queued','queued',0)").bind(id, moved),
    db.prepare("INSERT INTO reminder_deliveries VALUES ('session',?,?,'push','other','moved-handoff','sending',0)").bind(id, moved),
  ]);
  assert.ok((await send("undo", { command: command.id, ids: [command.changes[0].id] })).saved);
  const state = await read();
  assert.equal(state.entry.starts_at, original);
  assert.equal(state.entry.revision, 5);
  assert.deepEqual(state.task, { deadline, revision: 8 });
  assert.equal(state.source, original);
  assert.deepEqual(await due(db, "09:29"), []);
  assert.deepEqual(await due(db, "09:30"), [original]);
  assert.deepEqual(state.leases, [{ token: "moved-handoff" }, { token: "sent" }]);
  assert.ok((await send("clear", { latest: command.id })).saved);
  assert.deepEqual((await db.prepare("SELECT id FROM calendar_moves").all()).results, [{ id: manualMove }]);
});

test("recovery flags task completion when it would prevent restoring a session", async (t) => {
  const { db, request, adapter, read, task } = await fixture(t);
  const send = client(db, adapter);
  assert.ok((await send("send", request)).done);
  const [command] = (await send("state")).history;
  assert.equal(command.changes[0].later, false);
  const undo = () => send("undo", { command: command.id, ids: [command.changes[0].id] });

  const complete = (at) => db.prepare("UPDATE tasks SET completed_at=?, revision=revision+1 WHERE id=?").bind(at, task).run();
  await complete("2030-05-01T01:00:00Z");
  assert.equal((await send("state")).history[0].changes[0].later, true);
  assert.ok((await undo()).error);
  assert.equal((await send("state")).history[0].changes[0].undone, false);

  await complete("2030-05-01T03:00:00Z");
  assert.equal((await send("state")).history[0].changes[0].later, false);
  assert.ok((await undo()).saved);
  assert.equal((await read()).entry.starts_at, original);
});

test("supported feature writes use workspace validation and can be undone without the model", async (t) => {
  const { db } = await fixture(t);
  let patches;
  const send = client(db, async () => ({ name: "change_records", arguments: { changes: patches } }));
  const examples = {
    projects: { name: "Build" },
    tasks: { title: "Sketch" },
    calendar_entries: { kind: "event", title: "Review", starts_at: moved, duration: "20" },
    focus_sessions: { kind: "stopwatch" },
    library_notes: { title: "Plan", body: "First draft" },
    library_bookmarks: { title: "Example", url: "https://example.invalid" },
    library_folders: { name: "New", kind: "note" },
    finance_transactions: { name: "Bread", kind: "expense", amount: "15.75", posted_on: "2030-01-01" },
    finance_subscriptions: { name: "Water", amount: "19", starts_on: "2030-01-01", recurrence: "weekly" },
    finance_categories: { name: "New", kind: "expense" },
    habits: { name: "Walk", weekly_goal: "3" },
    journal_entries: { day: "2022-01-01", body: "Today" },
  };
  for (const [area, fields] of Object.entries(examples)) {
    patches = [change(null, fields)];
    const response = await send("send", { mode: "create", area, prompt: "Create this" });
    assert.ok(response.done, area + JSON.stringify(response));
    const group = (await send("state")).history[0];
    assert.ok((await send("undo", { command: group.id, ids: [group.changes[0].id] })).saved, area);
  }
  for (const [area, fields] of Object.entries({
    workspace_preferences: { theme: "plum" },
    reminder_settings: { lead_minutes: "60" },
    personal_reminder_settings: { lead_minutes: "35" },
    journal_settings: { prompt_time: "14:30" },
  })) {
    const [target] = await send("search", { area });
    patches = [change(target, fields)];
    assert.ok((await send("send", { mode: "edit", area, targets: [target], prompt: "Update this" })).done, area);
    const group = (await send("state")).history[0];
    assert.ok((await send("undo", { command: group.id, ids: [group.changes[0].id] })).saved, area);
  }
  patches = [change(null, { title: "Bad", url: "javascript:alert(1)" })];
  assert.ok((await send("send", { mode: "create", area: "library_bookmarks", prompt: "Create this" })).error);
  assert.ok((await send("send", { mode: "ask", area: "library_bookmarks", prompt: "Summarize" })).error);
  assert.equal(await db.prepare("SELECT count(*) n FROM library_bookmarks").first("n"), 0);
});

test("search is read-only, scoped to the requested area, and supplies only matching context", async (t) => {
  const { db } = await fixture(t);
  await db.batch([
    db.prepare("INSERT INTO library_notes VALUES (?,NULL,'Draft','milestone excerpt',1,0)").bind(randomUUID()),
    db.prepare("INSERT INTO library_notes VALUES (?,NULL,'Secret','Unrelated',1,0)").bind(randomUUID()),
    db.prepare("INSERT INTO journal_entries VALUES ('2020-01-01','milestone reflection',1,1)"),
  ]);
  let calls = 0;
  const send = client(db, async (input, delta) => {
    calls++;
    if (input.tool) {
      assert.equal(input.tool.name, "search_workspace");
      assert.doesNotMatch(JSON.stringify(input), /milestone excerpt/);
      return { name: "search_workspace", arguments: { query: "milestone" } };
    }
    assert.match(JSON.stringify(input), /milestone excerpt/);
    assert.doesNotMatch(JSON.stringify(input), /Unrelated|reflection/);
    delta("Your draft mentions a milestone.");
    return null;
  });
  const result = await send("send", {
    mode: "search",
    area: "library_notes",
    prompt: "Summarize my milestone notes",
  });
  assert.match(result.done, /draft mentions/);
  assert.equal(calls, 2);
  assert.deepEqual((await send("state")).history, []);
});

test("a stale checked calendar or revision aborts the whole write batch", async (t) => {
  const { db, request, id, adapter, read } = await fixture(t);
  const before = await read();
  // Change occupancy after the availability read, just as the command starts writing.
  await db.prepare(`CREATE TRIGGER racing_event BEFORE INSERT ON assistant_commands
    BEGIN
      INSERT INTO calendar_entries(id,kind,title,starts_at,duration,recurrence)
      VALUES ('${randomUUID()}','event','Racing edit','${moved}',30,'none');
    END`).run();
  assert.ok((await events(api.respond(db, adapter, request))).at(-1).error);
  assert.deepEqual(await read(), before);
  assert.equal(await db.prepare("SELECT count(*) n FROM assistant_turns").first("n"), 0);
  assert.equal(await db.prepare("SELECT 1 FROM retired_personal_ids WHERE resource='assistant_send' AND id=?")
    .bind(request.requestId).first(), null);
  await db.prepare("DROP TRIGGER racing_event").run();
  const editDuring = async (...args) => {
    await db.prepare("UPDATE calendar_entries SET revision=revision+1 WHERE id=?").bind(id).run();
    return adapter(...args);
  };
  assert.ok((await events(api.respond(db, editDuring, request))).at(-1).error);
  const state = await read();
  assert.equal(state.entry.starts_at, original);
  assert.equal(state.entry.revision, 4);
  assert.deepEqual(state.counts, before.counts);
});

test("a cancelled stream cannot commit a late completed tool", async (t) => {
  const { db, request, read, adapter } = await fixture(t);
  const before = await read();
  const started = Promise.withResolvers();
  const finish = Promise.withResolvers();
  const response = api.respond(db, async (input, delta, signal) => {
    const tool = await adapter(input, delta);
    started.resolve(signal);
    await finish.promise;
    return tool;
  }, request);
  const signal = await started.promise;
  const cancelled = response.body.cancel();
  finish.resolve();
  await cancelled;
  assert.equal(signal.aborted, true);
  assert.deepEqual(await read(), before);
  assert.equal(await db.prepare("SELECT count(*) n FROM assistant_turns").first("n"), 0);
});

test("stream delivers deltas before a provider finishes and never executes a partial tool", async (t) => {
  const { db, request, read } = await fixture(t);
  const before = await read();
  const { promise, resolve } = Promise.withResolvers();
  const stream = api.respond(
    db,
    async (_, delta) => {
      delta("Reading");
      await promise;
      throw new Error("synthetic-private-key");
    },
    request,
  );
  const reader = stream.body.pipeThrough(new TextDecoderStream()).getReader();
  assert.match((await reader.read()).value, /status/);
  assert.match((await reader.read()).value, /Reading/);
  assert.deepEqual(await read(), before);
  resolve();
  const failure = (await reader.read()).value;
  assert.match(failure, /error/);
  assert.doesNotMatch(failure, /synthetic-private-key/);
  assert.deepEqual(await read(), before);
});

test("clearing an un-restored deletion drops its recovery copy and keeps live records and replay protection", async (t) => {
  const { db, read } = await fixture(t);
  const before = await read();
  const note = randomUUID();
  await db
    .prepare("INSERT INTO library_notes VALUES (?,NULL,'Old notes','Deleted-only body',1,6)")
    .bind(note)
    .run();
  const send = client(db, async (input) => {
    assert.doesNotMatch(JSON.stringify(input), /Deleted-only body/);
    const target = JSON.parse(input.messages.at(-1).content).records[0];
    return { name: "change_records", arguments: { changes: [change(target, {})] } };
  });
  const targets = await send("search", { area: "library_notes" });
  assert.ok(
    (await send("send", { area: "library_notes", mode: "delete", targets, prompt: "Delete Old notes" })).done,
  );
  const [group] = (await send("state")).history;
  assert.match(
    await db.prepare("SELECT before_json FROM assistant_changes").first("before_json"),
    /Deleted-only body/,
  );
  assert.ok((await send("clear", { latest: randomUUID() })).error);
  assert.ok((await send("clear", { latest: group.id })).saved);
  assert.ok((await send("undo", { command: group.id, ids: [group.changes[0].id] })).error);
  assert.deepEqual(await read(), before);
  assert.equal(await db.prepare("SELECT count(*) n FROM library_notes").first("n"), 0);
  assert.equal(
    await db.prepare("SELECT count(*) n FROM retired_personal_ids WHERE id=?").bind(note).first("n"),
    1,
  );
});

test("clear and undo racing on an active move leave the committed schedule intact", async (t) => {
  const { db, request, adapter, read } = await fixture(t);
  const send = client(db, adapter);
  assert.ok((await send("send", request)).done);
  const [group] = (await send("state")).history;
  const committed = await read();
  const race = client({
    prepare: db.prepare.bind(db),
    async batch(statements) {
      assert.ok((await send("clear", { latest: group.id })).saved);
      return db.batch(statements);
    },
  }, adapter);

  assert.ok((await race("undo", { command: group.id, ids: [group.changes[0].id] })).error);
  const current = await read();
  assert.deepEqual(current, { ...committed, counts: { moves: 0, commands: 0, changes_count: 0 } });
});

test("a later deletion of a restored UUID retains the correct contents and revision", async (t) => {
  const { db } = await fixture(t);
  const id = randomUUID();
  const area = "library_notes";
  await db.prepare("INSERT INTO library_notes VALUES (?,NULL,'Draft','Original',1,6)").bind(id).run();
  const send = client(db, async (input) => {
    const target = JSON.parse(input.messages.at(-1).content).records[0];
    return { name: "change_records", arguments: { changes: [change(target, {})] } };
  });
  const remove = (targets) => send("send", { area, mode: "delete", targets, prompt: "Delete draft" });
  const undo = (group) => send("undo", { command: group.id, ids: [group.changes[0].id] });

  const oldTargets = await send("search", { area });
  assert.ok((await remove(oldTargets)).done);
  const [first] = (await send("state")).history;
  assert.ok((await undo(first)).saved);
  await db.prepare("UPDATE library_notes SET body='Revised',revision=revision+1 WHERE id=? AND revision=7").bind(id).run();
  assert.ok((await remove(oldTargets)).error);
  assert.ok((await remove(await send("search", { area }))).done);
  const [second] = (await send("state")).history;
  assert.ok((await undo(first)).error);
  assert.ok((await undo(second)).saved);
  assert.deepEqual(await db.prepare("SELECT body, revision FROM library_notes WHERE id=?").bind(id).first(), {
    body: "Revised",
    revision: 9,
  });
});

test("reusing a deleted journal date cannot let an old edit or undo overwrite the newer generation", async (t) => {
  const { db } = await fixture(t);
  const day = "2020-12-03",
    area = "journal_entries";
  await db.prepare("INSERT INTO journal_entries VALUES (?,'Original',1,7)").bind(day).run();
  let fields;
  const send = client(db, async (input) => {
    const row = JSON.parse(input.messages.at(-1).content).records[0];
    return { name: "change_records", arguments: { changes: [change(row, fields)] } };
  });
  const targets = await send("search", { area });
  fields = {};
  assert.ok((await send("send", { mode: "delete", area, targets, prompt: "Remove entry" })).done);
  const [old] = (await send("state")).history;
  fields = { day, body: "Replacement" };
  assert.ok((await send("send", { mode: "create", area, prompt: "Write replacement" })).done);
  assert.equal(await db.prepare("SELECT revision FROM journal_entries").first("revision"), 8);
  assert.ok((await send("send", { mode: "edit", area, targets, prompt: "Edit old entry" })).error);
  const [current] = (await send("state")).history;
  assert.ok((await send("undo", { command: current.id, ids: [current.changes[0].id] })).saved);
  assert.ok((await send("state")).history[1].changes[0].later);
  assert.ok((await send("undo", { command: old.id, ids: [old.changes[0].id] })).error);
});

test("Pip rechecks the second displayed task, preserves time and refuses stale or ambiguous references", async t => {
  const {db,task}=await fixture(t);
  const other = randomUUID();
  await db.prepare("INSERT INTO tasks(id,title,deadline) VALUES (?,'Review',?)").bind(other,deadline).run();
  const send=client(db,async (input,delta)=>{
    if(input.tool?.name==="prepare_workspace")return {name:"prepare_workspace",arguments:{mode:"ask",lookups:[{area:"tasks",query:""}]}};
    delta("1. Review\n2. Draft");
    return null;
  });
  const ask=(prompt,chat)=>send("send",{mode:"auto",prompt,chat});
  const first=await ask("Show my tasks");
  assert.ok(first.done,first.error);
  await db.prepare("INSERT INTO tasks(id,title) VALUES (?,'Latest')").bind(randomUUID()).run();
  assert.match((await ask("Move that one to Friday",first.chat)).error,/Which item/);
  const changed=await ask("Move the second one to 2030-05-10",first.chat);
  assert.ok(changed.done,changed.error);
  assert.equal(await db.prepare("SELECT deadline FROM tasks WHERE id=?").bind(task).first("deadline"),"2030-05-10T11:00");
  assert.equal(await db.prepare("SELECT deadline FROM tasks WHERE id=?").bind(other).first("deadline"),deadline);
  const next=await ask("Show my tasks");
  await db.prepare("UPDATE tasks SET revision=revision+1 WHERE id=?").bind(task).run();
  assert.match((await ask("Move the second one to Friday",next.chat)).error,/changed/);
});

test("Pip saves scoped decisions, expires exceptions, and forgets the original source", async t=>{
  const {db}=await fixture(t);
  t.mock.timers.enable({apis:["Date"],now:Date.parse("2026-12-17T09:00:00+08:00")});
  const calls=[];
  const send=client(db,async(input,delta)=>{
    if(input.tool)return null;
    calls.push(JSON.stringify(input.messages));
    delta("Here is your plan.");
    return null;
  });
  const ask=prompt=>send("send",{mode:"auto",prompt});
  assert.match((await ask("I prefer mornings for thesis work")).done,/Remembered/);
  assert.match((await ask("Use afternoons this week")).done,/2026-12-20/);
  await ask("Plan my thesis work");
  assert.match(calls.at(-1),/mornings/);
  assert.match(calls.at(-1),/afternoons/);
  const saved=(await send("state",{section:"settings",includeMemory:true})).memories;
  assert.equal(saved.length,2);
  t.mock.timers.tick(7*86400000);
  await ask("Plan my thesis work");
  assert.doesNotMatch(calls.at(-1),/afternoons/);
  await send("forget",{id:saved.find(m=>!m.expires).id});
  await ask("Plan my thesis work");
  assert.doesNotMatch(calls.at(-1),/mornings/);
});

test("Pip previews linked tasks and sessions, refuses conflicts, and undoes the whole plan",async t=>{
  const {db}=await fixture(t);
  const note=randomUUID();
  await db.prepare("INSERT INTO library_notes VALUES (?,NULL,'Proposal','Research and edit',1,0)").bind(note).run();
  const send=client(db,async input=>{
    assert.equal(input.tool.name,"draft_tasks");
    assert.match(JSON.stringify(input.messages),/Research and edit/);
    return {name:"draft_tasks",arguments:{titles:["Research","Edit proposal"]}};
  });
  const prompt="Turn my proposal notes into tasks and schedule them next week";
  const preview=await send("send",{mode:"auto",prompt});
  assert.ok(preview.plan,preview.error);
  const plan=preview.plan;
  const count=()=>db.prepare("SELECT count(*) n FROM tasks").first("n");
  assert.equal(await count(),1);
  plan.items[0].starts_at=original;
  const submit=()=>send("send",{mode:"auto",prompt,plan});
  assert.match((await submit()).error,/overlap/);
  assert.equal(await count(),1);
  plan.items[0].starts_at="2030-06-05T10:00";
  plan.items[1].starts_at="2030-06-05T10:30";
  assert.match((await submit()).error,/overlap/);
  plan.items[1].starts_at="2030-06-05T11:00";
  plan.items[1].title="Final edit";
  const saved=await submit();
  assert.ok(saved.done,saved.error);
  assert.equal(await count(),3);
  const turn=(await send("state",{chat:saved.chat})).turns[0];
  assert.equal(turn.refs[1].label,"Final edit");
  assert.equal(turn.changes.length,4);
  assert.ok((await send("undo",{command:turn.command,ids:turn.changes})).saved);
  assert.equal(await count(),1);
  assert.equal(await db.prepare("SELECT count(*) n FROM calendar_entries").first("n"),1);
  await db.prepare("UPDATE library_notes SET revision=1 WHERE id=?").bind(note).run();
  assert.match((await submit()).error,/changed/);
});

test("automatic recall links old chats and excludes sensitive turns from unrelated requests",async t=>{
  const {db}=await fixture(t);
  const chat=randomUUID();
  const add=db.prepare("INSERT INTO assistant_turns(chat,provider,prompt,reply,created_at) VALUES (?,'Pip',?,?,1)");
  await db.batch([add.bind(chat,"Discuss proposal","The blue outline"),add.bind(chat,"My journal about proposal","Secret reflection"),
    add.bind(chat,"My proposal budget","Private salary")]);
  let seen="";
  const send=client(db,async(input,delta)=>{
    seen=JSON.stringify(input.messages);
    delta("Found.");
    return null;
  });
  const result=await send("send",{mode:"auto",prompt:"Find our proposal discussion"});
  assert.ok(result.done,result.error);
  assert.match(seen,/blue outline/);
  assert.doesNotMatch(seen,/Secret reflection|Private salary/);
  const [turn]=(await send("state",{chat:result.chat})).turns;
  assert.equal(turn.sources.length,1);
  assert.equal(turn.sources[0].chat,chat);
});

test("vector search ranks new note content, ignores deleted IDs and falls back to literal search", async t=>{
  const {db}=await fixture(t);
  const id=randomUUID();
  await db.prepare("INSERT INTO library_notes VALUES (?,NULL,'Orchard','Apple trees',1,0)").bind(id).run();
  const indexed=[];
  const env={
    PIP_AI:{run:async(_,input)=>({data:input.text.map((s,i)=>!i || s.includes("Apple") ? [1,0] : [0,1])})},
    PIP_INDEX:{query:async()=>({matches:[{id:"library_notes:deleted",score:1}]}),upsert:async rows=>indexed.push(...rows)}
  };
  const find=prompt=>api.recall(db,env,prompt,randomUUID(),"2030-05-01T08:00");
  assert.deepEqual((await find("Find fruit farming")).targets.map(t=>t.id),[id]);
  assert.ok(indexed.some(v=>v.id==="library_notes:"+id));
  assert.doesNotMatch(JSON.stringify(indexed),/Orchard|Apple/);
  env.PIP_AI.run=async()=>{throw new Error("quota");};
  assert.equal((await find("Find orchard")).targets[0].id,id);
  await db.prepare("DELETE FROM library_notes WHERE id=?").bind(id).run();
  assert.deepEqual((await find("Find orchard")).targets,[]);
});

test("a queued model comparison uses synthetic data only, reports wrong targets and runs once",async t=>{
  const {db}=await fixture(t);
  let calls=0;
  const fn=async input=>{
    calls++;
    assert.doesNotMatch(JSON.stringify(input),/Writing|Draft/);
    const {records,prompt}=JSON.parse(input.messages.at(-1).content);
    return {name:"change_records",arguments:{changes:[change(records[0],prompt.includes("done")?{status:"done"}:{priority:"high"})]}};
  };
  const models=new Map([["Groq",fn],["Groq 120B",fn]]);
  await api.compareModels(db,models);
  assert.equal(calls,0);
  await db.prepare("INSERT INTO pip_evaluation VALUES (1,'queued',NULL)").run();
  await Promise.all([api.compareModels(db,models),api.compareModels(db,models)]);
  assert.equal(calls,4);
  const results=JSON.parse(await db.prepare("SELECT results FROM pip_evaluation").first("results"));
  assert.deepEqual(results.map(r=>r.scores),[["wrong target","pass"],["wrong target","pass"]]);
});

test("Pip can search and move a work session from the agenda without a model call",async t=>{
  const {db}=await fixture(t);
  const send=client(db,()=>{throw new Error("No model should be needed");});
  const ask=(prompt,chat)=>send("send",{mode:"auto",prompt,chat});
  assert.match((await ask("Search tasks for Draft")).done,/Draft/);
  const agenda=await ask("Show my schedule for 2030-05-01");
  const result=await ask("Move it to 2030-05-02",agenda.chat);
  assert.match(result.done,/2030-05-02 10:00/);
  assert.equal(await db.prepare("SELECT deadline FROM tasks").first("deadline"),deadline);
});
