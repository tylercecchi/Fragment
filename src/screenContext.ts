import { createContext, useContext } from "react";
import type { Note, Project, RecipeItem, ScreenDetail, Thread } from "../shared/types";

export interface ScreenCtx {
  project: Project;
  detail: ScreenDetail;
  notes: Note[];
  base: string;
  /** The thread this screen is drawn in. */
  thread: Thread;
  /** Opens the composer for a new thread that builds on a draft. */
  startThreadFrom: (draft: { id: string; name: string }) => void;
  /** True while the new-thread composer holds the floating spot, so the draw button steps aside. */
  composingThread: boolean;
  /** True while a round is running or waiting for review. Only one round runs at a time. */
  blocked: boolean;
  reload: () => Promise<void>;
  onShowNote: (id: string) => void;
  /** Fetches the project's notes again, after something here made one (a kept tangent or answer). */
  reloadNotes: () => Promise<void>;
  openDraft: (draftId: string) => void;
  openContext: (roundId: string) => void;
  /** The thread's recipe, and a way to promote something from a round into it. */
  recipe: RecipeItem[];
  /** Refs of everything already promoted into the thread: its recipe, goals and tasks. */
  promoted: Set<string>;
  promote: (item: Promotion) => Promise<void>;
}

/** Something lifted from a round: into the recipe, or as one of the thread's goals or tasks. */
export interface Promotion {
  kind: RecipeItem["kind"] | "goal" | "task";
  text: string;
  polarity?: RecipeItem["polarity"];
  ref: string;
  origin: string;
  screenOnly?: boolean;
}

export const ScreenContext = createContext<ScreenCtx | null>(null);

export function useScreen(): ScreenCtx {
  const ctx = useContext(ScreenContext);
  if (!ctx) throw new Error("useScreen outside a screen");
  return ctx;
}
