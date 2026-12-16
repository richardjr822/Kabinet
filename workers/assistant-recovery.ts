import type { Area, Preview } from "../app/assistant";
import { loadCalendar, undoStatements } from "../app/calendar.server";
import { isId } from "../app/form.server";
import { assertFree, discardQueuedSession, RequestError } from "./assistant-move";
import { deleteStatement, fields, guard, key, validArea, type Row } from "./assistant-records";

type Change = {
  id: string;
  command_id: string;
  resource: Area;
  record_id: string;
  label: string;
  before_json: string | null;
  after_json: string | null;
  undone_at: number | null;
  move_id: string | null;
};
const parse = (raw: string | null): Row | null => (raw ? JSON.parse(raw) : null);
function difference(area: Area, before: Row | null, after: Row | null) {
  if (!before) return "Created · Undo removes this record";
  if (!after || after.deleted_at) return "Deleted · Undo restores this record";
  const show = (x: unknown) => (x == null ? "empty" : String(x).slice(0, 100));
  return (
    fields(area)
      .filter((f) => !["revision", "updated_at", "name_key"].includes(f) && before[f] !== after[f])
      .map((f) => f.replaceAll("_", " ") + "  " + show(before[f]) + " → " + show(after[f]))
      .join("\n") || "Saved again"
  );
}

export async function history(db: D1Database, page: number) {
  if (!Number.isSafeInteger(page) || page < 0) throw new RequestError("Invalid history page.");
  const commands = (
    await db
      .prepare("SELECT * FROM assistant_commands ORDER BY rowid DESC LIMIT 6 OFFSET ?")
      .bind(page * 5)
      .all<{ id: string; prompt: string; created_at: number }>()
  ).results;
  const groups: Preview[] = commands.slice(0, 5).map((row) => ({ ...row, changes: [] }));
  const changes = (
    await db
      .prepare(
        "SELECT * FROM assistant_changes WHERE command_id IN (SELECT value FROM json_each(?)) ORDER BY rowid",
      )
      .bind(JSON.stringify(groups.map((g) => g.id)))
      .all<Change>()
  ).results;
  // Fetch live revisions per table, including records deleted since this command.
  const tables = [...new Set(changes.map((c) => c.resource))];
  const lookups = tables.map((area) => {
    validArea(area);
    const ids = changes.filter((c) => c.resource === area).map((c) => c.record_id);
    const dependent =
      area === "habits"
        ? "EXISTS(SELECT 1 FROM habit_checkins WHERE habit_id=habits.id)"
        : area === "tasks"
          ? "EXISTS(SELECT 1 FROM focus_sessions WHERE task_id=tasks.id) OR EXISTS(SELECT 1 FROM calendar_entries WHERE task_id=tasks.id)"
          : "0";
    const completion =
      area === "calendar_entries"
        ? "(SELECT strftime('%Y-%m-%dT%H:%M', completed_at, '+8 hours') FROM tasks WHERE id=calendar_entries.task_id)"
        : "NULL";
    return db
      .prepare(
        `SELECT ${key(area)} AS id,revision, (${dependent}) AS linked, ${completion} AS completion
         FROM ${area} WHERE ${key(area)} IN (SELECT value FROM json_each(?))`,
      )
      .bind(JSON.stringify(ids));
  });
  const live = lookups.length
    ? await db.batch<{ id: string; revision: number; linked: number; completion: string | null }>(lookups)
    : [];
  const retired = tables.includes("journal_entries")
    ? (
        await db
          .prepare("SELECT day,revision FROM journal_retired WHERE day IN (SELECT value FROM json_each(?))")
          .bind(
            JSON.stringify(changes.filter((c) => c.resource === "journal_entries").map((c) => c.record_id)),
          )
          .all<{ day: string; revision: number }>()
      ).results
    : [];
  for (const change of changes) {
    const { resource: area, record_id: id } = change;
    const before = parse(change.before_json),
      after = parse(change.after_json);
    const current = live[tables.indexOf(area)].results.find((r) => String(r.id) === id);
    groups
      .find((group) => group.id === change.command_id)!
      .changes.push({
        id: change.id,
        area,
        label: change.label,
        difference: difference(area, before, after),
        later:
          current?.revision !== after?.revision ||
          (!before && !!current?.linked) ||
          (area === "calendar_entries" &&
            before?.kind === "session" &&
            !!current?.completion &&
            String(before.starts_at) > current.completion) ||
          (area === "journal_entries" &&
            !after &&
            retired.find((r) => r.day === id)?.revision !== before?.revision),
        undone: change.undone_at !== null,
      });
  }
  return { history: groups, more: commands.length > 5 };
}

function restore(db: D1Database, change: Change) {
  const { resource: area, record_id: id } = change;
  validArea(area);
  const before = parse(change.before_json),
    after = parse(change.after_json);
  const statements: D1PreparedStatement[] = [];
  const names = fields(area);
  const pk = key(area);
  if (!before && after) {
    statements.push(deleteStatement(db, area, id, after.revision));
  } else if (before && !after) {
    // Temporarily release exactly this UUID in the same transaction. Recreated
    // records have higher revisions, so delayed edits and deletes remain stale.
    if (area === "journal_entries") {
      statements.push(guard(db, "(SELECT revision FROM journal_retired WHERE day=?)=?", id, before.revision));
    } else {
      statements.push(
        db.prepare("DELETE FROM retired_personal_ids WHERE resource=? AND id=?").bind(area, id),
        guard(db, "changes()=1"),
      );
    }
    statements.push(
      db
        .prepare(`INSERT INTO ${area} (${names.join(",")}) VALUES (${names.map(() => "?").join(",")})`)
        .bind(...names.map((f) => (f === "revision" ? before.revision + 1 : before[f]))),
    );
    if (area === "habits" && Array.isArray(before.checkins) && before.checkins.length) {
      statements.push(
        guard(db, "changes()=1"),
        db
          .prepare(
            `INSERT INTO habit_checkins(habit_id,day,completed,revision)
          SELECT ?,json_extract(value,'$.day'),json_extract(value,'$.completed'),json_extract(value,'$.revision')+1
          FROM json_each(?)`,
          )
          .bind(id, JSON.stringify(before.checkins)),
        guard(db, "changes()=?", before.checkins.length),
      );
    }
  } else if (before && after) {
    if (change.move_id) {
      statements.push(...undoStatements(db, id, after.revision, change.move_id));
    } else {
      const columns = names.filter((f) => f !== pk && f !== "revision");
      const eligibility =
        area === "calendar_entries" && before.kind === "session"
          ? " AND EXISTS(SELECT 1 FROM tasks WHERE id=calendar_entries.task_id AND (completed_at IS NULL OR ?<=strftime('%Y-%m-%dT%H:%M',completed_at,'+8 hours')))"
          : "";
      statements.push(
        db
          .prepare(
            `UPDATE ${area} SET ${columns.map((f) => f + "=?").join(",")}, revision=revision+1
        WHERE ${pk}=? AND revision=?${eligibility}`,
          )
          .bind(
            ...columns.map((f) => before[f]),
            id,
            after.revision,
            ...(eligibility ? [before.starts_at] : []),
          ),
      );
    }
  } else throw new RequestError("Missing recovery content.");
  statements.push(guard(db, "changes()=1"));
  if (after?.kind === "session") statements.push(discardQueuedSession(db, id, String(after.starts_at)));
  return statements;
}

export async function undo(db: D1Database, command: string, ids: string[]) {
  if (!isId(command) || !Array.isArray(ids) || !ids.length || ids.length > 10 || !ids.every(isId)) {
    throw new RequestError("Select changes in one command.");
  }
  const rows = (
    await db
      .prepare(
        `SELECT * FROM assistant_changes WHERE command_id=? AND undone_at IS NULL
    AND id IN (SELECT value FROM json_each(?)) ORDER BY rowid DESC`,
      )
      .bind(command, JSON.stringify(ids))
      .all<Change>()
  ).results;
  if (rows.length !== ids.length) throw new RequestError("This history changed. Refresh before undoing.");
  const statements: D1PreparedStatement[] = [];
  for (const row of rows) {
    if (row.resource !== "calendar_entries") continue;
    const before = parse(row.before_json);
    const after = parse(row.after_json);
    if (before?.kind !== "session" || (after && !after.deleted_at &&
        before.starts_at === after.starts_at && Number(before.duration) <= Number(after.duration))) continue;
    const version = await db.prepare("SELECT version FROM calendar_clock").first<number>("version");
    if (version === null) throw new RequestError("Calendar availability could not be checked. Try again.");
    const { entries } = await loadCalendar(db);
    assertFree(entries, row.record_id, String(before.starts_at), Number(before.duration));
    statements.push(guard(db, "(SELECT version FROM calendar_clock)=?", version));
  }
  statements.push(...rows.flatMap((row) => [
    db
      .prepare("UPDATE assistant_changes SET undone_at=? WHERE id=? AND undone_at IS NULL")
      .bind(Date.now(), row.id),
    guard(db, "changes()=1"),
    ...restore(db, row),
  ]));
  await db.batch(statements);
}

export async function clearHistory(db: D1Database, latest: string) {
  if (!isId(latest)) throw new RequestError("Refresh before clearing recovery history.");
  await db.batch([
    guard(db, "(SELECT id FROM assistant_commands ORDER BY rowid DESC LIMIT 1)=?", latest),
    db.prepare(
      "DELETE FROM calendar_moves WHERE id IN (SELECT move_id FROM assistant_changes WHERE move_id IS NOT NULL)",
    ),
    db.prepare("DELETE FROM assistant_commands"),
  ]);
}
