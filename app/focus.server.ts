import { write } from "./form.server";
import { focusElapsed, focusModes, type FocusSession, type LoadedFocusSession } from "./focus";
import { isId, readInteger } from "./form.server";

type FocusResult = { saved: true } | { error: string; status: number };

const saved = { saved: true } as const;
const conflict = { error: "The timer changed in another tab or device. Check its current state and try again.", status: 409 };
const invalid = { error: "The timer request was invalid. Refresh the workspace and try again.", status: 400 };
const unavailable = { error: "The timer could not be updated. Try again.", status: 503 };
const sessionQuery = `SELECT focus_sessions.*, tasks.title AS task_title
                      FROM focus_sessions LEFT JOIN tasks ON tasks.id = focus_sessions.task_id`;

export async function loadFocus(db: D1Database, includeHistory = true): Promise<{ sessions: LoadedFocusSession[] }> {
  const [active, history] = await db.batch<FocusSession>([
    db.prepare(`${sessionQuery} WHERE ended_at IS NULL`),
    ...(includeHistory ? [db.prepare(`${sessionQuery} WHERE ended_at IS NOT NULL ORDER BY ended_at DESC, focus_sessions.id DESC LIMIT 20`)] : []),
  ]);
  const observedAt = Date.now();
  return { sessions: [...active.results, ...(history?.results ?? [])].map((session) => ({ ...session, observed_at: observedAt })) };
}

async function startFocus(db: D1Database, form: FormData, id: string): Promise<FocusResult> {
  const kind = form.get("kind");
  if (kind !== "work" && kind !== "break" && kind !== "stopwatch") return invalid;

  const taskValue = form.get("task_id");
  const taskId = taskValue === "" ? null : taskValue;
  if (taskId !== null && (!isId(taskId) || kind === "break")) return invalid;

  const now = Date.now();
  const changed = await write(form, db.prepare(
    `INSERT INTO focus_sessions (id, kind, task_id, started_at, running_since, target_ms)
     SELECT ?, ?, ?, ?, ?, ? WHERE ? IS NULL OR EXISTS (SELECT 1 FROM tasks WHERE id = ?)
     ON CONFLICT DO NOTHING`,
  ).bind(id, kind, taskId, now, now, focusModes[kind].targetMs, taskId, taskId));
  if (changed) return saved;

  const existing = await db.prepare("SELECT kind, task_id FROM focus_sessions WHERE id = ?")
    .bind(id).first<Pick<FocusSession, "kind" | "task_id">>();
  if (existing) return existing.kind === kind && existing.task_id === taskId ? saved : conflict;
  if (taskId && !await db.prepare("SELECT id FROM tasks WHERE id = ?").bind(taskId).first("id")) {
    return { error: "That task is no longer available. Choose another task or start without one.", status: 400 };
  }
  return { error: "A timer is already active. End that session before starting another.", status: 409 };
}

export async function focusAction(db: D1Database, form: FormData): Promise<FocusResult> {
  const id = form.get("id");
  const intent = form.get("intent");
  if (!isId(id)) return invalid;

  try {
    if (intent === "focus-start") return await startFocus(db, form, id);
    if (intent !== "focus-pause" && intent !== "focus-resume" && intent !== "focus-end" && intent !== "focus-complete") {
      return invalid;
    }

    const revision = readInteger(form.get("revision"));
    if (revision === null) return invalid;

    const session = await db.prepare("SELECT * FROM focus_sessions WHERE id = ?").bind(id).first<FocusSession>();
    if (!session) return conflict;
    const ending = intent === "focus-end" || intent === "focus-complete";
    if (session.ended_at !== null) return ending ? saved : conflict;
    if (session.revision !== revision) return conflict;

    const { running_since: runningSince, target_ms: targetMs } = session;
    if ((intent === "focus-resume" && runningSince !== null) || (intent === "focus-pause" && runningSince === null)) {
      return conflict;
    }

    const now = Math.max(Date.now(), session.started_at, runningSince ?? 0);
    const elapsed = focusElapsed(session, now);
    const expired = runningSince !== null && targetMs !== null && elapsed >= targetMs;
    if (intent === "focus-complete" && !expired) {
      return { error: "The countdown has not ended yet.", status: 409 };
    }

    // Record the scheduled end even if the page returns long after the countdown.
    const endedAt = expired ? runningSince + targetMs - session.elapsed_ms : ending ? now : null;
    const nextRunningSince = intent === "focus-resume" ? now : null;
    const changed = await write(form, db.prepare(
      `UPDATE focus_sessions
       SET running_since = ?, elapsed_ms = ?, ended_at = ?, revision = revision + 1
       WHERE id = ? AND revision = ? AND ended_at IS NULL`,
    ).bind(nextRunningSince, elapsed, endedAt, id, revision));
    if (changed) return saved;

    if (ending) {
      const current = await db.prepare("SELECT ended_at FROM focus_sessions WHERE id = ?")
        .bind(id).first<Pick<FocusSession, "ended_at">>();
      if (current && current.ended_at !== null) return saved;
    }
    return conflict;
  } catch {
    return unavailable;
  }
}
