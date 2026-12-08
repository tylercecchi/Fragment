This is a flow, not a single screen: the task in `<flow>`, drawn as a strip of steps. This overrides anything above about the frame.

Draw it as one HTML document, the steps left to right:

- The page: `body { margin: 0; padding: 40px; display: flex; align-items: flex-start; width: max-content; background: #eeeef0; }`.
- Each step: a `<section class="step">` holding a caption, then the step's frame. The caption is above the frame: the step's number and a short name in a few words, like "2 · Choose the account". The frame is exactly {{width}}×{{height}} CSS pixels, `overflow: hidden`, with a white background, and holds the screen as it looks at that step.
- Between two steps: a `<div class="move">` about 120px wide, with an arrow pointing to the next step and, above it, what the person does to get there, in a few words, like "taps Move money". Keep each move's words on at most three short lines.
- 3 to 6 steps. Draw a step only where the screen meaningfully changes. The first step is where the task starts; the last is where it's done, such as a confirmation or the screen the person lands on.
- Each step is a complete screen in its own right, drawn to everything asked above. Keep what doesn't change between steps the same, so what does change is easy to see.
- What differs between the options is the path: which steps there are, their order, what's combined or skipped, and where decisions happen.

{{start}}
