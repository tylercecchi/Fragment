import { useEffect, useMemo, useState, type FormEvent } from "react";
import type { Bookmark, Fidelity, Flow, Note, NotePlan, Project, SavedPart, ScreenDetail, ScreenKind, Thread } from "../shared/types";
import { request, useAction, useResource } from "./api";
import { excerpt, Thinking } from "./util";

/**
 * Control: how much the agent does before handing back. Review: it proposes interpretations
 * for you to approve. Draw: it draws, and you react. Autopilot (on a screen): it works through
 * a queue of round goals on its own, picking between rounds and saying why.
 */
export function FlowSetting({ project, onChange, inline, autopilot, onAutopilot }: {
  project: Project; onChange: () => void; inline?: boolean; autopilot?: boolean; onAutopilot?: (on: boolean) => void;
}) {
  // Answers the click at once. Waiting for the server would make the radio snap back first.
  const [flow, setFlow] = useState(project.flow);
  const set = async (next: Flow) => {
    setFlow(next);
    onAutopilot?.(false);
    await request(`/api/projects/${project.id}`, "PATCH", { flow: next });
    onChange();
  };
  return (
    <fieldset className={`segmented ${inline ? "segmented-inline" : ""}`}>
      <legend title="How much the agent does before handing back to you">Control</legend>
        <div className="segmented-track">
      <label title="The agent proposes interpretations; you approve them before anything is drawn">
        <input type="radio" name="flow" checked={!autopilot && flow === "review"} onChange={() => void set("review")} />
        <span>Review</span>
      </label>
      <label title="The agent draws; you react">
        <input type="radio" name="flow" checked={!autopilot && flow === "immediate"} onChange={() => void set("immediate")} />
        <span>Draw</span>
      </label>
      {onAutopilot && (
        <label title="The agent works through a queue of round goals, picking between rounds and saying why">
          <input type="radio" name="flow" checked={!!autopilot} onChange={() => onAutopilot(true)} />
          <span>Autopilot</span>
        </label>
      )}
        </div>
    </fieldset>
  );
}

/**
 * How finished a thread's drafts are. Chosen when a screen or thread starts, and changeable on the
 * screen for the thread in view. Wireframes are the default: structure first, visual design later.
 */
export function FidelitySetting({ value, onChange, inline, name = "fidelity" }: {
  /** Returns false if the choice wasn't saved, so the switch goes back to what is. */
  value: Fidelity; onChange: (next: Fidelity) => void | Promise<boolean>; inline?: boolean; name?: string;
}) {
  // Answers the click at once, and follows the value when it changes elsewhere.
  const [shown, setShown] = useState(value);
  useEffect(() => setShown(value), [value]);
  const choose = (next: Fidelity) => {
    setShown(next);
    void Promise.resolve(onChange(next)).then((saved) => saved === false && setShown(value));
  };
  return (
    <fieldset className={`segmented ${inline ? "segmented-inline" : ""}`}>
      <legend title="How finished this thread's drafts are. Drafts already drawn stay as they are.">Fidelity</legend>
      <div className="segmented-track">
        <label title="Layout, grid, structure, type and copy, in greys. No opinion on visual design: that's for whoever designs it next">
          <input type="radio" name={name} checked={shown === "wireframe"} onChange={() => choose("wireframe")} />
          <span>Wireframe</span>
        </label>
        <label title="The real screen, complete and at its real size, drawn entirely in thin lines: no fills, no visual design">
          <input type="radio" name={name} checked={shown === "blueprint"} onChange={() => choose("blueprint")} />
          <span>Outline</span>
        </label>
        <label title="The whole screen, visual design included, following every style default">
          <input type="radio" name={name} checked={shown === "full"} onChange={() => choose("full")} />
          <span>Full</span>
        </label>
      </div>
    </fieldset>
  );
}

interface CallFormProps {
  project: Project;
  notes: Note[];
  onProjectChange: () => void;
  onCalled: (screenId: string) => void;
  /** Leaves without making a screen, back to where the designer came from. */
  onCancel: () => void;
  onShowNote: (id: string) => void;
  /** Make a screen or a flow. The form can switch between them. */
  kind: ScreenKind;
  /** For a flow started from a design: the design its first step is. */
  fromDraftId: string | null;
}

export function CallForm({ project, notes, onProjectChange, onCalled, onCancel, onShowNote, kind: initialKind, fromDraftId }: CallFormProps) {
  // Escape leaves the form, unless a dialog or menu on top of it is open.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !document.querySelector("dialog[open], [aria-expanded=\"true\"]") && !e.defaultPrevented) onCancel();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onCancel]);
  const [kind, setKind] = useState<ScreenKind>(fromDraftId ? "flow" : initialKind);
  const isFlow = kind === "flow";
  const startsFrom = useResource<{ id: string; name: string; screenshotUrl: string | null }>(
    isFlow && fromDraftId ? `/api/projects/${project.id}/drafts/${fromDraftId}/summary` : null,
  );
  const [name, setName] = useState("");
  const [purpose, setPurpose] = useState("");
  const [plan, setPlan] = useState<NotePlan | null>(null);
  const [included, setIncluded] = useState<Set<string>>(new Set());
  const [references, setReferences] = useState<string[]>([]);
  const [partRefs, setPartRefs] = useState<string[]>([]);
  // The screen's first thread starts at this fidelity. It starts as the last one chosen.
  const [fidelity, setFidelity] = useState<Fidelity>(project.fidelity);
  const planning = useAction();
  const calling = useAction();
  const base = `/api/projects/${project.id}`;
  const bookmarks = useResource<Bookmark[]>(`${base}/bookmarks`);
  const parts = useResource<SavedPart[]>(`${base}/parts`);

  const usable = notes.filter((n) => n.kind !== "inspiration" && (n.text.trim() || n.attachments.length || n.fromTangent));

  const submitName = (event: FormEvent) => {
    event.preventDefault();
    void planning.run(async () => {
      const result = await request<NotePlan>(`${base}/screens/plan`, "POST", { name, purpose });
      setPlan(result);
      setIncluded(new Set(result.plannedNoteIds));
    });
  };

  const call = () =>
    calling.run(async () => {
      const usableIds = usable.map((n) => n.id);
      const detail = await request<ScreenDetail>(`${base}/screens`, "POST", {
        name,
        purpose,
        includedNoteIds: usableIds.filter((id) => included.has(id)),
        excludedNoteIds: usableIds.filter((id) => !included.has(id)),
        referenceDraftIds: references,
        referencePartIds: partRefs,
        fidelity,
        kind,
        fromDraftId: isFlow ? fromDraftId : null,
      });
      onCalled(detail.screen.id);
    });

  const starting = isFlow && !!startsFrom.data;
  const canCall = usable.some((n) => included.has(n.id)) || references.length > 0 || partRefs.length > 0 || starting;
  const hasMaterial = usable.length > 0 || (bookmarks.data?.length ?? 0) > 0 || (parts.data?.length ?? 0) > 0 || starting;

  return (
    <div className="call">
      <h1>{isFlow ? "New flow" : "New screen"}</h1>
      <form onSubmit={submitName} className="call-form">
        <fieldset className="segmented">
          <legend title="A screen is one view. A flow is a task, drawn as a strip of steps.">Make</legend>
          <div className="segmented-track">
            <label title="One view of the product">
              <input type="radio" name="kind" checked={!isFlow} onChange={() => setKind("screen")} />
              <span>Screen</span>
            </label>
            <label title="A task, drawn as a strip of 3 to 6 steps">
              <input type="radio" name="kind" checked={isFlow} onChange={() => setKind("flow")} />
              <span>Flow</span>
            </label>
          </div>
        </fieldset>
        {/* How finished the new screen's first round is: chosen up front, with what to make. */}
        <FidelitySetting value={fidelity} onChange={setFidelity} name="call-fidelity" />
        {starting && startsFrom.data && (
          <div className="flow-start">
            {startsFrom.data.screenshotUrl && <img src={startsFrom.data.screenshotUrl} alt="" />}
            <p><span className="input-label">Starts from</span> {startsFrom.data.name}. The flow’s first step is this design.</p>
          </div>
        )}
        <label className="field">
          <span>Name</span>
          <input
            className="input designer"
            value={name}
            placeholder={isFlow ? "Move money between accounts" : "Home"}
            autoFocus
            required
            onChange={(e) => {
              setName(e.target.value);
              setPlan(null);
            }}
          />
        </label>
        <label className="field">
          <span>{isFlow ? "The task it takes someone through, in one line" : "Purpose, in one line"}</span>
          <input
            className="input designer"
            value={purpose}
            placeholder={isFlow ? "Get money from savings into checking" : "The first thing you see when you open the app"}
            required
            onChange={(e) => {
              setPurpose(e.target.value);
              setPlan(null);
            }}
          />
        </label>
        {!plan && (
          <div className="actions">
            <button className="button primary" disabled={planning.busy || !hasMaterial}>
              {planning.busy ? <Thinking>Choosing notes</Thinking> : "Choose notes"}
            </button>
            <button type="button" className="button quiet" onClick={onCancel}>Cancel</button>
            {!hasMaterial && <span className="hint">Write at least one note first.</span>}
            {planning.error && <p className="error">{planning.error}</p>}
          </div>
        )}
      </form>

      {plan && (
        <NotePicker
          notes={usable}
          allNotes={notes}
          onShowNote={onShowNote}
          included={included}
          planned={plan.plannedNoteIds}
          onChange={setIncluded}
          intro={plan.fallbackReason}
        />
      )}
      {plan && (
        <BookmarkPicker
          bookmarks={bookmarks.data ?? []}
          parts={parts.data ?? []}
          selected={references}
          selectedParts={partRefs}
          onChange={(drafts, partIds) => {
            setReferences(drafts);
            setPartRefs(partIds);
          }}
        />
      )}

      {plan && (
        <div className="call-confirm">
          <FlowSetting project={project} onChange={onProjectChange} />
          <div className="actions">
            <button className="button primary" onClick={() => void call()} disabled={calling.busy || !canCall}>
              {project.flow === "review" ? "Write interpretations" : "Draw 4 drafts"}
            </button>
            <button type="button" className="button quiet" onClick={onCancel}>Cancel</button>
            <span className="hint">It starts with a thread of its own, Main. Add more threads on the screen.</span>
            {!canCall && <span className="hint">Include at least one note or bookmark.</span>}
            {calling.error && <p className="error">{calling.error}</p>}
          </div>
        </div>
      )}
    </div>
  );
}

interface NotePickerProps {
  notes: Note[];
  /** Every note in the project, to find the image a kept inspiration aspect came from, and kept tangents not yet written. */
  allNotes?: Note[];
  /** Opens a note on the canvas, to write a kept tangent in the designer's words. */
  onShowNote?: (id: string) => void;
  included: Set<string>;
  /** Listed first, under "Using". The rest go under a separate heading. */
  planned: string[];
  onChange: (next: Set<string>) => void;
  intro?: string | null;
  otherHeading?: string;
}

/** Keeps its grouping stable while toggling, so a note doesn't jump away from the cursor. */
export function NotePicker({ notes, allNotes = notes, onShowNote, included, planned, onChange, intro, otherHeading = "Not planned" }: NotePickerProps) {
  const plannedSet = useMemo(() => new Set(planned), [planned]);
  const first = notes.filter((n) => plannedSet.has(n.id));
  const rest = notes.filter((n) => !plannedSet.has(n.id));
  const toggle = (id: string) => {
    const next = new Set(included);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    onChange(next);
  };
  const row = (note: Note) => (
    <label key={note.id} className="pick-row">
      <input type="checkbox" checked={included.has(note.id)} onChange={() => toggle(note.id)} />
      <span className="designer">{excerpt(note, 200)}</span>
      {note.attachments[0] && <img src={note.attachments[0].url} alt="" />}
    </label>
  );
  // Notes that carry a picture are style references: they shape how it looks, not what it does.
  const picture = (n: Note) =>
    n.attachments[0]?.url ?? (n.fromInspiration ? allNotes.find((m) => m.id === n.fromInspiration!.inspirationId)?.attachments[0]?.url : undefined);
  const isStyle = (n: Note) => picture(n) !== undefined;
  // Kept tangents not yet written: usable as they are, in the model's words, or written up first.
  const isUnwritten = (n: Note) => !!n.fromTangent && !n.text.trim() && n.attachments.length === 0;
  const unwritten = notes.filter(isUnwritten);
  const style = notes.filter(isStyle);
  const firstText = first.filter((n) => !isStyle(n) && !isUnwritten(n));
  const restText = rest.filter((n) => !isStyle(n) && !isUnwritten(n));
  const tile = (note: Note) => (
    <label key={note.id} className={`style-tile ${included.has(note.id) ? "is-on" : ""}`} title={excerpt(note, 200)}>
      <img src={picture(note)} alt="" />
      <span className="style-tile-check">
        <input type="checkbox" checked={included.has(note.id)} onChange={() => toggle(note.id)} />
        <span className="designer">{excerpt(note, 60) || "Untitled reference"}</span>
      </span>
    </label>
  );
  return (
    <div className="picker">
      {intro && <p className="hint">{intro}</p>}
      {style.length > 0 && (
        <section className="picker-group">
          <h2>Style notes</h2>
          <p className="hint">Notes with a visual reference, including what you kept from inspiration images. They guide how the designs look.</p>
          <div className="style-tiles">{style.map(tile)}</div>
        </section>
      )}
      {firstText.length > 0 && <h2>{style.length > 0 ? "Other notes this screen will use" : "Notes this screen will use"}</h2>}
      {firstText.map(row)}
      {restText.length > 0 && <h2>{otherHeading}</h2>}
      {restText.map(row)}
      {unwritten.length > 0 && (
        <section className="picker-group unwritten">
          <h2>Kept tangents</h2>
          <p className="hint">Use one as it is, in the model’s words, or write it in your own words first.</p>
          {unwritten.map((note) => (
            <label key={note.id} className="pick-row is-unwritten">
              <input type="checkbox" checked={included.has(note.id)} onChange={() => toggle(note.id)} />
              <span className="unwritten-text"><span className="model-tag">Model’s words</span> {note.fromTangent!.text}</span>
              {onShowNote && <button type="button" className="link" onClick={(e) => { e.preventDefault(); onShowNote(note.id); }}>Write it</button>}
            </label>
          ))}
        </section>
      )}
    </div>
  );
}

/** Bookmarked drafts and saved parts, to give a screen's rounds as reference. */
export function BookmarkPicker({ bookmarks, parts, selected, selectedParts, onChange }: {
  bookmarks: Bookmark[];
  parts: SavedPart[];
  selected: string[];
  selectedParts: string[];
  onChange: (drafts: string[], parts: string[]) => void;
}) {
  if (bookmarks.length === 0 && parts.length === 0) return null;
  const flip = (list: string[], id: string) => (list.includes(id) ? list.filter((x) => x !== id) : [...list, id]);
  return (
    <div className="picker">
      <h2>Bookmarks and saved parts to use as reference</h2>
      {bookmarks.map((b) => (
        <label key={b.id} className="pick-row">
          <input type="checkbox" checked={selected.includes(b.draftId)} onChange={() => onChange(flip(selected, b.draftId), selectedParts)} />
          <span>
            <span className="bookmark-name">{b.screenName}, {b.letter} of round {b.roundNumber}</span>
            <span className="bookmark-label"> {b.label}</span>
          </span>
          {b.screenshotUrl && <img src={b.screenshotUrl} alt="" className="bookmark-pick-thumb" />}
        </label>
      ))}
      {parts.map((p) => (
        <label key={p.id} className="pick-row">
          <input type="checkbox" checked={selectedParts.includes(p.id)} onChange={() => onChange(selected, flip(selectedParts, p.id))} />
          <span>
            <span className="bookmark-name">Part of {p.screenName}, {p.letter} of round {p.roundNumber}</span>
            {p.note && <span className="designer"> {p.note}</span>}
          </span>
          <img src={p.cropUrl} alt="" className="part-pick-thumb" />
        </label>
      ))}
    </div>
  );
}
