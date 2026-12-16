export const reminderFeatures = ["task", "event", "session", "habit", "journal", "subscription"] as const;
export type ReminderFeature = typeof reminderFeatures[number];

export function isPersonalReminderFeature(feature: ReminderFeature): feature is "habit" | "journal" | "subscription" {
  return feature === "habit" || feature === "journal" || feature === "subscription";
}

export type ReminderSetting = {
  feature: ReminderFeature;
  in_app: number;
  push: number;
  email: number;
  lead_minutes: number;
  quiet_start: string | null;
  quiet_end: string | null;
  revision: number;
};

export type Alert = {
  id: string;
  title: string;
  starts_at: string;
  feature: ReminderSetting["feature"];
  read_at: string | null;
};

export type PushDevice = { endpoint: string; p256dh: string; auth: string };
