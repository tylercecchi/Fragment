Draw a combination of parts from several drafts, as one complete HTML document.

Combination to draw: {{label}}
What it tries: {{rationale}}
{{manifestations}}

This round explores: {{axis}}
The other combinations in this round:
{{siblings}}

Requirements:

- Build the screen from the parts listed in `<mix>`, using the markup from the `<source_draft>` they came from. Keep each part recognizable, so the designer can see their selection in the result.
- The screen is for a {{device}} device at exactly {{width}}×{{height}} CSS pixels. Fill that frame. Content may scroll if the screen needs it.
- Return a self-contained document: all CSS in a `<style>` tag, with no scripts and no external requests. Use system-installed fonts. Draw any imagery with inline SVG or CSS.
- Use realistic content that belongs to this product. Never use lorem ipsum. Show the screen itself, with no annotations or device chrome.

- Follow the rules and the style defaults in `<recipe>`.

Reply with the HTML document, starting with `<!doctype html>`, followed by the `<parti>` and `<sources>` blocks described below.
