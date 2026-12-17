import assert from "node:assert/strict";
import { generateKeyPairSync, randomBytes, randomUUID } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { endpoint, workspace } from "./workspace-fixture.mjs";

test("built Worker cannot opt into development access on loopback", async (t) => {
  const { mf, token } = await workspace(t, {bindings:{LOCAL_WORKSPACE:"enabled",KABINET_LOCAL_FIXTURES:"1"}});
  for (const path of ["/", "/_root.data?view=journal"]) {
    const response = await mf.dispatchFetch("http://127.0.0.1:5187" + path);
    assert.equal(response.status,403);
    assert.match(response.headers.get("Cache-Control"), /private, no-store/);
  }
  const response = await assistantClient(mf, token)({ op: "state", section: "settings" });
  assert.deepEqual((await response.json()).providers, []);
});

test("Pip is available across views and workspace preferences open independently of AI", async (t) => {
  const { token, visit } = await workspace(t);
  const read = async (path) => (await visit(token, null, undefined, path)).text;
  for (const path of ["/", "/?view=tasks", "/?view=assistant", "/?view=settings"]) {
    const html = await read(path);
    assert.equal(html.match(/aria-label="Chat with Pip"/g)?.length, 1);
    assert.match(html, /<dialog[^>]*id="pip"/);
    assert.doesNotMatch(html, /href="\/\?view=assistant"/);
  }
  const general = await read("/?view=settings");
  for (const label of ["Personalization", "Wallpaper", "Customize dashboard", "Notifications"]) {
    assert.ok(general.includes(label));
  }
  assert.doesNotMatch(general, /Loading settings|Reminder settings/);
  assert.match(await read("/?view=settings&section=notifications"), /Reminder settings/);
  assert.match(await read("/?view=settings&section=assistant"), /Loading (<!-- -->)?settings/);
});

test("workspace forms accept maximum Unicode notes but reject oversized and malformed bodies", async (t) => {
  const { db, mf, token, visit } = await workspace(t);
  const origin = "https://kabinet.example.invalid";
  const note = { intent: "library-note-create", id: randomUUID(), title: "Long note", body: "界".repeat(50000) };
  assert.equal((await visit(token, note)).status, 303);
  for (const [type, body, status] of [
    ["application/x-www-form-urlencoded", "intent=create&title=" + "a".repeat(524288), 413],
    ["multipart/form-data", "missing boundary", 400],
    ["application/json", "{}", 400],
  ]) {
    const response = await mf.dispatchFetch(origin + "/?index", { method: "POST", body,
      headers: { Origin: origin, "Cf-Access-Jwt-Assertion": token, "Content-Type": type, Accept: "text/html" } });
    await response.text();
    assert.equal(response.status, status);
    assert.equal(response.headers.get("Referrer-Policy"), "no-referrer");
    assert.equal(response.headers.get("Content-Security-Policy"), "frame-ancestors 'none'");
    assert.equal(response.headers.get("X-Content-Type-Options"), "nosniff");
  }
  assert.equal(await db.prepare("SELECT count(*) n FROM tasks").first("n"), 0);
  assert.equal(await db.prepare("SELECT length(body) n FROM library_notes").first("n"), 50000);
});

test("built Worker isolates private records and syncs preferences across independently signed sessions", async (t) => {
  const { db, visit, sign, token, owner } = await workspace(t);
  const other = await sign("not-owner@example.invalid");
  const laptop = await sign(owner);
  const read = (session, path) => visit(session, null, undefined, path);
  const today = new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10);
  const journal = { intent: "routine-journal-save", day: today, revision: "0", body: "Confidential reflection" };
  const note = { intent: "library-note-create", id: randomUUID(), title: "Public title", body: "Private note text" };
  const tx = { intent: "finance-save-transaction", id: randomUUID(), kind: "expense",
    amount: "10.25", name: "Sensitive merchant", posted_on: today };
  for (const action of [journal, note, tx]) {
    assert.equal((await visit(other, action)).status, 403);
    assert.equal((await visit(token, action)).status, 303);
  }
  const noteUrl = "/?view=notes&note=" + note.id;
  for (const path of ["/", "/?view=journal", noteUrl, "/?view=finances", "/_root.data?view=journal"]) {
    for (const session of [null, other]) {
      const response = await read(session, path);
      assert.equal(response.status, 403);
      assert.doesNotMatch(response.text, /Confidential reflection|Private note text|Sensitive merchant/);
    }
  }
  const home = await read(laptop, "/");
  assert.match(home.text, /Public title/);
  assert.doesNotMatch(home.text, /Confidential reflection|Private note text|Sensitive merchant/);
  assert.match((await read(laptop, noteUrl)).text, /Private note text/);
  assert.match((await read(laptop, "/?view=journal")).text, /Confidential reflection/);
  assert.match((await read(laptop, "/?view=finances")).text, /Sensitive merchant/);
  assert.equal((await visit(laptop, { ...journal, body: "Stale" })).status, 409);
  assert.equal(await db.prepare("SELECT body FROM journal_entries WHERE day = ?").bind(today).first("body"), journal.body);
  const prefs = { intent: "dashboard-save", layout: '[{"id":"journal","wide":true}]',
    revision: "0", theme: "lake", wallpaper: "plain", appearance: "dark" };
  assert.equal((await visit(token, prefs)).status, 303);
  assert.equal((await visit(laptop, { ...prefs, theme: "plum" })).status, 409);
  const synced = await read(laptop, "/");
  assert.match(synced.text, /data-theme="lake" data-appearance="dark" data-wallpaper="plain"/);
  assert.match(synced.text, /widget-journal" data-wide="true"/);
  assert.doesNotMatch(synced.text, /Public title|Private note text|Confidential reflection|Sensitive merchant/);
  assert.equal((await visit(token, {intent:"reminder-settings",feature:"habit",email:"1",
    in_app:"1",push:"0",revision:"0",lead_minutes:"15",quiet_start:"",quiet_end:""})).status,400);
});

test("built Worker enforces owner access and keeps the task deadline through a move and undo", async (t) => {
  const { db, visit, sign, token, owner } = await workspace(t);
  const task = { intent: "create", id: randomUUID(), title: "Fixture deadline", deadline: "2030-06-01T18:00" };
  for (const denied of [null, await sign("other@example.invalid"), await sign(owner, "wrong-app")]) {
    assert.equal((await visit(denied)).status, 403);
    assert.equal((await visit(denied, task)).status, 403);
  }
  assert.equal((await visit(token, task, "https://other.example.invalid")).status, 403);
  assert.equal(await db.prepare("SELECT count(*) FROM tasks").first("count(*)"), 0);
  const project = randomUUID();
  assert.equal((await visit(token, { intent: "create-project", id: project, name: "Fixture project" })).status, 303);
  task.project_id = project;
  assert.equal((await visit(token, task)).status, 303);
  const secondDevice = await sign(owner);
  for (const path of ["/", "/?view=tasks", "/?view=board", "/?view=projects", "/?view=calendar&day=2030-06-01"]) {
    const page = await visit(secondDevice, null, undefined, path);
    assert.equal(page.status, 200, path);
    assert.match(page.text.split("<script")[0], /Fixture deadline/, path);
  }

  const id = randomUUID();
  const original = "2030-06-01T10:00";
  const moved = "2030-06-01T14:00";
  async function check(form, expected) {
    assert.equal((await visit(token, { id, ...form })).status, 303);
    const entry = await db.prepare("SELECT starts_at, deadline, tasks.revision FROM calendar_entries JOIN tasks ON tasks.id = task_id WHERE calendar_entries.id = ?")
      .bind(id).first();
    assert.deepEqual(entry, { starts_at: expected, deadline: task.deadline, revision: 0 });
  }
  await check({
    intent: "calendar-create", kind: "session", task_id: task.id, title: "Fixture session",
    duration: "30", recurrence: "none", until_date: "", starts_at: original,
  }, original);
  await check({ intent: "calendar-move", revision: "0", starts_at: moved }, moved);
  const move = await db.prepare("SELECT id FROM calendar_moves WHERE entry_id = ?").bind(id).first();
  await check({ intent: "calendar-undo", revision: "1", move_id: move.id }, original);
});

function keyPair() {
  const { privateKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const { x, y, d } = privateKey.export({ format: "jwk" });
  const point = Buffer.concat([Buffer.from([4]), Buffer.from(x, "base64url"), Buffer.from(y, "base64url")]);
  return { publicKey: point.toString("base64url"), privateKey: d };
}

test("built cron and queue hold push in Manila quiet hours and hand off once after release", async (t) => {
  const vapid = keyPair();
  const requests = [];
  const { db, mf, visit, token, cron } = await workspace(t, {
    bindings: {
      VAPID_PUBLIC_KEY: vapid.publicKey, VAPID_PRIVATE_KEY: vapid.privateKey,
      VAPID_SUBJECT: "https://kabinet.example.invalid/",
    },
    push: (request) => {
      requests.push(request.headers);
      return new Response(null, { status: 201 });
    },
  });
  const worker = await mf.getWorker();
  const save = async (form) => assert.equal((await visit(token, form)).status, 303);
  await save({
    intent: "reminder-subscribe", endpoint, p256dh: keyPair().publicKey,
    auth: randomBytes(16).toString("base64url"),
  });
  const settings = {
    intent: "reminder-settings", feature: "task", in_app: "1", push: "1", email: "0", lead_minutes: "15",
  };
  const manila = (minutes) => new Date(Date.now() + (8 * 60 + minutes) * 60_000).toISOString().slice(0, 16);
  await save({ ...settings, revision: "0", quiet_start: manila(-5).slice(11), quiet_end: manila(5).slice(11) });
  await save({ intent: "create", id: randomUUID(), title: "Push fixture", deadline: manila(10) });
  assert.equal((await worker.scheduled({ cron })).outcome, "ok");
  const deliveries = () => db.prepare("SELECT state FROM reminder_deliveries").all().then((r) => r.results);
  assert.deepEqual(await deliveries(), []);
  await save({ ...settings, revision: "1", quiet_start: "", quiet_end: "" });
  // No page visits during dispatch, delivery or the following cron tick.
  assert.equal((await worker.scheduled({ cron })).outcome, "ok");
  for (let i = 0; i < 100 && (await deliveries())[0]?.state !== "sent"; i++) await delay(50);
  assert.deepEqual(await deliveries(), [{ state: "sent" }]);
  assert.equal((await worker.scheduled({ cron })).outcome, "ok");
  assert.deepEqual(await deliveries(), [{ state: "sent" }]);
  assert.equal(requests.length, 1);
  assert.equal(requests[0].get("content-encoding"), "aes128gcm");
  assert.ok(requests[0].get("authorization").endsWith("k=" + vapid.publicKey));
});

function simulatedResponse(delta, call) {
  const events = [
    { type: "response.output_text.delta", delta },
    { type: "response.completed", response: { status:"completed", output: call ? [
      { type: "function_call", name: call.name, arguments: JSON.stringify(call.arguments) },
    ] : [] } },
  ];
  return new Response(events.map(event => "data: " + JSON.stringify(event) + "\n\n").join(""),
    { headers: { "Content-Type": "text/event-stream" } });
}
function assistantClient(mf, token) {
  const origin = "https://kabinet.example.invalid";
  return (body, from = origin) => mf.dispatchFetch(origin + "/api/assistant", {
    headers: { Origin: from, "Content-Type":"application/json", "Cf-Access-Jwt-Assertion": token },
    method: "POST", body: JSON.stringify(body),
  });
}

test("missing primary or selected configuration never silently routes to secondary credentials", async (t) => {
  let calls = 0;
  const { db, mf, token } = await workspace(t, {
    bindings: { OPENAI_SECONDARY_API_KEY: randomUUID(), OPENAI_SECONDARY_MODEL: "stub-b" },
    provider: () => { calls++; return simulatedResponse("Stub B"); },
  });
  const send = assistantClient(mf, token);
  const request = { op: "send", requestId: randomUUID(), providerRevision: 0, area: "tasks", mode: "ask", prompt: "Plan my day" };
  assert.equal((await send(request)).status, 503);
  await db.prepare("UPDATE assistant_settings SET provider='OpenAI'").run();
  assert.equal((await send(request)).status, 503);
  assert.equal(calls, 0);
  assert.equal((await send({ op: "provider", provider: "OpenAI 2", revision: 0 })).status, 200);
  assert.equal((await send(request)).status, 409);
  assert.equal(calls, 0);
  assert.match(await (await send({ ...request, providerRevision: 1 })).text(), /"done":"Stub B"/);
  assert.equal(calls, 1);
});

test("Pip previews a shared weekly time in chat and commits four overnight events atomically", async t => {
  let calls = 0;
  const { db, mf, token } = await workspace(t, {
    bindings: { GROQ_API_KEY: "dummy" },
    provider: () => { calls++; return new Response("data: {}\n\n", {headers:{"Content-Type":"text/event-stream"}}); },
  });
  const send = assistantClient(mf, token);
  const prompt = "add these to my calendar this week.\n\nTuesday and Wed - Team A practice\n\nThurs - Fri - Team B practice\n\n8pm-12am both";
  const preview = { op:"send", mode:"ask", area:"tasks", prompt, targets:[], providerRevision:0, requestId:randomUUID() };
  const run = async request => (await (await send(request)).text()).trim().split("\n").map(line => JSON.parse(line)).at(-1);
  const count = () => db.prepare("SELECT count(*) n FROM calendar_entries").first("n");
  const result = await run(preview);
  assert.ok(result.schedule, result.error);
  assert.equal(await count(), 0);
  const { schedule } = result;
  assert.equal(schedule.length, 4);
  assert.deepEqual(schedule.map(item => item.title), ["Team A practice","Team A practice","Team B practice","Team B practice"]);
  assert.deepEqual(schedule.map(item => new Date(item.starts_at + "Z").getUTCDay()), [2,3,4,5]);
  assert.ok(schedule.every(item => item.starts_at.endsWith("T20:00") && item.duration === 240));
  const create = { ...preview, requestId:randomUUID(), mode:"create", area:"calendar_entries", scheduleStart:schedule[0].starts_at };
  assert.match((await run({...create, scheduleStart:"2000-01-01T20:00"})).error, /week/i);
  assert.equal(await count(), 0);
  await db.prepare("CREATE TRIGGER fail_third BEFORE INSERT ON calendar_entries WHEN NEW.title='Team B practice' BEGIN SELECT RAISE(ABORT,'forced'); END").run();
  assert.ok((await run(create)).error);
  assert.equal(await count(), 0);
  await db.prepare("DROP TRIGGER fail_third").run();
  assert.match((await run(create)).done, /Added 4/);
  assert.deepEqual((await db.prepare("SELECT title, starts_at, duration FROM calendar_entries WHERE kind='event' AND recurrence='none' ORDER BY starts_at").all()).results, schedule);
  assert.equal(await db.prepare("SELECT count(*) n FROM assistant_changes WHERE command_id=?").bind(create.requestId).first("n"),4);
  assert.equal((await send(create)).status,409);
  assert.match((await run({...create,requestId:randomUUID()})).error, /already/i);
  const ask = (prompt, chat) => run({ op:"send", mode:"auto", view:"calendar", providerRevision:0,
    requestId:randomUUID(), prompt, chat });
  const week = await ask("what is my schedule this week?");
  assert.ok(week.done, week.error);
  assert.deepEqual(week.done.match(/Team [AB] practice/g), schedule.map(item => item.title));
  assert.equal((await ask("check the calendar", week.chat)).done, week.done);
  const next = await ask("How about next week?", week.chat);
  assert.match(next.done, /Nothing scheduled/);
  assert.equal((await ask("check the calendar", week.chat)).done, next.done);
  assert.equal(await count(), 4);
  assert.equal(calls, 0);
});

test("Pip routes a plain chat message to the board, then updates only the named task", async t => {
  const task = randomUUID();
  const calls = [];
  const { db, mf, token } = await workspace(t, {
    bindings: { OPENAI_API_KEY: "stub", OPENAI_MODEL: "fixture" },
    provider: async request => {
      const { tools, input } = await request.json();
      const { records } = JSON.parse(input.at(-1).content);
      calls.push(tools[0]?.name);
      if (tools[0]?.name === "prepare_workspace") {
        assert.equal(records, undefined);
        return simulatedResponse("", {
          name: "prepare_workspace", arguments: { mode: "edit", lookups: [{ area: "tasks", query: "Proofread" }] },
        });
      }
      assert.deepEqual(records.map(row => row.title), ["Proofread"]);
      return simulatedResponse("", { name: "change_records", arguments: { changes: [
        { id: records[0].id, revision: records[0].revision, fields: [{ name: "status", value: "done" }] },
      ] } });
    },
  });
  await db.prepare("INSERT INTO tasks(id,title) VALUES (?,'Proofread'),(?,'Proofread · appendix')")
    .bind(task, randomUUID()).run();
  const send = assistantClient(mf, token);
  const response = await send({ op: "send", requestId: randomUUID(), mode: "auto", view: "calendar",
    providerRevision: 0, prompt: "Mark task Proofread done on my board" });
  assert.match(await response.text(), /"done":"Updated 1/);
  assert.deepEqual(calls, ["prepare_workspace", "change_records"]);
  assert.deepEqual((await db.prepare("SELECT id FROM tasks WHERE completed_at IS NOT NULL").all()).results, [{ id: task }]);
});

test("Pip uses Groq server-side, drops reasoning, and only commits a single completed tool call", async (t) => {
  const key = "stub-groq-" + randomUUID();
  let scenario = "chat";
  const observed = [];
  const { db, mf, token } = await workspace(t, {
    bindings: { GROQ_API_KEY: key },
    provider: async request => {
      const body = await request.json();
      observed.push({ url: request.url, authenticated: request.headers.get("Authorization") === "Bearer " + key, body });
      if (scenario === "limited") return new Response("private-provider-error", { status: 429 });
      const data = (delta, finish_reason = null) =>
        "data: " + JSON.stringify({ choices: [{ index: 0, delta, finish_reason }] }) + "\r\n\r\n";
      const args = JSON.stringify({ changes: [{ id: null, revision: null, fields: [{ name: "title", value: "Groq stub task" }] }] });
      const tool = { index: 0, id: "call1", type: "function", function: { name: "change_records", arguments: args.slice(0, 9) } };
      const event = scenario === "chat"
        ? data({ reasoning: "hidden-provider-field" }) + data({ content: "Hi " }) + data({ content: "there" }, "stop")
        : data({ tool_calls: [tool] }) +
          data({ tool_calls: [{ index: scenario === "multiple" ? 1 : 0, function: { arguments: args.slice(9) } }] }, "tool_calls");
      return new Response(event + (scenario === "partial" ? "" : "data: [DONE]\n\n"), {
        headers: { "Content-Type": "text/event-stream; charset=utf-8" },
      });
    },
  });
  const send = assistantClient(mf, token);
  const state = await (await send({ op: "state", section: "settings" })).json();
  assert.deepEqual(state.providers, ["Groq 120B", "Groq"]);
  assert.equal(state.selected, "Groq 120B");
  assert.ok(!JSON.stringify(state).includes(key));
  const run = async mode => {
    const reply = await (await send({ op: "send", requestId: randomUUID(), providerRevision: 0, area: "tasks",
      mode, prompt: mode === "ask" ? "Hello" : "Create a Groq stub task" })).text();
    assert.doesNotMatch(reply, /stub-groq-|private-provider-error|hidden-provider-field|Bearer /);
    return reply;
  };
  assert.match(await run("ask"), /"done":"Hi there"/);
  const first = observed[0];
  assert.equal(first.url, "https://api.groq.com/openai/v1/chat/completions");
  assert.equal(first.authenticated, true);
  assert.equal(first.body.model, "openai/gpt-oss-120b");
  assert.equal(first.body.stream, true);
  assert.equal(first.body.include_reasoning, false);
  assert.equal(first.body.tools, undefined);
  assert.equal(first.body.messages[0].role, "system");
  scenario = "limited";
  assert.match(await run("ask"), /rate limit/);
  for (scenario of ["partial", "multiple"]) assert.match(await run("create"), /"error"/);
  scenario = "complete";
  assert.match(await run("ask"), /"error"/);
  assert.equal(await db.prepare("SELECT count(*) n FROM tasks").first("n"), 0);
  assert.match(await run("create"), /"done":"Created 1/);
  assert.equal(observed.at(-1).body.tools[0].function.name, "change_records");
  assert.equal(await db.prepare("SELECT count(*) n FROM tasks WHERE title='Groq stub task'").first("n"), 1);
  assert.equal(await db.prepare("SELECT count(*) n FROM assistant_turns").first("n"), 2);
});

test("built assistant discards partial provider events and accepts completed multiline SSE", async (t) => {
  const output = [{
    type: "function_call",
    status: "completed",
    name: "change_records",
    arguments: JSON.stringify({
      changes: [{ id: null, revision: null, fields: [{ name: "title", value: "SSE fixture" }] }],
    }),
  }];
  let calls = 0;
  const { db, mf, token } = await workspace(t, {
    bindings: { OPENAI_API_KEY: "synthetic-sse", OPENAI_MODEL: "stub-sse" },
    provider: () => {
      calls++;
      const response = { status: "completed", output };
      if (calls === 1) {
        const event = JSON.stringify({ type: "response.completed", response });
        return new Response("data: " + event + "\n", { headers: { "Content-Type": "text/event-stream" } });
      }
      const stream = [
        ": keep-alive\r",
        "\nevent: response.output_text.delta\r\ndata: {\"type\":\"response.output_text.delta\",\r\n",
        "data: \"delta\":\"Preparing a résumé\"}\r\n\r",
        "\ndata: {\"type\":\"response.completed\",\rdata: \"response\":" + JSON.stringify(response) + "}\r\r",
      ];
      const body = new ReadableStream({
        start(controller) {
          const encoder = new TextEncoder();
          for (const chunk of stream) controller.enqueue(encoder.encode(chunk));
          controller.close();
        },
      });
      return new Response(body, { headers: { "Content-Type": "text/event-stream; charset=utf-8" } });
    },
  });
  const send = assistantClient(mf, token);
  const oversized = await send({ op: "remember", text: "あ".repeat(11000) });
  assert.equal(oversized.status, 413);
  assert.equal(calls, 0);
  const command = { op: "send", requestId: randomUUID(), providerRevision: 0, mode: "create", area: "tasks", prompt: "Create a task called SSE fixture." };
  const count = (table) => db.prepare("SELECT count(*) n FROM " + table).first("n");
  assert.match(await (await send(command)).text(), /"error"/);
  for (const table of ["tasks", "assistant_commands", "assistant_turns"]) assert.equal(await count(table), 0);
  const complete = await (await send(command)).text();
  assert.match(complete, /"delta":"Preparing a résumé"/);
  assert.match(complete, /"done":"Created 1/);
  assert.equal(JSON.parse(complete.trim().split("\n").at(-1)).receipt, command.requestId);
  for (const table of ["tasks", "assistant_commands", "assistant_turns"]) assert.equal(await count(table), 1);
  assert.equal((await send({ op: "clear", latest: command.requestId })).status, 200);
  assert.equal(await count("assistant_commands"), 0);
  const replay = await send(command);
  assert.equal(replay.status, 409);
  assert.equal((await replay.json()).receipt, command.requestId);
  assert.equal(calls, 2);
  assert.equal(await count("tasks"), 1);
  assert.equal(await count("assistant_turns"), 1);
});

test("built assistant streams a checked move across signed clients and rolls back a failed history write", async t => {
  const id = randomUUID(), task = randomUUID();
  const original = "2030-06-01T10:00", moved = "2030-06-01T14:00";
  const body = { op:"send", requestId:randomUUID(), providerRevision:0, mode:"move", area:"calendar_entries", prompt:"Move my draft session to 2 pm", id, revision:0 };
  let calls = 0;
  const provider = async request => {
    calls++;
    const input = await request.json();
    assert.equal(input.store,false);
    assert.equal(input.stream,true);
    assert.equal(request.headers.get("Authorization"),"Bearer private-synthetic");
    assert.doesNotMatch(JSON.stringify(input),/Unrelated reflection/);
    return simulatedResponse("Checking availability", { name:"move_session", arguments:{ id, revision:0, starts_at:moved } });
  };
  const { db, mf, visit, sign, owner, token } = await workspace(t, {
    bindings: { OPENAI_API_KEY:"private-synthetic", OPENAI_MODEL:"stub-a" }, provider,
  });
  const laptop = await sign(owner), send = assistantClient(mf, token);
  assert.equal((await assistantClient(mf, await sign("nonowner@example.invalid"))(body)).status,403);
  assert.equal((await send(body, "https://evil.invalid")).status,403);
  assert.equal(calls,0);
  await db.prepare("INSERT INTO journal_entries VALUES ('2030-01-01','Unrelated reflection',1,1)").run();
  assert.equal((await visit(token,{ intent:"create", id:task, title:"Draft", deadline:"2030-06-05T15:00" })).status,303);
  assert.equal((await visit(token,{intent:"calendar-create", id, task_id:task, kind:"session", title:"Draft work", starts_at:original, duration:"30"})).status,303);
  await db.prepare("CREATE TRIGGER fail_history BEFORE INSERT ON assistant_changes BEGIN SELECT RAISE(ABORT,'forced'); END").run();
  assert.match(await (await send(body)).text(), /"error"/);
  const calendar = async () => (await visit(laptop,null,undefined,"/?view=calendar&day=2030-06-01")).text;
  assert.match(await calendar(),/2030-06-01T10:00/);
  await db.prepare("DROP TRIGGER fail_history").run();
  const reply = await send(body);
  assert.match(reply.headers.get("content-type"), /ndjson/);
  const stream = await reply.text();
  assert.match(stream,/"delta".*Checking availability/);
  assert.match(stream,/"done".*14:00/);
  assert.doesNotMatch(stream,/private-synthetic/);
  const page = await calendar();
  assert.match(page,/2030-06-01T14:00/);
  assert.match(page,/2030-06-05T15:00/);
  assert.equal(calls,2);
});

test("two clients share conversation, memory and configuration while keeping credentials out of browser responses",async t=>{
  const calls=[];
  const secondary="synthetic-key-secondary",primary="synthetic-key-primary";
  const provider=async request=>{
    const payload=await request.json();
    calls.push({payload,auth:request.headers.get("Authorization")});
    if (calls.length===3) return new Response(secondary,{status:401});
    if (calls.length===4) return simulatedResponse("Preparing a task",{
      name:"change_records",arguments:{changes:[{id:null,revision:null,fields:[{name:"title",value:"Synthetic follow-up"}]}]},
    });
    return simulatedResponse(calls.length===1?"Start with a short outline.":"Continue with the first section.");
  };
  const {mf,db,token,sign,owner,visit}=await workspace(t,{
    bindings:{OPENAI_API_KEY:primary,OPENAI_MODEL:"stub-a",OPENAI_SECONDARY_API_KEY:secondary,OPENAI_SECONDARY_MODEL:"stub-b"},provider,
  });
  const phone=assistantClient(mf,token),laptop=assistantClient(mf,await sign(owner));
  const safe=async response=>{
    assert.match(response.headers.get("cache-control"),/private, no-store/);
    const text=await response.text();
    assert.doesNotMatch(text,/synthetic-key|OPENAI_|Bearer |stub-[ab]/);
    return text;
  };
  const json=async (send,data)=>JSON.parse(await safe(await send(data)));
  let providerRevision = 0;
  const ask=async (send,props)=> (await safe(await send({op:"send",requestId:randomUUID(),providerRevision,area:"tasks",mode:"ask",...props})))
    .trim().split("\n").map(line=>JSON.parse(line)).at(-1);
  await db.prepare("INSERT INTO library_notes VALUES (?,NULL,'Unselected','Never send this note',1,0)").bind(randomUUID()).run();
  await db.prepare("INSERT INTO tasks(id,title) VALUES (?,'Outline article')").bind(randomUUID()).run();
  const targets=await json(phone,{op:"search",area:"tasks",query:"article"});
  const first=await ask(phone,{prompt:"Plan my writing",targets});
  assert.equal(first.done,"Start with a short outline.");
  assert.ok((await json(phone,{op:"remember",text:"Prefer mornings"})).saved);
  const state=await json(laptop,{op:"state",chat:first.chat});
  assert.equal(state.turns[0].reply,first.done);
  const chatState = { op: "state", chat: first.chat, section: "Chat" };
  const { latestTurn } = await json(laptop, chatState);
  assert.equal(latestTurn, 1);
  const unchanged = await json(laptop, { ...chatState, latestTurn });
  assert.equal(unchanged.reuseChat, true);
  assert.deepEqual(unchanged.turns, []);
  assert.deepEqual(unchanged.chats, []);
  assert.equal(unchanged.memories.length, 1);
  const pip = await json(laptop, { ...chatState, includeMemory: false });
  assert.deepEqual(pip.memories, []);
  assert.deepEqual(pip.history, []);
  assert.equal(pip.turns[0].reply, first.done);
  assert.deepEqual(state.providers,["OpenAI","OpenAI 2"]);
  const memory=await json(laptop,{op:"state",chat:first.chat,section:"Memory"});
  assert.deepEqual(memory.memories,state.memories);
  assert.deepEqual(memory.chats,[]);
  assert.deepEqual(memory.turns,[]);
  const recovery=await json(laptop,{op:"state",chat:first.chat,section:"Recovery"});
  assert.deepEqual(recovery.memories,[]);
  assert.deepEqual(recovery.chats,[]);
  assert.deepEqual(recovery.turns,[]);
  assert.ok((await json(phone,{op:"provider",provider:"OpenAI 2",revision:state.revision})).saved);
  assert.ok((await json(laptop,{op:"provider",provider:"OpenAI",revision:state.revision})).error);
  providerRevision = 1;
  const second=await ask(laptop,{prompt:"What next?",chat:first.chat,memories:[state.memories[0].id],provider:"OpenAI"});
  assert.equal(second.done,"Continue with the first section.");
  const updated = await json(phone, { ...chatState, latestTurn });
  assert.equal(updated.reuseChat, false);
  assert.equal(updated.turns.length, 2);
  assert.equal(calls[0].auth,"Bearer "+primary);
  assert.equal(calls[1].auth,"Bearer "+secondary);
  assert.equal(calls[1].payload.model,"stub-b");
  assert.match(JSON.stringify(calls[0].payload),/Outline article/);
  assert.match(JSON.stringify(calls[1].payload),/Start with a short outline/);
  assert.match(JSON.stringify(calls[1].payload),/Prefer mornings/);
  for(const {payload} of calls){
    assert.equal(payload.store,false);
    assert.deepEqual(payload.tools,[]);
    assert.doesNotMatch(JSON.stringify(payload),/Never send this note|synthetic-key/);
  }
  assert.ok((await ask(laptop,{prompt:"Fail safely"})).error);
  const synced=await json(phone,{op:"state",chat:first.chat});
  assert.equal(synced.turns.length,2);
  assert.equal(synced.selected,"OpenAI 2");
  const saved=await ask(laptop,{mode:"create",prompt:"Create a task called Synthetic follow-up"});
  assert.match(saved.done,/Created 1/);
  assert.equal(await db.prepare("SELECT count(*) n FROM tasks WHERE title='Synthetic follow-up'").first("n"),1);
  const [command]=(await json(phone,{op:"state"})).history;
  assert.ok((await json(phone,{op:"undo",command:command.id,ids:[command.changes[0].id]})).saved);
  assert.equal(await db.prepare("SELECT count(*) n FROM tasks WHERE title='Synthetic follow-up'").first("n"),0);
  assert.equal(calls.length,4);
  for(const path of ["/?view=assistant","/?view=settings","/_root.data?view=settings"]){
    const page=await visit(token,null,undefined,path);
    assert.equal(page.status,200);
    assert.doesNotMatch(page.text,/synthetic-key|OPENAI_|Bearer |stub-[ab]/);
  }
  const root=new URL("../build/client/assets/",import.meta.url);
  for(const file of await readdir(root)) if(file.endsWith(".js")){
    assert.doesNotMatch(await readFile(new URL(file,root),"utf8"),/synthetic-key|OPENAI_API_KEY|OPENAI_SECONDARY_API_KEY|GROQ_API_KEY|api\.groq\.com|api\.openai\.com/);
  }
});
