import { useEffect, useRef, useState, type CSSProperties } from "react";
import type { Device, ScreenSummary } from "../shared/types";
import { Icon } from "./icons";

/** Every screen in the project, as a grid of its latest designs, opened from one button. */
export function ScreensMenu({ projectId, screens, currentId, device }: { projectId: string; screens: ScreenSummary[]; currentId: string | null; device: Device }) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => box.current && !box.current.contains(e.target as Node) && setOpen(false);
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [open]);
  const current = screens.find((s) => s.id === currentId);
  // With many screens: a filter by name, screens and flows apart, and the panel opens on the current one.
  const [query, setQuery] = useState("");
  const scroll = useRef<HTMLDivElement>(null);
  const many = screens.length > 8;
  useEffect(() => {
    if (!open) { setQuery(""); return; }
    scroll.current?.querySelector<HTMLElement>('[aria-current="page"]')?.scrollIntoView({ block: "nearest" });
  }, [open]);
  const q = query.trim().toLowerCase();
  const shown = q ? screens.filter((s) => s.name.toLowerCase().includes(q)) : screens;
  const groups = [
    { key: "screens", title: "Screens", items: shown.filter((s) => s.kind !== "flow") },
    { key: "flows", title: "Flows", items: shown.filter((s) => s.kind === "flow") },
  ].filter((g) => g.items.length > 0);
  const headed = groups.length > 1;
  const cols = { "--cols": Math.min(Math.max(screens.length, 1), 4) } as CSSProperties;
  const go = (id: string) => { setOpen(false); window.location.hash = `#/p/${projectId}/s/${id}`; };
  const card = (s: ScreenSummary) => (
    <li key={s.id}>
      <a href={`#/p/${projectId}/s/${s.id}`} className="screen-card" aria-current={s.id === currentId ? "page" : undefined} onClick={() => setOpen(false)}>
        <span className="screen-card-thumb">{s.thumbUrl ? <img src={s.thumbUrl} alt="" /> : <span className="screen-card-empty">Not drawn yet</span>}</span>
        <span className="screen-card-name">{s.kind === "flow" && !headed && <span className="kind-tag">Flow</span>}{s.name}</span>
      </a>
    </li>
  );
  return (
    <div className="screens-menu" ref={box}>
      <button className={`tab ${current ? "is-current" : ""} ${open ? "is-open" : ""}`} aria-expanded={open} aria-haspopup="dialog" aria-current={current ? "page" : undefined}
        onClick={() => setOpen(!open)}>
        <Icon name="compare" />
        <span className="tab-label">{current ? current.name : "Screens"}</span>
        <Icon name="chevron" />
      </button>
      {open && (
        <div className={`screens-panel ${device}`} role="dialog" aria-label="Screens">
          {many && (
            <input className="input screens-filter" autoFocus placeholder={`Find among ${screens.length} screens and flows`} value={query}
              aria-label="Find a screen by name" onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && shown[0]) { e.preventDefault(); go(shown[0].id); }
                if (e.key === "ArrowDown") { e.preventDefault(); scroll.current?.querySelector<HTMLElement>(".screen-card")?.focus(); }
              }} />
          )}
          {screens.length > 0 && (
            <div className="screens-scroll" ref={scroll}>
              {groups.map((g) => (
                <section key={g.key} className="screens-group" aria-label={g.title}>
                  {headed && <h3 className="screens-group-title">{g.title} <span className="screens-group-count">{g.items.length}</span></h3>}
                  <ul className="screens-grid" style={cols}>{g.items.map(card)}</ul>
                </section>
              ))}
              {q && shown.length === 0 && <p className="hint screens-none">Nothing called “{query.trim()}”.</p>}
            </div>
          )}
          {/* Before there are screens, the panel offers making the first, large. After, New in the toolbar does it. */}
          {screens.length === 0 && (
            <div className="screens-first-row">
              <a href={`#/p/${projectId}/call`} className="screen-card is-new screens-first" onClick={() => setOpen(false)}>
                <span className="screen-card-thumb"><Icon name="plus" /></span>
                <span className="screen-card-name">New screen</span>
              </a>
              <a href={`#/p/${projectId}/call/flow`} className="screen-card is-new screens-first" onClick={() => setOpen(false)}>
                <span className="screen-card-thumb"><Icon name="plus" /></span>
                <span className="screen-card-name">New flow</span>
              </a>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
