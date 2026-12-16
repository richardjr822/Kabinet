import { useEffect, useId, useLayoutEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { Link, useBeforeUnload, useBlocker, useFetcher, useRevalidator } from "react-router";
import { Icon } from "./Icon";
import { LibraryMarkdown } from "./library-markdown";
import { libraryLimits, safeWebUrl, type LibraryActionResult, type LibraryFolder, type LibraryKind, type LibraryRecord } from "./library";

export type LibraryOperation = "create" | "edit" | "delete";

function useLibraryWrite(onSaved: (operation: LibraryOperation, id?: string) => void) {
  const fetcher = useFetcher<LibraryActionResult>();
  const revalidator = useRevalidator();
  const submission = useRef<{ operation: LibraryOperation; prior?: LibraryActionResult }>(null);
  const [dismissed, setDismissed] = useState<LibraryActionResult>();
  const busy = fetcher.state !== "idle";
  const result = fetcher.data;

  useEffect(() => {
    const request = submission.current;
    if (busy || !request || !result || request.prior === result) return;
    submission.current = null;
    if ("saved" in result) onSaved(request.operation, result.id);
    else if (result.conflict) void revalidator.revalidate();
  }, [busy, result, onSaved, revalidator]);

  return {
    busy,
    error: !busy && result && result !== dismissed && "error" in result ? result.error : undefined,
    dismiss: () => setDismissed(result),
    submit(operation: LibraryOperation, form: FormData) {
      if (busy || submission.current) return;
      submission.current = { operation, prior: result };
      void fetcher.submit(form, { method: "post" });
    },
  };
}

function LibraryDialog({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const element = useRef<HTMLDialogElement>(null);
  const heading = useId();
  useLayoutEffect(() => {
    const dialog = element.current;
    dialog?.showModal();
    // Close while the dialog is still connected so the browser restores its opener.
    return () => dialog?.close();
  }, []);
  return (
    <dialog ref={element} className="library-dialog" aria-labelledby={heading} onCancel={(event) => {
      event.preventDefault();
      onClose();
    }}>
      <h2 id={heading}>{title}</h2>
      {children}
    </dialog>
  );
}

type DraftFields = { title: string; folder_id: string; body: string; url: string; description: string; tags: string };

function fieldsFor(record: LibraryRecord | null, defaultFolder: string): DraftFields {
  return {
    title: record?.title ?? "",
    folder_id: record ? record.folder_id ?? "" : defaultFolder,
    body: record?.kind === "note" ? record.body : "",
    url: record?.kind === "bookmark" ? record.url : "",
    description: record?.kind === "bookmark" ? record.description : "",
    tags: record?.kind === "bookmark" ? record.tags.join(", ") : "",
  };
}

export function LibraryRecordEditor({ kind, selection, record, folders, defaultFolder, closeHref, onSaved }: {
  kind: LibraryKind;
  selection: string;
  record: LibraryRecord | null;
  folders: LibraryFolder[];
  defaultFolder: string;
  closeHref: string;
  onSaved: (operation: LibraryOperation, id?: string) => void;
}) {
  const [draft, setDraft] = useState<{ fields: DraftFields; base: LibraryRecord | null } | null>(null);
  const [preview, setPreview] = useState(false);
  const [deleting, setDeleting] = useState<LibraryRecord | null>(null);
  const leaving = useRef(false);
  const createId = useRef<string>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const headingId = useId();
  const previewId = useId();
  const bodyId = useId();

  const mutation = useLibraryWrite((operation, id) => {
    leaving.current = true;
    setDraft(null);
    setDeleting(null);
    onSaved(operation, id);
  });
  const blocker = useBlocker(({ currentLocation, nextLocation }) => {
    if (!draft || leaving.current) return false;
    const current = new URLSearchParams(currentLocation.search);
    const next = new URLSearchParams(nextLocation.search);
    return currentLocation.pathname !== nextLocation.pathname || current.get("view") !== next.get("view")
      || current.get(kind) !== next.get(kind);
  });
  useBeforeUnload((event) => {
    if (!draft || leaving.current) return;
    event.preventDefault();
    event.returnValue = "";
  });

  useEffect(() => {
    heading.current?.focus();
  }, []);

  const fields = draft?.fields ?? fieldsFor(record, defaultFolder);
  const changed = Boolean(record && draft?.base && record.revision !== draft.base.revision);
  const removed = selection !== "new" && !record;
  const creating = selection === "new" || removed;
  const folderMissing = Boolean(fields.folder_id && !folders.some(({ id }) => id === fields.folder_id));
  const href = record?.kind === "bookmark" ? safeWebUrl(record.url) : undefined;
  const busy = mutation.busy;
  const editTitle = creating ? `New ${kind}` : `Edit ${kind}`;

  function update(field: keyof DraftFields, value: string) {
    leaving.current = false;
    setDraft({ fields: { ...fields, [field]: value }, base: draft?.base ?? record });
    mutation.dismiss();
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || changed || folderMissing || deleting || (removed && !draft)) return;
    const operation = creating ? "create" : "edit";
    const form = new FormData(event.currentTarget);
    form.set("intent", `library-${kind}-${operation}`);
    if (creating) {
      createId.current ??= crypto.randomUUID();
      form.set("id", createId.current);
    } else {
      form.set("id", selection);
      form.set("revision", String(draft?.base?.revision ?? record?.revision));
    }
    mutation.submit(operation, form);
  }

  function remove() {
    if (!deleting || deleting.revision !== record?.revision) return;
    const form = new FormData();
    form.set("id", deleting.id);
    form.set("revision", String(deleting.revision));
    form.set("intent", `library-${kind}-delete`);
    mutation.submit("delete", form);
  }

  function resetDraft() {
    setDraft(null);
    setDeleting(null);
    mutation.dismiss();
  }

  return (
    <section className="task-panel library-editor" aria-labelledby={headingId}>
      <header className="library-panel-header">
        <h2 ref={heading} id={headingId} tabIndex={-1}>{removed && !draft ? `Missing ${kind}` : editTitle}</h2>
        <Link to={closeHref} preventScrollReset className="library-button">Close</Link>
      </header>
      {removed && !draft ? <p className="library-muted">This {kind} is no longer available.</p> : (
        <form method="post" className="library-record-form" onSubmit={submit}>
          <fieldset disabled={busy} aria-busy={busy}>
            <div className="library-editor-fields">
              <label className="library-field library-field-title">
                <span>Title</span>
                <input name="title" value={fields.title} onChange={(event) => update("title", event.currentTarget.value)}
                  placeholder={kind === "note" ? "Untitled note" : "Example site"} maxLength={libraryLimits.title} required />
              </label>
              <label className="library-field">
                <span>Folder</span>
                <select name="folder_id" value={fields.folder_id} onChange={(event) => update("folder_id", event.currentTarget.value)}>
                  <option value="">Unfiled</option>
                  {folders.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
                  {folderMissing && <option value={fields.folder_id}>Unavailable folder</option>}
                </select>
              </label>
            </div>
            {kind === "note" ? (
              <div className="library-writing">
                <div className="library-writing-header">
                  <label htmlFor={bodyId} className="library-label">Markdown</label>
                  <div className="library-segment" aria-label="Editor mode" role="group">
                    <button type="button" aria-pressed={!preview} aria-controls={bodyId} onClick={() => setPreview(false)}>Write</button>
                    <button type="button" aria-pressed={preview} aria-controls={previewId} onClick={() => setPreview(true)}>Preview</button>
                  </div>
                </div>
                <textarea id={bodyId} name="body" className="library-note-body" value={fields.body} hidden={preview}
                  onChange={(event) => update("body", event.currentTarget.value)} maxLength={libraryLimits.note}
                  placeholder="Start writing…" spellCheck />
                <div id={previewId} hidden={!preview}>
                  {preview && <LibraryMarkdown body={fields.body} />}
                </div>
                <details className="library-markdown-help">
                  <summary>Markdown formatting</summary>
                  <p>Use <code>#</code> for headings, <code>**bold**</code> for emphasis, and <code>-</code> for lists. Quote with <code>&gt;</code> and wrap code in backticks. To link to a site, use <code>[label](https://example.com)</code>.</p>
                </details>
              </div>
            ) : (
              <div className="library-bookmark-fields">
                <label className="library-field">
                  <span>Web address</span>
                  <input name="url" type="url" value={fields.url} onChange={(event) => update("url", event.currentTarget.value)}
                    placeholder="https://" maxLength={libraryLimits.url} required />
                </label>
                <label className="library-field">
                  <span>Tags <small>Comma separated</small></span>
                  <input name="tags" value={fields.tags} onChange={(event) => update("tags", event.currentTarget.value)}
                    placeholder="Reading, reference" maxLength={(libraryLimits.tag + 2) * libraryLimits.tags} />
                </label>
                <label className="library-field">
                  <span>Description <small>Optional</small></span>
                  <textarea name="description" value={fields.description} onChange={(event) => update("description", event.currentTarget.value)}
                    rows={3} maxLength={libraryLimits.description} />
                </label>
              </div>
            )}
            {mutation.error && <p className="error" role="alert">{mutation.error}</p>}
            {folderMissing && <p className="error" role="alert">Choose an available folder or move this {kind} to Unfiled.</p>}
            {changed && record && (
              <div className="library-notice">
                <p role="status">This {kind} changed on another device. Your draft is still here.</p>
                <details>
                  <summary>See saved version</summary>
                  <p><strong>{record.title}</strong> · {folders.find(({ id }) => id === record.folder_id)?.name ?? "Unfiled"}</p>
                  {record.kind === "note" ? <pre>{record.body}</pre> : (
                    <><p>{record.url}</p><p>{record.description}</p><p>{record.tags.join(", ")}</p></>
                  )}
                </details>
                <div className="library-actions">
                  <button type="button" className="library-button" onClick={resetDraft}>Load saved version</button>
                  <button type="button" className="library-button" onClick={() => {
                    setDraft({ base: record, fields });
                    setDeleting(null);
                    mutation.dismiss();
                  }}>Keep editing my draft</button>
                </div>
              </div>
            )}
            {removed && draft && <p className="library-notice" role="status">This {kind} was deleted. Save your draft as a new {kind} to keep it.</p>}
            {deleting && (
              <div className="library-notice" role="group" aria-label={`Confirm deletion of ${kind}`}>
                <p>{deleting.revision === record?.revision ? `Delete “${deleting.title}”?` : "This item changed. Cancel and review it before deleting."}</p>
                <div className="library-actions">
                  <button type="button" className="library-button" onClick={() => setDeleting(null)}>Cancel</button>
                  <button type="button" className="library-button library-danger" onClick={remove}
                    disabled={deleting.revision !== record?.revision}>Delete {kind}</button>
                </div>
              </div>
            )}
            <footer className="library-editor-footer">
              {record && !deleting && (
                <button type="button" className="library-button library-danger" disabled={changed}
                  onClick={() => setDeleting(record)}>Delete…</button>
              )}
              {href && (
                <a className="library-button" href={href} target="_blank" rel="noopener noreferrer">
                  Open saved link <Icon name="external" size={15} /><span className="visually-hidden"> (opens in a new tab)</span>
                </a>
              )}
              <button type="submit" className="add-button" disabled={changed || folderMissing || Boolean(deleting)}>
                {busy ? "Working…" : removed ? `Save as new ${kind}` : creating ? `Add ${kind}` : "Save changes"}
              </button>
            </footer>
          </fieldset>
        </form>
      )}
      {blocker.state === "blocked" && (
        <LibraryDialog title="Discard your draft?" onClose={blocker.reset}>
          <p className="library-muted">Leaving this {kind} will discard your unsaved edits.</p>
          <div className="library-actions">
            <button type="button" className="library-button" onClick={blocker.reset}>Keep editing</button>
            <button type="button" className="library-button library-danger" onClick={blocker.proceed}>Discard draft</button>
          </div>
        </LibraryDialog>
      )}
    </section>
  );
}

function FolderEditor({ kind, id, folder, onSaved, onDirty }: {
  onDirty: (dirty: boolean) => void;
  kind: LibraryKind;
  id: string;
  folder?: LibraryFolder;
  onSaved: (operation: LibraryOperation, id?: string) => void;
}) {
  const [draft, setDraft] = useState<{ name: string; revision: number } | null>(null);
  const [deleteRevision, setDeleteRevision] = useState<number | null>(null);
  const createId = useRef<string>(null);
  const mutation = useLibraryWrite((operation, entryId) => {
    setDraft(null);
    setDeleteRevision(null);
    onSaved(operation, entryId);
  });
  const removed = id !== "new" && !folder;
  const creating = id === "new" || removed;
  const changed = Boolean(draft && folder && draft.revision !== folder.revision);
  const deleting = Boolean(folder && deleteRevision !== null);
  useEffect(() => {
    onDirty(Boolean(draft && draft.name !== (folder?.name ?? "")));
  }, [draft, folder, onDirty]);

  function submit(operation: LibraryOperation, form: FormData) {
    if (creating) createId.current ??= crypto.randomUUID();
    form.set("id", createId.current ?? id);
    form.set("kind", kind);
    form.set("intent", `library-folder-${operation}`);
    if (folder) form.set("revision", String(operation === "delete" ? deleteRevision : draft?.revision ?? folder.revision));
    mutation.submit(operation, form);
  }

  if (removed && !draft) return <p className="library-muted" role="status">This folder is no longer available.</p>;
  return (
    <form method="post" onSubmit={(event) => {
      event.preventDefault();
      if (!changed && !deleting) submit(creating ? "create" : "edit", new FormData(event.currentTarget));
    }}>
      <fieldset className="library-folder-fields" disabled={mutation.busy} aria-busy={mutation.busy}>
        <label className="library-field">
          <span>Folder name</span>
          <input name="name" value={draft?.name ?? folder?.name ?? ""} maxLength={libraryLimits.folder} required
            onChange={(event) => {
              setDraft({ name: event.currentTarget.value, revision: draft?.revision ?? folder?.revision ?? 0 });
              mutation.dismiss();
            }} />
        </label>
        {mutation.error && <p className="error" role="alert">{mutation.error}</p>}
        {removed && <p className="library-notice" role="status">This folder was deleted. You can save your draft name as a new folder.</p>}
        {changed && folder && draft && (
          <div className="library-notice">
            <p role="status">This folder is now called “{folder.name}”. Your draft name is still here.</p>
            <div className="library-actions">
              <button type="button" className="library-button" onClick={() => {
                setDraft(null);
                mutation.dismiss();
              }}>Use saved name</button>
              <button type="button" className="library-button" onClick={() => {
                setDraft({ ...draft, revision: folder.revision });
                mutation.dismiss();
              }}>Use my draft name</button>
            </div>
          </div>
        )}
        {deleting && (
          <div className="library-notice" role="group" aria-label="Confirm folder deletion">
            <p>{deleteRevision === folder?.revision
              ? `Delete this folder? Its ${kind === "note" ? "notes" : "bookmarks"} will move to Unfiled.`
              : "This folder changed. Cancel and review it before deleting."}</p>
            <div className="library-actions">
              <button type="button" className="library-button" onClick={() => setDeleteRevision(null)}>Cancel</button>
              <button type="button" className="library-button library-danger" disabled={deleteRevision !== folder?.revision}
                onClick={() => submit("delete", new FormData())}>Delete folder</button>
            </div>
          </div>
        )}
        <div className="library-actions">
          {folder && !deleting && <button type="button" className="library-button library-danger" disabled={changed}
            onClick={() => setDeleteRevision(folder.revision)}>Delete…</button>}
          <button type="submit" className="add-button" disabled={changed || deleting}>
            {mutation.busy ? "Working…" : creating ? "Add folder" : "Save name"}
          </button>
        </div>
      </fieldset>
    </form>
  );
}

export function LibraryFolderManager({ kind, folders, initial, onClose, onSaved }: {
  kind: LibraryKind;
  folders: LibraryFolder[];
  initial: string;
  onClose: () => void;
  onSaved: (operation: LibraryOperation, id?: string) => void;
}) {
  const [selected, setSelected] = useState(initial);
  const folder = folders.find(({ id }) => id === selected);
  const [dirty, setDirty] = useState(false);
  const [destination, setDestination] = useState<string | null>(null);
  useBeforeUnload((event) => {
    if (dirty) { event.preventDefault(); event.returnValue = ""; }
  });
  function leave(next: string) {
    if (dirty) setDestination(next);
    else if (next) setSelected(next);
    else onClose();
  }
  return (
    <LibraryDialog title="Manage folders" onClose={() => leave("")}>
      <label className="library-field library-folder-picker">
        <span>Folder to manage</span>
        <select value={selected} onChange={(event) => leave(event.currentTarget.value)}>
          <option value="new">New folder</option>
          {folders.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
          {selected !== "new" && !folder && <option value={selected}>Unavailable folder</option>}
        </select>
      </label>
      {destination !== null && <div className="library-notice" role="alert">
        <p>Discard the unsaved folder name?</p>
        <div className="library-actions">
          <button type="button" className="library-button" onClick={() => setDestination(null)}>Keep editing</button>
          <button type="button" className="library-button library-danger" onClick={() => {
            setDirty(false);
            setDestination(null);
            if (destination) setSelected(destination);
            else onClose();
          }}>Discard changes</button>
        </div>
      </div>}
      <FolderEditor key={selected} id={selected} kind={kind} folder={folder} onDirty={setDirty} onSaved={(operation, id) => {
        setDirty(false);
        setDestination(null);
        if (operation === "create" && id) setSelected(id);
        if (operation === "delete") setSelected("new");
        onSaved(operation, id ?? selected);
      }} />
      <div className="library-dialog-footer">
        <button type="button" className="library-button" onClick={() => leave("")}>Done</button>
      </div>
    </LibraryDialog>
  );
}
