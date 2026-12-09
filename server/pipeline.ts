import type Database from "better-sqlite3";
import path from "node:path";
import { FLOW_FRAMES, FRAMES, type ContextBundle, type Device, type NotePlan, type Region } from "../shared/types.js";
import { buildBundle, noteBlocks, toContent, type RoundStart } from "./context.js";
import { newId, now, projectDb, projectDir } from "./db.js";
import { GenerationError, generate, prompt } from "./model.js";
import { getProject, toInterpretation } from "./queries.js";
import { captureScreenshot, cropRegion, locate, type Layout } from "./screenshot.js";
import { splitParti } from "./parti.js";
import { threadFidelity } from "./threads.js";
import { slotFor } from "./recipe.js";
import { checkSources, marksOf, splitSources } from "./sources.js";
import { suggestRules } from "./ruleSuggestions.js";

type Row = Record<string, any>;

export const FIRST_ROUND_COUNT = 4;
export const NEXT_ROUND_COUNT = 3;

const INTERPRET_PROMPTS = {
  first: "interpret",
  pick: "interpret-variations",
  nudge: "interpret-nudge",
  mix: "interpret-mix",
  step: "interpret-step",
} as const;

const RENDER_PROMPTS = {
  first: "render",
  pick: "render-variation",
  nudge: "render-variation",
  mix: "render-mix",
  tangent: "render-tangent",
  process: "render-process",
  step: "render-variation",
} as const;

const INTERPRET_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["axis", "understood", "interpretations"],
  properties: {
    axis: { type: "string" },
    understood: {
      type: "array",
      items: { type: "object", additionalProperties: false, required: ["heard", "took"], properties: { heard: { type: "string" }, took: { type: "string" } } },
    },
    interpretations: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["label", "answer", "rationale", "noteIds", "manifestationIds", "fillsSlot"],
        properties: {
          label: { type: "string" },
          answer: { type: "string" },
          rationale: { type: "string" },
          noteIds: { type: "array", items: { type: "string" } },
          manifestationIds: { type: "array", items: { type: "string" } },
          fillsSlot: { type: "boolean" },
        },
      },
    },
  },
};

const SELECT_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["noteIds"],
  properties: { noteIds: { type: "array", items: { type: "string" } } },
};

/** Proposes which notes a screen draws on. If the model can't, every note is planned. */
export async function planNotes(projectId: string, name: string, purpose: string): Promise<NotePlan> {
  const db = projectDb(projectId);
  const all = (db.prepare(`SELECT id FROM notes WHERE deleted_at IS NULL`).all() as Row[]).map((r) => r.id as string);
  try {
    const blocks = noteBlocks(db, all);
    if (blocks.length === 0) return { plannedNoteIds: [], fallbackReason: null };
    const text = await generate({
      step: "selectNotes",
      schema: SELECT_SCHEMA,
      content: [...toContent(projectId, blocks), { type: "text", text: prompt("select-notes", { name, purpose }) }],
    });
    const known = new Set(all);
    const planned = (JSON.parse(text).noteIds as string[]).filter((id) => known.has(id));
    return { plannedNoteIds: planned, fallbackReason: null };
  } catch (error) {
    return { plannedNoteIds: all, fallbackReason: `${(error as Error).message} Every note is listed instead.` };
  }
}

/** One round at a time per screen, so every round's context includes the one before it. */
/** One round at a time per screen in each thread. Different threads can draw the same screen at once. */
export function screenIsBusy(db: Database.Database, screenId: string, threadId: string): boolean {
  return !!db
    .prepare(`SELECT 1 FROM rounds WHERE screen_id=? AND thread_id=? AND status IN ('interpreting', 'review', 'drawing')`)
    .get(screenId, threadId);
}

/** Rounds are numbered within a screen's thread. */
export const nextNumber = (db: Database.Database, screenId: string, threadId: string): number =>
  (db.prepare(`SELECT COALESCE(MAX(number), 0) n FROM rounds WHERE screen_id=? AND thread_id=?`).get(screenId, threadId) as Row).n + 1;

/** Creates a round and starts interpreting in the background. */
export function startRound(projectId: string, screenId: string, start: RoundStart): string {
  const db = projectDb(projectId);
  const { flow } = getProject(db);
  const threadId = start.threadId!;
  const number = nextNumber(db, screenId, threadId);
  const id = newId();
  // Rounds on the screen of the thread's current task belong to it, picks and nudges included.
  // A round goal the designer sets is the round's axis, in their words; otherwise the model proposes one.
  const roundGoal = start.roundGoal?.trim() ? start.roundGoal.trim().slice(0, 300) : null;
  db.prepare(
    `INSERT INTO rounds (id, screen_id, thread_id, parent_draft_id, trigger, trigger_reaction_id, number, flow, status, axis, goal_source, run_id, retry_of, missing, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'interpreting', ?, ?, ?, ?, ?, ?)`,
  ).run(id, screenId, threadId, start.parentDraftId, start.trigger, start.triggerReactionId, number, start.runId ? "immediate" : flow,
    roundGoal, roundGoal ? start.goalSource ?? "designer" : "model", start.runId ?? null, start.retryOf ?? null,
    start.missing?.trim() ? start.missing.trim().slice(0, 600) : null, now());
  void interpret(projectId, id);
  return id;
}

export function retryInterpret(projectId: string, roundId: string) {
  const db = projectDb(projectId);
  db.prepare(`UPDATE rounds SET status='interpreting', error=NULL WHERE id=?`).run(roundId);
  void interpret(projectId, roundId);
}

interface Parsed {
  axis: string;
  understood?: { heard: string; took: string }[];
  interpretations: { label: string; answer?: string; rationale: string; noteIds: string[]; manifestationIds?: string[]; fillsSlot: boolean }[];
}

export function checkInterpretations(value: Parsed, count: number, needsSlot: boolean): string | null {
  if (!value.axis?.trim()) return "no named axis";
  if (value.interpretations?.length !== count) {
    return `${value.interpretations?.length ?? 0} interpretations instead of ${count}`;
  }
  const filling = value.interpretations.filter((i) => i.fillsSlot).length;
  if (needsSlot && filling !== 1) return `${filling} options filling the slot instead of 1`;
  if (value.interpretations.some((i) => !i.label.trim() || !i.rationale.trim())) return "an empty label or rationale";
  return null;
}

const roundStart = (round: Row): RoundStart => ({
  trigger: round.trigger,
  parentDraftId: round.parent_draft_id,
  triggerReactionId: round.trigger_reaction_id,
  tangentId: round.tangent_id,
  threadId: round.thread_id,
  taskId: round.task_id,
});

const MOVE_NAMES: Record<string, string> = {
  exaggerate: "Exaggerate", invert: "Invert", analogy: "Analogy", contrast: "Contrast", adjacent: "Adjacent",
};

/**
 * Draws a tangent as one draft on a screen: a provocation, not a candidate. There's nothing
 * to interpret, so the tangent itself is the single interpretation and drawing starts at once.
 */
export function startProvocation(projectId: string, screenId: string, threadId: string, tangentId: string): string {
  const db = projectDb(projectId);
  const tangent = db.prepare(`SELECT * FROM tangents WHERE id=?`).get(tangentId) as Row;
  const number = nextNumber(db, screenId, threadId);
  const id = newId();
  db.prepare(
    `INSERT INTO rounds (id, screen_id, thread_id, trigger, tangent_id, number, flow, status, created_at)
     VALUES (?, ?, ?, 'tangent', ?, ?, 'immediate', 'drawing', ?)`,
  ).run(id, screenId, threadId, tangentId, number, now());
  const bundle = buildBundle(db, screenId, { trigger: "tangent", parentDraftId: null, triggerReactionId: null, tangentId, threadId });
  db.prepare(`UPDATE rounds SET bundle=? WHERE id=?`).run(JSON.stringify(bundle), id);
  db.prepare(
    `INSERT INTO interpretations (id, round_id, position, label, rationale, note_ids, status, source)
     VALUES (?, ?, 0, ?, ?, '[]', 'confirmed', 'tool')`,
  ).run(newId(), id, `${MOVE_NAMES[tangent.move] ?? "Tangent"}, drawn as a provocation`, tangent.text);
  void drawRound(projectId, id);
  return id;
}

async function interpret(projectId: string, roundId: string) {
  const db = projectDb(projectId);
  try {
    const round = db.prepare(`SELECT * FROM rounds WHERE id=?`).get(roundId) as Row;
    const bundle = buildBundle(db, round.screen_id, roundStart(round));
    db.prepare(`UPDATE rounds SET bundle=? WHERE id=?`).run(JSON.stringify(bundle), roundId);

    const isFirst = round.trigger === "first";
    // A fresh round fills the thread's one slot, if it has one (the exaggerated option, by default):
    // exactly one option says it fills it, which is checked.
    const slot = isFirst ? slotFor(db, round.thread_id, round.screen_id) : null;
    // A step of a task starts with as many options as a fresh round: it's new work, built on what's settled.
    const count = isFirst || round.trigger === "step" ? FIRST_ROUND_COUNT : NEXT_ROUND_COUNT;
    const designerGoal = round.goal_source === "designer" && round.axis ? round.axis as string : null;
    // Drawn again because none of a round's designs were close: name them, so these are different.
    const retried = round.retry_of ? db.prepare(`SELECT number, axis FROM rounds WHERE id=?`).get(round.retry_of) as Row | undefined : undefined;
    const notThese = retried
      ? (db.prepare(`SELECT label, answer FROM interpretations WHERE round_id=? ORDER BY position`).all(round.retry_of) as Row[])
          .map((i) => `- ${i.label}${i.answer ? `: ${i.answer}` : ""}`)
      : [];
    const againText = retried
      ? `\n\nThe designer said none of round ${retried.number}'s designs were close to what they want. Don't propose these again, or small changes of them; find genuinely different answers:\n${notThese.join("\n")}${round.missing ? `\nWhat they said was missing: "${round.missing}"` : ""}${!round.axis && retried.axis ? `\nThat round explored: "${retried.axis}". You may keep that question or ask a better one.` : ""}`
      : "";
    const modelGoal = round.goal_source === "model" && round.axis
      ? `\n\nThis round's goal, what it should settle, carries over: "${round.axis}". Use it exactly as \`axis\`, and make every option a different answer to it.`
      : "";
    const task = prompt(INTERPRET_PROMPTS[round.trigger as Exclude<RoundStart["trigger"], "tangent">], { count }) + (designerGoal
      ? `\n\nThe designer set this round's goal, what it should settle: "${designerGoal}". That is the axis. Use their words exactly as \`axis\`, and make every option a different answer to it.`
      : "") + modelGoal + againText + (threadFidelity(db, round.thread_id) === "blueprint"
      ? "\n\nThese will be drawn as outline mockups: the real screen in thin lines, with layout, grid, structure, type and copy and no visual design. So make the options differ in those, and in what the screen does, never in colour, imagery or visual style."
      : threadFidelity(db, round.thread_id) === "wireframe"
      ? "\n\nThese will be drawn as high-fidelity greyscale wireframes: layout, grid, structure, type and copy, finished in greys (fills, depth and texture allowed) but with no colour or brand. So make the options differ in structure and in what the screen does, never in colour, imagery or brand style."
      : "") + (screenKind(db, round.screen_id) === "flow"
      ? "\n\nThis is a flow, in `<flow>`: each option is a different way through its task, drawn later as a strip of 3 to 6 steps. Make the options differ in the path: which steps there are, their order, what's combined or skipped, and where the person decides. Name each option by its path, and say in its rationale how the path goes."
      : "");
    const content = [...toContent(projectId, bundle.blocks), { type: "text" as const, text: `${task}\n\n${prompt("context-round")}` }];

    // The schema can't express array length or "exactly one exaggerated", so check and retry once.
    let parsed: Parsed | null = null;
    let problem: string | null = null;
    for (let attempt = 0; attempt < 2 && !parsed; attempt++) {
      const value = JSON.parse(await generate({ step: "interpret", schema: INTERPRET_SCHEMA, content })) as Parsed;
      problem = checkInterpretations(value, count, !!slot);
      if (!problem) parsed = value;
    }
    if (!parsed) throw new GenerationError(`The model returned ${problem}. Try again.`);

    const known = new Set(
      JSON.parse((db.prepare(`SELECT included_note_ids v FROM screens WHERE id=?`).get(round.screen_id) as Row).v) as string[],
    );
    const sentManifestations = new Set(
      bundle.blocks.flatMap((b) => (b.kind === "text" ? [...b.text.matchAll(/\[manifestation ([a-f0-9]+)\]/g)].map((m) => m[1]!) : [])),
    );
    const insert = db.prepare(
      `INSERT INTO interpretations (id, round_id, position, label, rationale, note_ids, manifestation_ids, exaggerated, answer, slot)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    db.transaction(() => {
      db.prepare(`DELETE FROM interpretations WHERE round_id=?`).run(roundId);
      parsed!.interpretations.forEach((item, position) => {
        insert.run(
          newId(), roundId, position, item.label.trim(), item.rationale.trim(),
          JSON.stringify(item.noteIds.filter((id) => known.has(id))),
          JSON.stringify((item.manifestationIds ?? []).filter((id) => sentManifestations.has(id))),
          slot && item.fillsSlot && slot.key === "exaggerated" ? 1 : 0,
          item.answer?.trim().slice(0, 120) || null,
          slot && item.fillsSlot ? slot.text : null,
        );
      });
      const understood = (parsed!.understood ?? [])
        .filter((u) => u?.heard?.trim() && u?.took?.trim())
        .slice(0, 4)
        .map((u) => ({ heard: u.heard.trim().slice(0, 300), took: u.took.trim().slice(0, 300), correction: null }));
      db.prepare(`UPDATE rounds SET axis=?, understood=?, status=? WHERE id=?`).run(
        designerGoal ?? (round.axis ? String(round.axis) : null) ?? parsed!.axis.trim(), JSON.stringify(understood), round.flow === "review" ? "review" : "drawing", roundId,
      );
    })();
    if (round.flow !== "review") await drawRound(projectId, roundId);
  } catch (error) {
    db.prepare(`UPDATE rounds SET status='failed', error=? WHERE id=?`).run((error as Error).message, roundId);
  }
}

/** Starts drawing. Interpretations the designer dropped stay on record but aren't drawn. */
export async function drawRound(projectId: string, roundId: string) {
  const db = projectDb(projectId);
  const interpretations = db
    .prepare(`SELECT * FROM interpretations WHERE round_id=? AND status != 'dismissed' ORDER BY position`)
    .all(roundId) as Row[];
  db.prepare(`UPDATE rounds SET status='drawing', draw_started_at=? WHERE id=?`).run(now(), roundId);
  const insert = db.prepare(
    `INSERT INTO drafts (id, round_id, interpretation_id, status, created_at) VALUES (?, ?, ?, 'drawing', ?)`,
  );
  const draftIds = interpretations.map((i) => {
    const id = newId();
    insert.run(id, roundId, i.id, now());
    return id;
  });
  await Promise.allSettled(draftIds.map((id) => renderDraft(projectId, id)));
}

export function retryDraft(projectId: string, draftId: string) {
  const db = projectDb(projectId);
  const { round_id: roundId } = db.prepare(`SELECT round_id FROM drafts WHERE id=?`).get(draftId) as Row;
  db.prepare(`UPDATE drafts SET status='drawing', error=NULL WHERE id=?`).run(draftId);
  // A stage of an agent process stays settled: it's the designer's turn, and this is one design.
  db.prepare(`UPDATE rounds SET status='drawing' WHERE id=? AND trigger != 'process'`).run(roundId);
  void renderDraft(projectId, draftId);
}

export function extractHtml(reply: string): string {
  const fenced = reply.match(/```(?:html)?\s*\n([\s\S]*?)```/i);
  const html = (fenced?.[1] ?? reply).trim();
  const start = html.search(/<!doctype html|<html/i);
  if (start === -1) throw new GenerationError("The model did not return an HTML document. Try again.");
  return html.slice(start);
}

/** Screenshots a draft and records its height. Pointing at a draft needs both. */
export async function measureDraft(projectId: string, draftId: string): Promise<void> {
  const db = projectDb(projectId);
  const draft = db.prepare(`SELECT html FROM drafts WHERE id=?`).get(draftId) as Row | undefined;
  if (!draft?.html) return;
  const file = `${draftId}.png`;
  const size = await captureScreenshot(
    draft.html, getProject(db).device, path.join(projectDir(projectId), "screenshots", file), layoutOf(db, draftId),
  );
  db.prepare(`UPDATE drafts SET screenshot=?, doc_height=?, doc_width=?, mark_boxes=? WHERE id=?`)
    .run(file, size.height, size.width, Object.keys(size.marks).length ? JSON.stringify(size.marks) : null, draftId);
}

/**
 * Draws one draft from its round's bundle. `extra` is added to the task, as when an agent
 * process reworks a design that failed a gate.
 */
export async function renderDraft(projectId: string, draftId: string, extra = "") {
  const db = projectDb(projectId);
  const draft = db.prepare(`SELECT * FROM drafts WHERE id=?`).get(draftId) as Row;
  const round = db.prepare(`SELECT * FROM rounds WHERE id=?`).get(draft.round_id) as Row;
  const project = getProject(db);
  const frame = FRAMES[project.device];
  try {
    const bundle = JSON.parse(round.bundle) as ContextBundle;
    const all = (
      db.prepare(`SELECT * FROM interpretations WHERE round_id=? ORDER BY position`).all(round.id) as Row[]
    ).map((i) => toInterpretation(i, db));
    const own = all.find((i) => i.id === draft.interpretation_id)!;
    const siblings = all
      .filter((i) => i.id !== own.id && i.status !== "dismissed")
      .map((i) => `- ${i.label}`)
      .join("\n");
    // A layer of an agent process draws at that layer's fidelity; its States layer draws the states it was given.
    const layered = round.trigger === "process" && !["key-frame", "rest", "rework"].includes(round.stage_kind);
    const task = prompt(layered ? "render-layer" : RENDER_PROMPTS[round.trigger as keyof typeof RENDER_PROMPTS], {
      tangent: own.rationale,
      device: project.device,
      width: frame.width,
      height: frame.height,
      axis: round.axis ?? "",
      label: own.label,
      rationale: own.rationale,
      manifestations: own.manifestations.length
        ? `It uses these ways the designer's concepts can show up:\n${own.manifestations.map((m) => `- ${m.conceptName}: ${m.description}`).join("\n")}`
        : "",
      exaggerated: !own.exaggerated
        ? own.slot ? `This draft fills the designer's slot for this round: "${own.slot}". Make that unmistakable.` : ""
        : layered
          ? "This is the agent's wildcard: a candidate the notes don't obviously point to. Commit to it fully, so the designer can see what it opens up."
          : "This is the deliberately exaggerated draft. Push the idea past what you would ship, so its limits become visible.",
      siblings: siblings || "(none)",
      source: round.trigger === "nudge" ? "nudged_draft" : "picked_draft",
    });
    const sourcesTask = prompt("sources", {
      interpretation:
        own.source === "designer"
          ? `The designer wrote this interpretation themselves, so you may cite it as {"kind": "interpretation"}.`
          : "The interpretation and what the round explores are your own reading of the notes, not the designer's words. Cite the notes behind them instead.",
      startDraft: ["pick", "nudge", "mix", "step"].includes(round.trigger) || (round.trigger === "process" && !!round.parent_draft_id)
        ? `For things kept from the draft this round started from, which the designer chose, cite {"kind": "start_draft"}.`
        : "",
      changes: ["pick", "nudge", "mix", "step"].includes(round.trigger) && round.parent_draft_id
        ? "- `changes`: each `{ \"text\": …, \"at\": […] }`, what you changed from the design this round started from, at the level of the idea: how it now works, reads or behaves differently, and what that changes for the person using it (\"Sending is now a separate, deliberate step instead of happening on release\"). 1 to 3 items, the most important first. Fold small visual or layout tweaks into at most one final item (\"Smaller tweaks: the hint is gone, the total is larger\"), and leave that out if there's nothing else."
        : "- Leave `changes` empty: this round didn't start from a design.",
    });
    const reply = await generate({
      step: "render",
      content: [...toContent(projectId, bundle.blocks), {
        type: "text",
        text: [task, prompt(threadFidelity(db, round.thread_id)), flowTask(db, round.screen_id, project.device), extra, prompt("parti"), prompt("structure-notes"), sourcesTask].filter(Boolean).join("\n\n"),
      }],
    });
    const { rest: withoutSources, raw } = splitSources(reply);
    // A parti that can't be read is left out. The draft matters more than its diagram.
    const { rest: withoutParti, parti } = splitParti(withoutSources);
    const { rest, grid, interactions } = splitStructureNotes(withoutParti);
    const html = extractHtml(rest);
    const context = draftContext(raw);
    const sources = checkSources(raw, {
      bundle,
      hasStartDraft: ["pick", "nudge", "mix", "step"].includes(round.trigger) || (round.trigger === "process" && !!round.parent_draft_id),
      designerInterpretation: own.source === "designer",
    });
    // Where each piece of context shows: its ref → the data-mark labels it gave.
    const markRefs: Record<string, string[]> = { ...context.at };
    interactions?.forEach((x, i) => { if (x.at?.length) markRefs[`interaction:${i}`] = x.at; });
    sources?.fromYou.forEach((x, i) => { if (x.at?.length) markRefs[`from-you:${i}`] = x.at; });
    sources?.fromModel.forEach((x, i) => { if (x.at?.length) markRefs[`from-model:${i}`] = x.at; });
    db.prepare(`UPDATE drafts SET html=?, sources=?, parti=?, goals=NULL, grid=?, interactions=?, changes=?, tradeoffs=?, assumptions=?, mark_refs=?, error=NULL WHERE id=?`)
      .run(html, sources ? JSON.stringify(sources) : null, parti ? JSON.stringify(parti) : null,
        grid, interactions ? JSON.stringify(interactions) : null,
        JSON.stringify(context.changes), JSON.stringify(context.tradeoffs), JSON.stringify(context.assumptions),
        Object.keys(markRefs).length ? JSON.stringify(markRefs) : null, draftId);

    // About a second, and worth it: the draft arrives ready to point at.
    // If the browser fails, the draft still shows. Only pointing and vision input lose out.
    try {
      await measureDraft(projectId, draftId);
    } catch (error) {
      console.error(`Screenshot failed for draft ${draftId}:`, (error as Error).message);
    }
    db.prepare(`UPDATE drafts SET status='ready' WHERE id=?`).run(draftId);
    settleRound(projectId, db, round.id);
  } catch (error) {
    db.prepare(`UPDATE drafts SET status='failed', error=? WHERE id=?`).run((error as Error).message, draftId);
    settleRound(projectId, db, round.id);
  }
}

function settleRound(projectId: string, db: Database.Database, roundId: string) {
  // An agent process settles its own round, since a design can be drawn more than once.
  if ((db.prepare(`SELECT trigger FROM rounds WHERE id=?`).get(roundId) as Row | undefined)?.trigger === "process") return;
  const { open } = db
    .prepare(`SELECT COUNT(*) open FROM drafts WHERE round_id=? AND status='drawing'`)
    .get(roundId) as Row;
  if (open === 0) {
    const settled = db.prepare(
      `UPDATE rounds SET status='done', draw_finished_at=COALESCE(draw_finished_at, ?) WHERE id=? AND status != 'done'`,
    ).run(now(), roundId).changes > 0;
    // With the round drawn, see whether the designer's direction keeps repeating something worth a rule.
    const r = settled ? db.prepare(`SELECT screen_id, thread_id FROM rounds WHERE id=?`).get(roundId) as Row | undefined : undefined;
    if (r) void suggestRules(projectId, r.screen_id, r.thread_id).catch((error) => console.warn(`Rule suggestions failed: ${(error as Error).message}`));
  }
}

// Pointing

const screenKind = (db: Database.Database, screenId: string): string =>
  ((db.prepare(`SELECT kind FROM screens WHERE id=?`).get(screenId) as Row | undefined)?.kind as string | undefined) ?? "screen";

/** For a flow: how to draw the strip of steps. Empty for a screen. */
function flowTask(db: Database.Database, screenId: string, device: Device): string {
  if (screenKind(db, screenId) !== "flow") return "";
  const frame = FLOW_FRAMES[device];
  const started = (db.prepare(`SELECT from_draft_id FROM screens WHERE id=?`).get(screenId) as Row | undefined)?.from_draft_id;
  return prompt("flow", {
    width: frame.width, height: frame.height,
    start: started ? "The first step is the screen in `<flow_start>`, redrawn at this step's size and at the fidelity asked for, keeping what it is." : "",
  });
}

/** A draft on a flow is a strip of steps, as wide as it was measured; anything else is one device frame. */
export function layoutOf(db: Database.Database, draftId: string): Layout {
  const r = db.prepare(
    `SELECT screens.kind, drafts.doc_width FROM drafts JOIN rounds ON rounds.id = drafts.round_id JOIN screens ON screens.id = rounds.screen_id WHERE drafts.id=?`,
  ).get(draftId) as Row | undefined;
  return r?.kind === "flow" ? { flow: true, width: r.doc_width ?? null } : {};
}

const draftHtml = (db: Database.Database, draftId: string): string => {
  const row = db.prepare(`SELECT html FROM drafts WHERE id=?`).get(draftId) as Row | undefined;
  if (!row?.html) throw new GenerationError("That draft has no HTML to point at.");
  return row.html;
};

export function locateIn(projectId: string, draftId: string, region: Region) {
  const db = projectDb(projectId);
  return locate(draftHtml(db, draftId), getProject(db).device, region, layoutOf(db, draftId));
}

/**
 * Resolves a region to its element and saves a crop of it. A click becomes the element's box,
 * so the crop shows the whole thing that was clicked rather than a speck.
 */
export async function capturePoint(projectId: string, draftId: string, region: Region, cropId: string) {
  const db = projectDb(projectId);
  const html = draftHtml(db, draftId);
  const { device } = getProject(db);
  const layout = layoutOf(db, draftId);
  const located = await locate(html, device, region, layout);
  const isClick = region.width < 6 && region.height < 6;
  const area = isClick ? located.box : region;
  const crop = `${cropId}.png`;
  await cropRegion(html, device, area, path.join(projectDir(projectId), "screenshots", crop), layout);
  return { located, area, crop };
}

/**
 * The grid a design states it's laid out on, and what it does when used. Taken out of the reply
 * before the HTML is, since they follow it. Either can be missing: the draft matters more.
 */
export function splitStructureNotes(reply: string): { rest: string; grid: string | null; interactions: { what: string; does: string; at?: string[] }[] | null } {
  let rest = reply;
  const gridMatch = rest.match(/<grid>([\s\S]*?)<\/grid>/i);
  if (gridMatch) rest = rest.replace(gridMatch[0], "");
  const grid = gridMatch?.[1]?.replace(/\s+/g, " ").trim().slice(0, 200) || null;
  const listMatch = rest.match(/<interactions>([\s\S]*?)<\/interactions>/i);
  if (listMatch) rest = rest.replace(listMatch[0], "");
  const interactions = (listMatch?.[1] ?? "").split("\n").flatMap((line) => {
    const m = line.trim().match(/^[-*•]\s*(.+?):\s+(.+)$/);
    if (!m) return [];
    // "The amount [amount]": the part's data-mark label(s), in brackets after its name.
    const labelled = m[1]!.match(/^(.*?)\s*\[([^\]]*)\]\s*$/);
    const at = labelled ? marksOf(labelled[2]!.split(/[\s,]+/)) : [];
    return [{ what: (labelled ? labelled[1]! : m[1]!).trim().slice(0, 120), does: m[2]!.trim().slice(0, 300), ...(at.length ? { at } : {}) }];
  }).slice(0, 8);
  return { rest, grid, interactions: interactions.length ? interactions : null };
}

/** What a design tells the designer back: what changed, the trade-offs it makes, and what it assumed. */
function draftContext(raw: string | null): { changes: string[]; tradeoffs: { favours: string; cost: string | null; verdict: null; against: { round: number | null; said: string } | null }[]; assumptions: { question: string; assumed: string; alternative: string | null; answer: null }[]; at: Record<string, string[]> } {
  const empty = { changes: [], tradeoffs: [], assumptions: [], at: {} };
  if (!raw) return empty;
  try {
    const parsed = JSON.parse(raw.replace(/```(?:json)?/gi, "").trim());
    const line = (v: unknown, max = 300) => (typeof v === "string" && v.trim() ? v.trim().slice(0, max) : null);
    // Where each piece shows, by its ref ("change:0", "tradeoff:1"…), from the labels it gives in `at`.
    const at: Record<string, string[]> = {};
    const note = (ref: string, v: unknown) => { const m = marksOf(v); if (m.length) at[ref] = m; };
    // A change can be a plain line, or { text, at }.
    const changes = (Array.isArray(parsed?.changes) ? parsed.changes : [])
      .flatMap((c: any) => { const text = line(typeof c === "string" ? c : c?.text, 200); return text ? [{ text, at: c?.at }] : []; }).slice(0, 5);
    changes.forEach((c: { at: unknown }, i: number) => note(`change:${i}`, c.at));
    const tradeoffItems = (Array.isArray(parsed?.tradeoffs) ? parsed.tradeoffs : line(parsed?.bet) ? [{ favours: parsed.bet, cost: parsed?.cost }] : [])
      .filter((t: any) => line(t?.favours));
    tradeoffItems.forEach((t: any, i: number) => note(`tradeoff:${i}`, t?.at));
    const assumptionItems = (Array.isArray(parsed?.assumptions) ? parsed.assumptions : []).filter((a: any) => line(a?.question) && line(a?.assumed)).slice(0, 3);
    assumptionItems.forEach((a: any, i: number) => note(`assumption:${i}`, a?.at));
    return {
      at,
      changes: changes.map((c: { text: string }) => c.text),
      // As many as it really makes. A reply in the older shape (one bet and cost) still counts as one.
      tradeoffs: (Array.isArray(parsed?.tradeoffs) ? parsed.tradeoffs : line(parsed?.bet) ? [{ favours: parsed.bet, cost: parsed?.cost }] : [])
        .flatMap((t: any) => (line(t?.favours) ? [{
          favours: line(t.favours)!, cost: line(t?.cost), verdict: null,
          // A trade the designer already called not worth it, which the model owns up to.
          against: line(t?.against?.said) ? { round: Number.isInteger(t.against.round) ? t.against.round : null, said: line(t.against.said)! } : null,
        }] : [])),
      assumptions: (Array.isArray(parsed?.assumptions) ? parsed.assumptions : [])
        .flatMap((a: any) => (line(a?.question) && line(a?.assumed) ? [{ question: line(a.question)!, assumed: line(a.assumed)!, alternative: line(a?.alternative, 160), answer: null }] : []))
        .slice(0, 3),
    };
  } catch {
    return empty;
  }
}
