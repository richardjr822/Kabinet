import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { convertV4MiniflareOptions, Miniflare } from "miniflare";
import { unstable_splitSqlQuery } from "wrangler";

const { outputFiles: [bundle] } = await build({
  entryPoints: [fileURLToPath(new URL("../app/finances.server.ts", import.meta.url))],
  bundle: true, format: "esm", platform: "node", write: false,
});
const { financeAction, loadFinances } = await import("data:text/javascript;base64," + Buffer.from(bundle.contents).toString("base64"));

test("a missing transaction or budget can be located by ID without changing the record", async (t) => {
  const mf = new Miniflare(convertV4MiniflareOptions({
    modules: true, script: "export default { fetch() { return new Response() } }", d1Databases: ["DB"],
  }));
  t.after(() => mf.dispose());
  const db = await mf.getD1Database("DB");
  const migration = await readFile(new URL("../migrations/0008_finances.sql", import.meta.url), "utf8");
  await db.batch(unstable_splitSqlQuery(migration).map((sql) => db.prepare(sql)));

  function action(intent, fields) {
    const form = new FormData();
    for (const [key, value] of Object.entries({ intent, ...fields })) form.set(key, String(value));
    return financeAction(db, form);
  }

  const categoryId = "00000000-0000-4000-8000-000000000083";
  const today = "2028-02-29";
  const load = (month) => loadFinances(db, new URLSearchParams({ month }), today);
  const locate = (kind, id) => action("finance-locate-record", { kind, id });
  const fixtures = [
    { kind: "transaction", list: "transactions", date: "posted_on", source: today, target: "2028-03-01",
      fields: { name: "Sample transaction", kind: "expense" } },
    { kind: "budget", list: "budgets", date: "month", source: "2028-02", target: "2028-03", fields: {} },
  ];

  for (const { kind, list, date, source, target, fields } of fixtures) {
    const id = randomUUID();
    const original = { ...fields, id, category_id: categoryId, amount: "30.00", [date]: source };
    const save = (record) => action(`finance-save-${kind}`, record);
    const remove = (revision) => action(`finance-delete-${kind}`, { id, revision });

    assert.deepEqual(await save(original), { saved: true });
    assert.deepEqual(await locate(kind, id), { month: "2028-02" });
    assert.deepEqual(await save({ ...original, [date]: target, revision: 0 }), { saved: true });
    assert.equal((await load("2028-02"))[list].length, 0);
    assert.equal((await save({ ...original, amount: "31.00", revision: 0 })).stale, true);
    assert.equal((await remove(0)).stale, true);

    assert.deepEqual(await locate(kind, id), { month: "2028-03" });
    assert.deepEqual(await locate(kind === "transaction" ? "budget" : "transaction", id), { month: null });
    const [record, ...duplicates] = (await load("2028-03"))[list];
    assert.deepEqual(duplicates, []);
    assert.equal(record.id, id);
    assert.equal(record[date], target);
    assert.equal(record.amount_minor, 3000);
    assert.equal(record.revision, 1);

    assert.deepEqual(await remove(1), { saved: true });
    assert.deepEqual(await locate(kind, id), { month: null });
  }

  assert.equal((await locate("transaction", "invalid id")).status, 400);
  assert.equal((await locate("subscription", randomUUID())).status, 400);
});
