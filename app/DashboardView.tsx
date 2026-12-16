import { useEffect, useRef, useState } from "react";
import { Link, useFetcher, useRevalidator } from "react-router";
import { widgetNames, type Widget, type WidgetId } from "./dashboard";
import type { loadDashboard } from "./dashboard.server";
import { formatMoney } from "./finances";
import { focusModes, type LoadedFocusSession } from "./focus";
import { TaskComposer } from "./PlanningViews";
import { Icon } from "./Icon";

type Summary = Awaited<ReturnType<typeof loadDashboard>>;
type DashboardProps = { layout: Widget[]; summary: Summary; live?: LoadedFocusSession };
const eventTime = new Intl.DateTimeFormat("en-PH", { hour: "numeric", minute: "2-digit", timeZone: "UTC" });
const eventDate = new Intl.DateTimeFormat("en-PH", { month: "short", day: "numeric", timeZone: "UTC" });
const month = new Intl.DateTimeFormat("en-PH", { month: "long", timeZone: "UTC" });
const weekday = new Intl.DateTimeFormat("en-PH", { weekday: "narrow", timeZone: "UTC" });

export function DashboardMoon({ dark, toggle, saving }: { dark: boolean; toggle: () => void; saving: boolean }) {
  const label = dark ? "Switch to light mode" : "Switch to dark mode";
  return <div className="dashboard-landscape">
    <div className="dashboard-sky">
      <svg className="flight" viewBox="0 0 132 60" aria-hidden="true" fill="currentColor">
        <path d="M3 40q9-3 16 1 3-9 15-12-11 6-14 17-6-5-17-6M50 25q6-4 13-1 4-7 13-8-9 4-12 12-5-4-11-4M86 42q5-1 10 1 3-5 10-6-7 4-9 9-4-3-11-4M106 10q4-2 9 0 4-5 10-6-6 3-9 9-4-3-10-3" />
      </svg>
      <button type="button" className="dashboard-moon" aria-label={label}
        title={label} aria-disabled={saving} onClick={() => { if (!saving) toggle(); }}>
        <span className="moon-surface" />
        <span className="moon-hint"><Icon name={dark ? "light" : "dark"} size={18} /></span>
      </button>
    </div>
  </div>;
}

function when(start: string, today: string) {
  const instant = new Date(start + "Z");
  return (start.slice(0, 10) === today ? "" : eventDate.format(instant) + " · ") + eventTime.format(instant);
}

function Check({ label, fields, done, onComplete }: {
  label: string; fields: Record<string, string>; done?: boolean; onComplete?: () => void;
}) {
  const fetcher = useFetcher<{ saved: true } | { error: string }>();
  const { revalidate } = useRevalidator();
  const busy = fetcher.state !== "idle";
  return <div className="widget-check">
    <button type="button" aria-disabled={busy} aria-pressed={done}
      aria-label={done === undefined ? "Complete " + label : label}
      onClick={(event) => {
        if (busy) return;
        if (event.currentTarget === document.activeElement) onComplete?.();
        void fetcher.submit(fields, {method: "post", preventScrollReset: true});
      }}>
      <span className={done ? "circle checked" : "circle"}><Icon name="check" size={16} /></span>
      <span>{label}</span>
    </button>
    {!busy && fetcher.data && "error" in fetcher.data && <div role="alert" className="error">
      {fetcher.data.error} <button className="text-button" onClick={() => { fetcher.reset(); void revalidate(); }}>Refresh</button>
    </div>}
  </div>;
}

function WidgetLink({ id, children, empty }: { id: string; children: string; empty?: string }) {
  return <>
    {empty && <p className="widget-caption">{empty}</p>}
    <Link className="widget-link" data-add={empty ? true : undefined} to={"/?view=" + id}>
      {empty && <Icon name="plus" size={16} />}{children}{!empty && <Icon name="open" size={14} />}
    </Link>
  </>;
}

function FocusWaves() {
  return <svg className="focus-waves" aria-hidden="true" viewBox="0 0 300 200" preserveAspectRatio="none"
    fill="none" stroke="currentColor" strokeWidth=".8">
    {Array.from({ length: 26 }, (_, i) => (
      <path key={i} d={`M0 ${180 + i * 3} C145 ${100 + i * 6} 180 ${245 - i * 7} 310 ${50 + i * 6}`} />
    ))}
  </svg>;
}

function ActivityWeek({ days, today }: { days: string[]; today: string }) {
  return <div className="activity-week">
    {Array.from({length: 7}, (_, index) => {
      const day = new Date(Date.parse(today) - (6 - index) * 86400000);
      const date = day.toISOString().slice(0, 10);
      const written = days.includes(date);
      return <Link key={date} to={"/?view=journal&day=" + date} aria-label={(written ? "Read " : "Write for ") + eventDate.format(day)}
        data-written={written} aria-current={date === today ? "date" : undefined}>
        {weekday.format(day)}<span>{day.getUTCDate()}</span>
      </Link>;
    })}
  </div>;
}

function WidgetBody({ id, summary: s, live }: Omit<DashboardProps, "layout"> & { id: WidgetId }) {
  const completing = useRef<{ id: string; index: number }>(null);
  const [feedback, setFeedback] = useState("");
  useEffect(() => {
    const pending = completing.current;
    if (!pending || s.tasks.some((task) => task.id === pending.id)) return;
    completing.current = null;
    if (document.activeElement !== document.body) return;
    const buttons = document.querySelectorAll<HTMLButtonElement>(".widget-tasks .widget-check button:first-child");
    (buttons[pending.index] ?? buttons[buttons.length - 1] ?? document.querySelector<HTMLElement>("#widget-tasks a"))?.focus();
    setFeedback("Task removed from upcoming work.");
  }, [s.tasks]);
  const today = s.clock.slice(0, 10);
  const finance = s.finance;
  switch (id) {
    case "tasks":
      return <>
        <span className="visually-hidden" role="status">{feedback}</span>
        {s.tasks.map((task, index) => <div className="widget-line" key={task.id}>
          <Check label={task.title} fields={{intent: "complete", id: task.id, revision: String(task.revision)}}
            onComplete={() => { completing.current = { id: task.id, index }; setFeedback(""); }} />
          {task.deadline && <time data-late={task.deadline < s.clock} dateTime={task.deadline + "+08:00"}>
            {when(task.deadline, today)}</time>}
          <Link className="icon-button" to={"/?view=focus&task=" + task.id} aria-label={"Focus on " + task.title}><Icon name="focus" size={17} /></Link>
        </div>)}
        {!s.tasks.length && <p className="widget-caption">No open tasks</p>}
        <TaskComposer projects={[]} nextTaskId={s.nextTaskId} compact />
      </>;
    case "calendar":
      return s.agenda.length ? s.agenda.map((item, i) => (
        <Link key={i} className="agenda-link" to={"/?view=calendar&day=" + item.start.slice(0, 10)}>
          <small>{when(item.start, today)}{item.kind === "session" && " · Work session"}{item.kind === "deadline" && " · Deadline"}</small>
          <span>{item.title}</span>
        </Link>
      )) : <WidgetLink id="calendar" empty="Nothing scheduled">Plan the week</WidgetLink>;
    case "projects":
      return s.projects.length ? s.projects.map((p) => <Link className="project-summary" to="/?view=projects" key={p.id}>
        <span>{p.name}</span><small>{p.completed} / {p.total}</small>
        <progress aria-label={p.name + " tasks complete"} max={p.total || 1} value={p.completed} />
      </Link>) : <WidgetLink id="projects" empty="No projects yet">Start a project</WidgetLink>;
    case "habits":
      return !s.total ? <WidgetLink id="habits" empty="No habits yet">Add a habit</WidgetLink> : <>
        <div className="habit-score">
          <svg viewBox="0 0 44 44" aria-hidden="true">
            <circle cx="22" cy="22" r="18" />
            <circle cx="22" cy="22" r="18" pathLength="100" strokeDasharray="100"
              strokeDashoffset={100 - 100 * (s.completed ?? 0) / s.total} />
          </svg>
          <div><strong>{s.completed} of {s.total}</strong><small>Completed today</small></div>
        </div>
        {s.habits?.map((habit) => <Check key={habit.id} label={habit.name} done={habit.done} fields={{
          intent: "routine-habit-checkin", id: habit.id, day: today,
          completed: habit.done ? "0" : "1", revision: String(habit.revision),
        }} />)}
      </>;
    case "focus":
      return <>
        <FocusWaves />
        <strong className="widget-figure">{s.focus?.elapsed && s.focus.elapsed < 60000
          ? Math.ceil(s.focus.elapsed / 1000) + " sec" : Math.floor((s.focus?.elapsed ?? 0) / 60000) + " min"}</strong>
        <span className="widget-caption">{s.focus?.count === 1 ? "1 session" : (s.focus?.count ?? 0) + " sessions"} today</span>
        <Link className="widget-action" to="/?view=focus"><Icon name="play" size={15} />
          {live ? focusModes[live.kind].label + (live.running_since === null ? " paused" : " running") : "Open timer"}</Link>
      </>;
    case "finances":
      return finance && <div className="money-summary">
        <div>
          <span className="widget-caption">{month.format(new Date(today))} net income</span>
          <strong className="widget-figure">{formatMoney(finance.income - finance.expenses)}</strong>
          {finance.income + finance.expenses > 0 && <div className="cash-flow" aria-hidden="true">
            <span style={{ flexGrow: finance.income }} /><span style={{ flexGrow: finance.expenses }} />
          </div>}
        </div>
        <dl>{([["Income", finance.income], ["Expenses", finance.expenses], ["Budget", finance.budget]] as const)
          .map(([name, value]) => <div key={name}><dt>{name}</dt><dd>{formatMoney(value)}</dd></div>)}</dl>
      </div>;
    case "notes":
      return <>
        {s.notes?.map((note) => <Link key={note.id} className="widget-item" to={"/?view=notes&note=" + note.id}>
          <Icon name="notes" size={16} /><span>{note.title}</span></Link>)}
        <WidgetLink id="notes&note=new" empty={s.notes?.length ? undefined : "No notes yet"}>New note</WidgetLink>
      </>;
    case "bookmarks":
      return s.bookmarks?.length ? s.bookmarks.map((site) => (
        <a key={site.id} className="widget-item" href={site.url} target="_blank" rel="noopener noreferrer">
          <span>{site.title}</span><Icon name="external" size={16} /><span className="visually-hidden">Opens in a new tab</span>
        </a>
      )) : <WidgetLink id="bookmarks&bookmark=new" empty="No bookmarks yet">Save a link</WidgetLink>;
    case "journal":
      return <>
        <ActivityWeek today={today} days={s.journalDays ?? []} />
        <WidgetLink id="journal">{s.journalDays?.includes(today) ? "Read today’s entry" : "Write for today"}</WidgetLink>
      </>;
    case "alerts":
      return s.upcoming.length ? s.upcoming.map((alert, i) => (
        <Link className="agenda-link" key={i} to="/?view=alerts">
          <small>{alert.notifyAt <= s.clock ? "Due now" : when(alert.notifyAt, today)}</small>
          <span>{alert.title}</span>
        </Link>
      )) : <>
        <p className="widget-caption">No reminders in the next 24 hours</p>
        <WidgetLink id="alerts">View alerts</WidgetLink>
      </>;
  }
}

export function Dashboard({ layout, summary, live }: DashboardProps) {
  return <div className="dashboard-grid">
    {layout.length === 0 && <p className="summary">Choose Customize to add widgets.</p>}
    {layout.map(({id, wide}) => <section key={id} className={"widget widget-" + id} data-wide={wide} aria-labelledby={"widget-" + id}>
      <h2 id={"widget-" + id}><Link to={"/?view=" + id}>
        <Icon name={id} />{widgetNames[id]}<Icon name="open" size={16} />
      </Link></h2>
      <WidgetBody id={id} summary={summary} live={live} />
    </section>)}
  </div>;
}
