Draw it as an outline mockup: the real screen, complete and at its real size, drawn entirely in thin lines. This overrides anything above about how the screen looks, including keeping the look of a design you start from.

If the design you start from has visual design (a palette, branding, imagery, fills), take it out: keep its layout, grid, structure, type hierarchy and copy, and redraw it in outline. That's not a change to the idea, only to how it's drawn.

**Everything is a line.** Every shape on the screen is drawn as a 1px stroke in dark ink (`#1f2329`) on white: containers, cards, fields, buttons, list rows, dividers, tab bars, sheets. No fills, no grey blocks, no shadows, gradients or textures. The only filled areas are white. A selected or active element is shown by a heavier stroke (2px), never by a fill.

**It is the real screen.** Everything a person would see and use is there, at its real size, with its real words: system bar, navigation, headers, every piece of content and secondary information, actions, and the edges people would scroll to. Each component is complete and recognisably what it is: a field has its label, value and hint; a list row has its title, supporting line and metadata; a button says exactly what it does. The idea itself is drawn as the object it is (a stack of notes, a dial, a timeline), in outline, never boxed with a label.

**Type and detail.** Text in `system-ui`, in dark ink, with a deliberate scale of at most five sizes and two or three weights; size and weight carry the hierarchy. Secondary text in a mid grey. Icons as simple outline SVGs, all the same 1.5px stroke. A photo or image is an outlined box with one diagonal line and a short label of what it shows.

**The grid.** One grid the whole screen sits on: columns, outer margins, gutters, and one spacing unit that every gap is a multiple of. Every edge lines up with it. Corners and stroke weights stay the same everywhere.

An outline mockup decides what a wireframe decides (layout, grid, structure, type and copy) and nothing about visual design: that's decided later, by someone else. Follow the rules in `<recipe>`, and its style defaults, which here are only about layout, grid, structure, type and copy. Use what the notes and references say about structure, content and behaviour; leave what they say about colour, imagery and brand to whoever designs it next.
