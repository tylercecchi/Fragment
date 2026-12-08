import { useState, type FormEvent } from "react";
import type { Canvas, Concept, Project, ScreenSummary, Thread } from "../../shared/types";
import { request, useAction, useResource } from "../api";
import { Icon } from "../icons";
import { ThreadMembership } from "../Threads";
import { Thinking } from "../util";

export interface MarginProps {
  base: string;
  threads: Thread[];
  screens: ScreenSummary[];
  onThreadsChanged: () => Promise<void>;
  canvas: Canvas;
  selectedNoteIds: string[];
  selectedFrameIds: string[];
  onGroup: () => void;
  onTidy: () => void;
  onArrange: () => void;
  onChanged: () => Promise<void>;
  onHide: () => void;
}

export function Margin(props: MarginProps) {
  const { canvas, base } = props;
  const frame = props.selectedFrameIds.length === 1 ? canvas.concepts.find((c) => c.id === props.selectedFrameIds[0]) : null;

  return (
    <aside className="margin" aria-label="Settings">
      <header className="margin-head">
        <h1>Settings</h1>
        <button className="icon-button" onClick={props.onHide} aria-expanded aria-label="Fold Settings" title="Fold Settings">
          <Icon name="panel" />
        </button>
      </header>
      <ProjectDevice base={base} />
      <ProjectGoal base={base} />
      {frame && <ManifestationPanel concept={frame} base={base} onChanged={props.onChanged} />}

      {props.selectedNoteIds.length === 1 && props.selectedFrameIds.length === 0 && (
        <ThreadMembership base={base} threads={props.threads} screens={props.screens} kind="note" id={props.selectedNoteIds[0]!} onChanged={props.onThreadsChanged} />
      )}
      {frame && props.selectedNoteIds.length === 0 && (
        <ThreadMembership base={base} threads={props.threads} screens={props.screens} kind="concept" id={frame.id} onChanged={props.onThreadsChanged} />
      )}

      {props.selectedNoteIds.length >= 2 && props.selectedFrameIds.length === 0 && (
        <section className="margin-section">
          <h2>{props.selectedNoteIds.length} notes selected</h2>
          <div className="margin-actions">
            <button className="button" onClick={props.onGroup}>Group into a concept</button>
            <button className="button" onClick={props.onTidy}>Tidy</button>
          </div>
        </section>
      )}

      <section className="margin-section organize">
        <h2>Organize</h2>
        <p className="hint">Rearranges notes by their connections and frames. You can keep it or put everything back.</p>
        <button className="button" onClick={props.onArrange}>Arrange by connections</button>
      </section>
    </aside>
  );
}

/** Mobile or desktop: what every screen is drawn for. Settled once the first screen exists. */
function ProjectDevice({ base }: { base: string }) {
  const project = useResource<Project>(base);
  const screens = useResource<unknown[]>(`${base}/screens`);
  const action = useAction();
  const device = project.data?.device;
  const locked = (screens.data?.length ?? 0) > 0;
  const choose = (next: "mobile" | "desktop") => {
    if (next === device || locked) return;
    void action.run(async () => { await request(base, "PATCH", { device: next }); await project.reload(); });
  };
  if (!device) return null;
  return (
    <section className="margin-section" aria-label="Designs for">
      <fieldset className="segmented">
        <legend title={locked ? "Every design here is drawn at this size, so it's settled." : "What every screen in this project is drawn for. You can change it until the first screen."}>Designs for</legend>
        <div className="segmented-track">
          {(["mobile", "desktop"] as const).map((d) => (
            <label key={d} className={locked && d !== device ? "is-disabled" : ""}>
              <input type="radio" name="project-device" checked={device === d} disabled={locked || action.busy} onChange={() => choose(d)} />
              <span>{d === "mobile" ? "Mobile" : "Desktop"}</span>
            </label>
          ))}
        </div>
      </fieldset>
      {locked && <p className="hint">Settled: screens are already drawn at this size.</p>}
      {action.error && <p className="error">{action.error}</p>}
    </section>
  );
}

/** What the whole product is working toward. Every design is measured against it, with the thread's goal. */
function ProjectGoal({ base }: { base: string }) {
  const project = useResource<Project>(base);
  const [goal, setGoal] = useState<string | null>(null);
  const action = useAction();
  const value = goal ?? project.data?.goal ?? "";
  const save = () => {
    if (goal === null || goal === project.data?.goal) return;
    void action.run(async () => {
      await request(base, "PATCH", { goal });
      await project.reload();
      setGoal(null);
    });
  };
  return (
    <section className="margin-section" aria-label="Project goal">
      <label className="field">
        <span className="field-label-with-tip">
          Project goal
          <span className="tip" tabIndex={0} role="img" aria-label="Every design, in every thread, is measured against it." title="Every design, in every thread, is measured against it.">?</span>
        </span>
        <textarea className="input designer" rows={3} placeholder="What the whole product is working toward"
          value={value} onChange={(e) => setGoal(e.target.value)} onBlur={save} />
      </label>
      {action.error && <p className="error">{action.error}</p>}
    </section>
  );
}

function ManifestationPanel({ concept, base, onChanged }: { concept: Concept; base: string; onChanged: () => Promise<void> }) {
  const asking = useAction();
  const action = useAction();
  const [own, setOwn] = useState("");
  const confirmed = concept.manifestations.filter((m) => m.status === "confirmed");
  const suggested = concept.manifestations.filter((m) => m.status === "suggested");
  const patch = (id: string, body: object) =>
    action.run(async () => {
      await request(`${base}/manifestations/${id}`, "PATCH", body);
      await onChanged();
    });
  const addOwn = (event: FormEvent) => {
    event.preventDefault();
    void action.run(async () => {
      await request(`${base}/concepts/${concept.id}/manifestations/own`, "POST", { description: own });
      setOwn("");
      await onChanged();
    });
  };
  return (
    <section className="margin-section">
      <h2>How {concept.name || "this concept"} could show up</h2>
      {confirmed.length === 0 && suggested.length === 0 && (
        <p className="hint">Concrete ways it could appear on a screen. Drafts will say which one they use.</p>
      )}
      <ul className="manifestation-list">
        {confirmed.map((m) => (
          <li key={m.id}>
            <span className={m.source === "designer" ? "designer" : ""}>{m.description}</span>
            <button className="link" onClick={() => void patch(m.id, { status: "dismissed" })}>Remove</button>
          </li>
        ))}
      </ul>
      {suggested.map((m) => (
        <SuggestedManifestation key={m.id} description={m.description}
          onConfirm={(description) => void patch(m.id, { status: "confirmed", ...(description !== m.description ? { description } : {}) })}
          onDismiss={() => void patch(m.id, { status: "dismissed" })} />
      ))}
      <button
        className="button"
        disabled={asking.busy}
        onClick={() => void asking.run(async () => {
          await request(`${base}/concepts/${concept.id}/manifestations`, "POST");
          await onChanged();
        })}
      >
        {asking.busy ? <Thinking>Thinking of ways</Thinking> : "Suggest ways it could show up"}
      </button>
      <form className="inline-form" onSubmit={addOwn}>
        <input className="input designer" aria-label="Your own way it shows up" placeholder="or write your own" value={own} onChange={(e) => setOwn(e.target.value)} />
        {own.trim() && <button className="button">Add</button>}
      </form>
      {(asking.error || action.error) && <p className="error">{asking.error ?? action.error}</p>}
    </section>
  );
}

function SuggestedManifestation({ description, onConfirm, onDismiss }: { description: string; onConfirm: (d: string) => void; onDismiss: () => void }) {
  const [text, setText] = useState(description);
  return (
    <article className="question">
      <textarea className="input" aria-label="Suggested way it shows up" rows={2} value={text} onChange={(e) => setText(e.target.value)} />
      <div className="margin-actions">
        <button className="button" onClick={() => onConfirm(text)}>Keep</button>
        <button className="button quiet" onClick={onDismiss}>No</button>
      </div>
    </article>
  );
}
