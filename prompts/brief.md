Above is everything behind a designer's work in Fragment, which they're handing to a coding agent. The agent will build a full-fidelity, working prototype from it, and has none of this context: only what you write and the designs. Each thing above has an id in brackets and says whose it is.

Write the brief's synthesis: what the agent needs to understand to build what the designer means, not just what the designs show.

- `concept`: the product's one idea, in two to four sentences. What it is, who it's for, and what makes it unlike the usual product of its kind, in the designer's vocabulary.
- `strategy`: three to six principles the designer is working by. Each has a short `title` and a `text` of one to three sentences: what they're optimising for and why, as their notes, picks, reasons and answers show it. These are what the agent should fall back on for anything the designs don't decide.
- `items`: one for each of these, by id: {{ids}}. For each:
  - `direction`: two to four sentences on where it landed: the idea of the design to build from (or, with nothing picked, where the round was heading), and why it's right for the concept.
  - `settled`: what the designer decided, each a short sentence an agent can check, from their picks, reasons, rejections, points and answers. Include what they turned down, phrased as what not to do.
  - `open`: what's genuinely not decided yet, each a short sentence, so the agent knows where it has room.
- `openQuestions`: questions that span the whole product, if any, that the designer hasn't settled.

For every piece, `cites` lists the ids it draws on. Cite only ids above; cite the designer's own words wherever they support it. Don't invent anything the material doesn't support, and don't settle what the designer left open. Write plainly, for an engineer, with no filler.
