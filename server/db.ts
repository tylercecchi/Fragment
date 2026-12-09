import Database from "better-sqlite3";
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const DATA_DIR = process.env.FRAGMENT_DATA_DIR ?? path.join(root, "data");
export const PROMPTS_DIR = path.join(root, "prompts");

const SCHEMA = `
CREATE TABLE IF NOT EXISTS project (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, device TEXT NOT NULL,
  flow TEXT NOT NULL DEFAULT 'review', created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS notes (
  id TEXT PRIMARY KEY, text TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL, deleted_at TEXT
);
CREATE TABLE IF NOT EXISTS attachments (
  id TEXT PRIMARY KEY, note_id TEXT NOT NULL REFERENCES notes(id),
  file TEXT NOT NULL, media_type TEXT NOT NULL, created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS screens (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, purpose TEXT NOT NULL,
  included_note_ids TEXT NOT NULL, excluded_note_ids TEXT NOT NULL, created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS rounds (
  id TEXT PRIMARY KEY, screen_id TEXT NOT NULL REFERENCES screens(id),
  parent_draft_id TEXT, number INTEGER NOT NULL, flow TEXT NOT NULL, status TEXT NOT NULL,
  axis TEXT, error TEXT, bundle TEXT, created_at TEXT NOT NULL,
  draw_started_at TEXT, draw_finished_at TEXT
);
CREATE TABLE IF NOT EXISTS interpretations (
  id TEXT PRIMARY KEY, round_id TEXT NOT NULL REFERENCES rounds(id), position INTEGER NOT NULL,
  label TEXT NOT NULL, rationale TEXT NOT NULL, note_ids TEXT NOT NULL,
  exaggerated INTEGER NOT NULL DEFAULT 0, source TEXT NOT NULL DEFAULT 'tool',
  status TEXT NOT NULL DEFAULT 'suggested'
);
CREATE TABLE IF NOT EXISTS drafts (
  id TEXT PRIMARY KEY, round_id TEXT NOT NULL REFERENCES rounds(id),
  interpretation_id TEXT NOT NULL REFERENCES interpretations(id),
  status TEXT NOT NULL, error TEXT, html TEXT, screenshot TEXT, created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS reactions (
  id TEXT PRIMARY KEY, draft_id TEXT NOT NULL REFERENCES drafts(id),
  kind TEXT NOT NULL, text TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL
);
`;

export const newId = () => randomBytes(5).toString("hex");
export const now = () => new Date().toISOString();

const VALID_ID = /^[a-f0-9]{10}$/;
const open = new Map<string, Database.Database>();

export const projectsDir = () => path.join(DATA_DIR, "projects");
export const projectDir = (id: string) => path.join(projectsDir(), id);

export function projectExists(id: string): boolean {
  return VALID_ID.test(id) && fs.existsSync(path.join(projectDir(id), "project.db"));
}

/**
 * Each entry upgrades the schema by one version. SCHEMA above is version 0, so new and
 * existing databases end up with the same tables. Never edit an entry once shipped.
 */
const MIGRATIONS: string[] = [
  // 1: Phase 2. Point, reject, nudge and mix reactions; settled screens; decisions.
  `
  ALTER TABLE reactions ADD COLUMN region TEXT;
  ALTER TABLE reactions ADD COLUMN element_path TEXT;
  ALTER TABLE reactions ADD COLUMN element_html TEXT;
  ALTER TABLE reactions ADD COLUMN crop TEXT;
  ALTER TABLE reactions ADD COLUMN mix_sources TEXT;
  ALTER TABLE rounds ADD COLUMN trigger TEXT NOT NULL DEFAULT 'first';
  ALTER TABLE rounds ADD COLUMN trigger_reaction_id TEXT;
  UPDATE rounds SET trigger = 'pick' WHERE parent_draft_id IS NOT NULL;
  ALTER TABLE drafts ADD COLUMN doc_height INTEGER;
  ALTER TABLE screens ADD COLUMN settled_draft_id TEXT;
  ALTER TABLE screens ADD COLUMN settled_at TEXT;
  ALTER TABLE screens ADD COLUMN decisions_status TEXT;
  ALTER TABLE screens ADD COLUMN decisions_error TEXT;
  CREATE TABLE decisions (
    id TEXT PRIMARY KEY, screen_id TEXT NOT NULL REFERENCES screens(id),
    statement TEXT NOT NULL, reasons TEXT NOT NULL, rejected_alternatives TEXT NOT NULL,
    source_reaction_ids TEXT NOT NULL, status TEXT NOT NULL, source TEXT NOT NULL,
    created_at TEXT NOT NULL, updated_at TEXT NOT NULL
  );
  `,
  // 2: Bookmarks replace settling and decisions. A settled draft becomes a bookmark.
  // The decision tables stay, unused, so nothing written before is destroyed.
  `
  CREATE TABLE bookmarks (
    id TEXT PRIMARY KEY, draft_id TEXT NOT NULL UNIQUE REFERENCES drafts(id), created_at TEXT NOT NULL
  );
  INSERT INTO bookmarks (id, draft_id, created_at)
    SELECT lower(hex(randomblob(5))), settled_draft_id, COALESCE(settled_at, created_at)
    FROM screens WHERE settled_draft_id IS NOT NULL;
  ALTER TABLE screens ADD COLUMN reference_draft_ids TEXT NOT NULL DEFAULT '[]';
  `,
  // 3: Phase 3. The canvas: positions, free-standing summaries, concept frames,
  // relationships, manifestations. Tool suggestions live in the same tables, marked by source and status.
  `
  ALTER TABLE notes ADD COLUMN kind TEXT NOT NULL DEFAULT 'note';
  ALTER TABLE notes ADD COLUMN x REAL;
  ALTER TABLE notes ADD COLUMN y REAL;
  CREATE TABLE concepts (
    id TEXT PRIMARY KEY, name TEXT NOT NULL, summary TEXT NOT NULL DEFAULT '', note_ids TEXT NOT NULL DEFAULT '[]',
    x REAL, y REAL, width REAL, height REAL,
    source TEXT NOT NULL, status TEXT NOT NULL, question TEXT, created_at TEXT NOT NULL
  );
  CREATE TABLE relationships (
    id TEXT PRIMARY KEY, from_kind TEXT NOT NULL, from_id TEXT NOT NULL, to_kind TEXT NOT NULL, to_id TEXT NOT NULL,
    kind TEXT NOT NULL, label TEXT NOT NULL DEFAULT '',
    source TEXT NOT NULL, status TEXT NOT NULL, question TEXT, created_at TEXT NOT NULL
  );
  CREATE TABLE manifestations (
    id TEXT PRIMARY KEY, concept_id TEXT NOT NULL REFERENCES concepts(id), description TEXT NOT NULL,
    source TEXT NOT NULL, status TEXT NOT NULL, created_at TEXT NOT NULL
  );
  ALTER TABLE interpretations ADD COLUMN manifestation_ids TEXT NOT NULL DEFAULT '[]';
  `,
  // 4: Saved parts of drafts, kept on the shelf to mix later or give to other screens.
  `
  CREATE TABLE parts (
    id TEXT PRIMARY KEY, draft_id TEXT NOT NULL REFERENCES drafts(id), region TEXT NOT NULL,
    element_path TEXT, element_html TEXT, crop TEXT NOT NULL, note TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL
  );
  ALTER TABLE screens ADD COLUMN reference_part_ids TEXT NOT NULL DEFAULT '[]';
  `,
  // 5: Phase 4. Tangents on notes, concepts and connections; kept ones become notes;
  // a tangent can be drawn as a provocation round.
  `
  CREATE TABLE tangents (
    id TEXT PRIMARY KEY, target_kind TEXT NOT NULL, target_id TEXT NOT NULL, move TEXT NOT NULL,
    text TEXT NOT NULL, status TEXT NOT NULL, note_id TEXT, created_at TEXT NOT NULL
  );
  ALTER TABLE notes ADD COLUMN from_tangent_id TEXT;
  ALTER TABLE rounds ADD COLUMN tangent_id TEXT;
  `,
  // 6: Sources. Each draft records what came from the designer and what the model decided.
  `
  ALTER TABLE drafts ADD COLUMN sources TEXT;
  `,
  // 7: Threads. A thread is a direction drawn across every screen. Screens and notes are shared;
  // each round belongs to one thread. Notes and concepts are shared unless tied to threads.
  // Existing work becomes the first thread, so nothing moves.
  `
  CREATE TABLE threads (
    id TEXT PRIMARY KEY, name TEXT NOT NULL, statement TEXT NOT NULL DEFAULT '', position INTEGER NOT NULL,
    archived_at TEXT, created_at TEXT NOT NULL
  );
  CREATE TABLE thread_items (
    thread_id TEXT NOT NULL REFERENCES threads(id), kind TEXT NOT NULL, item_id TEXT NOT NULL,
    PRIMARY KEY (thread_id, kind, item_id)
  );
  INSERT INTO threads (id, name, statement, position, created_at)
    VALUES (lower(hex(randomblob(5))), 'Main', '', 0, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
  ALTER TABLE rounds ADD COLUMN thread_id TEXT;
  UPDATE rounds SET thread_id = (SELECT id FROM threads LIMIT 1);
  `,
  // 8: Partis. Each draft's organizing idea, as a line and a small diagram, written by the model.
  `
  ALTER TABLE drafts ADD COLUMN parti TEXT;
  `,
  // 9: Setting a direction aside. The designer's reason, if they gave one, is told to other threads.
  `
  ALTER TABLE threads ADD COLUMN set_aside_reason TEXT NOT NULL DEFAULT '';
  `,
  // 10: Inspiration images. A note of kind 'inspiration' holds the image; the model breaks it
  // down into aspects, and each one the designer keeps becomes a note of its own.
  `
  CREATE TABLE breakdowns (
    note_id TEXT PRIMARY KEY REFERENCES notes(id), subject TEXT NOT NULL, purpose TEXT NOT NULL,
    edited INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL
  );
  CREATE TABLE aspects (
    id TEXT PRIMARY KEY, inspiration_id TEXT NOT NULL REFERENCES notes(id), category TEXT NOT NULL, text TEXT NOT NULL,
    region TEXT, status TEXT NOT NULL DEFAULT 'suggested', note_id TEXT, created_at TEXT NOT NULL
  );
  ALTER TABLE notes ADD COLUMN from_aspect_id TEXT;
  `,
  // 11: Agent processes. A process is designed from the notes, shown and revised, then run as
  // a round of trigger 'process' whose drafts carry how they held up against its gates.
  `
  CREATE TABLE processes (
    id TEXT PRIMARY KEY, screen_id TEXT NOT NULL, thread_id TEXT NOT NULL, task TEXT NOT NULL, status TEXT NOT NULL,
    error TEXT, parts TEXT NOT NULL DEFAULT '[]', baseline TEXT NOT NULL DEFAULT '[]', thin TEXT NOT NULL DEFAULT '',
    bundle TEXT, round_id TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
  );
  ALTER TABLE drafts ADD COLUMN checks TEXT;
  ALTER TABLE rounds ADD COLUMN process_id TEXT;
  `,
  // 12: Processes in two modes, run as stages that are the screen's own rounds, with the
  // designer's turn between them.
  `
  ALTER TABLE processes ADD COLUMN mode TEXT NOT NULL DEFAULT 'execute';
  ALTER TABLE processes ADD COLUMN takes INTEGER NOT NULL DEFAULT 3;
  ALTER TABLE processes ADD COLUMN wildcard INTEGER NOT NULL DEFAULT 1;
  ALTER TABLE processes ADD COLUMN keep_going INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE processes ADD COLUMN finding TEXT;
  ALTER TABLE processes ADD COLUMN from_process_id TEXT;
  ALTER TABLE rounds ADD COLUMN stage TEXT;
  ALTER TABLE rounds ADD COLUMN stage_kind TEXT;
  `,
  // 13: Processes as a ladder of layers, each hardening its designs before the designer sees them.
  `
  ALTER TABLE processes ADD COLUMN layers TEXT NOT NULL DEFAULT '[]';
  ALTER TABLE processes ADD COLUMN layer TEXT;
  ALTER TABLE drafts ADD COLUMN dropped INTEGER NOT NULL DEFAULT 0;
  `,
  // 14: What the process gleans from the notes, said plainly: the screen's concept and its goals.
  `
  ALTER TABLE processes ADD COLUMN concept TEXT NOT NULL DEFAULT '{}';
  ALTER TABLE processes ADD COLUMN goals TEXT NOT NULL DEFAULT '[]';
  `,
  // 15: Recipes. How each thread's rounds of options get made, shaped by the designer over time.
  `
  CREATE TABLE recipe_items (
    id TEXT PRIMARY KEY, thread_id TEXT NOT NULL REFERENCES threads(id), kind TEXT NOT NULL, text TEXT NOT NULL,
    polarity TEXT, screen_id TEXT, source TEXT NOT NULL, origin TEXT, ref TEXT, key TEXT, position INTEGER NOT NULL, created_at TEXT NOT NULL
  );
  ALTER TABLE threads ADD COLUMN recipe_seeded INTEGER NOT NULL DEFAULT 0;
  `,
  // 16: A thread's goals and tasks. Rounds can belong to a task; designs say how they meet the goals.
  `
  CREATE TABLE thread_goals (
    id TEXT PRIMARY KEY, thread_id TEXT NOT NULL REFERENCES threads(id), text TEXT NOT NULL, status TEXT NOT NULL,
    source TEXT NOT NULL, origin TEXT, ref TEXT, position INTEGER NOT NULL, created_at TEXT NOT NULL
  );
  CREATE TABLE thread_tasks (
    id TEXT PRIMARY KEY, thread_id TEXT NOT NULL REFERENCES threads(id), text TEXT NOT NULL, screen_id TEXT, screen_name TEXT,
    status TEXT NOT NULL, source TEXT NOT NULL, origin TEXT, ref TEXT, done_round_id TEXT, position INTEGER NOT NULL,
    created_at TEXT NOT NULL, done_at TEXT
  );
  ALTER TABLE rounds ADD COLUMN task_id TEXT;
  ALTER TABLE drafts ADD COLUMN goals TEXT;
  `,
  // 17: Tasks as a breakdown of one screen's design. A finished task keeps the design it settled
  // on and a line saying what it settled; the next one builds on both.
  `
  ALTER TABLE thread_tasks ADD COLUMN done_draft_id TEXT;
  ALTER TABLE thread_tasks ADD COLUMN settled TEXT;
  ALTER TABLE thread_tasks ADD COLUMN settled_source TEXT;
  `,
  // 18: Inputs with one job each. A project goal; one goal per thread (its direction, with any
  // goals it had folded in); a goal for each round, the designer's or the model's; picks the
  // agent makes on Autopilot, with its reason; and Autopilot runs, a queue of round goals.
  `
  ALTER TABLE project ADD COLUMN goal TEXT NOT NULL DEFAULT '';
  UPDATE threads SET statement = trim(statement || char(10) || (
    SELECT group_concat('- ' || text, char(10)) FROM thread_goals g WHERE g.thread_id = threads.id AND g.status = 'kept'
  ), ' ' || char(10)) WHERE EXISTS (SELECT 1 FROM thread_goals g WHERE g.thread_id = threads.id AND g.status = 'kept');
  ALTER TABLE rounds ADD COLUMN goal_source TEXT;
  ALTER TABLE rounds ADD COLUMN run_id TEXT;
  ALTER TABLE reactions ADD COLUMN by TEXT NOT NULL DEFAULT 'designer';
  CREATE TABLE autopilot_runs (
    id TEXT PRIMARY KEY, screen_id TEXT NOT NULL, thread_id TEXT NOT NULL, goals TEXT NOT NULL, step INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL, error TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
  );
  `,
  // 19: Threads belong to a screen. Each project-wide thread is copied onto every screen that has
  // rounds in it, with its goal, approach and note ties, and that screen's rounds move to the copy.
  // A screen with no rounds gets a copy of the first thread. The old threads stay, unused.
  `
  ALTER TABLE threads ADD COLUMN screen_id TEXT;
  CREATE TEMP TABLE thread_map AS
    SELECT old_id, screen_id, lower(hex(randomblob(5))) new_id FROM (SELECT DISTINCT thread_id old_id, screen_id FROM rounds WHERE thread_id IS NOT NULL);
  INSERT INTO thread_map (old_id, screen_id, new_id)
    SELECT (SELECT id FROM threads WHERE screen_id IS NULL ORDER BY archived_at IS NOT NULL, position, created_at LIMIT 1), s.id, lower(hex(randomblob(5)))
    FROM screens s WHERE NOT EXISTS (SELECT 1 FROM thread_map m WHERE m.screen_id = s.id) AND EXISTS (SELECT 1 FROM threads);
  INSERT INTO threads (id, name, statement, position, archived_at, created_at, set_aside_reason, recipe_seeded, screen_id)
    SELECT m.new_id, t.name, t.statement, t.position, t.archived_at, t.created_at, t.set_aside_reason, t.recipe_seeded, m.screen_id
    FROM thread_map m JOIN threads t ON t.id = m.old_id;
  UPDATE rounds SET thread_id = (SELECT new_id FROM thread_map m WHERE m.old_id = rounds.thread_id AND m.screen_id = rounds.screen_id) WHERE thread_id IS NOT NULL;
  UPDATE processes SET thread_id = COALESCE((SELECT new_id FROM thread_map m WHERE m.old_id = processes.thread_id AND m.screen_id = processes.screen_id), thread_id);
  UPDATE autopilot_runs SET thread_id = COALESCE((SELECT new_id FROM thread_map m WHERE m.old_id = autopilot_runs.thread_id AND m.screen_id = autopilot_runs.screen_id), thread_id);
  UPDATE thread_tasks SET thread_id = COALESCE((SELECT new_id FROM thread_map m WHERE m.old_id = thread_tasks.thread_id AND m.screen_id = thread_tasks.screen_id), thread_id);
  INSERT INTO recipe_items (id, thread_id, kind, text, polarity, screen_id, source, origin, ref, key, position, created_at)
    SELECT lower(hex(randomblob(5))), m.new_id, r.kind, r.text, r.polarity, NULL, r.source, r.origin, r.ref, r.key, r.position, r.created_at
    FROM recipe_items r JOIN thread_map m ON m.old_id = r.thread_id;
  INSERT OR IGNORE INTO thread_items (thread_id, kind, item_id)
    SELECT m.new_id, i.kind, i.item_id FROM thread_items i JOIN thread_map m ON m.old_id = i.thread_id;
  DELETE FROM thread_items WHERE thread_id IN (SELECT id FROM threads WHERE screen_id IS NULL);
  DROP TABLE thread_map;
  `,
  // 20: Wireframes. A project draws at a fidelity: wireframes decide layout, grid, structure, type
  // and copy, with no opinion on visual design; full draws the whole screen. Each design states its
  // grid and its interactions. A style default is about the wireframe, or about visual design,
  // which a wireframe leaves to whoever designs it next.
  `
  ALTER TABLE project ADD COLUMN fidelity TEXT NOT NULL DEFAULT 'wireframe';
  ALTER TABLE drafts ADD COLUMN grid TEXT;
  ALTER TABLE drafts ADD COLUMN interactions TEXT;
  ALTER TABLE recipe_items ADD COLUMN scope TEXT;
  UPDATE recipe_items SET scope = CASE
    WHEN key IN ('cream', 'pills') THEN 'visual'
    WHEN key IS NULL AND (lower(text) LIKE '%colo%' OR lower(text) LIKE '%background%' OR lower(text) LIKE '%shadow%' OR lower(text) LIKE '%gradient%'
      OR lower(text) LIKE '%pill%' OR lower(text) LIKE '%rounded%' OR lower(text) LIKE '%radius%' OR lower(text) LIKE '%texture%'
      OR lower(text) LIKE '%brand%' OR lower(text) LIKE '%palette%' OR lower(text) LIKE '%illustrat%' OR lower(text) LIKE '%icon%') THEN 'visual'
    ELSE 'wireframe' END
  WHERE kind = 'guide';
  `,
  // 21: Fidelity belongs to a thread, chosen when it starts: one direction can stay in wireframes
  // while another is drawn in full. The project's setting becomes the default for new ones.
  `
  ALTER TABLE threads ADD COLUMN fidelity TEXT;
  UPDATE threads SET fidelity = (SELECT fidelity FROM project LIMIT 1);
  `,
  // 22: Flows and questions. A flow sits beside screens: a task drawn as a strip of steps, which
  // can start from a design on a screen. Strips are wider than a device, so a draft records its
  // width. After the designer picks, the tool asks a few probing questions about what to do next;
  // their answers go into the next round in their words.
  `
  ALTER TABLE screens ADD COLUMN kind TEXT NOT NULL DEFAULT 'screen';
  ALTER TABLE screens ADD COLUMN from_draft_id TEXT;
  ALTER TABLE drafts ADD COLUMN doc_width INTEGER;
  ALTER TABLE rounds ADD COLUMN asking TEXT;
  CREATE TABLE questions (
    id TEXT PRIMARY KEY, round_id TEXT NOT NULL, draft_id TEXT, text TEXT NOT NULL, choices TEXT NOT NULL DEFAULT '[]',
    answer TEXT, status TEXT NOT NULL DEFAULT 'open', created_at TEXT NOT NULL, answered_at TEXT
  );
  `,
  // 23: Handing off to a coding agent. An export is the screens and flows chosen, each with a thread,
  // and the brief the model drafted from them, which the designer edits before downloading.
  `
  CREATE TABLE exports (
    id TEXT PRIMARY KEY, items TEXT NOT NULL, status TEXT NOT NULL, synthesis TEXT, error TEXT,
    created_at TEXT NOT NULL, updated_at TEXT NOT NULL
  );
  `,
  // 24: The agent gives context back. A round says what it took from the designer, and each option
  // answers the round's question in a phrase. Each design says what changed from the one it builds
  // on, what it bets on and gives up, what it assumed without the designer, and where on it each
  // goal is met (boxes measured from the parts the model tagged).
  `
  ALTER TABLE rounds ADD COLUMN understood TEXT;
  ALTER TABLE interpretations ADD COLUMN answer TEXT;
  ALTER TABLE drafts ADD COLUMN changes TEXT;
  ALTER TABLE drafts ADD COLUMN bet TEXT;
  ALTER TABLE drafts ADD COLUMN cost TEXT;
  ALTER TABLE drafts ADD COLUMN assumptions TEXT;
  ALTER TABLE drafts ADD COLUMN goal_marks TEXT;
  `,
  // 25: A design can make several trade-offs, each "it favours X at the cost of Y". Drafts drawn
  // before keep their one bet and cost, read as a single trade-off.
  `
  ALTER TABLE drafts ADD COLUMN tradeoffs TEXT;
  `,
  // 26: Direction expires. What the designer said to steer (reactions, nudges, answers, calls)
  // reaches a set number of rounds after it was given; renewing it starts the count again.
  `
  ALTER TABLE reactions ADD COLUMN renewed_at TEXT;
  ALTER TABLE questions ADD COLUMN renewed_at TEXT;
  `,
  // 27: The designer can remove a piece of direction. It stays where it was said, as a record,
  // but no longer steers and leaves the list.
  `
  ALTER TABLE reactions ADD COLUMN dropped_at TEXT;
  ALTER TABLE questions ADD COLUMN dropped_at TEXT;
  `,
  // 28: The designer can answer any piece of context a design gives them: right, or not quite.
  // Each answer is kept as an answered question, tied to the piece it's about by \`ref\`.
  `
  ALTER TABLE questions ADD COLUMN ref TEXT;
  `,
  // 29: A call can be read from one of the designer's reactions (kept with the reaction it came
  // from, so it can be shown beside it and undone). And Fragment can suggest a rule when the same
  // direction keeps coming back.
  `
  ALTER TABLE questions ADD COLUMN from_reaction TEXT;
  CREATE TABLE rule_suggestions (
    id TEXT PRIMARY KEY, screen_id TEXT NOT NULL, thread_id TEXT, text TEXT NOT NULL, polarity TEXT,
    based_on TEXT NOT NULL DEFAULT '[]', key TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'suggested', created_at TEXT NOT NULL
  );
  `,
  // 30: Where each piece of a design's context shows on it. The model labels parts of the design
  // (data-mark="name") and says which labels each piece is about (mark_refs: ref → names); the
  // screenshot records where the labels are (mark_boxes: name → boxes).
  `
  ALTER TABLE drafts ADD COLUMN mark_refs TEXT;
  ALTER TABLE drafts ADD COLUMN mark_boxes TEXT;
  `,
  // 31: "None close": a round can be drawn again because none of another round's designs were close.
  // retry_of is that round; missing is what the designer said was missing, in their words.
  `
  ALTER TABLE rounds ADD COLUMN retry_of TEXT;
  ALTER TABLE rounds ADD COLUMN missing TEXT;
  `,
  // 32: Which set from the designer's defaults library a thread's approach started from (or was last
  // set to). "fragment" is Fragment's own set; anything else is one of the designer's.
  `
  ALTER TABLE threads ADD COLUMN defaults_set TEXT;
  `,
  // 33: A fresh round has at most one slot, and the option that fills it says so: the slot's words,
  // as they were when it was drawn. The standing "options differ on" axis is gone (a round's own
  // question does that job), so any left from early versions go too.
  `
  ALTER TABLE interpretations ADD COLUMN slot TEXT;
  DELETE FROM recipe_items WHERE kind='axis';
  `,
];

/** One database per project. Attachments and screenshots live beside it as files. */
export function projectDb(id: string): Database.Database {
  const cached = open.get(id);
  if (cached) return cached;
  if (!VALID_ID.test(id)) throw new Error(`Invalid project id: ${id}`);
  const dir = projectDir(id);
  fs.mkdirSync(path.join(dir, "attachments"), { recursive: true });
  fs.mkdirSync(path.join(dir, "screenshots"), { recursive: true });
  const file = path.join(dir, "project.db");
  const existed = fs.existsSync(file);
  const db = new Database(file);
  db.pragma("journal_mode = WAL");
  db.pragma("foreign_keys = ON");
  db.exec(SCHEMA);
  migrate(db, existed ? dir : null);
  recoverInterrupted(db);
  open.set(id, db);
  return db;
}

function migrate(db: Database.Database, backupDir: string | null) {
  const version = db.pragma("user_version", { simple: true }) as number;
  if (version >= MIGRATIONS.length) return;
  // The designer's work is irreplaceable, so keep a copy from before any schema change.
  if (backupDir) {
    const backup = path.join(backupDir, `project.before-v${MIGRATIONS.length}.db`);
    if (!fs.existsSync(backup)) db.exec(`VACUUM INTO '${backup.replace(/'/g, "''")}'`);
  }
  db.transaction(() => {
    for (let v = version; v < MIGRATIONS.length; v++) db.exec(MIGRATIONS[v]!);
    db.pragma(`user_version = ${MIGRATIONS.length}`);
  })();
}

/** Generation runs in memory, so anything mid-flight when the server stopped will never finish. */
function recoverInterrupted(db: Database.Database) {
  const message = "The server restarted while this was running. Try again.";
  db.prepare(`UPDATE rounds SET status='failed', error=? WHERE status='interpreting'`).run(message);
  db.prepare(`UPDATE drafts SET status='failed', error=? WHERE status='drawing'`).run(message);
  db.prepare(`UPDATE rounds SET status='done', draw_finished_at=NULL WHERE status='drawing'`).run();
  db.prepare(`UPDATE processes SET status=CASE WHEN parts='[]' THEN 'failed' ELSE 'ready' END, error=? WHERE status='designing'`).run(message);
  db.prepare(`UPDATE processes SET status='waiting', error=? WHERE status IN ('running', 'finishing')`).run(message);
  db.prepare(`UPDATE autopilot_runs SET status='stopped', error=? WHERE status='running'`).run(message);
  db.prepare(`UPDATE rounds SET asking='failed' WHERE asking='asking'`).run();
  db.prepare(`UPDATE exports SET status='failed', error=? WHERE status='writing'`).run(message);
}

/** Closes one project's database, if it's open (before moving its folder). */
export function closeProject(id: string) {
  open.get(id)?.close();
  open.delete(id);
}

export function closeAll() {
  for (const db of open.values()) db.close();
  open.clear();
}
