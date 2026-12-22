import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { AGENT_IDS, DEFAULT_ROLES } from "./agents.js";

export const expandHome = (p: string): string => (p === "~" ? homedir() : /^~[/\\]/.test(p) ? join(homedir(), p.slice(2)) : p);

const ViewportSchema = z.object({ width: z.number().int().min(200).max(4000), height: z.number().int().min(200).max(4000) });

const ScreenshotsSchema = z.object({
  /** Starts the app's dev/preview server in the worktree, e.g. "npm run dev -- --port 4173". Must keep running. */
  startCommand: z.string().min(1),
  /** Pages to capture (absolute http(s) URLs served by startCommand). The first one is polled until it answers. */
  urls: z.array(z.string().url()).min(1),
  viewports: z.array(ViewportSchema).min(1).default([{ width: 1280, height: 800 }]),
  /** Share of pixels (0–1) that must differ before the images are added. */
  diffThreshold: z.number().min(0).max(1).default(0.001),
  /** Treat every task for this app as a UI change, whatever files it touches. */
  ui: z.boolean().default(false),
  startTimeoutSeconds: z.number().positive().default(120),
  /** Chrome/Chromium/Edge binary. Unset: found automatically. */
  browserCommand: z.string().optional(),
});
export type ScreenshotsConfig = z.infer<typeof ScreenshotsSchema>;

const AppSchema = z.object({
  /** Must match the "App" select option in Notion exactly. */
  name: z.string().min(1),
  /** Absolute path to your local clone (~ allowed). */
  repoPath: z.string().min(1).transform(expandHome),
  /** owner/repo on GitHub, used for issues and PRs. */
  githubRepo: z.string().regex(/^[\w.-]+\/[\w.-]+$/),
  baseBranch: z.string().default("main"),
  /** Run once in a fresh worktree before coding (e.g. "npm ci"). Empty to skip. */
  setupCommand: z.string().default("npm ci"),
  /** Each must pass before a PR is opened. */
  checks: z.array(z.string()).default([]),
  /** Create a GitHub issue from the Notion task when it has none. */
  createIssues: z.boolean().default(true),
  /** Open PRs as drafts. */
  draftPullRequests: z.boolean().default(true),
  /** Opt-in: let GitHub auto-merge (squash) this app's nightshift PRs once a human marks them ready and required checks/reviews pass. Lifts the never-merge rule for this app. */
  autoMerge: z.boolean().default(false),
  /**
   * Icon for this app's task pages in Notion: an emoji, an https:// image URL, or an image file
   * (relative to repoPath, or absolute). Unset: nightshift looks for a logo in the repo.
   */
  icon: z.string().optional(),
  /** Opt-in: capture before/after screenshots of UI changes for the PR description. See the README. */
  screenshots: ScreenshotsSchema.optional(),
});
export type AppConfig = z.infer<typeof AppSchema>;

const RoleModels = z
  .object({ plan: z.string().optional(), code: z.string().optional(), review: z.string().optional() })
  .prefault({});

const ConfigSchema = z
  .object({
  /** Where tasks come from. Unset: Notion (configs from before this option). */
  source: z
    .object({
      type: z.enum(["notion", "github", "markdown"]).default("notion"),
      /** markdown only: the task file, relative to each app's repoPath (or absolute). */
      path: z.string().default("tasks.md"),
    })
    .prefault({}),
  notion: z
    .object({
      /** The Tasks data source id (collection://… without the prefix). */
      dataSourceId: z.string().min(1),
      /** Env var holding the Notion internal integration secret. */
      tokenEnv: z.string().default("NOTION_TOKEN"),
    })
    .optional(),
  window: z
    .object({
      /** Length of one usage window. Claude's subscription windows are 5 hours. */
      hours: z.number().positive().default(5),
      /** Optional cap on tasks started per window. Unset: keep going until Claude's own limit stops it. */
      maxTasksPerWindow: z.number().int().positive().optional(),
      /**
       * Stop starting new tasks once Claude reports this share of its 5-hour window used (0–1).
       * Default 1: run until Claude Code itself hits the limit. Set e.g. 0.8 to keep some for yourself.
       */
      stopAtUtilization: z.number().min(0).max(1).default(1),
      /**
       * Stop starting new Claude jobs once Claude reports this share of its weekly limit used (0–1), so some is left for your own daytime use. Other agents can still take the job. Default 0.8; 1 turns the reserve off.
       */
      weeklyMaxUtilization: z.number().min(0).max(1).default(0.8),
    })
    .prefault({}),
  /** The agents nightshift may use. Each one is used only if it is enabled and installed (or reachable). */
  agents: z
    .object({
      claude: z
        .object({
          enabled: z.boolean().default(true),
          command: z.string().default("claude"),
          /** Model per role; unset = Claude Code's default. Aliases like opus, sonnet, haiku work. */
          models: RoleModels,
          /** Per-call safety stop, in Claude Code's estimated USD (list price). Not a bill: a runaway guard. */
          maxEstimatedUsdPerCall: z.number().positive().optional(),
          timeoutMinutes: z.number().positive().default(30),
        })
        .prefault({}),
      cursor: z
        .object({
          enabled: z.boolean().default(true),
          command: z.string().default("cursor-agent"),
          /** Arguments placed before the prompt when Cursor writes code. Verify with `cursor-agent --help` (nightshift doctor does). */
          args: z.array(z.string()).default(["-p", "--force", "--trust", "--output-format", "stream-json"]),
          models: RoleModels,
          timeoutMinutes: z.number().positive().default(45),
        })
        .prefault({}),
      codex: z
        .object({
          enabled: z.boolean().default(true),
          command: z.string().default("codex"),
          /** Arguments placed before the prompt. nightshift adds --sandbox itself (read-only for plan/review, workspace-write for code). Verify with `codex exec --help` (nightshift doctor does). */
          args: z.array(z.string()).default(["exec", "--json"]),
          models: RoleModels,
          timeoutMinutes: z.number().positive().default(45),
        })
        .prefault({}),
      local: z
        .object({
          /** Off until you turn it on: nightshift then talks to an OpenAI-compatible server. */
          enabled: z.boolean().default(false),
          /** Ollama: http://localhost:11434/v1 · LM Studio: http://localhost:1234/v1 · llama.cpp: http://localhost:8080/v1 */
          baseUrl: z.string().url().default("http://localhost:11434/v1"),
          /** Env var with an API key, if your server wants one. */
          apiKeyEnv: z.string().optional(),
          /** Default model for every role. Unset: the first model the server lists. It must support tool calls. */
          model: z.string().optional(),
          models: RoleModels,
          /**
           * Hosts outside this machine and your private network may bill per token, which nightshift
           * can't cap. They are refused unless you set this.
           */
          allowRemote: z.boolean().default(false),
          /** Tool-call rounds before a coding run stops. */
          maxSteps: z.number().int().min(5).max(400).default(80),
          temperature: z.number().min(0).max(2).default(0.2),
          timeoutMinutes: z.number().positive().default(60),
        })
        .prefault({}),
    })
    .prefault({}),
  /** Which agent does each job, best first. The first usable one (installed, enabled, not paused) is used. */
  roles: z
    .object({
      plan: z.array(z.enum(AGENT_IDS)).min(1).default(DEFAULT_ROLES.plan),
      code: z.array(z.enum(AGENT_IDS)).min(1).default(DEFAULT_ROLES.code),
      review: z.array(z.enum(AGENT_IDS)).min(1).default(DEFAULT_ROLES.review),
    })
    .prefault({}),
  /** Rounds of "checks failed / review asked for changes → the coding agent fixes it". */
  maxFixRounds: z.number().int().min(0).max(5).default(2),
  /** Follow-up rounds per PR (failing CI, conflicts, review comments) before the task goes to Blocked. 0 turns follow-ups off. */
  maxFollowUpRounds: z.number().int().min(0).max(10).default(3),
  notify: z
    .object({
      /** Desktop notifications: macOS Notification Center, notify-send on Linux, a tray balloon on Windows. */
      desktop: z.boolean().default(true),
      /** Optional ntfy.sh topic for phone push. Pick a long random name: topics are public. */
      ntfyTopic: z.string().optional(),
    })
    .prefault({}),
  stateDir: z.string().default("~/.nightshift").transform(expandHome),
  apps: z.array(AppSchema).min(1),
})
  .superRefine((c, ctx) => {
    if (c.source.type === "notion" && !c.notion) {
      ctx.addIssue({ code: "custom", path: ["notion"], message: "notion.dataSourceId is required when source.type is notion" });
    }
  });
export type Config = z.infer<typeof ConfigSchema>;
export type SourceType = Config["source"]["type"];

/** The nightshift package folder: two levels up from dist/shared (or src/shared). */
export const packageRoot = (): string => fileURLToPath(new URL("../../", import.meta.url)).replace(/[\\/]$/, "");

/** The version in nightshift's own package.json (what `nightshift --version` prints). */
export function packageVersion(root = packageRoot()): string {
  return (JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as { version: string }).version;
}

/** True for npx cache, global, or local installs under node_modules; false for a git clone. */
export const isInstalledPackage = (root: string): boolean => /[\\/]node_modules[\\/]/.test(root);

/** Config folder: ~/.nightshift when installed from npm, else the clone/package root. */
export function configDir(root = packageRoot(), home = homedir()): string {
  return isInstalledPackage(root) ? join(home, ".nightshift") : root;
}

/** NIGHTSHIFT_CONFIG, else ./nightshift.config.json, else the clone folder (git checkout) or ~/.nightshift (installed from npm). */
export function defaultConfigPath(): string {
  if (process.env.NIGHTSHIFT_CONFIG) return process.env.NIGHTSHIFT_CONFIG;
  const here = resolve(process.cwd(), "nightshift.config.json");
  if (existsSync(here)) return here;
  return join(configDir(), "nightshift.config.json");
}

type Raw = Record<string, unknown>;
const isObj = (v: unknown): v is Raw => typeof v === "object" && v !== null && !Array.isArray(v);

/**
 * Brings an older config file up to date: top-level claude/cursor sections with planModel,
 * reviewModel and model move into agents.*.models; notify.macos becomes notify.desktop.
 * Returns a new object; the input is not changed.
 */
export function migrateConfig(raw: unknown): unknown {
  if (!isObj(raw)) return raw;
  const out: Raw = { ...raw };
  if ((isObj(out.claude) || isObj(out.cursor)) && !isObj(out.agents)) {
    const agents: Raw = {};
    if (isObj(out.claude)) {
      const { planModel, reviewModel, ...rest } = out.claude;
      agents.claude = { ...rest, models: dropUndefined({ plan: planModel, review: reviewModel }) };
    }
    if (isObj(out.cursor)) {
      const { model, ...rest } = out.cursor;
      agents.cursor = { ...rest, models: dropUndefined({ code: model }) };
    }
    out.agents = agents;
  }
  delete out.claude;
  delete out.cursor;
  if (isObj(out.notify) && "macos" in out.notify) {
    const { macos, ...rest } = out.notify;
    out.notify = { desktop: macos, ...rest };
  }
  return out;
}

function dropUndefined(o: Raw): Raw {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined));
}

/** The config file as written (before defaults and ~ expansion): what `models` and the settings page edit. */
export function readRawConfig(path = defaultConfigPath()): Record<string, unknown> {
  return migrateConfig(JSON.parse(readFileSync(path, "utf8"))) as Record<string, unknown>;
}

/** Validates, then writes the config file. Throws (and writes nothing) when it doesn't validate. */
export function writeRawConfig(raw: unknown, path = defaultConfigPath()): Config {
  const cfg = parseConfig(raw);
  writeFileSync(path, `${JSON.stringify(raw, null, 2)}\n`);
  return cfg;
}

export function parseConfig(raw: unknown): Config {
  return ConfigSchema.parse(migrateConfig(raw));
}

export function loadConfig(path = defaultConfigPath()): Config {
  if (!existsSync(path)) {
    throw new Error(`No config at ${path}. Run \`nightshift setup\` to create one.`);
  }
  return parseConfig(JSON.parse(readFileSync(path, "utf8")));
}

/** Parses KEY=value lines from .env text. Skips comments; strips matching quotes. */
export function parseDotEnv(text: string): { key: string; value: string }[] {
  const out: { key: string; value: string }[] = [];
  for (const line of text.split("\n")) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/.exec(line);
    if (!m || line.trimStart().startsWith("#")) continue;
    out.push({ key: m[1]!, value: m[2]!.replace(/^["']|["']$/g, "") });
  }
  return out;
}

/** Reads KEY=value lines from a .env file into process.env without overriding what is already set. */
export function loadDotEnv(path: string): void {
  if (!existsSync(path)) return;
  for (const { key, value } of parseDotEnv(readFileSync(path, "utf8"))) if (process.env[key] === undefined) process.env[key] = value;
}
