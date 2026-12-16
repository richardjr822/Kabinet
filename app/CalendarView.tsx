import { useEffect, useId, useMemo, useRef, useState } from "react";
import type { DragEvent, FormEvent, KeyboardEvent, ReactNode } from "react";
import { useFetcher, useFormAction, useRevalidator } from "react-router";
import { Icon } from "./Icon";
import { occurrences } from "./calendar";
import type { CalendarEntry, CalendarMove } from "./calendar";
import type { Task } from "./planning";
import "./calendar.css";

type CalendarProps = { entries: CalendarEntry[]; moves: CalendarMove[]; tasks: Task[]; today: string; initialDay: string };
type CalendarResult = { saved: true } | { error: string };
type CalendarItem =
  | { kind: "deadline"; startsAt: string; task: Task }
  | { kind: CalendarEntry["kind"]; startsAt: string; entry: CalendarEntry };
type Editor =
  | { mode: "create"; id: string; startsAt: string }
  | { mode: "edit"; entry: CalendarEntry }
  | { mode: "delete"; entry: CalendarEntry }
  | { mode: "move"; entry: CalendarEntry; startsAt: string }
  | { mode: "undo"; entry: CalendarEntry; move: CalendarMove };
type PendingWrite = { previousData: CalendarResult | undefined; started: boolean; message: string; date?: string };

const formatMonth = new Intl.DateTimeFormat("en-PH", { month: "long", year: "numeric", timeZone: "UTC" });
const formatWeek = new Intl.DateTimeFormat("en-PH", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
const formatDay = new Intl.DateTimeFormat("en-PH", {
  weekday: "long", month: "short", day: "numeric", timeZone: "UTC",
});
const formatFullDate = new Intl.DateTimeFormat("en-PH", { dateStyle: "full", timeZone: "UTC" });
const formatTime = new Intl.DateTimeFormat("en-PH", { hour: "numeric", minute: "2-digit", timeZone: "UTC" });
const weekdays = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
const calendarKinds = ["event", "session", "deadline"] as const;
const itemLabels = { deadline: "Task deadline", event: "Event", session: "Work session" };

// Use UTC for calendar arithmetic and formatting of Manila wall-clock values.
// No local browser time zone is involved in reading or writing those values.
function dateValue(date: string) {
  return new Date(`${date}T00:00:00Z`);
}

const shortDay = new Intl.DateTimeFormat("en-PH", { month: "short", day: "numeric", timeZone: "UTC" });

function dateString(value: Date) {
  const year = value.getUTCFullYear();
  return year >= 1 && year <= 9999 ? value.toISOString().slice(0, 10) : null;
}

function addDays(date: string, offset: number) {
  const value = dateValue(date);
  value.setUTCDate(value.getUTCDate() + offset);
  return dateString(value);
}

function addMonths(date: string, offset: number) {
  const value = dateValue(date);
  const day = value.getUTCDate();
  value.setUTCMonth(value.getUTCMonth() + offset, 1);
  const month = value.getUTCMonth();
  value.setUTCDate(day);
  if (value.getUTCMonth() !== month) value.setUTCDate(0);
  return dateString(value);
}

function monthDays(month: string) {
  const first = `${month}-01`;
  const last = dateValue(first);
  last.setUTCMonth(last.getUTCMonth() + 1, 0);
  const leading = (dateValue(first).getUTCDay() + 6) % 7;
  const slots = Math.ceil((leading + last.getUTCDate()) / 7) * 7;
  return Array.from({ length: slots }, (_, index) => addDays(first, index - leading));
}

function timeValue(startsAt: string) {
  return new Date(`${startsAt}:00Z`);
}

function formatStart(startsAt: string) {
  const value = timeValue(startsAt);
  if (Number.isNaN(value.getTime())) return "Choose a date and time";
  return `${formatFullDate.format(value)} at ${formatTime.format(value)}`;
}

function itemTitle(item: CalendarItem) {
  return item.kind === "deadline" ? item.task.title : item.entry.title;
}

function AgendaTime({ item }: { item: CalendarItem }) {
  const start = timeValue(item.startsAt);
  const duration = item.kind === "deadline" ? 0 : item.entry.duration;
  const end = new Date(start.getTime() + duration * 60_000);
  const endDate = dateString(end);
  return (
    <span className="cal-time">
      <time dateTime={item.startsAt}>{formatTime.format(start)}</time>
      {duration > 0 && endDate && (
        <span>
          <span className="cal-sr-only">to </span>
          {formatTime.format(end)}
          {endDate !== item.startsAt.slice(0, 10) && <span className="cal-end-date">{shortDay.format(end)}</span>}
        </span>
      )}
    </span>
  );
}

function DayContents({ date, items, previews, week }: {
  date: string; items: CalendarItem[]; previews: CalendarItem[]; week: boolean;
}) {
  const kinds = new Set(items.map((item) => item.kind));
  const hidden = items.length - previews.length;
  return (
    <>
      <span className="cal-day-heading" aria-hidden="true">
        <span className="cal-day-number">{Number(date.slice(8))}</span>
        {week && <span className="cal-week-name">{weekdays[(dateValue(date).getUTCDay() + 6) % 7]}</span>}
        {hidden > 0 && (
          <span className="cal-more">
            {kinds.has("deadline") && !previews.some(item => item.kind === "deadline") && <i data-kind="deadline" />}
            +{hidden}
          </span>
        )}
      </span>
      <span className="cal-dots" aria-hidden="true">
        {calendarKinds.map((kind) => kinds.has(kind) && <i key={kind} data-kind={kind} />)}
      </span>
      <span className="cal-previews" aria-hidden="true">
        {previews.map((item, index) => (
          <span className="cal-preview" key={index} data-kind={item.kind}>
            <i />
            {week && <span className="cal-preview-time">{formatTime.format(timeValue(item.startsAt))}</span>}
            <span className="cal-preview-title">{itemTitle(item)}</span>
          </span>
        ))}
        {week && !items.length && <span className="cal-free">No entries</span>}
      </span>
    </>
  );
}

function itemsByDay(entries: CalendarEntry[], tasks: Task[], first: string, last: string) {
  const days = new Map<string, CalendarItem[]>();
  function add(item: CalendarItem) {
    const date = item.startsAt.slice(0, 10);
    const items = days.get(date) ?? [];
    items.push(item);
    days.set(date, items);
  }

  for (const task of tasks) {
    if (task.completed_at !== null || !task.deadline) continue;
    const date = task.deadline.slice(0, 10);
    if (date >= first && date <= last) add({ kind: "deadline", startsAt: task.deadline, task });
  }
  for (const entry of entries) {
    for (const startsAt of occurrences(entry, first, last)) add({ kind: entry.kind, startsAt, entry });
  }
  for (const items of days.values()) items.sort((a, b) => a.startsAt.localeCompare(b.startsAt));
  return days;
}

function CalendarDialog({ children, title, busy, instant, onClose }: {
  children: ReactNode;
  title: string;
  busy: boolean;
  instant: boolean;
  onClose: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    dialog.showModal();
    dialog.querySelector<HTMLInputElement>('input[name="title"]')?.focus();
    return () => { dialog.close(); };
  }, []);

  return (
    <dialog
      ref={ref}
      className={instant ? "cal-dialog instant" : "cal-dialog"}
      aria-labelledby={titleId}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
    >
      <div className="cal-dialog-body">
        <div className="cal-dialog-heading">
          <h3 id={titleId}>{title}</h3>
          <button type="button" className="cal-icon-button" aria-label="Close dialog" disabled={busy} onClick={onClose}><Icon name="close" /></button>
        </div>
        {children}
      </div>
    </dialog>
  );
}

function EntryFields({ editor, tasks }: {
  editor: Extract<Editor, { mode: "create" | "edit" }>;
  tasks: Task[];
}) {
  const entry = editor.mode === "edit" ? editor.entry : null;
  const [kind, setKind] = useState<CalendarEntry["kind"]>(entry?.kind ?? "event");
  const [recurrence, setRecurrence] = useState<CalendarEntry["recurrence"]>(entry?.recurrence ?? "none");
  const [startsAt, setStartsAt] = useState(entry?.starts_at ?? (editor.mode === "create" ? editor.startsAt : ""));
  const [untilDate, setUntilDate] = useState(entry?.until_date ?? "");
  const movingSeparately = entry?.kind === "session";

  return (
    <div className="cal-field-grid">
      {entry ? <input type="hidden" name="kind" value={kind} /> : (
        <label className="cal-field cal-field-wide">
          Type
          <select name="kind" value={kind} onChange={(event) => setKind(event.target.value as CalendarEntry["kind"])}>
            <option value="event">Event</option>
            <option value="session">Work session</option>
          </select>
        </label>
      )}
      <label className="cal-field cal-field-wide">
        Title
        <input name="title" required maxLength={160} defaultValue={entry?.title ?? ""} />
      </label>
      <label className="cal-field">
        Starts (Manila time)
        <input
          type="datetime-local"
          name="starts_at"
          value={movingSeparately ? entry.starts_at : startsAt}
          required
          readOnly={movingSeparately}
          onChange={(event) => setStartsAt(event.target.value)}
        />
        {movingSeparately && <span className="cal-field-hint">Use Move in the agenda to reschedule.</span>}
      </label>
      <label className="cal-field">
        Duration (minutes)
        <input type="number" inputMode="numeric" name="duration" min={1} step={1} defaultValue={entry?.duration ?? 60} required />
      </label>
      {kind === "session" ? (
        <>
          <label className="cal-field cal-field-wide">
            Linked task
            <select name="task_id" defaultValue={entry?.task_id ?? ""} required>
              <option value="" disabled>Choose a task</option>
              {tasks.filter((task) => !task.completed_at || task.id === entry?.task_id).map((task) => (
                <option key={task.id} value={task.id}>{task.title}{task.completed_at ? " (completed)" : ""}</option>
              ))}
            </select>
          </label>
          {!entry && !tasks.some((task) => !task.completed_at) && (
            <p className="cal-field-wide cal-muted">Add or reopen a task before scheduling a work session.</p>
          )}
          <input type="hidden" name="recurrence" value="none" />
          <input type="hidden" name="until_date" value="" />
        </>
      ) : (
        <>
          <input type="hidden" name="task_id" value="" />
          <label className="cal-field">
            Repeats
            <select name="recurrence" value={recurrence} onChange={(event) => setRecurrence(event.target.value as CalendarEntry["recurrence"])}>
              <option value="none">Does not repeat</option>
              <option value="daily">Daily</option>
              <option value="weekly">Weekly</option>
              <option value="monthly">Monthly</option>
            </select>
          </label>
          {recurrence !== "none" ? (
            <label className="cal-field">
              Repeat until (optional)
              <input type="date" name="until_date" min={startsAt.slice(0, 10)} value={untilDate} onChange={(event) => setUntilDate(event.target.value)} />
              <span className="cal-field-hint">Includes this date.</span>
            </label>
          ) : <input type="hidden" name="until_date" value="" />}
        </>
      )}
    </div>
  );
}

function MovePreview({ from, to }: { from: string; to: string }) {
  return (
    <dl className="cal-move-preview">
      <div><dt>Current start</dt><dd>{formatStart(from)}</dd></div>
      <div><dt>Proposed start</dt><dd>{formatStart(to)}</dd></div>
    </dl>
  );
}

function MoveFields({ entry, initialStart, blocked, busy, onClose }: {
  entry: CalendarEntry;
  initialStart: string;
  blocked: boolean;
  busy: boolean;
  onClose: () => void;
}) {
  const [startsAt, setStartsAt] = useState(initialStart);

  return (
    <>
      <label className="cal-field">
        New start (Manila time)
        <input name="starts_at" type="datetime-local" required value={startsAt} onChange={(event) => setStartsAt(event.target.value)} />
      </label>
      <MovePreview from={entry.starts_at} to={startsAt} />
      <div className="cal-form-actions">
        <button type="button" className="cal-button" disabled={busy} onClick={onClose}>Cancel</button>
        <button type="submit" className="cal-button cal-primary" disabled={blocked || !startsAt || startsAt === entry.starts_at}>Confirm move</button>
      </div>
    </>
  );
}

export function CalendarView({ entries, moves, tasks, today, initialDay }: CalendarProps) {
  const [selectedDate, setSelectedDate] = useState(initialDay);
  const [week, setWeek] = useState(false);
  const [editor, setEditor] = useState<Editor | null>(null);
  const [instantDialog, setInstantDialog] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [dragging, setDragging] = useState(false);
  const [dropDate, setDropDate] = useState<string | null>(null);
  const fetcher = useFetcher<CalendarResult>();
  const { revalidate } = useRevalidator();
  const action = useFormAction();
  const monthId = useId();
  const helpId = useId();
  const agendaId = useId();
  const calendarRef = useRef<HTMLDivElement>(null);
  const agendaRef = useRef<HTMLHeadingElement>(null);
  const returnFocus = useRef<HTMLElement | null>(null);
  const focusTarget = useRef<"day" | "agenda" | null>(null);
  const draggedEntry = useRef<CalendarEntry | null>(null);
  const pending = useRef<PendingWrite | null>(null);

  const month = selectedDate.slice(0, 7);
  const monthGrid = useMemo(() => monthDays(month), [month]);
  const start = Math.floor(monthGrid.indexOf(selectedDate) / 7) * 7;
  const days = week ? monthGrid.slice(start, start + 7) : monthGrid;
  const first = days.find((date) => date !== null)!;
  const last = days.findLast((date) => date !== null)!;
  // Include the following month so the next scheduled days stay visible across page boundaries.
  const calendar = useMemo(() => itemsByDay(entries, tasks, first, addDays(last, 30) ?? "9999-12-31"), [entries, tasks, first, last]);
  const taskById = useMemo(() => new Map(tasks.map((task) => [task.id, task])), [tasks]);
  const entryById = useMemo(() => new Map(entries.map((entry) => [entry.id, entry])), [entries]);
  const agenda = calendar.get(selectedDate) ?? [];
  const horizon = addDays(selectedDate, 30) ?? "9999-12-31";
  const upcoming = [...calendar.keys()].filter(date => date > selectedDate && date <= horizon).sort().slice(0, 3);
  const previous = week ? addDays(selectedDate, -7) : addMonths(selectedDate, -1);
  const next = week ? addDays(selectedDate, 7) : addMonths(selectedDate, 1);
  const period = week ? "week" : "month";
  const busy = fetcher.state !== "idle";
  const editorEntry = editor && "entry" in editor ? editor.entry : null;
  const currentEntry = editorEntry ? entryById.get(editorEntry.id) : undefined;
  const stale = editorEntry !== null && currentEntry?.revision !== editorEntry.revision;
  const undoableMoves = moves.flatMap((move) => {
    const entry = entryById.get(move.entry_id);
    return entry?.kind === "session" && entry.revision === move.entry_revision && entry.starts_at === move.new_start
      ? [{ move, entry }] : [];
  });
  const undoUnavailable = editor?.mode === "undo" && !undoableMoves.some(({ move }) => move.id === editor.move.id);
  const blocked = busy || stale || undoUnavailable;

  useEffect(() => {
    if (focusTarget.current === "agenda") agendaRef.current?.focus();
    if (focusTarget.current === "day") {
      calendarRef.current?.querySelector<HTMLButtonElement>(`[data-cal-date="${selectedDate}"]`)?.focus();
    }
    focusTarget.current = null;
  }, [selectedDate]);

  useEffect(() => {
    const write = pending.current;
    if (!write) return;
    if (fetcher.state !== "idle") {
      write.started = true;
      return;
    }
    if (!fetcher.data || (!write.started && fetcher.data === write.previousData)) return;
    pending.current = null;
    if ("error" in fetcher.data) {
      setError(fetcher.data.error);
      void revalidate();
      return;
    }
    setEditor(null);
    setMessage(write.message);
    if (write.date) setSelectedDate(write.date);
  }, [fetcher.state, fetcher.data, revalidate]);

  useEffect(() => {
    if (editor || !returnFocus.current) return;
    const opener = returnFocus.current;
    returnFocus.current = null;
    if (opener.isConnected) opener.focus();
    else calendarRef.current?.querySelector<HTMLButtonElement>('[aria-pressed="true"]')?.focus();
  }, [editor]);

  function openEditor(next: Editor, opener: HTMLElement) {
    if (pending.current) return;
    setInstantDialog(opener.matches(":focus-visible"));
    returnFocus.current = opener;
    setError("");
    setMessage("");
    setEditor(next);
  }

  function closeEditor() {
    if (!pending.current) setEditor(null);
  }

  function changeDay(event: KeyboardEvent<HTMLButtonElement>, date: string) {
    const weekday = (dateValue(date).getUTCDay() + 6) % 7;
    // In the expanded week each row is a day. The phone strip keeps the month grid shortcuts.
    const verticalStep = week && event.currentTarget.querySelector<HTMLElement>(".cal-week-name")?.offsetWidth ? 1 : 7;
    const offsets: Record<string, number> = {
      ArrowLeft: -1, ArrowRight: 1, ArrowUp: -verticalStep, ArrowDown: verticalStep, Home: -weekday, End: 6 - weekday,
    };
    let nextDate: string | null;
    if (event.key === "PageUp" || event.key === "PageDown") {
      const direction = event.key === "PageUp" ? -1 : 1;
      nextDate = week ? addDays(date, direction * 7) : addMonths(date, direction);
    } else {
      if (!Object.hasOwn(offsets, event.key)) return;
      nextDate = addDays(date, offsets[event.key]);
    }
    event.preventDefault();
    if (!nextDate || nextDate === date) return;
    if (nextDate === selectedDate) {
      calendarRef.current?.querySelector<HTMLButtonElement>(`[data-cal-date="${nextDate}"]`)?.focus();
      return;
    }
    focusTarget.current = "day";
    setSelectedDate(nextDate);
  }

  function startDrag(event: DragEvent<HTMLButtonElement>, entry: CalendarEntry) {
    if (pending.current) {
      event.preventDefault();
      return;
    }
    event.dataTransfer.effectAllowed = "move";
    event.dataTransfer.setData("text/plain", entry.id);
    draggedEntry.current = entry;
    setDragging(true);
  }

  function stopDrag() {
    draggedEntry.current = null;
    setDropDate(null);
    setDragging(false);
  }

  function dropSession(event: DragEvent<HTMLButtonElement>, date: string) {
    const entry = draggedEntry.current;
    if (!entry) return;
    event.preventDefault();
    stopDrag();
    const startsAt = `${date}${entry.starts_at.slice(10)}`;
    if (startsAt !== entry.starts_at) openEditor({ mode: "move", entry, startsAt }, event.currentTarget);
  }

  function submitEditor(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!editor || blocked || pending.current) return;
    const form = new FormData(event.currentTarget);
    const startsAt = form.get("starts_at");
    if (editor.mode === "move" && startsAt === editor.entry.starts_at) return;
    let date: string | undefined;
    if (editor.mode === "undo") date = editor.move.previous_start.slice(0, 10);
    else if (typeof startsAt === "string" && (editor.mode !== "edit" || startsAt !== editor.entry.starts_at)) {
      date = startsAt.slice(0, 10);
    }
    const messages = {
      create: "Added to the calendar.", edit: "Calendar entry updated.", delete: "Calendar entry deleted.",
      move: "Work session moved.", undo: "Previous session time restored.",
    };
    setError("");
    pending.current = { previousData: fetcher.data, started: false, message: messages[editor.mode], date };
    void fetcher.submit(form, { method: "post", action });
  }

  return (
    <section className="kabinet-calendar cal-panel" aria-label="Schedule" data-period={period}>
      <div className="cal-toolbar">
        <h2 id={monthId} aria-live="polite">
          {week ? formatWeek.formatRange(dateValue(first), dateValue(last)) : formatMonth.format(dateValue(selectedDate))}
        </h2>
        <div className="cal-nav" role="group" aria-label="Calendar navigation">
          <button type="button" className="cal-icon-button" aria-label={"Previous " + period} disabled={!previous} onClick={() => previous && setSelectedDate(previous)}><Icon name="open" /></button>
          <button type="button" className="cal-button" onClick={() => setSelectedDate(today)}>Today</button>
          <button type="button" className="cal-icon-button" aria-label={"Next " + period} disabled={!next} onClick={() => next && setSelectedDate(next)}><Icon name="open" /></button>
        </div>
        <div className="view-switch" role="group" aria-label="Calendar layout">
          <button type="button" aria-pressed={!week} onClick={() => setWeek(false)}>Month</button>
          <button type="button" aria-pressed={week} onClick={() => setWeek(true)}>Week</button>
        </div>
        <button
          type="button"
          className="cal-button cal-primary"
          onClick={(event) => openEditor({ mode: "create", id: crypto.randomUUID(), startsAt: `${selectedDate}T09:00` }, event.currentTarget)}
        >
          <Icon name="plus" size={17} /> New entry
        </button>
      </div>
      <div className="cal-layout">
        <div className="cal-month">
          <div className="cal-grid cal-weekdays" aria-hidden="true">
            {weekdays.map((day) => <span key={day}>{day.slice(0, 3)}</span>)}
          </div>
          <p className="cal-sr-only" id={helpId}>Use the arrow keys to change days, Home and End to jump within the week, and Page Up and Page Down to change {period}s.</p>
          <div ref={calendarRef} className="cal-grid cal-days" role="group" aria-labelledby={monthId} aria-describedby={helpId} data-dragging={dragging || undefined}>
            {days.map((date, index) => {
              if (!date) return <span key={`blank-${index}`} aria-hidden="true" />;
              const items = calendar.get(date) ?? [];
              const previews = items.slice(0, week ? 3 : 2);
              const previewLabel = previews.map(item =>
                `${formatTime.format(timeValue(item.startsAt))} ${itemTitle(item)}`).join(", ");
              return (
                <button
                  key={date}
                  type="button"
                  className="cal-day"
                  data-cal-date={date}
                  data-adjacent={(!week && date.slice(0, 7) !== month) || undefined}
                  data-drop={date === dropDate || undefined}
                  tabIndex={date === selectedDate ? 0 : -1}
                  aria-label={`${formatFullDate.format(dateValue(date))}, ${items.length} ${items.length === 1 ? "item" : "items"}${previewLabel ? ", " + previewLabel : ""}`}
                  aria-current={date === today ? "date" : undefined}
                  aria-pressed={date === selectedDate}
                  onClick={() => setSelectedDate(date)}
                  onKeyDown={(event) => changeDay(event, date)}
                  onDragOver={(event) => {
                    if (!draggedEntry.current || draggedEntry.current.starts_at.slice(0, 10) === date) return;
                    event.preventDefault();
                    event.dataTransfer.dropEffect = "move";
                    setDropDate(date);
                  }}
                  onDragLeave={(event) => {
                    const target = event.relatedTarget;
                    if (!(target instanceof Node) || !event.currentTarget.contains(target)) {
                      setDropDate((current) => current === date ? null : current);
                    }
                  }}
                  onDrop={(event) => dropSession(event, date)}
                >
                  <DayContents date={date} items={items} previews={previews} week={week} />
                </button>
              );
            })}
          </div>
          <div className="cal-footer">
            <ul className="cal-legend" aria-label="Calendar markers">
              {calendarKinds.map((kind) => (
                <li key={kind}><i data-kind={kind} aria-hidden="true" />{itemLabels[kind]}</li>
              ))}
            </ul>
            <span className="cal-zone">Manila time</span>
          </div>
        </div>

        <section className="cal-agenda" aria-labelledby={agendaId}>
          <div className="cal-agenda-header">
            <p className="cal-agenda-label">{selectedDate === today ? "Today’s agenda" : "Day agenda"}</p>
            <h2 ref={agendaRef} tabIndex={-1} id={agendaId}>{formatDay.format(dateValue(selectedDate))}</h2>
          </div>

          {agenda.length === 0 ? <p className="cal-empty"><Icon name="calendar" size={22} />Nothing scheduled for this day.</p> : (
            <ul className="cal-agenda-list">
              {agenda.map((item) => (
                <li key={`${item.kind}-${item.kind === "deadline" ? item.task.id : item.entry.id}-${item.startsAt}`} data-kind={item.kind}>
                  <AgendaTime item={item} />
                  {item.kind === "deadline" ? (
                    <div className="cal-item-info">
                      <p className="cal-item-title">{item.task.title}</p>
                      <p className="cal-item-meta">Task deadline</p>
                    </div>
                  ) : (
                    <>
                      <button
                        type="button"
                        className="cal-item-edit"
                        aria-label={`Edit ${item.entry.title}`}
                        draggable={item.kind === "session"}
                        onDragStart={(event) => item.kind === "session" && startDrag(event, item.entry)}
                        onDragEnd={stopDrag}
                        onClick={(event) => openEditor({ mode: "edit", entry: item.entry }, event.currentTarget)}
                      >
                        <span className="cal-item-title">{item.entry.title} <Icon name="edit" size={13} /></span>
                        <span className="cal-item-meta">
                          {itemLabels[item.kind]} · {item.entry.duration} min
                          {item.entry.recurrence !== "none" && ` · ${item.entry.recurrence}`}
                        </span>
                        {item.entry.task_id && taskById.has(item.entry.task_id) && (
                          <span className="cal-item-meta">Task · {taskById.get(item.entry.task_id)?.title}</span>
                        )}
                      </button>
                      {item.kind === "session" && (
                        <button
                          type="button"
                          className="cal-button cal-move-button"
                          aria-label={`Move ${item.entry.title}`}
                          onClick={(event) => openEditor({ mode: "move", entry: item.entry, startsAt: item.entry.starts_at }, event.currentTarget)}
                        >
                          Move
                        </button>
                      )}
                    </>
                  )}
                </li>
              ))}
            </ul>
          )}

          {agenda.some(({ kind }) => kind === "session") && (
            <p className="cal-muted cal-drag-hint">Drag a work session to another day to preview a move.</p>
          )}
          <p className="cal-status" role="status">{message}</p>

          {undoableMoves.length > 0 && (
            <div className="cal-history">
              <h3>Session moves</h3>
              <ul>
                {undoableMoves.map(({ entry, move }) => (
                  <li key={move.id}>
                    <div>
                      <p className="cal-item-title">{entry.title}</p>
                      <p className="cal-item-meta">Originally {formatStart(move.previous_start)}</p>
                    </div>
                    <button
                      type="button"
                      className="cal-button"
                      aria-label={`Review undo for ${entry.title}`}
                      onClick={(event) => openEditor({ mode: "undo", entry, move }, event.currentTarget)}
                    >
                      Undo…
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          )}
          {upcoming.length > 0 && (
            <div className="cal-upcoming">
              <h3>Coming up</h3>
              <ul>
                {upcoming.map(date => {
                  const items = calendar.get(date)!;
                  const firstItem = items[0];
                  return (
                    <li key={date}>
                      <button type="button" data-kind={firstItem.kind} onClick={() => {
                        focusTarget.current = "agenda";
                        setSelectedDate(date);
                      }}>
                        <time dateTime={date}>{shortDay.format(dateValue(date))}</time>
                        <i aria-hidden="true" />
                        <span className="cal-preview-title">{itemTitle(firstItem)}</span>
                        {items.length > 1 && <span className="cal-more">+{items.length - 1}</span>}
                        <Icon name="open" size={15} />
                      </button>
                    </li>
                  );
                })}
              </ul>
            </div>
          )}
        </section>
      </div>

      {editor && (
        <CalendarDialog
          key={editor.mode}
          instant={instantDialog}
          title={{ create: "New calendar entry", edit: "Edit calendar entry", delete: "Delete calendar entry", move: "Move work session", undo: "Undo session move" }[editor.mode]}
          busy={busy}
          onClose={closeEditor}
        >
          <form method="post" action={action} onSubmit={submitEditor} aria-busy={busy}>
            <input type="hidden" name="intent" value={`calendar-${editor.mode}`} />
            <input type="hidden" name="id" value={editor.mode === "create" ? editor.id : editor.entry.id} />
            {editor.mode !== "create" && <input type="hidden" name="revision" value={editor.entry.revision} />}
            {editor.mode === "undo" && <input type="hidden" name="move_id" value={editor.move.id} />}

            {!busy && (stale || undoUnavailable) && (
              currentEntry && (editor.mode === "edit" || editor.mode === "move") ? <div role="alert">
                <p>This entry changed. The saved version is “{currentEntry.title}” at {formatStart(currentEntry.starts_at)}
                  {" "}for {currentEntry.duration} minutes{currentEntry.recurrence !== "none" && " · " + currentEntry.recurrence}
                  {currentEntry.until_date && " through " + currentEntry.until_date}
                  {currentEntry.task_id && " · " + (taskById.get(currentEntry.task_id)?.title ?? "Linked task")}.</p>
                <button type="button" className="cal-button" onClick={() => {
                  setEditor({ ...editor, entry: currentEntry });
                  setError("");
                }}>Keep draft for next save</button>
              </div> : <p className="cal-error" role="alert">This entry changed. Close this dialog and review the calendar.</p>
            )}
            {error && <p className="cal-error" role="alert">{error}</p>}

            <fieldset disabled={busy} className="cal-form-fields">
              <legend className="cal-sr-only">Calendar entry details</legend>
              {editor.mode === "create" || editor.mode === "edit" ? (
                <>
                  {editor.mode === "edit" && editor.entry.recurrence !== "none" && <p className="cal-muted">You’re editing the entire series.</p>}
                  <EntryFields editor={editor} tasks={tasks} />
                  <div className="cal-form-actions">
                    {editor.mode === "edit" && (
                      <button type="button" className="cal-button cal-delete-link" disabled={blocked} onClick={(event) => {
                        setInstantDialog(event.detail === 0);
                        setEditor({ mode: "delete", entry: editor.entry });
                      }}>Delete…</button>
                    )}
                    <button type="button" className="cal-button" onClick={closeEditor}>Cancel</button>
                    <button type="submit" className="cal-button cal-primary" disabled={blocked}>Save entry</button>
                  </div>
                </>
              ) : editor.mode === "move" ? (
                <>
                  <p className="cal-dialog-item">{editor.entry.title}</p>
                  <MoveFields entry={editor.entry} initialStart={editor.startsAt} blocked={blocked} busy={busy} onClose={closeEditor} />
                </>
              ) : (
                <>
                  <p className="cal-dialog-item">{editor.entry.title}</p>
                  {editor.mode === "undo"
                    ? <MovePreview from={editor.entry.starts_at} to={editor.move.previous_start} />
                    : <p className="cal-muted">{editor.entry.recurrence === "none" ? "Remove this entry from the calendar?" : "Remove this series and all its occurrences?"}</p>}
                  <div className="cal-form-actions">
                    <button type="button" className="cal-button" onClick={closeEditor}>Cancel</button>
                    <button type="submit" className={`cal-button ${editor.mode === "undo" ? "cal-primary" : "cal-danger"}`} disabled={blocked}>
                      {editor.mode === "undo" ? "Restore previous start" : "Delete entry"}
                    </button>
                  </div>
                </>
              )}
            </fieldset>
          </form>
        </CalendarDialog>
      )}
    </section>
  );
}
