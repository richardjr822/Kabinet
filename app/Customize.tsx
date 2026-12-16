import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from "react";
import { useFetcher, useRevalidator } from "react-router";
import { appearances, defaultLayout, wallpapers, widgetIds, widgetNames, type Preferences, type Widget } from "./dashboard";
import { Icon } from "./Icon";
import { glideFrom } from "./motion";

export function Options<T extends string>({ label, choices, value, change }: {
  label: string; choices: Record<T, string>; value: T; change: (choice: T) => void;
}) {
  return <fieldset className="custom-options"><legend>{label}</legend>
    {(Object.keys(choices) as T[]).map((key) => (
      <label key={key}>
        <input type="radio" name={label} value={key} checked={key === value} onChange={() => change(key)} />
        <span>
          {choices === wallpapers && <i aria-hidden="true" className="wallpaper-sample" data-sample={key} />}
          {key === "light" && <Icon name="light" size={16} />}
          {key === "dark" && <Icon name="dark" size={16} />}
          {choices[key]}
        </span>
      </label>
    ))}
  </fieldset>;
}

export function Customize({ current, draft, preview, close }: {
  current: Preferences; draft: Preferences; preview: (draft: Preferences) => void; close: () => void;
}) {
  const modal = useRef<HTMLDialogElement>(null);
  const fetcher = useFetcher<{saved: true} | {error: string}>();
  const { revalidate } = useRevalidator();
  const [message, setMessage] = useState("");
  const [drag, setDrag] = useState<number | null>(null);
  const [target, setTarget] = useState<number | null>(null);
  const list = useRef<HTMLOListElement>(null);
  const before = useRef(new Map<HTMLLIElement, number>());
  const pending = fetcher.state !== "idle";
  const stale = current.revision !== draft.revision;
  const layout = draft.layout;
  const missing = widgetIds.filter((id) => !layout.some((item) => item.id === id));
  useLayoutEffect(() => {
    const positions = before.current;
    if (!positions.size) return;
    for (const [row, top] of positions) {
      if (!row.isConnected) continue;
      glideFrom(row, top - row.getBoundingClientRect().top);
    }
    positions.clear();
  }, [layout]);
  useEffect(() => {
    const dialog = modal.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  const finish = useEffectEvent((saved: boolean) => {
    if (saved) dismiss();
    else void revalidate();
  });
  useEffect(() => {
    if (!pending && fetcher.data) finish("saved" in fetcher.data);
  }, [pending, fetcher.data]);

  function dismiss() {
    modal.current?.close();
    close();
  }

  function update(next: Widget[], announcement: string) {
    // Capture the visible position, including any unfinished movement from a previous click.
    if (next !== layout && matchMedia("(prefers-reduced-motion: no-preference)").matches) {
      const rows = list.current!.querySelectorAll("li");
      for (const row of rows) before.current.set(row, row.getBoundingClientRect().top);
      for (const row of rows) row.getAnimations().forEach((animation) => animation.cancel());
    }
    preview({ ...draft, layout: next });
    setMessage(announcement);
  }
  function move(from: number, to: number) {
    if (to < 0 || to >= layout.length || from === to) return;
    const next = layout.slice();
    const [item] = next.splice(from, 1);
    next.splice(to, 0, item);
    update(next, widgetNames[item.id] + " moved to position " + (to + 1));
  }

  return <dialog className="custom-dialog" ref={modal} aria-labelledby="custom-title"
    onCancel={(e) => { e.preventDefault(); if (!pending) dismiss(); }}>
    <form onSubmit={(event) => {
      event.preventDefault();
      if (pending || stale) return;
      void fetcher.submit({ intent: "dashboard-save", theme: draft.theme, appearance: draft.appearance,
        wallpaper: draft.wallpaper, layout: JSON.stringify(layout), revision: String(draft.revision) },
        { method: "post", preventScrollReset: true });
    }}>
      <header>
        <h2 id="custom-title">Customize dashboard</h2>
        <button className="icon-button" type="button" aria-label="Close without saving" disabled={pending} onClick={dismiss}><Icon name="close" /></button>
      </header>
      <div className="custom-body">
        <fieldset disabled={pending}>
          <Options label="Appearance" choices={appearances} value={draft.appearance} change={(appearance) => preview({ ...draft, appearance })} />
          <Options label="Wallpaper" choices={wallpapers} value={draft.wallpaper} change={(wallpaper) => preview({ ...draft, wallpaper })} />
          <div className="custom-heading"><h3>Widgets</h3>
            <button type="button" className="text-button" onClick={() => update(defaultLayout, "Default layout restored")}>Reset layout</button>
          </div>
          <ol ref={list} onDragLeave={(e) => {
            if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setTarget(null);
          }}>
            {layout.map(({ id, wide }, i) => {
              const name = widgetNames[id];
              return <li key={id} draggable={!pending}
                data-dragging={drag === i || undefined}
                data-drop={drag !== null && target === i && drag !== i ? (drag < i ? "after" : "before") : undefined}
                onDragStart={(e) => { setDrag(i); e.dataTransfer.setData("text/plain", id); e.dataTransfer.effectAllowed = "move"; }}
                onDragEnd={() => { setDrag(null); setTarget(null); }}
                onDragOver={(e) => { if (drag !== null) { e.preventDefault(); setTarget(i); } }}
                onDrop={(e) => { if (drag !== null) { e.preventDefault(); move(drag, i); setDrag(null); setTarget(null); } }}>
                <Icon name="grip" size={16} /><span>{name}</span>
                <select aria-label={name + " width"} value={wide ? "wide" : "standard"} onChange={(e) => {
                  const next = layout.slice();
                  next[i] = { id, wide: e.target.value === "wide" };
                  update(next, name + " resized");
                }}>
                  <option value="standard">Standard</option><option value="wide">Wide</option>
                </select>
                <button className="icon-button" type="button" aria-label={"Move " + name + " up"} aria-disabled={!i} onClick={() => move(i, i - 1)}><Icon name="up" /></button>
                <button className="icon-button" type="button" aria-label={"Move " + name + " down"} aria-disabled={i === layout.length - 1} onClick={() => move(i, i + 1)}><Icon name="down" /></button>
                <button className="icon-button" type="button" aria-label={"Remove " + name}
                  onClick={() => update(layout.filter((w) => w.id !== id), name + " removed")}><Icon name="close" size={16} /></button>
              </li>;
            })}
          </ol>
          {missing.length > 0 && <div className="custom-add">
            {missing.map((id) => <button className="quiet-button" type="button" key={id}
              onClick={() => update([...layout, {id, wide: false}], widgetNames[id] + " added")}>
              <Icon name="plus" size={16} />Add {widgetNames[id]}</button>)}
          </div>}
          <span className="visually-hidden" role="status">{message}</span>
        </fieldset>
      </div>
      <footer>
        {!pending && (stale ? <div role="alert">Preferences changed on another device. <button type="button" className="text-button"
          onClick={() => { preview(current); fetcher.reset(); }}>Load latest</button></div> :
          fetcher.data && "error" in fetcher.data && <div className="error" role="alert">{fetcher.data.error}</div>)}
        <button type="button" className="text-button" disabled={pending} onClick={dismiss}>Cancel</button>
        <button className="add-button" disabled={pending || stale}>{pending ? "Saving…" : "Save changes"}</button>
      </footer>
    </form>
  </dialog>;
}
