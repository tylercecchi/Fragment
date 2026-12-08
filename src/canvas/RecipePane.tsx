import { useEffect, useRef, useState, type ReactNode } from "react";
import type { Fidelity, RecipeItem, RecipeKind, ScreenSummary, Thread } from "../../shared/types";
import { request, useAction, useResource } from "../api";
import { Icon } from "../icons";

/**
 * A thread's approach: how its rounds work. The kinds of option every fresh round includes,
 * rules every design follows, and style defaults. Shaped here, or promoted from rounds.
 */
export function Approach({ projectId, thread, fidelity = "wireframe", items, reload, error }: {
  projectId: string; thread: Thread; fidelity?: Fidelity;
  /** The thread's approach, shared with the screen, so what's promoted from a round shows here at once. */
  items: RecipeItem[] | null; reload: () => Promise<void>; error: string | null;
}) {
  const base = `/api/projects/${projectId}`;
  const data = items;
  const screens = useResource<ScreenSummary[]>(`${base}/screens`);
  const restore = useAction();
  // What arrives while it's open (a rule made from direction, say) shows itself briefly.
  const seen = useRef<Set<string> | null>(null);
  const [fresh, setFresh] = useState<Set<string>>(() => new Set());
  useEffect(() => {
    if (!data) return;
    const ids = data.map((i) => i.id);
    const arrived = seen.current ? ids.filter((id) => !seen.current!.has(id)) : [];
    seen.current = new Set(ids);
    if (arrived.length === 0) return;
    setFresh(new Set(arrived));
    const t = setTimeout(() => setFresh(new Set()), 2000);
    return () => clearTimeout(t);
  }, [data]);
  const ctx: Ctx = { base, threadId: thread.id, screens: screens.data ?? [], reload, fresh };
  const of = (kind: RecipeKind) => (data ?? []).filter((i) => i.kind === kind);
  return (
    <div className="agent-body approach">
      {error && <p className="error">{error}</p>}
      {data && (
        <>
          <Section ctx={ctx} kind="slot" title="Every fresh round includes" items={of("slot")}
            tip="Kinds of option a fresh round of four must have, one option each, such as one that pushes the idea to an extreme. Variations of a pick ignore these."
            empty="No set kinds of option. Add one, such as one that pushes the idea to an extreme."
            placeholder="One that…" />
          <Section ctx={ctx} kind="rule" title="Rules" items={of("rule")}
            tip="Firm instructions about what a design does or says. Every round follows them, as firmly as your notes. Write your own with Add, or promote a rejection, comment, point, or a choice the model made."
            empty="No rules yet. Add one, or make one from a rejection, a comment, or a choice the model made."
            placeholder="Something every design must or mustn’t do" polar />
          <Section ctx={ctx} kind="guide" title="Style defaults" items={of("guide")}
            tip="How designs look unless your notes say otherwise. Softer than rules: where a note asks for something here, the note wins. Starts with Fragment's list of clichés to avoid. Each is about the wireframe (layout, grid, structure, type, copy) or about visual design."
            empty="No style defaults. The model styles as it sees fit."
            placeholder="A look to use or avoid by default" polar
            // Fidelity decides what's shown: visual design only matters once designs are drawn in Full.
            groups={[
              { scope: "wireframe", title: "In the wireframes", moveHere: "Move to wireframes", hint: "Layout, grid, structure, type and copy. Followed in every round." },
              ...(fidelity === "full" ? [{ scope: "visual" as const, title: "For visual design", moveHere: "Move to visual design", hint: "Colour, shape and surface. Followed while Fidelity is Full." }] : []),
            ]}
 />
          <div className="agent-links">
            <button className="link" disabled={restore.busy} onClick={() => void restore.run(async () => {
              await request(`${base}/threads/${thread.id}/recipe/defaults`, "POST");
              await reload();
            })}>
              Bring back Fragment’s defaults
            </button>
          </div>
          {restore.error && <p className="error">{restore.error}</p>}
        </>
      )}
    </div>
  );
}

interface Ctx {
  base: string;
  threadId: string;
  screens: ScreenSummary[];
  reload: () => Promise<void>;
  /** Items that just arrived, to highlight. */
  fresh: Set<string>;
}

interface Group {
  scope: "wireframe" | "visual";
  title: string;
  /** The link that moves a default from the other group into this one. */
  moveHere: string;
  hint: string;
}

function Section({ ctx, kind, title, tip, items, empty, placeholder, polar, groups, hiddenNote }: {
  ctx: Ctx; kind: RecipeKind; title: string; tip?: string; items: RecipeItem[]; empty: string; placeholder: string; polar?: boolean;
  /** Style defaults come in two groups: about the wireframe, or about visual design (shown only at Full). */
  groups?: Group[];
  /** What's held back by the current Fidelity, in a line. */
  hiddenNote?: string;
}) {
  // With one group showing, its items are the section's: no group heading needed.
  const single = groups?.length === 1 ? groups[0] : null;
  if (single) items = items.filter((i) => i.scope === single.scope);
  return (
    <section className="agent-section">
      <h2 title={tip}>
        {title}
        {tip && <span className="tip" tabIndex={0} role="img" aria-label={tip} title={tip}>?</span>}
      </h2>
      {items.length === 0 && <p className="agent-meta">{empty}</p>}
      {groups && !single && items.length > 0 ? (
        groups.map((g) => {
          const mine = items.filter((i) => i.scope === g.scope);
          const other = groups.find((x) => x.scope !== g.scope);
          return (
            <div key={g.scope} className={`recipe-group is-${g.scope}`}>
              <h3 title={g.hint}>{g.title}<span className="tip" tabIndex={0} role="img" aria-label={g.hint} title={g.hint}>?</span></h3>
              {mine.length === 0 && <p className="agent-meta">None.</p>}
              <ByPolarity ctx={ctx} items={mine} polar={polar} move={other && { scope: other.scope, label: other.moveHere }} foldKey={`${ctx.threadId}:${kind}:${g.scope}`} />
            </div>
          );
        })
      ) : (
        <ByPolarity ctx={ctx} items={items} polar={polar} foldKey={`${ctx.threadId}:${kind}:${single?.scope ?? "all"}`} />
      )}
      <Add ctx={ctx} kind={kind} placeholder={placeholder} polar={polar} />
      {groups && !single && <p className="agent-meta">New ones go where their words suggest. Move any that land in the wrong group.</p>}
      {hiddenNote && <p className="agent-meta recipe-hidden-note">{hiddenNote}</p>}
    </section>
  );
}

/** Rules and defaults grouped under plain "Do" and "Don't" headings, rather than a coloured tag on every line. */
const POLARITIES: { value: RecipeItem["polarity"]; title: string }[] = [
  { value: "do", title: "Do" },
  { value: "dont", title: "Don’t" },
  { value: null, title: "Other instructions" },
];
function ByPolarity({ ctx, items, polar, move, foldKey }: {
  ctx: Ctx; items: RecipeItem[]; polar?: boolean; move?: { scope: "wireframe" | "visual"; label: string };
  /** Where this list's open and closed groups are remembered. */
  foldKey: string;
}) {
  if (!polar) return <ul className="agent-list">{items.map((i) => <Item key={i.id} ctx={ctx} item={i} move={move} />)}</ul>;
  return (
    <div className="polarity-tree">
      {POLARITIES.map((p) => {
        const mine = items.filter((i) => (i.polarity ?? null) === p.value);
        if (mine.length === 0) return null;
        return <PolarityGroup key={p.value ?? "plain"} title={p.title} value={p.value} storeKey={`${foldKey}:${p.value ?? "plain"}`} count={mine.length}>
          {mine.map((i) => <Item key={i.id} ctx={ctx} item={i} polar move={move} />)}
        </PolarityGroup>;
      })}
    </div>
  );
}

/** A Do or Don't group as a branch: a heading that opens and closes it, its items indented under a guide line. */
function PolarityGroup({ title, value, storeKey, count, children }: {
  title: string; value: RecipeItem["polarity"]; storeKey: string; count: number; children: ReactNode;
}) {
  const key = `fragment.harness.fold.${storeKey}`;
  const [open, setOpenState] = useState(() => localStorage.getItem(key) !== "closed");
  const setOpen = (next: boolean) => {
    localStorage.setItem(key, next ? "open" : "closed");
    setOpenState(next);
  };
  const id = `polarity-${storeKey.replace(/[^a-z0-9]+/gi, "-")}`;
  return (
    <div className={`polarity-group is-${value ?? "plain"} ${open ? "is-open" : "is-closed"}`}>
      <button className="polarity-heading" aria-expanded={open} aria-controls={id} onClick={() => setOpen(!open)}>
        <span className="polarity-chevron" aria-hidden="true"><Icon name="chevron" /></span>
        {title}
        {!open && <span className="polarity-count">{count}</span>}
      </button>
      {open && <ul id={id} className="agent-list polarity-items">{children}</ul>}
    </div>
  );
}

/** Where an item came from, shown at the top of its ⋯ menu. */
const sourceLine = (i: RecipeItem) =>
  i.source === "default" ? "Fragment’s default" : i.source === "promoted" ? `From ${i.origin ?? "a round"}` : "Yours";

/**
 * One rule or default: its words (click to change), where it came from when that's worth saying,
 * and a ⋯ menu for everything else. Nothing appears or moves on hover.
 */
function Item({ ctx, item, polar, move }: { ctx: Ctx; item: RecipeItem; polar?: boolean; move?: { scope: "wireframe" | "visual"; label: string } }) {
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(item.text);
  const [menu, setMenu] = useState(false);
  const action = useAction();
  const area = useRef<HTMLTextAreaElement>(null);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => setText(item.text), [item.text]);
  useEffect(() => {
    if (editing && area.current) {
      area.current.focus();
      area.current.setSelectionRange(area.current.value.length, area.current.value.length);
    }
  }, [editing]);
  useEffect(() => {
    if (!menu) return;
    const away = (e: PointerEvent) => { if (!box.current?.contains(e.target as Node)) setMenu(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") setMenu(false); };
    document.addEventListener("pointerdown", away);
    document.addEventListener("keydown", esc);
    return () => { document.removeEventListener("pointerdown", away); document.removeEventListener("keydown", esc); };
  }, [menu]);
  const patch = (body: object) =>
    action.run(async () => {
      setMenu(false);
      await request(`${ctx.base}/recipe/${item.id}`, "PATCH", body);
      await ctx.reload();
    });
  const save = () => void patch({ text }).then(() => setEditing(false));
  const screen = ctx.screens.find((s) => s.id === item.screenId);
  const source = sourceLine(item);
  const options: { label: string; run: () => void; danger?: boolean }[] = [
    { label: "Change the words", run: () => { setMenu(false); setEditing(true); } },
    ...(polar && item.polarity !== "do" ? [{ label: "Move to Do", run: () => void patch({ polarity: "do" }) }] : []),
    ...(polar && item.polarity !== "dont" ? [{ label: "Move to Don’t", run: () => void patch({ polarity: "dont" }) }] : []),
    ...(move ? [{ label: move.label, run: () => void patch({ scope: move.scope }) }] : []),
    ...(screen ? [{ label: "Use on every screen", run: () => void patch({ screenId: null }) }] : []),
    { label: "Remove", danger: true, run: () => void action.run(async () => {
      setMenu(false);
      await request(`${ctx.base}/recipe/${item.id}`, "DELETE");
      await ctx.reload();
    }) },
  ];

  return (
    <li className={`agent-item recipe-item ${ctx.fresh.has(item.id) ? "is-new" : ""}`}>
      <div className="agent-item-row">
        {editing ? (
          <div className="agent-edit">
            <textarea ref={area} className="input" rows={2} value={text} onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); save(); }
                if (e.key === "Escape") { setText(item.text); setEditing(false); }
              }} />
            <div className="agent-edit-actions">
              <button className="button" disabled={action.busy || !text.trim()} onClick={save}>Save</button>
              <button className="button quiet" onClick={() => { setText(item.text); setEditing(false); }}>Cancel</button>
            </div>
          </div>
        ) : (
          <button className="agent-text-button" onClick={() => setEditing(true)} title="Click to change">
            {item.text}
          </button>
        )}
        <div className="recipe-menu" ref={box}>
          <button className="icon-button recipe-more" aria-label={`More for “${item.text}”`} title="More" aria-haspopup="menu" aria-expanded={menu}
            disabled={action.busy} onClick={() => setMenu(!menu)}>
            <Icon name="more" />
          </button>
          {menu && (
            <ul className="menu recipe-menu-list" role="menu">
              <li role="none" className="recipe-menu-source">
                {source}{screen ? ` · only on ${screen.name}` : ""}
              </li>
              {options.map((o) => (
                <li key={o.label} role="none">
                  <button role="menuitem" className={`menu-item ${o.danger ? "is-danger" : ""}`} onClick={o.run}>{o.label}</button>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
      {action.error && <p className="error">{action.error}</p>}
    </li>
  );
}

function Add({ ctx, kind, placeholder, polar }: { ctx: Ctx; kind: RecipeKind; placeholder: string; polar?: boolean }) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  const [polarity, setPolarity] = useState<"do" | "dont">(kind === "guide" ? "dont" : "do");
  const action = useAction();
  if (!open) return <button className="link agent-add" onClick={() => setOpen(true)}><Icon name="plus" /> Add</button>;
  return (
    <form className="agent-edit" onSubmit={(e) => {
      e.preventDefault();
      if (!text.trim()) return;
      void action.run(async () => {
        await request(`${ctx.base}/threads/${ctx.threadId}/recipe`, "POST", { kind, text, polarity: polar ? polarity : null });
        await ctx.reload();
        setText("");
        setOpen(false);
      });
    }}>
      {polar && (
        <div className="polarity-choice" role="radiogroup" aria-label="Do or don’t">
          {(["do", "dont"] as const).map((v) => (
            <button key={v} type="button" role="radio" aria-checked={polarity === v} className={`chip ${polarity === v ? "is-on" : ""}`} onClick={() => setPolarity(v)}>
              {v === "do" ? "Do" : "Don’t"}
            </button>
          ))}
        </div>
      )}
      <input className="input" autoFocus placeholder={placeholder} value={text} onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => e.key === "Escape" && setOpen(false)} />
      <div className="agent-edit-actions">
        <button className="button" disabled={action.busy || !text.trim()}>Add</button>
        <button type="button" className="button quiet" onClick={() => setOpen(false)}>Cancel</button>
      </div>
      {action.error && <p className="error">{action.error}</p>}
    </form>
  );
}

