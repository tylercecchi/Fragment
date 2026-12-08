import type Database from "better-sqlite3";
import { asFidelity, designTitle, FIDELITIES, type Fidelity, type Thread } from "../shared/types.js";
import { newId, now } from "./db.js";

/**
 * Threads are directions for one screen: each screen has its own, each with its own goal and
 * approach. Each round belongs to one. Notes are shared: a note or concept with no thread ties
 * is in every thread; once tied to some, the others no longer see it.
 */

type Row = Record<string, any>;

/** A screen's threads, or every screen's. Threads from before they belonged to screens are left out. */
export function listThreads(db: Database.Database, includeArchived = false, screenId?: string | null): Thread[] {
  const where = ["screen_id IS NOT NULL"];
  if (!includeArchived) where.push("archived_at IS NULL");
  if (screenId) where.push("screen_id = ?");
  const rows = db.prepare(`SELECT * FROM threads WHERE ${where.join(" AND ")} ORDER BY position, created_at`).all(...(screenId ? [screenId] : [])) as Row[];
  const items = db.prepare(`SELECT kind, item_id FROM thread_items WHERE thread_id=?`);
  return rows.map((r) => {
    const own = items.all(r.id) as Row[];
    return {
      id: r.id,
      screenId: r.screen_id,
      name: r.name,
      statement: r.statement,
      archived: !!r.archived_at,
      setAsideReason: r.set_aside_reason ?? "",
      fidelity: asFidelity(r.fidelity ?? projectFidelity(db)),
      noteIds: own.filter((i) => i.kind === "note").map((i) => i.item_id),
      conceptIds: own.filter((i) => i.kind === "concept").map((i) => i.item_id),
      createdAt: r.created_at,
    };
  });
}

/** A screen's thread to use when none is named: its first live one, made if it has none. */
const projectFidelity = (db: Database.Database): string =>
  ((db.prepare(`SELECT fidelity FROM project LIMIT 1`).get() as Row | undefined)?.fidelity as string | undefined) ?? "wireframe";

/** How finished a thread's drafts are: its own choice, or the project's default when it has none. */
export function threadFidelity(db: Database.Database, threadId: string | null): Fidelity {
  const own = threadId ? ((db.prepare(`SELECT fidelity FROM threads WHERE id=?`).get(threadId) as Row | undefined)?.fidelity as string | undefined) : undefined;
  return asFidelity(own ?? projectFidelity(db));
}

/** Sets a thread's fidelity, and remembers it as the default for the next thread or screen. */
export function setThreadFidelity(db: Database.Database, threadId: string, fidelity: unknown): boolean {
  if (!FIDELITIES.includes(fidelity as Fidelity)) return false;
  db.prepare(`UPDATE threads SET fidelity=? WHERE id=?`).run(fidelity, threadId);
  db.prepare(`UPDATE project SET fidelity=?`).run(fidelity);
  return true;
}

export function defaultThreadId(db: Database.Database, screenId: string): string {
  const row = db.prepare(`SELECT id FROM threads WHERE screen_id=? AND archived_at IS NULL ORDER BY position, created_at LIMIT 1`).get(screenId) as Row | undefined;
  if (row) return row.id;
  const any = db.prepare(`SELECT id FROM threads WHERE screen_id=? ORDER BY position, created_at LIMIT 1`).get(screenId) as Row | undefined;
  if (any) {
    db.prepare(`UPDATE threads SET archived_at=NULL WHERE id=?`).run(any.id);
    return any.id;
  }
  const id = newId();
  db.prepare(`INSERT INTO threads (id, name, statement, position, screen_id, created_at) VALUES (?, 'Main', '', 0, ?, ?)`).run(id, screenId, now());
  return id;
}

/** A named thread if it's one of this screen's, otherwise the screen's default. */
export function resolveThread(db: Database.Database, threadId: unknown, screenId: string): string {
  if (typeof threadId === "string" && db.prepare(`SELECT 1 FROM threads WHERE id=? AND screen_id=?`).get(threadId, screenId)) return threadId;
  return defaultThreadId(db, screenId);
}

/** The screen a thread belongs to. */
export const threadScreen = (db: Database.Database, threadId: string): string | null =>
  ((db.prepare(`SELECT screen_id FROM threads WHERE id=?`).get(threadId) as Row | undefined)?.screen_id as string | undefined) ?? null;

/** Whether a note or concept is in a thread: shared ones are in every thread. */
export function inThread(db: Database.Database, threadId: string | null) {
  const ties = db.prepare(`SELECT thread_id FROM thread_items WHERE kind=? AND item_id=?`);
  return (kind: "note" | "concept", id: string): boolean => {
    if (!threadId) return true;
    const rows = ties.all(kind, id) as Row[];
    return rows.length === 0 || rows.some((r) => r.thread_id === threadId);
  };
}

export function getThread(db: Database.Database, threadId: string | null): Row | undefined {
  return threadId ? (db.prepare(`SELECT * FROM threads WHERE id=?`).get(threadId) as Row | undefined) : undefined;
}

/** The notes the next round of a screen would be sent in a thread: included, not excluded, visible there. */
export function notesForNextRound(db: Database.Database, screen: { includedNoteIds: string[]; excludedNoteIds: string[] }, threadId: string | null): string[] {
  const visible = inThread(db, threadId);
  const excluded = new Set(screen.excludedNoteIds);
  // Deleted and empty notes are never sent, so they don't count either. A kept tangent not yet
  // written is sent in the model's words, since the designer chose to use it as it is.
  const sendable = db.prepare(
    `SELECT 1 FROM notes WHERE id=? AND deleted_at IS NULL AND kind != 'inspiration'
     AND (trim(text) != '' OR EXISTS (SELECT 1 FROM attachments WHERE note_id=notes.id) OR EXISTS (SELECT 1 FROM tangents WHERE id=notes.from_tangent_id))`,
  );
  return screen.includedNoteIds.filter((id) => !excluded.has(id) && visible("note", id) && sendable.get(id));
}

/**
 * Rounds the designer went back past, each with the draft they went back to, e.g. "B of round 2".
 * The current line runs from the newest round back through the draft each round grew from.
 * Rounds left off that line, between a round and the earlier draft it grew from, were
 * gone past. A redraw from notes or a start from another thread ends the line, and
 * everything before it is left as it was. Provocations are never on a line, so never gone past.
 */
export function wentPast(db: Database.Database, screenId: string, threadId: string, forModel = false): Map<string, string> {
  const rounds = db
    .prepare(`SELECT id, number, trigger, parent_draft_id, trigger_reaction_id FROM rounds WHERE screen_id=? AND thread_id=? ORDER BY number DESC`)
    .all(screenId, threadId) as Row[];
  const candidates = rounds.filter((r) => r.trigger !== "tangent");
  const byId = new Map(rounds.map((r) => [r.id, r]));
  const origin = db.prepare(
    `SELECT drafts.round_id, interpretations.position, interpretations.label, interpretations.answer FROM drafts JOIN interpretations ON interpretations.id = drafts.interpretation_id WHERE drafts.id=?`,
  );
  const reaction = db.prepare(`SELECT mix_sources FROM reactions WHERE id=?`);
  const parentOf = (r: Row): { round: Row; name: string } | null => {
    let ids: string[] = [];
    if ((r.trigger === "pick" || r.trigger === "nudge" || r.trigger === "process" || r.trigger === "step") && r.parent_draft_id) ids = [r.parent_draft_id];
    if (r.trigger === "mix" && r.trigger_reaction_id) {
      const row = reaction.get(r.trigger_reaction_id) as Row | undefined;
      ids = row?.mix_sources ? (JSON.parse(row.mix_sources) as { draftId: string }[]).map((p) => p.draftId) : [];
    }
    let best: { round: Row; name: string } | null = null;
    for (const id of ids) {
      const o = origin.get(id) as Row | undefined;
      const round = o && byId.get(o.round_id);
      if (round && round.number < r.number && (!best || round.number > best.round.number)) {
        // The model knows designs by letter (its round lists use them); the designer by title.
        best = { round, name: forModel ? `${String.fromCharCode(65 + o.position)} of round ${round.number}` : `“${designTitle(o.label, o.answer, 40)}”, round ${round.number}` };
      }
    }
    return best;
  };
  const out = new Map<string, string>();
  let current: Row | undefined = candidates[0];
  while (current) {
    const parent = parentOf(current);
    if (!parent) break;
    for (const r of candidates) {
      if (r.number < current.number && r.number > parent.round.number) out.set(r.id, parent.name);
    }
    current = parent.round;
  }
  return out;
}

/**
 * Deletes a thread and everything drawn in it: its rounds, drafts, reactions, bookmarks, saved
 * parts and agent work. Its notes and frames stay on the canvas; any tied to it are untied, so
 * they're shared again unless still tied to another thread. Setting a thread aside is the
 * reversible way; this isn't.
 */
export function deleteThread(db: Database.Database, threadId: string): void {
  const live = (db.prepare(
    `SELECT COUNT(*) n FROM threads WHERE archived_at IS NULL AND id != ? AND screen_id = (SELECT screen_id FROM threads WHERE id=?)`,
  ).get(threadId, threadId) as Row).n as number;
  if (live === 0) throw new Error("Keep at least one thread on this screen.");
  const roundIds = (db.prepare(`SELECT id FROM rounds WHERE thread_id=?`).all(threadId) as Row[]).map((r) => r.id as string);
  const draftIds = roundIds.length
    ? (db.prepare(`SELECT id FROM drafts WHERE round_id IN (${roundIds.map(() => "?").join(",")})`).all(...roundIds) as Row[]).map((r) => r.id as string)
    : [];
  const each = (sql: string, ids: string[]) => {
    const stmt = db.prepare(sql);
    for (const id of ids) stmt.run(id);
  };
  db.transaction(() => {
    const partIds = draftIds.flatMap((id) => (db.prepare(`SELECT id FROM parts WHERE draft_id=?`).all(id) as Row[]).map((r) => r.id as string));
    // Other screens and threads may point at what's going: let go of those pointers first.
    const gone = new Set([...draftIds, ...partIds]);
    for (const s of db.prepare(`SELECT id, reference_draft_ids, reference_part_ids FROM screens`).all() as Row[]) {
      const drafts = (JSON.parse(s.reference_draft_ids ?? "[]") as string[]).filter((id) => !gone.has(id));
      const parts = (JSON.parse(s.reference_part_ids ?? "[]") as string[]).filter((id) => !gone.has(id));
      db.prepare(`UPDATE screens SET reference_draft_ids=?, reference_part_ids=? WHERE id=?`).run(JSON.stringify(drafts), JSON.stringify(parts), s.id);
    }
    each(`UPDATE rounds SET parent_draft_id=NULL WHERE parent_draft_id=?`, draftIds);
    each(`DELETE FROM reactions WHERE draft_id=?`, draftIds);
    each(`DELETE FROM bookmarks WHERE draft_id=?`, draftIds);
    each(`DELETE FROM parts WHERE draft_id=?`, draftIds);
    each(`DELETE FROM drafts WHERE round_id=?`, roundIds);
    each(`DELETE FROM interpretations WHERE round_id=?`, roundIds);
    db.prepare(`DELETE FROM rounds WHERE thread_id=?`).run(threadId);
    db.prepare(`DELETE FROM processes WHERE thread_id=?`).run(threadId);
    db.prepare(`DELETE FROM thread_items WHERE thread_id=?`).run(threadId);
    db.prepare(`DELETE FROM recipe_items WHERE thread_id=?`).run(threadId);
    db.prepare(`DELETE FROM thread_goals WHERE thread_id=?`).run(threadId);
    db.prepare(`DELETE FROM thread_tasks WHERE thread_id=?`).run(threadId);
    db.prepare(`DELETE FROM threads WHERE id=?`).run(threadId);
  })();
}
