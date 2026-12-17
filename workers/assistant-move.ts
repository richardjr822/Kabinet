import { isCalendarStart, type CalendarEntry } from "../app/calendar";
import { moveStatements } from "../app/calendar.server";
import { RequestError } from "./assistant-error";
import type { Call, Tool } from "./assistant-provider";
import { discardQueuedSession, guardSessionPlacements } from "./assistant-session";

export const moveTool: Tool = {
  name: "move_session",
  description: "Move the selected work session to a specific Manila date and time. Ask if ambiguous.",
  parameters: {
    type: "object",
    additionalProperties: false,
    required: ["id", "revision", "starts_at"],
    properties: { id: { type: "string" }, revision: { type: "integer" }, starts_at: { type: "string" } },
  },
};

export async function planMove(db: D1Database, entry: CalendarEntry, call: Call, command: string) {
  const args = call.arguments;
  if (
    call.name !== moveTool.name ||
    !args ||
    typeof args !== "object" ||
    Object.keys(args).length !== 3 ||
    !("id" in args) ||
    args.id !== entry.id ||
    !("revision" in args) ||
    args.revision !== entry.revision ||
    !("starts_at" in args) ||
    !isCalendarStart(args.starts_at) ||
    args.starts_at === entry.starts_at ||
    entry.kind !== "session"
  )
    throw new RequestError("Invalid move. Check the session and time.");
  const start = args.starts_at;
  const availability = await guardSessionPlacements(db, [
    { id: entry.id, starts_at: start, duration: entry.duration, currentRevision: entry.revision },
  ]);
  const move = crypto.randomUUID();
  const after = { ...entry, starts_at: start, revision: entry.revision + 1 };
  return {
    ids: [entry.id],
    count: 1,
    reply:
      "Moved “" +
      entry.title +
      "” to " +
      start.replace("T", " ") +
      " Manila time. The task deadline is unchanged.",
    statements: [
      ...availability,
      ...moveStatements(db, entry, start, move),
      discardQueuedSession(db, entry.id, entry.starts_at),
      db
        .prepare(
          `INSERT INTO assistant_changes
        (id,command_id,resource,record_id,label,before_json,after_json,move_id,verified)
        VALUES (?,?,'calendar_entries',?,?,?,?,?,EXISTS(
          SELECT 1 FROM calendar_entries e JOIN calendar_moves m ON m.entry_id=e.id
          WHERE m.id=? AND e.revision=m.entry_revision AND e.starts_at=m.new_start))`,
        )
        .bind(
          crypto.randomUUID(),
          command,
          entry.id,
          entry.title,
          JSON.stringify(entry),
          JSON.stringify(after),
          move,
          move,
        ),
    ],
  };
}
