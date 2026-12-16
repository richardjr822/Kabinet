// Run against a local production build. All records, authentication and provider traffic are synthetic.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { performance } from "node:perf_hooks";
import { fileURLToPath } from "node:url";
import { runInThisContext } from "node:vm";
import { build } from "esbuild";
import { workspace } from "../tests/workspace-fixture.mjs";

const origin = "https://kabinet.example.invalid";
const clock = "2030-05-01T09:00";
const instant = new Date(clock + ":00+08:00");
const today = new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10);
const recurringStart = today < "2030-04-01" ? today.slice(0, 7) + "-01" : "2030-04-01";
const chat = "00000000-0000-4000-8000-000000000001";
const { outputFiles: [bundle] } = await build({
  stdin: {
    contents: `
      export { loader } from "./app/routes/workspace.tsx";
      export { libraryAction } from "./app/library.server.ts";
      export { routineAction } from "./app/routines.server.ts";
      export { assistantRequest } from "./workers/assistant.ts";
      export { dispatchReminders, deliverReminder } from "./workers/reminders.ts";
    `,
    resolveDir: fileURLToPath(new URL("../", import.meta.url)),
  },
  bundle: true, packages: "external", platform: "node", format: "cjs", write: false,
  loader: { ".css": "empty" },
});
const module = { exports: {} };
runInThisContext("(function(require,module,exports){" + bundle.text + "\n})")(
  createRequire(import.meta.url), module, module.exports,
);
const { loader, libraryAction, routineAction, assistantRequest, dispatchReminders, deliverReminder } = module.exports;
const profiles = {
  empty: { tasks: 0, projects: 0, notes: 0, journal: 0, events: 0, devices: 0, turns: 0, commands: 0 },
  typical: { tasks: 150, projects: 12, notes: 250, journal: 365, events: 15, devices: 3, turns: 300, commands: 75 },
  large: { tasks: 5000, projects: 200, notes: 6000, journal: 2500, events: 200, devices: 8, turns: 10000, commands: 10000 },
};

async function seed(db, counts) {
  async function add(count, inserts) {
    if (!count) return;
    const sql = "WITH RECURSIVE ns(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM ns WHERE i<?) ";
    for (const insert of inserts) await db.prepare(sql + insert).bind(count).run();
  }
  await add(counts.projects, [
    "INSERT INTO projects(id,name) SELECT printf('project-%d',i),printf('Fixture project %d',i) FROM ns",
    "INSERT INTO milestones(id,project_id,title) SELECT printf('milestone-%d',i),printf('project-%d',i),'Fixture milestone' FROM ns",
  ]);
  await add(counts.tasks, [`INSERT INTO tasks(id,title,project_id,deadline)
    SELECT printf('task-%d',i),printf('Fixture task %d',i),
      printf('project-%d',1+(i-1)%${Math.max(1, counts.projects)}),
      CASE WHEN i%5=0 THEN '2030-05-01T09:10' WHEN i%5=1 THEN '${today}T18:00' END FROM ns`]);
  await add(counts.notes, [`INSERT INTO library_notes(id,title,body,updated_at)
    SELECT printf('00000000-0000-4000-8001-%012d',i),printf('Fixture note %d',i),
      printf('%01024d',i) || CASE WHEN i%100=0 THEN ' rare aggregate marker' ELSE '' END,i FROM ns`]);
  await add(counts.journal, [`INSERT INTO journal_entries(day,body,updated_at,revision)
    SELECT date('${today}','+1 day','-' || i || ' days'),printf('%02048d',i)
      || CASE WHEN i%100=0 THEN ' rare aggregate marker' ELSE '' END,i,1 FROM ns`]);
  await add(counts.events, [`INSERT INTO calendar_entries(id,kind,title,starts_at,duration,recurrence)
    SELECT printf('event-%d',i),'event','Fixture daily event','${recurringStart}T09:10',30,'daily' FROM ns`]);
  await add(counts.devices, [`INSERT INTO reminder_push_devices(id,endpoint,p256dh,auth,version)
    SELECT printf('device-%d',i),'https://fcm.googleapis.com/fcm/send/phase5-' || i,'fixture','fixture','1' FROM ns`]);
  if (counts.devices) await db.prepare("UPDATE reminder_settings SET push=1 WHERE feature IN ('task','event')").run();
  await add(counts.turns, [`INSERT INTO assistant_turns(chat,provider,prompt,reply,created_at)
    SELECT CASE WHEN i%2=0 THEN '${chat}' ELSE printf('00000000-0000-4000-8002-%012d',i%999) END,
      'Fixture',printf('%0200d',i),printf('%01024d',i),i FROM ns`]);
  await add(counts.commands, [`INSERT INTO assistant_commands
    SELECT printf('00000000-0000-4000-8003-%012d',i),'Fixture command',i FROM ns`]);
  if (counts.commands) await db.prepare(`INSERT INTO assistant_changes
    (id,command_id,resource,record_id,label,before_json,after_json,verified)
    SELECT id,id,'library_notes','00000000-0000-4000-8001-000000000001','Fixture note',
      json_object('id','00000000-0000-4000-8001-000000000001','title','Old title','body',printf('%01024d',rowid),'revision',0),
      json_object('id','00000000-0000-4000-8001-000000000001','title','New title','body',printf('%01024d',rowid),'revision',1),
      1 FROM assistant_commands`).run();
}

function meter(db) {
  const stats = { calls: 0, statements: 0, reads: 0, writes: 0 };
  const underlying = new WeakMap();
  const record = (result) => {
    stats.statements++;
    stats.reads += result.meta.rows_read;
    stats.writes += result.meta.rows_written;
    return result;
  };
  function wrap(statement) {
    const counted = {
      bind: (...values) => wrap(statement.bind(...values)),
      async all() { stats.calls++; return record(await statement.all()); },
      async run() { stats.calls++; return record(await statement.run()); },
      async first(column) {
        // first() omits D1 metadata. Run the same statement via all() and take the first row.
        const first = (await counted.all()).results[0];
        return first ? (column ? first[column] : first) : null;
      },
    };
    underlying.set(counted, statement);
    return counted;
  }
  return {
    stats,
    db: {
      prepare: (sql) => wrap(db.prepare(sql)),
      async batch(list) {
        stats.calls++;
        return (await db.batch(list.map((item) => underlying.get(item)))).map(record);
      },
    },
  };
}

const round = (value) => Math.round(value * 100) / 100;
const bytes = (value) => Buffer.byteLength(typeof value === "string" ? value : JSON.stringify(value));
function percentile(values, p) {
  return round(values.slice().sort((a, b) => a - b)[Math.ceil(values.length * p) - 1]);
}
async function measure(operation, count = 7, warmup = true) {
  if (warmup) await operation();
  const samples = [];
  let result;
  for (let i = 0; i < count; i++) {
    const wall = performance.now();
    const start = process.cpuUsage();
    result = await operation();
    const cpu = process.cpuUsage(start);
    samples.push({ wall: performance.now() - wall, cpu: (cpu.user + cpu.system) / 1000 });
  }
  const stats = (metric) => count === 1 ? round(samples[0][metric]) :
    [percentile(samples.map((s) => s[metric]), 0.5), percentile(samples.map((s) => s[metric]), 0.9)];
  return { n: count, wallMs: stats("wall"), nodeCpuMs: stats("cpu"), ...result };
}

function assistantRequestFor(body) {
  return new Request(origin + "/api/assistant", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  });
}
const delta = 'data: {"type":"response.output_text.delta","delta":"' + "s".repeat(64) + '"}\n\n';
const completed = 'data: {"type":"response.completed","response":{"status":"completed","output":[]}}\n\n';
const payload = new TextEncoder().encode(delta.repeat(256) + completed);
function provider() {
  let offset = 0;
  const stream = new ReadableStream({
    pull(controller) {
      if (offset === payload.length) {
        controller.close();
        return;
      }
      controller.enqueue(payload.slice(offset, offset + 512));
      offset = Math.min(offset + 512, payload.length);
    },
  });
  return new Response(stream, { headers: { "Content-Type": "text/event-stream" } });
}

for (const [profile, counts] of Object.entries(profiles)) {
  let dispose;
  try {
    const { db, mf, token } = await workspace({ after(fn) { dispose = fn; } }, {
      bindings: { OPENAI_API_KEY: "phase5-fixture", OPENAI_MODEL: "offline-fixture" }, provider,
    });
    await seed(db, counts);
    const { meta: { size_after: databaseBytes } } = await db.prepare("SELECT 1").all();
    const http = async (path, body) => {
      const headers = { "Cf-Access-Jwt-Assertion": token, Origin: origin };
      if (body) headers["Content-Type"] = "application/json";
      const response = await mf.dispatchFetch(origin + path, {
        headers, method: body ? "POST" : "GET", body: body ? JSON.stringify(body) : undefined,
      });
      assert.equal(response.status, 200);
      const text = await response.text();
      if (body?.op === "send") assert.match(text, /"done":/);
      return { bytes: bytes(text) };
    };
    const html = (view) => () => http("/?view=" + view);
    const scenarios = { firstDashboard: await measure(html("dashboard"), 1, false) };
    const operations = {
      dashboard: html("dashboard"),
      dashboardSync: () => http("/_root.data?view=dashboard"),
      tasks: html("tasks"),
      calendar: html("calendar"),
      note: () => http("/?view=notes&note=00000000-0000-4000-8001-000000000001"),
      journal: () => http("/?view=journal&day=" + today),
      chatSync: () => http("/api/assistant", { op: "state", section: "Chat", latestTurn: counts.turns }),
      recovery: () => http("/api/assistant", { op: "state", section: "Recovery" }),
    };
    for (const [name, operation] of Object.entries(operations)) scenarios[name] = await measure(operation);

    const metered = (fn) => async () => {
      const measured = meter(db);
      const data = await fn(measured.db);
      return { ...measured.stats, bytes: bytes(data) };
    };
    for (const view of ["dashboard", "tasks", "calendar", "notes", "journal"]) {
      scenarios[view + "Loader"] = await measure(metered((db) => loader({
        request: new Request(origin + "/?view=" + view), context: { db, pushPublicKey: null, emailAvailable: false },
      })));
    }
    const localState = (section, extra) => metered(async (db) => {
      const response = await assistantRequest(db, new Map(), assistantRequestFor({ op: "state", section, ...extra }));
      assert.equal(response.status, 200);
      return response.text();
    });
    const loaderScenarios = {
      noteSearch: metered((db) => libraryAction(db, new URLSearchParams({
        intent: "library-search", kind: "note", query: "rare aggregate marker",
      }))),
      journalSearch: metered((db) => routineAction(db, new URLSearchParams({
        intent: "routine-journal-search", query: "rare aggregate marker", before: "",
      }))),
      chat: localState("Chat", { chat }),
      chatUnchanged: localState("Chat", { chat, latestTurn: counts.turns }),
      recoveryFirst: localState("Recovery", { page: 0 }),
      recoveryDeep: localState("Recovery", { page: Math.max(0, Math.floor(counts.commands / 5) - 1) }),
    };
    for (const [name, operation] of Object.entries(loaderScenarios)) scenarios[name] = await measure(operation);

    const queue = [];
    const cron = async () => {
      const measured = meter(db);
      await dispatchReminders(measured.db, { sendBatch: async (jobs) => queue.push(...jobs) },
        instant, { push: true, email: false });
      return { ...measured.stats, jobs: queue.length };
    };
    scenarios.cronFirst = await measure(cron, 1, false);
    scenarios.cronSteady = await measure(async () => {
      const measured = meter(db);
      // This non-due minute measures candidate work without writing any further leases.
      await dispatchReminders(measured.db, { sendBatch() { assert.fail("Unexpected handoff"); } },
        new Date("2030-05-01T02:00:00+08:00"), { push: true, email: false });
      return measured.stats;
    });
    if (queue.length) {
      const measured = meter(db);
      let handoffs = 0;
      scenarios.consumerFive = await measure(async () => {
        for (const { body } of queue.slice(0, 5)) {
          await deliverReminder(measured.db, body, async (_channel, _alert, _device, claim) => {
            if (!(await claim())) return "canceled";
            handoffs++;
            return "sent";
          }, instant);
        }
        return { ...measured.stats, handoffs };
      }, 1, false);
    }
    scenarios.stream = await measure(() => http("/api/assistant", {
      op: "send", requestId: crypto.randomUUID(), providerRevision: 0, mode: "ask", area: "tasks", chat, prompt: "Summarize synthetic plans.",
    }));
    if (counts.commands) {
      const latest = await db.prepare("SELECT id FROM assistant_commands ORDER BY rowid DESC LIMIT 1").first("id");
      scenarios.clearRecovery = await measure(metered(async (db) => {
        const response = await assistantRequest(db, new Map(), assistantRequestFor({ op: "clear", latest }));
        assert.equal(response.status, 200);
        return response.text();
      }), 1, false);
    }
    console.log(JSON.stringify({ profile, counts, databaseBytes, scenarios }));
  } finally {
    await dispose?.();
  }
}
