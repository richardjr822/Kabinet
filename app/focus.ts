export const focusModes = {
  work: { label: "Focus", targetMs: 25 * 60_000 },
  break: { label: "Break", targetMs: 5 * 60_000 },
  stopwatch: { label: "Stopwatch", targetMs: null },
} as const;

export type FocusKind = keyof typeof focusModes;

export type FocusSession = {
  id: string;
  task_id: string | null;
  task_title: string | null;
  kind: FocusKind;
  started_at: number;
  running_since: number | null;
  elapsed_ms: number;
  target_ms: number | null;
  ended_at: number | null;
  revision: number;
};

export type LoadedFocusSession = FocusSession & { observed_at: number };

export function focusElapsed(
  session: Pick<FocusSession, "elapsed_ms" | "running_since" | "target_ms">,
  now: number,
) {
  const runningMs = session.running_since === null ? 0 : Math.max(0, now - session.running_since);
  return Math.min(session.elapsed_ms + runningMs, session.target_ms ?? Infinity);
}
