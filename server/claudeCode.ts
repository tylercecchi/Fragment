import { execFile, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

/**
 * Running on the designer's Claude plan instead of API credits. Each model call goes through the
 * official Claude Code command line (`claude -p`), unmodified, signed in with the designer's own
 * claude.ai account. Fragment never sees or stores their login: Claude Code holds it.
 *
 * Every call runs with no tools, no settings, no MCP servers and no saved session, from an empty
 * folder, so the only context is what Fragment sends. The API key in .env is kept out of its
 * environment, or Claude Code would bill the API instead of the plan.
 */

export interface PlanStatus {
  /** Claude Code is installed and new enough. */
  installed: boolean;
  version: string | null;
  loggedIn: boolean;
  /** The claude.ai plan, e.g. "max" or "pro". */
  plan: string | null;
  email: string | null;
  /** What's wrong, worded for the designer, if anything. */
  problem: string | null;
}

// Claude Opus 5.5 needs at least this version.
const MIN_VERSION = [2, 1, 280];
// A render at high effort can take minutes. Past this, something is stuck.
const CALL_TIMEOUT_MS = 10 * 60 * 1000;
// Four drafts draw at once; more would only queue against the plan's limits.
const MAX_CONCURRENT = 4;

/** The environment Claude Code runs in: the designer's own, minus anything that would bill the API or nest sessions. */
function childEnv(): NodeJS.ProcessEnv {
  const env = { ...process.env };
  for (const key of ["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_BASE_URL", "CLAUDECODE", "CLAUDE_CODE_ENTRYPOINT", "CLAUDE_CODE_SIMPLE"]) delete env[key];
  // Drafts are whole HTML documents; give replies room.
  env.CLAUDE_CODE_MAX_OUTPUT_TOKENS = "64000";
  return env;
}

const claudeBin = () => process.env.FRAGMENT_CLAUDE_BIN || "claude";

/** An empty folder to run in, so no project's CLAUDE.md or settings come along. */
function emptyDir(): string {
  const dir = path.join(os.tmpdir(), "fragment-claude-code");
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

const newer = (v: number[], min: number[]) => {
  for (let i = 0; i < min.length; i++) {
    if ((v[i] ?? 0) !== min[i]) return (v[i] ?? 0) > min[i]!;
  }
  return true;
};

let cached: { at: number; status: PlanStatus } | null = null;

/** Whether Claude Code is there, new enough, and signed in to a plan. Checked at most once a minute. */
export async function planStatus(fresh = false): Promise<PlanStatus> {
  if (!fresh && cached && Date.now() - cached.at < 60_000) return cached.status;
  const run = (args: string[]) =>
    new Promise<string>((resolve, reject) =>
      execFile(claudeBin(), args, { env: childEnv(), cwd: emptyDir(), timeout: 20_000 }, (error, stdout) => (error ? reject(error) : resolve(stdout))));
  const status: PlanStatus = { installed: false, version: null, loggedIn: false, plan: null, email: null, problem: null };
  try {
    const version = (await run(["--version"])).trim();
    status.version = version.split(/\s/)[0] ?? version;
    const parts = (status.version ?? "").split(".").map(Number);
    status.installed = true;
    if (!newer(parts, MIN_VERSION)) {
      status.problem = `Claude Code ${status.version} is too old for Fragment's model. Run \`claude update\` in a terminal.`;
    }
  } catch {
    status.problem = "Claude Code isn't installed. Install it from claude.com/claude-code, then sign in with `claude`.";
    cached = { at: Date.now(), status };
    return status;
  }
  try {
    const auth = JSON.parse(await run(["auth", "status"])) as { loggedIn?: boolean; authMethod?: string; subscriptionType?: string; email?: string };
    status.loggedIn = !!auth.loggedIn && auth.authMethod === "claude.ai";
    status.plan = auth.subscriptionType ?? null;
    status.email = auth.email ?? null;
    if (!status.loggedIn) status.problem ??= "Claude Code isn't signed in to a Claude plan. Run `claude` in a terminal and sign in with your claude.ai account.";
  } catch {
    status.problem ??= "Couldn't check Claude Code's sign-in. Run `claude auth status` in a terminal.";
  }
  cached = { at: Date.now(), status };
  return status;
}

// A small queue, so a round's four drafts don't become forty processes when rounds overlap.
let running = 0;
const waiting: (() => void)[] = [];
async function slot<T>(work: () => Promise<T>): Promise<T> {
  if (running >= MAX_CONCURRENT) await new Promise<void>((r) => waiting.push(r));
  running++;
  try {
    return await work();
  } finally {
    running--;
    waiting.shift()?.();
  }
}

export interface PlanCall {
  model: string;
  effort: string;
  system: string;
  /** Message content blocks, as the API takes them: text, and base64 images. */
  content: unknown[];
  schema?: Record<string, unknown>;
}

/** One model call through Claude Code. Returns the reply text, or the structured reply as JSON text. */
export function callThroughPlan(call: PlanCall, onError: (message: string) => Error): Promise<string> {
  return slot(() => new Promise<string>((resolve, reject) => {
    const args = [
      "-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose",
      "--model", call.model, "--effort", call.effort,
      "--tools", "", "--no-session-persistence", "--setting-sources", "", "--strict-mcp-config",
      "--system-prompt", call.system,
      ...(call.schema ? ["--json-schema", JSON.stringify(call.schema)] : []),
    ];
    const child = spawn(claudeBin(), args, { env: childEnv(), cwd: emptyDir(), stdio: ["pipe", "pipe", "pipe"] });
    let settled = false;
    const finish = (error: Error | null, value?: string) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (!child.killed) child.kill();
      if (error) reject(error);
      else resolve(value!);
    };
    const timer = setTimeout(() => finish(onError("The model took too long to answer through your Claude plan. Try again.")), CALL_TIMEOUT_MS);
    let buffer = "";
    let stderr = "";
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      buffer += chunk;
      let newline: number;
      while ((newline = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, newline).trim();
        buffer = buffer.slice(newline + 1);
        if (!line) continue;
        let event: any;
        try { event = JSON.parse(line); } catch { continue; }
        // A failed request comes back as a placeholder reply. With a schema, Claude Code would
        // keep asking for the structured reply forever, so stop at the first one.
        if (event.type === "assistant" && event.message?.model === "<synthetic>") {
          const text = (event.message.content ?? []).map((b: any) => b.text ?? "").join(" ").trim();
          if (/API Error|limit|rate|overloaded|login|auth/i.test(text)) return finish(onError(planError(text)));
        }
        if (event.type === "result") {
          if (event.is_error || event.subtype !== "success") return finish(onError(planError(String(event.result ?? event.subtype ?? "The model call failed."))));
          if (call.schema) {
            if (event.structured_output === undefined) return finish(onError("The model didn't give a structured reply. Try again."));
            return finish(null, JSON.stringify(event.structured_output));
          }
          const text = String(event.result ?? "");
          return text.trim() ? finish(null, text) : finish(onError("The model returned nothing. Try again."));
        }
      }
    });
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk: string) => { stderr += chunk; });
    child.on("error", (error) => finish(onError(
      (error as NodeJS.ErrnoException).code === "ENOENT"
        ? "Claude Code isn't installed. Install it from claude.com/claude-code, then sign in with `claude`."
        : `Couldn't start Claude Code: ${error.message}`,
    )));
    child.on("close", (code) => finish(onError(planError(stderr.trim() || `Claude Code stopped without answering (exit ${code}).`))));
    child.stdin.end(`${JSON.stringify({ type: "user", message: { role: "user", content: call.content } })}\n`);
  }));
}

/** Claude Code's failures, worded for the designer. */
function planError(text: string): string {
  if (/usage limit|limit reached|out of usage|rate.?limit|429/i.test(text)) {
    return "Your Claude plan's usage limit was reached. Wait for it to reset, or switch Fragment to API credits.";
  }
  if (/version .* required|too old|claude update/i.test(text)) return "Claude Code is too old for Fragment's model. Run `claude update` in a terminal.";
  if (/log ?in|not logged|authenticat|oauth|401/i.test(text)) return "Claude Code isn't signed in to your Claude plan. Run `claude` in a terminal and sign in.";
  if (/overloaded|529/i.test(text)) return "The model is overloaded right now. Try again in a minute.";
  const api = text.match(/"message":"([^"]+)"/)?.[1];
  return api ? `The model call failed: ${api}` : text.slice(0, 300);
}
