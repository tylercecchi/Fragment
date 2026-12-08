import { useEffect, useState } from "react";

/**
 * Pointing at a line of a design's context shows where it is on the design. The details say which
 * piece is under the pointer (by its ref, "interaction:0", "tradeoff:1"…); the design draws it.
 */
const HOVER_MARK = "fragment:hover-mark";

export function hoverMark(draftId: string, ref: string | null) {
  window.dispatchEvent(new CustomEvent(HOVER_MARK, { detail: { draftId, ref } }));
}

/** The ref being pointed at in this design's context, if any. */
export function useHoveredMark(draftId: string): string | null {
  const [ref, setRef] = useState<string | null>(null);
  useEffect(() => {
    const on = (event: Event) => {
      const d = (event as CustomEvent<{ draftId: string; ref: string | null }>).detail;
      if (d.draftId === draftId) setRef(d.ref);
    };
    window.addEventListener(HOVER_MARK, on);
    return () => window.removeEventListener(HOVER_MARK, on);
  }, [draftId]);
  return ref;
}

/** Pointer handlers for a container of context lines: any element inside with data-ref reports it. */
export function markHoverHandlers(draftId: string) {
  let last: string | null = null;
  const report = (ref: string | null) => { if (ref !== last) { last = ref; hoverMark(draftId, ref); } };
  return {
    onPointerOver: (e: { target: EventTarget }) => report((e.target as HTMLElement).closest?.("[data-ref]")?.getAttribute("data-ref") ?? null),
    onPointerLeave: () => report(null),
  };
}
