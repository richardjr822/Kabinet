// Run from a disposable source copy after building. All data, identity and AI are synthetic.
import { createECDH, randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { once } from "node:events";
import { createServer } from "node:http";
import { setTimeout as delay } from "node:timers/promises";
import { workspace } from "../tests/workspace-fixture.mjs";

const empty = process.argv.includes("--empty");
const port = empty ? 5398 : 5397;
const host = "127.0.0.1:" + port;
const origin = "http://" + host;
const day = new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Manila" }).format(new Date());
const project = randomUUID();
const task = randomUUID();
const note = ("## Observation\n\nA synthetic field note with **Markdown**.\n\n").repeat(320);

async function provider(request) {
  const { input, model, store, stream } = await request.json();
  if (store !== false || !stream) return new Response(null, { status: 400 });
  const { mode, prompt, records, memory, session } = JSON.parse(input.at(-1).content);
  if (prompt === "Error") return new Response(null, { status: 503 });
  const tool = (name, args) => ({ type: "function_call", status: "completed", name, arguments: JSON.stringify(args) });
  const output = [];
  if (mode === "edit") {
    output.push(tool("change_records", { changes: records.map(({ id, revision }) =>
      ({ id, revision, fields: [{ name: "priority", value: "high" }] })) }));
  }
  if (mode === "move" && session) {
    output.push(tool("move_session", { id: session.id, revision: session.revision, starts_at: prompt }));
  }
  const reply = [`Stub ${model} · ${(input.length - 1) / 2} earlier turns · ${memory.length} memories.`];
  if (prompt === "Long reply") {
    reply.push(...Array.from({ length: 18 }, (_, index) =>
      `\n\nSynthetic itinerary ${index + 1}. ${"Review the route and compare the next waypoint. ".repeat(4)}`));
    reply.push("\n\n" + "UnbrokenReference".repeat(12));
  }
  const bytes = new TextEncoder();
  return new Response(new ReadableStream({
    async start(controller) {
      const emit = (event) => controller.enqueue(bytes.encode("data: " + JSON.stringify(event) + "\n\n"));
      for (const delta of reply) {
        emit({ type: "response.output_text.delta", delta });
        await delay(60);
      }
      await delay(500);
      if (prompt !== "Interrupt") emit({ type: "response.completed", response: { status: "completed", output } });
      controller.close();
    },
  }), { headers: { "Content-Type": "text/event-stream" } });
}

if (existsSync(new URL("../.dev.vars", import.meta.url)) || existsSync(new URL("../.env", import.meta.url))) {
  throw new Error("Run the browser fixture in a disposable source copy without local secrets.");
}
const pushKey = createECDH("prime256v1");
pushKey.generateKeys();
let dispose;
const { db, mf, sign, owner } = await workspace({ after(fn) { dispose = fn; } }, {
  bindings: {
    OPENAI_API_KEY: "synthetic-A", OPENAI_MODEL: "A",
    OPENAI_SECONDARY_API_KEY: "synthetic-B", OPENAI_SECONDARY_MODEL: "B",
    ...(!empty && {
      VAPID_PUBLIC_KEY: pushKey.getPublicKey().toString("base64url"),
      VAPID_PRIVATE_KEY: Buffer.from(pushKey.getPrivateKey().toString("hex").padStart(64, "0"), "hex").toString("base64url"),
      VAPID_SUBJECT: "mailto:fixture@example.invalid",
    }),
  },
  provider,
});

if (!empty) {
  const row = (sql, ...values) => db.prepare(sql).bind(...values);
  await db.batch([
    row("INSERT INTO projects(id,name) VALUES (?,?)", project, "Synthetic field guide " + "Wayfinding".repeat(12)),
    row("INSERT INTO milestones(id,project_id,title) VALUES (?,?,?)", randomUUID(), project, "Finish the sample map"),
    row("INSERT INTO tasks(id,title,project_id,deadline) VALUES (?,?,?,?)", task, "Outline fixture", project, day + "T17:00"),
    ...["Proofread fixture", "Publish fixture", "Task " + "LongReference".repeat(11), ...Array.from({ length: 36 }, (_, i) => `Sample task ${String(i + 1).padStart(2, "0")}`)]
      .map((title) => row("INSERT INTO tasks(id,title) VALUES (?,?)", randomUUID(), title)),
    row("INSERT INTO calendar_entries(id,title,kind,starts_at,duration,recurrence,task_id) VALUES (?,?,'session',?,60,'none',?)",
      randomUUID(), "Draft work", day + "T10:00", task),
    row("INSERT INTO calendar_entries(id,title,kind,starts_at,duration,recurrence) VALUES (?,'Lunch','event',?,60,'daily')",
      randomUUID(), day + "T12:00"),
    row("INSERT INTO library_notes VALUES (?,NULL,'Disposable note',?,1,0)", randomUUID(), note),
    row("INSERT INTO library_bookmarks VALUES (?,NULL,'Fixture bookmark','https://example.invalid/synthetic','Sample reference','[\"maps\"]',1,0)", randomUUID()),
    row("INSERT INTO finance_transactions(id,kind,name,amount_minor,posted_on) VALUES (?,'expense','Synthetic expedition',99999999999,?)", randomUUID(), day),
    row("INSERT INTO finance_transactions(id,kind,name,amount_minor,posted_on) VALUES (?,'income','Synthetic grant',99999999999,?)", randomUUID(), day),
    row("INSERT INTO finance_subscriptions(id,name,amount_minor,starts_on,recurrence,reminder_time) VALUES (?,'Fixture almanac',50000,?,'monthly','12:05')", randomUUID(), day),
    row("INSERT INTO habits(id,name,weekly_goal,started_on,created_at,prompt_time) VALUES (?,'Check the sample map',5,?,1,'12:10')", randomUUID(), day),
    row("INSERT INTO journal_entries VALUES (?,?,1,1)", day, ("Synthetic journal entry. " + "LongReference".repeat(10) + "\n\n").repeat(170)),
    row("UPDATE journal_settings SET prompt_time = '12:15' WHERE id = 1"),
  ]);
}

const types = { js: "text/javascript", css: "text/css", svg: "image/svg+xml", png: "image/png", jpg: "image/jpeg",
  woff2: "font/woff2", webmanifest: "application/manifest+json" };
const server = createServer(async (req, res) => {
  try {
    if (req.headers.host !== host || !req.url?.startsWith("/") || req.url.startsWith("//")) {
      return res.writeHead(403).end();
    }
    const url = new URL(req.url, origin);
    if (url.origin !== origin) return res.writeHead(403).end();
    if (/^\/(assets\/)?[\w.-]+\.(js|css|png|jpg|svg|woff2|webmanifest)$/.test(url.pathname)) {
      const asset = await readFile(new URL("../build/client" + url.pathname, import.meta.url));
      return res.writeHead(200, { "Content-Type": types[url.pathname.split(".").at(-1)] }).end(asset);
    }
    const headers = new Headers({ "Cf-Access-Jwt-Assertion": await sign(owner) });
    for (const name of ["accept", "content-type", "origin"]) {
      if (req.headers[name]) headers.set(name, req.headers[name]);
    }
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const disconnect = new AbortController();
    res.once("close", () => { if (!res.writableFinished) disconnect.abort(); });
    const response = await mf.dispatchFetch(url.href, {
      signal: disconnect.signal,
      method: req.method, headers, body: chunks.length ? Buffer.concat(chunks) : undefined, redirect: "manual",
    });
    res.writeHead(response.status, Object.fromEntries(response.headers));
    for await (const chunk of response.body ?? []) {
      if (res.destroyed) break;
      if (!res.write(chunk)) {
        const abort = new AbortController();
        const onClose = () => abort.abort();
        res.once("close", onClose);
        try {
          await once(res, "drain", { signal: abort.signal });
        } finally {
          res.off("close", onClose);
        }
      }
    }
    res.end();
  } catch (error) {
    if (error.name !== "AbortError") console.error("Fixture request failed:", error.message);
    if (!res.headersSent) res.writeHead(error.code === "ENOENT" ? 404 : 500);
    res.end();
  }
});
server.listen(port, "127.0.0.1", () => console.log(`Synthetic ${empty ? "empty" : "populated"} fixture on ${origin}`));
process.once("SIGINT", async () => {
  server.closeAllConnections();
  server.close();
  await dispose();
});
