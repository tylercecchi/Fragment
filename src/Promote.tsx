import { useAction } from "./api";
import { useScreen, type Promotion } from "./screenContext";

/**
 * Lifts something from a round into the thread's recipe, so every round after follows it.
 * Shown right where the thing appears: an axis, a design, a reason, one of the model's choices.
 */
/** Where a promoted item went, named as the thread rail names it. */
const placed = (kind: string) =>
  kind === "goal" ? "Added to the thread goal" : kind === "rule" ? "Added to Rules" : kind === "guide" ? "Added to Style defaults"
    : kind === "slot" ? "Added to Every fresh round includes" : kind === "task" ? "A task now" : "Added";

export function Promote({ item, label, title }: {
  item: Promotion;
  label: string;
  title?: string;
}) {
  const { promoted, promote } = useScreen();
  const action = useAction();
  if (promoted.has(item.ref)) return <span className="promoted">{placed(item.kind)}</span>;
  return (
    <>
      <button className="link promote" title={title} disabled={action.busy} onClick={() => void action.run(() => promote(item))}>
        {label}
      </button>
      {action.error && <span className="error">{action.error}</span>}
    </>
  );
}
