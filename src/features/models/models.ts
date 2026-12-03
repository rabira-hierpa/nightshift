/**
 * Which model each step uses: Claude Code plans and reviews, Cursor codes.
 * Stored in the config (claude.planModel, claude.reviewModel, cursor.model); unset = the tool's own default.
 */
import { run } from "../../shared/proc.js";
import { defaultConfigPath, readRawConfig, writeRawConfig, type Config } from "../../shared/config.js";

export interface ModelChoice {
  id: string;
  label: string;
}

export interface ModelSettings {
  plan?: string;
  review?: string;
  code?: string;
}

/** Claude Code's model aliases (they follow the newest model of each family) plus pinned ids. */
export const CLAUDE_MODELS: ModelChoice[] = [
  { id: "opus", label: "Opus (latest) · deepest, uses the most of your plan" },
  { id: "sonnet", label: "Sonnet (latest) · balanced" },
  { id: "haiku", label: "Haiku (latest) · fastest, lightest on usage" },
  { id: "opusplan", label: "Opus plan mode, Sonnet otherwise" },
  { id: "claude-fable-5-2", label: "Fable 5.2 (pinned)" },
  { id: "claude-opus-5-5", label: "Opus 5.5 (pinned)" },
  { id: "claude-sonnet-5-5", label: "Sonnet 5.5 (pinned)" },
  { id: "claude-haiku-5-5", label: "Haiku 5.5 (pinned)" },
];

export function currentModels(cfg: Config): ModelSettings {
  return { plan: cfg.claude.planModel, review: cfg.claude.reviewModel, code: cfg.cursor.model };
}

/** Parses `cursor-agent models` output: "id - Label" lines. Pure, so it is unit-tested. */
export function parseCursorModels(text: string): ModelChoice[] {
  const out: ModelChoice[] = [];
  for (const line of text.split("\n")) {
    const m = /^\s*([A-Za-z0-9][\w.\-[\]=,]*)\s+-\s+(.+?)\s*$/.exec(line.replace(/[​‌‍]/g, ""));
    if (m) out.push({ id: m[1]!, label: m[2]!.replace(/\s*\((current, )?default\)|\s*\(current\)/g, "").trim() });
  }
  return out;
}

let cursorCache: { at: number; models: ModelChoice[] } | undefined;

/** The models this Cursor account offers, from the CLI itself (cached for 10 minutes). */
export async function cursorModels(cfg: Config): Promise<ModelChoice[]> {
  if (cursorCache && Date.now() - cursorCache.at < 600_000) return cursorCache.models;
  const res = await run(cfg.cursor.command, ["models"], { cwd: process.cwd(), timeoutMs: 30_000 });
  const models = parseCursorModels(res.stdout);
  if (models.length) cursorCache = { at: Date.now(), models };
  return models;
}

/** Saves model choices to the config file. "" or "default" clears one (the tool's default is used). */
export function saveModels(change: ModelSettings, path = defaultConfigPath()): Config {
  const raw = readRawConfig(path) as { claude?: Record<string, unknown>; cursor?: Record<string, unknown> };
  raw.claude ??= {};
  raw.cursor ??= {};
  const apply = (obj: Record<string, unknown>, key: string, value: string | undefined): void => {
    if (value === undefined) return;
    const v = value.trim();
    if (!v || v === "default") delete obj[key];
    else obj[key] = v;
  };
  apply(raw.claude, "planModel", change.plan);
  apply(raw.claude, "reviewModel", change.review);
  apply(raw.cursor, "model", change.code);
  return writeRawConfig(raw, path);
}
