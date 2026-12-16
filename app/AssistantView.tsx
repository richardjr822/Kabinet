import { useCallback, useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from "react";
import { Link, useBeforeUnload, useRevalidator } from "react-router";
import type { CalendarProposal, Panel } from "./assistant";
import type { View } from "./Navigation";
import { Icon } from "./Icon";
import "./assistant.css";

async function post(body: object, signal?: AbortSignal) {
  const response = await fetch("/api/assistant", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    redirect: "error",
    signal,
  });
  if (!response.ok) {
    const data = await response.json<{ error?: string }>().catch(() => null);
    throw new Error(data?.error ?? "Could not reach Kabinet. Check your connection and sign in again.");
  }
  return response;
}
function message(error: unknown) {
  return error instanceof Error && error.name === "Error"
    ? error.message
    : "Connection interrupted. Check your chat and workspace before retrying.";
}
const timestamp = new Intl.DateTimeFormat("en-PH", {
  dateStyle: "medium",
  timeStyle: "short",
  timeZone: "Asia/Manila",
});
const providerSettings = "/?view=settings&section=assistant";

// Calendar strings already represent Manila wall time, regardless of device zone.
const scheduleDate = new Intl.DateTimeFormat("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" });
const scheduleTime = new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit", timeZone: "UTC" });

function SchedulePreview({ events }: { events: CalendarProposal[] }) {
  const start = new Date(events[0].starts_at + "Z");
  const end = new Date(start.getTime() + events[0].duration * 60000);
  return <section className="ai-schedule" aria-labelledby="schedule-title" tabIndex={-1}>
    <h2 id="schedule-title">Add to calendar?</h2>
    <p>{scheduleTime.format(start)} – {scheduleTime.format(end)}
      {start.getUTCDate() !== end.getUTCDate() && " next day"} · Manila</p>
    <ul>{events.map(item => <li key={item.starts_at}>
      <time dateTime={item.starts_at}>{scheduleDate.format(new Date(item.starts_at + "Z"))}</time>
      <strong>{item.title}</strong>
    </li>)}</ul>
    <small>Nothing has been added yet.</small>
  </section>;
}

export function Pip({ legacyLink, view }: { legacyLink: boolean; view: View }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [open, setOpen] = useState(false);
  const [visited, setVisited] = useState(false);
  function show(keyboard = false) {
    dialog.current?.classList.toggle("instant", keyboard);
    setVisited(true);
    setOpen(true);
  }
  useLayoutEffect(() => {
    if (open) dialog.current?.showModal();
    else dialog.current?.close();
  }, [open]);
  useEffect(() => { if (legacyLink) show(true); }, [legacyLink]);
  function minimize() {
    setOpen(false);
  }
  return <>
    <button type="button" className="pip-launcher" aria-label="Chat with Pip" title="Chat with Pip"
      aria-haspopup="dialog" aria-expanded={open} aria-controls="pip" onClick={event => show(event.detail === 0)}>
      <img src="/pip.png" alt="" width="64" height="64" />
    </button>
    <dialog className="pip-window" id="pip" aria-labelledby="pip-title" ref={dialog}
      onCancel={event => { event.preventDefault(); minimize(); }}
      onClick={event => { if (event.target === event.currentTarget) minimize(); }}>
      <div className="pip-body">
        {visited && <AssistantView view={view} settings={false} active={open} minimize={minimize} />}
      </div>
    </dialog>
  </>;
}

export function AssistantView({ settings, active, minimize, view }: {
  settings: boolean; active: boolean; view?: View; minimize?: () => void;
}) {
  const [loaded, setLoaded] = useState<{ key: string; data: Panel }>();
  const [chat, setChat] = useState("");
  const [prompt, setPrompt] = useState("");
  const [schedule, setSchedule] = useState<CalendarProposal[] | null>(null);
  const drafts = useRef(new Map<string, string>());
  const retries = useRef(new Map<string, { payload: string; requestId: string }>());
  const [sending, setSending] = useState<AbortController | null>(null);
  const [busy, setBusy] = useState(false);
  const [stream, setStream] = useState("");
  const [error, setError] = useState("");
  const [refresh, setRefresh] = useState(0);
  const revalidator = useRevalidator();
  const sequence = useRef(0);
  const log = useRef<HTMLDivElement>(null);
  const alert = useRef<HTMLDivElement>(null);
  const composer = useRef<HTMLTextAreaElement>(null);
  const followLog = useRef(true);
  const restoreComposer = useRef(false);
  useEffect(() => {
    if (active && matchMedia("(pointer: fine)").matches) restoreComposer.current = true;
  }, [active]);
  const section = settings ? "settings" : "Chat";
  const key = section + chat;
  const panel = loaded?.key === key ? loaded.data : undefined;
  function switchChat(next: string) {
    setSchedule(null);
    followLog.current = true;
    if (prompt) drafts.current.set(chat, prompt);
    else drafts.current.delete(chat);
    setPrompt(drafts.current.get(next) ?? "");
    setChat(next);
    setError("");
  }
  const sync = useEffectEvent(async () => {
    if (busy || document.hidden) return;
    const current = ++sequence.current;
    try {
      const data = await (
        await post({ op: "state", chat, section, includeMemory: false, latestTurn: panel?.latestTurn })
      ).json<Panel>();
      if (sequence.current === current) {
        if (data.reuseChat && panel) {
          data.chats = panel.chats;
          data.turns = panel.turns;
        }
        setLoaded({ key, data });
      }
    } catch (e) {
      if (sequence.current === current) setError(message(e));
    }
  });
  useEffect(() => {
    if (!active) return;
    void sync();
    const reload = () => void sync();
    const interval = setInterval(reload, 30000);
    window.addEventListener("focus", reload);
    document.addEventListener("visibilitychange", reload);
    return () => {
      sequence.current++;
      clearInterval(interval);
      window.removeEventListener("focus", reload);
      document.removeEventListener("visibilitychange", reload);
    };
  }, [active, key, refresh]);
  useBeforeUnload(useCallback((event) => {
    if (prompt || drafts.current.size || busy) event.preventDefault();
  }, [busy, prompt]));
  useEffect(() => {
    if (error && active) alert.current?.focus();
  }, [active, error]);
  useEffect(() => {
    if (schedule && active) document.querySelector<HTMLElement>("#pip .ai-schedule")?.focus();
  }, [active, schedule]);
  useEffect(() => {
    if (active && log.current && followLog.current) log.current.scrollTop = log.current.scrollHeight;
  }, [active, panel?.turns.at(-1)?.seq, stream]);
  useEffect(() => {
    if (!active || busy || !panel) return;
    if (restoreComposer.current && composer.current) {
      const focused = document.activeElement;
      if (!error && (focused === document.body || focused?.matches("#pip") || focused?.closest(".pip-body > header"))) {
        composer.current.focus({ preventScroll: true });
      }
      restoreComposer.current = false;
    }
  }, [active, busy, error, panel]);

  async function act(op: string, data: object = {}) {
    if (busy) return;
    setBusy(true);
    setError("");
    sequence.current++;
    try {
      const controller = op === "send" ? new AbortController() : null;
      if (controller) setSending(controller);
      const response = await post({ op, ...data }, controller?.signal);
      if (op === "send") {
        const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader();
        let pending = "",
          reply = "",
          finished = false;
        while (!finished) {
          const { value, done } = await reader.read();
          if (done) break;
          const lines = (pending + value).split("\n");
          pending = lines.pop()!;
          for (const line of lines) {
            const event = JSON.parse(line);
            if (event.error) throw new Error(event.error);
            if (event.schedule) {
              setSchedule(event.schedule);
              return;
            }
            if (event.status) {
              reply = "";
              setStream(event.status);
            }
            if (event.delta) {
              reply += event.delta;
              setStream(reply);
            }
            if (event.done) {
              if (event.receipt !== retries.current.get(chat)?.requestId)
                throw new Error("Unconfirmed result. Check your chat and workspace before retrying.");
              retries.current.delete(chat);
              finished = true;
              drafts.current.delete(chat);
              setChat(event.chat);
              setSchedule(null);
              setPrompt("");
              break;
            }
          }
        }
        if (!finished) throw new Error("Stream interrupted. Check your chat and workspace before retrying.");
      }
      if (op === "send") void revalidator.revalidate();
    } catch (e) {
      setError(e instanceof Error && e.name === "AbortError"
        ? "Stopped waiting. Changes may already be saved. Check your chat and workspace before retrying."
        : message(e));
    } finally {
      setSending(null);
      setBusy(false);
      setStream("");
      setRefresh((n) => n + 1);
    }
  }

  return (
    <>
      {!settings && <header>
        <img src="/pip.png" alt="" width="36" height="36" />
        <h2 id="pip-title">Pip</h2>
        {!!loaded?.data.chats.length && <label className="pip-history icon-button" title="Chat history">
          <Icon name="history" />
          <select aria-label="Chat history" disabled={busy} value={chat} onChange={e => switchChat(e.target.value)}>
            <option value="">New chat</option>
            {loaded.data.chats.map(c => <option key={c.chat} value={c.chat}>{c.title}</option>)}
          </select>
        </label>}
        {chat && <button type="button" className="icon-button" aria-label="New chat" title="New chat"
          disabled={busy} onClick={() => switchChat("")}><Icon name="edit" /></button>}
        <button type="button" className="icon-button" aria-label="Minimize chat" title="Minimize chat"
          onClick={minimize}><Icon name="down" size={22} /></button>
      </header>}
      <section className="assistant">
        {error && (
          <div role="alert" tabIndex={-1} ref={alert}>
            {error}{" "}
            <button
              className="text-button"
              onClick={() => {
                setError("");
                setRefresh((n) => n + 1);
              }}
            >
              Refresh
            </button>
          </div>
        )}
        {sending && <div className="ai-line" role="status">
          <small>Waiting for Pip…</small>
          <button type="button" className="text-button" onClick={() => sending.abort()}>Stop</button>
        </div>}
        {!panel ? (
          !error && <p role="status">Loading {settings ? "settings" : "chat"}…</p>
        ) : settings ? (
          <div className="ai-panel ai-settings">
            <h2>Assistant provider</h2>
            <p>
              Pip can use and update workspace records when you ask. This provider may receive relevant data,
              including journal and finance records, and up to six earlier turns
              when you continue a chat. Start a new chat to leave them out. Kabinet saves your conversations.
            </p>
            {panel.providers.length ? (
              <label>
                Configured provider
                <select
                  disabled={busy}
                  value={panel.selected ?? ""}
                  onChange={(e) => void act("provider", { provider: e.target.value, revision: panel.revision })}
                >
                  {!panel.selected && (
                    <option value="" disabled>
                      Choose a provider
                    </option>
                  )}
                  {panel.providers.map((name) => (
                    <option key={name}>{name}</option>
                  ))}
                </select>
              </label>
            ) : (
              <p>No provider configured on the Worker.</p>
            )}
          </div>
        ) : (
          <fieldset disabled={busy}>
              <div className="ai-panel ai-chat">
                {schedule && <SchedulePreview events={schedule} />}
                <div className="ai-log" hidden={!!schedule} ref={log} role="log" aria-label="Conversation"
                  tabIndex={chat || stream ? 0 : undefined} aria-busy={busy}
                  onScroll={(e) => {
                    const { scrollHeight, scrollTop, clientHeight } = e.currentTarget;
                    if (clientHeight) followLog.current = scrollHeight - scrollTop - clientHeight < 32;
                  }}>
                  {!chat && !busy && (
                    <div className="ai-start">
                      <img src="/pip.png" width="68" height="68" alt="" />
                      <h2>Hi, I’m Pip!</h2>
                      {panel.selected ? <p>How can I help today?</p> : <>
                        <p>{panel.providers.length ? "Choose a provider to start chatting." : "Chat needs a provider to get started."}</p>
                        <Link className="quiet-button" to={providerSettings} onClick={minimize}>
                          Assistant settings <Icon name="open" size={16} />
                        </Link>
                      </>}
                    </div>
                  )}
                  {panel.turns
                    .filter((t) => t.chat === chat)
                    .map((t) => (
                      <article key={t.seq}>
                        <p>{t.prompt}</p>
                        <small>
                          {t.provider} · {timestamp.format(t.created_at)}
                        </small>
                        <div className="ai-reply">{t.reply}</div>
                      </article>
                    ))}
                  {stream && <div className="ai-reply" aria-hidden="true">{stream}</div>}
                </div>
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    followLog.current = true;
                    restoreComposer.current = e.currentTarget.contains(document.activeElement);
                    const payload = {
                      chat: chat || undefined,
                      mode: schedule ? "create" : "auto",
                      area: schedule ? "calendar_entries" : undefined,
                      view,
                      scheduleStart: schedule?.[0].starts_at,
                      prompt,
                    };
                    const serialized = JSON.stringify(payload);
                    const previous = retries.current.get(chat);
                    const requestId = previous?.payload === serialized ? previous.requestId : crypto.randomUUID();
                    retries.current.set(chat, { payload: serialized, requestId });
                    void act("send", { ...payload, requestId, providerRevision: panel.revision });
                  }}
                >
                  {schedule && <div className="ai-line">
                    <button type="button" className="text-button" onClick={() => {
                      setSchedule(null);
                      setError("");
                      requestAnimationFrame(() => composer.current?.focus());
                    }}>Edit message</button>
                    <button type="submit" className="ai-primary" disabled={!panel.selected}>
                      <Icon name="calendar" size={17} />Add {schedule.length} event{schedule.length === 1 ? "" : "s"}
                    </button>
                  </div>}
                  <div hidden={!!schedule}>
                  <div className="ai-composer">
                    <textarea
                      ref={composer}
                      rows={1}
                      aria-label="Message"
                      maxLength={4000}
                      required
                      value={prompt}
                      placeholder="Message Pip…"
                      onKeyDown={event => {
                        if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing &&
                            matchMedia("(pointer: fine)").matches) {
                          event.preventDefault();
                          if (panel.selected && prompt.trim()) event.currentTarget.form?.requestSubmit();
                        }
                      }}
                      onChange={(e) => setPrompt(e.target.value)}
                    />
                    <button
                      className="ai-primary"
                      aria-label="Send"
                      title="Send"
                      disabled={!panel.selected || !prompt.trim()}
                    >
                      <Icon name="send" size={18} />
                    </button>
                  </div>
                  {panel.selected && <small className="ai-disclosure">
                    {panel.selected} may receive relevant workspace records{chat && " and up to six prior turns"}.
                  </small>}
                  </div>
                </form>
              </div>
          </fieldset>
        )}
      </section>
    </>
  );
}
