# Fragment

A notes-first design tool. Write fragments of design thinking, call for a screen or a flow, judge the drafts an agent draws, and hand the result to a coding agent to build. You never push pixels.

Built phase by phase from a design spec, and changed in use:

- **Phase 1:** capture notes and get first drafts.
- **Phase 2:** react and converge. Settling and decisions were tried and replaced by bookmarks: keep any number of drafts, build on them later, and give them to other screens as reference.
- **Phase 3:** connecting thinking. Built as a canvas that replaces the notes list (see below).
- **Phase 4:** tangents (see below), on the canvas and on designs.
- **Phase 5** (living spec and export) became **Hand off to a coding agent** (see below), since its original design assumed decisions.

Since then: threads per screen, wireframes as the default fidelity, flows, questions after a pick, and running on your Claude plan instead of API credits.

## The screen view

Fragment opens on the project you were last in (with none yet, a short welcome and **New project**; a new project is a name and a device, in a small dialog). A thin **header** runs across the top of every page: **Fragment** on the left (back to your projects), the project you're in in the middle (click it to switch to another project, rename one with the pencil that shows when you point at it (the row becomes a field with **Save**), or start a **New project**), and your profile on the right, showing who's signed in and what rounds run on (your Claude plan through Claude Code, or API credits). The profile menu also chooses the **model** every round runs on: **Opus 5.5** (the default), **Balanced** (Opus 5.5 draws the designs and the handoff brief; Sonnet 5.5 does the quick steps: choosing notes, concept readings, partis, the agent's checks), **Sonnet 5.5**, **Haiku 5.5** or **Fable 5.1**. Each step keeps its own effort level. If your plan or key doesn't include the chosen model, that call runs on Opus 5.5 instead rather than failing the round.

A screen shows one round at a time, one design at a time. In a rail on the left, the **rounds list** shows every round in the thread, newest first (across the top on windows narrower than 1200px), each shown by the design picked in it (its letter in the corner) and where it came from ("Variations of 17A", "Nudged 13C") and what it set out to settle; rounds you went back past are dashed. Click one to look at it; **Back to round N** returns to the newest. Within a round, its designs are tabs (each design's parti, its sketch and one-line idea, so the organizing ideas compare at a glance, or a small picture until it has one; the letter and name; and whether it's Closest, rejected or bookmarked); ← and → move between them. The chosen design shows large, at its true width and full length with a line where the device's screen ends, and clicking it opens it **full size**, for selecting parts of it: the design alone on a dimmed stage (no sidebar), with a slim bar over it (its title, which of the round's designs it is, ← →, close). Click or drag to select part of it; a card beside the selection names what's there and offers **React** (a note on that part, kept as direction) or **Nudge** (draws 3 variations of the design that change that part; the model is told which element and given its markup), and **Save to Bookmarks** (keeps the part, to mix or use on another screen). Escape clears the selection, then closes. Its actions are a toolbar joined to the top of the design (**Pick as closest**, **Bookmark**, **Add reaction**, ⋯). Picking a design as Closest runs a wave up it: the whole screen turns to one-bit dither for a moment, then an arc of burnt orange rises from the bottom of the view, starting slow and gathering speed, warping the screen as it passes, with a soft accent gradient travelling behind it. Behind the arc the warp lags and dies away, and the dither dissolves back into the design (under two seconds; off with reduced motion). Once the wave has passed, a soft drop shadow of dither dots arrives dot by dot below and to the right of the picked design, emerging from under it: graphite, fading as it spreads, with rounded corners (its toolbar and screen together), lit from above like the rest of the app; taking the pick back sends the dots away the same way. The design (mobile or desktop) sticks to the top of the page while its details scroll beside it, sized so a whole device screen fits the window; the frame only scrolls when the design itself is longer than one screen. When the window is too narrow for the details beside it, the design scrolls with the page; what they open (a reaction, a nudge, a rejection, tangents) drops down from it over the design. Beside it, first, the option's answer to the round's question (the line on its tab, in full), then **Your reactions** to it (comments, points, nudges waiting to be drawn, a rejection), so your own words lead, then **Needs you**, then its **Rationale** (why it is the way it is), then its **Interactions**, then its **Trade-offs**, each a section of its own; then its **Sources**, and its grid. **Add reaction** sits with Pick as closest and Bookmark and opens a box for one; to react to one part, open the design and point at it. Once you pick a Closest in the round you're working, **Draw** floats in the bottom-right corner, whichever round you're looking at. Everything that steers the rounds is on the right, in two columns: **Direction** (project goal, thread goal, notes, your direction) and **Harness** (Control, Fidelity, approach); see **The inputs** below.

The **toolbar** sits at the bottom of the window, centred on the view it serves; moving between views where that centre differs (the canvas and a screen), it disintegrates where it was, dot by dot, and comes back together where it lands (off with reduced motion). Scrolling down slides it down off the bottom edge as it disintegrates, dot by dot from its ends toward the middle (the glass's refraction moving across the page shows where it went), so the round has the whole height; Its menus open upward.

- **Opposite the round’s headline**: the thread these rounds are in (switch, add, rename or set one aside from it), with **Compare threads** under it when there's more than one. Above the round, the project goal when there is one.
- **One design at a time**: the round's designs as tabs, the chosen one large, and beside it the main actions (**Pick as closest**, **Bookmark**, **Add reaction**), a "⋯" menu (**Nudge**, **Reject**, **Continue from here** on earlier rounds, **Tangents**, **Start a flow from this**, **Start a thread from this**), its rationale and parti, its Sources, grid and interactions, and your reactions. A flow's strip, and a desktop design when the window can't fit it beside its details, shows full width with its details below.
- **Parti**: each design's organizing idea, as a small one-colour diagram and a line, drawn by the model along with the design (`prompts/parti.md`) and labelled as the model's. The SVG is cut down to plain shapes on the server and shown as an image, so it can't run anything. Designs drawn before partis existed get **Sketch its parti** (or **Sketch partis** on the round), which asks the model to read the parti from the screenshot and HTML (`prompts/parti-sketch.md`).
- **Redraw with these notes**: change the notes under **Notes** in the thread rail and, when they differ from what the latest round was sent, the screen offers a fresh round from them ("Redrawn from your notes"). It starts from the notes, not from a draft, but still sees earlier reactions, so rejected ideas aren't repeated. Each round records the notes it was sent.
- **Lightbox**: clicking a design opens it on a dimmed stage, scaled to fit, with a floating rail on the right: previous/next, Context, pointing, and the same details and actions. Click or drag on the design to point at part of it or save it. Click the dimmed stage or press Escape to close.

## Fidelity: wireframes first

Drafts are drawn as **high-fidelity wireframes** by default. A wireframe decides five things: **layout, grid, structure, type and copy**, and is finished like a real screen in greyscale: the full range from white to near-black, fills and borders, elevation, greyscale gradients and texture where they serve hierarchy or the idea, one neutral system typeface, real copy, and images as labelled grey placeholders. No hue at all, even for errors or selected states, and no brand: that's left to whoever designs it next. The interpretations are told so too, so the options differ in structure, content and behaviour, not in looks.

The other two fidelities: **Outline** draws the same complete screen entirely in thin dark lines, with no fills; **Full** includes visual design and follows every style default.

Every design states its **Grid** (columns, margins, gutters, spacing unit) and its **Interactions** (what each thing does when used, which a still screen can't show), in the order someone meets them. They're shown under the design's Rationale, as **How it's used**: a track of numbered steps joined by a line, one open at a time with what it does (click a step, or ← →).

**You can react to any piece of context a design gives you, without it feeling like a form.** At the top of a design's details, **Needs you** holds at most three things that genuinely want your call, with full answers: first a trade-off that goes against something you said, then an assumption with a real alternative (what it chose, the alternative, or your words), then a trade-off not yet weighed (Worth it / Not worth it / Have both). Answered, an item leaves. Everything else is reading. Point at any line and a small stacked pair of **dithered thumbs** appears at its right edge, for *I like this* / *I don't like this* (in space kept for them, so nothing moves; a chosen thumb stays on its own so you can see what you said): an interaction step, the rationale, how it shows a concept, a change, a trade-off (up = worth it, down = not worth it), an assumption, what it took from you, a choice of its own. No words needed, and clicking the same thumb again takes it back. It lands in **Your direction** as "Liked" or "Didn't like", where it steers the next rounds, expires, renews, can be removed, or made a rule (up becomes a Do, down a Don't). To say more, add a reaction. **Point at a line to see where it is**: hovering an interaction step, a change, a trade-off, an assumption or a source outlines the part of the design it's about (in the accent), and a design longer than one screen scrolls to it. The model labels the parts of the design as it draws (`data-mark`) and says which parts each line is about; the screenshot records where they are. Designs drawn before this have no labels, so their lines show nothing. **Reactions are read as calls too**: when you comment on a design, point at part of it, reject it or nudge it, Fragment reads what your words clearly answer (a trade-off, an assumption, a step, a change) and records those as likes or dislikes. They show under the reaction as **Read as** (each with ✕ to undo) and in Your direction marked "from your reaction". Most reactions answer nothing, and nothing is guessed. Every thumb, on any line (a step, the rationale, a change, a trade-off, an assumption), and every call read from a reaction, is a lighter signal than an answer: rounds are told the designer liked it ("lean toward keeping it") or didn't ("lean away from it, unless this round's goal calls for it"), to weigh rather than follow. What you choose or write in Needs you, or in answer to a question, is followed as firmly as your notes.

**Fidelity belongs to each thread.** Choose it when you start one: at the top of the new-screen form, beside Screen / Flow (for the screen's first thread) and in the new-thread composer, which starts at the current thread's fidelity. A branch keeps its parent's unless you change it. **Fidelity** in the thread rail switches the thread in view. **Full** draws the whole screen, visual design included. Drafts already drawn stay as they were, and the last fidelity chosen is the default for the next new screen or thread.

Rules and style defaults are listed under plain **Do** and **Don't** headings (and **Other instructions** for any that are neither), not tagged one by one, as branches of a small tree: each heading opens and closes its group (a closed group shows how many it holds; open or closed is remembered), its items indented under a guide line; each sits on its own line, in the same typeface as the rest of the panel, with space (not lines) between; its ⋯ menu says where it came from ("Yours", "From round 7", "Fragment's default") and changes the words, moves it (**Move to Do**, **Move to Don't**, to the other group, to every screen) or removes it. Nothing appears or moves on hover. Adding one, choose Do or Don't. **Style defaults** come in two groups: **In the wireframes** (about layout, grid, structure, type and copy, followed in every round) and **For visual design** (colour, shape and surface, followed only at Full). Fidelity decides what the Harness shows: at Wireframe and Outline only the wireframe defaults are listed; at Full both groups show, each with a ? for what it covers. Fragment's defaults are sorted already; new ones go where their words suggest, and **Move to…** under each moves it. **Defaults library:** sets of kinds of option, rules and style defaults, kept for every project; **Fragment's defaults** is one, built in. At the foot of the Harness, **Defaults set** is a dropdown: choosing a set replaces the thread's kinds of option, rules and style defaults (for every screen; screen-specific ones stay) with the set's, and **Undo** puts them back. Items new or changed since the set carry a small blue dot; once anything differs, a note says what ("2 new or changed, 1 removed since Fragment's defaults") with **Save as new set** (named), and **Update <set>** for your own sets. Nothing shows when the thread matches its set. The library itself is managed from the profile menu, under **Defaults library**: the marked set is what new threads start with (click another to change it), and your own sets can be renamed or deleted (new threads then go back to Fragment's). A branch keeps its parent's set; threads from before the library count as on Fragment's.

## Flows

**New** in the toolbar makes a **Screen** or a **Flow** (the form can switch between them; the Screens menu lists both, flows marked). A flow is a task, like "get money from savings into checking". Each of its four options is a **strip of 3–6 steps**, left to right, each step a complete screen at the thread's fidelity, with the action that moves between steps ("taps Move money"). The options differ in the path: which steps, their order, what's combined or skipped, where the person decides. Everything else works as on a screen: threads, goals, fidelity, pick, point, nudge, mix, questions and tangents. Strips show full width in a round and scroll sideways.

**Start a flow from this** (in a design's ⋯) starts a flow whose first step is that design. No notes are needed; the model is given the design as the flow's starting screen.

## Hand off to a coding agent

**Hand off** in the toolbar makes a folder a coding agent (Claude Code, Cursor and the like) can build a full-fidelity, working prototype from.

1. **Choose** the screens and flows, and which thread of each, in **What's included** on the left, beside the brief. It starts with what the current brief covers or, before there is one, every screen that has a Closest, in the thread worked most recently. Change it and **Write it again** appears there, to write a new brief for the new selection (or **Undo the change**). The agent builds from that thread's latest Closest; with nothing picked, it gets the latest round's designs as candidates.
2. **Write the brief.** The model reads everything behind them (notes, concepts and connections, goals, picks, rejections and their reasons, points, nudges, answers, rules, directions set aside, and the designs to build from, with their screenshots) and drafts the **concept**, the **strategy** (principles to fall back on), each screen or flow's **direction**, what's **settled** and what's **open**, and **open questions**. Every part cites what it drew on; **Drawn from** shows it.
3. **Edit.** Change any part, add or remove items. What you change is marked as yours; the rest stays marked as the model's synthesis. **Write it again** starts over (your edits go with the old draft). Fragment keeps the latest brief, so you can come back to it.
4. **Download for a coding agent**: a zip with
   - `AGENTS.md`: what the agent is building, the reading order, how to weigh what it reads, and what wireframes decide. Then **Building it to its highest fidelity**, in order: make a visual system first (`DESIGN-SYSTEM.md`: character, type, colour, space from each design's grid, shape, imagery, motion), derived from your concept, notes and references, avoiding the generic; build every screen to a craft bar (hierarchy, type, spacing and alignment, detail, real and awkward content); make every interaction rich and real (every listed one works, every action responds, motion that carries the concept, flows that transition, all states, touch and keyboard); decide by a stated order (your decisions, rules, concept and strategy, the model's choices, then its own taste), logging calls in `DECISIONS.md`; and check by running it, screenshotting every screen and comparing to the designs and the craft bar. Plus defaults for when nothing says how to build it, and what "done" means;
   - `BRIEF.md`: the brief, with each screen or flow's design to build from (what it tries, its parti, grid, interactions, the trade-offs it makes on purpose, what's on it because of you and what the model chose), rules, style defaults (marked as about the wireframe or about visual design), directions set aside, how you got there round by round, your notes grouped by concept and how they connect, your visual references, and a checklist (goals, rules, interactions and settled decisions, plus the design system, craft bar, accessibility, states and the screenshot check);
   - `brief.json`: the same, structured;
   - `designs/`: each design to build from as `design.png` and `design.html`;
   - `references/`: the images on your notes, including inspiration images behind kept aspects.

Everything is marked by whose it is, and the agent is told to weigh it in this order: **Designer** (fixed), **Designer's choice, model's words**, **Model's synthesis**, **Model's choice** (open to change).

## Between rounds: questions and tangents

As on the canvas, the tool thinks alongside you between rounds:

- **Questions after you pick.** Once you pick a Closest, 1–3 probing questions are written about it. They wait in the draw panel (the floating **Draw** button shows how many; the panel opens only when you click it) under **Before you draw**, above the round goal, so they're answered before the next round: which part made it closest, what the notes leave open that the design had to guess, a tension with a note or an earlier rejection, where to take it next. Click a suggested answer, write your own, or skip. Answers go into the round you draw next, and every later round in that thread, as your words (newest wins). Answered questions are kept at the end of their round under **Your answers after round N**, where each can become a rule, part of the thread goal, or a note. Picking something else replaces the questions still waiting; your answers stay. Autopilot's picks don't ask.
- **Tangents on a design** (⋯ → **Tangents**): the canvas's five moves (exaggerate, invert, analogy, contrast, adjacent), asked about that design with its screenshot. **Keep** makes a note (write it in your words, or use it in the next round as it is), **Discard** lets it go, **See it drawn** draws it on this screen as a marked provocation.

## Threads

A thread is a direction for a screen or flow, like *Calm money* or *Playful coach*. **Each screen has its own threads**, and a new screen starts with one, *Main*. You work in one at a time, using the **Thread** switcher at the top of the thread rail. The same menu starts a new thread (which asks for its goal first, see below) and edits the current one. The thread's goal goes to the model as yours, and Sources can cite it.

- **Each thread has its own rounds**, picks, nudges, answers, approach and fidelity. Rounds are numbered within the thread, and one thread drawing doesn't hold up another.
- **Notes and frames are shared** unless you tie them to threads. Select one on the canvas and tick threads in the Settings rail. Other threads leave it out of what they send, and the canvas fades it while you're in them.
- **Compare threads**, under the thread opposite the round's headline, lays out each thread's latest round side by side in a scrollable modal. Click a draft to work in that thread.

**Deleting a thread**: in the thread menu, hover any thread and click its bin; or **Delete this thread** under the current one; or **Delete** on a set-aside one. It asks first, then removes the thread's rounds and every design, reaction, bookmark and agent run in them; other screens let go of any of its designs they used as reference. Notes stay on the canvas, and any tied only to it become shared again. Set aside is the way to keep a direction.

### When a direction stops working

Three ways forward, depending on how much isn't working. None of them deletes anything.

- **The last few rounds drifted: Continue from here.** In the ⋯ menu of any draft in an earlier round. It draws 3 variations of that draft. The rounds in between fold away, marked "You went back past this round", and the model is told you turned away from where they were heading. Continue from a folded round and it's back on the line.
- **Parts are good but you don't like where it's heading: Start a thread from this.** A branch: it asks for the new thread's goal (starting from the current one's, to edit), then draws 3 variations of the draft in the new thread toward that goal. The branch keeps the old thread's approach, fidelity, and the notes and frames tied to it. It's named for where it came from, e.g. *Main, from 3B*, unless you name it.
- **The idea isn't viable: Set this direction aside**, in the thread menu. It asks what didn't work, which is optional. If you say, every other thread is sent your words in a `<set_aside>` block so it doesn't drift back, and Sources can cite it. Set-aside threads stay listed in the thread menu, and **Pick it back up** restores one; the others then stop being told. One thread always stays live.

## Sources

**Whose words are whose** shows everywhere, in one typeface: your words (notes, goals, reactions, answers) are full ink; the model's writing (its rationale, what a design does, its changes, its own choices, its readings of you) is a softer grey. Headings and labels stay ink.

**The round gives context back.** Designing with the model is an exchange: you give it notes, goals, picks, nudges and reactions, and each round gives you back what you need to judge it and to answer it.

- **Context for the round**: click **Round N explores** (dashed underline) above the round's headline. Two tabs: **Read from you**, your words, quoted, beside how the model read them for this round (to look at; a correction made before shows as "You meant"), and **Sent to the model**, everything it was given for the round, in order.
- **How the options differ:** each A–D card shows that option's answer to the round's question, in a few words, so you can compare them side by side.
- **For each design**, beside it:
  - **the trade-offs** it makes, most important first, each read as **Favours** this **at the cost of** that (as many as the design really makes; designs drawn before this show their one), then why it's this way. Weigh each one: **Worth it** (keep the trade), **Not worth it** (get the cost back, even if what it favours gives way) or **Have both** (don't accept the trade; also adds a nudge to draw designs that keep both). Once weighed it shows what you said, with **Change** and **Make it a rule**. A later design that makes a trade you turned down says so, quoting you;
  - what **changed** from the design it builds on;
  - **your goals**, each with a plain Yes / Partly / No and one sentence, numbered to match markers on the design where the model tagged the part that shows it (hover either to see the other);
  - **what it assumed without you**, as questions: choose what it went with, the other likely choice it offers, or **Something else…** in your words (Cancel or Esc closes the field).

The rail on the right is two columns side by side. **Direction** steers the rounds: the project goal (what the whole product works toward; edit it here or on the canvas, in Settings), the thread's goal, the notes it draws on, and **Your direction**. **Harness** is how every round is made, whatever the direction: Control, Fidelity, what every fresh round includes, rules and style defaults. It holds until you change it. Each column folds to a slim strip with its name (Direction's shows how much live direction there is); the page widens to use the space, and the choice is remembered. Direction starts open and the Harness folded, since it changes less.

**Your direction** lists everything you've said to steer the thread on this screen: comments, points, rejections' reasons, nudges, answers to questions, and your calls (trade-offs weighed, assumptions settled, readings corrected). Filter by calls, reactions or nudges; click one to open the design it was about. **Direction expires**: each piece reaches the next 6 rounds drawn in the thread, then stops being sent. A row of dots shows the rounds left (amber on its last). **Renew** starts the count again; **Make it a rule** moves it into the harness, where it doesn't expire, and the new rule flashes as it arrives. **Remove** stops it now and takes it off the list: a comment or nudge stays on the design as a record, and a call on a trade-off or assumption is cleared from the design too. Expired direction is listed below, struck through, and can be renewed. What you picked and rejected stays in the rounds' history either way; goals and notes don't expire. Settled assumptions have **Change** too. **Rule suggestions:** when a round finishes and you've said the same thing at least three times (in reactions, thumbs, answers, in any words), a card at the top of Your direction offers it as a rule: "You've said this N times", the rule as a Do or Don't, **Make it a rule** (it joins the thread's Rules, where it doesn't expire) or **Not now** (it isn't offered again). At most two at a time, and usually none.

Corrections and answers go into every later round on that screen and thread, in your words, the same way your answers to questions after a pick do.

Every design shows its **Sources** beside it, always open, as three tabs with counts: **Notes** (the notes it was drawn from; click one to open it), **From you** (what on it came from you, each with what of yours it traces to) and **From the model** (what the model decided on its own, each with **Keep doing this** / **Never again**). The tab you choose stays chosen as you move between designs, so you can compare the same side across them; ← and → move between the tabs when one is focused.

- **From you** lists what's on the screen because of something you wrote or did. Each entry cites the note, concept, connection, reaction, tangent or reference behind it. Notes link back to the canvas.
- **From the model** lists choices nothing you wrote asked for, each with the model's reason.

The model reports this alongside the HTML, and the server checks every claim. A cited note has to be one the model was actually sent, and a quote has to appear in what it was sent. A claim with nothing left to back it moves to the model's side, so you're never credited with something you didn't ask for. It's still the model's own account, not a trace of its reasoning. Drafts from before this existed say their sources weren't recorded.

## Tangents

Select a note, a frame or a connection, and a **Tangents** menu appears below it, and its popover opens below too (the canvas slides up if there isn't room): ask for all five moves or just one. Waiting tangents show at the top of that menu, and things with tangents waiting are marked on the canvas. Each tangent is a creative provocation, labelled with its move: exaggerate, invert, analogy, contrast or adjacent.

- **Keep** gives you an empty note beside it, linked to the tangent, to write in your own words. You can also use a kept tangent straight away: it's listed under **Kept tangents** in the screen's notes picker, tagged **Model's words**. Ticked before you write it, it's sent in the tangent's words, marked to the model as the tool's words that you chose, and cited under Sources as a kept tangent in the model's words. Once you write it, your words replace them.
- **Discard** removes it. Discarded tangents are remembered so they aren't offered again.
- **See it drawn** draws the tangent as one draft on a screen you choose. It's marked as a provocation, can't be picked as closest, and later rounds are told it was a provocation.

## The inputs, and what each one is for

**Screens, flows and threads.** **Screens** in the top bar opens a grid of every screen and flow, each with its latest design, plus New screen and New flow. **New** in the top bar does the same. The form opens as a modal over the view you were in (Escape, ×, or a click outside closes it, leaving you where you were); the form can be cancelled with **Cancel** or Escape. Each screen and flow has its own threads.

**The thread** these rounds are in sits opposite the round's headline: switch, add, rename, set aside or delete (**New thread** and **Start a thread from this** on a design both open the thread goal composer in the bottom-right corner, where a round's goal is asked for; it takes the draw button's place while open. A branch's goal starts as the current thread's, to edit. Starting the thread draws its first round toward that goal). Under it, **Compare threads** (when there's more than one) opens a scrollable modal. **The rail** on the right edge of the window (on narrow windows it moves below the rounds) holds everything else that directs the thread's rounds, in two columns: **Direction** (the **Thread goal**, the **Notes** the rounds use, which you open to choose notes and bookmarks, with **Style notes**, the ones with a visual reference including what you kept from inspiration images, picked as image tiles apart from the rest, here and when calling a screen; and **Your direction**) and **Harness** (**Control**, **Fidelity**, and the thread's approach: **Every fresh round includes**, **Rules**, **Style defaults**).

Each input has one job, and is labelled with its name where it appears.

| Input | What it is | Where |
|---|---|---|
| **Thinking** | Notes, frames, connections, inspiration | The canvas |
| **Project goal** | What the whole product is working toward | Canvas Settings rail; shown under each screen's name |
| **Thread goal** | What a thread is working toward: its direction. A sentence, or one goal per line. Each screen has its own threads | The thread rail on the right of the screen |
| **Round goal** | What a round is trying to settle (its axis) | Set when you draw a round; shown at the top of each round, as yours or the model's |
| **Answers** | Your answers to the questions asked after a pick | The draw panel, before drawing; kept at the end of the round |
| **Reaction** | How close a design is to the goal: pick, reject, comment, point | On each design |
| **Direction** | What needs to change: a nudge | A design's ⋯ menu |
| **Approach** | How a thread's rounds work: **Every fresh round includes** (kinds of option), **Rules** (firm: what a design must or mustn't do, as firm as your notes), **Style defaults** (soft: looks to use or avoid unless your notes say otherwise). Hover the ? on each for what it's for | The thread rail on the right of the screen |
| **Control** | How much the agent does before handing back | The thread rail |
| **Fidelity** | Wireframe, Outline or Full, for this thread's next rounds | The thread rail |

Every round gets the project and thread goals, and every design aims at them. Designs no longer grade themselves against the goals: that section was dropped (2026-12-07) as not useful. A reaction can be promoted: **Make it a rule** (into the Approach) or **Add to the thread goal**; the model's own choices under Sources can be kept or ruled out.

**Round goals.** Once you pick a Closest, **Draw** floats in the corner. Its panel shows the questions about your pick first, then asks what the round should settle. Leave that empty and the model proposes one from your reactions and answers.

**Control** has three levels:

- **Review**: the agent proposes interpretations, and you approve them before anything is drawn.
- **Draw**: the agent draws, and you react.
- **Autopilot**: you queue round goals in order. The agent draws a round for each, building on the round before, and between rounds picks the closest itself, from the goals, notes and your reactions, saying why. Its reason goes with the pick into the next round, so its decisions compound. Afterwards each round shows **The agent's pick** and its reason; pick another to overrule it, or **Continue from here** on any design. **Stop after this round** ends a run early.

## Inspiration images

**Inspiration** in the canvas tools adds an image (several at once is fine). It's broken down straight away, and the card shows what it is and how many aspects are waiting. Open it with the card's link, a double-click or Enter.

- The breakdown starts with **It's** (what the image shows) and **It's for** (the job that design does). Both are the model's reading until you change them; after that they're yours, and further breakdowns read the image your way.
- **What drew you to it?** is optional. If you say, the next breakdown covers that first.
- **What it's doing** lists the model's observations by category: layout, type, colour, density, imagery, tone of voice and a signature detail. Hovering one marks the area of the image it's about. **Keep** turns it into a note beside the image, holding a crop of that area and linked back by a dotted line; **Leave it** drops it for good. **Find more** asks for aspects it hasn't offered.
- The image itself never goes to drafts, and isn't offered when choosing a screen's notes. Only kept aspects do. A kept note is marked *the model's words* until you rewrite it; the model is told which it is, and Sources credits it as an inspiration you kept, not as your words.

## The canvas

Your notes live on a canvas as bare text, with no cards. The model never sees where anything sits, so you make your meaning explicit:

- **Notes:** press `N` to write one. It lands below the selected note, or in a free spot in view. Double-click or press Enter to edit. Paste or drop an image to make a note holding it.
- **Summaries:** your words about what an area means. They're sent to the model as your own words.
- **Connections:** drag from the dot on any edge of a note or frame to another (pointing at a dot grows it; while you drag, the note under the pointer lights up and the line snaps to its nearest dot from well away, and letting go anywhere over it connects), and a chooser opens right on the line: pick supports, in tension, example of, refines, opposite of, or your own words. The connection isn't made until you choose (Escape cancels). Select a connection to change its kind, ask for tangents on it, or remove it. These shape drafting. A screen that involves both sides of a tension gets interpretations that resolve it in different ways.
- **Concepts:** select notes and choose "Group into a concept", or draw a frame. Name it and summarize it. Select a frame to ask for concrete ways it could show up (manifestations). Drafts say which ones they use, and so do bookmarks.
- **Organizing:**
  - Tidy straightens a selection.
  - "Arrange by connections" lays everything out by structure. You can keep the result or put everything back.
  - The tool asks about possible connections in the **Questions** flyout (the last button in the canvas tools, a bar fixed down the right edge with Note, Summary, Frame and Inspiration), never more than three at a time. A suggestion you dismiss never comes back, and anything you draw yourself overrides the tool's version.

## Install it (npx)

For people using Fragment, not working on it. Needs Node 20 or later, Google Chrome (for design screenshots) and [Claude Code](https://claude.com/claude-code), signed in with your Claude plan (run `claude` once).

```bash
npx github:tylercecchi/fragment
```

It starts Fragment on this machine and opens it in your browser (`--no-open` to skip that, `--port <n>` to choose the port; it otherwise takes the first free one from 4321). Rounds run on your own Claude Code and plan: Fragment never sees or stores your Claude sign-in. Projects are kept in your app-data folder (`~/Library/Application Support/Fragment` on a Mac), or `FRAGMENT_DATA_DIR`. Nothing is read from the folder you run it in. To use API credits instead, add a key in the profile menu. Ctrl-C stops it.

How it's packaged: `npm run build` compiles the interface to `dist/client` and bundles the server into `dist/fragment-server.js`; `bin/fragment.js` (the `fragment` command) picks a port and the data folder, checks for Claude Code, serves both from one local server on 127.0.0.1, and opens the browser. Installed this way, Fragment defaults to your Claude plan. `npm pack` makes the tarball (prepare runs the build); installing from GitHub builds it on install.

## Run it (developing)

Needs Node 20.19 or later, and Google Chrome for draft screenshots.

```bash
npm install
cp .env.example .env     # add your ANTHROPIC_API_KEY, unless you run on your Claude plan (below)
npm run dev              # open http://127.0.0.1:5173
```

### From another computer on your network

`npm run dev:lan` serves the app on your network too: open `http://<this Mac's IP>:5173` on the other computer (find the IP in System Settings → Wi-Fi → Details, or `ipconfig getifaddr en0`). The API server still listens only on this Mac; the other computer reaches it through the app. There's no sign-in, so anyone on the same network can open your projects and spend your plan or credits: use it on networks you trust, and stop it with Ctrl-C when you're done. macOS may ask once whether to accept incoming connections for `node`; allow it.

### On your Claude plan instead of API credits

**Runs on**, in the account menu (top right), switches every model call to **Your Claude plan**. Calls then go through the official Claude Code command line (`claude -p`), unmodified, signed in with your own claude.ai account, and count against your plan's usage limits instead of API credits. Fragment never sees or stores your login. It needs Claude Code 2.1.280 or newer (`claude update`) and to be signed in (`claude`, then sign in with your claude.ai account); the projects page says if either is missing.

Each call runs with no tools, no settings, no MCP servers and no saved session, from an empty folder outside the project, and with the API key from `.env` kept out of its environment (otherwise Claude Code would bill the API). At most four calls run at once. If the plan's usage limit is reached, the step that was running says so; wait for it to reset, or switch back to **API credits**. This is for your own use of Fragment on your own plan.

To try the interface without a key or any cost, run `npx tsx test/fake-server.ts`, then start the app with `ANTHROPIC_BASE_URL=http://127.0.0.1:8799 ANTHROPIC_API_KEY=x npm run dev`. The drafts are canned placeholders.

## Tune it

Everything the model is told lives in `prompts/`, and each file is read on every call, so edits apply without a restart.

| File | What it does |
| --- | --- |
| `system.md` | Rules for every call, such as describing a draft but never judging it |
| `select-notes.md` | Chooses the notes to propose for a screen |
| `interpret.md` | Writes a fresh round's 4 interpretations and their axis |
| `interpret-variations.md` | Writes 3 close variations of a picked draft |
| `interpret-nudge.md` | Writes 3 variations that carry out a nudge, or several nudges given together |
| `interpret-mix.md` | Writes 3 ways to combine parts of several drafts |
| `render.md`, `render-variation.md`, `render-mix.md` | Draw one draft as HTML |
| `wireframe.md` | Added to every render in a wireframe thread: what a high-fidelity greyscale wireframe decides and leaves out |
| `blueprint.md` | Added to every render in an Outline thread (stored as `blueprint`): the real screen in thin lines, no fills |
| `full.md` | Added to every render in a Full thread |
| `flow.md` | Added to every render on a flow: draw the strip of steps |
| `structure-notes.md` | Added to every render: asks for the design's grid and interactions |
| `sources.md` | Added to every render: asks for the From you / From the model lists |
| `parti.md` | Added to every render: asks for the design's parti, a one-line idea and a small diagram |
| `parti-sketch.md` | Sketches the parti of a design drawn before partis existed |
| `questions.md` | Writes the questions asked after a pick |
| `autopilot-pick.md` | Autopilot's pick between rounds, with its reason |
| `suggest.md` | Looks for concepts and connections to ask you about on the canvas |
| `manifest.md` | Proposes ways a concept could show up on screen |
| `tangent.md` | Writes tangents on a note, concept, connection or design |
| `render-tangent.md` | Draws a tangent as a provocation |
| `breakdown.md` | Breaks an inspiration image down: what it is, what it's for, and its aspects with areas |
| `brief.md` | Drafts the hand-off brief: concept, strategy, direction, settled, open, questions |
| `settings.json` | The model, and the effort level for each step |

Some prompts belong to features no longer in the interface and are kept so older rounds still read: `process-*.md`, `interpret-layer.md`, `render-layer.md`, `render-process.md`, `interpret-step.md`, `suggest-steps.md`, `suggest-plan.md`, `settle.md`.

Each round shows how long its drafts took to draw. Drawing (`render`) runs at medium effort so wireframes come out detailed; lower it in `settings.json` if rounds are too slow, or raise it if drafts look thin. On your Claude plan, higher effort also uses more of the plan's limits.

## Where things live

- `data/projects/<id>/`: one SQLite database per project, plus attachments and screenshots as files. Back up this folder to keep your work.
- `data/settings.json`: what Fragment runs on (your Claude plan or API credits).
- `server/`: local API, context assembly (`context.ts`), the two-step drafting pipeline (`pipeline.ts`), questions (`questions.ts`), the hand-off (`export.ts`, with a small zip writer in `zip.ts`), and model calls (`model.ts`, through the API, or `claudeCode.ts`, through Claude Code on your plan). It only listens on 127.0.0.1.
- `src/`: the React client.
- `test/`: `npm test` runs the pipeline over HTTP against a fake Claude API, and plan mode against a stand-in `claude` command (`fake-claude.mjs`), so it proves the plumbing, not the quality of the drafts, and never uses your plan or credits.

## Choices the spec left open

- **Screenshots** use your installed Chrome, because Playwright's own Chromium no longer supports macOS 13. It falls back to Playwright's browser elsewhere. If neither is available, drafts still appear, and a round's next-step context just goes without the image.
- **Drafts have no scripts and no network**, both in the viewer and in screenshots. They are static screens, drawn with system fonts and inline SVG.
- **The exaggerated draft appears in fresh rounds only** (a screen's first round, and redraws from notes), and only while **Every fresh round includes** has it. Later rounds are close variations. The spec lists this as an open question.
- **One design at a time**, with the rounds list in a rail on the left. Comparing four designs stacked in rows meant scrolling past three to see the fourth; tabs and arrow keys flip between them in place, and each design gets the room to be judged.
- **Which notes to propose** is a quick model call. If it fails, every note is proposed and the screen says why.
- **Pointing** happens in the full-size view. Drafts stay fully sandboxed, so the server loads the draft in headless Chrome to find the element under a click and to crop the area. A click selects the element under it, and a drag selects the smallest element that contains the dragged area.
- **One round runs at a time** per screen, so each round's context includes the one before it.
- **Bookmarks** replace the spec's "This is it" and decisions, which didn't add enough value in use. A bookmarked draft can be built on at any time: open it, pick it as Closest and draw variations. Any screen can take bookmarks from other screens as reference. The model then gets each one's HTML and screenshot. Give a reference from either end: on the screen under **Notes** in the thread rail, or from the Bookmarks shelf with "Use on another screen…" under any bookmark or saved part.
- **Saved parts:** in the full-size view, "Save this part" keeps a selected area on the Bookmarks shelf, with its crop and the element it covers. From the shelf, tick saved parts and bookmarked drafts from any screens to mix them into a screen of your choice, or give them to a screen as reference. On a screen with a design picked as Closest, the shelf mixes what you tick into that design ("Mix without it" sets it aside for one mix).
- **Upgrades** back up each project's database as `project.before-vN.db` before changing its schema.
