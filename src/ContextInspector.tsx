import { useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import type { ContextBundle } from "../shared/types";
import { useResource } from "./api";
import { Icon } from "./icons";
import { useScreen } from "./screenContext";

type Tab = "read" | "sent";

/**
 * A round's context, two ways: how the model read what you said or did, and exactly what it was
 * sent, in the order it was sent. Both are for looking at.
 */
export function ContextInspector({ roundId, onClose }: { roundId: string; onClose: () => void }) {
  const { base, detail } = useScreen();
  const round = detail.rounds.find((r) => r.id === roundId);
  const understood = round?.understood ?? [];
  const [tab, setTab] = useState<Tab>(understood.length > 0 ? "read" : "sent");
  const { data, error } = useResource<ContextBundle | null>(`${base}/rounds/${roundId}/bundle`);
  const dialog = useRef<HTMLDialogElement>(null);
  const buttons = useRef<(HTMLButtonElement | null)[]>([]);
  useEffect(() => {
    dialog.current?.showModal();
  }, []);
  const images = data?.blocks.filter((b) => b.kind === "image").length ?? 0;
  const tabs: { id: Tab; label: string; count: number | null }[] = [
    { id: "read", label: "Read from you", count: understood.length },
    { id: "sent", label: "Sent to the model", count: data ? data.blocks.length : null },
  ];
  const onKey = (e: ReactKeyboardEvent, i: number) => {
    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
    e.preventDefault();
    const next = (i + 1) % tabs.length;
    setTab(tabs[next]!.id);
    buttons.current[next]?.focus();
  };

  return (
    <dialog ref={dialog} className="inspector" onClose={onClose} aria-label={`Context for round ${round?.number}`}>
      <header className="inspector-head">
        <h2>Context for round {round?.number}</h2>
        <button className="icon-button" autoFocus onClick={() => dialog.current?.close()} aria-label="Close" title="Close">
          <Icon name="close" />
        </button>
        <div className="sources-tabs inspector-tabs" role="tablist" aria-label="Context">
          {tabs.map((t, i) => (
            <button key={t.id} ref={(el) => { buttons.current[i] = el; }} role="tab" id={`inspector-tab-${t.id}`}
              aria-selected={tab === t.id} tabIndex={tab === t.id ? 0 : -1}
              className={`sources-tab ${tab === t.id ? "is-selected" : ""}`} onClick={() => setTab(t.id)} onKeyDown={(e) => onKey(e, i)}>
              {t.label}
              {t.count !== null && <span className="sources-count">{t.count}</span>}
            </button>
          ))}
        </div>
      </header>
      <div role="tabpanel" aria-labelledby={`inspector-tab-${tab}`} className="inspector-body">
        {tab === "read" && (
          <>
            <p className="hint">How the model took what you said or did, for this round.</p>
            {understood.length === 0 ? (
              <p className="hint">This round didn’t say how it read you.</p>
            ) : (
              <ul className="read-list">
                {understood.map((u, i) => (
                  <li key={i} className={`read-item ${u.correction ? "is-corrected" : ""}`}>
                    <p className="read-heard designer">“{u.heard}”</p>
                    <p className="read-took"><span className="ctx-label">Read as</span> {u.took}</p>
                    {u.correction && <p className="read-fix"><span className="ctx-label">You meant</span> <span className="designer">{u.correction}</span></p>}
                  </li>
                ))}
              </ul>
            )}
          </>
        )}
        {tab === "sent" && (
          <>
            <p className="hint">
              Everything the model was given to write this round’s ideas and draw its designs, in order.
              {data && ` ${data.blocks.length - images} text blocks, ${images} images.`}
            </p>
            {error && <p className="error">{error}</p>}
            {data === null && !error && <p className="hint">This round has no stored context.</p>}
            <div className="inspector-blocks">
              {data?.blocks.map((block, i) =>
                block.kind === "text" ? (
                  <pre key={i} className="bundle-text">{block.text}</pre>
                ) : (
                  <img key={i} className="bundle-image" src={`${base}/files/${block.file}`} alt="Image sent to the model" />
                ),
              )}
            </div>
          </>
        )}
      </div>
    </dialog>
  );
}
