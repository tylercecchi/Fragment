Draw this screen as one complete HTML document. It's a candidate in the agent process in `<agent_process>` above, at the layer named there: follow that layer's goal, its instructions and its fidelity exactly.

Candidate to draw: {{label}}
What it decides: {{rationale}}
{{exaggerated}}

The other candidates in this round, which this one must differ from clearly:
{{siblings}}

Requirements:

- The screen is for a {{device}} device at exactly {{width}}×{{height}} CSS pixels wide and tall. A storyboard stacks its frames at that size, top to bottom.
- Return a self-contained document: all CSS in a `<style>` tag, with no scripts and no external requests. Use system-installed fonts. Draw any imagery with inline SVG or CSS, unless the layer says grey boxes.
- Use realistic content that belongs to this product. Never use lorem ipsum. Show the screen itself, with no annotations or device chrome, except a storyboard's one-line captions.
- Follow the rules and the style defaults in `<recipe>`.

Keep the markup compact. Aim for under 300 lines.

Reply with the HTML document, starting with `<!doctype html>`, followed by the `<parti>` and `<sources>` blocks described below.
