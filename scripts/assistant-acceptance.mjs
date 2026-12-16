// Disposable browser fixture for the built Worker. No .dev.vars, persistent D1 or network providers.
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { once } from "node:events";
import { setTimeout as delay } from "node:timers/promises";
import { workspace } from "../tests/workspace-fixture.mjs";

const port = 5194;
const host = "127.0.0.1:" + port;
const origin = "http://" + host;
const day = "2030-06-01";
const session = randomUUID();
const tasks = ["Outline", "Proofread", "Publish"].map((title) => ({ title, id: randomUUID() }));

async function provider(request) {
  const payload = await request.json();
  if (payload.store !== false || !payload.stream) return new Response(null, { status: 400 });
  const { mode, prompt, records, memory, session: target } = JSON.parse(payload.input.at(-1).content);
  if (prompt === "Error") return new Response(null, { status: 503 });
  const output = [];
  function call(name, args) {
    output.push({ type: "function_call", status: "completed", name, arguments: JSON.stringify(args) });
  }
  if (mode === "move" && target) {
    call("move_session", { id: target.id, revision: target.revision, starts_at: prompt });
  } else if (mode === "edit" || mode === "delete") {
    call("change_records", {
      changes: records.map(({ id, revision }) => ({
        id,
        revision,
        fields: mode === "delete" ? [] : [{ name: "priority", value: "high" }],
      })),
    });
  }
  const reply =
    "Stub " +
    payload.model +
    " · " +
    (payload.input.length - 1) / 2 +
    " earlier turns · " +
    memory.length +
    " memories.";
  const bytes = new TextEncoder();
  return new Response(
    new ReadableStream({
      async start(controller) {
        const emit = (event) => controller.enqueue(bytes.encode("data: " + JSON.stringify(event) + "\n\n"));
        emit({
          type: "response.output_text.delta",
          delta: output.length ? "Reviewing the selection…" : reply,
        });
        await delay(650);
        if (prompt !== "Interrupt")
          emit({ type: "response.completed", response: { status: "completed", output } });
        controller.close();
      },
    }),
    { headers: { "Content-Type": "text/event-stream" } },
  );
}

let dispose;
const { db, mf, sign, owner } = await workspace(
  {
    after(fn) {
      dispose = fn;
    },
  },
  {
    bindings: {
      OPENAI_API_KEY: randomUUID(),
      OPENAI_MODEL: "A",
      OPENAI_SECONDARY_API_KEY: randomUUID(),
      OPENAI_SECONDARY_MODEL: "B",
    },
    provider,
  },
);
await db.batch([
  ...tasks.map(({ title, id }) =>
    db.prepare("INSERT INTO tasks(id,title,deadline) VALUES (?,?,?)").bind(id, title, day + "T17:00"),
  ),
  db
    .prepare(
      "INSERT INTO calendar_entries(id,title,kind,starts_at,duration,recurrence,task_id) VALUES (?,'Draft work','session',?,60,'none',?)",
    )
    .bind(session, day + "T10:00", tasks[0].id),
  db
    .prepare(
      "INSERT INTO calendar_entries(id,title,kind,starts_at,duration,recurrence) VALUES (?,'Lunch','event',?,60,'daily')",
    )
    .bind(randomUUID(), day + "T12:00"),
  db
    .prepare("INSERT INTO library_notes VALUES (?,NULL,'Disposable note','Sample body',1,0)")
    .bind(randomUUID()),
]);

const types = {
  js: "text/javascript",
  css: "text/css",
  svg: "image/svg+xml",
  png: "image/png",
  woff2: "font/woff2",
  webmanifest: "application/manifest+json",
};
const server = createServer(async (req, res) => {
  try {
    if (req.headers.host !== host || !req.url.startsWith("/") || req.url.startsWith("//")) {
      res.writeHead(403).end();
      return;
    }
    const url = new URL(req.url, origin);
    if (url.origin !== origin) return res.writeHead(403).end();
    if (/^\/(assets\/)?[\w.-]+\.(js|css|png|svg|woff2|webmanifest)$/.test(url.pathname)) {
      const file = await readFile(new URL("../build/client" + url.pathname, import.meta.url));
      res.writeHead(200, { "Content-Type": types[url.pathname.split(".").at(-1)] }).end(file);
      return;
    }
    const headers = new Headers({ "Cf-Access-Jwt-Assertion": await sign(owner) });
    for (const key of ["content-type", "origin", "accept"]) {
      if (req.headers[key]) headers.set(key, req.headers[key]);
    }
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = chunks.length ? Buffer.concat(chunks) : undefined;
    const response = await mf.dispatchFetch(url.href, {
      method: req.method,
      headers,
      body,
      redirect: "manual",
    });
    res.writeHead(response.status, Object.fromEntries(response.headers));
    for await (const chunk of response.body ?? []) {
      if (res.destroyed) break;
      if (!res.write(chunk)) await once(res, "drain");
    }
    res.end();
  } catch {
    if (!res.headersSent) res.writeHead(500);
    res.end();
  }
});
server.listen(port, "127.0.0.1", () => console.log("Synthetic browser fixture ready on loopback."));
process.once("SIGINT", async () => {
  server.close();
  server.closeAllConnections();
  await dispose();
});
