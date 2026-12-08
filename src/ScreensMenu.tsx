import { useEffect, useRef, useState } from "react";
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
  return (
    <div className="screens-menu" ref={box}>
      <button className={`tab ${current ? "is-current" : ""} ${open ? "is-open" : ""}`} aria-expanded={open} aria-haspopup="dialog" aria-current={current ? "page" : undefined}
        onClick={() => setOpen(!open)}>
        <Icon name="compare" />
        {current ? current.name : "Screens"}
        <Icon name="chevron" />
      </button>
      {open && (
        <div className={`screens-panel ${device}`} role="dialog" aria-label="Screens">
          <ul className="screens-grid">
            {screens.map((s) => (
              <li key={s.id}>
                <a href={`#/p/${projectId}/s/${s.id}`} className="screen-card" aria-current={s.id === currentId ? "page" : undefined} onClick={() => setOpen(false)}>
                  <span className="screen-card-thumb">{s.thumbUrl ? <img src={s.thumbUrl} alt="" /> : <span className="screen-card-empty">Not drawn yet</span>}</span>
                  <span className="screen-card-name">{s.kind === "flow" && <span className="kind-tag">Flow</span>}{s.name}</span>
                </a>
              </li>
            ))}
            <li>
              <a href={`#/p/${projectId}/call`} className="screen-card is-new" onClick={() => setOpen(false)}>
                <span className="screen-card-thumb"><Icon name="plus" /></span>
                <span className="screen-card-name">New screen</span>
              </a>
            </li>
            <li>
              <a href={`#/p/${projectId}/call/flow`} className="screen-card is-new" onClick={() => setOpen(false)}>
                <span className="screen-card-thumb"><Icon name="plus" /></span>
                <span className="screen-card-name">New flow</span>
              </a>
            </li>
          </ul>
        </div>
      )}
    </div>
  );
}
