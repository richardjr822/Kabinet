import { allowed, areas, type Area, type Mode } from "../app/assistant";
import { isCalendarStart } from "../app/calendar";
import { calendarAction } from "../app/calendar.server";
import { defaultLayout } from "../app/dashboard";
import { financeAction } from "../app/finances.server";
import { focusAction } from "../app/focus.server";
import { stagedForm } from "../app/form.server";
import { libraryAction } from "../app/library.server";
import { planningAction } from "../app/planning.server";
import { preferenceAction } from "../app/preferences.server";
import { reminderAction } from "../app/reminders.server";
import { routineAction } from "../app/routines.server";
import { RequestError } from "./assistant-error";
import type { Call, Tool } from "./assistant-provider";
import { discardQueuedSession, guardSessionPlacements } from "./assistant-session";
import {
  deleteStatement,
  guard,
  key,
  label,
  snapshot,
  validArea,
  type RecordContext,
  type Row,
} from "./assistant-records";

const alertFields = "in_app push lead_minutes quiet_start quiet_end";
const referenceAreas: Partial<Record<string, Area>> = {
  project_id: "projects",
  task_id: "tasks",
  folder_id: "library_folders",
  category_id: "finance_categories",
};
const writable: Record<Area, string> = {
  tasks: "title priority deadline project_id status",
  projects: "name repository_url",
  milestones: "title project_id",
  calendar_entries: "title kind starts_at task_id duration recurrence until_date",
  focus_sessions: "kind task_id",
  library_notes: "title body folder_id",
  library_bookmarks: "title url description tags folder_id",
  library_folders: "kind name",
  finance_transactions: "name kind amount category_id posted_on",
  finance_categories: "name kind",
  finance_budgets: "month amount category_id",
  finance_subscriptions: "name amount category_id starts_on recurrence reminder_time",
  habits: "name weekly_goal prompt_time",
  journal_entries: "day body",
  journal_settings: "prompt_time",
  workspace_preferences: "theme appearance wallpaper layout",
  reminder_settings: alertFields,
  personal_reminder_settings: alertFields,
};
function permitted(area: Area, mode: Mode) {
  if (mode === "delete") return [];
  if (mode === "edit") {
    if (area === "focus_sessions") return ["action"];
    if (area === "milestones") return ["toggle"];
    if (area === "journal_entries") return ["body"];
    if (area === "library_folders" || area === "finance_categories") return ["name"];
    if (area === "calendar_entries") return ["title", "duration", "starts_at", "recurrence", "until_date"];
  }
  return writable[area].split(" ").filter((f) => !(mode === "create" && f === "status"));
}

export function changeTool(area: Area, mode: Mode): Tool {
  validArea(area);
  const names = permitted(area, mode);
  return {
    name: "change_records",
    description: `${mode} ${areas[area]}. Only requested fields. Use null id and revision for creates, otherwise copy both.
      Links must use IDs from selected records of the matching type.
      ${area === "calendar_entries" ? "Use kind event, starts_at YYYY-MM-DDTHH:mm in Manila, duration in minutes. For multiple events use one changes array, one entry per date, recurrence none. Midnight ends the previous evening's event." : ""}
      Values are strings. Empty string clears an optional field. Use PHP decimal amount, comma-separated tags,
      YYYY-MM-DD dates, HH:mm times, 0/1 flags. Task deadlines use YYYY-MM-DDTHH:mm in Manila. Preserve the clock when moving a deadline to another date. Task status todo/doing/done or milestone toggle 1 must stand alone.
      Focus action pause/resume/end. Dashboard uses monochrome colors. Keep the legacy theme unchanged. Layout is JSON [{id,wide}],
      appearance light/dark, wallpaper hills/tide/plain. Delete requires empty fields. Ask if unclear.`,
    parameters: {
      type: "object",
      additionalProperties: false,
      required: ["changes"],
      properties: {
        changes: {
          type: "array",
          items: {
            type: "object",
            additionalProperties: false,
            required: ["id", "revision", "fields"],
            properties: {
              id: { type: ["string", "null"] },
              revision: { type: ["integer", "null"] },
              fields: {
                type: "array",
                items: {
                  type: "object",
                  additionalProperties: false,
                  required: ["name", "value"],
                  properties: {
                    name: { type: "string", enum: names.length ? names : ["unused"] },
                    value: { type: "string" },
                  },
                },
              },
            },
          },
        },
      },
    },
  };
}

function invalid(): never {
  throw new RequestError("The proposed changes didn’t match your selection or the required fields.");
}
function exact(value: unknown, keys: string): value is Record<string, unknown> {
  return (
    !!value &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    Object.keys(value).sort().join(" ") === keys
  );
}

async function prepare(
  db: D1Database,
  area: Area,
  mode: Mode,
  id: string,
  target: RecordContext | undefined,
  patch: Map<string, string>,
  command: string,
) {
  const before = target?.row;
  const creating = mode === "create";
  const deleting = mode === "delete";
  const form = stagedForm();
  if (before) {
    for (const [k, v] of Object.entries(before)) form.set(k, v == null ? "" : String(v));
    if (before.amount_minor) form.set("amount", (Number(before.amount_minor) / 100).toFixed(2));
    if (before.tags) form.set("tags", JSON.parse(String(before.tags)).join(","));
    if (area === "workspace_preferences" && !before.layout) form.set("layout", JSON.stringify(defaultLayout));
  }
  for (const [k, v] of patch) form.set(k, v);
  form.set("id", id);
  if (creating && area === "library_notes" && !form.has("body")) form.set("body", "");
  const statements: D1PreparedStatement[] = [];
  async function run(action: (db: D1Database, form: FormData) => Promise<object>, intent: string) {
    form.set("intent", intent);
    const result = await action(db, form);
    if ("error" in result) throw new RequestError(String(result.error));
    if (form.statements.length !== 1) invalid();
    statements.push(form.statements[0]);
  }
  if (deleting && area !== "habits" && area !== "calendar_entries") {
    statements.push(deleteStatement(db, area, id, before!.revision));
  } else
    switch (area) {
      case "tasks":
        if (patch.has("status") && patch.size !== 1) invalid();
        await run(planningAction, creating ? "create" : patch.has("status") ? "status" : "edit");
        break;
      case "projects":
        await run(planningAction, creating ? "create-project" : "edit-project");
        break;
      case "milestones":
        if (!creating && patch.get("toggle") !== "1") invalid();
        await run(planningAction, creating ? "create-milestone" : "toggle-milestone");
        break;
      case "calendar_entries": {
        if (before?.kind === "session" && patch.has("starts_at"))
          throw new RequestError("Ask to move the work session by name and include its new date and time.");
        if (!deleting && form.get("kind") === "session") {
          const start = form.get("starts_at"),
            duration = Number(form.get("duration"));
          if (!isCalendarStart(start) || !Number.isSafeInteger(duration) || duration < 1) invalid();
          statements.push(...(await guardSessionPlacements(db, [{
            id,
            starts_at: start,
            duration,
            current: before && { starts_at: String(before.starts_at), duration: Number(before.duration) },
          }])));
        }
        await run(calendarAction, "calendar-" + mode);
        break;
      }
      case "focus_sessions":
        if (!creating && !["pause", "resume", "end"].includes(patch.get("action") ?? "")) invalid();
        await run(focusAction, creating ? "focus-start" : "focus-" + patch.get("action"));
        break;
      case "library_notes":
      case "library_bookmarks":
      case "library_folders":
        await run(libraryAction, "library-" + area.slice(8, -1) + "-" + mode);
        break;
      case "finance_transactions":
      case "finance_subscriptions":
      case "finance_categories":
      case "finance_budgets":
        await run(
          financeAction,
          "finance-save-" + (area === "finance_categories" ? "category" : area.slice(8, -1)),
        );
        break;
      case "habits":
        if (!form.has("prompt_time")) form.set("prompt_time", "");
        form.set("history_revision", String(target?.checkins?.reduce((n, c) => n + c.revision, 0) ?? 0));
        await run(routineAction, "routine-habit-" + (creating ? "create" : deleting ? "delete" : "update"));
        break;
      case "journal_entries":
        if (creating) {
          form.set("revision", "0");
          const retired = await db.prepare("SELECT revision FROM journal_retired WHERE day=?").bind(id).first<number>("revision");
          form.set("generation", String(retired ?? 0));
        }
        await run(routineAction, "routine-journal-save");
        break;
      case "journal_settings":
        await run(routineAction, "routine-journal-prompt");
        break;
      case "workspace_preferences":
        await run(preferenceAction, "dashboard-save");
        break;
      case "personal_reminder_settings":
      case "reminder_settings":
        await run(reminderAction, "reminder-settings");
        break;
    }
  const saved = before && deleting && target?.checkins ? { ...before, checkins: target.checkins } : before;
  const title = label(area, before ?? (Object.fromEntries(form) as unknown as Row));
  statements.push(
    db
      .prepare(
        `INSERT INTO assistant_changes
    (id,command_id,resource,record_id,label,before_json,after_json,verified)
    VALUES (?,?,?,?,?,?,${snapshot(area)},changes())`,
      )
      .bind(crypto.randomUUID(), command, area, id, title, saved ? JSON.stringify(saved) : null, id),
  );
  if (deleting && before?.kind === "session")
    statements.push(discardQueuedSession(db, id, String(before.starts_at)));
  // Use the same validated form as Calendar, including its conversion of incoming text.
  const event = area === "calendar_entries" && creating && form.get("kind") === "event"
    ? { title: String(form.get("title")).trim(), start: String(form.get("starts_at")) }
    : null;
  return { statements, event };
}

type ProposedEvent = { title: string; start: string };

async function guardNewEvents(db: D1Database, events: ProposedEvent[]) {
  const data = JSON.stringify(events);
  const sameEvent = "candidate.starts_at = event.starts_at AND candidate.title = event.title COLLATE NOCASE";
  const conflict = `WITH requested AS (
    SELECT key AS position, json_extract(value, '$.start') AS starts_at, json_extract(value, '$.title') AS title
    FROM json_each(?)
  )
  SELECT CASE
    WHEN EXISTS (SELECT 1 FROM requested AS event JOIN requested AS candidate ON ${sameEvent}
      WHERE candidate.position > event.position) THEN 'proposed'
    WHEN EXISTS (SELECT 1 FROM requested AS event JOIN calendar_entries AS candidate ON ${sameEvent}
      WHERE candidate.deleted_at IS NULL AND candidate.kind = 'event') THEN 'saved'
  END AS duplicate`;
  const duplicate = await db.prepare(conflict).bind(data).first<string>("duplicate");
  if (duplicate === "proposed")
    throw new RequestError("The schedule contains a duplicate event. Check the dates and try again.");
  if (duplicate === "saved")
    throw new RequestError("An event with the same title and start time already exists. No events were added.");
  // Recheck inside the atomic batch in case another client created a matching event.
  return guard(db, `(${conflict}) IS NULL`, data);
}

export async function planChanges(
  db: D1Database,
  area: Area,
  mode: Mode,
  records: RecordContext[],
  call: Call,
  command: string,
) {
  validArea(area);
  if (
    !["create", "edit", "delete"].includes(mode) ||
    !allowed(area, mode) ||
    call.name !== "change_records" ||
    !exact(call.arguments, "changes") ||
    !Array.isArray(call.arguments.changes)
  )
    invalid();
  const list: unknown[] = call.arguments.changes;
  if (!list.length || list.length > 10) invalid();
  const calendarBatch = area === "calendar_entries" && list.length > 1;
  if (calendarBatch && mode !== "create") invalid();
  const events: ProposedEvent[] = [];
  const used = new Set<string>();
  const names = new Set(permitted(area, mode));
  const references = new Set<RecordContext>();
  const statements: D1PreparedStatement[] = [];
  for (const item of list) {
    if (!exact(item, "fields id revision") || !Array.isArray(item.fields)) invalid();
    const patch = new Map<string, string>();
    for (const field of item.fields) {
      if (
        !exact(field, "name value") ||
        typeof field.name !== "string" ||
        !names.has(field.name) ||
        typeof field.value !== "string" ||
        field.value.includes("\0") ||
        patch.has(field.name)
      )
        invalid();
      const referenceArea = referenceAreas[field.name];
      if (referenceArea && field.value) {
        const referenced = records.find(
          (record) => record.area === referenceArea && record.id === field.value,
        );
        if (!referenced) invalid();
        references.add(referenced);
      }
      patch.set(field.name, field.value);
    }
    if ((mode === "delete") !== (patch.size === 0)) invalid();
    if (calendarBatch && (patch.get("kind") !== "event" || (patch.get("recurrence") ?? "none") !== "none"))
      throw new RequestError("Add recurring events and linked work sessions one at a time.");
    const creating = mode === "create";
    const target = records.find(
      (r) => r.area === area && r.id === item.id && r.row.revision === item.revision,
    );
    if (creating ? item.id !== null || item.revision !== null : !target) invalid();
    const id = creating ? (area === "journal_entries" ? patch.get("day") : crypto.randomUUID()) : target!.id;
    if (!id || used.has(id)) invalid();
    used.add(id);
    const prepared = await prepare(db, area, mode, id, target, patch, command);
    if (prepared.event) events.push(prepared.event);
    statements.push(...prepared.statements);
  }
  if (events.length) statements.unshift(await guardNewEvents(db, events));
  if (references.size) {
    const records = [...references];
    const conditions = records.map(
      ({ area }) => `EXISTS(SELECT 1 FROM ${area} WHERE ${key(area)}=? AND revision=?)`,
    );
    statements.unshift(
      guard(db, conditions.join(" AND "), ...records.flatMap(({ id, row }) => [id, row.revision])),
    );
  }
  return {
    statements,
    ids: [...used],
    count: list.length,
    reply: `${mode === "create" ? "Created" : mode === "edit" ? "Updated" : "Deleted"} ${list.length} ${areas[area].toLowerCase()} record${list.length === 1 ? "" : "s"}.`,
  };
}
