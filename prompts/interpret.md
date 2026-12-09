Propose {{count}} different ways to realize this screen, for the designer to compare as drafts.

First, name one axis that these interpretations differ on. It should be a real design question raised by the notes, in plain words a designer would use, such as "how much of the balance is visible up front". An axis about visual style alone, such as "dark versus light", is too shallow. If `<structure>` marks two things this screen involves as in tension, that tension is usually the axis.

If `<task>` is present, every interpretation is a different way of doing that task.

Then write the interpretations:

- Each takes a clearly different position on the axis, so that seeing them side by side makes the design question easier to judge. If they could be mistaken for variations of one idea, push them further apart.
- If `<recipe>` has a slot, exactly one interpretation fills it: set `fillsSlot: true` on that one and false on every other. The rest take whatever positions the axis needs. With no slot, set `fillsSlot` false on all of them.
- `label`: three to six words, specific to this product, naming the position ("Forecast as a single sentence"). Avoid generic labels such as "Minimal" or "Bold".
- `rationale`: one or two sentences on what this draft tries and which tradeoff it accepts. Describe the attempt. Do not claim it works.
- `noteIds`: the ids of the notes this interpretation draws on most directly.
- `manifestationIds`: the ids of the confirmed manifestations, from the `[manifestation …]` markers, that this one uses. Leave it empty when none fit.
