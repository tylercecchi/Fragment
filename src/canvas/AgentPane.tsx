import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  LAYERS, LAYER_ORDER, planFrames, type AgentProcess, type ProcessCite, type ProcessPart, type ScreenDetail, type ScreenSummary, type Thread,
} from "../../shared/types";
import { request, useAction, useResource } from "../api";
import { Icon } from "../icons";

/**
 * The agent's work, beside the notes it comes from. Everything here is read from those notes:
 * what the screen is, what it has to achieve, what's still open, the rules every design must
 * pass, and how the work goes. Hover anything to see the notes it stands on; click it to put
 * it in your own words. The designer's turns happen in the screen's rounds.
 */
export function AgentPane({ projectId, screens, thread, onHighlight, onHide }: {
  projectId: string;
  screens: ScreenSummary[];
  thread: Thread;
  onHighlight: (noteIds: string[]) => void;
  onHide: () => void;
}) {
  const base = `/api/projects/${projectId}`;
  const key = `fragment.agentScreen.${projectId}`;
  const [chosen, setChosen] = useState(() => localStorage.getItem(key));
  const screen = screens.find((s) => s.id === chosen) ?? screens[screens.length - 1] ?? null;
  const choose = (id: string) => {
    localStorage.setItem(key, id);
    setChosen(id);
  };
  return (
    <aside className="agent-pane" aria-label="Agent work">
      <header className="margin-head">
        <h1>Agent work</h1>
        <button className="icon-button" onClick={onHide} aria-label="Hide agent work" title="Hide agent work">
          <Icon name="close" />
        </button>
      </header>
      {screen ? (
        <>
          <label className="agent-screen">
            <span>On</span>
            <select value={screen.id} onChange={(e) => choose(e.target.value)}>
              {screens.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </select>
          </label>
          <ScreenWork key={`${screen.id}:${thread.id}`} base={base} projectId={projectId} screen={screen} thread={thread} onHighlight={onHighlight} />
        </>
      ) : (
        <p className="hint">An agent works on a screen, from these notes. Make a screen first with New screen.</p>
      )}
    </aside>
  );
}

const ACTIVE = ["designing", "running", "finishing"];
const noteIds = (cites: ProcessCite[]) => [...new Set(cites.flatMap((c) => (c.noteId ? [c.noteId] : [])))];

interface Ctx {
  base: string;
  process: AgentProcess;
  locked: boolean;
  reload: () => Promise<void>;
  onHighlight: (ids: string[]) => void;
}

function ScreenWork({ base, projectId, screen, thread, onHighlight }: {
  base: string; projectId: string; screen: ScreenSummary; thread: Thread; onHighlight: (ids: string[]) => void;
}) {
  const { data, error, reload } = useResource<ScreenDetail>(`${base}/screens/${screen.id}?thread=${thread.id}`, (d) => ACTIVE.includes(d.process?.status ?? ""));
  const action = useAction();
  const goToScreen = () => {
    window.location.hash = `#/p/${projectId}/s/${screen.id}`;
  };
  const draft = (fromProcessId?: string) =>
    action.run(async () => {
      await request(`${base}/screens/${screen.id}/processes`, "POST", { threadId: thread.id, fromProcessId });
      await reload();
    });
  if (error) return <p className="error">{error}</p>;
  if (!data) return null;
  const process = data.process;

  if (!process || (process.status === "failed" && process.layers.length === 0)) {
    return (
      <div className="agent-body">
        <p className="agent-lede">
          An agent can design {screen.name} with you. It reads your notes for what the screen is and has to achieve, then works in steps, from
          finding a direction to finished, correct designs. You choose at every step.
        </p>
        <button className="button primary" disabled={action.busy} onClick={() => void draft()}>Read my notes for it</button>
        {(action.error || process?.error) && <p className="error">{action.error ?? process?.error}</p>}
      </div>
    );
  }
  if (process.status === "designing" && process.layers.length === 0) {
    return <div className="agent-body"><p className="waiting">Reading your notes.</p></div>;
  }

  const ctx: Ctx = { base, process, locked: ACTIVE.includes(process.status), reload, onHighlight };
  const round = data.rounds.find((r) => r.id === process.roundId);
  const first = process.layers.find((l) => l.included);
  const begin = () =>
    action.run(async () => {
      await request(`${base}/processes/${process.id}/turn`, "POST", { action: "begin" });
      localStorage.setItem(`fragment.agent.${screen.id}`, "off");
      goToScreen();
    });

  return (
    <div className="agent-body">
      <div className="agent-now">
        <p className={`agent-status ${["designing", "running", "finishing"].includes(process.status) ? "thinking" : ""}`}>{statusLine(process, round?.number)}</p>
        <div className="agent-actions">
          {process.status === "ready" && first && (
            <button className="button primary" disabled={action.busy} onClick={() => void begin()}>Start: {LAYERS[first.key].name}</button>
          )}
          {process.status === "waiting" && <button className="button primary" onClick={goToScreen}>Take your turn</button>}
          {process.status === "running" && <button className="button" onClick={goToScreen}>Watch it on {screen.name}</button>}
          {process.status === "done" && process.finding && (
            <button className="button primary" disabled={action.busy} onClick={() => void draft(process.id)}>Build on what it found</button>
          )}
        </div>
        {(action.error || process.error) && <p className="error">{action.error ?? process.error}</p>}
      </div>

      {process.finding && (
        <Section title="What it found">
          <p className="agent-text">{process.finding.summary}</p>
          {process.finding.open.length > 0 && <p className="agent-meta">Still open: {process.finding.open.join("; ")}</p>}
        </Section>
      )}

      <Section title="The concept" hint={process.concept.source === "designer" ? "Yours" : "From your notes"}>
        <Concept ctx={ctx} />
      </Section>

      <Section title="Goals">
        <ul className="agent-list">
          {process.goals.map((g) => (
            <Item key={g.id} ctx={ctx} cites={g.cites} mine={g.source === "designer"} text={g.text}
              onSave={(text) => request(`${base}/processes/${process.id}/goals/${g.id}`, "PATCH", { text })}
              onRemove={() => request(`${base}/processes/${process.id}/goals/${g.id}`, "DELETE")} />
          ))}
        </ul>
        <Add ctx={ctx} label="Add a goal" placeholder="What the design has to achieve" onAdd={(text) => request(`${base}/processes/${process.id}/goals`, "POST", { text })} />
      </Section>

      <Questions ctx={ctx} />
      <Rules ctx={ctx} />
      <Steps ctx={ctx} />

      {process.thin && <p className="agent-thin"><strong>Your notes don’t say:</strong> {process.thin}</p>}
      <Footer ctx={ctx} onFresh={() => void draft()} />
    </div>
  );
}

function statusLine(process: AgentProcess, round?: number): string {
  const layer = process.layer ? LAYERS[process.layer].name : "";
  switch (process.status) {
    case "designing": return "Rereading your notes.";
    case "ready": return "Here’s what it read in your notes. Change anything, then start.";
    case "running": return `Working on ${layer}${round ? ` (round ${round})` : ""}. You’ll see the best of it.`;
    case "waiting": return `Your turn: ${layer}.`;
    case "finishing": return "Writing up what it found.";
    case "done": return "Done.";
    default: return process.error ?? "";
  }
}

function Section({ title, hint, children }: { title: string; hint?: string; children: ReactNode }) {
  return (
    <section className="agent-section">
      <h2>{title}{hint && <span className="agent-hint">{hint}</span>}</h2>
      {children}
    </section>
  );
}

function Concept({ ctx }: { ctx: Ctx }) {
  const { process, base } = ctx;
  return (
    <EditableText ctx={ctx} text={process.concept.text} mine={process.concept.source === "designer"} cites={process.concept.cites} large
      empty="What this screen is"
      onSave={(concept) => request(`${base}/processes/${process.id}`, "PATCH", { concept })} />
  );
}

/** Text that lights up its notes on hover and becomes the designer's when they rewrite it. */
function EditableText({ ctx, text, mine, cites, onSave, empty, large }: {
  ctx: Ctx; text: string; mine: boolean; cites: ProcessCite[]; onSave: (text: string) => Promise<unknown>; empty?: string; large?: boolean;
}) {
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState(text);
  const action = useAction();
  const area = useRef<HTMLTextAreaElement>(null);
  useEffect(() => setValue(text), [text]);
  useEffect(() => {
    if (editing && area.current) {
      area.current.focus();
      area.current.setSelectionRange(area.current.value.length, area.current.value.length);
    }
  }, [editing]);
  const save = () =>
    void action.run(async () => {
      if (value.trim() && value.trim() !== text) {
        await onSave(value.trim());
        await ctx.reload();
      }
      setEditing(false);
    });
  if (editing) {
    return (
      <div className="agent-edit">
        <textarea ref={area} className="input designer" rows={large ? 3 : 2} value={value} onChange={(e) => setValue(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); save(); }
            if (e.key === "Escape") { setValue(text); setEditing(false); }
          }} />
        <div className="agent-edit-actions">
          <button className="button" disabled={action.busy} onClick={save}>Save</button>
          <button className="button quiet" onClick={() => { setValue(text); setEditing(false); }}>Cancel</button>
          {!mine && <span className="agent-meta">Saving makes it yours.</span>}
        </div>
        {action.error && <p className="error">{action.error}</p>}
      </div>
    );
  }
  return (
    <button className={`agent-text-button ${large ? "large" : ""} ${mine ? "designer" : ""}`} disabled={ctx.locked}
      onMouseEnter={() => ctx.onHighlight(noteIds(cites))} onMouseLeave={() => ctx.onHighlight([])}
      onFocus={() => ctx.onHighlight(noteIds(cites))} onBlur={() => ctx.onHighlight([])}
      onClick={() => setEditing(true)} title={cites.length ? "Stands on the notes now lit up. Click to change." : "Click to change."}>
      {text || <span className="agent-meta">{empty}</span>}
    </button>
  );
}

/** One line of a list: lit notes on hover, rewritten on click, removed with ×. */
function Item({ ctx, text, mine, cites, onSave, onRemove, children }: {
  ctx: Ctx; text: string; mine: boolean; cites: ProcessCite[]; onSave: (text: string) => Promise<unknown>; onRemove: () => Promise<unknown>; children?: ReactNode;
}) {
  const action = useAction();
  return (
    <li className="agent-item">
      <div className="agent-item-row">
        <EditableText ctx={ctx} text={text} mine={mine} cites={cites} onSave={onSave} />
        {!ctx.locked && (
          <button className="icon-button agent-remove" aria-label={`Remove “${text}”`} title="Remove" disabled={action.busy}
            onClick={() => void action.run(async () => { await onRemove(); await ctx.reload(); })}>
            <Icon name="close" />
          </button>
        )}
      </div>
      {children}
      {action.error && <p className="error">{action.error}</p>}
    </li>
  );
}

function Add({ ctx, label, placeholder, onAdd }: { ctx: Ctx; label: string; placeholder: string; onAdd: (text: string) => Promise<unknown> }) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  const action = useAction();
  if (ctx.locked) return null;
  if (!open) return <button className="link agent-add" onClick={() => setOpen(true)}><Icon name="plus" /> {label}</button>;
  return (
    <form className="agent-edit" onSubmit={(e) => {
      e.preventDefault();
      if (!text.trim()) return;
      void action.run(async () => { await onAdd(text.trim()); await ctx.reload(); setText(""); setOpen(false); });
    }}>
      <input className="input designer" autoFocus placeholder={placeholder} value={text} onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => e.key === "Escape" && setOpen(false)} />
      <div className="agent-edit-actions">
        <button className="button" disabled={action.busy || !text.trim()}>Add</button>
        <button type="button" className="button quiet" onClick={() => setOpen(false)}>Cancel</button>
      </div>
      {action.error && <p className="error">{action.error}</p>}
    </form>
  );
}

const partSave = (ctx: Ctx, p: ProcessPart) => (title: string) => request(`${ctx.base}/processes/${ctx.process.id}/parts/${p.id}`, "PATCH", { title });
const partOff = (ctx: Ctx, p: ProcessPart) => () => request(`${ctx.base}/processes/${ctx.process.id}/parts/${p.id}`, "PATCH", { included: false });

/** What the notes leave open: questions the directions answer, and ones only the designer can. */
function Questions({ ctx }: { ctx: Ctx }) {
  const { process, base } = ctx;
  const items = process.parts.filter((p) => p.included && (p.kind === "question" || p.kind === "pause"));
  const action = useAction();
  return (
    <Section title="Open questions">
      {items.length === 0 && <p className="agent-meta">Your notes don’t leave anything open.</p>}
      <ul className="agent-list">
        {items.map((p) => (
          <Item key={p.id} ctx={ctx} text={p.title} mine={p.source === "designer"} cites={p.cites} onSave={partSave(ctx, p)} onRemove={partOff(ctx, p)}>
            {p.kind === "pause" ? (
              <div className="agent-options" role="radiogroup" aria-label={p.title}>
                {p.options.map((o) => (
                  <button key={o} role="radio" aria-checked={p.answer === o} className={`chip ${p.answer === o ? "is-on" : ""}`} disabled={ctx.locked || action.busy}
                    onClick={() => void action.run(async () => {
                      await request(`${base}/processes/${process.id}/parts/${p.id}`, "PATCH", { answer: p.answer === o ? null : o });
                      await ctx.reload();
                    })}>
                    {o}
                  </button>
                ))}
                {!p.answer && <span className="agent-meta">Yours to answer, or the agent tries each.</span>}
              </div>
            ) : (
              <span className="agent-meta">The directions take positions on it.</span>
            )}
          </Item>
        ))}
      </ul>
      <Add ctx={ctx} label="Add a question" placeholder="Something still undecided"
        onAdd={(title) => request(`${base}/processes/${process.id}/parts`, "POST", { kind: "question", title, detail: "" })} />
    </Section>
  );
}

/** What every design must pass, and who judges it. */
function Rules({ ctx }: { ctx: Ctx }) {
  const { process, base } = ctx;
  const items = process.parts.filter((p) => p.included && (p.kind === "gate" || p.kind === "loop" || p.kind === "check"));
  const action = useAction();
  const toggle = (p: ProcessPart) =>
    action.run(async () => {
      await request(`${base}/processes/${process.id}/parts/${p.id}`, "PATCH", { owner: p.owner === "designer" ? "agent" : "designer" });
      await ctx.reload();
    });
  return (
    <Section title="Rules">
      <ul className="agent-list">
        {items.map((p) => (
          <Item key={p.id} ctx={ctx} text={p.title} mine={p.source === "designer"} cites={p.cites} onSave={partSave(ctx, p)} onRemove={partOff(ctx, p)}>
            <span className="agent-meta">
              {p.layer ? `At ${LAYERS[p.layer].name}. ` : ""}
              <button className="link agent-owner" disabled={ctx.locked || action.busy} onClick={() => void toggle(p)}
                title={p.owner === "designer" ? "Hand it to the agent to check" : "Judge it yourself"}>
                {p.owner === "designer" ? "You judge it" : "The agent checks it"}
              </button>
            </span>
          </Item>
        ))}
      </ul>
      <Add ctx={ctx} label="Add a rule" placeholder="Something no design may do"
        onAdd={(title) => request(`${base}/processes/${process.id}/parts`, "POST", { kind: "gate", title, detail: `Fails if: ${title}` })} />
    </Section>
  );
}

/** How the work goes: the layers in use, top to bottom, with a turn for the designer after each. */
function Steps({ ctx }: { ctx: Ctx }) {
  const { process, base } = ctx;
  const action = useAction();
  const included = process.layers.filter((l) => l.included);
  const left = process.layers.filter((l) => !l.included);
  const atIndex = included.findIndex((l) => l.key === process.layer);
  const frames = planFrames(process.parts);
  const states = process.parts.filter((p) => p.included && (p.kind === "structure" || p.kind === "fork"));
  const setLayer = (key: string, body: object) =>
    action.run(async () => {
      await request(`${base}/processes/${process.id}/layers/${key}`, "PATCH", body);
      await ctx.reload();
    });
  return (
    <Section title="How it works">
      <p className="agent-meta">At each step the agent makes four, keeps the best two, and stops for you to choose.</p>
      <ol className="agent-layers">
        {included.map((l, i) => {
          const state = process.status === "done" && i <= atIndex ? "past" : i === atIndex ? "now" : atIndex >= 0 && i < atIndex ? "past" : "ahead";
          return (
            <li key={l.key} className={`agent-layer is-${state}`} aria-current={state === "now" ? "step" : undefined}>
              <span className="agent-dot" aria-hidden="true">{state === "past" ? <Icon name="check" /> : null}</span>
              <span className="agent-layer-text">
                <span className="agent-layer-head">
                  <strong>{LAYERS[l.key].name}</strong>
                  {!ctx.locked && included.length > 1 && (
                    <button className="icon-button agent-remove" aria-label={`Leave out ${LAYERS[l.key].name}`} title="Leave out" disabled={action.busy}
                      onClick={() => void setLayer(l.key, { included: false })}>
                      <Icon name="close" />
                    </button>
                  )}
                </span>
                <EditableText ctx={ctx} text={l.goal} mine={l.source === "designer"} cites={l.cites}
                  onSave={(goal) => request(`${base}/processes/${process.id}/layers/${l.key}`, "PATCH", { goal })} />
                {l.key === "states" && frames.length > 0 && (
                  <span className="agent-meta">{states.map((p) => p.values.join(", ")).join(" × ")}: {frames.length} designs</span>
                )}
              </span>
            </li>
          );
        })}
      </ol>
      {left.length > 0 && !ctx.locked && (
        <p className="agent-meta agent-left">
          Left out:{" "}
          {left.sort((a, b) => LAYER_ORDER.indexOf(a.key) - LAYER_ORDER.indexOf(b.key)).map((l) => (
            <button key={l.key} className="chip" disabled={action.busy} onClick={() => void setLayer(l.key, { included: true })} title={LAYERS[l.key].does}>
              <Icon name="plus" /> {LAYERS[l.key].name}
            </button>
          ))}
        </p>
      )}
      {action.error && <p className="error">{action.error}</p>}
    </Section>
  );
}

function Footer({ ctx, onFresh }: { ctx: Ctx; onFresh: () => void }) {
  const { process, base } = ctx;
  const [text, setText] = useState("");
  const action = useAction();
  const [copied, setCopied] = useState(false);
  const copy = () =>
    action.run(async () => {
      const response = await fetch(`${base}/processes/${process.id}/handoff`);
      if (!response.ok) throw new Error("Couldn't write the brief.");
      await navigator.clipboard.writeText(await response.text());
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    });
  return (
    <section className="agent-section agent-footer">
      <form className="agent-edit" onSubmit={(e) => {
        e.preventDefault();
        void action.run(async () => {
          await request(`${base}/processes/${process.id}/revise`, "POST", { instruction: text });
          setText("");
          await ctx.reload();
        });
      }}>
        <textarea className="input designer" rows={2} placeholder="Ask for changes: “Skip Direction, it’s settled.”" value={text}
          disabled={ctx.locked} onChange={(e) => setText(e.target.value)} aria-label="Ask for changes" />
        {text.trim() && <div className="agent-edit-actions"><button className="button" disabled={ctx.locked || action.busy}>Revise</button></div>}
      </form>
      <div className="agent-links">
        <button className="link" disabled={action.busy} onClick={() => void copy()}>{copied ? "Copied" : "Copy as a brief for another agent"}</button>
        <button className="link" disabled={ctx.locked} onClick={onFresh}>Read my notes again</button>
      </div>
      {action.error && <p className="error">{action.error}</p>}
    </section>
  );
}
