import { allowed, areas, type Area, type Mode, type Target } from "../app/assistant";
import { RequestError } from "./assistant-error";

export type Row = Record<string, string | number | null> & { revision: number };
const alerts = "feature in_app push email lead_minutes quiet_start quiet_end";
const internalFields = new Set(["name_key", "created_at", "updated_at", "deleted_at", "email"]);
const searchLimit = 25;
// A closed list for reads, SQL identifiers, snapshots and restoration. No device,
// identity, credential, delivery or chat table can be requested by a model.
const columns: Record<Area, string> = {
  tasks: "id title priority deadline project_id in_progress completed_at created_at",
  projects: "id name repository_url",
  milestones: "id title project_id completed_at",
  calendar_entries: "id title kind task_id starts_at duration recurrence until_date deleted_at",
  focus_sessions: "id kind task_id started_at running_since elapsed_ms target_ms ended_at",
  library_notes: "id title folder_id body updated_at",
  library_bookmarks: "id title folder_id url description tags updated_at",
  library_folders: "id name kind name_key",
  finance_transactions: "id name kind amount_minor posted_on category_id",
  finance_categories: "id name kind name_key",
  finance_budgets: "id month kind amount_minor category_id",
  finance_subscriptions: "id name kind amount_minor category_id starts_on reminder_time recurrence",
  habits: "id name weekly_goal started_on created_at prompt_time",
  journal_entries: "day body updated_at",
  journal_settings: "id prompt_time",
  workspace_preferences: "id theme appearance wallpaper layout",
  reminder_settings: alerts,
  personal_reminder_settings: alerts,
};
export function validArea(area: unknown): asserts area is Area {
  if (typeof area !== "string" || !Object.hasOwn(areas, area))
    throw new RequestError("Select a workspace area.");
}
export function fields(area: Area) {
  validArea(area);
  return [...columns[area].split(" "), "revision"];
}
export const key = (area: Area) => fields(area)[0];
export function snapshot(area: Area) {
  return `(SELECT json_object(${fields(area)
    .map((f) => "'" + f + "'," + f)
    .join(",")}) FROM ${area} WHERE ${key(area)}=?)`;
}
function recordName(row: Row) {
  return row.title ?? row.name ?? row.day ?? row.feature ?? row.month ?? row.kind;
}

function datedField(row: Row) {
  return row.starts_at ?? row.posted_on ?? row.starts_on;
}

function dateDetail(area: Area, row: Row) {
  return String(datedField(row) ??
    (area === "focus_sessions" && row.started_at ? new Date(Number(row.started_at)).toISOString() : ""));
}

export function label(area: Area, row: Row) {
  const title = recordName(row) ?? areas[area];
  const detail = dateDetail(area, row);
  return String(title) + (detail ? " · " + detail.replace("T", " ") : "");
}

function target(area: Area, row: Row): Target {
  return { area, id: String(row[key(area)]), revision: row.revision, label: label(area, row) };
}

async function searchRows(
  db: D1Database,
  area: Area,
  query: string,
  offset: number,
  move: boolean,
) {
  validArea(area);
  if (
    typeof query !== "string" ||
    query.length > 160 ||
    !Number.isSafeInteger(offset) ||
    offset < 0 ||
    typeof move !== "boolean"
  )
    throw new RequestError("Invalid search.");
  const list = fields(area);
  const order = [
    "starts_at",
    "day",
    "posted_on",
    "month",
    "updated_at",
    "started_at",
    "created_at",
    "starts_on",
  ].find((f) => list.includes(f));
  const conditions: string[] = [];
  if (area === "calendar_entries") {
    conditions.push("deleted_at IS NULL");
    if (move)
      conditions.push(`kind='session' AND EXISTS(SELECT 1 FROM tasks WHERE tasks.id=calendar_entries.task_id AND
        (completed_at IS NULL OR calendar_entries.starts_at<=strftime('%Y-%m-%dT%H:%M',completed_at,'+8 hours')))`);
  }
  const term = query.trim();
  if (term) {
    const matches = list
      .filter((column) => column !== "revision" && !internalFields.has(column))
      .map((column) => `instr(lower(${column}),lower(?1))>0`);
    conditions.push(`(${matches.join(" OR ")})`);
  }
  const rows = await db
    .prepare(
      `SELECT ${list.filter((f) => f !== "body").join(",")} FROM ${area}
    ${conditions.length ? `WHERE ${conditions.join(" AND ")}` : ""}
    ORDER BY ${order ? order + " DESC," : ""} ${key(area)} LIMIT ${searchLimit} OFFSET ?`,
    )
    .bind(...(term ? [term, offset] : [offset]))
    .all<Row>();
  return rows.results;
}

export async function search(db: D1Database, area: Area, query = "", offset = 0, move = false): Promise<Target[]> {
  return (await searchRows(db, area, query, offset, move)).map((row) => target(area, row));
}

export async function selectWriteTarget(db: D1Database, area: Area, query: string, mode: Mode, prompt: string): Promise<Target> {
  if (area === "focus_sessions" && mode === "edit") {
    const active = await db.prepare("SELECT id,revision FROM focus_sessions WHERE ended_at IS NULL")
      .first<{ id: string; revision: number }>();
    if (!active) throw new RequestError("There is no active focus timer.");
    return { area, ...active, label: "Active timer" };
  }
  const singleton = area === "workspace_preferences" || area === "journal_settings";
  if (!singleton && !query) throw new RequestError("Which record do you mean? Include its name or date.");
  const matches = await searchRows(db, area, singleton ? "" : query, 0, mode === "move");
  const term = query.toLowerCase();
  let candidates = matches;
  if (!singleton) {
    const name = (row: Row) => String(recordName(row) ?? "").toLowerCase();
    const exact = matches.filter((row) => name(row) === term);
    candidates = exact.length || query.length < 2 || mode === "delete"
      ? exact
      : matches.filter((row) => name(row).includes(term) || dateDetail(area, row).toLowerCase().includes(term));
  }
  if (mode === "delete" && candidates.some((row) => datedField(row) != null)) {
    // A date inside the name belongs to the name. A day outside it can qualify the deletion.
    const isoDay = /\b\d{4}-\d{2}-\d{2}\b/g;
    const datePrompt = term.match(isoDay) ? prompt.toLowerCase().replace(term, " ") : prompt;
    const dates = new Set(datePrompt.match(isoDay));
    if (dates.size > 1) throw new RequestError("Include one date to identify the record.");
    const [date] = dates;
    if (date) candidates = candidates.filter((row) => String(datedField(row)).slice(0, 10) === date);
  }
  if (!candidates.length) throw new RequestError("I couldn’t find that record. Include its exact name or date.");
  // A full search page may hide another exact match.
  if (matches.length === searchLimit || candidates.length !== 1)
    throw new RequestError("Several records match. Include a more specific name or date.");
  return target(area, candidates[0]);
}

export type RecordContext = { area: Area; id: string; row: Row; checkins?: Row[]; totalCheckins?: number };

export function providerRecord(record: RecordContext, mode: Mode, commandArea?: Area) {
  const { area, id, row, checkins, totalCheckins } = record;
  const identity = { area, id, revision: row.revision, label: label(area, row) };
  if (mode === "delete") return identity;
  if (mode === "create" || (mode === "edit" && area !== commandArea)) {
    return { ...identity, kind: row.kind };
  }
  const values = Object.fromEntries(Object.entries(row).filter(([column]) => !internalFields.has(column)));
  return {
    ...values,
    area,
    id,
    checkins: checkins?.map(({ day, completed }) => ({ day, completed })),
    totalCheckins,
  };
}

export async function resolve(db: D1Database, targets: Target[], mode: Mode = "ask", commandArea?: Area) {
  if (!Array.isArray(targets) || targets.length > 20) throw new RequestError("Select up to 20 records.");
  if (!targets.length) return [];
  const seen = new Set<string>();
  const statements = targets.map((target) => {
    if (!target || typeof target !== "object") throw new RequestError("Invalid record selection.");
    const { area, id, revision } = target;
    validArea(area);
    if (
      typeof id !== "string" ||
      !id ||
      id.length > 80 ||
      !Number.isSafeInteger(revision) ||
      revision < 0 ||
      seen.has(`${area}:${id}`)
    ) {
      throw new RequestError("Invalid record selection.");
    }
    seen.add(`${area}:${id}`);
    return db
      .prepare(`SELECT ${fields(area).join(",")} FROM ${area} WHERE ${key(area)}=? AND revision=?`)
      .bind(id, revision);
  });
  const fullHistory = mode === "delete" && commandArea === "habits";
  const habitIds =
    mode === "ask" || fullHistory
      ? targets.filter((target) => target.area === "habits").map((target) => target.id)
      : [];
  if (habitIds.length) {
    const sql = fullHistory
      ? `SELECT habit_id,day,completed,revision FROM habit_checkins
         WHERE habit_id IN (SELECT value FROM json_each(?)) ORDER BY day DESC`
      : `SELECT habit_id,day,completed,revision,total FROM (
           SELECT habit_id,day,completed,revision,
             SUM(completed) OVER (PARTITION BY habit_id) AS total,
             row_number() OVER (PARTITION BY habit_id ORDER BY day DESC) AS position
           FROM habit_checkins WHERE habit_id IN (SELECT value FROM json_each(?))
         ) WHERE position<=31 ORDER BY day DESC`;
    statements.push(db.prepare(sql).bind(JSON.stringify(habitIds)));
  }
  const results = await db.batch<Row>(statements);
  const history = habitIds.length ? results.pop()!.results : [];
  return results.map((result, i): RecordContext => {
    const { area, id } = targets[i];
    const row = result.results[0];
    if (!row || row.deleted_at != null)
      throw new RequestError("A selection changed. Search again for its latest revision.");
    if (area !== "habits" || !habitIds.includes(id)) return { area, id, row };
    const entries = history.filter((entry) => entry.habit_id === id);
    const checkins = entries.map(({ day, completed, revision }) => ({ day, completed, revision }));
    return {
      area,
      id,
      row,
      checkins,
      totalCheckins: fullHistory ? undefined : Number(entries[0]?.total ?? 0),
    };
  });
}

export function guard(db: D1Database, condition: string, ...values: unknown[]) {
  return db
    .prepare("INSERT OR REPLACE INTO assistant_guard(id,valid) VALUES(1,(" + condition + "))")
    .bind(...values);
}
export function deleteStatement(db: D1Database, area: Area, id: string, revision: number) {
  validArea(area);
  if (!allowed(area, "delete")) throw new RequestError("This setting cannot be deleted.");
  // Never remove unrecorded check-ins or detach linked workspace records.
  const extra =
    area === "tasks"
      ? " AND NOT EXISTS(SELECT 1 FROM focus_sessions WHERE task_id=tasks.id) AND NOT EXISTS(SELECT 1 FROM calendar_entries WHERE task_id=tasks.id)"
      : area === "habits"
        ? " AND NOT EXISTS(SELECT 1 FROM habit_checkins WHERE habit_id=habits.id)"
        : "";
  return db.prepare(`DELETE FROM ${area} WHERE ${key(area)}=? AND revision=?${extra}`).bind(id, revision);
}
