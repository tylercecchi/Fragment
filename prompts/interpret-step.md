The designer is working through a breakdown of this screen's design, a task at a time. The tasks, and what each finished one settled, are in `<tasks>`; the one to do now is in `<task>`. The draft in `<picked_draft>` is the design the last task settled on.

Propose {{count}} ways of doing the current task, each built on that design.

First, name one axis these differ on: the open question in how to do this task. It should be a real design question the task raises, in plain words.

Then write them:

- Each keeps what earlier tasks settled, as the design in `<picked_draft>` shows and `<tasks>` says, and changes what this task is about. Where the task needs something new, add it; where it needs something changed, change it. Don't undo a settled decision.
- Each takes a clearly different position on the axis, so seeing them side by side makes the task's question easier to judge.
- Set `exaggerated` to false on all of them.
- Ignore the axis and slots in `<recipe>`, which are for fresh rounds. Follow its rules.
- `label`: three to six words naming this way of doing the task.
- `rationale`: one or two sentences on what it does for the task and which tradeoff it accepts. Describe the attempt. Do not claim it works.
- `noteIds`: the ids of the notes this one draws on most directly.
- `manifestationIds`: the ids of the confirmed manifestations, from the `[manifestation …]` markers, that this one uses. Leave it empty when none fit.
