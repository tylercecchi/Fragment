import type { TradeoffVerdict } from "../shared/types";

/** The three ways to weigh a trade-off, as buttons and as what the designer said. */
export const VERDICTS: { value: TradeoffVerdict; label: string; said: string; title: string }[] = [
  { value: "worth", label: "Worth it", said: "Worth it", title: "Keep this trade. Later rounds stop treating the cost as a problem." },
  { value: "not", label: "Not worth it", said: "Not worth it", title: "The cost matters more. Later rounds get it back, even if what this favours gives way." },
  { value: "both", label: "Have both", said: "Have both", title: "Don't accept the trade. Also adds a nudge to draw designs that keep both." },
];
