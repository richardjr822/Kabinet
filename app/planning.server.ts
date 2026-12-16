import { write } from "./form.server";
import { isCalendarStart } from "./calendar";
import { isId, readInteger } from "./form.server";
import type { Milestone, Project, Task } from "./planning";

type TaskStatus = "todo" | "doing" | "done";
type TaskDraft = { id: string; title: string };
type PlanningActionResult =
  | { saved: true; nextTaskId?: string }
  | { error: string; status: number; draft?: TaskDraft };

const maxTitleLength = 160;
const saved = { saved: true } as const;
const refreshError = { error: "Refresh the workspace and try again.", status: 400 };
const conflict = { error: "This item has changed. Refresh the workspace and try again.", status: 409 };

export async function loadPlanning(db: D1Database) {
  const [tasks, projects, milestones] = await db.batch([
    db.prepare(`SELECT id, title, completed_at, revision, priority, deadline, project_id, in_progress
                FROM tasks ORDER BY created_at DESC, id DESC`),
    db.prepare("SELECT id, name, repository_url, revision FROM projects ORDER BY name COLLATE NOCASE, id"),
    db.prepare(`SELECT id, project_id, title, completed_at, revision
                FROM milestones ORDER BY title COLLATE NOCASE, id`),
  ]);

  return {
    tasks: tasks.results as Task[],
    projects: projects.results as Project[],
    milestones: milestones.results as Milestone[],
    nextTaskId: crypto.randomUUID(),
  };
}

function trimText(value: FormDataEntryValue | null) {
  return typeof value === "string" ? value.trim() : "";
}

function isRepositoryUrl(value: string) {
  if (!/^https?:\/\//i.test(value)) return false;
  try {
    const url = new URL(value);
    return !url.username && !url.password;
  } catch {
    return false;
  }
}

async function projectExists(db: D1Database, id: string) {
  return (await db.prepare("SELECT id FROM projects WHERE id = ?").bind(id).first<string>("id")) !== null;
}

async function saveTask(
  db: D1Database, form: FormData, id: string, revision: number | null,
): Promise<PlanningActionResult> {
  const title = trimText(form.get("title"));
  const draft = revision === null ? { id, title: title.slice(0, maxTitleLength) } : undefined;
  if (!title || title.length > maxTitleLength) {
    return { error: "Enter a task between 1 and 160 characters.", status: 400, draft };
  }

  const priority = form.get("priority");
  if (priority !== null && priority !== "low" && priority !== "medium" && priority !== "high") {
    return { error: "Choose a task priority.", status: 400, draft };
  }

  const deadlineValue = form.get("deadline");
  const deadline = deadlineValue === "" ? null : deadlineValue;
  if (deadline !== null && !isCalendarStart(deadline)) {
    return { error: "Enter a valid deadline.", status: 400, draft };
  }

  const projectValue = form.get("project_id");
  const projectId = projectValue === "" ? null : projectValue;
  try {
    if (projectId !== null && (!isId(projectId) || !await projectExists(db, projectId))) {
      return { error: "Choose an existing project.", status: 400, draft };
    }

    if (revision !== null) {
      const changed = await write(form, db.prepare(
        `UPDATE tasks SET title = ?, priority = COALESCE(?, priority),
           deadline = CASE WHEN ? THEN ? ELSE deadline END,
           project_id = CASE WHEN ? THEN ? ELSE project_id END, revision = revision + 1
         WHERE id = ? AND revision = ?`,
      ).bind(title, priority, Number(deadlineValue !== null), deadline, Number(projectValue !== null),
        projectId, id, revision));
      return changed ? saved : conflict;
    }

    const taskPriority = priority ?? "medium";
    const changed = await write(form, db.prepare(
      `INSERT INTO tasks (id, title, priority, deadline, project_id) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(id) DO NOTHING`,
    ).bind(id, title, taskPriority, deadline, projectId));
    if (!changed) {
      const existing = await db.prepare(
        "SELECT title, priority, deadline, project_id FROM tasks WHERE id = ?",
      ).bind(id).first<Pick<Task, "title" | "priority" | "deadline" | "project_id">>();
      if (existing?.title !== title || existing.priority !== taskPriority ||
          existing.deadline !== deadline || existing.project_id !== projectId) {
        return {
          error: "This form was already used. Select Add task again to save your task.",
          status: 409,
          draft: { id: crypto.randomUUID(), title },
        };
      }
    }

    return { saved: true, nextTaskId: crypto.randomUUID() };
  } catch {
    return { error: "The task could not be saved. Try again.", status: 503, draft };
  }
}

async function setTaskStatus(
  db: D1Database, form: FormData, id: string, revision: number, status: TaskStatus,
): Promise<PlanningActionResult> {
  const inProgress = Number(status === "doing");
  const completed = status === "done";
  try {
    const changed = await write(form, db.prepare(
      `UPDATE tasks SET in_progress = ?,
         completed_at = CASE WHEN ? THEN COALESCE(completed_at, ?) ELSE NULL END,
         revision = revision + 1
       WHERE id = ? AND revision = ? AND (in_progress <> ? OR (completed_at IS NOT NULL) <> ?)`,
    ).bind(inProgress, Number(completed), new Date().toISOString(), id, revision,
      inProgress, Number(completed)));
    if (changed) return saved;

    // An already applied transition can be retried without advancing the revision.
    const current = await db.prepare("SELECT in_progress, completed_at FROM tasks WHERE id = ?")
      .bind(id).first<Pick<Task, "in_progress" | "completed_at">>();
    return current?.in_progress === inProgress && (current.completed_at !== null) === completed
      ? saved
      : conflict;
  } catch {
    return { error: "The task could not be updated. Try again.", status: 503 };
  }
}

async function saveProject(
  db: D1Database, form: FormData, id: string, revision: number | null,
): Promise<PlanningActionResult> {
  const name = trimText(form.get("name"));
  if (!name || name.length > maxTitleLength) {
    return { error: "Enter a project name between 1 and 160 characters.", status: 400 };
  }

  const repositoryValue = form.get("repository_url");
  const repositoryUrl = trimText(repositoryValue) || null;
  if ((repositoryValue !== null && typeof repositoryValue !== "string") ||
      (repositoryUrl !== null && !isRepositoryUrl(repositoryUrl))) {
    return { error: "Enter a valid HTTP or HTTPS repository URL without sign-in details.", status: 400 };
  }

  try {
    if (revision !== null) {
      const changed = await write(form, db.prepare(
        `UPDATE projects SET name = ?,
           repository_url = CASE WHEN ? THEN ? ELSE repository_url END, revision = revision + 1
         WHERE id = ? AND revision = ?`,
      ).bind(name, Number(repositoryValue !== null), repositoryUrl, id, revision));
      return changed ? saved : conflict;
    }

    const changed = await write(form, db.prepare(
      "INSERT INTO projects (id, name, repository_url) VALUES (?, ?, ?) ON CONFLICT(id) DO NOTHING",
    ).bind(id, name, repositoryUrl));
    if (changed) return saved;

    const existing = await db.prepare("SELECT name, repository_url FROM projects WHERE id = ?")
      .bind(id).first<Pick<Project, "name" | "repository_url">>();
    return existing?.name === name && existing.repository_url === repositoryUrl ? saved : conflict;
  } catch {
    return { error: "The project could not be saved. Try again.", status: 503 };
  }
}

async function createMilestone(db: D1Database, form: FormData, id: string): Promise<PlanningActionResult> {
  const title = trimText(form.get("title"));
  if (!title || title.length > maxTitleLength) {
    return { error: "Enter a milestone between 1 and 160 characters.", status: 400 };
  }

  const projectId = form.get("project_id");
  try {
    if (!isId(projectId) || !await projectExists(db, projectId)) {
      return { error: "Choose an existing project.", status: 400 };
    }

    const changed = await write(form, db.prepare(
      "INSERT INTO milestones (id, project_id, title) VALUES (?, ?, ?) ON CONFLICT(id) DO NOTHING",
    ).bind(id, projectId, title));
    if (changed) return saved;

    const existing = await db.prepare("SELECT project_id, title FROM milestones WHERE id = ?")
      .bind(id).first<Pick<Milestone, "project_id" | "title">>();
    return existing?.project_id === projectId && existing.title === title ? saved : conflict;
  } catch {
    return { error: "The milestone could not be saved. Try again.", status: 503 };
  }
}

async function toggleMilestone(db: D1Database, form: FormData, id: string, revision: number): Promise<PlanningActionResult> {
  try {
    const changed = await write(form, db.prepare(
      `UPDATE milestones SET completed_at = CASE WHEN completed_at IS NULL THEN ? ELSE NULL END,
         revision = revision + 1 WHERE id = ? AND revision = ?`,
    ).bind(new Date().toISOString(), id, revision));
    return changed ? saved : conflict;
  } catch {
    return { error: "The milestone could not be updated. Try again.", status: 503 };
  }
}

export async function planningAction(db: D1Database, form: FormData): Promise<PlanningActionResult> {
  const id = form.get("id");
  if (!isId(id)) return refreshError;

  const intent = form.get("intent");
  switch (intent) {
    case "create":
      return saveTask(db, form, id, null);
    case "create-project":
      return saveProject(db, form, id, null);
    case "create-milestone":
      return createMilestone(db, form, id);
  }

  const revision = readInteger(form.get("revision"));
  if (revision === null) return refreshError;

  switch (intent) {
    case "edit":
      return saveTask(db, form, id, revision);
    case "complete":
      return setTaskStatus(db, form, id, revision, "done");
    case "reopen":
      return setTaskStatus(db, form, id, revision, "todo");
    case "status": {
      const status = form.get("status");
      if (status !== "todo" && status !== "doing" && status !== "done") {
        return { error: "Choose a task status.", status: 400 };
      }
      return setTaskStatus(db, form, id, revision, status);
    }
    case "edit-project":
      return saveProject(db, form, id, revision);
    case "toggle-milestone":
      return toggleMilestone(db, form, id, revision);
    default:
      return { error: "Unknown planning action.", status: 400 };
  }
}
