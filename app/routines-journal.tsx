import { useCallback, useEffect, useEffectEvent, useRef, useState } from "react";
import type { FormEvent } from "react";
import { Link, useBeforeUnload, useBlocker, useFetcher, useFetchers, useNavigate, useNavigation, useRevalidator, useSearchParams } from "react-router";
import { isCalendarDate } from "./calendar";
import { Icon } from "./Icon";
import { dateTime, fullDate, RoutineError, useRoutineFetcher, type RoutinesData } from "./routines-controls";
import { journalLength, journalPageSize, journalSearchLength, journalSearchWindowLimit, shiftDay, type JournalDays, type JournalSettings } from "./routines";

type JournalData = Extract<RoutinesData, { view: "journal" }>;
type Draft = { body: string; revision: number; generation: number };
type SearchResponse = { saved: true; search: JournalDays } | { error: string };
type SearchRefresh = { kind: "refresh"; remaining: number; days: string[] };
type SearchRequest = { kind: "new" | "more" } | SearchRefresh;

const listDate = new Intl.DateTimeFormat("en-PH", { weekday: "short", month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });

function journalHref(day?: string, before?: string | null) {
  const params = new URLSearchParams({ view: "journal" });
  if (day) params.set("day", day);
  if (before) params.set("before", before);
  return `/?${params}`;
}

function JournalPrompt({ settings }: { settings: JournalSettings }) {
  const { fetcher, busy, error } = useRoutineFetcher();
  const [draft, setDraft] = useState<{ time: string; revision: number }>();
  const [savedTime, setSavedTime] = useState(false);
  const time = draft?.time ?? settings.prompt_time ?? "";
  const stale = draft && draft.revision !== settings.revision;

  useEffect(() => {
    if (!busy && fetcher.data && "saved" in fetcher.data) {
      setDraft(undefined);
      setSavedTime(true);
    }
  }, [busy, fetcher.data]);

  function setTime(time: string) {
    setSavedTime(false);
    setDraft({ time, revision: draft?.revision ?? settings.revision });
  }

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!draft || stale || busy) return;
    void fetcher.submit({ intent: "routine-journal-prompt", prompt_time: time, revision: String(draft.revision) }, { method: "post" });
  }

  return <details className="routine-journal-reminder">
    <summary>Writing reminder <span>{settings.prompt_time ?? "Off"}</span></summary>
    <form onSubmit={save}>
      <label className="routine-field"><span>Time (Manila)</span>
        <input type="time" value={time} disabled={busy} onChange={(event) => setTime(event.currentTarget.value)} />
      </label>
      {stale && !busy && <p className="routine-caption">The saved reminder is {settings.prompt_time ?? "off"}.
        <button className="routine-control routine-quiet" type="button" onClick={() => { setDraft(undefined); setSavedTime(false); }}>Use saved time</button>
      </p>}
      <div className="routine-inline">
        <button className="routine-control" type="submit" disabled={busy || !draft || Boolean(stale) || time === (settings.prompt_time ?? "")}>
          {busy ? "Saving…" : "Save reminder"}
        </button>
        {time && <button className="routine-control routine-quiet" type="button" disabled={busy} onClick={() => setTime("")}>Clear time</button>}
      </div>
      <Link className="routine-control routine-quiet routine-delivery-link" to="/?view=alerts">Reminder delivery settings</Link>
      {savedTime && <p className="routine-caption" role="status">Reminder saved.</p>}
      <RoutineError error={error} />
    </form>
  </details>;
}

function JournalBrowse({ data, extraDrafts }: { data: JournalData; extraDrafts: string[] }) {
  const searcher = useFetcher<SearchResponse>();
  const { state: navigationState } = useNavigation();
  const { state: revalidationState } = useRevalidator();
  const saving = useFetchers().some(({ formMethod, formData }) =>
    formMethod === "POST" && formData?.get("intent") !== "routine-journal-search");
  const [query, setQuery] = useState("");
  const [activeQuery, setActiveQuery] = useState("");
  const [matches, setMatches] = useState<JournalDays>();
  const [error, setError] = useState<string>();
  const depth = useRef(journalPageSize);
  const searchedData = useRef<JournalData>(null);
  const pending = useRef<{ request: SearchRequest; previousResponse: SearchResponse | undefined }>(null);
  const continuation = useRef<SearchRefresh>(null);
  const busy = searcher.state !== "idle";
  const workspaceBusy = navigationState !== "idle" || revalidationState !== "idle" || saving;

  function submitSearch(term: string, before: string | undefined, request: SearchRequest) {
    pending.current = { request, previousResponse: searcher.data };
    setError(undefined);
    const fields: Record<string, string> = { intent: "routine-journal-search", query: term, before: before ?? "" };
    if (request.kind === "refresh") fields.limit = String(Math.min(request.remaining, journalSearchWindowLimit));
    void searcher.submit(fields, { method: "post" });
  }

  const syncSearch = useEffectEvent(() => {
    if (busy || !activeQuery) return;
    const result = searcher.data;
    if (pending.current) {
      if (!result || result === pending.current.previousResponse) return;
      const { request } = pending.current;
      pending.current = null;

      if ("error" in result) setError(result.error);
      else if (request.kind === "refresh") {
        const { search } = result;
        const days = [...request.days, ...search.days];
        const remaining = request.remaining - search.days.length;
        if (search.more && remaining > 0) continuation.current = { kind: "refresh", remaining, days };
        else setMatches({ days, more: search.more });
      } else if (request.kind === "more") {
        depth.current += journalPageSize;
        setMatches((previous) => ({ days: [...(previous?.days ?? []), ...result.search.days], more: result.search.more }));
      } else setMatches(result.search);
    }

    if (workspaceBusy) return;
    // The workspace loader runs on sync and after saves. Search POSTs skip loader revalidation.
    if (!continuation.current && searchedData.current !== data) {
      searchedData.current = data;
      continuation.current = { kind: "refresh", remaining: depth.current, days: [] };
    }
    const next = continuation.current;
    if (next) {
      continuation.current = null;
      submitSearch(activeQuery, next.days.at(-1), next);
    }
  });

  useEffect(() => { syncSearch(); }, [busy, data, searcher.data, workspaceBusy]);

  function search(before?: string) {
    if (busy || workspaceBusy || pending.current) return;
    const term = before ? activeQuery : query.trim();
    if (!term) return;
    if (before) {
      submitSearch(term, before, { kind: "more" });
      return;
    }
    searchedData.current = data;
    depth.current = journalPageSize;
    continuation.current = null;
    setActiveQuery(term);
    setMatches(undefined);
    submitSearch(term, undefined, { kind: "new" });
  }

  function clearSearch() {
    pending.current = null;
    continuation.current = null;
    searchedData.current = null;
    searcher.reset();
    setActiveQuery("");
    setQuery("");
    setMatches(undefined);
    setError(undefined);
  }

  const searching = Boolean(activeQuery);
  const entries = searching ? matches : data.browse;
  const cursor = entries?.days.at(-1);
  return <aside className="task-panel routine-journal-browse" aria-labelledby="routine-browse-heading">
    <div className="routine-heading"><h2 id="routine-browse-heading">Browse entries</h2></div>
    <form className="routine-search" role="search" aria-label="Search journal" onSubmit={(event) => { event.preventDefault(); search(); }}>
      <label className="visually-hidden" htmlFor="routine-journal-search">Search journal</label>
      <div className="routine-search-input">
        <Icon name="search" size={17} />
        <input id="routine-journal-search" type="search" value={query} onChange={(event) => setQuery(event.currentTarget.value)}
          maxLength={journalSearchLength} placeholder="Search entries" autoComplete="off" spellCheck={false} required />
      </div>
      <button className="routine-control" type="submit" disabled={busy || workspaceBusy || !query.trim()}>Search</button>
    </form>
    {searching && <div className="routine-search-status">
      <span role="status">{busy ? "Searching…" : "Search results"}</span>
      <button className="routine-control routine-quiet" type="button" onClick={clearSearch}>Clear search</button>
    </div>}
    <RoutineError error={error} />
    {entries?.days.length ? <ul className="routine-entry-list">
      {entries.days.map((day) => <li key={day}><Link className="routine-control" to={journalHref(day, data.before)}
        aria-current={data.day === day ? "date" : undefined} preventScrollReset><time dateTime={day}>{listDate.format(dateTime(day))}</time></Link></li>)}
    </ul> : !busy && !error && <p className="routine-empty">{searching ? "No entries match your search." : data.before ? "There are no earlier entries." : "Saved entries will appear here."}</p>}
    <div className="routine-inline">
      {entries?.more && cursor && (searching ? <button className="routine-control" type="button" disabled={busy || workspaceBusy}
        onClick={() => search(cursor)}>More results</button>
        : <Link className="routine-control" to={journalHref(data.day, cursor)} preventScrollReset>Older entries</Link>)}
      {!searching && data.before && <Link className="routine-control routine-quiet" to={journalHref(data.day)} preventScrollReset>Recent entries</Link>}
    </div>
    {extraDrafts.length > 0 && <section className="routine-draft-list" aria-label="Open drafts">
      <h3>Open drafts</h3>
      <ul className="routine-entry-list">
        {extraDrafts.map((day) => <li key={day}><Link className="routine-control" to={journalHref(day, data.before)} preventScrollReset>
          <time dateTime={day}>{listDate.format(dateTime(day))}</time>
        </Link></li>)}
      </ul>
    </section>}
    <JournalPrompt settings={data.settings} />
  </aside>;
}

export function JournalView({ data, today }: { data: JournalData; today: string }) {
  const { day, entry, before } = data;
  const { fetcher, busy, error } = useRoutineFetcher();
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const [focused, setFocused] = useState(false);
  const [feedback, setFeedback] = useState<{ day: string; error: string | null }>();
  const pending = useRef<{ day: string; body: string }>(null);
  const focusedOnce = useRef(false);
  const focusDialog = useRef<HTMLDialogElement>(null);
  const focusButton = useRef<HTMLButtonElement>(null);
  const paper = useRef<HTMLTextAreaElement>(null);
  const selection = useRef<{ start: number; end: number }>(null);
  const navigate = useNavigate();
  const navigation = useNavigation();
  const [params] = useSearchParams();
  const draft = drafts[day];
  const body = draft?.body ?? entry?.body ?? "";
  const stale = Boolean(draft && (draft.revision !== (entry?.revision ?? 0) || draft.generation !== data.generation));
  const previous = shiftDay(day, -1);
  const next = day < today ? shiftDay(day, 1) : null;
  const dirtyDays = Object.keys(drafts).sort().reverse();
  const hasDrafts = dirtyDays.length > 0;
  const keepWriting = useRef<HTMLButtonElement>(null);
  const wordCount = body.trim() ? body.trim().split(/\s+/).length : 0;

  const blocker = useBlocker(({ currentLocation, nextLocation }) => hasDrafts &&
    (currentLocation.pathname !== nextLocation.pathname || new URLSearchParams(nextLocation.search).get("view") !== "journal"));
  useBeforeUnload(useCallback((event) => {
    if (!hasDrafts) return;
    event.preventDefault();
    event.returnValue = "";
  }, [hasDrafts]));
  useEffect(() => {
    if (blocker.state === "blocked") keepWriting.current?.focus();
  }, [blocker.state]);

  useEffect(() => {
    if (focused && focusDialog.current) {
      focusDialog.current.showModal();
      paper.current?.focus();
      focusedOnce.current = true;
    } else if (focusedOnce.current) {
      focusButton.current?.focus();
    }
    if (selection.current) paper.current?.setSelectionRange(selection.current.start, selection.current.end);
  }, [focused]);

  useEffect(() => {
    const request = pending.current;
    if (busy || !request || !fetcher.data) return;
    pending.current = null;
    setFeedback({ day: request.day, error });
    if ("saved" in fetcher.data && (day !== request.day || entry?.body === request.body)) {
      setDrafts((previousDrafts) => {
        const nextDrafts = { ...previousDrafts };
        if (nextDrafts[request.day]?.body === request.body) delete nextDrafts[request.day];
        return nextDrafts;
      });
    }
  }, [busy, day, entry?.body, error, fetcher.data]);

  function discardDraft() {
    setDrafts((previousDrafts) => {
      const nextDrafts = { ...previousDrafts };
      delete nextDrafts[day];
      return nextDrafts;
    });
    setFeedback(undefined);
  }

  function changeBody(nextBody: string) {
    setFeedback(undefined);
    if (nextBody === (entry?.body ?? "")) { discardDraft(); return; }
    setDrafts((previousDrafts) => ({
      ...previousDrafts,
      [day]: { body: nextBody, revision: previousDrafts[day]?.revision ?? entry?.revision ?? 0,
        generation: previousDrafts[day]?.generation ?? data.generation },
    }));
    if (params.get("day") !== day && navigation.state === "idle") {
      void navigate(journalHref(day, before), { replace: true, preventScrollReset: true });
    }
  }

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!draft || stale || busy || !body.trim()) return;
    setFeedback(undefined);
    pending.current = { day, body };
    void fetcher.submit({ intent: "routine-journal-save", day, body, revision: String(draft.revision),
      generation: String(draft.generation) }, { method: "post" });
  }

  function toggleFocus() {
    if (paper.current) selection.current = { start: paper.current.selectionStart, end: paper.current.selectionEnd };
    setFocused(!focused);
  }

  function goToDate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const date = new FormData(event.currentTarget).get("day");
    if (isCalendarDate(date) && date <= today && date !== day) void navigate(journalHref(date, before), { preventScrollReset: true });
  }

  const editor = <>
    <div className="routine-heading routine-journal-heading">
      <div>
        {day === today && <p>Today</p>}
        <h2 id="routine-entry-heading"><time dateTime={day}>{fullDate.format(dateTime(day))}</time></h2>
      </div>
      <button ref={focusButton} className="routine-control" type="button" onClick={toggleFocus}>
        <Icon name={focused ? "close" : "focus"} size={16} />{focused ? "Exit focus" : "Focus mode"}
      </button>
    </div>
    {!focused && <div className="routine-journal-date" role="group" aria-label="Entry date">
      {previous ? <Link className="routine-control routine-arrow" to={journalHref(previous, before)} aria-label="Previous day" preventScrollReset>‹</Link>
        : <button className="routine-control routine-arrow" type="button" aria-label="Previous day" disabled>‹</button>}
      {next ? <Link className="routine-control routine-arrow" to={journalHref(next, before)} aria-label="Next day" preventScrollReset>›</Link>
        : <button className="routine-control routine-arrow" type="button" aria-label="Next day" disabled>›</button>}
      <form key={day} className="routine-date-picker" onSubmit={goToDate}>
        <label className="routine-field">
          <span className="visually-hidden">Go to date</span>
          <input type="date" name="day" defaultValue={day} min="0001-01-01" max={today} required />
        </label>
        <button className="routine-control" type="submit">Go</button>
      </form>
      {day !== today && <Link className="routine-control routine-quiet" to={journalHref(today, before)} preventScrollReset>Today</Link>}
    </div>}
    <form className="routine-paper" onSubmit={save} aria-busy={busy}>
      <label className="visually-hidden" htmlFor="routine-entry-body">Journal entry</label>
      <textarea ref={paper} id="routine-entry-body" value={body} onChange={(event) => changeBody(event.currentTarget.value)}
        placeholder="Start writing…" maxLength={journalLength} readOnly={busy} autoComplete="off" spellCheck={false} />
      <div className="routine-editor-footer">
        <div className="routine-writing-status">
          <p className="routine-caption">{wordCount} {wordCount === 1 ? "word" : "words"}</p>
          <span className="routine-save-status" data-draft={Boolean(draft) || undefined} role="status">
            {draft ? "Unsaved draft" : entry ? "Saved" : ""}
          </span>
        </div>
        {draft && !stale && <button className="routine-control routine-quiet" type="button" disabled={busy}
          onClick={discardDraft}>Discard draft</button>}
        <button className="add-button" type="submit" disabled={busy || stale || !draft || !body.trim()}>{busy ? "Saving…" : "Save entry"}</button>
      </div>
      {feedback?.day === day && !busy && <RoutineError error={feedback.error} />}
      {stale && draft && !busy && <div className="routine-conflict" role="region" aria-label="Newer saved entry">
        <p>{entry ? "A newer version is saved." : "This entry was deleted."} Review it before saving your draft.</p>
        <details><summary>Review saved entry</summary><p className="routine-saved-text">{entry?.body || "This entry is empty."}</p></details>
        <div className="routine-inline">
          <button className="routine-control" type="button" onClick={discardDraft}>Use saved entry</button>
          <button className="routine-control" type="button" onClick={() => {
            setDrafts((previousDrafts) => ({ ...previousDrafts, [day]: { body, revision: entry?.revision ?? 0, generation: data.generation } }));
            setFeedback(undefined);
          }}>Keep my draft</button>
        </div>
      </div>}
    </form>
    {blocker.state === "blocked" && <div className="routine-conflict" role="alert">
      <p>Leave the journal and discard your unsaved drafts?</p>
      <div className="routine-inline">
        <button ref={keepWriting} className="routine-control" type="button" onClick={blocker.reset}>Keep writing</button>
        <button className="routine-control routine-danger" type="button" onClick={blocker.proceed}>Discard drafts and leave</button>
      </div>
    </div>}
  </>;

  return <div className="routine-layout routine-journal-layout">
    {focused ? <dialog className="routine-writing-dialog" ref={focusDialog} aria-labelledby="routine-entry-heading"
      onCancel={(event) => { event.preventDefault(); toggleFocus(); }}>{editor}</dialog>
      : <section className="task-panel routine-journal-entry" aria-labelledby="routine-entry-heading">{editor}</section>}
    <JournalBrowse data={data} extraDrafts={dirtyDays.filter((draftDay) => draftDay !== day)} />
  </div>;
}
