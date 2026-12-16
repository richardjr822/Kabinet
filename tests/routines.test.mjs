import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import { unstable_splitSqlQuery } from "wrangler";

const habitId = "00000000-0000-4000-8000-000000000001";
const otherHabitId = "00000000-0000-4000-8000-000000000002";
const today = "2026-12-14";
let routines;
let migration;

before(async () => {
  const { outputFiles: [bundle] } = await build({
    entryPoints: [fileURLToPath(new URL("../app/routines.server.ts", import.meta.url))],
    bundle: true,
    format: "esm",
    platform: "node",
    write: false,
  });
  routines = await import(`data:text/javascript;base64,${Buffer.from(bundle.contents).toString("base64")}`);
  const root = new URL("../migrations/", import.meta.url);
  migration = [];
  for (const name of (await readdir(root)).filter(n => n.endsWith(".sql")).sort()) {
    migration.push(...unstable_splitSqlQuery(await readFile(new URL(name, root), "utf8")));
  }
});

async function fixture(t, clock = `${today}T12:00:00+08:00`) {
  const mf = new Miniflare(convertV4MiniflareOptions({
    modules: true,
    script: "export default { fetch() { return new Response() } }",
    d1Databases: ["DB"],
  }));
  t.after(() => mf.dispose());
  const db = await mf.getD1Database("DB");
  await db.batch(migration.map((sql) => db.prepare(sql)));
  t.mock.timers.enable({ apis: ["Date"], now: new Date(clock) });

  function action(intent, fields) {
    const form = new FormData();
    form.set("intent", `routine-${intent}`);
    for (const [name, value] of Object.entries(fields)) form.set(name, String(value));
    return routines.routineAction(db, form);
  }

  return {
    db,
    action,
    setClock: (clock) => t.mock.timers.setTime(Date.parse(clock)),
    createHabit: (fields = {}) => action("habit-create", {
      id: habitId, name: "Stretch", weekly_goal: 3, prompt_time: "", ...fields,
    }),
    checkIn: (day, revision = 0, completed = 1, id = habitId) => action("habit-checkin", { id, day, revision, completed }),
    habits: (day = today, params = {}) => routines.loadRoutines(db, new URLSearchParams({ view: "habits", ...params }), day),
    journal: (params = {}) => routines.loadRoutines(db, new URLSearchParams({ view: "journal", ...params }), today),
    saveJournal: (day, body, revision = 0) => action("journal-save", { day, body, revision }),
    summary: (day = today) => routines.loadRoutineSummary(db, day),
  };
}

test("weekly progress resets at Manila midnight on Monday while the daily streak continues", async (t) => {
  const workspace = await fixture(t, "2026-12-11T07:00:00+08:00");
  assert.deepEqual(await workspace.createHabit(), { saved: true });
  assert.equal((await workspace.checkIn("2026-12-10")).status, 409);

  workspace.setClock("2026-12-13T15:59:59Z");
  for (const day of ["2026-12-11", "2026-12-12", "2026-12-13"]) {
    assert.deepEqual(await workspace.checkIn(day), { saved: true });
  }
  assert.equal((await workspace.checkIn(today)).status, 400);
  const [sunday] = (await workspace.habits("2026-12-13")).habits;
  assert.equal(sunday.started_on, "2026-12-11");
  assert.equal(sunday.thisWeek, 3);
  assert.equal(sunday.currentStreak, 3);
  assert.equal(sunday.bestStreak, 3);

  workspace.setClock("2026-12-13T16:00:00Z");
  const [monday] = (await workspace.habits()).habits;
  assert.deepEqual(monday.today, { day: today, completed: 0, revision: 0 });
  assert.equal(monday.thisWeek, 0);
  assert.equal(monday.currentStreak, 3);
  assert.deepEqual(await workspace.checkIn(today), { saved: true });
  const [checked] = (await workspace.habits()).habits;
  assert.equal(checked.thisWeek, 1);
  assert.equal(checked.currentStreak, 4);
  assert.equal(checked.bestStreak, 4);

  workspace.setClock("2026-12-16T07:00:00+08:00");
  const [wednesday] = (await workspace.habits("2026-12-16")).habits;
  assert.equal(wednesday.currentStreak, 0);
  assert.equal(wednesday.bestStreak, 4);
  assert.deepEqual(await workspace.checkIn("2026-12-13", 1, 0), { saved: true });
  assert.equal((await workspace.habits("2026-12-16")).habits[0].bestStreak, 2);
});

test("habit history clamps the month and check-in retries cannot undo a newer toggle", async (t) => {
  const workspace = await fixture(t, "2026-11-30T23:59:00+08:00");
  assert.deepEqual(await workspace.createHabit(), { saved: true });
  assert.deepEqual(await workspace.checkIn("2026-11-30"), { saved: true });
  workspace.setClock("2026-12-01T00:00:00+08:00");
  assert.deepEqual(await workspace.createHabit({ id: otherHabitId, name: "Read" }), { saved: true });
  assert.deepEqual(await workspace.checkIn("2026-12-01"), { saved: true });
  assert.deepEqual(await workspace.checkIn("2026-12-01"), { saved: true });
  assert.deepEqual(await workspace.checkIn("2026-12-01", 1, 0), { saved: true });
  assert.equal((await workspace.checkIn("2026-12-01")).status, 409);

  const november = await workspace.habits("2026-12-01", { habit: habitId, month: "2026-11" });
  assert.equal(november.selectedId, habitId);
  assert.equal(november.month, "2026-11");
  assert.deepEqual(november.checkins, [{ day: "2026-11-30", completed: 1, revision: 1 }]);
  const december = await workspace.habits("2026-12-01", { habit: habitId, month: "2027-01" });
  assert.equal(december.month, "2026-12");
  assert.deepEqual(december.checkins, [{ day: "2026-12-01", completed: 0, revision: 2 }]);
  assert.equal((await workspace.habits("2026-12-01", { habit: otherHabitId, month: "2026-11" })).month, "2026-12");
});

test("habit edits use revisions, validate goal and reminder time, and delete check-in history", async (t) => {
  const workspace = await fixture(t);
  assert.equal((await workspace.createHabit({ weekly_goal: 8 })).status, 400);
  assert.equal((await workspace.createHabit({ prompt_time: "24:00" })).status, 400);
  assert.equal((await workspace.createHabit({ name: "  " })).status, 400);
  assert.deepEqual(await workspace.createHabit({ name: " Stretch " }), { saved: true });
  assert.deepEqual(await workspace.createHabit(), { saved: true });
  assert.deepEqual(await workspace.checkIn(today), { saved: true });

  const write = { id: habitId, revision: 0, name: "Morning stretch", weekly_goal: 5, prompt_time: "08:30" };
  assert.deepEqual(await workspace.action("habit-update", write), { saved: true });
  assert.deepEqual(await workspace.action("habit-update", write), { saved: true });
  assert.equal((await workspace.action("habit-update", { ...write, name: "Other device edit" })).status, 409);
  assert.equal((await workspace.action("habit-delete", { id: habitId, revision: 0, history_revision: 1 })).status, 409);
  const [habit] = (await workspace.habits()).habits;
  assert.equal(habit.name, write.name);
  assert.equal(habit.weekly_goal, write.weekly_goal);
  assert.equal(habit.prompt_time, write.prompt_time);
  assert.equal(habit.revision, 1);
  assert.equal(habit.today.completed, 1);
  assert.equal(habit.history_revision, 1);
  assert.deepEqual(await workspace.checkIn(today, 1, 0), { saved: true });
  assert.equal((await workspace.action("habit-delete", { id: habitId, revision: 1, history_revision: habit.history_revision })).status, 409);
  assert.equal((await workspace.habits()).habits[0].history_revision, 2);

  for (let attempt = 0; attempt < 2; attempt++) {
    assert.deepEqual(await workspace.action("habit-delete", { id: habitId, revision: 1, history_revision: 2 }), { saved: true });
  }
  assert.deepEqual((await workspace.habits()).habits, []);
  assert.equal(await workspace.db.prepare("SELECT COUNT(*) AS count FROM habit_checkins").first("count"), 0);
  assert.equal((await workspace.checkIn(today)).status, 409);
});

test("journal enforces Manila dates and preserves the winning revision when devices save competing drafts", async (t) => {
  const workspace = await fixture(t, "2026-12-13T15:59:59Z");
  assert.equal((await workspace.saveJournal(today, "Too early")).status, 400);
  workspace.setClock("2026-12-13T16:00:00Z");
  for (const day of ["2026-12-15", "2026-02-29", "0000-01-01"]) {
    assert.equal((await workspace.saveJournal(day, "Invalid date")).status, 400);
  }
  for (const body of [" ", "A\0B", "x".repeat(30_001)]) {
    assert.equal((await workspace.saveJournal(today, body)).status, 400);
  }

  const original = "  A private entry.\n\nSecond paragraph.  ";
  const competing = await Promise.all([
    workspace.saveJournal(today, original), workspace.saveJournal(today, "Draft from another device"),
  ]);
  assert.equal(competing.filter((result) => result.saved).length, 1);
  assert.equal(competing.filter((result) => result.status === 409).length, 1);
  const winner = competing[0].saved ? original : "Draft from another device";
  assert.deepEqual((await workspace.journal({ day: "2026-12-15" })).entry, { day: today, body: winner, revision: 1 });
  assert.deepEqual(await workspace.saveJournal(today, winner), { saved: true, revision: 1 });

  assert.deepEqual(await workspace.saveJournal(today, original + "\nThird paragraph.", 1), { saved: true, revision: 2 });
  assert.equal((await workspace.saveJournal(today, "A stale edit", 1)).status, 409);
  assert.deepEqual((await workspace.journal()).entry, { day: today, body: original + "\nThird paragraph.", revision: 2 });
  assert.deepEqual(await workspace.saveJournal("2026-12-13", "Yesterday's entry"), { saved: true, revision: 1 });
  assert.equal((await workspace.journal({ day: "2026-12-13" })).entry.body, "Yesterday's entry");
});

test("journal browse and literal search paginate by date without returning other entries' text", async (t) => {
  const workspace = await fixture(t);
  const dates = Array.from({ length: 22 }, (_, index) => `2026-11-${String(22 - index).padStart(2, "0")}`);
  for (const day of dates) {
    assert.deepEqual(await workspace.saveJournal(day, "Contains an unusual tag %_"), { saved: true, revision: 1 });
  }
  assert.deepEqual(await workspace.saveJournal(today, "Something else"), { saved: true, revision: 1 });

  const recent = await workspace.journal();
  assert.deepEqual(recent.browse, { days: [today, ...dates.slice(0, 19)], more: true });
  assert.deepEqual((await workspace.journal({ before: recent.browse.days.at(-1) })).browse, { days: dates.slice(19), more: false });
  assert.deepEqual(await workspace.action("journal-search", { query: "  TAG %_  ", before: "" }), {
    saved: true, search: { days: dates.slice(0, 20), more: true },
  });
  assert.deepEqual(await workspace.action("journal-search", { query: "%_", before: dates[19] }), {
    saved: true, search: { days: dates.slice(20), more: false },
  });
  assert.deepEqual(await workspace.action("journal-search", { query: "' OR 1=1 --", before: "" }), {
    saved: true, search: { days: [], more: false },
  });
  assert.equal((await workspace.action("journal-search", { query: "", before: "" })).status, 400);
  assert.equal((await workspace.action("journal-search", { query: "%_", before: "2026-12-15" })).status, 400);
  assert.equal(JSON.stringify(recent).includes("unusual tag"), false);
  assert.deepEqual(await workspace.summary(), { habits: [], completed: 0, total: 0, journalDays: [today] });
});

test("a journal search can refresh two loaded pages after edits to other dates", async (t) => {
  const workspace = await fixture(t);
  const dates = Array.from({ length: 203 }, (_, index) =>
    new Date(Date.UTC(2026, 10, 30 - index)).toISOString().slice(0, 10));
  const otherDay = "2026-12-01";
  await workspace.db.batch(dates.map((day) => workspace.db.prepare(
    "INSERT INTO journal_entries (day, body, updated_at, revision) VALUES (?, ?, ?, 1)",
  ).bind(day, "Field notes from a sample day", Date.now())));
  await workspace.saveJournal(today, "Current entry");
  await workspace.saveJournal(otherDay, "Unrelated entry");
  const open = await workspace.journal();
  const search = (before, extra = {}) => workspace.action("journal-search", { query: "field notes", before, ...extra });
  const first = await search("");
  assert.deepEqual(first.search, { days: dates.slice(0, 20), more: true });
  assert.deepEqual((await search(first.search.days.at(-1))).search, { days: dates.slice(20, 40), more: true });

  assert.deepEqual(await workspace.saveJournal(dates[22], "Revised entry", 1), { saved: true, revision: 2 });
  assert.deepEqual(await workspace.saveJournal(otherDay, "Revised field notes", 1), { saved: true, revision: 2 });
  assert.deepEqual(await workspace.journal(), open);

  const expected = [otherDay, ...dates.filter((day) => day !== dates[22])];
  const refreshed = await search("", { limit: 40 });
  assert.deepEqual(refreshed, { saved: true, search: { days: expected.slice(0, 40), more: true } });
  assert.deepEqual((await search(refreshed.search.days.at(-1))).search, { days: expected.slice(40, 60), more: true });
  const window = (await search("", { limit: 200 })).search;
  assert.deepEqual(window, { days: expected.slice(0, 200), more: true });
  assert.deepEqual((await search(window.days.at(-1), { limit: 20 })).search, { days: expected.slice(200), more: false });
  for (const limit of [0, 201, -1, 1.5]) assert.equal((await search("", { limit })).status, 400);
});

test("journal reminder times persist, reject stale changes, and can be cleared", async (t) => {
  const workspace = await fixture(t);
  const prompt = (prompt_time, revision) => workspace.action("journal-prompt", { prompt_time, revision });
  assert.deepEqual((await workspace.journal()).settings, { prompt_time: null, revision: 0 });
  assert.equal((await prompt("18:62", 0)).status, 400);
  assert.deepEqual(await prompt("21:30", 0), { saved: true });
  assert.deepEqual(await prompt("21:30", 0), { saved: true });
  assert.equal((await prompt("20:30", 0)).status, 409);
  assert.deepEqual((await workspace.journal()).settings, { prompt_time: "21:30", revision: 1 });
  assert.deepEqual(await prompt("", 1), { saved: true });
  assert.deepEqual((await workspace.journal()).settings, { prompt_time: null, revision: 2 });
});
