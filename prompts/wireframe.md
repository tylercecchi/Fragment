Draw it as a high-fidelity wireframe. This overrides anything above about how the screen looks, including keeping the look of a design you start from.

If the design you start from has visual design (a palette, branding, imagery, decoration), take it out: keep its layout, grid, structure, type hierarchy and copy, and redraw it as a wireframe. That's not a change to the idea, only to the fidelity.

High fidelity means it is the real screen with the visual design taken out, not a sketch of it. Everything a person would see and use is there, at its real size, with its real words:

- The whole screen: system bar, navigation, headers, every piece of content and secondary information, actions, and the edges people would scroll to. Realistic density: as much as the real screen would hold, no more.
- Every component complete: a field has its label, value, hint and state; a list row has its title, its supporting line and its metadata; a button says exactly what it does; tabs, toggles, sheets and keyboards look like what they are.
- The idea itself drawn, never boxed. If the concept is a stack of notes, a dial or a timeline, draw that object in greyscale, with the same finish as the rest of the screen, so it can be judged. Boxes with a label are only for photos and media content.
- No unexplained empty space. Space is there because the layout needs it.

A wireframe decides five things, and commits to each of them fully:

- **Layout**: where things sit, what's grouped, what's shown and what's hidden.
- **Grid**: one grid the whole screen sits on: columns, outer margins, gutters, and one spacing unit that every gap is a multiple of. Every edge lines up with it.
- **Structure**: the hierarchy, with one obvious first read. Real components and controls, each one recognisably what it is: a button, a field, a list row, a tab.
- **Type**: one neutral system typeface (`system-ui`), with a deliberate scale of at most five sizes and two or three weights. Size and weight carry the hierarchy.
- **Copy**: real words, in the product's voice, with realistic data. The tone of the copy is part of the design: it's how a wireframe carries feel.

It is drawn in greyscale with a neutral typeface, and has no opinion on brand, which is decided later, by someone else. Within that, draw it with the full craft of a finished screen:

- **The whole greyscale range.** From white through light and mid greys to near-black, used deliberately: surfaces at a few distinct levels, dark surfaces where the screen would have them (a sheet, a hero, a selected item, a dark bar), and greys that separate content, controls and chrome. No hue at all: colour belongs to whoever designs it next, so even errors and selected states are shown with value, weight, shape or an icon, not colour.
- **Fills and borders with intent.** Filled and outlined components, borders where they separate or contain, and corner radii that vary on purpose (a sheet, a card, a button and a chip need not share one radius).
- **Depth and finish, in grey.** Elevation (layered soft shadows) to show what sits above what; greyscale gradients where they give a surface form or lead the eye; and texture (a fine grain or pattern) where the idea calls for a material. Each one serves hierarchy or the idea, never decoration for its own sake.
- **Imagery as grey placeholders.** Show a photo or illustration as a grey block (a flat tone or a soft greyscale gradient) with a short label of what it shows, like "Photo of the recipient". No real or decorative imagery.
- **Icons** where the real screen would have them, drawn as simple inline SVGs in one consistent style and stroke.

Follow the rules in `<recipe>`, and its style defaults, which here are only about layout, grid, structure, type and copy. Use what the notes and references say about structure, content and behaviour; leave what they say about colour, imagery and brand to whoever designs it next.
