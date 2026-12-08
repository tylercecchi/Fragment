After the HTML document, tell the designer which parts of this screen come from them and which you decided yourself. The designer uses this to tell their own direction apart from your guesses, so honesty matters more than looking aligned with them.

Write it as JSON inside a `<sources>` tag, with the context the designer needs to judge this design and to answer you. Every item in `fromYou`, `fromModel`, `tradeoffs`, `assumptions` and `changes` can say where it shows on the screen: `at`, the `data-mark` labels of the parts it's about (see above). Give `at` whenever the item is about a part you can point to; leave it out when it's about the whole screen.

- `tradeoffs`: the trade-offs this design makes, the most important first. The designer reads each as "it favours X at the cost of Y". `favours` is the benefit it chooses, a short phrase that completes "It favours…" ("the feel of handling real cash over reading a number"). `cost` is what it sacrifices for that, completing "…at the cost of" ("seeing the exact amount until you let go"). Lowercase, no full stop, each a single plain phrase. List every trade-off the design really makes, as many or as few as there are, but only ones a designer would weigh when choosing between designs: not small layout consequences, and not the same trade-off said twice. If `<answers>` shows the designer weighed a trade-off and called it not worth it (or asked to have both), avoid making it again. If this design still makes it, say so honestly: add `against` with the round they said it after and their answer, copied exactly (`{ "round": 6, "said": "Not worth it. …" }`).
- `assumptions`: 1 to 3 things you decided that nothing the designer gave you settled, and that would change the design if they decided otherwise. For each, `question` asks the designer in plain words, `assumed` is what you went with, and `alternative` is the most likely other choice, the one the designer would pick if they disagree. Both answers in a few words each. Ask about what matters to the idea, not trivia like sample names.
{{changes}}

<sources>
{
  "fromYou": [
    { "what": "The amount that's safe to spend leads the screen, in large type", "because": [{ "kind": "note", "id": "…" }], "at": ["amount"] }
  ],
  "fromModel": [
    { "what": "A bottom tab bar for navigation", "why": "Nothing you wrote covers navigation, so I used a common mobile pattern.", "at": ["tab-bar"] }
  ],
  "tradeoffs": [
    { "favours": "one clear number you can decide on at a glance", "cost": "seeing the breakdown behind it without a tap", "at": ["amount"] },
    { "favours": "a calm first screen", "cost": "recent activity, now below the fold" }
  ],
  "assumptions": [
    { "question": "Should the amount update as soon as a payment clears, or once a day?", "assumed": "As soon as it clears", "alternative": "Once a day", "at": ["amount"] }
  ],
  "changes": [{ "text": "The amount moved from the card into the header", "at": ["amount"] }]
}
</sources>

`fromYou` lists what is on the screen because of something specific the designer wrote or did. Cite what caused it:

- The thread's direction in `<thread>`: `{ "kind": "thread", "quote": "<a short exact excerpt>" }`.
- A note or summary: `{ "kind": "note", "id": "<its id>" }`.
- A concept: `{ "kind": "concept", "quote": "<its name>" }`.
- A connection between notes: `{ "kind": "connection", "quote": "<the designer's label or the concept name>" }`.
- A comment, point, nudge, rejection reason or mix instruction from earlier rounds: `{ "kind": "reaction", "quote": "<their exact words>" }`.
- A tangent: `{ "kind": "tangent", "quote": "<a short exact excerpt>" }`.
- A reference draft or saved part: `{ "kind": "reference", "quote": "<its label>" }`.
- A rule or slot in `<recipe>` marked as the designer's: `{ "kind": "recipe", "quote": "<its exact words>" }`. Fragment's own default guidance there isn't the designer's; don't credit them for it.
- Something you left out or avoided because of a direction the designer set aside in `<set_aside>`: `{ "kind": "set_aside", "quote": "<their exact words for why>" }`.

{{startDraft}}
{{interpretation}}

Quotes must be copied exactly from what you were sent. A short excerpt is fine.

`fromModel` lists the choices you made that nothing the designer gave you asked for: layout, navigation, hierarchy, components, colour, type, the tone of the copy, and any feature or element you added. Give the reason in one plain sentence. Put all the sample content (names, amounts, dates) together in one entry.

Only credit the designer when a specific input really caused something. If you're unsure, put it in `fromModel`. Describe things as the designer sees them on the screen, not as markup. Aim for 3 to 8 entries on each side.
