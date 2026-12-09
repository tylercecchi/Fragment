import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { DefaultsLibrary, Fidelity, RecipeItem, RecipeKind, ScreenSummary, Thread } from "../../shared/types";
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
  // The defaults library and where this thread stands in it: which items are new or changed since its set.
  const library = useResource<DefaultsLibrary>(`${base}/defaults-library?thread=${thread.id}`);
  const itemsKey = (data ?? []).map((i) => `${i.id}:${i.text}:${i.polarity}`).join("|");
  useEffect(() => { void library.reload(); }, [itemsKey]); // eslint-disable-line react-hooks/exhaustive-deps
  const changed = useMemo(() => new Set(library.data?.current?.changedIds ?? []), [library.data]);
  const ctx: Ctx = { base, threadId: thread.id, screens: screens.data ?? [], reload, fresh, changed };
  const of = (kind: RecipeKind) => (data ?? []).filter((i) => i.kind === kind);
  return (
    <div className="agent-body approach">
      {error && <p className="error">{error}</p>}
      {data && (
        <>
          <DefaultsLibraryPanel base={base} thread={thread} library={library} reload={reload} />
          <Section ctx={ctx} kind="slot" title="Every fresh round includes" items={of("slot")} one
            tip="One kind of option every fresh round of four must have, such as one that pushes the idea to an extreme. Exactly one option fills it, and says so. Variations of a pick ignore it. To change it, edit or remove this one."
            empty="No set kind of option. Add one, such as one that pushes the idea to an extreme."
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
          <DefaultsChanges base={base} thread={thread} library={library} />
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
  /** Items new or changed since the thread's defaults set, marked with a dot. */
  changed: Set<string>;
}

interface Group {
  scope: "wireframe" | "visual";
  title: string;
  /** The link that moves a default from the other group into this one. */
  moveHere: string;
  hint: string;
}

function Section({ ctx, kind, title, tip, items, empty, placeholder, polar, groups, hiddenNote, one }: {
  ctx: Ctx; kind: RecipeKind; title: string; tip?: string; items: RecipeItem[]; empty: string; placeholder: string; polar?: boolean;
  /** Holds one item at most: no Add once it has one. */
  one?: boolean;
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
      {!(one && items.length > 0) && <Add ctx={ctx} kind={kind} placeholder={placeholder} polar={polar} />}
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
  i.source === "default" ? "Fragment’s default" : i.source === "mine" ? "Your default" : i.source === "promoted" ? `From ${i.origin ?? "a round"}` : "Yours";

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
        {ctx.changed.has(item.id) && !editing && <span className="changed-dot" title="New or changed since this thread’s defaults set" aria-label="Changed" />}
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


/**
 * The thread's defaults set, at the foot of the Harness: choose a set from the library (it replaces
 * the thread's kinds of option, rules and style defaults; Undo puts them back). Once the thread
 * differs from its set, save it as a new set, or update the set if it's one of yours. The library
 * itself (rename, delete, what new threads start with) is managed from the profile menu.
 */
function DefaultsLibraryPanel({ base, thread, library, reload }: {
  base: string; thread: Thread; library: ReturnType<typeof useResource<DefaultsLibrary>>; reload: () => Promise<void>;
}) {
  const action = useAction();
  const [undo, setUndo] = useState<null | { name: string; items: unknown[]; priorSet: string | null }>(null);
  const lib = library.data;
  const current = lib?.current ?? null;
  const run = (fn: () => Promise<unknown>) => action.run(async () => { await fn(); await library.reload(); });
  const choose = (id: string) => {
    const to = lib?.sets.find((x) => x.id === id);
    if (!to || id === current?.id && !current?.edited) return;
    void run(async () => {
      const r = await request<{ before: unknown[]; priorSet: string | null }>(`${base}/threads/${thread.id}/defaults-sets/${id}/use`, "POST");
      setUndo({ name: to.name, items: r.before, priorSet: r.priorSet });
      await reload();
    });
  };
  const tip = "Sets of kinds of option, rules and style defaults you can reuse in every project. Choosing one replaces this thread's. Manage the library (rename, delete, what new threads start with) from your profile menu.";
  return (
    <section className="defaults-library" aria-label="Defaults set">
      {lib && <SetMenu sets={lib.sets} currentId={current?.id ?? null} disabled={action.busy} tip={tip} onChoose={choose} />}
      {undo && (
        <p className="hint" role="status">
          Now using {undo.name}.{" "}
          <button className="link" disabled={action.busy} onClick={() => void run(async () => {
            await request(`${base}/threads/${thread.id}/defaults-sets/undo`, "POST", { items: undo.items, priorSet: undo.priorSet });
            setUndo(null);
            await reload();
          })}>Undo</button>
        </p>
      )}
      {(action.error || library.error) && <p className="error">{action.error ?? library.error}</p>}
    </section>
  );
}

/** The set picker: a quiet button with the set's name, opening a menu like the project and thread switchers. */
function SetMenu({ sets, currentId, disabled, tip, onChoose }: {
  sets: DefaultsLibrary["sets"]; currentId: string | null; disabled: boolean; tip: string; onChoose: (id: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => { if (!wrap.current?.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    document.addEventListener("pointerdown", away);
    document.addEventListener("keydown", esc);
    return () => { document.removeEventListener("pointerdown", away); document.removeEventListener("keydown", esc); };
  }, [open]);
  const current = sets.find((x) => x.id === currentId);
  return (
    <div className="defaults-select" ref={wrap} title={tip}>
      <span className="defaults-select-label" id="defaults-set-label">Set</span>
      <button type="button" className="set-switch" aria-haspopup="menu" aria-expanded={open} aria-labelledby="defaults-set-label" disabled={disabled}
        onClick={() => setOpen((o) => !o)}>
        <span className="set-switch-name">{current?.name ?? "Choose a set"}</span>
        <Icon name="chevron" />
      </button>
      {open && (
        <div className="menu set-menu" role="menu">
          {sets.map((x) => (
            <button key={x.id} type="button" role="menuitemradio" aria-checked={x.id === currentId} className={`menu-item set-menu-item ${x.id === currentId ? "is-current" : ""}`}
              onClick={() => { setOpen(false); onChoose(x.id); }}>
              <span className="set-menu-name"><span className={`project-dot ${x.id === currentId ? "is-on" : ""}`} aria-hidden="true" />{x.name}</span>
              <span className="menu-hint">{x.count}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/**
 * At the foot of the Harness, once the thread differs from its defaults set: what changed, and the
 * ways to keep it, as a new set or (for your own sets) by updating the set.
 */
function DefaultsChanges({ base, thread, library }: { base: string; thread: Thread; library: ReturnType<typeof useResource<DefaultsLibrary>> }) {
  const action = useAction();
  const [naming, setNaming] = useState(false);
  const [name, setName] = useState("");
  const current = library.data?.current ?? null;
  const set = library.data?.sets.find((x) => x.id === current?.id);
  if (!current?.edited) return null;
  const run = (fn: () => Promise<unknown>) => action.run(async () => { await fn(); await library.reload(); });
  const changes = [current.changedIds.length && `${current.changedIds.length} new or changed`, current.removed && `${current.removed} removed`].filter(Boolean).join(", ");
  return (
    <div className="defaults-edited">
      <p className="hint"><span className="changed-dot" aria-hidden="true" /> {changes} since {current.name}.</p>
      {naming ? (
        <form className="defaults-name" onSubmit={(e) => { e.preventDefault(); if (name.trim()) void run(async () => {
          await request(`${base}/threads/${thread.id}/defaults-sets`, "POST", { name: name.trim() });
          setNaming(false); setName("");
        }); }}>
          <input className="input" autoFocus placeholder="Name this set" value={name} onChange={(e) => setName(e.target.value)}
            aria-label="New set name" onKeyDown={(e) => e.key === "Escape" && setNaming(false)} />
          <button className="button small" disabled={!name.trim() || action.busy}>Save</button>
        </form>
      ) : (
        <div className="defaults-edited-actions">
          <button className="link" onClick={() => { setNaming(true); setName(""); }}>Save as new set</button>
          {set && !set.builtIn && (
            <button className="link" disabled={action.busy} onClick={() => void run(() => request(`${base}/threads/${thread.id}/defaults-sets`, "POST", { replaceId: set.id }))}>
              Update {set.name}
            </button>
          )}
        </div>
      )}
      {action.error && <p className="error">{action.error}</p>}
    </div>
  );
}
