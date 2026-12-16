import { write } from "./form.server";
import { appearances, defaultLayout, readLayout, themes, wallpapers, type Preferences } from "./dashboard";
import { readInteger } from "./form.server";

export async function loadPreferences(db: D1Database): Promise<Preferences> {
  const row = await db.prepare("SELECT theme, appearance, wallpaper, layout, revision FROM workspace_preferences WHERE id = 1")
    .first<Omit<Preferences, "layout"> & { layout: string | null }>();
  if (!row) throw new Error("Workspace settings are unavailable");
  return { ...row, layout: readLayout(row.layout) ?? defaultLayout };
}

export async function preferenceAction(db: D1Database, form: FormData) {
  const theme = form.get("theme");
  const appearance = form.get("appearance");
  const wallpaper = form.get("wallpaper");
  const revision = readInteger(form.get("revision"));
  const layout = readLayout(form.get("layout"));
  const modeOnly = form.get("intent") === "dashboard-appearance";
  if (revision === null || typeof appearance !== "string" || !Object.hasOwn(appearances, appearance)) {
    return { error: "Choose light or dark mode.", status: 400 };
  }
  if (!modeOnly && (form.get("intent") !== "dashboard-save" || !layout ||
      typeof theme !== "string" || !Object.hasOwn(themes, theme) ||
      typeof wallpaper !== "string" || !Object.hasOwn(wallpapers, wallpaper))) {
    return { error: "Check the selected widgets and appearance.", status: 400 };
  }
  try {
    const statement = modeOnly
      ? db.prepare(`UPDATE workspace_preferences SET appearance = ?, revision = revision + 1
          WHERE id = 1 AND revision = ?`).bind(appearance, revision)
      : db.prepare(`UPDATE workspace_preferences
          SET theme = ?, appearance = ?, wallpaper = ?, layout = ?, revision = revision + 1
          WHERE id = 1 AND revision = ?`).bind(theme, appearance, wallpaper, JSON.stringify(layout), revision);
    const changed = await write(form, statement);
    return changed ? { saved: true as const }
      : { error: "These preferences changed on another device. Load the latest settings to continue.", status: 409 };
  } catch {
    return { error: "Preferences could not be saved. Try again.", status: 503 };
  }
}
