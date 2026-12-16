import assert from "node:assert/strict";
import { generateKeyPairSync, randomUUID } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { SignJWT } from "jose";
import { convertV4MiniflareOptions, Miniflare } from "miniflare";
import { unstable_splitSqlQuery } from "wrangler";

// Run after npm run build. The Worker, identity provider and D1 all run locally.
export async function workspace(t, { bindings, push, provider } = {}) {
  const root = new URL("../build/server/", import.meta.url);
  const config = JSON.parse(await readFile(new URL("wrangler.json", root), "utf8"));
  assert.equal(config.name, "personal-workspace-organizer");
  assert.equal(config.keep_vars, true);
  assert.equal(config.preview_urls, false);
  assert.equal(config.vars?.LOCAL_WORKSPACE, undefined);
  assert.deepEqual(config.send_email ?? [], []);
  assert.deepEqual(config.triggers.crons, ["* * * * *"]);
  assert.deepEqual(config.d1_databases.map(({ binding, database_name, database_id }) =>
    [binding, database_name, database_id]), [["DB", "personal-workspace", "466de3d7-cdb3-4ccf-9fae-f9e3dd9c3226"]]);
  const queue = "personal-workspace-reminders";
  assert.deepEqual(config.queues.producers.map(({binding,queue}) => [binding,queue]), [["REMINDER_QUEUE",queue]]);
  assert.deepEqual(config.queues.consumers, [{ queue, max_batch_size: 5, max_batch_timeout: 1, max_retries: 3, retry_delay: 15 }]);

  const issuer = "https://test-kabinet.cloudflareaccess.com";
  const audience = "local-test";
  const owner = "owner@example.invalid";
  const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const jwk = { ...publicKey.export({ format: "jwk" }), kid: "fixture", alg: "RS256" };
  const chunks = (await readdir(new URL("assets/", root)))
    .filter((file) => file.endsWith(".js")).map((file) => "assets/" + file);
  const mf = new Miniflare(convertV4MiniflareOptions({
    modules: [config.main, ...chunks].map((path) => ({
      type: "ESModule", path: fileURLToPath(new URL(path, root)),
    })),
    modulesRoot: fileURLToPath(root),
    compatibilityDate: config.compatibility_date,
    compatibilityFlags: config.compatibility_flags,
    bindings: { ACCESS_TEAM_URL: issuer, ACCESS_AUDIENCE: audience, WORKSPACE_OWNER_EMAIL: owner, ...bindings },
    d1Databases: ["DB"],
    queueProducers: { REMINDER_QUEUE: config.queues.producers[0].queue },
    queueConsumers: { [queue]: { maxBatchSize: 5, maxBatchTimeout: 1 } },
    outboundService: (request) => {
      if (provider && ["https://api.openai.com/v1/responses", "https://api.groq.com/openai/v1/chat/completions"].includes(request.url))
        return provider(request);
      if (push && request.url === endpoint) return push(request);
      assert.equal(request.url, issuer + "/cdn-cgi/access/certs");
      return Response.json({ keys: [jwk] });
    },
  }));
  t.after(() => mf.dispose());
  const db = await mf.getD1Database("DB");
  const migrations = new URL("../migrations/", import.meta.url);
  for (const name of (await readdir(migrations)).filter((name) => name.endsWith(".sql")).sort()) {
    const statements = unstable_splitSqlQuery(await readFile(new URL(name, migrations), "utf8"));
    await db.batch(statements.map((sql) => db.prepare(sql)));
  }

  function sign(email, aud = audience) {
    return new SignJWT({ email }).setProtectedHeader({ alg: "RS256", kid: jwk.kid })
      .setIssuer(issuer).setAudience(aud).setSubject("fixture").setJti(randomUUID()).setExpirationTime("5m").sign(privateKey);
  }
  const origin = "https://kabinet.example.invalid";
  async function visit(token, form, from = origin, path = "/") {
    const headers = { Accept: "text/html", Origin: from };
    if (token) headers["Cf-Access-Jwt-Assertion"] = token;
    const response = await mf.dispatchFetch(origin + (form ? "/?index" : path), {
      redirect: "manual", headers, method: form ? "POST" : "GET",
      body: form ? new URLSearchParams(form) : undefined,
    });
    assert.match(response.headers.get("Cache-Control"), /private, no-store/);
    return { status: response.status, text: await response.text() };
  }
  const token = await sign(owner);
  return { db, mf, visit, sign, token, owner, cron: config.triggers.crons[0] };
}

export const endpoint = "https://fcm.googleapis.com/fcm/send/fixture";
