import { useEffect, useEffectEvent, useRef, useState, type CSSProperties } from "react";
import { useFetcher, useRevalidator } from "react-router";
import { focusElapsed, focusModes, type FocusKind, type LoadedFocusSession } from "./focus";
import type { Task } from "./planning";
import "./focus.css";

type FocusViewProps = {
  tasks: Task[];
  sessions: LoadedFocusSession[];
  selectedTaskId: string | null;
  active: boolean;
};

type FocusResponse = { saved: true } | { error: string };
type TimerIntent = "focus-pause" | "focus-resume" | "focus-end" | "focus-complete";

const modes: FocusKind[] = ["work", "break", "stopwatch"];
const historyDate = new Intl.DateTimeFormat("en-PH", {
  month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZone: "Asia/Manila",
});

function clockText(seconds: number) {
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor(seconds / 60) % 60;
  const remainder = String(seconds % 60).padStart(2, "0");
  return hours ? `${hours}:${String(minutes).padStart(2, "0")}:${remainder}` : `${String(minutes).padStart(2, "0")}:${remainder}`;
}

function durationText(ms: number) {
  const seconds = Math.floor(ms / 1000);
  if (ms > 0 && seconds < 1) return "<1 sec";
  if (seconds < 60) return `${seconds} sec`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)} min${seconds % 60 ? ` ${seconds % 60} sec` : ""}`;
  return `${Math.floor(seconds / 3600)} hr ${Math.floor(seconds / 60) % 60} min`;
}

function useFocusClock(session: LoadedFocusSession | undefined, active: boolean) {
  const observedAt = session?.observed_at ?? 0;
  const runningSince = session?.running_since ?? null;
  const targetMs = session?.target_ms ?? null;
  const elapsedMs = session?.elapsed_ms ?? 0;
  const anchor = useRef({ observedAt: 0, localAt: 0 });
  const [reading, setReading] = useState({ observedAt: 0, now: 0 });

  useEffect(() => {
    if (runningSince === null) return;
    if (anchor.current.observedAt !== observedAt) {
      anchor.current = { observedAt, localAt: Date.now() };
    }
    const localAt = anchor.current.localAt;
    const endAt = targetMs === null ? null : runningSince + targetMs - elapsedMs;
    let interval: number | undefined;
    let deadline: number | undefined;

    function readClock() {
      const now = observedAt + Math.max(0, Date.now() - localAt);
      setReading({ observedAt, now });
      if (endAt !== null && now >= endAt) window.clearInterval(interval);
      return now;
    }

    function refreshClock() {
      window.clearInterval(interval);
      window.clearTimeout(deadline);
      if (document.visibilityState !== "visible") return;

      const now = readClock();
      if (endAt !== null && now >= endAt) return;
      if (active) interval = window.setInterval(readClock, 250);
      if (endAt !== null) deadline = window.setTimeout(readClock, endAt - now);
    }

    refreshClock();
    document.addEventListener("visibilitychange", refreshClock);
    window.addEventListener("pageshow", refreshClock);
    return () => {
      document.removeEventListener("visibilitychange", refreshClock);
      window.removeEventListener("pageshow", refreshClock);
      window.clearInterval(interval);
      window.clearTimeout(deadline);
    };
  }, [active, elapsedMs, observedAt, runningSince, targetMs]);

  return reading.observedAt === observedAt ? reading.now : observedAt;
}

const soundOptions = {
  off: "Off",
  rain: "Soft rain",
  ocean: "Ocean",
  noise: "White noise",
} as const;

type Sound = keyof typeof soundOptions;

function playSound(context: AudioContext, sound: Exclude<Sound, "off">, volume: number) {
  const buffer = context.createBuffer(1, context.sampleRate * 6, context.sampleRate);
  const samples = buffer.getChannelData(0);
  for (let index = 0; index < samples.length; index++) samples[index] = Math.random() * 2 - 1;

  const source = context.createBufferSource();
  source.buffer = buffer;
  source.loop = true;

  const filter = context.createBiquadFilter();
  filter.type = sound === "rain" ? "bandpass" : "lowpass";
  filter.frequency.value = sound === "ocean" ? 430 : sound === "rain" ? 1500 : 9000;
  filter.Q.value = 0.5;

  const level = context.createGain();
  level.gain.value = volume * 0.32;
  source.connect(filter);
  level.connect(context.destination);

  if (sound === "ocean") {
    const swell = context.createGain();
    const depth = context.createGain();
    const waves = context.createOscillator();
    swell.gain.value = 0.65;
    depth.gain.value = 0.38;
    waves.frequency.value = 0.14;
    waves.connect(depth).connect(swell.gain);
    filter.connect(swell).connect(level);
    waves.start();
  } else {
    filter.connect(level);
  }
  source.start();
  return level;
}

function AmbientSounds() {
  const engine = useRef<{ context: AudioContext; level: GainNode } | null>(null);
  const playbackVersion = useRef(0);
  const [sound, setSound] = useState<Sound>("off");
  const [volume, setVolume] = useState(0.45);
  const [error, setError] = useState(false);

  function stopSound() {
    playbackVersion.current++;
    const previous = engine.current;
    engine.current = null;
    if (previous) void previous.context.close().catch(() => {});
  }

  useEffect(() => stopSound, []);

  async function changeSound(nextSound: Sound) {
    stopSound();
    const version = playbackVersion.current;
    setSound(nextSound);
    setError(false);
    if (nextSound === "off") return;

    let context: AudioContext | undefined;
    try {
      context = new AudioContext();
      engine.current = { context, level: playSound(context, nextSound, volume) };
      await context.resume();
    } catch {
      if (playbackVersion.current !== version) return;
      if (context && !engine.current) void context.close().catch(() => {});
      stopSound();
      setSound("off");
      setError(true);
    }
  }

  function changeVolume(nextVolume: number) {
    setVolume(nextVolume);
    const playback = engine.current;
    playback?.level.gain.setTargetAtTime(nextVolume * 0.32, playback.context.currentTime, 0.04);
  }

  return (
    <section className="focus-card focus-sound" aria-label="Ambient sound">
      <h2>Ambient sound</h2>
      <label className="focus-field">
        <span>Sound</span>
        <select value={sound} onChange={(event) => void changeSound(event.currentTarget.value as Sound)}>
          {Object.entries(soundOptions).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </select>
      </label>
      <label className="focus-field">
        <span className="focus-volume-label">Volume <span aria-hidden="true">{Math.round(volume * 100)}%</span></span>
        <input type="range" min="0" max="1" step="0.01" value={volume} disabled={sound === "off"}
          aria-valuetext={`${Math.round(volume * 100)} percent`}
          onChange={(event) => changeVolume(event.currentTarget.valueAsNumber)} />
      </label>
      {error && <p className="focus-error" role="alert">Sound could not play in this browser.</p>}
    </section>
  );
}

export function FocusView({ tasks, sessions, selectedTaskId, active }: FocusViewProps) {
  const fetcher = useFetcher<FocusResponse>();
  const revalidator = useRevalidator();
  const busy = fetcher.state !== "idle";
  const live = sessions.find((session) => session.ended_at === null);
  const history = sessions.filter((session) => session.ended_at !== null);
  const recent = history[0];
  const choiceKey = `${recent?.id ?? ""}:${selectedTaskId ?? ""}`;
  const [modeChoice, setModeChoice] = useState<{ key: string; kind: FocusKind }>();
  const [taskChoice, setTaskChoice] = useState({ from: selectedTaskId, id: selectedTaskId ?? "" });
  const startRequest = useRef<{ id: string; kind: FocusKind; taskId: string } | null>(null);
  const attemptedCompletion = useRef<string | null>(null);

  if (taskChoice.from !== selectedTaskId) {
    setTaskChoice({ from: selectedTaskId, id: selectedTaskId ?? "" });
  }

  const matchingTask = !selectedTaskId || recent?.task_id === selectedTaskId;
  const nextMode = recent?.kind === "work" && recent.elapsed_ms === recent.target_ms && matchingTask
    ? "break"
    : recent?.kind === "stopwatch" && matchingTask ? "stopwatch" : "work";
  const mode = live?.kind ?? (modeChoice?.key === choiceKey ? modeChoice.kind : nextMode);
  const taskId = tasks.some((task) => task.id === taskChoice.id) ? taskChoice.id : "";
  const targetMs = live ? live.target_ms : focusModes[mode].targetMs;
  const now = useFocusClock(live, active);
  const elapsedMs = live ? focusElapsed(live, now) : 0;
  const shownSeconds = targetMs === null ? Math.floor(elapsedMs / 1000) : Math.ceil((targetMs - elapsedMs) / 1000);
  const expired = !!live && targetMs !== null && elapsedMs >= targetMs;
  const paused = !!live && live.running_since === null;
  const status = expired ? (busy ? "Saving session" : "Time is up") : paused ? "Paused" : live ? "Running" : "Ready";
  const error = !busy && fetcher.data && "error" in fetcher.data ? fetcher.data.error : null;

  const refreshAfterError = useEffectEvent(() => { void revalidator.revalidate(); });
  useEffect(() => {
    if (busy || !fetcher.data) return;
    if ("saved" in fetcher.data) startRequest.current = null;
    else refreshAfterError();
  }, [busy, fetcher.data]);

  function sendTimerAction(intent: TimerIntent) {
    if (!live || busy) return;
    void fetcher.submit({ intent, id: live.id, revision: String(live.revision) }, { method: "post" });
  }

  const completeTimer = useEffectEvent(() => sendTimerAction("focus-complete"));
  const liveVersion = live ? `${live.id}:${live.revision}` : null;
  useEffect(() => {
    if (!expired || !liveVersion || busy || attemptedCompletion.current === liveVersion) return;
    attemptedCompletion.current = liveVersion;
    completeTimer();
  }, [busy, expired, liveVersion]);

  function startTimer() {
    if (live || busy) return;
    const linkedTask = mode === "break" ? "" : taskId;
    if (startRequest.current?.kind !== mode || startRequest.current.taskId !== linkedTask) {
      startRequest.current = { id: crypto.randomUUID(), kind: mode, taskId: linkedTask };
    }
    void fetcher.submit({ intent: "focus-start", id: startRequest.current.id, kind: mode, task_id: linkedTask }, { method: "post" });
  }

  return (
    <div className="focus-layout" hidden={!active}>
      <section className="focus-card focus-timer" aria-label="Timer">
        <div className="focus-timer-header">
          <h2>Timer</h2>
          <span className="focus-status" role="status">{status}</span>
        </div>

        <div className="focus-modes" role="group" aria-label="Timer mode">
          {modes.map((kind) => (
            <button key={kind} type="button" aria-pressed={kind === mode} disabled={!!live || busy}
              onClick={() => setModeChoice({ key: choiceKey, kind })}>
              {focusModes[kind].label}
            </button>
          ))}
        </div>

        <div className="focus-dial" style={{
          "--focus-progress": `${targetMs === null ? 0 : 100 * elapsedMs / targetMs}%`,
        } as CSSProperties}>
          <div className="focus-dial-face">
            <span className="focus-time" role="timer" data-long={shownSeconds >= 3600 || undefined}
              aria-label={`${targetMs === null ? "Time elapsed" : "Time remaining"} ${clockText(shownSeconds)}`}>
              {clockText(shownSeconds)}
            </span>
            <span className="focus-dial-caption">{targetMs === null ? "Elapsed time" : mode === "work" ? "Pomodoro focus" : "Pomodoro break"}</span>
          </div>
        </div>

        {mode !== "break" && (live ? (
          <p className="focus-task-name">{live.task_title ?? "No task linked"}</p>
        ) : (
          <label className="focus-field focus-task-field">
            <span>Task</span>
            <select value={taskId} disabled={busy}
              onChange={(event) => setTaskChoice({ from: selectedTaskId, id: event.currentTarget.value })}>
              <option value="">No task</option>
              {tasks.map((task) => <option key={task.id} value={task.id}>{task.title}</option>)}
            </select>
          </label>
        ))}

        <div className="focus-actions">
          {!live && <button className="focus-primary" type="button" disabled={busy} onClick={startTimer}>
            {mode === "work" ? "Start focus" : mode === "break" ? "Start break" : "Start stopwatch"}
          </button>}
          {live && !expired && <>
            <button className="focus-primary" type="button" disabled={busy}
              onClick={() => sendTimerAction(paused ? "focus-resume" : "focus-pause")}>{paused ? "Resume" : "Pause"}</button>
            <button type="button" disabled={busy} onClick={() => sendTimerAction("focus-end")}>End session</button>
          </>}
          {expired && <button className="focus-primary" type="button" disabled={busy} onClick={() => sendTimerAction("focus-complete")}>
            Save session
          </button>}
        </div>
        {error && <p className="focus-error" role="alert">{error}</p>}
      </section>

      <div className="focus-sidebar">
        <AmbientSounds />
        <section className="focus-card focus-history" aria-label="Recent sessions">
          <h2>Recent sessions</h2>
          {history.length === 0 ? <p className="focus-empty">Finished sessions will appear here.</p> : (
            <ul>
              {history.map((session) => (
                <li key={session.id}>
                  <div>
                    <strong>{session.task_title ?? focusModes[session.kind].label}</strong>
                    <div className="focus-history-meta">
                      {session.task_title && <span>{focusModes[session.kind].label}</span>}
                      <time dateTime={new Date(session.started_at).toISOString()}>{historyDate.format(session.started_at)}</time>
                    </div>
                  </div>
                  <span className="focus-duration">{durationText(session.elapsed_ms)}</span>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
    </div>
  );
}
