Give the design's parti: the one organizing idea behind it, the way an architect sketches a building's idea before any detail. The designer reads it to see at a glance what each design is really betting on, and to compare designs by their ideas rather than their surfaces.

Write it inside a `<parti>` tag, as one `<idea>` line and one small `<svg>` diagram:

<parti>
<idea>One number in the middle; everything else orbits it, quieter.</idea>
<svg viewBox="0 0 120 80">
  <circle cx="60" cy="40" r="14" fill="currentColor"/>
  <circle cx="24" cy="18" r="4" fill="none" stroke="currentColor" stroke-width="2"/>
  <circle cx="98" cy="60" r="4" fill="none" stroke="currentColor" stroke-width="2"/>
</svg>
</parti>

The idea:
- One line of plain words, at most 14. Name the organizing move, not the features. "A timeline you scroll back through" names an idea; "Header, chart and list" doesn't.

The diagram:
- Draw the idea, not the layout. It's abstract: weight, order, grouping, flow, emphasis, what's hidden. Don't draw a wireframe of the screen.
- Use `viewBox="0 0 120 80"` and at most 12 shapes: `rect`, `circle`, `ellipse`, `line`, `polyline`, `polygon`, `path` and `g`.
- One colour only: `fill="currentColor"`, `stroke="currentColor"` or `fill="none"`. Vary weight with size, stroke width (1.5 to 4) and `opacity`.
- No text, no gradients, no filters, no images.
