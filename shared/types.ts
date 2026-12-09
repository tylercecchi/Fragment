// The Phase 1 objects from the spec's data model, as the client sees them.
// Later-phase fields (manifestationIds, region, mixSources) arrive with their phases.

export type Device = "mobile" | "desktop";
export type Flow = "review" | "immediate";
export type Status = "suggested" | "confirmed" | "dismissed";

export const FRAMES: Record<Device, { width: number; height: number }> = {
  mobile: { width: 390, height: 844 },
  desktop: { width: 1440, height: 900 },
};

/** "blueprint" is stored for what the designer sees as Outline: the real screen drawn entirely in thin lines. */
export type Fidelity = "wireframe" | "blueprint" | "full";
export const FIDELITIES: Fidelity[] = ["wireframe", "blueprint", "full"];
/** A stored value as a fidelity; anything unknown is a wireframe. */
export const asFidelity = (value: unknown): Fidelity => (FIDELITIES.includes(value as Fidelity) ? (value as Fidelity) : "wireframe");
/** Wireframes and blueprints decide structure and leave visual design to whoever designs it next. */
export const isStructural = (fidelity: Fidelity) => fidelity !== "full";

/** What a style default is about: the wireframe (layout, grid, structure, type, copy), or visual design. */
export type GuideScope = "wireframe" | "visual";

export interface Project {
  id: string;
  name: string;
  device: Device;
  flow: Flow;
  /** The fidelity new threads and screens start at: the last one chosen. Each thread has its own. */
  fidelity: Fidelity;
  /** What the whole product is working toward, in the designer's words. */
  goal: string;
  createdAt: string;
}

export interface Attachment {
  id: string;
  noteId: string;
  mediaType: string;
  url: string;
}

/** A summary is the designer telling the model what an area means. It goes through verbatim, like a note. */
export type NoteKind = "note" | "summary" | "inspiration";

/** What an inspiration image is broken down into. */
export const ASPECT_CATEGORIES = {
  layout: "Layout",
  type: "Type",
  colour: "Colour",
  density: "Density",
  imagery: "Imagery",
  voice: "Tone of voice",
  detail: "Signature detail",
} as const;
export type AspectCategory = keyof typeof ASPECT_CATEGORIES;

/** One thing an inspiration image is doing, as the model describes it, for the designer to keep or leave. */
export interface Aspect {
  id: string;
  category: AspectCategory;
  text: string;
  /** Roughly where in the image, as fractions of its width and height. */
  region: Region | null;
  status: "suggested" | "kept" | "dismissed";
  /** The note it became, once kept. */
  noteId: string | null;
}

/** The model's reading of an inspiration image: what it is, what it's for, and what it's doing. */
export interface Breakdown {
  /** What the image is of, e.g. "A weather app's hourly forecast". */
  of: string;
  /** What that design is for. */
  for: string;
  /** True once the designer has rewritten "of" and "for", making them theirs. */
  edited: boolean;
  aspects: Aspect[];
}

export type TangentMove = "exaggerate" | "invert" | "analogy" | "contrast" | "adjacent";

export const TANGENT_MOVES: Record<TangentMove, { name: string; does: string }> = {
  exaggerate: { name: "Exaggerate", does: "Push it to its extreme" },
  invert: { name: "Invert", does: "Its opposite, to clarify what it means" },
  analogy: { name: "Analogy", does: "A model from another domain" },
  contrast: { name: "Contrast", does: "How it's usually done, and how yours could differ" },
  adjacent: { name: "Adjacent", does: "Neighbouring ideas that sharpen it" },
};

/** A creative provocation the designer asked for. Never a conclusion; theirs to take somewhere. */
export interface Tangent {
  id: string;
  /** What it's about: something on the canvas, or a design in a round. */
  target: { kind: "note" | "concept" | "relationship" | "draft"; id: string };
  move: TangentMove;
  text: string;
  status: "suggested" | "kept" | "discarded";
  /** The note the designer is writing from it, once kept. */
  noteId: string | null;
  createdAt: string;
}

export interface Note {
  id: string;
  kind: NoteKind;
  /** Set when this note began as a kept tangent. The words are still the designer's. */
  fromTangent: { move: TangentMove; text: string } | null;
  /** Set when this note began as an aspect kept from an inspiration image. */
  fromInspiration: {
    inspirationId: string;
    category: AspectCategory;
    /** True while the note still holds the model's description, unchanged. */
    modelWords: boolean;
  } | null;
  /** For an inspiration: the model's breakdown, once asked for. */
  breakdown: Breakdown | null;
  text: string;
  attachments: Attachment[];
  createdAt: string;
  updatedAt: string;
  /** Canvas position. The model never sees it. */
  x: number;
  y: number;
}

export type RelationKind = "supports" | "tension" | "example" | "refines" | "opposite" | "custom";

/** How a relationship reads, from its first end to its second. */
export const RELATION_PHRASES: Record<Exclude<RelationKind, "custom">, string> = {
  supports: "supports",
  tension: "is in tension with",
  example: "is an example of",
  refines: "refines",
  opposite: "is the opposite of",
};

export const RELATION_NAMES: Record<RelationKind, string> = {
  supports: "Supports",
  tension: "In tension",
  example: "Example of",
  refines: "Refines",
  opposite: "Opposite of",
  custom: "Your own label",
};

export interface Endpoint {
  kind: "note" | "concept";
  id: string;
}

export interface Relationship {
  id: string;
  from: Endpoint;
  to: Endpoint;
  kind: RelationKind;
  /** Only used when kind is custom. */
  label: string;
  source: "designer" | "tool";
  status: Status;
  /** For a tool suggestion: how the tool asks about it. */
  question: string | null;
}

export interface Manifestation {
  id: string;
  conceptId: string;
  description: string;
  source: "designer" | "tool";
  status: Status;
}

/** A named group of notes, drawn as a frame. Its summary is the designer's words. */
export interface Concept {
  id: string;
  name: string;
  summary: string;
  noteIds: string[];
  x: number;
  y: number;
  width: number;
  height: number;
  source: "designer" | "tool";
  status: Status;
  question: string | null;
  manifestations: Manifestation[];
}

export interface Canvas {
  notes: Note[];
  /** Open and kept tangents. Discarded ones are kept on the server so they aren't repeated. */
  tangents: Tangent[];
  /** Confirmed and suggested. Dismissed ones are kept on the server only to avoid repeating them. */
  concepts: Concept[];
  relationships: Relationship[];
}

/** A manifestation a draft says it uses, resolved for display. */
export interface UsedManifestation {
  id: string;
  conceptName: string;
  description: string;
}

export type ScreenKind = "screen" | "flow";

/** Flows draw each step at this size, in a strip. Desktop steps are smaller than a full desktop screen. */
export const FLOW_FRAMES: Record<Device, { width: number; height: number }> = {
  mobile: { width: 390, height: 844 },
  desktop: { width: 1024, height: 640 },
};

export interface ScreenSummary {
  id: string;
  name: string;
  /** For a flow: the task it takes someone through. */
  purpose: string;
  /** A screen is one view; a flow is a task drawn as a strip of steps. */
  kind: ScreenKind;
  /** For a flow started from a design: the design its first step is. */
  fromDraftId: string | null;
  createdAt: string;
  /** Bookmarked drafts from other screens that this screen's rounds are given as reference. */
  referenceDraftIds: string[];
  /** Saved parts of drafts that this screen's rounds are given as reference. */
  referencePartIds: string[];
  /** A small picture of the screen's latest design, for menus. */
  thumbUrl?: string | null;
}

export interface Screen extends ScreenSummary {
  includedNoteIds: string[];
  excludedNoteIds: string[];
}

/** A selected area of a draft, saved to use later in a mix or as reference. */
export interface SavedPart {
  id: string;
  draftId: string;
  screenId: string;
  screenName: string;
  threadId: string;
  threadName: string;
  roundNumber: number;
  letter: string;
  label: string;
  region: Region;
  elementPath: string | null;
  cropUrl: string;
  /** The designer's optional words about what they want from it. */
  note: string;
  createdAt: string;
}

/** A draft the designer kept, to refer to from other screens or to build on later. */
export interface Bookmark {
  id: string;
  draftId: string;
  screenId: string;
  screenName: string;
  threadId: string;
  threadName: string;
  roundNumber: number;
  letter: string;
  label: string;
  rationale: string;
  manifestations: UsedManifestation[];
  screenshotUrl: string | null;
  htmlUrl: string | null;
  createdAt: string;
}

export interface Interpretation {
  id: string;
  roundId: string;
  position: number;
  label: string;
  rationale: string;
  noteIds: string[];
  manifestations: UsedManifestation[];
  exaggerated: boolean;
  /** The thread's slot this option fills, in its words when drawn. The exaggerated one also sets exaggerated. */
  slot: string | null;
  source: "tool" | "designer";
  status: Status;
  /** This option's answer to the round's question, in a short phrase, so the options can be compared. */
  answer: string | null;
}

export type DraftStatus = "drawing" | "ready" | "failed";

export interface Draft {
  id: string;
  roundId: string;
  interpretationId: string;
  status: DraftStatus;
  error: string | null;
  htmlUrl: string | null;
  screenshotUrl: string | null;
  /** Tangents asked for on this design, as on the canvas. Discarded ones aren't listed. */
  tangents: Tangent[];
  /** Full document width, for a flow's strip of steps. Null for a screen, which is the device's width. */
  docWidth: number | null;
  /** Full document height in CSS pixels, once measured. Pointing needs it. */
  docHeight: number | null;
  bookmarked: boolean;
  /** What on the draft came from the designer and what the model decided. Null for drafts drawn before this existed. */
  sources: DraftSources | null;
  /** The model's reading of the design's organizing idea: a line and a small diagram (sanitized SVG). */
  parti: { idea: string; svg: string } | null;
  /** The grid the design is laid out on, in its own words: columns, margins, gutters, spacing unit. */
  grid: string | null;
  /** What each thing on it does when used: a static screen can't show it. */
  interactions: { what: string; does: string }[] | null;
  /** For a design an agent process made: how it held up against the process's gates and checks. */
  checks: DraftChecks | null;
  /** The agent drew it, hardened it, and dropped it as one of the weaker. Kept, but folded away. */
  dropped: boolean;
  /** How it meets the thread's goals, as the model read its own design. */
  goals: GoalCheck[] | null;
  /** What changed from the design this round built on. Empty for a fresh round. */
  changes: string[];
  /** The trade-offs it makes, the most important first: what it favours, at the cost of what. */
  tradeoffs: Tradeoff[];
  /** The designer's calls on the context the design gave: each piece, liked or not. */
  calls: ContextCall[];
  /** Calls read from the designer's reactions: shown beside the reaction, each with an undo. */
  readings: { reactionId: string; questionId: string; label: string }[];
  /** What the model decided without the designer, as questions the designer can settle. */
  assumptions: Assumption[];
  /** Where each piece of its context shows on it, by the piece's ref ("interaction:0", "tradeoff:1"…): boxes in design pixels. */
  marks: Record<string, Region[]>;
}

/** One trade-off a design makes, read as "it favours X at the cost of Y". */
export interface Tradeoff {
  favours: string;
  cost: string | null;
  /** How the designer weighed it, once they have: the trade is worth it, isn't, or they want both. */
  verdict: TradeoffVerdict | null;
  /** When it makes a trade the designer already called not worth it: when, and what they said. */
  against: { round: number | null; said: string } | null;
}

/**
 * One piece of direction the designer gave: something said about a design (a comment, a point,
 * a rejection's reason, a nudge) or an answer (to a question, or a call on what a round told them).
 * It reaches the next rounds until it expires; renewing it starts the count again.
 */
export interface DirectionItem {
  id: string;
  /** Where it's kept, which says how to renew it. */
  source: "reaction" | "question";
  kind: "comment" | "point" | "reject" | "nudge" | "tradeoff" | "assumption" | "reading" | "answer" | "context";
  /** What it was about, for answers and calls: the question, the trade-off, the reading. */
  about: string | null;
  /** What the designer said or chose, in their words. */
  said: string;
  /** The same, as a rule, for Make it a rule. */
  rule: string;
  ruleIsDont: boolean;
  round: number;
  roundId: string;
  draftId: string | null;
  /** The design's letter in its round, when it was about one. */
  letter: string | null;
  givenAt: string;
  /** Read from one of the designer's reactions rather than given directly. */
  viaReaction: boolean;
  /** Rounds it still reaches. Zero once expired. */
  roundsLeft: number;
  expired: boolean;
}

export type TradeoffVerdict = "worth" | "not" | "both";

export type SourceKind =
  | "thread" | "note" | "summary" | "concept" | "connection" | "reaction" | "tangent" | "reference" | "start_draft" | "interpretation" | "set_aside" | "inspiration" | "recipe";

/** A direction drawn across every screen. Notes and concepts tied to no thread are shared by all. */
export interface Thread {
  id: string;
  /** The screen it belongs to. Each screen has its own threads. */
  screenId: string;
  name: string;
  /** The designer's own words for the direction. Sent to the model as theirs. */
  statement: string;
  /** Set aside by the designer. It stays listed and can be picked back up. */
  archived: boolean;
  /** Why the designer set it aside, in their words. Other threads are told, so they don't drift back. */
  setAsideReason: string;
  /** How finished its drafts are, chosen when it starts and changeable after. */
  fidelity: Fidelity;
  /** Notes and concepts tied to this thread. Other threads don't see them. */
  noteIds: string[];
  conceptIds: string[];
  createdAt: string;
}

/** One thread's latest round of a screen, for comparing directions side by side. */
export interface ThreadComparison {
  thread: Thread;
  round: Round | null;
}

/** Something the designer wrote or did that a part of the draft came from. */
export interface SourceCite {
  kind: SourceKind;
  /** Set for notes and summaries that still exist, so the designer can jump to them. */
  noteId: string | null;
  /** The note's current text, or the designer's words the model quoted. */
  text: string;
}

export interface DraftSources {
  fromYou: { what: string; because: SourceCite[] }[];
  fromModel: { what: string; why: string }[];
}

/** A rectangle in the draft's document, in CSS pixels at device size. */
export interface Region {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** What sits at a region of a draft, found by loading it in a headless browser. */
export interface Located {
  elementPath: string;
  elementHtml: string;
  box: Region;
}

export interface MixPart {
  draftId: string;
  /** How the sheets name its draft, with the screen when it's another one: "A of round 1 on Home". */
  sourceName: string;
  /** Null when the designer took the whole draft. */
  region: Region | null;
  elementPath: string | null;
  cropUrl: string | null;
  text: string;
}

export type ReactionKind = "pick" | "comment" | "point" | "reject" | "nudge" | "mix";

export interface Reaction {
  id: string;
  draftId: string;
  kind: ReactionKind;
  text: string;
  /** Who made it. Only picks can be the agent's: on Autopilot, with its reason as the text. */
  by: "designer" | "agent";
  createdAt: string;
  region: Region | null;
  elementPath: string | null;
  cropUrl: string | null;
  mixSources: MixPart[] | null;
}

export type RoundStatus = "interpreting" | "review" | "drawing" | "done" | "failed";
export type RoundTrigger = "first" | "pick" | "nudge" | "mix" | "tangent" | "process" | "step";

export interface Round {
  id: string;
  /** What the model took from the designer for this round: their words, and how it read them. */
  understood: Understood[];
  screenId: string;
  threadId: string;
  parentDraftId: string | null;
  /** How to name the draft this round started from, e.g. "B of round 1 in Main". */
  parentName: string | null;
  /** The notes and summaries this round was sent. */
  noteIds: string[];
  /** The thread's task this round was drawn for, if any. Tasks are no longer made. */
  task: { id: string; text: string } | null;
  /** Who set this round's goal (its axis): the designer, when drawing it, or the model. */
  goalSource: "designer" | "model";
  /** Drawn again because none of another round's designs were close: that round, and what the designer said was missing. */
  noneClose: { round: number | null; missing: string | null } | null;
  /** The Autopilot run this round belongs to, if any. */
  runId: string | null;
  /** For a stage of an agent process: which process, and which stage, e.g. "Explore · stage 2". */
  processId: string | null;
  stage: string | null;
  stageKind: "explore-first" | "explore-push" | "key-frame" | "rest" | "rework" | LayerKey | null;
  /** Set when the designer went back past this round: the draft they went back to, e.g. "B of round 2". */
  wentPastTo: string | null;
  trigger: RoundTrigger;
  /** The nudge or mix reaction that started this round. */
  triggerReaction: Reaction | null;
  /** For a provocation round: the tangent it draws. Not a candidate. */
  tangent: { move: TangentMove; text: string } | null;
  number: number;
  flow: Flow;
  status: RoundStatus;
  axis: string | null;
  error: string | null;
  createdAt: string;
  /** Milliseconds from starting to draw until every draft settled. */
  drawMs: number | null;
  interpretations: Interpretation[];
  drafts: Draft[];
  reactions: Reaction[];
  /** Probing questions asked after the designer picked, with their answers. */
  questions: Question[];
  /** Set while questions are being written, or if writing them failed. */
  asking: "asking" | "failed" | null;
}

/** A question the tool asks after a pick, to sharpen the next round. The answer is the designer's. */
export interface Question {
  id: string;
  roundId: string;
  /** The design that was picked when it was asked. */
  draftId: string | null;
  text: string;
  /** Short answers to choose from. The designer can always write their own. */
  choices: string[];
  answer: string | null;
  status: "open" | "answered" | "skipped";
}

export interface ScreenDetail {
  screen: Screen;
  /** The latest agent process for this screen in this thread. Its stages are among the rounds. */
  process: AgentProcess | null;
  /** This screen's tasks in this thread. No longer made; kept so older rounds still read. */
  tasks: ThreadTask[];
  /** The latest Autopilot run on this screen in this thread. */
  autopilot: AutopilotRun | null;
  /** Newest first. */
  rounds: Round[];
  /** The notes the next round would be sent, after exclusions and thread ties. */
  nextNoteIds: string[];
  /** Everything the designer said to steer this thread on this screen, newest first, expired last. */
  direction: DirectionItem[];
  /** How many rounds a piece of direction reaches. */
  directionRounds: number;
  /** Rules Fragment suggests because the designer's direction keeps saying the same thing. */
  ruleSuggestions: { id: string; text: string; polarity: "do" | "dont" | null; count: number }[];
}

export interface NotePlan {
  plannedNoteIds: string[];
  /** Set when the model could not choose, so every note is planned instead. */
  fallbackReason: string | null;
}

/** What was actually sent as context for a round. */
export type BundleBlock =
  | { kind: "text"; text: string }
  | { kind: "image"; file: string; mediaType: string };

export interface ContextBundle {
  blocks: BundleBlock[];
}

// Agent processes: the work an agent does on a screen, designed from the designer's notes.

export type ProcessPartKind = "question" | "structure" | "fork" | "loop" | "gate" | "check" | "reference" | "pause";

/** Processes from before layers were explore or execute. Every new one is a ladder of layers. */
export type ProcessMode = "ladder" | "explore" | "execute";

/**
 * The layers of design work, in order. The first two find a direction; the rest build up its
 * fidelity and correctness. Each shows the designer only the fidelity it's about.
 */
export type LayerKey = "direction" | "interaction" | "structure" | "ui" | "states" | "correctness";

export const LAYERS: Record<LayerKey, { name: string; does: string; shows: string }> = {
  direction: { name: "Direction", does: "The core idea, and the position it takes on your open questions", shows: "Directions, each a key screen with its parti" },
  interaction: { name: "Interaction model", does: "How someone moves through it: the main action, how state changes, what responds to what", shows: "Storyboards: the core interaction, frame by frame" },
  structure: { name: "Structure", does: "Hierarchy and content: what leads, what's grouped, what's left out", shows: "Grey boxes, so you judge structure, not style" },
  ui: { name: "UI", does: "Type, colour, density, components and motion", shows: "Finished screens" },
  states: { name: "States", does: "The screen in every state your notes care about", shows: "A key frame, then the rest to its standard" },
  correctness: { name: "Correctness", does: "Copy, realistic data, accessibility, consistency", shows: "Only what the agent fixed or couldn't" },
};
export const LAYER_ORDER = Object.keys(LAYERS) as LayerKey[];
/** Layers whose stages draw several candidates and show the designer the strongest. */
export const CANDIDATE_LAYERS: LayerKey[] = ["direction", "interaction", "structure", "ui"];
/** A candidate layer draws this many, hardens them, and shows the best few. */
export const DRAW_COUNT = 4;
export const SHOW_COUNT = 2;

/** Something the design has to achieve, from the notes or in the designer's words. */
export interface ProcessGoal {
  id: string;
  text: string;
  cites: ProcessCite[];
  source: "model" | "designer";
}

/** One layer of a process: whether it's in, and what it's for on this screen. */
export interface ProcessLayer {
  key: LayerKey;
  included: boolean;
  /** The layer's goal on this screen, from the notes. */
  goal: string;
  cites: ProcessCite[];
  source: "model" | "designer";
}

export const PROCESS_PART_NAMES: Record<ProcessPartKind, string> = {
  question: "Open question",
  structure: "States",
  fork: "Fork",
  loop: "Loop",
  gate: "Gate",
  check: "Check",
  reference: "Reference",
  pause: "Pause for you",
};

/** What a process part stands on: something the designer wrote or did. */
export interface ProcessCite {
  kind: "note" | "concept" | "connection" | "thread" | "set_aside" | "reaction" | "reference";
  /** For a note: its id, so the designer can go to it. */
  noteId: string | null;
  /** The note's words now, or the quote the model cited. */
  text: string;
}

export interface ProcessPart {
  id: string;
  kind: ProcessPartKind;
  title: string;
  /** What the agent does, or the rule it's held to. */
  detail: string;
  /** structure: the states along it. fork: the families. */
  values: string[];
  /** loop: the most passes before it stops and says so. */
  maxPasses: number;
  /** pause: the choices, and the designer's answer if they gave one. */
  options: string[];
  answer: string | null;
  cites: ProcessCite[];
  /** "designer" once the designer wrote or changed it. */
  source: "model" | "designer";
  /** For gates, loops and checks: who judges it. The agent checks its own; the designer's wait for their turn. */
  owner: "agent" | "designer";
  /** The layer it applies to, or null for every layer. */
  layer: LayerKey | null;
  /** It would be in the process without the designer's notes. Folded away unless included. */
  generic: boolean;
  included: boolean;
}

/** How a design held up against one gate, loop condition or check, on one pass. */
export interface CheckResult {
  partId: string;
  pass: boolean;
  note: string;
  /** Whether the agent checked it or the designer judged it. */
  by: "agent" | "designer";
}

/** How one of the designer's concepts shows up in a design, as the agent read it. */
export interface CoverageItem {
  concept: string;
  status: "expressed" | "partial" | "missing";
  how: string;
}

export interface DraftChecks {
  /** How many times it was drawn: 1, plus each rework. */
  passes: number;
  /** The results of the last pass. */
  results: CheckResult[];
  /** What happened on each pass, for the run log. */
  log: string[];
  /** The hardening report: how the concepts show up, what it couldn't fix, and how it ranked. */
  coverage?: CoverageItem[];
  unresolved?: string[];
  score?: number;
}

export type ProcessTask = "states";

/** What an exploration found, written up when the designer says that's it. The model's words. */
export interface Finding {
  summary: string;
  worked: string[];
  rejected: string[];
  open: string[];
}

export interface AgentProcess {
  id: string;
  screenId: string;
  threadId: string;
  task: ProcessTask;
  mode: ProcessMode;
  /** running: an agent stage is drawing. waiting: the designer's turn. finishing: writing up a finding. */
  status: "designing" | "ready" | "failed" | "running" | "waiting" | "finishing" | "done";
  error: string | null;
  /** What this screen is, in a sentence or two, as gleaned from the notes. The designer's once they rewrite it. */
  concept: { text: string; cites: ProcessCite[]; source: "model" | "designer" };
  /** What the design has to achieve, as gleaned from the notes. */
  goals: ProcessGoal[];
  /** The ladder: which layers are in, and each one's goal here. Empty for processes from before layers. */
  layers: ProcessLayer[];
  /** The layer the process is on, once started. */
  layer: LayerKey | null;
  /** Explore: how many takes each stage makes, and whether one of them is a wildcard. */
  takes: number;
  wildcard: boolean;
  /** Execute: carry on from the key frame without stopping when it passes every gate. */
  keepGoing: boolean;
  finding: Finding | null;
  /** The process an exploration led to, or the exploration this one came from. */
  fromProcessId: string | null;
  parts: ProcessPart[];
  /** The process the model would give with no notes at all, for comparison. */
  baseline: string[];
  /** Where the notes don't say enough for this work, in the model's words. */
  thin: string;
  /** The latest stage's round. Stages are rounds of the screen, numbered with the rest. */
  roundId: string | null;
  createdAt: string;
  updatedAt: string;
}

/** One design the process makes: a value from each set of states and fork. */
export interface PlannedFrame {
  key: string;
  label: string;
  coords: { partId: string; partTitle: string; value: string }[];
}

/** Most designs one run can make, so a run's cost stays in view. */
export const MAX_FRAMES = 24;

/** Every combination of the included states and forks: the designs a run will make. */
export function planFrames(parts: ProcessPart[]): PlannedFrame[] {
  const axes = parts.filter((p) => p.included && (p.kind === "structure" || p.kind === "fork") && p.values.length > 0);
  let frames: PlannedFrame["coords"][] = [[]];
  for (const axis of axes) {
    frames = frames.flatMap((coords) => axis.values.map((value) => [...coords, { partId: axis.id, partTitle: axis.title, value }]));
  }
  return frames.map((coords) => ({
    key: coords.map((c) => `${c.partId}=${c.value}`).join("|") || "single",
    label: coords.map((c) => c.value).join(" · ") || "The screen",
    coords,
  }));
}

// Recipes: how a thread's rounds of options get made, which the designer shapes over time.

/**
 * axis: what a fresh round's options differ on. slot: a kind of option a fresh round must
 * include. rule: something every design must or mustn't do. guide: drawing guidance.
 */
export type RecipeKind = "slot" | "rule" | "guide";

export interface RecipeItem {
  id: string;
  threadId: string;
  kind: RecipeKind;
  text: string;
  /** For rules and guidance: do it, or don't. Null for a plain instruction. */
  polarity: "do" | "dont" | null;
  /** Set when it applies to one screen only. */
  screenId: string | null;
  /** default: Fragment's starting recipe. promoted: lifted from a round. yours: written or rewritten by the designer. */
  source: "default" | "mine" | "promoted" | "yours";
  /** Where it was promoted from, for the designer, e.g. "Your rejection in round 3 on Home". */
  origin: string | null;
  /** What it was promoted from, so the same thing isn't promoted twice. */
  ref: string | null;
  /** Marks a default, so it can be restored; "exaggerated" is the slot the exaggerated option fills. */
  key: string | null;
  /** For style defaults: about the wireframe, or about visual design. Null for other kinds. */
  scope: GuideScope | null;
}

// A thread's goals and tasks: what its designs must achieve, and the design work to get through.

export interface ThreadGoal {
  id: string;
  threadId: string;
  text: string;
  /** suggested: offered by the model from the notes, waiting for the designer to keep it. */
  status: "suggested" | "kept";
  source: "yours" | "suggested" | "promoted";
  origin: string | null;
  ref: string | null;
}

export interface ThreadTask {
  id: string;
  threadId: string;
  text: string;
  /** The screen it's done on. For a screen that doesn't exist yet, its name; starting the task makes it. */
  screenId: string | null;
  screenName: string;
  status: "suggested" | "todo" | "active" | "done" | "skipped";
  source: "yours" | "suggested" | "promoted";
  origin: string | null;
  ref: string | null;
  /** For a finished task: the round it finished on, the design it settled on, and what it settled, in a line. */
  doneRoundId: string | null;
  doneRoundNumber: number | null;
  doneDraftId: string | null;
  settled: string | null;
  /** Whether the settled line is the model's proposal or the designer's words. */
  settledSource: "model" | "yours" | null;
}

/** How one design meets one of the thread's goals. */
export interface GoalCheck {
  goal: string;
  status: "met" | "partly" | "not";
  how: string;
  /** Where on the design it shows, as a box in the design's own pixels, measured from the part the model tagged. */
  box?: Region | null;
}

/** Something the model decided without the designer, asked back as a question they can settle. */
export interface Assumption {
  /** The question, put to the designer. */
  question: string;
  /** What the model went with. */
  assumed: string;
  /** The most likely other choice, offered as the second option. */
  alternative: string | null;
  /** The designer's answer, once given: "yes" keeps what was assumed. */
  answer: string | null;
}

/** One thing the designer said or did, and how the model read it for this round. */
export interface Understood {
  /** The designer's words, quoted, or a short name for what they did (e.g. "Picked C of round 9"). */
  heard: string;
  /** How the model took it. */
  took: string;
  /** The designer's correction, once given. */
  correction: string | null;
}

/** A queue of round goals the agent works through on its own, picking between rounds and saying why. */
export interface AutopilotRun {
  id: string;
  screenId: string;
  threadId: string;
  goals: string[];
  /** How many of the goals have been drawn. */
  step: number;
  status: "running" | "done" | "stopped" | "failed";
  error: string | null;
}

// Handing off to a coding agent

/** One screen or flow in an export, and the thread of it to hand off. */
export interface ExportItem {
  screenId: string;
  threadId: string;
}

/**
 * A piece of the brief. The model drafts it, citing what it drew on; once the designer
 * changes it, it's theirs, and the brief says so.
 */
export interface BriefSection {
  title?: string;
  text: string;
  /** Ids of what it draws on, as listed for the model: notes, picks, reasons, answers, goals. */
  cites: string[];
  edited: boolean;
}

export interface BriefSynthesis {
  /** The product's one idea. */
  concept: BriefSection;
  /** What the designer is optimising for, and why: a few principles, each with a title. */
  strategy: BriefSection[];
  items: {
    screenId: string;
    /** Where this screen or flow landed, and the idea of the design to build from. */
    direction: BriefSection;
    /** Decided, by the designer's picks, reasons and answers. */
    settled: BriefSection[];
    /** Not decided yet: the agent makes a reasonable call and lists it. */
    open: BriefSection[];
  }[];
  openQuestions: BriefSection[];
}

export interface ProjectExport {
  id: string;
  items: ExportItem[];
  status: "writing" | "ready" | "failed";
  synthesis: BriefSynthesis | null;
  error: string | null;
  createdAt: string;
  updatedAt: string;
}

/** A screen or flow as offered for export: its threads, and what each would hand off. */
export interface ExportCandidate {
  screenId: string;
  name: string;
  kind: ScreenKind;
  thumbUrl: string | null;
  threads: { id: string; name: string; builds: string | null; lastActive: string | null }[];
  /** The thread worked in most recently. */
  defaultThreadId: string | null;
}

/** The designer's answer to one piece of context a design gave them. */
export interface ContextCall {
  /** Which piece: "change:0", "goal:1", "interaction:2", "from-you:0", "from-model:3", "why"… */
  ref: string;
  verdict: "yes" | "no";
  /** What they said instead, when it's not quite right. */
  why: string | null;
  questionId: string;
}

/** Which Claude model Fragment's rounds run on. "balanced" keeps the heavy steps on Opus and moves the quick ones to Sonnet. */
export type ModelChoice = "claude-opus-5-5" | "balanced" | "claude-sonnet-5-5" | "claude-haiku-5-5" | "claude-fable-5-1";
export const DEFAULT_MODEL: ModelChoice = "claude-opus-5-5";
export const MODEL_CHOICES: { value: ModelChoice; label: string; hint: string }[] = [
  { value: "claude-opus-5-5", label: "Opus 5.5", hint: "The default. Strong designs, a fair share of your plan." },
  { value: "balanced", label: "Balanced", hint: "Opus 5.5 draws the designs; Sonnet 5.5 does the quick steps. Stretches your plan." },
  { value: "claude-sonnet-5-5", label: "Sonnet 5.5", hint: "Faster, and lighter on your plan." },
  { value: "claude-haiku-5-5", label: "Haiku 5.5", hint: "Fastest and lightest. Rougher designs." },
  { value: "claude-fable-5-1", label: "Fable 5.1", hint: "The most capable. Slower, and uses the most of your plan." },
];
export const asModelChoice = (value: unknown): ModelChoice => (MODEL_CHOICES.some((m) => m.value === value) ? (value as ModelChoice) : DEFAULT_MODEL);

/**
 * The defaults library: named sets of kinds of option, rules and style defaults, for every project.
 * Fragment's own set is built in; the designer adds their own. One set is what new threads start with.
 */
export interface DefaultsLibrary {
  sets: { id: string; name: string; count: number; builtIn: boolean; savedAt: string | null }[];
  startWith: string;
  /** The set this thread is on, and whether its approach has changed since. Null if it never used one. */
  current: { id: string; name: string; edited: boolean; changedIds: string[]; removed: number } | null;
}

/**
 * What a design is called wherever the designer reads it: its answer to the round's question, or its
 * name, shortened to `max` characters. Letters (A, B, C) are only for the model and file names.
 */
export function designTitle(label: string | null | undefined, answer?: string | null, max = 48): string {
  const t = String(answer || label || "a design").trim();
  return t.length > max ? `${t.slice(0, max - 1).trimEnd()}…` : t;
}
