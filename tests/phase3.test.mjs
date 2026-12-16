import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { convertV4MiniflareOptions, Miniflare } from "miniflare";
import { unstable_splitSqlQuery } from "wrangler";

const { outputFiles: [bundle] } = await build({
  stdin: {
    contents: `
      export * from './app/preferences.server.ts';
      export * from './app/dashboard.server.ts';
      export * from './app/finances.server.ts';
      export * from './app/finances.ts';
      export * from './app/planning.server.ts';
      export * from './app/library.server.ts';
      export * from './app/routines.server.ts';
      export * from './app/calendar.server.ts';
      export { manilaNow } from './app/calendar.ts';
      export { loadReminders, reminderAction } from './app/reminders.server.ts';
    `, resolveDir: fileURLToPath(new URL("../", import.meta.url)),
  }, bundle: true, format: "esm", platform: "node", write: false,
});
const api = await import("data:text/javascript;base64," + Buffer.from(bundle.contents).toString("base64"));
const root = new URL("../migrations/", import.meta.url);
const scripts = (await readdir(root)).filter((name) => name.endsWith(".sql")).sort();

async function database(t, onPhase2) {
  const mf = new Miniflare(convertV4MiniflareOptions({
    modules: true, script: "export default { fetch() { return new Response() } }", d1Databases: ["DB"],
  }));
  t.after(() => mf.dispose());
  const db = await mf.getD1Database("DB");
  for (const name of scripts) {
    const statements = unstable_splitSqlQuery(await readFile(new URL(name, root), "utf8"));
    await db.batch(statements.map((sql) => db.prepare(sql)));
    if (onPhase2 && name.startsWith("0006")) await onPhase2(db);
  }
  return db;
}

function form(fields) {
  const data = new FormData();
  for (const [key, value] of Object.entries(fields)) data.set(key, String(value));
  return data;
}

test("upgrade from 0006 preserves every task field and existing reminder preferences", async (t) => {
  const snapshot = async (db) => Promise.all(["tasks", "reminder_settings", "reminder_deliveries"].map(
    async (table) => (await db.prepare("SELECT * FROM " + table + " ORDER BY rowid").all()).results));
  let initial;
  const db = await database(t, async (db) => {
    await db.batch([
      db.prepare("INSERT INTO tasks (id,title,priority,deadline,in_progress,revision) VALUES (?,?, 'high','2030-02-01T10:00',1,7)").bind(randomUUID(), "Carry over"),
      db.prepare("INSERT INTO tasks (id,title,completed_at,revision) VALUES (?,?,'2026-01-01T05:00:00Z',3)").bind(randomUUID(), "Closed"),
      db.prepare("UPDATE reminder_settings SET quiet_start='22:00', quiet_end='06:00', revision=5 WHERE feature='task'"),
      db.prepare("INSERT INTO reminder_deliveries VALUES ('event','e','2026-02-01T14:00','push','d','t','sent',0)"),
    ]);
    initial = await snapshot(db);
  });
  assert.deepEqual(await snapshot(db), initial);
  assert.equal(await db.prepare("PRAGMA quick_check").first("quick_check"), "ok");
  assert.deepEqual((await db.prepare("PRAGMA foreign_key_check").all()).results, []);
});

test("a delayed create cannot resurrect a deleted record or reset its revision", async (t) => {
  const db = await database(t);
  const date = "2026-12-14";
  const cases = [
    [api.libraryAction, "library-note-create", "library-note-delete", {title:"Test",body:"Private"}],
    [api.libraryAction, "library-bookmark-create", "library-bookmark-delete", {title:"Site",url:"https://example.org"}],
    [api.libraryAction, "library-folder-create", "library-folder-delete", {kind:"note",name:"Folder"}],
    [api.financeAction, "finance-save-transaction", "finance-delete-transaction",
      {kind:"expense",posted_on:date,name:"Test",amount:"30.10"}],
    [api.financeAction, "finance-save-category", "finance-delete-category", {kind:"income",name:"Test"}],
    [api.financeAction, "finance-save-budget", "finance-delete-budget",
      {month:date.slice(0,7),category_id:"00000000-0000-4000-8000-000000000083",amount:"99"}],
    [api.financeAction, "finance-save-subscription", "finance-delete-subscription",
      {starts_on:date,recurrence:"monthly",name:"Test",amount:"99",reminder_time:""}],
    [api.routineAction, "routine-habit-create", "routine-habit-delete", {name:"Test",weekly_goal:3}],
  ];
  for (const [action, create, remove, fields] of cases) {
    const id = randomUUID();
    const replay = () => action(db, form({...fields,id,intent:create}));
    assert.ok((await replay()).saved, create);
    assert.ok((await replay()).saved, create + " before deletion");
    assert.ok((await action(db, form({...fields,id,intent:remove,revision:0,history_revision:0}))).saved, remove);
    assert.equal((await replay()).status, 409, create);
  }
  assert.equal(await db.prepare("SELECT count(*) FROM retired_personal_ids").first("count(*)"), cases.length);
  assert.deepEqual((await db.prepare("PRAGMA foreign_key_check").all()).results, []);
});

test("finance centavos, category integrity, monthly limits, revisions and subscription dates", async (t) => {
  const db = await database(t);
  const save = (kind, record) => api.financeAction(db, form({ intent: "finance-save-" + kind, ...record }));
  const category_id = randomUUID();
  const category = {id: category_id, name: "Coffee", kind: "expense"};
  assert.ok((await save("category", category)).saved);
  assert.equal((await save("category", {...category, id:randomUUID(),name:"coffee"})).status, 409);
  const tx = { id: randomUUID(), posted_on: "2028-02-29", kind: "expense", name: "Latte", amount: "0.10", category_id };
  for (const amount of ["0", "1.001", "1e2", "12.30 ", "-34", "9999999999", "NaN"]) {
    assert.equal((await save("transaction", {...tx, amount})).status, 400);
  }
  assert.equal((await save("transaction", {...tx,kind:"income"})).status, 400);
  assert.ok((await save("transaction", tx)).saved);
  assert.ok((await save("transaction", tx)).saved);
  assert.ok((await save("transaction", {...tx,id:randomUUID(),amount:"0.2"})).saved);
  assert.ok((await save("transaction", {...tx,id:randomUUID(),amount:"1.45",kind:"income",category_id:""})).saved);
  const budget = {id:randomUUID(),category_id,month:"2028-02",amount:"0.25"};
  assert.ok((await save("budget", budget)).saved);
  assert.equal((await save("budget", {...budget,id:randomUUID()})).status, 409);
  const month = await api.loadFinances(db,new URLSearchParams("month=2028-02"),"2028-03-01");
  assert.deepEqual(month.summary, {income:145, expenses:30, budget:25});
  assert.deepEqual(month.summary, await api.loadFinanceSummary(db,"2028-02-29"));
  assert.equal(month.budgets[0].spent, 30);
  assert.deepEqual(month.daily[28], {income:145, expense:30});
  assert.equal(month.spentByCategory[0].amount, 30);
  assert.ok((await save("transaction", {...tx,revision:0,posted_on:"2028-03-01"})).saved);
  assert.equal((await save("transaction",{...tx,revision:0,amount:"6.05"})).status,409);
  assert.equal((await api.loadFinanceSummary(db,"2028-03-01")).expenses,10);
  assert.equal((await api.loadFinanceSummary(db,"2028-02-29")).expenses,20);
  assert.equal((await api.financeAction(db, form({intent:"finance-delete-category",id:category_id,revision:0}))).status,409);
  const sub = {id:randomUUID(),amount:"245.06",category_id,name:"Plan",starts_on:"2028-01-31",recurrence:"monthly",reminder_time:"07:30"};
  assert.ok((await save("subscription",sub)).saved);
  const march = await api.loadFinances(db,new URLSearchParams(),"2028-03-01");
  assert.equal(march.subscriptions[0].next_payment,"2028-03-31");
  assert.equal(march.subscriptions[0].amount_minor,24506);
  assert.equal(api.nextSubscriptionPayment(sub,"2028-02-01"),"2028-02-29");
  assert.equal(api.nextSubscriptionPayment({...sub,starts_on:"2028-02-29",recurrence:"yearly"},"2029-02-01"),"2029-02-28");
  assert.equal(api.nextSubscriptionPayment({...sub,recurrence:"weekly"},"2028-02-01"),"2028-02-07");
  assert.match(api.formatMoney(-1),/-.*0\.01/);
  assert.match(api.formatMoney(Number.MAX_SAFE_INTEGER),/\.91$/);
});

test("separate readers see saved layouts, reject stale writes and validate identifiers", async (t) => {
  const db = await database(t);
  const first = await api.loadPreferences(db);
  const second = await api.loadPreferences(db);
  assert.equal(first.layout.length,10);
  const layout = [{id:"journal",wide:true},{id:"calendar",wide:false}];
  const submit = (prefs) => api.preferenceAction(db,form({...prefs,intent:"dashboard-save",layout:JSON.stringify(prefs.layout)}));
  const next = {...first,layout,theme:"lake",appearance:"dark",wallpaper:"plain"};
  assert.ok((await submit(next)).saved);
  assert.equal((await submit(second)).status,409);
  assert.deepEqual(await api.loadPreferences(db),{...next,revision:1});
  for (const invalid of [{layout:[...layout,layout[0]]},{theme:"__proto__"},{layout:[{id:"unknown",wide:false}]},{wallpaper:"https://invalid.test/"}]) {
    assert.equal((await submit({...next,...invalid,revision:1})).status,400);
  }
  assert.ok((await submit({...first,revision:1})).saved);
  assert.deepEqual((await api.loadPreferences(db)).layout,first.layout);
});

test("switching appearance preserves the dashboard and rejects stale or invalid changes", async (t) => {
  const db = await database(t);
  const initial = await api.loadPreferences(db);
  const change = (appearance, revision) => api.preferenceAction(db, form({
    intent: "dashboard-appearance", appearance, revision, wallpaper: "plain", layout: "[]",
  }));
  assert.ok((await change("dark", 0)).saved);
  assert.equal((await change("light", 0)).status, 409);
  assert.equal((await change("blue", 1)).status, 400);
  assert.deepEqual(await api.loadPreferences(db), { ...initial, revision: 1, appearance: "dark" });
  assert.ok((await change("light", 1)).saved);
  assert.deepEqual(await api.loadPreferences(db), { ...initial, revision: 2 });
});

test("the inbox prioritizes imminent alerts and counts unread items across pages", async (t) => {
  const db = await database(t);
  t.mock.timers.enable({apis:["Date"],now:new Date("2026-12-14T09:45:00+08:00")});
  await db.prepare("INSERT INTO tasks (id,title,deadline) VALUES ('near','Soon','2026-12-14T09:46')").run();
  await db.prepare(`WITH RECURSIVE series(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM series WHERE n<30)
    INSERT INTO habits(id,name,weekly_goal,started_on,created_at,prompt_time)
    SELECT CAST(n AS TEXT), 'Later', 1, '2026-12-14', n, '10:00' FROM series`).run();
  const first = await api.loadReminders(db);
  assert.equal(first.alerts.length,30);
  assert.equal(first.alerts[0].title,"Soon");
  assert.equal(first.unread,31);
  assert.equal(first.pages,2);
  const last = await api.loadReminders(db,2);
  assert.equal(last.alerts.length,1);
  assert.ok(!first.alerts.some((a) => a.id === last.alerts[0].id));
  assert.ok((await api.reminderAction(db,form({intent:"reminder-read",id:last.alerts[0].id}))).saved);
  assert.equal((await api.loadReminders(db)).unread,30);
});

test("moving or undoing a historical session past task completion leaves both histories intact", async (t) => {
  const db = await database(t);
  const task_id = randomUUID(), id = randomUUID();
  const action = (intent, fields) => api.calendarAction(db,form({intent,id,...fields}));
  await db.prepare("INSERT INTO tasks(id,title) VALUES (?, 'Plan')").bind(task_id).run();
  const earlier = "2026-12-14T09:00", later = "2026-12-14T11:00";
  assert.ok((await action("calendar-create",{kind:"session",title:"Block",starts_at:later,task_id,duration:30,until_date:""})).saved);
  assert.ok((await action("calendar-move",{revision:0,starts_at:earlier})).saved);
  const move_id = (await api.loadCalendar(db)).moves[0].id;
  await db.prepare("UPDATE tasks SET completed_at='2026-12-14T02:00:00Z',revision=1 WHERE id=?").bind(task_id).run();
  const snapshot = await api.loadCalendar(db);
  assert.equal((await action("calendar-move",{revision:1,starts_at:later})).status,409);
  assert.equal((await action("calendar-undo",{revision:1,move_id})).status,409);
  assert.deepEqual(await api.loadCalendar(db),snapshot);
  await db.prepare("UPDATE tasks SET completed_at=NULL,revision=2 WHERE id=?").bind(task_id).run();
  assert.ok((await action("calendar-undo",{revision:1,move_id})).saved);
  assert.equal((await api.loadCalendar(db)).entries[0].starts_at,later);
});

test("calendar summary includes ongoing overnight sessions and limits an expanding agenda", async (t) => {
  const db = await database(t);
  await db.prepare("INSERT INTO tasks (id, title) VALUES ('work', 'Fixture')").run();
  await db.prepare(`INSERT INTO calendar_entries (id, kind, title, task_id, starts_at, duration, recurrence)
    VALUES ('session','session','Overnight','work','2026-12-14T23:45',30,'none'),
           ('old','event','Earlier',NULL,'2026-12-14T23:00',60,'none'),
           ('daily','event','Routine',NULL,'2026-12-01T08:30',15,'daily')`).run();
  const entries = await api.calendarSummary(db, "2026-12-15T00:01", "2026-12-21");
  assert.deepEqual(entries.map((e) => e.title), ["Overnight","Routine","Routine","Routine"]);
  assert.equal(entries[1].start, "2026-12-15T08:30");
});

test("connected dashboard reflects task/session completion, check-ins and private summaries", async (t) => {
  const db = await database(t);
  const today = api.manilaNow().slice(0,10);
  const clock = today + "T09:00";
  const { layout } = await api.loadPreferences(db);
  const { settings } = await api.loadReminders(db);
  const view = () => api.loadDashboard(db,layout,clock,settings);
  const project_id = randomUUID(), id = randomUUID(), habit = randomUUID();
  const add = async (action, fields) => assert.ok((await action(db,form(fields))).saved,fields.intent);
  await add(api.planningAction,{intent:"create-project",id:project_id,name:"Project"});
  await add(api.planningAction,{intent:"create",id,project_id,title:"Deliver",deadline:today+"T15:00"});
  await add(api.calendarAction,{intent:"calendar-create",kind:"session",id:randomUUID(),task_id:id,title:"Work",duration:25,recurrence:"none",until_date:"",starts_at:today+"T14:00"});
  await add(api.calendarAction,{intent:"calendar-create",kind:"event",id:randomUUID(),task_id:"",title:"Meet",duration:25,recurrence:"daily",until_date:today,starts_at:"2020-01-01T10:00"});
  await add(api.libraryAction,{intent:"library-note-create",id:randomUUID(),title:"New note",body:"Private note body"});
  await add(api.libraryAction,{intent:"library-bookmark-create",id:randomUUID(),title:"Useful",url:"https://example.org/"});
  await add(api.routineAction,{intent:"routine-habit-create",id:habit,name:"Walk",weekly_goal:3});
  await add(api.routineAction,{intent:"routine-journal-save",day:today,revision:0,body:"Private journal body"});
  await add(api.financeAction,{intent:"finance-save-transaction",id:randomUUID(),posted_on:today,kind:"income",name:"Private payer",amount:"27.99"});
  const start = Date.parse(today + "T08:00:00+08:00");
  await db.prepare("INSERT INTO focus_sessions(id,kind,started_at,elapsed_ms,ended_at) VALUES (?, 'stopwatch', ?, 120000, ?)").bind(randomUUID(),start,start+120000).run();
  const before = await view();
  assert.equal(before.tasks[0].deadline,today+"T15:00");
  assert.deepEqual(before.agenda.map(a=>a.title),["Meet","Work","Deliver"]);
  const calendarOnly = await api.loadDashboard(db,[{id:"calendar",wide:false}],clock,settings);
  assert.deepEqual(calendarOnly.agenda.at(-1),{kind:"deadline",title:"Deliver",start:today+"T15:00"});
  assert.equal(before.projects[0].completed,0);
  assert.equal(before.upcoming.length,3);
  assert.equal(before.finance.income,2799);
  assert.equal(before.habits[0].done,false);
  assert.deepEqual(before.journalDays,[today]);
  assert.equal(before.notes[0].title,"New note");
  assert.equal(before.bookmarks[0].url,"https://example.org/");
  assert.deepEqual(before.focus,{count:1,elapsed:120000});
  assert.doesNotMatch(JSON.stringify(before),/Private/);
  await add(api.routineAction,{intent:"routine-habit-checkin",id:habit,day:today,revision:0,completed:1});
  await add(api.planningAction,{intent:"complete",id,revision:0});
  const after = await view();
  assert.equal(after.tasks.length,0);
  assert.ok(!after.agenda.some((item) => item.kind === "deadline"));
  assert.equal(after.projects[0].completed,1);
  assert.equal(after.completed,1);
  assert.deepEqual(after.upcoming.map(a=>a.title),["Meet"]);
  const privateView = await api.loadDashboard(db,[{id:"journal",wide:false}],clock,settings);
  assert.doesNotMatch(JSON.stringify(privateView),/Walk|New note|Useful|2799/);
});
