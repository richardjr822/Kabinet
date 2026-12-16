import { write } from "./form.server";
import { isId, readInteger } from "./form.server";
import {
  libraryLimits, safeWebUrl, type LibraryActionResult, type LibraryBookmark, type LibraryFilters,
  type LibraryFolder, type LibraryIndex, type LibraryKind, type LibraryListItem, type LibraryNote, type LibraryRecord,
} from "./library";

type Failure = { error: string; status: number; conflict?: true };
type LibraryResult = Extract<LibraryActionResult, { saved: true }> | Failure;
type StoredBookmark = Omit<LibraryBookmark, "tags"> & { tags: string };
type NoteListItem = Extract<LibraryListItem, { kind: "note" }>;

const pageSize = 24;
const commonFields = "id, title, folder_id, updated_at, revision";
const noteFields = `'note' AS kind, ${commonFields}`;
const bookmarkFields = `'bookmark' AS kind, ${commonFields}, url, description, tags`;
const invalid = { error: "This library request is invalid. Refresh the view and try again.", status: 400 };
const folderMissing = { error: "That folder is unavailable. Choose another folder or use Unfiled.", status: 400 };
const folderTaken = { error: "A folder already uses that name.", status: 400 };
const conflict = {
  error: "This item changed in another tab or device. Review the latest version before saving.",
  status: 409,
  conflict: true,
} as const;
const saved = { saved: true } as const;

function tableFor(kind: LibraryKind) {
  return kind === "note" ? "library_notes" : "library_bookmarks";
}

function readFolderFilter(value: FormDataEntryValue | null) {
  return value === "unfiled" || isId(value) ? value : "";
}

function readPage(value: FormDataEntryValue | null) {
  const page = readInteger(value) ?? 1;
  return page > 0 && page <= 10_000 ? page : 1;
}

function readTag(value: FormDataEntryValue | null) {
  if (typeof value !== "string" || value.length > libraryLimits.tag || /[\u0000-\u001f\u007f,]/.test(value)) return "";
  const tag = value.normalize("NFKC").trim().toLowerCase();
  return tag.length <= libraryLimits.tag && !tag.includes(",") ? tag : "";
}

function parseBookmark(bookmark: StoredBookmark): LibraryBookmark {
  return { ...bookmark, tags: JSON.parse(bookmark.tags) as string[] };
}

async function loadIndex(db: D1Database, filters: LibraryFilters, query = ""): Promise<LibraryIndex> {
  const { kind, folder, tag, page } = filters;
  const conditions: string[] = [];
  const values: (string | number)[] = [];
  if (folder === "unfiled") conditions.push("folder_id IS NULL");
  else if (folder) {
    conditions.push("folder_id = ?");
    values.push(folder);
  }
  if (kind === "bookmark" && tag) {
    conditions.push("EXISTS (SELECT 1 FROM json_each(tags) WHERE value = ?)");
    values.push(tag);
  }
  if (query) {
    conditions.push(kind === "note"
      ? "instr(lower(title || char(10) || body), lower(?)) > 0"
      : "instr(lower(title || char(10) || url || char(10) || description), lower(?)) > 0 OR EXISTS (SELECT 1 FROM json_each(tags) WHERE instr(value, lower(?)) > 0)");
    values.push(query);
    if (kind === "bookmark") values.push(query.normalize("NFKC").toLowerCase());
  }
  const where = conditions.length ? ` WHERE (${conditions.join(") AND (")})` : "";
  const columns = kind === "note" ? `${noteFields}, substr(body, 1, 180) AS excerpt` : bookmarkFields;
  const statement = db.prepare(
    `SELECT ${columns} FROM ${tableFor(kind)}${where} ORDER BY updated_at DESC, id DESC LIMIT ? OFFSET ?`,
  ).bind(...values, pageSize + 1, (page - 1) * pageSize);
  const rows = kind === "note"
    ? (await statement.all<NoteListItem>()).results
    : (await statement.all<StoredBookmark>()).results.map(parseBookmark);
  return { items: rows.slice(0, pageSize), hasMore: rows.length > pageSize };
}

async function loadRecord(db: D1Database, kind: LibraryKind, id: string): Promise<LibraryRecord | null> {
  if (kind === "note") {
    return db.prepare(`SELECT ${noteFields}, body FROM library_notes WHERE id = ?`).bind(id).first<LibraryNote>();
  }
  const bookmark = await db.prepare(`SELECT ${bookmarkFields} FROM library_bookmarks WHERE id = ?`)
    .bind(id).first<StoredBookmark>();
  return bookmark ? parseBookmark(bookmark) : null;
}

export async function loadLibrary(db: D1Database, params: URLSearchParams) {
  const kind = params.get("view") === "bookmarks" ? "bookmark" : "note";
  const selected = params.get(kind);
  const selection = selected === "new" || isId(selected) ? selected : "";
  const filters: LibraryFilters = {
    kind,
    folder: readFolderFilter(params.get("folder")),
    tag: kind === "bookmark" ? readTag(params.get("tag")) : "",
    page: readPage(params.get("page")),
  };
  const [folders, tags, index, record] = await Promise.all([
    db.prepare("SELECT id, name, revision FROM library_folders WHERE kind = ? ORDER BY name_key, id")
      .bind(kind).all<LibraryFolder>(),
    kind === "bookmark"
      ? db.prepare("SELECT DISTINCT value AS tag FROM library_bookmarks, json_each(tags) ORDER BY tag").all<{ tag: string }>()
      : null,
    loadIndex(db, filters),
    isId(selection) ? loadRecord(db, kind, selection) : null,
  ]);
  return { filters, folders: folders.results, tags: tags?.results.map(({ tag }) => tag) ?? [], index, selection, record };
}

export async function loadLibrarySummary(db: D1Database) {
  const [notes, bookmarks] = await Promise.all([
    db.prepare("SELECT id, title FROM library_notes ORDER BY updated_at DESC, id DESC LIMIT 4").all<{ id: string; title: string }>(),
    db.prepare("SELECT id, title, url FROM library_bookmarks ORDER BY updated_at DESC, id DESC LIMIT 4")
      .all<{ id: string; title: string; url: string }>(),
  ]);
  return {
    notes: notes.results,
    bookmarks: bookmarks.results.flatMap((bookmark) => {
      const url = safeWebUrl(bookmark.url);
      return url ? [{ ...bookmark, url }] : [];
    }),
  };
}

function readName(value: FormDataEntryValue | null, max: number) {
  if (typeof value !== "string" || /[\u0000-\u001f\u007f]/.test(value)) return "";
  const name = value.trim();
  return name.length <= max ? name : "";
}

function readTags(value: FormDataEntryValue | null) {
  if (typeof value !== "string" || value.length > (libraryLimits.tag + 2) * libraryLimits.tags) return null;
  const terms = value.split(",").map((tag) => tag.trim()).filter(Boolean);
  const tags = terms.map(readTag);
  if (tags.includes("") || terms.length > libraryLimits.tags) return null;
  return [...new Set(tags)].sort();
}

async function findFolder(db: D1Database, kind: LibraryKind, id: string) {
  return db.prepare("SELECT id, name, revision FROM library_folders WHERE id = ? AND kind = ?")
    .bind(id, kind).first<LibraryFolder>();
}

async function folderAction(
  db: D1Database, form: FormData, kind: LibraryKind, operation: string, id: string,
): Promise<LibraryResult> {
  const revision = readInteger(form.get("revision"));
  if (operation === "delete") {
    if (revision === null) return invalid;
    const [, removed] = await db.batch([
      db.prepare(
        `UPDATE ${tableFor(kind)} SET folder_id = NULL, revision = revision + 1 WHERE folder_id = ?
         AND EXISTS (SELECT 1 FROM library_folders WHERE id = ? AND kind = ? AND revision = ?)`,
      ).bind(id, id, kind, revision),
      db.prepare("DELETE FROM library_folders WHERE id = ? AND kind = ? AND revision = ?").bind(id, kind, revision),
    ]);
    return removed.meta.changes ? saved : conflict;
  }

  const name = readName(form.get("name"), libraryLimits.folder);
  if (!name) return { error: "Enter a folder name up to 80 characters.", status: 400 };
  const key = name.normalize("NFKC").toLowerCase();
  if (operation === "create") {
    const changed = await write(form, db.prepare(
      "INSERT INTO library_folders (id, kind, name, name_key) VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING",
    ).bind(id, kind, name, key));
    if (changed) return { saved: true, id };
    const existing = await findFolder(db, kind, id);
    return existing?.revision === 0 && existing.name === name ? { saved: true, id } : folderTaken;
  }

  if (operation !== "edit" || revision === null) return invalid;
  const changed = await write(form, db.prepare(
    `UPDATE library_folders SET name = ?, name_key = ?, revision = revision + 1
     WHERE id = ? AND kind = ? AND revision = ?
       AND NOT EXISTS (SELECT 1 FROM library_folders WHERE kind = ? AND name_key = ? AND id <> ?)`,
  ).bind(name, key, id, kind, revision, kind, key, id));
  if (changed) return saved;
  const existing = await findFolder(db, kind, id);
  return existing?.revision === revision ? folderTaken : conflict;
}

async function recordAction(
  db: D1Database, form: FormData, kind: LibraryKind, operation: string, id: string,
): Promise<LibraryResult> {
  const table = tableFor(kind);
  const revision = readInteger(form.get("revision"));
  if (operation === "delete") {
    if (revision === null) return invalid;
    const changed = await write(form, db.prepare(`DELETE FROM ${table} WHERE id = ? AND revision = ?`).bind(id, revision));
    return changed ? saved : conflict;
  }

  if (operation !== "create" && (operation !== "edit" || revision === null)) return invalid;
  const title = readName(form.get("title"), libraryLimits.title);
  if (!title) return { error: "Enter a title up to 160 characters.", status: 400 };
  const folder = form.get("folder_id");
  if (folder !== "" && folder !== null && !isId(folder)) return folderMissing;
  const folderId = folder || null;
  const columns = ["title", "folder_id"];
  const content: (string | null)[] = [title, folderId];
  if (kind === "note") {
    const body = form.get("body");
    if (typeof body !== "string" || body.length > libraryLimits.note || body.includes("\0")) {
      return { error: "Notes can contain up to 50,000 characters of text.", status: 400 };
    }
    columns.push("body");
    content.push(body);
  } else {
    const rawUrl = form.get("url");
    const url = typeof rawUrl === "string" ? safeWebUrl(rawUrl) : undefined;
    if (!url) return { error: "Enter a valid web address starting with https:// or http://.", status: 400 };
    const description = form.get("description") ?? "";
    if (typeof description !== "string" || description.length > libraryLimits.description || description.includes("\0")) {
      return { error: "Descriptions can contain up to 500 characters of text.", status: 400 };
    }
    const tags = readTags(form.get("tags") ?? "");
    if (!tags) return { error: "Enter up to 12 comma-separated tags of up to 32 characters each.", status: 400 };
    columns.push("url", "description", "tags");
    content.push(url, description.trim(), JSON.stringify(tags));
  }

  const folderAvailable = "(? IS NULL OR EXISTS (SELECT 1 FROM library_folders WHERE id = ? AND kind = ?))";
  const folderValues = [folderId, folderId, kind];
  const now = Date.now();
  if (operation === "create") {
    const changed = await write(form, db.prepare(
      `INSERT INTO ${table} (id, updated_at, ${columns.join(", ")})
       SELECT ?, ?, ${columns.map(() => "?").join(", ")} WHERE ${folderAvailable}
       ON CONFLICT(id) DO NOTHING`,
    ).bind(id, now, ...content, ...folderValues));
    if (changed) return { saved: true, id };
    const existing = await db.prepare(`SELECT revision, ${columns.join(", ")} FROM ${table} WHERE id = ?`)
      .bind(id).first<Record<string, unknown>>();
    if (existing) {
      return existing.revision === 0 && columns.every((column, index) => existing[column] === content[index])
        ? { saved: true, id } : conflict;
    }
    return folderMissing;
  }

  const changed = await write(form, db.prepare(
    `UPDATE ${table} SET ${columns.map((column) => `${column} = ?`).join(", ")},
       updated_at = max(updated_at, ?), revision = revision + 1
     WHERE id = ? AND revision = ? AND ${folderAvailable}`,
  ).bind(...content, now, id, revision, ...folderValues));
  if (changed) return { saved: true, id };
  const existingRevision = await db.prepare(`SELECT revision FROM ${table} WHERE id = ?`).bind(id).first<number>("revision");
  return existingRevision === revision ? folderMissing : conflict;
}

export async function libraryAction(db: D1Database, form: FormData): Promise<LibraryResult> {
  const intent = form.get("intent");
  if (typeof intent !== "string") return invalid;
  try {
    if (intent === "library-search") {
      const kind = form.get("kind");
      const query = readName(form.get("query"), libraryLimits.search);
      if ((kind !== "note" && kind !== "bookmark") || !query) return invalid;
      const filters: LibraryFilters = {
        kind,
        folder: readFolderFilter(form.get("folder")),
        tag: kind === "bookmark" ? readTag(form.get("tag")) : "",
        page: readPage(form.get("page")),
      };
      return { saved: true, search: { ...filters, query, ...await loadIndex(db, filters, query) } };
    }

    const match = /^library-(note|bookmark|folder)-(create|edit|delete)$/.exec(intent);
    const id = form.get("id");
    if (!match || !isId(id)) return invalid;
    const [, resource, operation] = match;
    const kind = resource === "folder" ? form.get("kind") : resource;
    if (kind !== "note" && kind !== "bookmark") return invalid;
    return resource === "folder"
      ? await folderAction(db, form, kind, operation, id)
      : await recordAction(db, form, kind, operation, id);
  } catch (error) {
    if (error instanceof Error && error.message.includes("retired personal ID")) return conflict;
    return { error: "The library is temporarily unavailable. Try again.", status: 503 };
  }
}
