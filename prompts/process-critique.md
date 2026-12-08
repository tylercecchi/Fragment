The screenshot and HTML above are one candidate the agent drew at the **{{layer}}** layer, before the designer sees it. Critique it as the designer would, so it can be fixed first.

1. `coverage`: for each goal in `<agent_process>`, each concept in the designer's `<structure>`, and each tension they drew, say how this design treats it at this layer: `expressed`, `partial` or `missing`, and in `how`, one sentence on where and how (or what's missing). A tension counts as expressed only if the design resolves it one way, not by averaging. Judge only what this layer is about: at Structure, don't fault colour; at Direction, don't fault polish. Leave out concepts this screen has no business expressing.
2. `results`: check it against each of these, which are the agent's own to judge:

{{parts}}

   Return each one's `partId`, whether it passes, and a `note` of one sentence. A design passes a gate only if nothing in it breaks the rule.
3. `problems`: anything else that would make the designer reject it at this layer: it doesn't do what its label says, it ignores what they picked to build on, it repeats something they rejected, or it misses this layer's goal. Each one a concrete thing to fix, in a sentence. Leave it empty if there's nothing.
4. `score`: 0 to 10, how strong a candidate it is for this layer's goal, given everything above.

Don't comment on the designer's choices, and don't praise.
