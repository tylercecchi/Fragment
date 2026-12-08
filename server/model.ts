import Anthropic from "@anthropic-ai/sdk";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { callThroughPlan } from "./claudeCode.js";
import { DATA_DIR, PROMPTS_DIR } from "./db.js";
import { asModelChoice, DEFAULT_MODEL, type ModelChoice } from "../shared/types.js";

export type Step = "selectNotes" | "interpret" | "render" | "suggest" | "manifest" | "tangent" | "parti" | "breakdown" | "processDesign" | "processCheck" | "brief" | "readReaction" | "suggestRules";
type Effort = "low" | "medium" | "high" | "xhigh" | "max";

interface Settings {
  model: string;
  effort: Record<Step, Effort>;
}

/** Prompts and settings are read on every call, so editing them needs no restart. */
export function prompt(name: string, vars: Record<string, string | number> = {}): string {
  const text = fs.readFileSync(path.join(PROMPTS_DIR, `${name}.md`), "utf8");
  return text.replace(/\{\{(\w+)\}\}/g, (_, key: string) => {
    if (!(key in vars)) throw new Error(`prompts/${name}.md uses {{${key}}}, which was not provided`);
    return String(vars[key]);
  });
}

const settings = (): Settings =>
  JSON.parse(fs.readFileSync(path.join(PROMPTS_DIR, "settings.json"), "utf8"));

/** What model calls run on: the designer's Claude plan, through Claude Code, or API credits. */
export type Provider = "plan" | "api";

const appSettingsFile = () => path.join(DATA_DIR, "settings.json");

/**
 * Stored once for the whole app. With nothing stored: the person's Claude plan when Fragment runs as an
 * installed app (the launcher says so), API credits when it runs from source, as before.
 */
export function provider(): Provider {
  const fallback: Provider = process.env.FRAGMENT_DEFAULT_PROVIDER === "plan" ? "plan" : "api";
  try {
    const stored = (JSON.parse(fs.readFileSync(appSettingsFile(), "utf8")) as { provider?: string }).provider;
    return stored === "plan" ? "plan" : stored === "api" ? "api" : fallback;
  } catch {
    return fallback;
  }
}

function writeAppSetting(patch: Record<string, unknown>) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  let current: Record<string, unknown> = {};
  try { current = JSON.parse(fs.readFileSync(appSettingsFile(), "utf8")); } catch { /* first time */ }
  fs.writeFileSync(appSettingsFile(), JSON.stringify({ ...current, ...patch }, null, 2));
}

export function setProvider(next: Provider) {
  writeAppSetting({ provider: next });
}

/** The model the designer chose for the whole app. With nothing stored, the default (Opus 5.5). */
export function modelChoice(): ModelChoice {
  try {
    return asModelChoice((JSON.parse(fs.readFileSync(appSettingsFile(), "utf8")) as { model?: string }).model);
  } catch {
    return DEFAULT_MODEL;
  }
}

export function setModelChoice(next: ModelChoice) {
  writeAppSetting({ model: next });
}

/** Steps that are quick reads rather than design work: on Balanced, these run on Sonnet. */
const QUICK_STEPS: Step[] = ["selectNotes", "manifest", "parti", "processCheck", "readReaction", "suggestRules"];

/** The model a step runs on, from the designer's choice. */
export function modelFor(step: Step): string {
  const choice = modelChoice();
  if (choice === "balanced") return QUICK_STEPS.includes(step) ? "claude-sonnet-5-5" : "claude-opus-5-5";
  return choice;
}

/** The model to fall back to when the chosen one isn't available on the designer's plan or key. */
const FALLBACK_MODEL = DEFAULT_MODEL;

export function hasCredentials(): boolean {
  return (
    !!process.env.ANTHROPIC_API_KEY ||
    !!process.env.ANTHROPIC_AUTH_TOKEN ||
    fs.existsSync(path.join(os.homedir(), ".config", "anthropic"))
  );
}

/** A failure worded for the designer. It is shown where the work was supposed to appear. */
export class GenerationError extends Error {}

let client: Anthropic | null = null;

interface GenerateOptions {
  step: Step;
  content: Anthropic.Beta.Messages.BetaContentBlockParam[];
  /** JSON Schema. When set, the reply is schema-valid JSON text. */
  schema?: Record<string, unknown>;
}

export async function generate(options: GenerateOptions): Promise<string> {
  const model = modelFor(options.step);
  try {
    return await generateWith(model, options);
  } catch (error) {
    // A model the plan or key doesn't include: run the round on the default instead of failing it.
    if (model !== FALLBACK_MODEL && error instanceof ModelUnavailable) {
      console.warn(`[fragment] ${model} isn't available here; using ${FALLBACK_MODEL} for this call.`);
      return generateWith(FALLBACK_MODEL, options);
    }
    throw error;
  }
}

/** The chosen model isn't on this plan or key. */
export class ModelUnavailable extends GenerationError {}
const unavailable = /model.{0,40}(not (found|available|supported|enabled)|does not exist|isn't available|is not available|no access|not allowed)|invalid model|unknown model|not_found_error/i;

async function generateWith(model: string, { step, content, schema }: GenerateOptions): Promise<string> {
  const { effort } = settings();
  // On the designer's plan, the same call goes through Claude Code instead of the API.
  if (provider() === "plan") {
    return callThroughPlan({ model, effort: effort[step], system: prompt("system"), content, schema },
      (message) => (unavailable.test(message) ? new ModelUnavailable(message) : new GenerationError(message)));
  }
  try {
    client ??= new Anthropic();
    // Haiku 5.5 has no server-side refusal fallback; the others route a decline to another model.
    const fallback = model === "claude-haiku-5-5" ? {} : { betas: ["server-side-fallback-2026-07-01"], fallbacks: "default" as const };
    const stream = client.beta.messages.stream({
      model,
      max_tokens: 64000,
      ...fallback,
      thinking: { type: "adaptive" },
      output_config: {
        effort: effort[step],
        ...(schema ? { format: { type: "json_schema" as const, schema } } : {}),
      },
      system: prompt("system"),
      messages: [{ role: "user", content }],
    });
    const message = await stream.finalMessage();
    if (message.stop_reason === "refusal") {
      throw new GenerationError("The model declined this request. Change the notes or try again.");
    }
    if (message.stop_reason === "max_tokens") {
      throw new GenerationError("The model ran out of room before finishing. Try again.");
    }
    const text = message.content.flatMap((b) => (b.type === "text" ? [b.text] : [])).join("");
    if (!text.trim()) throw new GenerationError("The model returned nothing. Try again.");
    return text;
  } catch (error) {
    throw toDesignerError(error);
  }
}

function toDesignerError(error: unknown): Error {
  if (error instanceof GenerationError) return error;
  if (error instanceof Anthropic.NotFoundError || (error instanceof Anthropic.BadRequestError && unavailable.test(error.message))) {
    return new ModelUnavailable("That model isn't available with this API key.");
  }
  if (error instanceof Anthropic.AuthenticationError) {
    return new GenerationError("The API key was rejected. Check ANTHROPIC_API_KEY in .env, then restart.");
  }
  if (error instanceof Anthropic.RateLimitError) {
    return new GenerationError("The API rate limit was reached. Wait a minute and try again.");
  }
  if (error instanceof Anthropic.APIConnectionError) {
    return new GenerationError("Could not reach the Claude API. Check your connection and try again.");
  }
  if (error instanceof Anthropic.APIError) {
    return new GenerationError(`The Claude API returned an error (${error.status}): ${error.message}`);
  }
  const message = error instanceof Error ? error.message : String(error);
  if (/authentication|api.?key/i.test(message)) {
    return new GenerationError("No API key found. Add ANTHROPIC_API_KEY to .env, then restart.");
  }
  return new GenerationError(message);
}
