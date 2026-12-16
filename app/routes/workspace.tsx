import { useEffect, useEffectEvent, useState } from "react";
import { data, Link, redirect, useFetcher, useNavigation, useRevalidator, useSearchParams, type ShouldRevalidateFunction } from "react-router";
import { AlertsView } from "../AlertsView";
import { AssistantView, Pip } from "../AssistantView";
import { isCalendarDate, manilaNow } from "../calendar";
import { calendarAction, loadCalendar } from "../calendar.server";
import { CalendarView } from "../CalendarView";
import { Customize, Options } from "../Customize";
import { appearances, wallpapers, type Preferences } from "../dashboard";
import { loadDashboard } from "../dashboard.server";
import { Dashboard, DashboardMoon } from "../DashboardView";
import { financeAction, loadFinances } from "../finances.server";
import { FinancesView } from "../FinancesView";
import { focusAction, loadFocus } from "../focus.server";
import { FocusView } from "../FocusView";
import { readWorkspaceForm } from "../form.server";
import { Icon } from "../Icon";
import { libraryAction, loadLibrary } from "../library.server";
import { LibraryView } from "../LibraryView";
import { Navigation, views, type View } from "../Navigation";
import { PlanningViews } from "../PlanningViews";
import { loadPlanning, planningAction } from "../planning.server";
import { loadPreferences, preferenceAction } from "../preferences.server";
import { loadReminders, reminderAction } from "../reminders.server";
import { loadRoutines, routineAction } from "../routines.server";
import { RoutinesView } from "../RoutinesView";
import type { Route } from "./+types/workspace";
import "../dashboard.css";

const workspaceActions = [
  { prefix: "calendar-", handler: calendarAction },
  { prefix: "focus-", handler: focusAction },
  { prefix: "reminder-", handler: reminderAction },
  { prefix: "library-", handler: libraryAction },
  { prefix: "finance-", handler: financeAction },
  { prefix: "routine-", handler: routineAction },
  { prefix: "dashboard-", handler: preferenceAction },
];

export const shouldRevalidate: ShouldRevalidateFunction = ({ formData, defaultShouldRevalidate }) => {
  const intent = formData?.get("intent");
  if (intent === "library-search" || intent === "routine-journal-search" || intent === "finance-locate-record") return false;
  return defaultShouldRevalidate;
};

export async function loader({ request, context }: Route.LoaderArgs) {
  const params = new URL(request.url).searchParams;
  const requested = params.get("view");
  const view = requested && Object.hasOwn(views, requested) ? requested as View : "dashboard";
  const { db, pushPublicKey, emailAvailable } = context;
  const clock = manilaNow();
  const today = clock.slice(0, 10);
  const [preferences, focus, reminders, planning, calendar, library, finances, routines] = await Promise.all([
    loadPreferences(db),
    loadFocus(db, view === "focus"),
    loadReminders(db, view === "alerts" ? Number(params.get("page")) : null),
    ["tasks", "board", "projects", "calendar", "focus"].includes(view) ? loadPlanning(db) : null,
    view === "calendar" ? loadCalendar(db) : null,
    view === "notes" || view === "bookmarks" ? loadLibrary(db, params) : null,
    view === "finances" ? loadFinances(db, params, today) : null,
    view === "journal" || view === "habits" ? loadRoutines(db, params, today) : null,
  ]);
  const dashboard = view === "dashboard" ? await loadDashboard(db, preferences.layout, clock,
    reminders.settings.map((setting) => ({ ...setting, email: emailAvailable ? setting.email : 0 }))) : null;
  return {
    view, preferences, planning, calendar, focus, today, dashboard, library, finances, routines,
    alerts: view === "alerts" || view === "settings" ? { ...reminders, pushPublicKey, emailAvailable } : null,
    unread: reminders.unread,
  };
}

export async function action({ request, context }: Route.ActionArgs) {
  if (request.method !== "POST") throw new Response(null, { status: 405 });

  const form = await readWorkspaceForm(request);
  if (form === "oversize") return data({ error: "Form too large." }, { status: 413 });
  if (!form) {
    return data({ error: "Refresh the workspace and try again." }, { status: 400 });
  }

  const intent = form.get("intent");
  const workspaceAction = typeof intent === "string"
    ? workspaceActions.find(({ prefix }) => intent.startsWith(prefix))
    : undefined;
  if (intent === "reminder-settings" && form.get("email") === "1" && !context.emailAvailable) {
    return data({ error: "Email delivery is unavailable." }, { status: 400 });
  }
  const result = await (workspaceAction?.handler ?? planningAction)(context.db, form);
  if ("error" in result) {
    const { status, ...error } = result;
    return data(error, { status });
  }

  // Browser form navigations should land on a GET page that can be safely refreshed.
  if (request.headers.get("Accept")?.includes("text/html")) return redirect("/" + new URL(request.url).search, 303);
  return result;
}


type Mode = Preferences["appearance"];

const dayFormat = new Intl.DateTimeFormat("en-PH", { timeZone: "UTC", weekday: "long", month: "long", day: "numeric" });

export default function Workspace({ loaderData, actionData }: Route.ComponentProps) {
  const { view, preferences, planning, calendar, focus, alerts, today, dashboard, library, routines, finances } = loaderData;
  const [searchParams, setSearchParams] = useSearchParams();
  const [draft, setDraft] = useState<Preferences | null>(null);
  const category = searchParams.get("section");
  const settings = category === "notifications" || category === "assistant" ? category : "general";
  const modeFetcher = useFetcher<{ saved: true } | { error: string }>();
  const savingMode = modeFetcher.state !== "idle";
  const preview = view === "dashboard" || view === "settings" ? draft : null;
  const pendingMode = modeFetcher.formData?.get("appearance");
  const mode = preview?.appearance ?? (pendingMode === "light" || pendingMode === "dark" ? pendingMode : preferences.appearance);
  function changeMode(appearance: Mode) {
    void modeFetcher.submit({ intent: "dashboard-appearance", appearance, revision: String(preferences.revision) },
      { method: "post", preventScrollReset: true });
  }
  function changeWallpaper(wallpaper: Preferences["wallpaper"]) {
    void modeFetcher.submit({ intent: "dashboard-save", wallpaper, theme: preferences.theme,
      appearance: preferences.appearance, layout: JSON.stringify(preferences.layout), revision: String(preferences.revision) },
      { method: "post", preventScrollReset: true });
  }
  const actionError = actionData && "error" in actionData ? actionData : undefined;
  const completed = planning?.tasks.filter((task) => task.completed_at !== null).length ?? 0;
  const day = searchParams.get("day");
  const navigation = useNavigation();
  useEffect(() => { setDraft(null); }, [view]);
  const revalidator = useRevalidator();
  const refresh = useEffectEvent(() => {
    if (document.visibilityState === "visible" && revalidator.state === "idle") {
      void revalidator.revalidate();
    }
  });

  useEffect(() => {
    const refreshVisibleWorkspace = () => refresh();
    const refreshRestoredWorkspace = (event: PageTransitionEvent) => {
      if (event.persisted) refresh();
    };
    document.addEventListener("visibilitychange", refreshVisibleWorkspace);
    window.addEventListener("focus", refreshVisibleWorkspace);
    window.addEventListener("pageshow", refreshRestoredWorkspace);
    const interval = window.setInterval(refreshVisibleWorkspace, 30_000);
    return () => {
      document.removeEventListener("visibilitychange", refreshVisibleWorkspace);
      window.removeEventListener("focus", refreshVisibleWorkspace);
      window.removeEventListener("pageshow", refreshRestoredWorkspace);
      window.clearInterval(interval);
    };
  }, []);

  function selectTask(taskId: string) {
    setSearchParams({ view: "focus", task: taskId }, { preventScrollReset: true, replace: true });
  }


  return (
    <div className="workspace" data-theme={preferences.theme} data-appearance={mode} data-wallpaper={preview?.wallpaper ?? preferences.wallpaper}>
      <meta name="theme-color" media="(max-width: 62rem)" content={mode === "dark" ? "#191919" : "#ffffff"} />
      <meta name="theme-color" media="(width > 62rem)" content={mode === "dark" ? "#101010" : "#f6f5f2"} />
      <a className="skip-link" href="#content">Skip to content</a>
      <div className="workspace-scenery" aria-hidden="true" />
      <div className="shell">
        <Navigation view={view} unread={loaderData.unread} mode={mode} changeMode={changeMode} saving={savingMode} />
        <main id="content" aria-labelledby="workspace-title" tabIndex={-1}>
          {!savingMode && modeFetcher.data && "error" in modeFetcher.data &&
            <div className="mode-error" role="alert">
              {modeFetcher.data.error}
              <button type="button" className="text-button" onClick={() => { modeFetcher.reset(); void revalidator.revalidate(); }}>
                Refresh
              </button>
            </div>}
          {navigation.state !== "idle" && <div className="workspace-loading" role="status">Loading…</div>}
          <header className={dashboard ? "workspace-header dashboard-header" : "workspace-header"}>
            <div>
              <h1 id="workspace-title">{views[view]}</h1>
              {view === "tasks" && planning && <p className="summary">{planning.tasks.length - completed} open · {completed} completed</p>}
              {dashboard && <Link className="header-date" to={"/?view=calendar&day=" + today}>
                <Icon name="calendar" size={16} />{dayFormat.format(new Date(today))}<span className="header-zone">· Manila</span>
              </Link>}
            </div>
            {dashboard && <DashboardMoon dark={mode === "dark"} saving={savingMode}
              toggle={() => changeMode(mode === "dark" ? "light" : "dark")} />}
            {dashboard && <button type="button" disabled={savingMode} className="quiet-button customize"
              aria-label="Customize" onClick={() => setDraft(preferences)}>
              <Icon name="customize" /><span>Customize</span></button>}
            {!dashboard && view !== "calendar" && <Link className="header-date" to={"/?view=calendar&day=" + today}>
              <Icon name="calendar" size={16} />{dayFormat.format(new Date(today))}
            </Link>}
          </header>
          {dashboard && <Dashboard summary={dashboard} layout={preview?.layout ?? preferences.layout} live={focus.sessions[0]} />}
          {preview && <Customize current={preferences} draft={preview} preview={setDraft} close={() => setDraft(null)} />}
          {planning && (view === "tasks" || view === "board" || view === "projects") && (
            <PlanningViews {...planning} view={views[view]} onFocus={selectTask} actionError={actionError} />
          )}
          {calendar && planning && <CalendarView {...calendar} tasks={planning.tasks} today={today} initialDay={isCalendarDate(day) ? day : today} />}
          <div hidden={view !== "focus"}>
            <FocusView sessions={focus.sessions} tasks={view === "focus" ? planning?.tasks ?? [] : []}
              selectedTaskId={searchParams.get("task")} active={view === "focus"} />
          </div>
          {view === "alerts" && alerts && <AlertsView {...alerts} />}
          {view === "settings" && alerts && <div className="workspace-settings">
            <nav aria-label="Settings categories">
              <Link to="/?view=settings" aria-current={settings === "general" ? "page" : undefined}><Icon name="settings" />General</Link>
              <Link to="/?view=settings&section=notifications" aria-current={settings === "notifications" ? "page" : undefined}><Icon name="alerts" />Notifications</Link>
              <Link to="/?view=settings&section=assistant" aria-current={settings === "assistant" ? "page" : undefined}><Icon name="assistant" />Assistant</Link>
            </nav>
            {settings === "general" && <div className="general-settings">
              <section>
                <h2>Personalization</h2>
                <p>These preferences apply across your workspace and sync to your other devices.</p>
                <fieldset disabled={savingMode} aria-busy={savingMode}>
                  <Options label="Appearance" choices={appearances} value={mode} change={changeMode} />
                  <Options label="Wallpaper" choices={wallpapers} value={preferences.wallpaper} change={changeWallpaper} />
                </fieldset>
              </section>
              <section className="layout-settings">
                <div><h2>Dashboard</h2>
                  <p>Choose which widgets appear, their order and their size.</p></div>
                <button type="button" className="quiet-button" disabled={savingMode} onClick={() => setDraft(preferences)}>
                  <Icon name="dashboard" size={17} />Customize dashboard
                </button>
              </section>
            </div>}
            <div hidden={settings !== "notifications"}><AlertsView {...alerts} settingsOnly active={settings === "notifications"} /></div>
            {settings === "assistant" && <AssistantView settings active />}
          </div>}
          {library && <LibraryView key={view} data={library} />}
          {routines && <RoutinesView key={view} data={routines} today={today} />}
          {finances && <FinancesView data={finances} today={today} />}
        </main>
      </div>
      <Pip view={view} legacyLink={searchParams.get("view") === "assistant"} />
    </div>
  );
}
