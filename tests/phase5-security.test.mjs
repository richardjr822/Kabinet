import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { SignJWT } from "jose";
import { convertV4MiniflareOptions, Miniflare } from "miniflare";
import { workspace } from "./workspace-fixture.mjs";

const origin = "https://kabinet.example.invalid";
const issuer = "https://phase5-fixture.cloudflareaccess.com";
const audience = "phase5-fixture-audience";
const owner = "owner@example.invalid";
const privateCache = (response) =>
  assert.match(response.headers.get("Cache-Control"), /private, no-store/);

test("the built Worker requires signed owner identity claims and reuses local JWKS", async (t) => {
  const root = new URL("../build/server/", import.meta.url);
  const config = JSON.parse(await readFile(new URL("wrangler.json", root), "utf8"));
  const chunks = (await readdir(new URL("assets/", root)))
    .filter((name) => name.endsWith(".js")).map((name) => "assets/" + name);
  const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const jwk = { ...publicKey.export({ format: "jwk" }), kid: "phase5", alg: "RS256" };
  let lookups = 0;
  const mf = new Miniflare(convertV4MiniflareOptions({
    modules: [config.main, ...chunks].map((path) => ({
      type: "ESModule", path: fileURLToPath(new URL(path, root)),
    })),
    modulesRoot: fileURLToPath(root),
    compatibilityDate: config.compatibility_date,
    compatibilityFlags: config.compatibility_flags,
    bindings: { ACCESS_TEAM_URL: issuer, ACCESS_AUDIENCE: audience, WORKSPACE_OWNER_EMAIL: owner },
    outboundService(request) {
      assert.equal(request.url, issuer + "/cdn-cgi/access/certs");
      lookups++;
      return Response.json({ keys: [jwk] });
    },
  }));
  t.after(() => mf.dispose());
  const claims = { iss: issuer, aud: audience, sub: "fixture-subject", email: owner,
    exp: Math.floor(Date.now() / 1000) + 300 };
  const sign = (payload) => new SignJWT(payload).setProtectedHeader({ alg: "RS256", kid: jwk.kid })
    .sign(privateKey);
  const visit = async (payload, expected) => {
    const response = await mf.dispatchFetch(origin + "/api/assistant", {
      headers: { "Cf-Access-Jwt-Assertion": await sign(payload) },
    });
    privateCache(response);
    assert.equal(response.status, expected);
    assert.equal(await response.text(), expected === 405 ? "POST required." : "Workspace access required.");
  };
  for (const required of ["exp", "sub", "email"]) {
    const incomplete = { ...claims };
    delete incomplete[required];
    await visit(incomplete, 403);
  }
  for (const invalid of [
    { iss: "https://other-fixture.cloudflareaccess.com" },
    { aud: "other-audience" },
    { sub: "  " },
    { email: "another-owner@example.invalid" },
    { exp: claims.exp - 600 },
  ]) await visit({ ...claims, ...invalid }, 403);
  await visit(claims, 405);
  await visit({ ...claims, email: owner.toUpperCase() }, 405);
  assert.equal(lookups, 1);
});

function assistantClient(mf, token) {
  return (payload, from = origin) => {
    const headers = { "Content-Type": "application/json", "Cf-Access-Jwt-Assertion": token };
    if (from !== null) headers.Origin = from;
    return mf.dispatchFetch(origin + "/api/assistant", {
      headers, method: "POST", body: JSON.stringify(payload),
    });
  };
}

function events(reply) {
  return new Response([
    "data: " + JSON.stringify({ type: "response.output_text.delta", delta: reply }),
    "data: " + JSON.stringify({ type: "response.completed", response: { status: "completed", output: [] } }),
  ].join("\n\n") + "\n\n", { headers: { "Content-Type": "text/event-stream" } });
}

test("assistant origin and provider errors fail closed without retaining an unsuccessful turn", async (t) => {
  let calls = 0;
  const { db, mf, token } = await workspace(t, {
    bindings: { OPENAI_API_KEY: "phase5-primary", OPENAI_MODEL: "phase5-model" },
    provider() {
      calls++;
      return new Response("synthetic diagnostic marker", { status: 429 });
    },
  });
  const request = { op: "send", requestId: crypto.randomUUID(), providerRevision: 0, mode: "ask", area: "tasks", prompt: "Review synthetic tasks" };
  const send = assistantClient(mf, token);
  for (const from of [null, "null", "https://cross-origin.example.invalid"]) {
    const denied = await send(request, from);
    privateCache(denied);
    assert.equal(denied.status, 403);
    await denied.text();
  }
  assert.equal(calls, 0);
  const response = await send(request);
  privateCache(response);
  const text = await response.text();
  assert.match(text, /Could not complete this request/);
  assert.doesNotMatch(text, /synthetic diagnostic marker|phase5-primary/);
  assert.equal(calls, 1);
  assert.equal(await db.prepare("SELECT count(*) AS count FROM assistant_turns").first("count"), 0);
});

test("provider switching forwards bounded chat history while excluding unselected records and memories", async (t) => {
  const received = [];
  const { db, mf, token } = await workspace(t, {
    bindings: {
      OPENAI_API_KEY: "phase5-primary", OPENAI_MODEL: "phase5-model-a",
      OPENAI_SECONDARY_API_KEY: "phase5-secondary", OPENAI_SECONDARY_MODEL: "phase5-model-b",
    },
    async provider(request) {
      received.push({ key: request.headers.get("Authorization"), payload: await request.json() });
      return events("Synthetic response");
    },
  });
  const chat = "00000000-0000-4000-8000-000000000001";
  const memory = "00000000-0000-4000-8000-000000000002";
  await db.batch([
    ...Array.from({ length: 8 }, (_, i) => db.prepare(
      "INSERT INTO assistant_turns(chat,provider,prompt,reply,created_at) VALUES (?,'OpenAI',?,?,?)",
    ).bind(chat, "synthetic earlier prompt " + i, "synthetic earlier reply " + i, i)),
    db.prepare("INSERT INTO assistant_memory VALUES (?,?)").bind(memory, "synthetic opt-in memory"),
    db.prepare("INSERT INTO journal_entries VALUES ('2030-05-01','synthetic excluded journal',1,1)"),
    db.prepare("INSERT INTO finance_transactions(id,kind,name,amount_minor,posted_on) VALUES (?,'expense','synthetic excluded finance',500,'2030-05-01')").bind(memory),
  ]);
  const send = assistantClient(mf, token);
  assert.equal((await send({ op: "provider", provider: "OpenAI 2", revision: 0 })).status, 200);
  const response = await send({ op: "send", requestId: crypto.randomUUID(), providerRevision: 1, mode: "ask", area: "tasks", chat, prompt: "Review synthetic tasks" });
  privateCache(response);
  assert.match(await response.text(), /"done":"Synthetic response"/);
  assert.equal(received.length, 1);
  const [{ key, payload }] = received;
  assert.equal(key, "Bearer phase5-secondary");
  assert.equal(payload.model, "phase5-model-b");
  assert.equal(payload.store, false);
  assert.equal(payload.max_output_tokens, 4096);
  assert.deepEqual(payload.tools, []);
  assert.equal(payload.input.length, 13);
  assert.equal(payload.input[0].content, "synthetic earlier prompt 2");
  assert.match(JSON.stringify(payload.input), /synthetic earlier reply 7/);
  assert.doesNotMatch(JSON.stringify(payload), /synthetic opt-in memory|synthetic excluded journal|synthetic excluded finance|phase5-primary/);
});
