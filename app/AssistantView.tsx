import { useCallback, useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from "react";
import { Link, useBeforeUnload, useRevalidator } from "react-router";
import type { CalendarProposal, Panel, Target, WorkPlan } from "./assistant";
import { AssistantReply } from "./AssistantReply";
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
  const [plan, setPlan] = useState<WorkPlan>();
  const [deletion, setDeletion] = useState<Target[]>();
  const preview = !!(plan || deletion || schedule);
  const [fallback, setFallback] = useState<string[]>([]);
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
    setPlan(undefined);
    setDeletion(undefined);
    setFallback([]);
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
        await post({ op: "state", chat, section, includeMemory: settings, latestTurn: panel?.latestTurn })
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
    if (preview && active) document.querySelector<HTMLElement>("#pip .ai-schedule")?.focus();
  }, [active, preview]);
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
    setFallback([]);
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
            if (event.fallback) setFallback(event.fallback);
            if (event.plan) { setPlan(event.plan); return; }
            if (event.confirmDelete) { setDeletion(event.confirmDelete); return; }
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
              setPlan(undefined);
              setDeletion(undefined);
              setPrompt("");
              break;
            }
          }
        }
        if (!finished) throw new Error("Stream interrupted. Check your chat and workspace before retrying.");
      }
      if (op !== "send") {
        setLoaded(previous => previous && ({ ...previous, data: { ...previous.data, latestTurn: undefined } }));
      }
      if (op === "send" || op === "undo") void revalidator.revalidate();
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
            {fallback.length > 0 && <details open><summary>Matches in Kabinet</summary>
              <ul>{fallback.map((label,i) => <li key={i}>{label}</li>)}</ul>
            </details>}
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
              saved decisions and relevant excerpts from other chats. Ask explicitly to include journal or finance
              records. Kabinet saves conversations. Cloudflare indexes eligible workspace content for search.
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
                    <option key={name} value={name}>{name === "Groq" ? "Groq 20B" : name}</option>
                  ))}
                </select>
              </label>
            ) : (
              <p>No provider configured on the Worker.</p>
            )}
            <section className="ai-memories">
              <h2>Saved decisions</h2>
              <p>Tell Pip “I prefer mornings for thesis work” or add a preference here. Forgetting a decision leaves the original message in chat history.</p>
              <form key={panel.memories.length} onSubmit={e => {
                e.preventDefault();
                const form = e.currentTarget;
                void act("remember",{text:new FormData(form).get("text")});
              }}>
                <textarea name="text" aria-label="New preference" rows={2} maxLength={2000} required placeholder="What should Pip remember?" />
                <button disabled={busy} className="ai-primary">Remember</button>
              </form>
              {panel.memories.map(m => <form key={m.id + m.body} onSubmit={e => {
                e.preventDefault();
                void act("revise",{id:m.id,text:new FormData(e.currentTarget).get("text")});
              }}>
                <textarea name="text" aria-label="Saved preference" defaultValue={m.body} rows={2} maxLength={2000} required />
                {m.expires && <small>Through {m.expires} · Manila</small>}
                <div className="ai-line">
                  <button className="text-button" disabled={busy}>Save changes</button>
                  <button className="text-button" disabled={busy} type="button" onClick={()=>void act("forget",{id:m.id})}>Forget</button>
                </div>
              </form>)}
            </section>
          </div>
        ) : (
          <fieldset disabled={busy}>
              <div className="ai-panel ai-chat">
                {schedule && <SchedulePreview events={schedule} />}
                {deletion && <section className="ai-schedule" tabIndex={-1}>
                  <h2>Delete {deletion.length === 1 ? "this record" : "these records"}?</h2>
                  <ul>{deletion.map(t => <li key={t.id}>{t.label}</li>)}</ul>
                </section>}
                {plan && <section className="ai-schedule" tabIndex={-1}>
                  <h2>Review your plan</h2>
                  {plan.notes.length > 0 && <p>From {plan.notes.map(n=>n.label).join(", ")}</p>}
                  <p>Each new title creates a task. Add a Manila time to reserve a work session.</p>
                  <ul>{plan.items.map((item,i) => {
                    const update = (patch: Partial<typeof item>) => setPlan({...plan,
                      items:plan.items.map((row,j)=>i===j ? {...row,...patch} : row)});
                    return <li key={i}>
                      <label>{i+1}. {item.task ? "Existing task" : "New task"}
                        <input form="pip-send" required maxLength={160} value={item.title} readOnly={!!item.task}
                          onChange={e=>update({title:e.target.value})} />
                      </label>
                      <label>Start · Manila<input form="pip-send" type="datetime-local" required={!!item.task}
                        value={item.starts_at} onChange={e=>update({starts_at:e.target.value})} /></label>
                      {item.starts_at && <label>Minutes<input form="pip-send" type="number" required min={1} max={1440}
                        value={item.duration || ""} onChange={e=>update({duration:Number(e.target.value)})} /></label>}
                      {plan.items.length>1 && <button type="button" className="text-button"
                        onClick={()=>setPlan({...plan,items:plan.items.filter((_,j)=>i!==j)})}>Remove from plan</button>}
                    </li>;
                  })}</ul>
                </section>}
                <div className="ai-log" hidden={preview} ref={log} role="log" aria-label="Conversation"
                  tabIndex={chat || stream ? 0 : undefined} aria-busy={busy}
                  onScroll={(e) => {
                    const { scrollHeight, scrollTop, clientHeight } = e.currentTarget;
                    if (clientHeight) followLog.current = scrollHeight - scrollTop - clientHeight < 32;
                  }}>
                  {!chat && !busy && (
                    <div className="ai-start">
                      <img src="/pip.png" width="68" height="68" alt="" />
                      <h2>Hi, I’m Pip!</h2>
                      {panel.selected ? <><p>How can I help today?</p>
                        <button type="button" className="text-button" onClick={()=>setPrompt("What’s my schedule this week?")}>Check my week</button>
                        <button type="button" className="text-button" onClick={()=>setPrompt("Turn my notes into tasks and schedule them next week")}>Plan from notes</button>
                      </> : <>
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
                        <AssistantReply text={t.reply} />
                        {t.refs && t.refs.length>0 && <details className="ai-sources">
                          <summary>{t.refs.length} linked {t.refs.length===1 ? "item" : "items"}</summary>
                          <ol>{t.refs.map((r,i)=><li key={i}>{r.label}</li>)}</ol>
                        </details>}
                        {!!t.sources?.length && <details className="ai-sources">
                          <summary>Related chats</summary>
                          {t.sources.map(s=><button key={s.seq} type="button" className="text-button"
                            onClick={()=>switchChat(s.chat)}>{s.title}</button>)}
                        </details>}
                        {t.decision && <button className="text-button" type="button"
                          onClick={()=>void act("forget",{id:t.decision})}>Forget this decision</button>}
                        {t.command && !!t.changes?.length && <button className="text-button" type="button"
                          onClick={()=>void act("undo",{command:t.command,ids:t.changes})}>
                          {t.changes.length===1 ? "Undo change" : "Undo all changes"}
                        </button>}
                        {t.command && !t.changes?.length && <small>Undone</small>}
                      </article>
                    ))}
                  {stream && <AssistantReply text={stream} streaming />}
                </div>
                <form id="pip-send"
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
                      plan, confirmDelete:deletion,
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
                  {(deletion || plan) && <div className="ai-line">
                    <button type="button" className="text-button" onClick={()=>{
                      setPlan(undefined); setDeletion(undefined); setError("");
                      requestAnimationFrame(()=>composer.current?.focus());
                    }}>Cancel</button>
                    <button className="ai-primary" type="submit">{plan ? "Save plan" : "Confirm deletion"}</button>
                  </div>}
                  <div hidden={preview}>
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
                    {panel.selected === "Groq" ? "Groq 20B" : panel.selected} may use relevant records, saved decisions and past chats.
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
