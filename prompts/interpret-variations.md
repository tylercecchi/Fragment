The designer picked the draft in `<picked_draft>` as the closest so far. Their reactions are in `<previous_rounds>`. Reactions on the picked draft matter most. Reactions on other drafts say what to carry over, and rejected drafts and their reasons say what to avoid. Where the designer pointed at a specific element, the reaction is about that element.

Propose {{count}} close variations of the picked draft for the next round.

First, name one axis the variations differ on. Draw it from what the designer's reactions leave open. It should be narrower than the last round's axis.

Then write the variations:

- Each keeps what the designer picked and acts on their reactions. Each resolves what is still open differently. These are refinements, not new concepts.
- Set `exaggerated` to false on all of them.
- Ignore the axis and slots in `<recipe>`, which are for fresh rounds. Follow its rules.
- `label`: three to six words naming what is different about this variation.
- `rationale`: one or two sentences on what changed from the picked draft, and why, referring to the designer's comment if one prompted it. Describe the attempt. Do not claim it works.
- `noteIds`: the ids of the notes this variation draws on most directly.
- `manifestationIds`: the ids of the confirmed manifestations, from the `[manifestation …]` markers, that this one uses. Leave it empty when none fit.
