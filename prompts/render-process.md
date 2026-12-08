Draw this screen as one complete HTML document. An agent process the designer set up is making a set of designs of this screen, a stage at a time, and this is one of them.

This design: {{label}}

The process it follows is in `<agent_process>` above.

Requirements:

- Show the screen exactly in the state named above. Everything that isn't fixed by the state follows the designer's notes.
- It must meet every gate in the process. If a pause has an answer, follow it. If it doesn't, choose one of its options and make the choice visible in the content.
- The screen is for a {{device}} device at exactly {{width}}×{{height}} CSS pixels. Fill that frame. Content may scroll if the screen needs it.
- Return a self-contained document: all CSS in a `<style>` tag, with no scripts and no external requests. Use system-installed fonts. Draw any imagery with inline SVG or CSS.
- Use realistic content that belongs to this product. Never use lorem ipsum. Show the screen itself, with no annotations, labels about the process, or device chrome.
- Follow the rules and the style defaults in `<recipe>`.

Keep the markup compact. Aim for under 250 lines.

Reply with the HTML document, starting with `<!doctype html>`, followed by the `<parti>` and `<sources>` blocks described below.
