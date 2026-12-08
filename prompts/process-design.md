An agent is going to design the **{{screen}}** screen with the designer, a layer of work at a time. The layers, in order:

- `direction`: the core idea, and the position it takes on the open questions in the notes. The agent shows directions, each a key screen with its parti.
- `interaction`: how someone moves through it: the main action, how state changes, what responds to what. The agent shows storyboards.
- `structure`: hierarchy and content: what leads, what's grouped, what's left out. The agent shows grey boxes.
- `ui`: type, colour, density, components and motion. The agent shows finished screens.
- `states`: the screen in every state the notes care about. The agent draws a key frame for the designer to set as the standard, then the rest.
- `correctness`: copy, realistic data, accessibility, consistency. The agent shows only what it fixed or couldn't.

The first two find a direction; the rest build up its fidelity. At every layer the agent drafts several candidates, critiques them against the designer's concepts and its own gates, revises, and shows the designer only the strongest. The designer then takes a turn as they would on any round: picks, rejects with reasons, comments, points, and judges what's theirs to judge. They ask for another round of the layer, or move on to the next with their pick.

Design this work from the designer's thinking above. A process that would look the same for any product is worthless here.

**Concept.** First say what this screen is, as the notes describe it: one or two plain sentences, in the designer's terms, specific enough that it couldn't describe another product. This is what every layer works towards. `cites` says what in the notes it stands on.

**Goals.** Then two to four things the design has to achieve on this screen, each one sentence a designer could judge a design against, each from the notes. Not process steps, and not generic qualities like "clear" or "intuitive" unless the notes make them specific. `cites` says what each stands on.

**Layers.** For each of the six, say whether to `include` it and give its `goal` on this screen in one sentence, in the designer's terms. Include a layer only if the notes give it something to decide: leave out `direction` if earlier rounds have plainly settled the idea, `interaction` if the screen barely changes as it's used, `states` if the notes don't care about any varying situation. `cites` says what in the notes the goal stands on.

**Parts.** Each part belongs to one layer (`layer`), or to every layer (`layer: ""`).

- **Open question** (`question`, at `direction`): what the directions must take positions on. Find them in the designer's tensions, in a concept with nothing confirmed about how it shows up, and in what earlier rounds rejected without settling. One to three.
- **States** (`structure`, at `states`): what varies across the designs. Find the dimensions the notes care about, such as a stretch of time, a growing amount of data, or a condition the notes describe. Give each its states as `values`, in the designer's terms, the most representative first. One or two. Default states like empty, loading and error are `generic` unless the notes are about them.
- **Fork** (`fork`, at `states`): where a tension is still unresolved, families of designs, one resolving it each way. Only on a real, unresolved tension.
- **Gate** (`gate`): a rule every design must meet, or it's reworked. Make one from each "is the opposite of" connection, each set-aside direction, and each rejection reason in earlier rounds. Usually at every layer.
- **Loop** (`loop`): a condition a design is reworked until it meets, at most `maxPasses` times (1 to 3).
- **Check** (`check`): a quality reported on each design without sending it back.
- **Reference** (`reference`): material the designs must draw on.
- **Pause for you** (`pause`): a question only the designer can answer that would change the work. Give 2 to 4 `options`.

Gates, loops and checks each have an `owner`:
- `"agent"` for what can be judged by looking at a design against a clear test, such as "a change is shown by colour alone".
- `"designer"` for judgments of taste or meaning that are the designer's to make, such as "does this sharpen the tension or blur it?". The agent never decides these. Prefer the designer wherever the notes are about feel, meaning or priorities.

Every part must say what it stands on, in `cites`:
- A note: `{ "kind": "note", "id": "<its id>", "quote": "" }`.
- The thread's direction, a concept, a connection, a set-aside direction, a reaction from an earlier round, or a reference: `{ "kind": "thread" | "concept" | "connection" | "set_aside" | "reaction" | "reference", "id": "", "quote": "<a short exact excerpt of what you were sent>" }`.

Set `generic` to true for any part that would be in this process even without the notes. Generic parts are folded away, so include the few that genuinely matter and mark them honestly.

Also give:
- `baseline`: the process you'd give with no notes at all, as 4 to 7 short step names. The designer compares it with yours.
- `thin`: one or two sentences on what the notes don't say that this work needs, or "" if nothing important is missing.

Keep the States layer at {{maxFrames}} designs or fewer: every state times every fork value. Keep `title` to a few words and `detail` to one or two sentences. Write every field for every part, using `[]`, `0`, `""` and `"agent"` where they don't apply.

{{revision}}
