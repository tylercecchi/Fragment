import { useSyncExternalStore } from "react";

/**
 * The place in the app header where the screen view puts its thread switcher (between the project and
 * nothing else). The header reports its element whenever it mounts or remounts, so the switcher
 * always lands in the live one.
 */
let slot: HTMLElement | null = null;
const listeners = new Set<() => void>();

export function setThreadSlot(el: HTMLElement | null) {
  if (el === slot) return;
  slot = el;
  listeners.forEach((l) => l());
}

export function useThreadSlot(): HTMLElement | null {
  return useSyncExternalStore((l) => { listeners.add(l); return () => listeners.delete(l); }, () => slot);
}
