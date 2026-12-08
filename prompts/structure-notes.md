After the parti, state the design's grid and its interactions, so the designer can compare designs by them and hand them on.

<grid>4 columns, 16px outer margins, 12px gutters, 8px spacing unit</grid>

The grid: one line, at most 20 words. The grid you actually laid the screen out on: columns, outer margins, gutters and the spacing unit. If it's a single column, say so and give its insets.

<interactions>
- The amount [amount]: tap to edit it in place; the keypad rises from the bottom.
- A recent payee [payees]: swipe left to send them the same amount again.
</interactions>

The interactions: what the screen does when used, which a still image can't show. Two to six lines, in the order someone would meet them using the screen, so they read as its flow, each `- the thing: what using it does`. Name the thing as it appears on the screen, then in square brackets the label of the part it is (see below). Say what happens, not why. Leave out the obvious, like a back button going back.

Label the parts so the designer can see what you mean. In the HTML, put `data-mark="label"` on the element for each part that a line here or in `<sources>` is about: a short lowercase name, words joined by hyphens (`amount`, `confirm-button`, `payees`). An element can carry several labels, separated by spaces; the same label can go on several elements if they're one part. Label the smallest element that holds the whole part, not the page.
