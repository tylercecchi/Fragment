import { useState } from "react";
import type { DirectionItem, ScreenDetail } from "../shared/types";
import { request, useAction } from "./api";
import { Promote } from "./Promote";
import { useScreen } from "./screenContext";

const KIND: Record<DirectionItem["kind"], string> = {
  comment: "Comment", point: "Pointed at", reject: "Rejected", nudge: "Nudge",
  tradeoff: "Trade-off", assumption: "Assumption", reading: "Reading", answer: "Answer", context: "Your call",
};

type Filter = "all" | "calls" | "reactions" | "nudges";
const FILTERS: { value: Filter; label: string; has: (d: DirectionItem) => boolean }[] = [
  { value: "all", label: "All", has: () => true },
  { value: "calls", label: "Calls", has: (d) => d.source === "question" },
  { value: "reactions", label: "Reactions", has: (d) => d.kind === "comment" || d.kind === "point" || d.kind === "reject" },
  { value: "nudges", label: "Nudges", has: (d) => d.kind === "nudge" },
];
const SHOWN = 5;

/**
 * Everything the designer said to steer this thread: reactions, nudges, answers and calls, each
 * with how many rounds it still reaches. Each opens where it was said; each can be renewed, or
 * made a rule, which moves it into the harness, where it doesn't expire.
 */
export function YourDirection({ detail, onOpen }: { detail: ScreenDetail; onOpen: (roundId: string, draftId: string | null) => void }) {
  const [filter, setFilter] = useState<Filter>("all");
  const [all, setAll] = useState(false);
  const [showExpired, setShowExpired] = useState(false);
  const has = FILTERS.find((f) => f.value === filter)!.has;
  const items = detail.direction.filter(has);
  const live = items.filter((d) => !d.expired);
  const expired = items.filter((d) => d.expired);
  const tip = `What you've said to steer this thread: reactions, nudges, answers and your calls on what rounds told you. Each reaches the next ${detail.directionRounds} rounds, then expires. Renew it to keep it going, make it a rule to keep it for good, or remove it to stop it now.`;
  return (
    <section className="rail-section your-direction" aria-label="Your direction">
      <h3 className="rail-heading" title={tip}>
        Your direction{live.length > 0 && <span className="count">{detail.direction.filter((d) => !d.expired).length}</span>}
        <span className="tip" title={tip}>?</span>
      </h3>
      {detail.ruleSuggestions.map((sug) => <RuleSuggestionCard key={sug.id} suggestion={sug} />)}
      {detail.direction.length === 0 ? (
        <p className="hint">Reactions, nudges and your calls on trade-offs and assumptions collect here. Each reaches the next {detail.directionRounds} rounds.</p>
      ) : (
        <>
          <div className="direction-filters" role="group" aria-label="Show">
            {FILTERS.map((f) => (
              <button key={f.value} className={`chip ${filter === f.value ? "is-on" : ""}`} aria-pressed={filter === f.value} onClick={() => setFilter(f.value)}>{f.label}</button>
            ))}
          </div>
          {live.length === 0 && <p className="hint">Nothing here still reaches the next round.</p>}
          <ul className="calls-list">
            {(all ? live : live.slice(0, SHOWN)).map((d) => <DirectionRow key={d.id} item={d} total={detail.directionRounds} onOpen={onOpen} />)}
          </ul>
          {live.length > SHOWN && <button className="link" onClick={() => setAll(!all)}>{all ? "Show fewer" : `Show all ${live.length}`}</button>}
          {expired.length > 0 && (
            <>
              <button className="link direction-expired-toggle" aria-expanded={showExpired} onClick={() => setShowExpired(!showExpired)}>
                {showExpired ? "Hide expired" : `Expired, no longer sent (${expired.length})`}
              </button>
              {showExpired && (
                <ul className="calls-list is-expired">
                  {expired.map((d) => <DirectionRow key={d.id} item={d} total={detail.directionRounds} onOpen={onOpen} />)}
                </ul>
              )}
            </>
          )}
        </>
      )}
    </section>
  );
}

function DirectionRow({ item: d, total, onOpen }: { item: DirectionItem; total: number; onOpen: (roundId: string, draftId: string | null) => void }) {
  const { base, reload } = useScreen();
  const renew = useAction();
  const where = `Round ${d.round}${d.letter ? `, “${d.letter}”` : ""}`;
  const urgent = !d.expired && d.roundsLeft <= 1;
  return (
    <li className={`direction-item ${d.expired ? "is-expired" : ""} ${urgent ? "is-ending" : ""}`}>
      <button className={`call is-${d.kind}`} onClick={() => onOpen(d.roundId, d.draftId)} title={`Open ${where}`}>
        <span className="call-meta">
          {KIND[d.kind]} <span className="call-where">{where}{d.viaReaction ? " · from your reaction" : ""}</span>
        </span>
        {d.about && <span className="call-about">{d.about}</span>}
        <span className="call-said designer">{d.said}</span>
      </button>
      <div className="direction-life">
        {d.expired ? (
          <span className="life-label">Expired</span>
        ) : (
          <span className="life" title={`Reaches the next ${d.roundsLeft} of ${total} rounds`}>
            <span className="life-bar" aria-hidden="true">
              {Array.from({ length: total }, (_, i) => <span key={i} className={i < d.roundsLeft ? "is-left" : ""} />)}
            </span>
            <span className="life-label">{d.roundsLeft === 1 ? "Last round" : `${d.roundsLeft} rounds left`}</span>
          </span>
        )}
        <span className="direction-actions">
          {(d.expired || d.roundsLeft < total) && (
            <button className="link" disabled={renew.busy} title={`Reach the next ${total} rounds again`} onClick={() => void renew.run(async () => {
              await request(`${base}/direction/${d.source}/${d.id}/renew`, "POST");
              await reload();
            })}>Renew</button>
          )}
          <Promote label="Make it a rule" title="Moves it to the rules, which every round follows and which don't expire"
            item={{ kind: "rule", polarity: d.ruleIsDont ? "dont" : null, text: d.rule, ref: `direction:${d.id}`, origin: `your direction in round ${d.round}` }} />
          <button className="link direction-remove" disabled={renew.busy}
            title={d.source === "question" && d.draftId ? "Stop steering with this, and clear your call on the design" : "Stop steering with this. It stays where you said it, as a record"}
            onClick={() => void renew.run(async () => {
              await request(`${base}/direction/${d.source}/${d.id}`, "DELETE");
              await reload();
            })}>Remove</button>
        </span>
      </div>
      {renew.error && <p className="error">{renew.error}</p>}
    </li>
  );
}

/** Direction that keeps coming back, offered as a rule: kept in the harness until removed. */
function RuleSuggestionCard({ suggestion: sug }: { suggestion: ScreenDetail["ruleSuggestions"][number] }) {
  const { base, reload } = useScreen();
  const action = useAction();
  const answer = (verb: "accept" | "dismiss") => action.run(async () => {
    await request(`${base}/rule-suggestions/${sug.id}/${verb}`, "POST");
    await reload();
  });
  return (
    <div className="rule-suggestion" role="group" aria-label="Suggested rule">
      <span className="rule-suggestion-why">You’ve said this {sug.count} times</span>
      <p className="rule-suggestion-text">{sug.polarity === "dont" ? "Don’t: " : sug.polarity === "do" ? "Do: " : ""}{sug.text}</p>
      <div className="rule-suggestion-actions">
        <button className="button small" disabled={action.busy} onClick={() => void answer("accept")}
          title="Moves it into the harness: every round follows it, and it doesn't expire">Make it a rule</button>
        <button className="button quiet small" disabled={action.busy} onClick={() => void answer("dismiss")} title="It won't be suggested again">Not now</button>
      </div>
      {action.error && <p className="error">{action.error}</p>}
    </div>
  );
}
