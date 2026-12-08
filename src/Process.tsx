import { type ReactNode } from "react";
import { CANDIDATE_LAYERS, designTitle, LAYERS, LAYER_ORDER, planFrames, type AgentProcess, type LayerKey, type ProcessPart, type Round } from "../shared/types";
import { request, useAction } from "./api";
import { Icon } from "./icons";
import { useScreen } from "./screenContext";
import { Elapsed, letter } from "./util";

/**
 * Agent work as it shows up on a screen: the designer's turn at the end of each of its rounds,
 * and a banner while it runs. The process itself lives on the canvas, beside the notes.
 */

const isJudged = (p: Pick<ProcessPart, "kind">) => p.kind === "gate" || p.kind === "loop" || p.kind === "check";

// The designer's turn, at the bottom of the round it follows.

const layerOfRound = (round: Round): LayerKey | null =>
  round.stageKind === "key-frame" || round.stageKind === "rest" || round.stageKind === "rework"
    ? "states"
    : round.stageKind === "explore-first" || round.stageKind === "explore-push" ? "direction" : round.stageKind;

function nextLayerAfter(process: AgentProcess, layer: LayerKey | null): LayerKey | null {
  const included = process.layers.filter((l) => l.included).map((l) => l.key);
  if (!layer) return included[0] ?? null;
  return included.find((k) => LAYER_ORDER.indexOf(k) > LAYER_ORDER.indexOf(layer)) ?? null;
}

/** After a round of a layer: what the designer can do next, and what they've done that goes with it. */
export function TurnBar({ round }: { round: Round }) {
  const { detail, base, reload } = useScreen();
  const process = detail.process!;
  const action = useAction();
  const go = (body: object) =>
    action.run(async () => {
      await request(`${base}/processes/${process.id}/turn`, "POST", body);
      await reload();
      document.querySelector(".stage")?.scrollTo({ top: 0, behavior: "smooth" });
    });
  if (process.status === "running") return null;
  if (process.status === "finishing") return <div className="turn-bar"><p className="waiting">Writing up what the work found. <Elapsed /></p></div>;
  if (process.status === "done") return <div className="turn-bar is-done"><p>You closed this work. What it found is in Agent work, on the canvas.</p></div>;
  if (process.status !== "waiting") return null;

  const layer = layerOfRound(round);
  const next = nextLayerAfter(process, layer);
  const yours = process.parts.filter((p) => p.included && isJudged(p) && p.owner === "designer" && (p.layer === null || p.layer === layer));
  const ready = round.drafts.filter((d) => d.status === "ready" && !d.dropped);
  const judged = (id: string) => yours.every((p) => round.drafts.find((d) => d.id === id)?.checks?.results.some((r) => r.partId === p.id && r.by === "designer"));
  const unjudged = yours.length ? ready.filter((d) => !judged(d.id)).length : 0;
  const reacted = ready.filter((d) =>
    round.reactions.some((r) => r.draftId === d.id && ["comment", "point", "reject"].includes(r.kind)) ||
    (d.checks?.results ?? []).some((r) => !r.pass),
  ).length;
  const flagged = ready.filter((d) => (d.checks?.unresolved ?? []).length > 0).length;
  const pick = round.reactions.find((r) => r.kind === "pick");
  const picked = pick && round.drafts.find((d) => d.id === pick.draftId);
  const pickedInterp = picked && round.interpretations.find((i) => i.id === picked.interpretationId);
  const pickedName = pickedInterp ? `“${designTitle(pickedInterp.label, pickedInterp.answer, 28)}”` : null;
  const toJudge = unjudged ? ` ${unjudged === 1 ? "1 design" : `${unjudged} designs`} still to judge.` : "";
  const name = layer ? LAYERS[layer].name : "this layer";
  const finish = (label = "That’s it: write up what we found") => (
    <button className="button" disabled={action.busy} onClick={() => void go({ action: "finish" })}>{label}</button>
  );
  const toNext = (from: string | null, needsPick: boolean) =>
    next && (
      <button className="button primary" disabled={action.busy || (needsPick && !pickedName)} onClick={() => void go({ action: "next" })}
        title={needsPick && !pickedName ? "Pick the one to build on first" : undefined}>
        Next: {LAYERS[next].name}{from ? ` from ${from}` : ""}
      </button>
    );

  let promptText: string;
  let actions: ReactNode;
  if (layer && CANDIDATE_LAYERS.includes(layer)) {
    const dropped = round.drafts.filter((d) => d.dropped).length;
    promptText = `Your turn on ${name}. The agent drew ${round.drafts.length}, hardened them${dropped ? `, and kept the best ${ready.length}` : ""}. Pick the one to build on, reject with a reason, comment or point${yours.length ? ", judge your checks" : ""}.${toJudge}`;
    actions = (
      <>
        {toNext(pickedName, true)}
        <button className={`button ${next ? "" : "primary"}`} disabled={action.busy} onClick={() => void go({ action: "again" })}>
          Another round of {name}{pickedName ? ` from ${pickedName}` : ""}
        </button>
        {finish(next ? "Stop here and write it up" : undefined)}
      </>
    );
  } else if (round.stageKind === "key-frame") {
    const rest = Math.max(0, planFrames(process.parts).length - 1);
    promptText = `Your turn. Is this the standard for the other ${rest} states? If not, comment on it, point at what’s wrong${yours.length ? " or judge your checks" : ""}, and have it redrawn.${toJudge}`;
    actions = (
      <>
        <button className="button primary" disabled={action.busy || ready.length === 0} onClick={() => void go({ action: "standard", draftId: ready[0]?.id })}>
          Set it as the standard and make the rest
        </button>
        <button className="button" disabled={action.busy} onClick={() => void go({ action: "redraw" })}>Redraw it with my reactions</button>
      </>
    );
  } else {
    promptText = `Your turn to review ${name}. ${flagged ? `${flagged} flagged by the agent. ` : ""}Open any design to react${yours.length ? " and judge your checks" : ""}; what you react to or fail is sent back.${toJudge}`;
    actions = (
      <>
        <button className={`button ${reacted ? "primary" : ""}`} disabled={action.busy || reacted === 0} onClick={() => void go({ action: "send-back" })}>
          {reacted ? `Send back ${reacted === 1 ? "1 design" : `${reacted} designs`}` : "Send back what you react to"}
        </button>
        {toNext(null, false)}
        {finish(next ? "Stop here and write it up" : "Done: write it up")}
      </>
    );
  }

  return (
    <div className="turn-bar" role="region" aria-label="Your turn">
      <p>{promptText}</p>
      <div className="margin-actions">{actions}</div>
      <ReactionsToGates round={round} />
      {(action.error || process.error) && <p className="error">{action.error ?? process.error}</p>}
    </div>
  );
}

/** A reason the designer gave at their turn can become a gate for every round after it. */
function ReactionsToGates({ round }: { round: Round }) {
  const { detail, base, reload } = useScreen();
  const process = detail.process!;
  const action = useAction();
  const said = [...new Set(round.reactions.filter((r) => (r.kind === "reject" || r.kind === "comment") && r.text.trim()).map((r) => r.text.trim()))];
  if (said.length === 0) return null;
  const isGate = (text: string) => process.parts.some((p) => p.cites.some((c) => c.kind === "reaction" && c.text === text.slice(0, 200)));
  const add = (text: string) =>
    action.run(async () => {
      await request(`${base}/processes/${process.id}/parts`, "POST", {
        kind: "gate", title: text.length > 60 ? `${text.slice(0, 57)}…` : text, detail: `Fails if it does this again: ${text}`, fromReaction: text,
      });
      await reload();
    });
  return (
    <div className="turn-gates">
      <p className="hint">Make what you said a rule for every round after this:</p>
      <ul>
        {said.map((text) => (
          <li key={text}>
            <span className="designer">{text}</span>
            {isGate(text) ? <span className="hint">A gate now</span> : <button className="link" disabled={action.busy} onClick={() => void add(text)}>Make it a gate</button>}
          </li>
        ))}
      </ul>
      {action.error && <p className="error">{action.error}</p>}
    </div>
  );
}

/** Above the rounds while a process runs: which layer it's on, and a way to its diagram. */
export function ProcessBanner({ onShowProcess }: { onShowProcess: () => void }) {
  const { detail } = useScreen();
  const process = detail.process;
  if (!process || !["running", "waiting", "finishing"].includes(process.status)) return null;
  const round = detail.rounds.find((r) => r.id === process.roundId);
  const layer = process.layer ? LAYERS[process.layer].name : "Agent work";
  const where = process.status === "running"
    ? `Round ${round?.number ?? ""} is being drawn and hardened. You’ll see the best of it.`
    : process.status === "finishing" ? "Writing up what the work found." : `Your turn, at the end of round ${round?.number ?? ""}.`;
  return (
    <div className={`process-banner ${process.status === "waiting" ? "is-yours" : ""}`}>
      <Icon name="agent" />
      <span><strong>{layer}.</strong> <span className={process.status === "waiting" ? "" : "thinking"}>{where}</span></span>
      <button className="link" onClick={onShowProcess}>See the process</button>
    </div>
  );
}
