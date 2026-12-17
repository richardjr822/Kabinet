export const areas = {
  tasks: "Tasks & board",
  projects: "Projects",
  milestones: "Milestones",
  calendar_entries: "Calendar",
  focus_sessions: "Focus",
  library_notes: "Notes",
  library_bookmarks: "Bookmarks",
  library_folders: "Folders",
  finance_transactions: "Transactions",
  finance_categories: "Categories",
  finance_budgets: "Budgets",
  finance_subscriptions: "Subscriptions",
  habits: "Habits",
  journal_entries: "Journal",
  journal_settings: "Journal prompt",
  workspace_preferences: "Dashboard",
  reminder_settings: "Work alerts",
  personal_reminder_settings: "Personal alerts",
};
export type Area = keyof typeof areas;
export type Target = { area: Area; id: string; revision: number; label: string };
export type CalendarProposal = { title: string; starts_at: string; duration: number };
export const modes = {
  ask: "Ask or plan",
  search: "Search",
  move: "Move session",
  create: "Create",
  edit: "Edit",
  delete: "Delete",
};
export type Mode = keyof typeof modes;
export function allowed(area: Area, mode: Mode) {
  if (mode === "move") return area === "calendar_entries";
  if (mode === "delete" || mode === "create")
    return ![
      "workspace_preferences",
      "journal_settings",
      "reminder_settings",
      "personal_reminder_settings",
    ].includes(area);
  return true;
}
export type WorkItem = { title: string; starts_at: string; duration: number; task?: Target };
export type WorkPlan = { items: WorkItem[]; notes: Target[] };
export type ChatSource = { chat: string; seq: number; title: string };
export type Turn = {
  refs?: Target[];
  sources?: ChatSource[];
  command?: string;
  decision?: string;
  changes?: string[];
  seq: number;
  chat: string;
  provider: string;
  prompt: string;
  reply: string;
  created_at: number;
};
export type Preview = {
  id: string;
  prompt: string;
  created_at: number;
  changes: { id: string; area: Area; label: string; difference: string; later: boolean; undone: boolean }[];
};
export type Panel = {
  latestTurn?: number;
  reuseChat?: boolean;
  providers: string[];
  selected: string | null;
  revision: number;
  chats: { chat: string; title: string }[];
  turns: Turn[];
  memories: { id: string; body: string; expires?: string; chat?: string }[];
  history: Preview[];
  more: boolean;
};
