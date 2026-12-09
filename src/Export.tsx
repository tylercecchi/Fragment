import { useEffect, useMemo, useState, type ReactNode } from "react";
import type { BriefSection, BriefSynthesis, ExportCandidate, ExportItem, ProjectExport } from "../shared/types";
import { request, useAction, useResource } from "./api";
import { Icon } from "./icons";
import { Thinking } from "./util";

/**
 * Handing off to a coding agent: choose screens and flows, each with a thread; the model drafts
 * the brief from everything behind them; the designer edits it; then a folder to download.
 */
export function ExportView({ projectId, projectName }: { projectId: string; projectName: string }) {
  const base = `/api/projects/${projectId}`;
  const latest = useResource<{ export: ProjectExport | null }>(`${base}/exports/latest`);
  const candidates = useResource<ExportCandidate[]>(`${base}/export/candidates`);
  const [exportId, setExportId] = useState<string | null>(null);
  // What the brief on screen was written for, and what's checked in the rail now.
  const [written, setWritten] = useState<ExportItem[] | null>(null);
  const [chosen, setChosen] = useState<Map<string, string> | null>(null);
  // Pick up the last brief where it was left.
  useEffect(() => {
    if (latest.data?.export && exportId === null) {
      setExportId(latest.data.export.id);
      setWritten(latest.data.export.items);
    }
  }, [latest.data, exportId]);
  // The rail starts on what the brief covers or, before there is one, everything with a design to build from.
  useEffect(() => {
    if (chosen || !candidates.data || !latest.data) return;
    const items = latest.data.export?.items;
    setChosen(new Map(items ? items.map((x) => [x.screenId, x.threadId] as [string, string]) : candidates.data.flatMap((c) => {
      const t = c.threads.find((x) => x.id === c.defaultThreadId);
      return t?.builds ? [[c.screenId, t.id] as [string, string]] : [];
    })));
  }, [candidates.data, latest.data, chosen]);
  if (!latest.data && !latest.error) return null;
  return (
    <div className="export has-rail">
      <IncludedRail base={base} candidates={candidates.data} error={candidates.error} chosen={chosen ?? new Map()} setChosen={setChosen}
        written={written} onStarted={(ex) => { setExportId(ex.id); setWritten(ex.items); }} />
      <div className="export-main">
        {exportId ? (
          <BriefEditor key={exportId} base={base} exportId={exportId} header={(actions) => <ExportHead projectName={projectName}>{actions}</ExportHead>} />
        ) : (
          <>
          <ExportHead projectName={projectName} />
          <section className="export-card export-empty">
            <h2>No brief yet</h2>
            <p className="hint">Choose what to hand off on the left, then write the brief. The model drafts it from your notes, picks, reasons and answers; you edit it before downloading.</p>
          </section>
          </>
        )}
      </div>
    </div>
  );
}

const sameItems = (a: ExportItem[], b: Map<string, string>) =>
  a.length === b.size && a.every((x) => b.get(x.screenId) === x.threadId);

/**
 * What's included, beside the brief: the screens and flows, and which thread of each. Changing it
 * offers to write the brief again for the new selection.
 */
function IncludedRail({ base, candidates, error, chosen, setChosen, written, onStarted }: {
  base: string; candidates: ExportCandidate[] | null; error: string | null; chosen: Map<string, string>; setChosen: (m: Map<string, string>) => void;
  written: ExportItem[] | null; onStarted: (ex: ProjectExport) => void;
}) {
  const action = useAction();
  const changed = written !== null && !sameItems(written, chosen);
  const toggle = (c: ExportCandidate) => {
    const next = new Map(chosen);
    if (next.has(c.screenId)) next.delete(c.screenId);
    else next.set(c.screenId, c.defaultThreadId ?? c.threads[0]!.id);
    setChosen(next);
  };
  const write = () => {
    if (written && !window.confirm("Write a new brief for this selection? Edits to the current brief won’t carry over.")) return;
    void action.run(async () => {
      const items: ExportItem[] = (candidates ?? []).filter((c) => chosen.has(c.screenId)).map((c) => ({ screenId: c.screenId, threadId: chosen.get(c.screenId)! }));
      onStarted(await request<ProjectExport>(`${base}/exports`, "POST", { items }));
    });
  };
  return (
    <aside className="export-rail" aria-label="What’s included">
      <div className="export-rail-head">
        <h2>What’s included</h2>
        <p className="hint">The screens and flows to hand off, and which thread of each. The agent builds from that thread’s latest Closest.</p>
      </div>
      {error && <p className="error">{error}</p>}
      {candidates && candidates.length === 0 && <p className="hint">Make a screen or a flow first. There’s nothing to hand off yet.</p>}
      <ul className="export-list">
        {(candidates ?? []).map((c) => {
          const threadId = chosen.get(c.screenId) ?? c.defaultThreadId;
          const thread = c.threads.find((t) => t.id === threadId);
          return (
            <li key={c.screenId} className={chosen.has(c.screenId) ? "is-on" : ""}>
              <label className="export-pick">
                <input type="checkbox" checked={chosen.has(c.screenId)} onChange={() => toggle(c)} />
                <span className="export-thumb">{c.thumbUrl ? <img src={c.thumbUrl} alt="" /> : null}</span>
                <span className="export-pick-text">
                  <span className="export-name">{c.kind === "flow" && <span className="kind-tag">Flow</span>}{c.name}</span>
                  <span className="hint">{thread?.builds ? `Builds from ${thread.builds}` : "Nothing picked yet: sends the latest round’s designs"}</span>
                </span>
              </label>
              {c.threads.length > 1 && (
                <select aria-label={`Thread of ${c.name}`} value={threadId ?? ""} disabled={!chosen.has(c.screenId)}
                  onChange={(e) => setChosen(new Map(chosen).set(c.screenId, e.target.value))}>
                  {c.threads.map((t) => <option key={t.id} value={t.id}>{t.name}{t.builds ? ` · ${t.builds}` : ""}</option>)}
                </select>
              )}
            </li>
          );
        })}
      </ul>
      {(written === null || changed) && (
        <div className={`export-rail-cta ${changed ? "is-changed" : ""}`}>
          {changed && <p className="hint">The selection has changed since this brief was written.</p>}
          <button className="button primary" disabled={action.busy || chosen.size === 0} onClick={write}>
            {written === null ? "Write the brief" : "Write it again"}
          </button>
          {changed && (
            <button className="link" onClick={() => setChosen(new Map(written!.map((x) => [x.screenId, x.threadId] as [string, string])))}>Undo the change</button>
          )}
        </div>
      )}
      {action.error && <p className="error">{action.error}</p>}
    </aside>
  );
}

type Sources = Record<string, { kind: string; whose: string; text: string }>;

/** The hand-off page's header: what it makes, and (once there's a brief) downloading it or writing it again, on the same row. */
function ExportHead({ projectName, children }: { projectName: string; children?: ReactNode }) {
  return (
    <header className="export-head">
      <div className="export-head-text">
        <h1>Hand off to a coding agent</h1>
        <p className="hint">
          A folder Claude Code or another coding agent can build a working prototype of {projectName} from: this brief, every design to
          build from, your notes, rules and references, and how you got here.
        </p>
      </div>
      {children}
    </header>
  );
}

function BriefEditor({ base, exportId, header }: { base: string; exportId: string; header: (actions?: ReactNode) => ReactNode }) {
  const url = `${base}/exports/${exportId}`;
  const ex = useResource<ProjectExport>(url, (x) => x.status === "writing");
  const sources = useResource<Sources>(ex.data?.status === "ready" ? `${url}/sources` : null);
  const candidates = useResource<ExportCandidate[]>(`${base}/export/candidates`);
  const [draft, setDraft] = useState<BriefSynthesis | null>(null);
  const saving = useAction();
  const redraft = useAction();
  useEffect(() => {
    if (ex.data?.synthesis) setDraft(ex.data.synthesis);
  }, [ex.data?.synthesis]);
  const names = useMemo(() => new Map((candidates.data ?? []).map((c) => [c.screenId, c])), [candidates.data]);

  if (ex.error) return <p className="error">{ex.error}</p>;
  if (!ex.data) return null;
  if (ex.data.status === "writing") {
    return (
      <>
      {header()}
      <section className="export-card">
        <h2><Thinking>Writing the brief</Thinking></h2>
        <p className="hint">The model is reading everything behind your designs and drafting the concept, strategy and direction. This takes a minute or two.</p>
      </section>
      </>
    );
  }
  if (ex.data.status === "failed" || !draft) {
    return (
      <>
      {header()}
      <section className="export-card">
        <h2>The brief wasn’t written</h2>
        <p className="error">{ex.data.error}</p>
        <div className="margin-actions">
          <button className="button primary" disabled={redraft.busy} onClick={() => void redraft.run(async () => { await request(`${url}/redraft`, "POST"); await ex.reload(); })}>Try again</button>
        </div>
      </section>
      </>
    );
  }

  const save = (next: BriefSynthesis) => {
    setDraft(next);
    void saving.run(async () => {
      const saved = await request<ProjectExport>(url, "PATCH", { synthesis: next });
      setDraft(saved.synthesis);
    });
  };
  const setList = (key: "strategy" | "openQuestions", list: BriefSection[]) => save({ ...draft, [key]: list });
  const setItem = (screenId: string, patch: Partial<BriefSynthesis["items"][number]>) =>
    save({ ...draft, items: draft.items.map((i) => (i.screenId === screenId ? { ...i, ...patch } : i)) });

  return (
    <>
    {header(
      <div className="export-actions">
        <div className="export-actions-buttons">
          <a className="button bead-ink" href={`${url}/download`} download>
            <Icon name="handoff" /> Download for a coding agent
          </a>
          <button className="link export-redraft" disabled={redraft.busy} onClick={() => {
            if (!window.confirm("Write the brief again from scratch? Your edits to this draft will be replaced.")) return;
            void redraft.run(async () => { await request(`${url}/redraft`, "POST"); await ex.reload(); });
          }}><Icon name="redo" /> Write it again</button>
        </div>
        {/* Only while saving, or if it fails. */}
        {(saving.busy || saving.error) && <span className="export-status" role="status">{saving.busy ? "Saving…" : <span className="error">{saving.error}</span>}</span>}
      </div>,
    )}
    <div className="export-brief">

      <section className="export-card">
        <h2>The concept</h2>
        <Field section={draft.concept} sources={sources.data ?? undefined} rows={3} onSave={(concept) => save({ ...draft, concept })} />
      </section>

      <section className="export-card">
        <h2>Strategy</h2>
        <p className="hint">The principles the agent falls back on for anything the designs don’t decide.</p>
        <SectionList list={draft.strategy} titled sources={sources.data ?? undefined} onSave={(list) => setList("strategy", list)} addLabel="Add a principle" />
      </section>

      {draft.items.map((item) => {
        const c = names.get(item.screenId);
        return (
          <section key={item.screenId} className="export-card">
            <h2>{c?.kind === "flow" && <span className="kind-tag">Flow</span>}{c?.name ?? "A screen"}</h2>
            <h3>Direction</h3>
            <Field section={item.direction} sources={sources.data ?? undefined} rows={3} onSave={(direction) => setItem(item.screenId, { direction })} />
            <h3>Settled</h3>
            <p className="hint">What you decided. The agent checks its work against these.</p>
            <SectionList list={item.settled} sources={sources.data ?? undefined} onSave={(settled) => setItem(item.screenId, { settled })} addLabel="Add something settled" />
            <h3>Open</h3>
            <p className="hint">Not decided. The agent makes a call and lists it for you.</p>
            <SectionList list={item.open} sources={sources.data ?? undefined} onSave={(open) => setItem(item.screenId, { open })} addLabel="Add something open" />
          </section>
        );
      })}

      <section className="export-card">
        <h2>Open questions</h2>
        <SectionList list={draft.openQuestions} sources={sources.data ?? undefined} onSave={(list) => setList("openQuestions", list)} addLabel="Add a question" />
      </section>
    </div>
    </>
  );
}

/** One editable part of the brief, saying whose it is and what the model drew on. */
function Field({ section, sources, rows = 2, onSave, onRemove }: {
  section: BriefSection; sources: Sources | undefined; rows?: number; onSave: (s: BriefSection) => void; onRemove?: () => void;
}) {
  const [text, setText] = useState(section.text);
  const [title, setTitle] = useState(section.title ?? "");
  const [showCites, setShowCites] = useState(false);
  useEffect(() => setText(section.text), [section.text]);
  useEffect(() => setTitle(section.title ?? ""), [section.title]);
  const commit = () => {
    if (text.trim() === section.text && (section.title === undefined || title.trim() === section.title)) return;
    onSave({ ...section, text: text.trim(), ...(section.title !== undefined ? { title: title.trim() } : {}) });
  };
  const cited = section.cites.map((id) => sources?.[id]).filter(Boolean) as Sources[string][];
  return (
    <div className={`brief-field ${section.edited ? "is-yours" : ""} ${section.title !== undefined ? "is-titled" : ""}`}>
      {section.title !== undefined && (
        <input className="input brief-title" value={title} placeholder="Name this principle" aria-label="Principle" onChange={(e) => setTitle(e.target.value)} onBlur={commit} />
      )}
      <textarea className={`input brief-text ${section.edited ? "designer" : ""}`} rows={rows} value={text} onChange={(e) => setText(e.target.value)} onBlur={commit} />
      <div className="brief-meta">
        <span className={`whose ${section.edited ? "is-yours" : ""}`}>{section.edited ? "Yours" : "The model’s draft"}</span>
        {!section.edited && cited.length > 0 && (
          <button className="link" aria-expanded={showCites} onClick={() => setShowCites(!showCites)}>
            Drawn from {cited.length === 1 ? "1 source" : `${cited.length} sources`}
          </button>
        )}
        {onRemove && <button className="link" onClick={onRemove}>Remove</button>}
      </div>
      {showCites && (
        <ul className="brief-cites">
          {cited.map((s, i) => (
            <li key={i}><span className="input-label">{s.kind}</span> <span className={s.whose === "Designer" ? "designer" : ""}>{s.text}</span> <span className="hint">({s.whose})</span></li>
          ))}
        </ul>
      )}
    </div>
  );
}

function SectionList({ list, titled, sources, onSave, addLabel }: {
  list: BriefSection[]; titled?: boolean; sources: Sources | undefined; onSave: (list: BriefSection[]) => void; addLabel: string;
}) {
  const [adding, setAdding] = useState("");
  return (
    <div className={`brief-list ${titled ? "is-titled" : "is-bulleted"}`}>
      {list.map((s, i) => (
        <Field key={i} section={s} sources={sources} onSave={(next) => onSave(list.map((x, j) => (j === i ? next : x)))}
          onRemove={() => onSave(list.filter((_, j) => j !== i))} />
      ))}
      <form className="inline-form brief-add" onSubmit={(e) => {
        e.preventDefault();
        if (!adding.trim()) return;
        onSave([...list, { ...(titled ? { title: "" } : {}), text: adding.trim(), cites: [], edited: true }]);
        setAdding("");
      }}>
        <input className="input designer" placeholder={addLabel} value={adding} onChange={(e) => setAdding(e.target.value)} />
        <button className="button" disabled={!adding.trim()}>Add</button>
      </form>
    </div>
  );
}
