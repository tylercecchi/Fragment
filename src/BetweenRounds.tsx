import { useEffect, useRef, useState } from "react";
import { TANGENT_MOVES, type Draft, type Question, type Round, type Tangent, type TangentMove } from "../shared/types";
import { request, useAction } from "./api";
import { Promote } from "./Promote";
import { useScreen } from "./screenContext";
import { letter, Thinking } from "./util";

/**
 * The canvas's way of thinking alongside the designer, brought into rounds: questions after a
 * pick, and tangents on a design. Both offer; the designer answers, keeps or lets go.
 */

/**
 * After the designer picks, a few questions about where to take it, asked in the draw panel so
 * they're answered before the next round: answers go into it, in the designer's words.
 */
export function PanelQuestions({ round, pickName }: { round: Round; pickName: string }) {
  const { base, reload } = useScreen();
  const retry = useAction();
  const open = round.questions.filter((q) => q.status === "open");
  const answered = round.questions.filter((q) => q.status === "answered");
  if (round.asking === null && open.length === 0 && answered.length === 0) return null;
  return (
    <section className="panel-questions" aria-label="Questions before the next round">
      <h3>Before you draw</h3>
      {round.asking === "asking" && <p className="hint thinking">Thinking of questions about {pickName}…</p>}
      {round.asking === "failed" && (
        <p className="hint">
          Couldn’t write questions this time.{" "}
          <button type="button" className="link" disabled={retry.busy} onClick={() => void retry.run(async () => {
            await request(`${base}/rounds/${round.id}/questions`, "POST");
            await reload();
          })}>Try again</button>
        </p>
      )}
      {open.length > 0 && <p className="hint">About {pickName}. What you answer goes into this round, in your words. Skip any that don’t matter.</p>}
      <ul className="question-list">
        {open.map((q) => <QuestionItem key={q.id} question={q} round={round} />)}
        {answered.map((q) => (
          <li key={q.id} className="question is-answered compact">
            <p className="question-text">{q.text}</p>
            <p className="question-answer"><span className="input-label">You</span> <span className="designer">{q.answer}</span></p>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** What the designer answered after a round, kept with it, each one able to become a rule, goal or note. */
export function RoundAnswers({ round }: { round: Round }) {
  const answered = round.questions.filter((q) => q.status === "answered");
  if (answered.length === 0) return null;
  return (
    <section className="round-questions" aria-label="Your answers after this round">
      <h3>Your answers after round {round.number}</h3>
      <ul className="question-list">
        {answered.map((q) => <QuestionItem key={q.id} question={q} round={round} />)}
      </ul>
    </section>
  );
}

function QuestionItem({ question, round }: { question: Question; round: Round }) {
  const { base, reload, reloadNotes } = useScreen();
  const [text, setText] = useState("");
  const action = useAction();
  const answer = (value: string) =>
    action.run(async () => {
      await request(`${base}/questions/${question.id}/answer`, "POST", { answer: value });
      setText("");
      await reload();
    });
  if (question.status === "answered") {
    return (
      <li className="question is-answered">
        <p className="question-text">{question.text}</p>
        <p className="question-answer"><span className="input-label">You</span> <span className="designer">{question.answer}</span></p>
        <span className="promote-row">
          <Promote label="Make it a rule" title="Every round in this thread follows this" item={{ kind: "rule", polarity: null, text: question.answer!, ref: `rule:q:${question.id}`, origin: `your answer after round ${round.number}` }} />
          <Promote label="Add to the thread goal" title="Something every design in this thread works toward" item={{ kind: "goal", text: question.answer!, ref: `goal:q:${question.id}`, origin: `your answer after round ${round.number}` }} />
          <KeepAsNote text={question.answer!} onKept={reloadNotes} />
        </span>
      </li>
    );
  }
  return (
    <li className="question">
      <p className="question-text">{question.text}</p>
      {question.choices.length > 0 && (
        <div className="question-choices">
          {question.choices.map((c) => (
            <button key={c} className="chip" disabled={action.busy} onClick={() => void answer(c)}>{c}</button>
          ))}
        </div>
      )}
      <form className="inline-form" onSubmit={(e) => { e.preventDefault(); if (text.trim()) void answer(text); }}>
        <input className="input designer" placeholder="Or in your own words" value={text} onChange={(e) => setText(e.target.value)}
          aria-label={`Your answer to: ${question.text}`} />
        <button className="button" disabled={action.busy || !text.trim()}>Answer</button>
        <button type="button" className="button quiet" disabled={action.busy} onClick={() => void action.run(async () => {
          await request(`${base}/questions/${question.id}/skip`, "POST");
          await reload();
        })}>Skip</button>
      </form>
      {action.error && <p className="error">{action.error}</p>}
    </li>
  );
}

/** Saves an answer as a note on the canvas, in the designer's words. */
function KeepAsNote({ text, onKept }: { text: string; onKept: () => Promise<void> }) {
  const { base } = useScreen();
  const [kept, setKept] = useState(false);
  const action = useAction();
  if (kept) return <span className="promoted">Kept as a note</span>;
  return (
    <button className="link promote" disabled={action.busy} title="A note on the canvas, in your words"
      onClick={() => void action.run(async () => {
        await request(`${base}/notes`, "POST", { text });
        await onKept();
        setKept(true);
      })}>
      Keep as a note
    </button>
  );
}

const MOVES = Object.keys(TANGENT_MOVES) as TangentMove[];

/** Tangents on a design, as on the canvas: provocations to keep as a note, draw, or let go. */
export function DesignTangents({ draft, name, open, onAsked }: { draft: Draft; name: string; open: boolean; onAsked?: () => void }) {
  const { base, reload } = useScreen();
  const asking = useAction();
  const waiting = draft.tangents.filter((t) => t.status === "suggested");
  const kept = draft.tangents.filter((t) => t.status === "kept");
  if (!open && waiting.length === 0) return null;
  const ask = (moves: TangentMove[]) =>
    asking.run(async () => {
      await request(`${base}/tangents`, "POST", { target: { kind: "draft", id: draft.id }, moves });
      await reload();
      onAsked?.();
    });
  return (
    <section className="design-tangents" aria-label={`Tangents on ${name}`}>
      <h3>Tangents on {name}</h3>
      {open && (
        <>
          <p className="hint">Provocations that push this design somewhere new. Keep the ones worth writing up.</p>
          <div className="move-chips" aria-label="Ask for tangents">
            <button className="button" disabled={asking.busy} onClick={() => void ask([])}>{asking.busy ? <Thinking>Thinking</Thinking> : "All five"}</button>
            {MOVES.map((m) => (
              <button key={m} className="chip" title={TANGENT_MOVES[m].does} disabled={asking.busy} onClick={() => void ask([m])}>
                {TANGENT_MOVES[m].name}
              </button>
            ))}
          </div>
          {asking.error && <p className="error">{asking.error}</p>}
        </>
      )}
      {waiting.map((t) => <DesignTangent key={t.id} tangent={t} />)}
      {kept.length > 0 && (
        <p className="hint">{kept.map((t) => TANGENT_MOVES[t.move].name).join(", ")} kept as {kept.length === 1 ? "a note" : "notes"}.</p>
      )}
    </section>
  );
}

/**
 * Tangents on a design from its ⋯ menu, in the canvas's popover: what's waiting to keep or discard,
 * then all five moves or one, as a menu.
 */
export function DesignTangentsPopover({ draft, name, onClose }: { draft: Draft; name: string; onClose: () => void }) {
  const { base, reload } = useScreen();
  const asking = useAction();
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const onDown = (e: MouseEvent) => box.current && !box.current.contains(e.target as Node) && onClose();
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      onClose();
    };
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey, true);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey, true);
    };
  }, [onClose]);
  const waiting = draft.tangents.filter((t) => t.status === "suggested");
  const kept = draft.tangents.filter((t) => t.status === "kept").length;
  // The lines being thought about: the move asked for, or every line when all five were.
  const [pending, setPending] = useState<Set<TangentMove | "all">>(new Set());
  const ask = (moves: TangentMove[]) => {
    const lines: (TangentMove | "all")[] = moves.length ? moves : ["all", ...MOVES];
    setPending((now) => new Set([...now, ...lines]));
    void asking.run(async () => {
      await request(`${base}/tangents`, "POST", { target: { kind: "draft", id: draft.id }, moves });
      await reload();
    }).finally(() => setPending((now) => new Set([...now].filter((x) => !lines.includes(x)))));
  };
  const spinner = (line: TangentMove | "all") => pending.has(line) && <span className="spinner menu-spinner" role="status" aria-label="Thinking" />;
  return (
    <div ref={box} className="canvas-popover tangent-popover design-tangent-popover" role="dialog" aria-label={`Tangents on ${name}`}>
      <p className="hint">Provocations that push this design somewhere new. Keep the ones worth writing up.</p>
      {waiting.map((t) => <DesignTangent key={t.id} tangent={t} />)}
      {waiting.length > 0 && <p className="canvas-popover-title">Ask for more</p>}
      <ul className="move-list">
        <li>
          <button className="menu-item has-spinner" disabled={pending.has("all")} onClick={() => ask([])}>
            All five moves
            <span className="menu-hint">One of each</span>
            {spinner("all")}
          </button>
        </li>
        {MOVES.map((m) => (
          <li key={m}>
            <button className="menu-item has-spinner" disabled={pending.has(m)} onClick={() => ask([m])}>
              {TANGENT_MOVES[m].name}
              <span className="menu-hint">{TANGENT_MOVES[m].does}</span>
              {spinner(m)}
            </button>
          </li>
        ))}
      </ul>
      {asking.error && <p className="error">{asking.error}</p>}
      {kept > 0 && <p className="hint">{kept === 1 ? "1 tangent" : `${kept} tangents`} kept as notes.</p>}
    </div>
  );
}

function DesignTangent({ tangent }: { tangent: Tangent }) {
  const { base, reload, reloadNotes, detail, thread, blocked, onShowNote } = useScreen();
  const action = useAction();
  const [keptNote, setKeptNote] = useState<string | null>(null);
  const [used, setUsed] = useState(false);
  const keep = () =>
    action.run(async () => {
      const note = await request<{ id: string }>(`${base}/tangents/${tangent.id}/keep`, "POST", {});
      setKeptNote(note.id);
      await reloadNotes();
    });
  // A kept tangent can go straight into this screen's next round, in the model's words.
  const useHere = (noteId: string) =>
    action.run(async () => {
      const { includedNoteIds, excludedNoteIds } = detail.screen;
      await request(`${base}/screens/${detail.screen.id}`, "PATCH", {
        includedNoteIds: [...new Set([...includedNoteIds, noteId])],
        excludedNoteIds: excludedNoteIds.filter((id) => id !== noteId),
      });
      setUsed(true);
      await reload();
    });
  return (
    <article className="tangent">
      <div className="tangent-head"><span className="tangent-move">{TANGENT_MOVES[tangent.move].name}</span></div>
      <p className="tangent-text">{tangent.text}</p>
      {keptNote ? (
        <p className="hint">
          Kept as a note.{" "}
          <button className="link" onClick={() => onShowNote(keptNote)}>Write it in your words</button>
          {" or "}
          {used ? "it’s in the next round." : <button className="link" disabled={action.busy} onClick={() => void useHere(keptNote)}>use it in the next round as it is</button>}
        </p>
      ) : (
        <div className="margin-actions">
          <button className="button" disabled={action.busy} onClick={() => void keep()}>Keep</button>
          <button className="button quiet" disabled={action.busy} onClick={() => void action.run(async () => {
            await request(`${base}/tangents/${tangent.id}/discard`, "POST");
            await reload();
          })}>Discard</button>
          <button className="button quiet" disabled={action.busy || blocked} title={blocked ? "Once the round in progress finishes" : "One draft of it on this screen, marked as a provocation"}
            onClick={() => void action.run(async () => {
              await request(`${base}/tangents/${tangent.id}/draw`, "POST", { screenId: detail.screen.id, threadId: thread.id });
              await reload();
              document.querySelector(".stage")?.scrollTo({ top: 0, behavior: "smooth" });
            })}>
            See it drawn
          </button>
        </div>
      )}
      {action.error && <p className="error">{action.error}</p>}
    </article>
  );
}
