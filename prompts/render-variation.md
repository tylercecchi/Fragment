Redraw the draft in `<{{source}}>` as a close variation, as one complete HTML document.

Variation to draw: {{label}}
What it changes: {{rationale}}
{{manifestations}}
{{exaggerated}}

This round explores: {{axis}}
The other variations in this round:
{{siblings}}

Requirements:

- Start from the HTML in `<{{source}}>`. Keep everything the variation does not need to change, so the difference is easy to see. If you were sent a screenshot, it shows how that HTML looks.
- Act on the designer's reactions in `<previous_rounds>`, and on the `<nudge>` if there is one. Where they pointed at a specific element, change that element.
- The screen is for a {{device}} device at exactly {{width}}×{{height}} CSS pixels. Fill that frame. Content may scroll if the screen needs it.
- Return a self-contained document: all CSS in a `<style>` tag, with no scripts and no external requests. Use system-installed fonts. Draw any imagery with inline SVG or CSS.
- Use realistic content that belongs to this product. Never use lorem ipsum. Show the screen itself, with no annotations or device chrome.

- Follow the rules and the style defaults in `<recipe>`.

Reply with the HTML document, starting with `<!doctype html>`, followed by the `<parti>` and `<sources>` blocks described below.
