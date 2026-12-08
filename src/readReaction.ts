import { request } from "./api";

/**
 * After a reaction is posted, read it as calls on the design's context in the background: what it
 * likes, what it doesn't. Posting never waits for this; the screen refreshes when it's done.
 */
export function readReactionSoon(base: string, posted: unknown, reload: () => Promise<void> | void) {
  const id = (posted as { id?: string } | null)?.id;
  if (!id) return;
  void request<{ made: number }>(`${base}/reactions/${id}/read`, "POST").then((r) => { if (r.made > 0) void reload(); }, () => undefined);
}
