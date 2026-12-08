#!/usr/bin/env node
// Stands in for the Claude Code CLI in tests. Records how it was called, then answers like
// `claude -p --output-format stream-json`: an init event, the assistant's reply, a result.
import fs from "node:fs";

const args = process.argv.slice(2);
const log = process.env.FAKE_CLAUDE_LOG;
if (args[0] === "--version") { console.log(process.env.FAKE_CLAUDE_VERSION || "2.1.330 (Claude Code)"); process.exit(0); }
if (args[0] === "auth" && args[1] === "status") {
  console.log(JSON.stringify({ loggedIn: true, authMethod: "claude.ai", subscriptionType: "max", email: "designer@example.com" }));
  process.exit(0);
}
let input = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (c) => (input += c));
process.stdin.on("end", () => {
  const message = JSON.parse(input.trim().split("\n")[0]);
  if (log) fs.appendFileSync(log, JSON.stringify({ args, cwd: process.cwd(), apiKey: process.env.ANTHROPIC_API_KEY ?? null, nested: process.env.CLAUDECODE ?? null, content: message.message.content.map((b) => b.type) }) + "\n");
  const out = (e) => process.stdout.write(JSON.stringify(e) + "\n");
  out({ type: "system", subtype: "init", model: args[args.indexOf("--model") + 1], apiKeySource: "none" });
  if (process.env.FAKE_CLAUDE_MODE === "limit") {
    // A failed request: a placeholder reply, then (with a schema) Claude Code would ask again forever.
    const fail = () => out({ type: "assistant", message: { model: "<synthetic>", content: [{ type: "text", text: "API Error: Claude AI usage limit reached|1764000000" }] } });
    fail();
    const again = setInterval(fail, 50);
    setTimeout(() => clearInterval(again), 5000);
    return;
  }
  const schemaAt = args.indexOf("--json-schema");
  if (schemaAt >= 0) {
    out({ type: "result", subtype: "success", is_error: false, result: '{"word":"ok"}', structured_output: { word: "ok" } });
  } else {
    out({ type: "result", subtype: "success", is_error: false, result: "<!doctype html><html><body>hi</body></html>" });
  }
});
