export type Task = {
  id: string;
  title: string;
  completed_at: string | null;
  revision: number;
  priority: "low" | "medium" | "high";
  /** Asia/Manila local time in YYYY-MM-DDTHH:mm format. */
  deadline: string | null;
  project_id: string | null;
  in_progress: 0 | 1;
};

export type Project = {
  id: string;
  name: string;
  repository_url: string | null;
  revision: number;
};

export type Milestone = {
  id: string;
  project_id: string;
  title: string;
  completed_at: string | null;
  revision: number;
};
