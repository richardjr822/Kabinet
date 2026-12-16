import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import { unstable_splitSqlQuery } from "wrangler";

const noteId = "00000000-0000-4000-8000-000000000001";
const bookmarkId = "00000000-0000-4000-8000-000000000002";
const noteFolder = "00000000-0000-4000-8000-000000000003";
const bookmarkFolder = "00000000-0000-4000-8000-000000000004";
const otherId = "00000000-0000-4000-8000-000000000005";

let library;
let migration;

before(async () => {
  const { outputFiles: [bundle] } = await build({
    stdin: {
      contents: `
        import { createElement } from 'react';
        import { renderToStaticMarkup } from 'react-dom/server.edge';
        import { LibraryMarkdown } from './app/library-markdown.tsx';
        export { libraryAction, loadLibrary, loadLibrarySummary } from './app/library.server.ts';
        export const preview = (body) => renderToStaticMarkup(createElement(LibraryMarkdown, { body }));
      `,
      resolveDir: fileURLToPath(new URL("../", import.meta.url)),
    },
    bundle: true,
    format: "esm",
    jsx: "automatic",
    platform: "node",
    define: { "process.env.NODE_ENV": '"production"' },
    write: false,
  });
  library = await import(`data:text/javascript;base64,${Buffer.from(bundle.contents).toString("base64")}`);
  migration = unstable_splitSqlQuery(await readFile(new URL("../migrations/0007_library.sql", import.meta.url), "utf8"));
});

async function fixture(t) {
  const mf = new Miniflare(convertV4MiniflareOptions({
    modules: true,
    script: "export default { fetch() { return new Response() } }",
    d1Databases: ["DB"],
  }));
  t.after(() => mf.dispose());
  const db = await mf.getD1Database("DB");
  await db.batch(migration.map((sql) => db.prepare(sql)));

  function act(fields) {
    const form = new FormData();
    for (const [key, value] of Object.entries(fields)) form.set(key, String(value));
    return library.libraryAction(db, form);
  }

  return {
    db,
    act,
    load: (params) => library.loadLibrary(db, new URLSearchParams(params)),
    search: (kind, query, filters = {}) => act({ intent: "library-search", kind, query, ...filters }),
    folder: (kind, id, name) => act({ intent: "library-folder-create", kind, id, name }),
    note: (fields) => act({
      intent: "library-note-create", id: noteId, title: "Trip planning", body: "## Bring water", ...fields,
    }),
    bookmark: (fields) => act({
      intent: "library-bookmark-create", id: bookmarkId, title: "Reference", url: "https://example.com", ...fields,
    }),
  };
}

test("notes save and reload Markdown, search full content privately, and expose a limited dashboard summary", async (t) => {
  const { act, folder, load, note, search, db } = await fixture(t);
  const body = `# Trip planning\n\n${"A long introduction. ".repeat(20)}\n\n- Pack a map for the 100% route.`;
  assert.deepEqual(await folder("note", noteFolder, "Travel"), { saved: true, id: noteFolder });
  assert.deepEqual(await note({ folder_id: noteFolder, body }), { saved: true, id: noteId });

  const index = await load({ view: "notes" });
  assert.equal(index.record, null);
  assert.equal(index.index.items[0].excerpt, body.slice(0, 180));
  assert.equal(Object.hasOwn(index.index.items[0], "body"), false);

  const record = (await load({ view: "notes", note: noteId })).record;
  assert.equal(record.body, body);
  assert.equal(record.folder_id, noteFolder);
  const matches = (await search("note", "PACK A MAP", { folder: noteFolder })).search;
  assert.deepEqual(matches.items.map(({ id }) => id), [noteId]);
  assert.equal(Object.hasOwn(matches.items[0], "body"), false);
  assert.equal((await search("note", "% route")).search.items.length, 1);
  assert.equal((await search("note", "% missing")).search.items.length, 0);
  assert.equal((await search("note", "pack a map", { folder: "unfiled" })).search.items.length, 0);
  assert.equal((await load({ view: "notes", query: "private text", q: "private text" })).index.items.length, 1);
  assert.deepEqual(await library.loadLibrarySummary(db), { notes: [{ id: noteId, title: "Trip planning" }], bookmarks: [] });

  assert.deepEqual(await act({ intent: "library-note-delete", id: noteId, revision: 0 }), { saved: true });
  assert.equal((await load({ view: "notes", note: noteId })).record, null);
});

test("folder mutations use kind and revision, and deletion moves entries to Unfiled atomically", async (t) => {
  const { act, folder, load, note, bookmark } = await fixture(t);
  assert.equal((await folder("note", noteFolder, "Research")).saved, true);
  assert.equal((await folder("note", otherId, "ＲＥＳＥＡＲＣＨ")).status, 400);
  assert.equal((await folder("bookmark", bookmarkFolder, "Research")).saved, true);
  assert.equal((await note({ folder_id: bookmarkFolder })).status, 400);
  assert.equal((await bookmark({ folder_id: noteFolder })).status, 400);
  assert.equal((await note({ folder_id: noteFolder })).saved, true);
  assert.equal((await bookmark({ folder_id: bookmarkFolder })).saved, true);

  assert.deepEqual(await act({
    intent: "library-folder-edit", kind: "note", id: noteFolder, revision: 0, name: "Field notes",
  }), { saved: true });
  assert.equal((await load({ view: "notes" })).folders[0].name, "Field notes");
  for (const fields of [{ kind: "note", revision: 0 }, { kind: "bookmark", revision: 1 }]) {
    assert.equal((await act({ intent: "library-folder-delete", id: noteFolder, ...fields })).status, 409);
  }
  const kept = (await load({ view: "notes", note: noteId })).record;
  assert.equal(kept.folder_id, noteFolder);
  assert.equal(kept.revision, 0);
  assert.deepEqual(await act({
    intent: "library-folder-delete", kind: "note", id: noteFolder, revision: 1,
  }), { saved: true });
  const unfiled = await load({ view: "notes", note: noteId, folder: "unfiled" });
  assert.deepEqual(unfiled.folders, []);
  assert.deepEqual(unfiled.index.items.map(({ id }) => id), [noteId]);
  assert.equal(unfiled.record.folder_id, null);
  assert.equal(unfiled.record.revision, 1);
  assert.equal((await load({ view: "bookmarks", bookmark: bookmarkId })).record.folder_id, bookmarkFolder);
  assert.equal((await note({ id: otherId, folder_id: noteFolder })).status, 400);
});

test("concurrent notes and bookmark edits reject stale saves, deletes, and duplicate creates", async (t) => {
  const { act, note, bookmark, load } = await fixture(t);
  assert.deepEqual(await note(), { saved: true, id: noteId });
  assert.deepEqual(await note(), { saved: true, id: noteId });
  const attempts = await Promise.all(["A newer note", "Another newer note"].map((body) => note({
    intent: "library-note-edit", revision: 0, body,
  })));
  assert.equal(attempts.filter(({ saved }) => saved).length, 1);
  assert.equal(attempts.filter(({ status, conflict }) => status === 409 && conflict).length, 1);
  assert.equal((await note({ body: "A duplicate create" })).status, 409);
  assert.equal((await act({ intent: "library-note-delete", id: noteId, revision: 0 })).status, 409);
  const recent = (await load({ view: "notes", note: noteId })).record;
  assert.equal(recent.revision, 1);
  assert.equal(recent.body, attempts[0].saved ? "A newer note" : "Another newer note");

  assert.deepEqual(await bookmark(), { saved: true, id: bookmarkId });
  assert.equal((await bookmark({ intent: "library-bookmark-edit", title: "New title", revision: 0 })).saved, true);
  assert.equal((await bookmark({ intent: "library-bookmark-edit", title: "Stale title", revision: 0 })).status, 409);
  assert.equal((await act({ intent: "library-bookmark-delete", id: bookmarkId, revision: 0 })).status, 409);
  assert.equal((await load({ view: "bookmarks", bookmark: bookmarkId })).record.title, "New title");
  assert.deepEqual(await act({ intent: "library-bookmark-delete", id: bookmarkId, revision: 1 }), { saved: true });
  assert.equal((await load({ view: "bookmarks", bookmark: bookmarkId })).record, null);
});

test("bookmark tags normalize and compound filters keep results in the selected folder", async (t) => {
  const { bookmark, folder, load, search, db } = await fixture(t);
  await folder("bookmark", bookmarkFolder, "Reading");
  assert.equal((await bookmark({
    title: "Browser docs", folder_id: bookmarkFolder, tags: "Reading, ＣＳＳ, Css, Learning",
    url: "HTTPS://Example.com/css", description: "Useful selector references",
  })).saved, true);
  assert.equal((await bookmark({ id: otherId, title: "Books", tags: "CSS", url: "http://example.org" })).saved, true);
  const saved = await load({ view: "bookmarks", folder: bookmarkFolder, tag: "ＣＳＳ", bookmark: bookmarkId });
  assert.deepEqual(saved.tags, ["css", "learning", "reading"]);
  assert.deepEqual(saved.record.tags, ["css", "learning", "reading"]);
  assert.equal(saved.record.url, "https://example.com/css");
  assert.deepEqual(saved.index.items.map(({ id }) => id), [bookmarkId]);
  for (const query of ["reading", "selector", "example.com", "browser"]) {
    assert.deepEqual((await search("bookmark", query, { folder: bookmarkFolder, tag: "css" }))
      .search.items.map(({ id }) => id), [bookmarkId]);
  }
  assert.deepEqual((await search("bookmark", "css", { folder: "unfiled", tag: "reading" })).search.items, []);
  assert.equal((await bookmark({ tags: Array.from({ length: 13 }, (_, index) => `tag${index}`).join(",") })).status, 400);
  assert.equal((await bookmark({ tags: "x".repeat(33) })).status, 400);
  const summary = await library.loadLibrarySummary(db);
  assert.deepEqual(summary.bookmarks.find(({ id }) => id === bookmarkId), {
    id: bookmarkId, title: "Browser docs", url: "https://example.com/css",
  });
});

test("bookmark writes and dashboard quick links accept only valid HTTP and HTTPS addresses", async (t) => {
  const { bookmark, db, load } = await fixture(t);
  for (const url of [
    "javascript:void(0)", "data:text/plain,hello", "file:///tmp/example", "//example.com", "ftp://example.com",
    "https:///example.com", "https://user:pass@example.com", "https://example.com\\page", "https://example.com/a b",
    `https://example.com/${"a".repeat(2048)}`,
  ]) {
    assert.equal((await bookmark({ url })).status, 400, url);
  }
  assert.deepEqual((await load({ view: "bookmarks" })).index.items, []);
  assert.equal((await bookmark({ url: "http://example.com" })).saved, true);
  await db.prepare("UPDATE library_bookmarks SET url = ? WHERE id = ?").bind("file:///tmp/example", bookmarkId).run();
  assert.deepEqual((await library.loadLibrarySummary(db)).bookmarks, []);
});

test("index and search pagination return bounded, stable pages", async (t) => {
  const { db, load, search } = await fixture(t);
  const ids = Array.from({ length: 25 }, (_, index) => `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`);
  await db.batch(ids.map((id) => db.prepare(
    "INSERT INTO library_notes (id, title, body, updated_at) VALUES (?, 'Trip', 'packing list', 1)",
  ).bind(id)));
  const first = (await load({ view: "notes" })).index;
  const second = (await search("note", "packing", { page: 2 })).search;
  assert.equal(first.hasMore, true);
  assert.equal(second.hasMore, false);
  assert.deepEqual(first.items.map(({ id }) => id), ids.slice(1).reverse());
  assert.deepEqual(second.items.map(({ id }) => id), ids.slice(0, 1));
});

test("Markdown preview renders common formatting, escapes HTML, and never loads external media", () => {
  const html = library.preview([
    "# Trip",
    "",
    "Use **bold**, *emphasis*, and `code`.",
    "",
    "2. First",
    "3. Second",
    "",
    "> Quoted",
    "",
    "```",
    "<script>example</script>",
    "```",
    "",
    '<img src="https://example.com/pixel" alt="raw HTML">',
    "![Photo](https://example.com/photo.png)",
    "[unsafe](data:text/plain,example)",
    "[Guide](https://example.com/guide)",
  ].join("\n"));
  assert.match(html, /<h3>Trip<\/h3>/);
  assert.match(html, /<strong>bold<\/strong>/);
  assert.match(html, /<em>emphasis<\/em>/);
  assert.match(html, /<code>code<\/code>/);
  assert.match(html, /<ol start="2"><li>First<\/li><li>Second<\/li><\/ol>/);
  assert.match(html, /<blockquote>Quoted<\/blockquote>/);
  assert.match(html, /<pre><code>&lt;script&gt;example&lt;\/script&gt;<\/code><\/pre>/);
  assert.match(html, /&lt;img src=/);
  assert.match(html, /\[Image: Photo\]/);
  assert.match(html, /<a href="https:\/\/example.com\/guide" target="_blank" rel="noopener noreferrer">Guide<\/a>/);
  assert.doesNotMatch(html, /<img|<script|href="data:/);
});
