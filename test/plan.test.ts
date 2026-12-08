import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";

// Running on the designer's Claude plan: calls go through Claude Code, with the API key kept out.
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "fragment-plan-"));
const log = path.join(tmp, "calls.jsonl");
let app: { request: (url: string, init?: RequestInit) => Response | Promise<Response> };

before(async () => {
  process.env.FRAGMENT_DATA_DIR = tmp;
  process.env.ANTHROPIC_API_KEY = "test-key";
  process.env.CLAUDECODE = "1";
  process.env.FRAGMENT_CLAUDE_BIN = path.resolve("test/fake-claude.mjs");
  process.env.FAKE_CLAUDE_LOG = log;
  ({ app } = await import("../server/app.js"));
});

after(() => fs.rmSync(tmp, { recursive: true, force: true }));

const json = async (url: string, method = "GET", body?: unknown) => {
  const res = await app.request(url, { method, headers: { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
  return res.json() as Promise<any>;
};

test("plan: off until chosen; then calls go through Claude Code on the designer's login, never the API key", async () => {
  assert.equal((await json("/api/settings")).provider, "api", "API credits until the designer chooses their plan");
  const chosen = await json("/api/settings", "PATCH", { provider: "plan" });
  assert.equal(chosen.provider, "plan");
  assert.deepEqual([chosen.plan.loggedIn, chosen.plan.plan, chosen.plan.problem], [true, "max", null]);
  assert.equal((await json("/api/status")).hasCredentials, true);

  const { generate } = await import("../server/model.js");
  const reply = await generate({
    step: "suggest",
    schema: { type: "object", properties: { word: { type: "string" } }, required: ["word"] },
    content: [{ type: "text", text: "Say ok" }, { type: "image", source: { type: "base64", media_type: "image/png", data: "iVBORw0KGgo=" } }],
  });
  assert.deepEqual(JSON.parse(reply), { word: "ok" });
  const html = await generate({ step: "render", content: [{ type: "text", text: "Draw" }] });
  assert.match(html, /<!doctype html>/);

  const calls = fs.readFileSync(log, "utf8").trim().split("\n").map((l) => JSON.parse(l));
  const [structured, render] = calls.slice(-2);
  assert.equal(structured.apiKey, null, "the API key is kept out, or Claude Code would bill the API");
  assert.equal(structured.nested, null);
  assert.deepEqual(structured.content, ["text", "image"], "images go through");
  const arg = (c: any, name: string) => c.args[c.args.indexOf(name) + 1];
  assert.equal(arg(structured, "--model"), "claude-opus-5-5");
  assert.equal(arg(structured, "--effort"), "medium");
  assert.equal(arg(render, "--effort"), "medium");
  assert.equal(arg(structured, "--tools"), "", "no tools");
  assert.equal(arg(structured, "--setting-sources"), "", "no settings");
  assert.ok(structured.args.includes("--no-session-persistence") && structured.args.includes("--strict-mcp-config"));
  assert.equal(arg(structured, "--system-prompt"), fs.readFileSync("prompts/system.md", "utf8"), "Fragment's own system prompt");
  assert.ok(!render.args.includes("--json-schema"));
  assert.ok(!fs.realpathSync(structured.cwd).startsWith(fs.realpathSync(path.resolve("."))), "runs outside the project, so no CLAUDE.md comes along");
});

test("plan: a usage limit stops the call with a plain message instead of looping", async () => {
  process.env.FAKE_CLAUDE_MODE = "limit";
  const { generate } = await import("../server/model.js");
  const started = Date.now();
  await assert.rejects(
    generate({ step: "suggest", schema: { type: "object" }, content: [{ type: "text", text: "x" }] }),
    /usage limit was reached/,
  );
  assert.ok(Date.now() - started < 3000, "stopped at the first failure");
  delete process.env.FAKE_CLAUDE_MODE;
});

test("plan: an old Claude Code is caught before any call", async () => {
  process.env.FAKE_CLAUDE_VERSION = "2.1.50 (Claude Code)";
  const status = await json("/api/settings?fresh=1");
  assert.match(status.plan.problem, /too old/);
  assert.equal((await json("/api/status")).hasCredentials, false);
  delete process.env.FAKE_CLAUDE_VERSION;
});
