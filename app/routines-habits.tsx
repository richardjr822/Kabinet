import { useEffect, useEffectEvent, useRef, useState } from "react";
import type { FormEvent } from "react";
import { Link, useBeforeUnload, useBlocker } from "react-router";
import { Icon } from "./Icon";
import { dateTime, fullDate, monthDate, RoutineError, useRoutineFetcher, type RoutinesData } from "./routines-controls";
import { daysInMonth, habitNameLength, shiftMonth, type Habit, type HabitDay, type HabitProgress } from "./routines";

type HabitsData = Extract<RoutinesData, { view: "habits" }>;

const weekdays = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

function historyHref(id: string, month?: string) {
  const params = new URLSearchParams({ view: "habits", habit: id });
  if (month) params.set("month", month);
  return `/?${params}`;
}

function checkInFields(id: string, day: HabitDay) {
  return {
    intent: "routine-habit-checkin", id, day: day.day,
    completed: day.completed ? "0" : "1", revision: String(day.revision),
  };
}

function HabitRow({ habit, selected, editing, onEdit }: {
  habit: HabitProgress; selected: boolean; editing: boolean; onEdit: (trigger: HTMLButtonElement) => void;
}) {
  const { fetcher, busy, error } = useRoutineFetcher();
  const checked = Boolean(habit.today.completed);
  return <li className="routine-habit-row" data-checked={checked || undefined}>
    <button className="routine-check" type="button" aria-label={`${habit.name} today`} aria-pressed={checked} aria-busy={busy}
      aria-disabled={busy} onClick={() => { if (!busy) void fetcher.submit(checkInFields(habit.id, habit.today), { method: "post" }); }}>
      <span aria-hidden="true"><Icon name="check" size={18} /></span>
    </button>
    <div className="routine-habit-main">
      <h3>{habit.name}</h3>
      <div className="routine-goal">
        <progress max={habit.weekly_goal} value={Math.min(habit.thisWeek, habit.weekly_goal)}
          aria-label={`${habit.name} weekly goal`} />
        <span>{habit.thisWeek} of {habit.weekly_goal} this week</span>
      </div>
    </div>
    <div className="routine-row-actions">
      <Link className="routine-control routine-quiet" to={`${historyHref(habit.id)}#habit-history`}
        aria-label={`History for ${habit.name}`} aria-current={selected ? "true" : undefined} preventScrollReset>History</Link>
      <button className="routine-control routine-quiet" type="button" disabled={editing}
        onClick={(event) => onEdit(event.currentTarget)} aria-label={`Edit ${habit.name}`}>Edit</button>
    </div>
    <RoutineError error={error} />
  </li>;
}

function HabitHistory({ habit, month, today, checkins }: { habit: HabitProgress; month: string; today: string; checkins: HabitDay[] }) {
  const { fetcher, busy, error } = useRoutineFetcher();
  const checkinsByDay = new Map(checkins.map((checkin) => [checkin.day, checkin]));
  const firstWeekday = (dateTime(`${month}-01`).getUTCDay() + 6) % 7;
  const previous = month > habit.started_on.slice(0, 7) ? shiftMonth(month, -1) : null;
  const next = month < today.slice(0, 7) ? shiftMonth(month, 1) : null;
  return <section className="task-panel routine-history" id="habit-history" tabIndex={-1} aria-labelledby="routine-history-heading">
    <div className="routine-heading">
      <div><h2 id="routine-history-heading">Habit history</h2><p>{habit.name}</p></div>
    </div>
    <dl className="routine-streaks">
      <div><dt>Current streak</dt><dd>{habit.currentStreak} {habit.currentStreak === 1 ? "day" : "days"}</dd></div>
      <div><dt>Longest streak</dt><dd>{habit.bestStreak} {habit.bestStreak === 1 ? "day" : "days"}</dd></div>
    </dl>
    <div className="routine-calendar-heading">
      <h3>{monthDate.format(dateTime(`${month}-01`))}</h3>
      <div className="routine-inline" aria-label="History month" role="group">
        {previous ? <Link className="routine-control routine-arrow" to={historyHref(habit.id, previous)}
          aria-label="Previous month" preventScrollReset>‹</Link> : <button className="routine-control routine-arrow" type="button" aria-label="Previous month" disabled>‹</button>}
        {next ? <Link className="routine-control routine-arrow" to={historyHref(habit.id, next)}
          aria-label="Next month" preventScrollReset>›</Link> : <button className="routine-control routine-arrow" type="button" aria-label="Next month" disabled>›</button>}
      </div>
    </div>
    <div className="routine-month" aria-label="Check-in calendar" role="group" aria-busy={busy}>
      {weekdays.map((weekday) => <span className="routine-weekday" key={weekday} aria-hidden="true">{weekday}</span>)}
      {Array.from({ length: firstWeekday }, (_, index) => <span key={`blank-${index}`} aria-hidden="true" />)}
      {Array.from({ length: daysInMonth(month) }, (_, index) => {
        const day = `${month}-${String(index + 1).padStart(2, "0")}`;
        const record = checkinsByDay.get(day) ?? { day, completed: 0, revision: 0 };
        const checked = Boolean(record.completed);
        const available = day >= habit.started_on && day <= today;
        const label = fullDate.format(dateTime(day));
        return available ? <button className="routine-date" type="button" key={day} aria-disabled={busy} aria-label={label}
          aria-current={day === today ? "date" : undefined} aria-pressed={checked}
          onClick={() => { if (!busy) void fetcher.submit(checkInFields(habit.id, record), { method: "post" }); }}>{index + 1}</button>
          : <span className="routine-date routine-date-inactive" key={day} aria-hidden="true">{index + 1}</span>;
      })}
    </div>
    <p className="routine-caption">Select a day to update its check-in. Streaks count consecutive days.</p>
    <RoutineError error={error} />
  </section>;
}

function habitFields(habit?: Habit) {
  return { name: habit?.name ?? "", weekly_goal: habit?.weekly_goal ?? 7, prompt_time: habit?.prompt_time ?? "" };
}

function HabitEditor({ initial, latest, onClose }: { initial?: Habit; latest?: Habit; onClose: () => void }) {
  const { fetcher, busy, error } = useRoutineFetcher();
  const [fields, setFields] = useState(() => habitFields(initial));
  const [revision, setRevision] = useState(initial?.revision);
  const [history, setHistory] = useState(initial?.history_revision);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const nameField = useRef<HTMLInputElement>(null);
  const newId = useRef<string>(null);
  const historyChanged = confirmDelete && latest && latest.history_revision !== history;
  const stale = Boolean(initial && latest && (latest.revision !== revision || historyChanged));
  const removed = Boolean(initial && !latest);
  const original = habitFields(initial);
  const dirty = fields.name !== original.name || fields.weekly_goal !== original.weekly_goal ||
    fields.prompt_time !== original.prompt_time;
  const blocker = useBlocker(({ nextLocation }) => dirty &&
    new URLSearchParams(nextLocation.search).get("view") !== "habits");
  useBeforeUnload((event) => {
    if (dirty) { event.preventDefault(); event.returnValue = ""; }
  });
  const stay = useRef<HTMLButtonElement>(null);
  useEffect(() => { if (blocker.state === "blocked") stay.current?.focus(); }, [blocker.state]);

  useEffect(() => { nameField.current?.focus(); }, []);
  const close = useEffectEvent(onClose);
  useEffect(() => {
    if (!busy && fetcher.data && "saved" in fetcher.data) close();
  }, [busy, fetcher.data]);

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || stale || removed || confirmDelete) return;
    const id = initial?.id ?? (newId.current ??= crypto.randomUUID());
    void fetcher.submit({ intent: initial ? "routine-habit-update" : "routine-habit-create", id,
      ...fields, weekly_goal: String(fields.weekly_goal), revision: String(revision ?? 0) }, { method: "post" });
  }

  function remove() {
    if (!initial || stale || busy || removed) return;
    void fetcher.submit({ intent: "routine-habit-delete", id: initial.id, revision: String(revision),
      history_revision: String(history) }, { method: "post" });
  }

  return <form className="routine-editor" onSubmit={save} aria-busy={busy}>
    <h3>{initial ? "Edit habit" : "New habit"}</h3>
    {blocker.state === "blocked" && <div className="routine-conflict" role="alert">
      <p>Discard unsaved habit changes and leave?</p>
      <div className="routine-inline">
        <button type="button" ref={stay} className="routine-control" onClick={blocker.reset}>Keep editing</button>
        <button type="button" className="routine-control routine-danger" onClick={blocker.proceed}>Discard and leave</button>
      </div>
    </div>}
    <label className="routine-field"><span>Habit name</span>
      <input ref={nameField} value={fields.name} required maxLength={habitNameLength} disabled={busy}
        onChange={(event) => setFields({ ...fields, name: event.currentTarget.value })} />
    </label>
    <div className="routine-form-grid">
      <label className="routine-field"><span>Weekly goal</span>
        <select value={fields.weekly_goal} disabled={busy} onChange={(event) => setFields({ ...fields, weekly_goal: Number(event.currentTarget.value) })}>
          {Array.from({ length: 7 }, (_, index) => index + 1).map((days) => <option key={days} value={days}>{days} {days === 1 ? "day" : "days"} per week</option>)}
        </select>
      </label>
      <label className="routine-field"><span>Reminder time (Manila, optional)</span>
        <input type="time" value={fields.prompt_time} disabled={busy}
          onChange={(event) => setFields({ ...fields, prompt_time: event.currentTarget.value })} />
      </label>
      <div className="routine-inline routine-clear-time">
        <Link className="routine-control routine-quiet" to="/?view=alerts" target="_blank" rel="noopener noreferrer">
          Reminder delivery settings ↗<span className="visually-hidden"> (opens in a new tab)</span></Link>
        {fields.prompt_time && <button className="routine-control routine-quiet" type="button" disabled={busy}
          onClick={() => setFields({ ...fields, prompt_time: "" })}>Clear reminder</button>}
      </div>
    </div>
    {stale && latest && !busy && <div className="routine-conflict">
      {historyChanged && <p>Check-in history changed. Review the latest days before deleting this habit.</p>}
      <p>The saved habit is “{latest.name}” with a {latest.weekly_goal}-day goal{latest.prompt_time ? ` and a ${latest.prompt_time} reminder` : ""}.</p>
      <div className="routine-inline">
        <button className="routine-control" type="button" onClick={() => { setFields(habitFields(latest)); setRevision(latest.revision); setHistory(latest.history_revision); setConfirmDelete(false); fetcher.reset(); }}>Use saved settings</button>
        <button className="routine-control" type="button" onClick={() => { setRevision(latest.revision); setHistory(latest.history_revision); setConfirmDelete(false); fetcher.reset(); }}>Keep my edits</button>
      </div>
    </div>}
    {removed && !busy && <p className="routine-caption">This habit was deleted in another tab or device.</p>}
    <RoutineError error={error} />
    {confirmDelete && !stale && !removed ? <div className="routine-conflict">
      <p>Delete this habit and its check-in history?</p>
      <div className="routine-inline">
        <button className="routine-control routine-danger" type="button" disabled={busy} onClick={remove}>{busy ? "Deleting…" : "Delete habit"}</button>
        <button className="routine-control" type="button" disabled={busy} onClick={() => setConfirmDelete(false)}>Keep habit</button>
      </div>
    </div> : <div className="routine-inline">
      <button className="add-button" type="submit" disabled={busy || stale || removed}>{busy ? "Saving…" : initial ? "Save changes" : "Create habit"}</button>
      <button className="routine-control" type="button" disabled={busy} onClick={onClose}>Cancel</button>
      {initial && !removed && <button className="routine-control routine-quiet routine-danger" type="button" disabled={busy || stale}
        onClick={() => setConfirmDelete(true)}>Delete…</button>}
    </div>}
  </form>;
}

export function HabitsView({ data, today }: { data: HabitsData; today: string }) {
  const [editor, setEditor] = useState<Habit | "new" | null>(null);
  const newHabit = useRef<HTMLButtonElement>(null);
  const editorTrigger = useRef<HTMLButtonElement>(null);
  const selected = data.habits.find(({ id }) => id === data.selectedId);
  const checked = data.habits.filter((habit) => habit.today.completed).length;
  const editing = editor === "new" ? undefined : editor ?? undefined;
  const latest = data.habits.find(({ id }) => id === editing?.id);

  useEffect(() => {
    if (editor !== null || !editorTrigger.current) return;
    const trigger = editorTrigger.current;
    (trigger.isConnected ? trigger : newHabit.current)?.focus();
    editorTrigger.current = null;
  }, [editor]);

  return <div className="routine-layout">
    <section className="task-panel routine-checkins" aria-labelledby="routine-checkins-heading">
      <div className="routine-heading">
        <div>
          <h2 id="routine-checkins-heading">Today’s check-ins</h2>
          <p><time dateTime={today}>{fullDate.format(dateTime(today))}</time></p>
        </div>
        {editor === null && <button ref={newHabit} className="add-button" type="button" onClick={(event) => {
          editorTrigger.current = event.currentTarget;
          setEditor("new");
        }}><Icon name="plus" size={17} />New habit</button>}
      </div>
      {data.habits.length > 0 && <div className="routine-daily-summary" data-complete={checked === data.habits.length || undefined}>
        <p id="routine-daily-progress" role="status"><strong>{checked} of {data.habits.length}</strong> complete</p>
        <progress max={data.habits.length} value={checked} aria-label="Today's check-in progress"
          aria-describedby="routine-daily-progress" />
      </div>}
      {editor !== null && <HabitEditor key={editing?.id ?? "new"} initial={editing} latest={latest} onClose={() => setEditor(null)} />}
      {data.habits.length ? <ul className="routine-habit-list">
        {data.habits.map((habit) => <HabitRow key={habit.id} habit={habit} selected={selected?.id === habit.id}
          editing={editor !== null} onEdit={(trigger) => { editorTrigger.current = trigger; setEditor(habit); }} />)}
      </ul> : editor === null && <div className="routine-empty routine-habit-empty">
        <Icon name="habits" size={25} />
        <p>Create a habit to set a weekly goal and log your first check-in.</p>
      </div>}
    </section>
    {selected && <HabitHistory habit={selected} month={data.month} today={today} checkins={data.checkins} />}
  </div>;
}
