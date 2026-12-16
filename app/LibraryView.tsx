import { useEffect, useEffectEvent, useId, useRef, useState, type FormEvent } from "react";
import { Link, useFetcher, useNavigate } from "react-router";
import { Icon } from "./Icon";
import { LibraryFolderManager, LibraryRecordEditor, type LibraryOperation } from "./library-editors";
import type { loadLibrary } from "./library.server";
import { libraryLimits, safeWebUrl, type LibraryActionResult, type LibraryFilters, type LibraryListItem } from "./library";
import "./library.css";

type LibraryData = Awaited<ReturnType<typeof loadLibrary>>;

const noteDate = new Intl.DateTimeFormat("en-PH", { dateStyle: "medium", timeZone: "Asia/Manila" });

function libraryHref(filters: LibraryFilters, selection: string) {
  const params = new URLSearchParams({ view: filters.kind === "note" ? "notes" : "bookmarks" });
  if (filters.folder) params.set("folder", filters.folder);
  if (filters.tag) params.set("tag", filters.tag);
  if (filters.page > 1) params.set("page", String(filters.page));
  if (selection) params.set(filters.kind, selection);
  return `/?${params}`;
}

function LibraryEntryRow({ item, selected, editHref, folder, onTag }: {
  item: LibraryListItem;
  selected: boolean;
  editHref: string;
  folder?: string;
  onTag: (tag: string) => void;
}) {
  if (item.kind === "note") {
    return (
      <li>
        <Link className="library-note-row" to={editHref} aria-current={selected ? "true" : undefined} preventScrollReset>
          <Icon name="notes" size={18} />
          <span className="library-note-copy">
            <span className="library-item-title">{item.title}</span>
            {item.excerpt.trim() && <span className="library-item-detail">{item.excerpt.trim()}</span>}
            <span className="library-note-meta">
              {folder && <span>{folder}</span>}
              <time dateTime={new Date(item.updated_at).toISOString()}>{noteDate.format(item.updated_at)}</time>
            </span>
          </span>
        </Link>
      </li>
    );
  }

  const href = safeWebUrl(item.url);
  return (
    <li className="library-bookmark-row" data-selected={selected || undefined}>
      <div className="library-bookmark-heading">
        <span className="library-site-icon"><Icon name="bookmarks" size={18} /></span>
        <div className="library-bookmark-address">
          {href ? (
            <a className="library-item-title library-bookmark-link" href={href} target="_blank" rel="noopener noreferrer">
              {item.title} <Icon name="external" size={15} /><span className="visually-hidden"> (opens in a new tab)</span>
            </a>
          ) : <span className="library-item-title">{item.title}</span>}
          <span className="library-item-detail">{href ? new URL(href).host : "Link unavailable"}{folder ? ` · ${folder}` : ""}</span>
        </div>
        <Link to={editHref} className="library-button library-compact-button" aria-current={selected ? "true" : undefined}
          aria-label={`Edit ${item.title}`} preventScrollReset><Icon name="edit" size={15} />Edit</Link>
      </div>
      {item.description && <p className="library-bookmark-description">{item.description}</p>}
      {item.tags.length > 0 && <ul className="library-tags" aria-label="Tags">{item.tags.map((tag) => (
        <li key={tag}><button type="button" className="library-tag" onClick={() => onTag(tag)} aria-label={`Filter by ${tag}`}>{tag}</button></li>
      ))}</ul>}
    </li>
  );
}

function useLibrarySearch(data: LibraryData) {
  const fetcher = useFetcher<LibraryActionResult>();
  const [input, setInput] = useState("");
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(1);
  const [retry, setRetry] = useState(0);
  const submit = useEffectEvent(() => {
    if (!query) return;
    const { kind, folder, tag } = data.filters;
    void fetcher.submit({ intent: "library-search", kind, folder, tag, page: String(page), query }, { method: "post" });
  });

  // The workspace polls while visible. Reissue the private POST when its latest loader snapshot arrives.
  useEffect(() => submit(), [data, query, page, retry]);

  const result = fetcher.data;
  const search = result && "saved" in result ? result.search : undefined;
  const matches = search?.kind === data.filters.kind && search.folder === data.filters.folder
    && search.tag === data.filters.tag && search.query === query && search.page === page;
  const busy = Boolean(query) && fetcher.state !== "idle";
  const error = query && !busy && result && "error" in result ? result.error : undefined;
  return {
    input,
    setInput,
    query,
    page,
    setPage,
    busy,
    error,
    index: query ? (matches ? search : undefined) : data.index,
    retry: () => setRetry((count) => count + 1),
    search(event: FormEvent<HTMLFormElement>) {
      event.preventDefault();
      setQuery(input.trim());
      setPage(1);
      setRetry((count) => count + 1);
    },
    clear() {
      setQuery("");
      setInput("");
      setPage(1);
    },
  };
}

function LibraryContent({ data }: { data: LibraryData }) {
  const { filters, selection, folders, tags, record } = data;
  const { kind } = filters;
  const label = kind === "note" ? "Notes" : "Bookmarks";
  const foldersById = new Map(folders.map((folder) => [folder.id, folder.name]));
  const navigate = useNavigate();
  const search = useLibrarySearch(data);
  const [manageFolders, setManageFolders] = useState(false);
  const [status, setStatus] = useState("");
  const resultsHeading = useRef<HTMLHeadingElement>(null);
  const previousSelection = useRef(selection);
  const resultsId = useId();
  const items = search.index?.items ?? [];
  const page = search.query ? search.page : filters.page;
  const filtered = Boolean(filters.folder || filters.tag || search.query);
  const isSelected = Boolean(selection);
  const defaultFolder = foldersById.has(filters.folder) ? filters.folder : "";

  useEffect(() => {
    if (previousSelection.current && !selection) resultsHeading.current?.focus();
    previousSelection.current = selection;
  }, [selection]);

  function changeFilters(changes: Partial<LibraryFilters>) {
    search.setPage(1);
    void navigate(libraryHref({ ...filters, page: 1, ...changes }, selection), { preventScrollReset: true });
  }

  function setPage(next: number) {
    if (search.query) search.setPage(next);
    else void navigate(libraryHref({ ...filters, page: next }, selection), { preventScrollReset: true });
  }

  function finishRecord(operation: LibraryOperation, id?: string) {
    setStatus(operation === "delete" ? `${label.slice(0, -1)} deleted.` : `${label.slice(0, -1)} saved.`);
    if (operation === "delete" || operation === "create") {
      void navigate(libraryHref(filters, operation === "create" ? id ?? "" : ""), {
        preventScrollReset: true,
        replace: true,
      });
    }
  }

  return (
    <div className={`library library-${kind}${isSelected ? " library-has-selection" : ""}`}>
      <div className="library-layout">
        <section className="task-panel library-index" aria-labelledby={resultsId}>
          <header className="library-panel-header library-index-header">
            <h2 id={resultsId} ref={resultsHeading} tabIndex={-1}>{filtered ? "Matches" : `All ${label.toLowerCase()}`}</h2>
            <Link className="add-button library-add-link" to={libraryHref(filters, "new")} preventScrollReset>
              <Icon name="plus" size={17} />New {kind}
            </Link>
          </header>
          <form method="post" role="search" className="library-search" onSubmit={search.search} aria-label={`Search ${label.toLowerCase()}`}>
            <label className="visually-hidden" htmlFor={`${resultsId}-query`}>Search {label.toLowerCase()}</label>
            <div className="library-search-input">
              <Icon name="search" size={17} />
              <input id={`${resultsId}-query`} type="search" value={search.input} maxLength={libraryLimits.search}
                onChange={(event) => {
                  setStatus("");
                  search.setInput(event.currentTarget.value);
                }} placeholder={`Search ${label.toLowerCase()}…`} />
            </div>
            <button className="library-button library-search-button" type="submit">Search</button>
          </form>
          <div className="library-filters">
            <label className="library-field">
              <span>Folder</span>
              <select value={filters.folder} onChange={(event) => changeFilters({ folder: event.currentTarget.value })}>
                <option value="">All folders</option>
                <option value="unfiled">Unfiled</option>
                {folders.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
                {filters.folder && filters.folder !== "unfiled" && !foldersById.has(filters.folder) && (
                  <option value={filters.folder}>Unavailable folder</option>
                )}
              </select>
            </label>
            {kind === "bookmark" && (
              <label className="library-field">
                <span>Tag</span>
                <select value={filters.tag} onChange={(event) => changeFilters({ tag: event.currentTarget.value })}>
                  <option value="">All tags</option>
                  {tags.map((tag) => <option key={tag} value={tag}>{tag}</option>)}
                  {filters.tag && !tags.includes(filters.tag) && <option value={filters.tag}>{filters.tag}</option>}
                </select>
              </label>
            )}
            <button type="button" className="library-button library-manage-folders" onClick={() => setManageFolders(true)}>
              <Icon name="projects" size={16} />Manage folders
            </button>
          </div>
          {search.query && <div className="library-search-status">
            <p>Search for <strong>{search.query}</strong></p>
            <button className="library-button" type="button" onClick={() => {
              search.clear();
              resultsHeading.current?.focus();
            }}>Clear search</button>
          </div>}
          <div className="library-results" aria-busy={search.busy}>
            {search.error ? (
              <div className="library-empty">
                <p className="error" role="alert">{search.error}</p>
                <button type="button" className="library-button" onClick={search.retry}>Retry search</button>
              </div>
            ) : items.length ? (
              <ul className="library-list">
                {items.map((item) => (
                  <LibraryEntryRow key={item.id} item={item} selected={item.id === selection} editHref={libraryHref(filters, item.id)}
                    folder={item.folder_id ? foldersById.get(item.folder_id) : undefined} onTag={(tag) => changeFilters({ tag })} />
                ))}
              </ul>
            ) : search.index ? (
              <div className="library-empty">
                <span className="library-site-icon"><Icon name={filtered ? "search" : kind === "note" ? "notes" : "bookmarks"} size={22} /></span>
                <p>{filtered ? `No ${label.toLowerCase()} match.` : `No ${label.toLowerCase()} yet.`}</p>
                {filtered ? <button type="button" className="library-button" onClick={() => {
                  search.clear();
                  changeFilters({ folder: "", tag: "" });
                }}>Clear filters</button> : page === 1 && (
                  <Link to={libraryHref(filters, "new")} preventScrollReset className="library-text-link">{kind === "note" ? "Write your first note" : "Save your first bookmark"}</Link>
                )}
              </div>
            ) : <p className="library-empty" role="status">Searching…</p>}
          </div>
          {!search.error && (page > 1 || search.index?.hasMore) && (
            <div className="library-pagination" aria-label={`${label} pages`}>
              <button type="button" className="library-button" disabled={page === 1 || search.busy} onClick={() => setPage(page - 1)}>Previous</button>
              <span>Page {page}</span>
              <button type="button" className="library-button" disabled={!search.index?.hasMore || search.busy} onClick={() => setPage(page + 1)}>Next</button>
            </div>
          )}
        </section>
        {isSelected ? (
          <LibraryRecordEditor key={selection} kind={kind} record={record} selection={selection}
            folders={folders} defaultFolder={defaultFolder} closeHref={libraryHref(filters, "")} onSaved={finishRecord} />
        ) : kind === "note" && (
          <section className="task-panel library-reader-empty" aria-label="Note editor">
            <div className="library-paper"><Icon name="notes" size={30} /></div>
            <h2>Note editor</h2>
            <p>Open a note to read or edit it here.</p>
          </section>
        )}
      </div>
      <p className="library-feedback" role="status">{status}</p>
      {manageFolders && (
        <LibraryFolderManager kind={kind} folders={folders} initial={defaultFolder || "new"}
          onClose={() => setManageFolders(false)} onSaved={(operation, id) => {
            setStatus(operation === "delete" ? "Folder deleted. Entries moved to Unfiled." : "Folder saved.");
            if (operation === "delete" && id === filters.folder) changeFilters({ folder: "" });
          }} />
      )}
    </div>
  );
}

export function LibraryView({ data }: { data: LibraryData }) {
  return <LibraryContent key={data.filters.kind} data={data} />;
}
