import { useEffect, useState } from "react";
import type { Region } from "../shared/types";

/** A nudge written but not drawn yet. One made on a selected part keeps the part and where it is. */
export interface PendingNudge {
  text: string;
  part?: string;
  region?: Region;
}

/** Nudges written but not drawn yet, kept per draft so they survive closing the panel or reloading. */
const NUDGES_CHANGED = "fragment:nudges";
const keyFor = (draftId: string) => `fragment.nudges.${draftId}`;

function read(draftId: string): PendingNudge[] {
  const raw = JSON.parse(localStorage.getItem(keyFor(draftId)) ?? "[]") as (string | PendingNudge)[];
  return raw.map((n) => (typeof n === "string" ? { text: n } : n));
}

function write(draftId: string, next: PendingNudge[]) {
  if (next.length) localStorage.setItem(keyFor(draftId), JSON.stringify(next));
  else localStorage.removeItem(keyFor(draftId));
  window.dispatchEvent(new CustomEvent(NUDGES_CHANGED, { detail: draftId }));
}

/** Adds a nudge to a draft's waiting list, from anywhere (the full-size view, say). */
export function addPendingNudge(draftId: string, nudge: PendingNudge) {
  write(draftId, [...read(draftId), nudge]);
}

/** The toolbar's nudge panel, the full-size view and the reactions beside the design share the same waiting nudges. */
export function usePendingNudges(draftId: string): [PendingNudge[], (next: PendingNudge[]) => void] {
  const [nudges, setState] = useState<PendingNudge[]>(() => read(draftId));
  useEffect(() => {
    setState(read(draftId));
    const onChange = (e: Event) => (e as CustomEvent<string>).detail === draftId && setState(read(draftId));
    window.addEventListener(NUDGES_CHANGED, onChange);
    return () => window.removeEventListener(NUDGES_CHANGED, onChange);
  }, [draftId]);
  return [nudges, (next) => write(draftId, next)];
}

/**
 * What's sent when the waiting nudges are drawn: a line each, naming its part when it has one.
 * A single part's region goes along too, so the round can see exactly where it is.
 */
export function nudgeRequest(nudges: PendingNudge[]): { texts: string[]; region?: Region } {
  const texts = nudges.map((n) => (n.part ? `On ${n.part}: ${n.text}` : n.text));
  const withRegion = nudges.filter((n) => n.region);
  return withRegion.length === 1 ? { texts, region: withRegion[0]!.region } : { texts };
}
