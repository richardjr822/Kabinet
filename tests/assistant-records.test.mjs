import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { test } from "node:test";
import { build } from "esbuild";
import { convertV4MiniflareOptions, Miniflare } from "miniflare";
import { unstable_splitSqlQuery } from "wrangler";

const { outputFiles: [bundle] } = await build({
  stdin: {
    contents: `
      export { assistantRequest } from './workers/assistant.ts';
      export { findContext } from './workers/assistant-search.ts';
    `,
    resolveDir: process.cwd(),
  },
  bundle: true,
  format: "esm",
  platform: "node",
  write: false,
});
const { assistantRequest, findContext } = await import(
  "data:text/javascript;base64," + Buffer.from(bundle.contents).toString("base64")
);

async function fixture(t) {
  const local = new Miniflare(convertV4MiniflareOptions({
    modules: true,
    script: "export default { fetch() { return new Response() } }",
    d1Databases: ["DB"],
  }));
  t.after(() => local.dispose());
  const db = await local.getD1Database("DB");
  const root = new URL("../migrations/", import.meta.url);
  for (const name of (await readdir(root)).filter((file) => file.endsWith(".sql")).sort()) {
    const sql = unstable_splitSqlQuery(await readFile(new URL(name, root), "utf8"));
    await db.batch(sql.map((statement) => db.prepare(statement)));
  }
  return db;
}

function client(db, adapter) {
  const providers = new Map([["Fixture", adapter]]);
  return async (op, data = {}) => {
    const response = await assistantRequest(db, providers, new Request("https://fixture.invalid", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ op, requestId: randomUUID(), providerRevision: 0, ...data }),
    }));
    if (op === "send" && response.ok) return JSON.parse((await response.text()).trim().split("\n").at(-1));
    return response.json();
  };
}

function change(record, fields) {
  return {
    name: "change_records",
    arguments: {
      changes: [{
        id: record?.id ?? null,
        revision: record?.revision ?? null,
        fields: Object.entries(fields).map(([name, value]) => ({ name, value })),
      }],
    },
  };
}

test("linked writes require a selection of the matching record type at its current revision", async (t) => {
  const db = await fixture(t);
  const project = randomUUID();
  await db.batch([
    db.prepare("INSERT INTO projects(id,name,revision) VALUES (?,'Draft',2)").bind(project),
    db.prepare("INSERT INTO library_notes VALUES (?,NULL,'Unrelated','Private body',1,2)").bind(project),
  ]);
  let race = false;
  const send = client(db, async (input) => {
    assert.doesNotMatch(JSON.stringify(input), /Private body/);
    if (race) await db.prepare("UPDATE projects SET name='Renamed',revision=revision+1 WHERE id=?").bind(project).run();
    return change(null, { title: "Sketch", project_id: project });
  });
  const create = (targets) => send("send", { area: "tasks", mode: "create", prompt: "Create a linked sketch task", targets });
  assert.ok((await create(await send("search", { area: "library_notes" }))).error);
  await db.prepare("DELETE FROM assistant_guard").run();
  race = true;
  assert.ok((await create(await send("search", { area: "projects" }))).error);
  assert.equal(await db.prepare("SELECT count(*) AS n FROM tasks").first("n"), 0);
  assert.deepEqual((await send("state")).history, []);
  race = false;
  assert.match((await create(await send("search", { area: "projects" }))).done, /Created/);
  assert.equal(await db.prepare("SELECT project_id FROM tasks").first("project_id"), project);
});

test("habit context is bounded but deletion protects and restores the entire check-in history", async (t) => {
  const db = await fixture(t);
  const id = randomUUID();
  await db.prepare("INSERT INTO habits VALUES (?,'Water',5,'2021-01-01',1,NULL,4)").bind(id).run();
  const days = Array.from({ length: 60 }, (_, i) => new Date(Date.UTC(2021, 0, 1 + i)).toISOString().slice(0, 10));
  await db.batch(days.map((day, i) => db.prepare("INSERT INTO habit_checkins VALUES (?,?,?,?)")
    .bind(id, day, i % 2, 1)));
  let race = true;
  const send = client(db, async (input, delta) => {
    const { mode, records: [habit] } = JSON.parse(input.messages.at(-1).content);
    if (!input.tool) {
      assert.equal(habit.totalCheckins, 30);
      assert.deepEqual(habit.checkins.map((row) => row.day), days.slice(-31).reverse());
      assert.ok(habit.checkins.every((row) => !Object.hasOwn(row, "revision")));
      delta("You checked in 30 times.");
      return null;
    }
    if (mode === "edit") {
      assert.equal(habit.checkins, undefined);
      return change(habit, { weekly_goal: "4" });
    }
    assert.deepEqual(Object.keys(habit).sort(), ["area", "id", "label", "revision"]);
    if (race) await db.prepare("UPDATE habit_checkins SET completed=1,revision=2 WHERE habit_id=? AND day=?")
      .bind(id, days[0]).run();
    return change(habit, {});
  });
  const area = "habits";
  let targets = await send("search", { area });
  assert.ok((await send("send", { area, mode: "ask", targets, prompt: "How often did I check in?" })).done);
  assert.match((await send("send", { area, mode: "edit", targets, prompt: "Set the goal to four times a week" })).done, /Updated/);
  assert.equal(await db.prepare("SELECT weekly_goal FROM habits").first("weekly_goal"), 4);
  targets = await send("search", { area });
  const remove = () => send("send", { area, mode: "delete", targets, prompt: "Delete this habit" });
  assert.ok((await remove()).error);
  assert.equal(await db.prepare("SELECT count(*) AS n FROM habit_checkins").first("n"), 60);
  assert.equal((await send("state")).history.length, 1);
  race = false;
  assert.match((await remove()).done, /Deleted/);
  const [group] = (await send("state")).history;
  assert.ok((await send("undo", { command: group.id, ids: [group.changes[0].id] })).saved);
  assert.equal(await db.prepare("SELECT count(*) AS n FROM habit_checkins").first("n"), 60);
  assert.deepEqual(await db.prepare("SELECT completed,revision FROM habit_checkins WHERE day=?").bind(days[0]).first(),
    { completed: 1, revision: 3 });
});

test("Pip answers this week's schedule from the calendar in default Ask mode", async (t) => {
  const db = await fixture(t);
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-12-15T21:48:00+08:00") });
  await db.prepare(`INSERT INTO calendar_entries(id,kind,title,starts_at,duration,recurrence)
    VALUES (?,'event','Evening practice','2026-12-15T20:00',240,'none')`).bind(randomUUID()).run();
  const send = client(db, async () => assert.fail("Schedule lookups should not depend on the provider"));
  const ask = (prompt, chat) => send("send", { mode: "ask", area: "tasks", targets: [], prompt, chat });
  const result = await ask("what is my schedule this week?");
  assert.match(result.done, /Tue, Dec 15\n8:00 PM – 12:00 AM \(Wed, Dec 16\) · Evening practice/);
  assert.match((await ask("check the calendar", result.chat)).done, /Evening practice/);
  await db.prepare("UPDATE calendar_entries SET recurrence='weekly'").run();
  await db.prepare("INSERT INTO tasks(id,title,deadline) VALUES (?,'Report','2026-12-27T23:59')").bind(randomUUID()).run();
  const next = await ask("What's on my calendar next week?");
  assert.match(next.done, /Tue, Dec 22.*Evening practice.*Sun, Dec 27.*deadline · Report/s);
  assert.equal((await ask("check the calendar", next.chat)).done, next.done);
  assert.equal((await ask("How about next week?", result.chat)).done, next.done);
  assert.match((await ask("What's my schedule tomorrow?")).done, /Nothing scheduled/);
  assert.deepEqual((await send("state")).history, []);
});

const route = (mode, ...queries) => ({
  name: "prepare_workspace", arguments: { mode, lookups: queries.map(([area, query = ""]) => ({ area, query })) },
});

test("automatic chat supports every workspace area and uses the current view for contextual questions", async t => {
  const db = await fixture(t);
  const examples = {
    tasks: "What’s on my board?", projects: "List projects", milestones: "List milestones",
    calendar_entries: "When am I busy today?", focus_sessions: "How much focus time have I logged?",
    library_notes: "List my notes", library_bookmarks: "Find my bookmarks", library_folders: "List folders",
    finance_transactions: "How much did I spend?", finance_categories: "List expense categories",
    finance_budgets: "Check budgets", finance_subscriptions: "List subscriptions", habits: "Check habits",
    journal_entries: "Summarize my journal", journal_settings: "When is my journal prompt?",
    workspace_preferences: "Show my dashboard layout", reminder_settings: "Show work alerts",
    personal_reminder_settings: "Show personal alerts",
  };
  let area;
  const send = client(db, async (input, delta) => {
    if (input.tool) {
      assert.equal(input.tool.name, "prepare_workspace");
      assert.ok(input.tool.parameters.properties.lookups.items.properties.area.enum.includes(area));
      return route("ask", [area]);
    }
    const data = JSON.parse(input.messages.at(-1).content);
    assert.equal(data.details.lookups[0].area, area);
    if (area === "calendar_entries") assert.deepEqual(data.details.availability.busy, []);
    if (area === "finance_transactions") assert.equal(data.details.monthlyTotalsInCentavos.expenses, 0);
    if (area === "reminder_settings") assert.equal(data.details.inbox.unread, 0);
    delta("Read " + area);
    return null;
  });
  for (area of Object.keys(examples)) {
    const result = await send("send", { mode: "auto", prompt: examples[area], view: "dashboard" });
    assert.equal(result.done, "Read " + area, area + " " + result.error);
  }
  area = "tasks";
  assert.equal((await send("send", { mode: "auto", view: "board", prompt: "What's here?" })).done, "Read tasks");
});

test("automatic chat resolves named links, blocks ambiguous writes and keeps unrelated records private", async t => {
  const db = await fixture(t);
  const project = randomUUID();
  await db.batch([
    db.prepare("INSERT INTO projects(id,name) VALUES (?,'Orchard')").bind(project),
    db.prepare("INSERT INTO tasks(id,title) VALUES (?,'Draft'),(?,'Draft')").bind(randomUUID(), randomUUID()),
    db.prepare("INSERT INTO journal_entries VALUES ('2020-01-01','Private reflection',1,1)"),
  ]);
  let request = route("create", ["tasks"], ["projects", "Orchard"]);
  let calls = 0;
  const send = client(db, async (input, delta) => {
    assert.doesNotMatch(JSON.stringify(input), /Private reflection/);
    if (input.tool?.name === "prepare_workspace") return request;
    calls++;
    const { records } = JSON.parse(input.messages.at(-1).content);
    if (input.tool) {
      assert.equal(records[0].id, project);
      return change(null, { title: "Sketch", project_id: project });
    }
    assert.deepEqual(records.map(row => row.area), ["tasks", "projects"]);
    delta("Sketch belongs to Orchard.");
    return null;
  });
  const ask = prompt => send("send", { mode: "auto", prompt, view: "calendar" });
  assert.match((await ask("Add task Sketch to project Orchard")).done, /Created/);
  assert.equal(await db.prepare("SELECT project_id FROM tasks WHERE title='Sketch'").first("project_id"), project);
  request = route("ask", ["tasks", "Sketch"], ["projects", "Orchard"]);
  assert.match((await ask("Find task Sketch and project Orchard")).done, /belongs/);
  request = route("delete", ["tasks", "Draft"]);
  assert.match((await ask("Delete task Draft")).error, /Several records/);
  assert.ok((await ask("Should I delete task Draft?")).error);
  request = route("ask", ["journal_entries"]);
  assert.ok((await ask("Show tasks")).error);
  assert.equal(calls, 2);
  assert.equal((await send("state")).history.length, 1);
});

test("automatic deletion requires the full source title, including a middle dot", async (t) => {
  const db = await fixture(t);
  const id = randomUUID();
  const title = "Draft · internal";
  await db.prepare("INSERT INTO tasks(id,title,revision) VALUES (?,?,2)").bind(id, title).run();
  const targets = [];
  const send = client(db, async (input) => {
    const data = JSON.parse(input.messages.at(-1).content);
    if (input.tool?.name === "prepare_workspace") return route("delete", ["tasks", data.prompt.slice("Delete task ".length)]);
    targets.push(...data.records);
    return change(data.records[0], {});
  });
  const remove = (name) => send("send", { mode: "auto", prompt: `Delete task ${name}` });
  const read = () => db.prepare("SELECT id,title,revision FROM tasks").first();

  assert.match((await remove("Draft")).error, /exact name or date/);
  assert.deepEqual(await read(), { id, title, revision: 2 });
  assert.deepEqual((await send("state")).history, []);
  assert.deepEqual(targets, []);

  const preview = await remove(title);
  assert.deepEqual(preview.confirmDelete, [{ area:"tasks",id,revision:2,label:title }]);
  assert.equal((await read()).id,id);
  assert.match((await send("send",{mode:"auto",prompt:"Delete task "+title,confirmDelete:preview.confirmDelete})).done,/Deleted/);
  assert.deepEqual(targets, [{ area: "tasks", id, revision: 2, label: title }]);
  assert.equal(await read(), null);
  assert.equal((await send("state")).history.length, 1);
});

test("automatic deletion disambiguates same-name events by their stored start date", async (t) => {
  const db = await fixture(t);
  const title = "Planning 2030-06-01";
  const first = { id: randomUUID(), starts_at: "2030-06-02T09:00", revision: 2 };
  const second = { id: randomUUID(), starts_at: "2030-06-03T09:00", revision: 4 };
  const insert = ({ id, starts_at, revision }) => db.prepare(`INSERT INTO calendar_entries
    (id,kind,title,starts_at,duration,recurrence,revision) VALUES (?,'event',?,?,60,'none',?)`)
    .bind(id, title, starts_at, revision).run();
  const read = async () => (await db.prepare(`SELECT id,starts_at,revision FROM calendar_entries
    WHERE deleted_at IS NULL ORDER BY starts_at`).all()).results;
  const selected = [];
  const send = client(db, async (input) => {
    if (input.tool?.name === "prepare_workspace") return route("delete", ["calendar_entries", title]);
    const { records } = JSON.parse(input.messages.at(-1).content);
    selected.push(...records);
    return change(records[0], {});
  });
  const remove = (date = "") => send("send", { mode: "auto", prompt: `Delete event ${title}${date && ` on ${date}`}` });

  await insert(first);
  assert.match((await remove("2030-06-01")).error, /exact name or date/);
  assert.deepEqual(await read(), [first]);
  assert.deepEqual((await send("state")).history, []);

  await insert(second);
  assert.match((await remove()).error, /Several records/);
  assert.deepEqual(await read(), [first, second]);
  assert.deepEqual((await send("state")).history, []);
  assert.deepEqual(selected, []);

  const preview = await remove("2030-06-03");
  assert.equal(preview.confirmDelete[0].id,second.id);
  assert.equal((await read()).length,2);
  assert.match((await send("send",{mode:"auto",prompt:"Delete event "+title+" on 2030-06-03",confirmDelete:preview.confirmDelete})).done,/Deleted/);
  assert.deepEqual(selected, [{ area: "calendar_entries", id: second.id, revision: 4, label: `${title} · 2030-06-03 09:00` }]);
  assert.deepEqual(await read(), [first]);
  assert.equal(await db.prepare("SELECT revision FROM calendar_entries WHERE id=? AND deleted_at IS NOT NULL")
    .bind(second.id).first("revision"), 5);
  assert.equal((await send("state")).history.length, 1);
});

test("automatic deletion rejects a full search page even when only one visible name is exact", async (t) => {
  const db = await fixture(t);
  const id = randomUUID();
  const insert = db.prepare("INSERT INTO tasks(id,title,created_at) VALUES (?,?,?)");
  await db.batch([
    insert.bind(id, "Draft", "2030-06-02T00:00:00.000Z"),
    ...Array.from({ length: 24 }, (_, i) => insert.bind(randomUUID(), `Draft ${i}`, "2030-06-02T00:00:00.000Z")),
    insert.bind(randomUUID(), "Draft", "2030-06-01T00:00:00.000Z"),
  ]);
  let writeCalls = 0;
  const send = client(db, async (input) => {
    if (input.tool?.name === "prepare_workspace") return route("delete", ["tasks", "Draft"]);
    writeCalls++;
    const { records } = JSON.parse(input.messages.at(-1).content);
    return change(records[0], {});
  });

  assert.match((await send("send", { mode: "auto", prompt: "Delete task Draft" })).error, /Several records/);
  assert.equal(writeCalls, 0);
  assert.equal(await db.prepare("SELECT count(*) AS n FROM tasks WHERE title='Draft'").first("n"), 2);
  assert.deepEqual((await send("state")).history, []);
});

test("calendar availability is authorized by the current prompt and reports only occupied intervals", async (t) => {
  const db = await fixture(t);
  const task = randomUUID();
  await db.batch([
    db.prepare("INSERT INTO tasks(id,title,deadline,completed_at) VALUES (?,'Deadline','2030-06-01T09:00','2029-01-01')").bind(task),
    db.prepare(`INSERT INTO calendar_entries(id,kind,title,task_id,starts_at,duration,recurrence) VALUES
      (?,'event','Private overnight',NULL,'2030-05-31T23:30',90,'daily'),
      (?,'event','Private overlap',NULL,'2030-06-01T00:30',60,'none'),
      (?,'event','Private morning',NULL,'2030-06-01T10:00',60,'none'),
      (?,'session','Canceled session',?,'2030-06-01T11:00',60,'none')`)
      .bind(randomUUID(), randomUUID(), randomUUID(), randomUUID(), task),
  ]);
  const day = "2030-06-01";
  const call = { name: "search_workspace", arguments: { query: day } };
  let calls = 0;
  const send = client(db, async (input, delta) => {
    calls++;
    assert.doesNotMatch(JSON.stringify(input), /Private|Canceled session|Deadline/);
    if (input.tool) return call;
    const { results } = JSON.parse(input.messages.at(-1).content);
    assert.deepEqual(results, { day, busy: [
      { start: "2030-06-01T00:00", end: "2030-06-01T01:30" },
      { start: "2030-06-01T10:00", end: "2030-06-01T11:00" },
      { start: "2030-06-01T23:30", end: "2030-06-02T00:00" },
    ] });
    delta("The calendar has three busy periods.");
    return null;
  });
  const area = "calendar_entries";
  assert.match((await send("send", { area, mode: "search", prompt: "Find my writing session" })).error, /Include the date/);
  assert.equal(calls, 1);
  assert.match((await send("send", { area, mode: "search", prompt: `When am I busy on ${day}?` })).done, /three busy/);
  assert.equal(calls, 3);
  await db.prepare(`INSERT INTO calendar_entries(id,kind,title,starts_at,duration,recurrence,until_date) VALUES
    (?,'event','Long recurrence','2030-01-31T10:00',?, 'monthly','2030-01-31')`).bind(randomUUID(), 90 * 1440).run();
  const next = await findContext(db, area, "Am I free tomorrow?",
    { ...call, arguments: { query: "2030-04-15" } }, "2030-04-14T23:59");
  assert.deepEqual(next, { day: "2030-04-15", busy: [{ start: "2030-04-15T00:00", end: "2030-04-16T00:00" }] });
});

test("provider search shares ten literal matches with excerpts and omits other content", async (t) => {
  const db = await fixture(t);
  await db.batch(Array.from({ length: 11 }, () => db.prepare(
    "INSERT INTO library_notes VALUES (?,NULL,'Plan',?,1,0)",
  ).bind(randomUUID(), "Omitted " + " ".repeat(1200) + "project keyword")));
  await db.prepare("INSERT INTO library_notes VALUES (?,NULL,'project','keyword',1,0)").bind(randomUUID()).run();
  const result = await findContext(db, "library_notes", "Find project keyword", {
    name: "search_workspace",
    arguments: { query: "project keyword" },
  });
  assert.equal(result.matches.length, 10);
  assert.equal(result.more, true);
  assert.ok(result.matches.every((record) => record.title === "Plan" && record.excerpt.endsWith("project keyword")));
  assert.doesNotMatch(JSON.stringify(result), /Omitted|updated_at|"body"/);
});

test("a title edit preserves a long session and extensions still check calendar conflicts", async (t) => {
  const db = await fixture(t);
  const task = randomUUID(), session = randomUUID();
  await db.batch([
    db.prepare("INSERT INTO tasks(id,title) VALUES (?,'Write')").bind(task),
    db.prepare(`INSERT INTO calendar_entries(id,kind,title,task_id,starts_at,duration,recurrence) VALUES
      (?,'session','Writing',?,'2030-06-01T09:00',20000,'none'),
      (?,'event','Meeting',NULL,'2030-06-01T10:00',60,'none')`).bind(session, task, randomUUID()),
  ]);
  let fields = { title: "Revised title" };
  const send = client(db, async (input) => change(JSON.parse(input.messages.at(-1).content).records[0], fields));
  const area = "calendar_entries";
  const edit = async (query, prompt) => send("send", { area, mode: "edit", prompt, targets: await send("search", { area, query }) });
  assert.match((await edit("Writing", "Rename to Revised title")).done, /Updated/);
  fields = { duration: "20001" };
  assert.match((await edit("Revised title", "Extend the session by one minute")).error, /overlaps/);
  const item = await db.prepare("SELECT title,starts_at,duration,revision FROM calendar_entries WHERE id=?").bind(session).first();
  assert.deepEqual(item, { title: "Revised title", starts_at: "2030-06-01T09:00", duration: 20000, revision: 1 });
});
