export const widgetNames = {
  tasks: "Tasks", calendar: "Calendar", habits: "Habits", focus: "Focus", projects: "Projects",
  finances: "Finances", notes: "Notes", bookmarks: "Bookmarks", journal: "Journal", alerts: "Reminders",
};
export type WidgetId = keyof typeof widgetNames;
export const widgetIds = Object.keys(widgetNames) as WidgetId[];
export type Widget = { id: WidgetId; wide: boolean };
export const defaultLayout = widgetIds.map((id) => ({ id, wide: id === "tasks" || id === "finances" }));

export const themes = { forest: "Forest", lake: "Lake", plum: "Plum" };
export const wallpapers = { hills: "Hills", tide: "Tide", plain: "Plain" };
export const appearances = { light: "Light", dark: "Dark" };
export type Preferences = {
  revision: number;
  layout: Widget[];
  theme: keyof typeof themes;
  wallpaper: keyof typeof wallpapers;
  appearance: keyof typeof appearances;
};

export function readLayout(value: unknown): Widget[] | null {
  if (typeof value !== "string" || value.length > 1024) return null;
  try {
    const items: unknown = JSON.parse(value);
    if (!Array.isArray(items) || items.length > widgetIds.length) return null;
    const layout: Widget[] = [];
    for (const item of items) {
      if (typeof item?.id !== "string" || !Object.hasOwn(widgetNames, item.id)
        || typeof item.wide !== "boolean" || layout.some(({ id }) => id === item.id)) return null;
      layout.push({ id: item.id, wide: item.wide });
    }
    return layout;
  } catch {
    return null;
  }
}
