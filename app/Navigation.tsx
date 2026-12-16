import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Link, useNavigate } from "react-router";
import { appearances, type Preferences } from "./dashboard";
import { Icon } from "./Icon";
import { glideFrom } from "./motion";
import "./navigation.css";

export const views = {
  dashboard: "Dashboard", tasks: "Tasks", board: "Board", projects: "Projects", calendar: "Calendar", focus: "Focus",
  notes: "Notes", bookmarks: "Bookmarks", finances: "Finances", habits: "Habits", journal: "Journal", alerts: "Alerts",
  settings: "Workspace Settings",
} as const;
export type View = keyof typeof views;
type Mode = Preferences["appearance"];
const destinations = (Object.keys(views) as View[]).map(id => ({
  id, label: views[id], to: id === "dashboard" ? "/" : "/?view=" + id,
}));
const sidebarDestinations = destinations.filter(({ id }) => id !== "board");
const dock: View[] = ["dashboard", "tasks", "calendar", "focus"];
const actions = [
  { id: "plus", label: "New note", to: "/?view=notes&note=new" },
  { id: "plus", label: "Save a bookmark", to: "/?view=bookmarks&bookmark=new" },
] as const;
const choices = [...destinations, ...actions];
const otherViews = destinations.filter(item => !dock.includes(item.id));

function JumpMenu({ unread, view }: { unread: number; view: View }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const more = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState("");
  const [index, setIndex] = useState(0);
  const navigate = useNavigate();
  const results = choices.filter(item => item.label.toLowerCase().includes(query.trim().toLowerCase()));

  function open(keyboard: boolean) {
    if (dialog.current?.open) return;
    dialog.current!.classList.toggle("instant", keyboard);
    setQuery("");
    setIndex(0);
    dialog.current!.showModal();
    input.current!.focus();
    dialog.current!.querySelector("#jump-options")!.scrollTop = 0;
  }

  useEffect(() => {
    function shortcut(event: KeyboardEvent) {
      if (!(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== "k" || event.altKey ||
          event.shiftKey || event.defaultPrevented || document.querySelector("dialog[open]")) return;
      event.preventDefault();
      open(true);
    }
    document.addEventListener("keydown", shortcut);
    return () => document.removeEventListener("keydown", shortcut);
  }, []);

  useLayoutEffect(() => {
    if (dialog.current?.open) dialog.current.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: "nearest" });
  }, [index, query]);

  function choose(to: string) {
    dialog.current?.close();
    void navigate(to);
  }

  return <>
    <button className="jump-trigger" type="button" aria-haspopup="dialog" aria-label="Jump to a view"
      aria-keyshortcuts="Control+k Meta+k" title="Jump to a view (Ctrl or ⌘ K)" onClick={e => open(!e.detail)}>
      <Icon name="search" size={17} /><span>Jump to…</span><kbd>Ctrl K</kbd>
    </button>
    <dialog ref={dialog} className="jump-dialog" aria-label="Jump to a view"
      onClick={event => { if (event.target === event.currentTarget) dialog.current?.close(); }}>
      <div className="jump-search">
        <Icon name="search" />
        <input type="text" ref={input} value={query} autoComplete="off" autoCapitalize="none" autoCorrect="off"
          enterKeyHint="go" placeholder="Find a view or action…"
          role="combobox" aria-label="Find a view or action" aria-controls="jump-options" aria-expanded="true"
          aria-autocomplete="list" aria-activedescendant={results.length ? "jump-" + index : undefined}
          onChange={e => { setQuery(e.currentTarget.value); setIndex(0); }}
          onKeyDown={e => {
            if (e.nativeEvent.isComposing || !results.length) return;
            if (e.key === "Enter") { e.preventDefault(); choose(results[index].to); }
            if (e.key === "ArrowDown" || e.key === "ArrowUp") {
              e.preventDefault();
              setIndex((index + (e.key === "ArrowDown" ? 1 : -1) + results.length) % results.length);
            }
          }} />
        <button type="button" className="icon-button" aria-label="Close switcher" onClick={() => dialog.current?.close()}><Icon name="close" /></button>
      </div>
      <div role="listbox" id="jump-options" aria-label="Workspace destinations">
        {results.map(({id, label, to}, i) => <div key={to} id={"jump-" + i} role="option"
          aria-selected={index === i} onClick={() => choose(to)} onMouseMove={() => setIndex(i)}>
          <Icon name={id} size={18} />{label}
          {id === "alerts" && unread > 0 && <span className="workspace-nav-count">{unread}</span>}
          {i === index && <Icon name="enter" size={15} />}
        </div>)}
      </div>
      {!results.length && <p role="status">No matches. Try “Calendar” or “New note”.</p>}
    </dialog>
    <nav className="mobile-dock" aria-label="Quick navigation">
      {dock.map(key => {
        const { id, to, label } = destinations.find(item => item.id === key)!;
        return <Link key={id} to={to} aria-current={view === id ? "page" : undefined}>
          <Icon name={id} />{id === "dashboard" ? "Home" : label}
        </Link>;
      })}
      <button type="button" aria-haspopup="dialog" aria-current={!dock.includes(view) ? "true" : undefined}
        onClick={() => more.current?.showModal()}>
        <Icon name="more" />More{unread > 0 && <span className="workspace-nav-count">{unread}<span className="visually-hidden"> unread</span></span>}
      </button>
    </nav>
    <dialog ref={more} className="more-sheet" aria-labelledby="more-title"
      onClick={event => { if (event.target === event.currentTarget) more.current?.close(); }}>
      <header>
        <h2 id="more-title">More</h2>
        <button type="button" className="icon-button" aria-label="Jump to a view"
          onClick={event => { more.current?.close(); open(!event.detail); }}><Icon name="search" /></button>
        <button type="button" className="icon-button" aria-label="Close menu"
          onClick={() => more.current?.close()}><Icon name="close" /></button>
      </header>
      <nav aria-label="More views">
        {otherViews.map(({id, label, to}) => (
          <Link key={id} to={to} aria-current={view === id ? "page" : undefined} onClick={() => more.current?.close()}>
            <Icon name={id} />{id === "settings" ? "Settings" : label}
            {id === "alerts" && unread > 0 && <span className="workspace-nav-count">{unread}<span className="visually-hidden"> unread</span></span>}
          </Link>
        ))}
        {actions.map(({label, to}) => (
          <Link key={to} to={to} className="more-action" onClick={() => more.current?.close()}>
            <Icon name="plus" />{label}
          </Link>
        ))}
      </nav>
    </dialog>
  </>;
}

export function Navigation({ view, unread, mode, changeMode, saving }: {
  view: View; unread: number; mode: Mode; changeMode: (mode: Mode) => void; saving: boolean;
}) {
  const sidebarView = view === "board" ? "tasks" : view;
  const [compact, setCompact] = useState(false);
  const activeLink = useRef<HTMLAnchorElement>(null);
  const lastLink = useRef<HTMLAnchorElement>(null);
  const previousView = useRef(view);
  const keyboard = useRef(false);
  useEffect(() => {
    const onKey = () => { keyboard.current = true; };
    const onPointer = () => { keyboard.current = false; };
    document.addEventListener("keydown", onKey, true);
    document.addEventListener("pointerdown", onPointer, true);
    return () => {
      document.removeEventListener("keydown", onKey, true);
      document.removeEventListener("pointerdown", onPointer, true);
    };
  }, []);
  useLayoutEffect(() => {
    const from = lastLink.current;
    const to = activeLink.current;
    lastLink.current = to;
    if (!from || !to || from === to || keyboard.current || !matchMedia("(prefers-reduced-motion: no-preference)").matches) return;
    const glide = matchMedia("(width > 62rem)").matches ?
      glideFrom(to.querySelector(".nav-selection")!, from.offsetTop - to.offsetTop) : undefined;
    // Don't remount editors or replay the entrance on a data refresh.
    const reveal = view !== "dashboard" && document.getElementById("content")?.animate(
      [{ opacity: .6 }, { opacity: 1 }],
      { duration: 180, easing: getComputedStyle(to).getPropertyValue("--ease-out") },
    );
    return () => { glide?.cancel(); if (reveal) reveal.cancel(); };
  }, [view]);
  useEffect(() => {
    if (previousView.current !== view && (document.activeElement === document.body ||
        document.activeElement?.closest(".workspace-bar"))) {
      document.getElementById("content")?.focus({ preventScroll: true });
    }
    previousView.current = view;
  }, [view]);
  const unreadCount = unread > 0 && (
    <span className="workspace-nav-count">{unread} <span className="visually-hidden">unread</span></span>
  );

  return <header className="workspace-bar" data-compact={compact}>
    <div className="brand-row">
      <Link className="workspace-brand" to="/" aria-label="Kabinet">
        <img src="/kabinet-pip-64.png" alt="" width={28} height={28} /><span>Kabinet</span>
      </Link>
      <button className="rail-toggle" type="button" aria-controls="workspace-nav" aria-expanded={!compact}
        aria-label={compact ? "Expand sidebar" : "Collapse sidebar"} title={compact ? "Expand sidebar" : "Collapse sidebar"}
        onClick={() => setCompact(!compact)}><Icon name="sidebar" size={18} /></button>
    </div>
    <JumpMenu view={view} unread={unread} />
    <nav className="workspace-nav" aria-label="Workspace views" id="workspace-nav">
      {sidebarDestinations.map(({id, label, to}) => (
        <Link key={id} to={to} ref={sidebarView === id ? activeLink : undefined}
          aria-current={sidebarView === id ? (view === id ? "page" : "location") : undefined} title={compact ? label : undefined}
          aria-label={id === "alerts" && unread ? label + ", " + unread + " unread" : label}
          className={id === "notes" || id === "alerts" ? "nav-group-start" : undefined}>
          {sidebarView === id && <span className="nav-selection" aria-hidden="true" />}
          <Icon name={id} size={18} /><span className="nav-label">{id === "settings" ? "Settings" : label}</span>
          {id === "alerts" && unreadCount}
        </Link>
      ))}
    </nav>
    <div className="mode-switch" role="group" aria-label="Appearance" aria-busy={saving}>
      {(["light", "dark"] as const).map((value) => (
        <button key={value} type="button" aria-label={appearances[value] + " mode"}
          aria-pressed={mode === value} aria-disabled={saving}
          onClick={() => { if (!saving && value !== mode) changeMode(value); }}>
          <Icon name={value} size={17} /><span>{appearances[value]}</span>
        </button>
      ))}
    </div>
  </header>;
}
