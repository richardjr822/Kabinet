import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { Link, useFetcher, useRevalidator } from "react-router";
import { Icon } from "./Icon";
import { glideFrom } from "./motion";
import type { Milestone, Project, Task } from "./planning";
import "./planning.css";

type ActionError = { error: string; draft?: { id: string; title: string } };
type ActionResult = { saved: true; nextTaskId?: string } | ActionError;
type Status = "todo" | "doing" | "done";
type EditSelection = { kind: "task"; record: Task } | { kind: "project"; record: Project };

type PlanningViewsProps = {
  tasks: Task[];
  projects: Project[];
  milestones: Milestone[];
  nextTaskId: string;
  view: "Tasks" | "Board" | "Projects";
  onFocus: (taskId: string) => void;
  actionError?: ActionError;
};

const maxTitleLength = 160;
const statuses: { value: Status; label: string }[] = [
  { value: "todo", label: "To do" },
  { value: "doing", label: "In progress" },
  { value: "done", label: "Done" },
];
const deadlineFormat = new Intl.DateTimeFormat("en-PH", {
  dateStyle: "medium",
  timeStyle: "short",
  timeZone: "Asia/Manila",
});

function taskStatus(task: Task): Status {
  if (task.completed_at) return "done";
  return task.in_progress ? "doing" : "todo";
}

function TaskFields({ projects, task }: { projects: Project[]; task?: Task }) {
  return (
    <div className="planning-fields planning-task-fields">
      <label className="planning-field">
        <span>Priority</span>
        <select name="priority" defaultValue={task?.priority ?? "medium"}>
          <option value="low">Low</option>
          <option value="medium">Medium</option>
          <option value="high">High</option>
        </select>
      </label>
      <label className="planning-field">
        <span>Deadline <small>(Manila)</small></span>
        <input type="datetime-local" name="deadline" defaultValue={task?.deadline ?? ""} />
      </label>
      <label className="planning-field">
        <span>Project</span>
        <select name="project_id" defaultValue={task?.project_id ?? ""}>
          <option value="">No project</option>
          {projects.map((project) => <option key={project.id} value={project.id}>{project.name}</option>)}
        </select>
      </label>
    </div>
  );
}

export function TaskComposer({ projects, nextTaskId, actionError, compact = false }: {
  compact?: boolean;
  projects: Project[];
  nextTaskId: string;
  actionError?: ActionError;
}) {
  const fetcher = useFetcher<ActionResult>();
  const form = useRef<HTMLFormElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const submitted = useRef(false);
  const [taskId, setTaskId] = useState(actionError?.draft?.id ?? nextTaskId);
  const [title, setTitle] = useState(actionError?.draft?.title ?? "");
  const busy = fetcher.state !== "idle";
  const result = fetcher.data ?? actionError;
  const error = !busy && result && "error" in result ? result.error : undefined;
  const titleId = useId();
  const errorId = useId();

  useEffect(() => {
    if (busy || !submitted.current) return;
    submitted.current = false;
    if (fetcher.data && "saved" in fetcher.data) {
      setTaskId(fetcher.data.nextTaskId ?? nextTaskId);
      form.current?.reset();
      setTitle("");
    } else if (fetcher.data?.draft) {
      setTaskId(fetcher.data.draft.id);
    }
    input.current?.focus();
  }, [busy, fetcher.data, nextTaskId]);

  return (
    <fetcher.Form method="post" ref={form} preventScrollReset className="planning-task-composer" onSubmit={(event) => {
      if (submitted.current) event.preventDefault();
      else submitted.current = true;
    }}>
      <input type="hidden" name="intent" value="create" />
      <input type="hidden" name="id" value={taskId} />
      <div className="composer">
        <label className="visually-hidden" htmlFor={titleId}>New task</label>
        <input
          id={titleId}
          ref={input}
          name="title"
          enterKeyHint="done"
          value={title}
          onChange={(event) => setTitle(event.currentTarget.value)}
          placeholder={compact ? "Add a task…" : "What needs doing?"}
          maxLength={maxTitleLength}
          aria-describedby={error ? errorId : undefined}
          readOnly={busy}
          required
        />
        <button type="submit" className="add-button" disabled={busy} aria-label={busy ? "Adding…" : "Add task"}>
          {compact && busy ? "Adding…" : <Icon name="plus" size={18} />}
          {!compact && <span>{busy ? "Adding…" : "Add task"}</span>}
        </button>
        {error && <p id={errorId} className="error" role="alert">{error}</p>}
      </div>
      {!compact && <details className="planning-composer-details">
        <summary>Task details</summary>
        <fieldset disabled={busy}>
          <TaskFields projects={projects} />
        </fieldset>
      </details>}
      <p className={compact ? "quick-result" : "visually-hidden"} role="status">
        {busy ? "Adding task…" : result && "saved" in result ? "Task added." : ""}
      </p>
    </fetcher.Form>
  );
}

type CardDrag = { task: Task; move: (status: Status) => void; card: HTMLElement };

function TaskItem({ task, project, onFocus, onEdit, board = false, onMove, onDrag }: {
  onDrag: (drag: CardDrag | null) => void;
  onMove: (task: Task) => void;
  task: Task;
  project?: Project;
  onFocus: () => void;
  onEdit: () => void;
  board?: boolean;
}) {
  const fetcher = useFetcher<ActionResult>();
  const busy = fetcher.state !== "idle";
  const error = !busy && fetcher.data && "error" in fetcher.data ? fetcher.data.error : undefined;
  const status = taskStatus(task);
  const done = status === "done";
  const deadline = task.deadline ? `${task.deadline}+08:00` : undefined;
  const pendingStatus = fetcher.formData?.get("status");

  function move(next: Status) {
    if (busy || status === next) return;
    onMove(task);
    void fetcher.submit({
      intent: "status", id: task.id, revision: String(task.revision), status: next,
    }, { method: "post", preventScrollReset: true });
  }

  return (
    <li className="planning-task" draggable={board && !busy}
      onDragStart={event => {
        if (!board || busy) return;
        event.dataTransfer.effectAllowed = "move";
        event.dataTransfer.setData("application/x-kabinet-task", task.id);
        onDrag({ task, move, card: event.currentTarget });
      }}
      onDragEnd={() => onDrag(null)}>
      {board && <span className="card-grip"><Icon name="grip" size={16} /></span>}
      <div className="planning-task-main">
        <fetcher.Form method="post" className="task-row">
          <input type="hidden" name="id" value={task.id} />
          <input type="hidden" name="revision" value={task.revision} />
          <button
            type="submit"
            name="intent"
            value={done ? "reopen" : "complete"}
            className="task-toggle"
            aria-label={`${done ? "Reopen" : "Complete"}: ${task.title}`}
            disabled={busy}
          >
            <span className={done ? "circle checked" : "circle"} aria-hidden="true"><Icon name="check" size={16} /></span>
            <span className="task-title">{task.title}</span>
          </button>
        </fetcher.Form>
        <div className="planning-task-meta">
          <span className={`planning-priority planning-priority-${task.priority}`}>{task.priority} priority</span>
          {!board && status === "doing" && <span>In progress</span>}
          {project && <span>{project.name}</span>}
          {deadline && <time dateTime={deadline}>{deadlineFormat.format(new Date(deadline))} Manila</time>}
        </div>
      </div>
      <div className="planning-task-actions">
        {board && (
          <select
            className="planning-status"
            id={"move-" + task.id}
            aria-label={`Move task: ${task.title}`}
            disabled={busy}
            value={typeof pendingStatus === "string" ? pendingStatus : status}
            onChange={event => move(event.currentTarget.value as Status)}
          >
            {statuses.map(({ value, label }) => <option key={value} value={value}>{label}</option>)}
          </select>
        )}
        {!done && <button type="button" className="planning-button" aria-label={`Focus on: ${task.title}`} onClick={onFocus}>
          <Icon name="focus" /><span>Focus</span>
        </button>}
        <button type="button" className="planning-button" aria-label={`Edit task: ${task.title}`} onClick={onEdit} disabled={busy}>
          <Icon name="edit" /><span>Edit</span>
        </button>
      </div>
      {error && <p className="error" role="alert">{error}</p>}
    </li>
  );
}

function CreationForm({ intent, projectId, label, className, children }: {
  intent: "create-project" | "create-milestone";
  projectId?: string;
  label: string;
  className: string;
  children: ReactNode;
}) {
  const fetcher = useFetcher<ActionResult>();
  const form = useRef<HTMLFormElement>(null);
  const id = useRef<HTMLInputElement>(null);
  const submitted = useRef(false);
  const busy = fetcher.state !== "idle";
  const error = !busy && fetcher.data && "error" in fetcher.data ? fetcher.data.error : undefined;

  useEffect(() => {
    if (busy || !submitted.current) return;
    submitted.current = false;
    if (fetcher.data && "saved" in fetcher.data) {
      form.current?.reset();
      if (id.current) id.current.value = "";
    }
  }, [busy, fetcher.data]);

  return (
    <fetcher.Form ref={form} method="post" onSubmit={(event) => {
      if (submitted.current || !id.current) {
        event.preventDefault();
        return;
      }
      submitted.current = true;
      if (!id.current.value) id.current.value = crypto.randomUUID();
    }}>
      <input type="hidden" name="intent" value={intent} />
      <input ref={id} type="hidden" name="id" />
      {projectId && <input type="hidden" name="project_id" value={projectId} />}
      <fieldset className={className} disabled={busy}>
        {children}
        <button type="submit" className="add-button">{busy ? "Adding…" : label}</button>
      </fieldset>
      {error && <p className="error planning-form-error" role="alert">{error}</p>}
    </fetcher.Form>
  );
}

function ProjectFields({ project }: { project?: Project }) {
  return (
    <>
      <label className="planning-field">
        <span>Project name</span>
        <input name="name" defaultValue={project?.name} maxLength={maxTitleLength} required />
      </label>
      <label className="planning-field">
        <span>Repository URL <small>(optional)</small></span>
        <input type="url" name="repository_url" defaultValue={project?.repository_url ?? ""} placeholder="https://" />
      </label>
    </>
  );
}

function MilestoneItem({ milestone }: { milestone: Milestone }) {
  const fetcher = useFetcher<ActionResult>();
  const done = Boolean(milestone.completed_at);
  const error = fetcher.state === "idle" && fetcher.data && "error" in fetcher.data ? fetcher.data.error : undefined;

  return (
    <li>
      <fetcher.Form method="post">
        <input type="hidden" name="id" value={milestone.id} />
        <input type="hidden" name="revision" value={milestone.revision} />
        <button
          type="submit"
          name="intent"
          value="toggle-milestone"
          className="task-toggle"
          aria-label={`${done ? "Reopen" : "Complete"} milestone: ${milestone.title}`}
          disabled={fetcher.state !== "idle"}
        >
          <span className={done ? "circle checked" : "circle"} aria-hidden="true"><Icon name="check" size={16} /></span>
          <span className="task-title">{milestone.title}</span>
        </button>
      </fetcher.Form>
      {error && <p className="error" role="alert">{error}</p>}
    </li>
  );
}

function repositoryHref(value: string | null) {
  if (!value) return undefined;
  try {
    const url = new URL(value);
    if (url.protocol === "https:" || url.protocol === "http:") return url.href;
  } catch {
    return undefined;
  }
}

function ProjectCard({ project, tasks, milestones, onEdit, renderTask }: {
  project: Project;
  tasks: Task[];
  milestones: Milestone[];
  onEdit: () => void;
  renderTask: (task: Task) => ReactNode;
}) {
  const headingId = useId();
  const completed = tasks.filter((task) => task.completed_at !== null).length;
  const repository = repositoryHref(project.repository_url);

  return (
    <article className="task-panel planning-project" aria-labelledby={headingId}>
      <header className="planning-project-header">
        <h2 id={headingId}>{project.name}</h2>
        <div className="planning-task-actions">
          {repository && <a className="planning-button" href={repository} target="_blank" rel="noreferrer">Repository<span className="visually-hidden"> (opens in a new tab)</span> ↗</a>}
          <button type="button" className="planning-button" aria-label={`Edit project: ${project.name}`} onClick={onEdit}>Edit</button>
        </div>
      </header>
      <div className="planning-project-progress">
        <span>{completed} of {tasks.length} tasks complete</span>
        <progress value={completed} max={tasks.length || 1} aria-label={`Task progress for ${project.name}`} />
      </div>
      <div className="planning-project-sections">
        <section className="planning-project-section">
          <h3>Milestones</h3>
          {milestones.length > 0 && <ul>{milestones.map((milestone) => <MilestoneItem key={milestone.id} milestone={milestone} />)}</ul>}
          <CreationForm intent="create-milestone" projectId={project.id} label="Add milestone" className="planning-milestone-composer">
            <input name="title" aria-label={`New milestone for ${project.name}`} placeholder="New milestone" maxLength={maxTitleLength} required />
          </CreationForm>
        </section>
        <section className="planning-project-section">
          <h3>Tasks</h3>
          {tasks.length > 0 ? <ul>{tasks.map(renderTask)}</ul> : <p className="empty">No tasks assigned.</p>}
        </section>
      </div>
    </article>
  );
}

function RecordEditor<Entry extends { id: string; revision: number }>({
  record, latest, kind, onClose, children,
}: {
  record: Entry;
  latest?: Entry;
  kind: "task" | "project";
  onClose: () => void;
  children: (record: Entry) => ReactNode;
}) {
  const fetcher = useFetcher<ActionResult>();
  const revalidator = useRevalidator();
  const dialog = useRef<HTMLDialogElement>(null);
  const submitted = useRef(false);
  const [baseline, setBaseline] = useState(record);
  const [fieldSource, setFieldSource] = useState(record);
  const headingId = useId();
  const busy = fetcher.state !== "idle";
  const changed = latest && latest.revision !== baseline.revision;
  const error = !busy && fetcher.data && "error" in fetcher.data ? fetcher.data.error : undefined;
  const [dismissedError, setDismissedError] = useState<ActionResult>();

  useEffect(() => {
    if (dialog.current && !dialog.current.open) dialog.current.showModal();
  }, []);

  useEffect(() => {
    if (busy || !submitted.current) return;
    submitted.current = false;
    if (fetcher.data && "saved" in fetcher.data) {
      dialog.current?.close();
      onClose();
    } else if (fetcher.data && "error" in fetcher.data) {
      void revalidator.revalidate();
    }
  }, [busy, fetcher.data, onClose, revalidator]);

  function cancel() {
    dialog.current?.close();
    onClose();
  }

  return (
    <dialog ref={dialog} className="planning-dialog" aria-labelledby={headingId} onCancel={(event) => {
      event.preventDefault();
      if (!busy) cancel();
    }}>
      <h2 id={headingId}>Edit {kind}</h2>
      <fetcher.Form method="post" className="planning-edit-form" onSubmit={(event) => {
        if (submitted.current || !latest || changed) event.preventDefault();
        else submitted.current = true;
      }}>
        <input type="hidden" name="intent" value={kind === "task" ? "edit" : "edit-project"} />
        <input type="hidden" name="id" value={baseline.id} />
        <input type="hidden" name="revision" value={baseline.revision} />
        <fieldset key={fieldSource.revision} className="planning-edit-fields" disabled={busy}>
          {children(fieldSource)}
        </fieldset>
        {error && fetcher.data !== dismissedError && <p className="error" role="alert">{error}</p>}
        {!busy && changed && (
          <div className="planning-conflict" role="status">
            <p>This {kind} changed while you were editing. Review the saved values before you continue.</p>
            <details>
              <summary>Saved values</summary>
              <fieldset className="planning-edit-fields" disabled>{children(latest)}</fieldset>
            </details>
            <button type="button" className="planning-button" onClick={() => {
              setBaseline(latest);
              setFieldSource(latest);
              setDismissedError(fetcher.data);
            }}>Load latest values</button>
            <button type="button" className="planning-button" onClick={() => {
              setBaseline(latest);
              setDismissedError(fetcher.data);
            }}>Keep draft for next save</button>
          </div>
        )}
        {!busy && !latest && <p className="error" role="alert">This {kind} is no longer available.</p>}
        <div className="planning-dialog-actions">
          <button type="button" className="planning-button" onClick={cancel} disabled={busy}>Cancel</button>
          <button type="submit" className="add-button" disabled={busy || !latest || Boolean(changed)}>{busy ? "Saving…" : "Save changes"}</button>
        </div>
      </fetcher.Form>
    </dialog>
  );
}

export function PlanningViews({ tasks, projects, milestones, nextTaskId, view, onFocus, actionError }: PlanningViewsProps) {
  const [editing, setEditing] = useState<EditSelection | null>(null);
  const [query, setQuery] = useState("");
  const [priority, setPriority] = useState("");
  const moving = useRef<Task>(null);
  const drag = useRef<CardDrag>(null);
  const origin = useRef<DOMRect>(null);
  const [target, setTarget] = useState<Status | null>(null);
  const [notice, setNotice] = useState("");
  useLayoutEffect(() => {
    const previous = moving.current;
    if (!previous) return;
    moving.current = null;
    const from = origin.current;
    origin.current = null;
    const task = tasks.find((item) => item.id === previous.id);
    if (!task || view !== "Board" || taskStatus(task) === taskStatus(previous)) return;
    const control = document.getElementById("move-" + task.id);
    const card = control?.closest("li");
    if (from && card) {
      const to = card.getBoundingClientRect();
      if (to.top < innerHeight && to.bottom > 0) glideFrom(card, from.top - to.top, from.left - to.left);
    }
    if (document.activeElement === document.body) control?.focus({ preventScroll: !!from });
    setNotice(task.title + " moved to " + statuses.find((item) => item.value === taskStatus(task))?.label);
  }, [tasks, view]);
  const projectsById = new Map(projects.map((project) => [project.id, project]));
  const term = query.trim().toLowerCase();
  const filtered = tasks.filter(task => (!priority || task.priority === priority) &&
    (!term || task.title.toLowerCase().includes(term) ||
      (task.project_id && projectsById.get(task.project_id)?.name.toLowerCase().includes(term))));
  const openTasks = filtered.filter((task) => task.completed_at === null);
  const completedTasks = filtered.filter((task) => task.completed_at !== null);

  const renderTask = (task: Task) => (
    <TaskItem
      key={task.id}
      task={task}
      project={view !== "Projects" && task.project_id ? projectsById.get(task.project_id) : undefined}
      board={view === "Board"}
      onDrag={value => { drag.current = value; setTarget(null); }}
      onMove={(task) => { moving.current = task; setNotice(""); }}
      onEdit={() => setEditing({ kind: "task", record: task })}
      onFocus={() => onFocus(task.id)}
    />
  );

  return (
    <div className="planning">
      {view === "Board" && <span role="status" className="visually-hidden">{notice}</span>}
      {view !== "Projects" && (
        <div className="task-panel planning-task-panel">
          <TaskComposer projects={projects} nextTaskId={nextTaskId} actionError={actionError?.draft ? actionError : undefined} />
          {actionError && !actionError.draft && <p className="error planning-form-error" role="alert">{actionError.error}</p>}
          <div className="task-tools">
            <div className="view-switch" role="group" aria-label="Task layout">
              <Link to="/?view=tasks" aria-current={view === "Tasks" ? "page" : undefined}>
                <Icon name="tasks" size={16} />List
              </Link>
              <Link to="/?view=board" aria-current={view === "Board" ? "page" : undefined}>
                <Icon name="board" size={16} />Board
              </Link>
            </div>
            <label className="task-find">
              <Icon name="search" size={16} />
              <input type="search" aria-label="Filter tasks by title or project" placeholder="Task or project…"
                value={query} onChange={e => setQuery(e.currentTarget.value)} />
            </label>
            <select aria-label="Filter by priority" value={priority} onChange={e => setPriority(e.currentTarget.value)}>
              <option value="">All priorities</option>
              <option value="high">High priority</option>
              <option value="medium">Medium priority</option>
              <option value="low">Low priority</option>
            </select>
          </div>
          {(term || priority) && <div className="task-filter-result">
            <span role="status">{filtered.length} of {tasks.length} tasks</span>
            <button className="text-button" type="button" onClick={() => { setQuery(""); setPriority(""); }}>Clear filters</button>
          </div>}
          {view === "Tasks" && (
            <>
              <section className="task-group" aria-labelledby="planning-open-tasks">
                <h2 id="planning-open-tasks">Open</h2>
                {openTasks.length > 0 ? <ul>{openTasks.map(renderTask)}</ul> : <p className="empty">No open tasks.</p>}
              </section>
              {completedTasks.length > 0 && (
                <section className="task-group" aria-labelledby="planning-completed-tasks">
                  <h2 id="planning-completed-tasks">Completed</h2>
                  <ul>{completedTasks.map(renderTask)}</ul>
                </section>
              )}
            </>
          )}
        </div>
      )}
      {view === "Board" && (
        <div className="planning-board">
          {statuses.map(({ value, label }) => {
            const laneTasks = filtered.filter((task) => taskStatus(task) === value);
            return (
              <section key={value} className="planning-lane" aria-labelledby={`planning-lane-${value}`}
                data-drop={target === value || undefined}
                onDragOver={event => {
                  if (!drag.current || taskStatus(drag.current.task) === value) return;
                  event.preventDefault();
                  event.dataTransfer.dropEffect = "move";
                  setTarget(value);
                }}
                onDragLeave={event => {
                  const next = event.relatedTarget;
                  if (!(next instanceof Node) || !event.currentTarget.contains(next)) setTarget(null);
                }}
                onDrop={event => {
                  const source = drag.current;
                  if (!source || !source.card.isConnected || taskStatus(source.task) === value) return;
                  event.preventDefault();
                  origin.current = source.card.getBoundingClientRect();
                  drag.current = null;
                  setTarget(null);
                  source.move(value);
                }}>
                <h2 id={`planning-lane-${value}`}>{label} <span>{laneTasks.length}</span></h2>
                {laneTasks.length > 0 ? <ul>{laneTasks.map(renderTask)}</ul> : <p className="empty">No tasks.</p>}
              </section>
            );
          })}
        </div>
      )}
      {view === "Projects" && (
        <>
          <div className="task-panel planning-project-composer">
            <details>
              <summary>New project</summary>
              <CreationForm intent="create-project" label="Add project" className="planning-project-create">
                <ProjectFields />
              </CreationForm>
            </details>
            {actionError && <p className="error planning-form-error" role="alert">{actionError.error}</p>}
          </div>
          {projects.length === 0 && <p className="planning-no-projects">No projects yet.</p>}
          {projects.map((project) => (
            <ProjectCard
              key={project.id}
              project={project}
              tasks={tasks.filter((task) => task.project_id === project.id)}
              milestones={milestones.filter((milestone) => milestone.project_id === project.id)}
              onEdit={() => setEditing({ kind: "project", record: project })}
              renderTask={renderTask}
            />
          ))}
        </>
      )}
      {editing?.kind === "task" && (
        <RecordEditor
          key={editing.record.id}
          kind="task"
          record={editing.record}
          latest={tasks.find((task) => task.id === editing.record.id)}
          onClose={() => setEditing(null)}
        >
          {(task) => (
            <>
              <label className="planning-field">
                <span>Task title</span>
                <input name="title" defaultValue={task.title} maxLength={maxTitleLength} required />
              </label>
              <TaskFields projects={projects} task={task} />
            </>
          )}
        </RecordEditor>
      )}
      {editing?.kind === "project" && (
        <RecordEditor
          key={editing.record.id}
          kind="project"
          record={editing.record}
          latest={projectsById.get(editing.record.id)}
          onClose={() => setEditing(null)}
        >
          {(project) => <ProjectFields project={project} />}
        </RecordEditor>
      )}
    </div>
  );
}
