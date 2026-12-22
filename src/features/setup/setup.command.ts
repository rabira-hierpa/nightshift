/**
 * `nightshift setup`: first-time setup for a new install. Creates the config and .env from the
 * examples, configures the chosen task source (Notion board, GitHub labels, or tasks.md).
 */
import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { Client } from "@notionhq/client";
import { flag, type Command } from "../../shared/command.js";
import { defaultConfigPath, expandHome, loadDotEnv, packageRoot } from "../../shared/config.js";
import { run } from "../../shared/proc.js";
import { ensureStatusLabels } from "../board/github.js";
import { TASKS_MD_TEMPLATE } from "../board/markdown.js";

const STATUSES = ["Backlog", "Ready", "Planning", "Coding", "Verifying", "Blocked", "In review", "Done"] as const;
const SOURCE_TYPES = ["notion", "github", "markdown"] as const;
type SetupSource = (typeof SOURCE_TYPES)[number];

export { TASKS_MD_TEMPLATE };

/** Creates .env from the template, readable only by you (0600) because it holds secrets. Returns false when it already exists. */
export function createEnvFile(envPath: string, templatePath: string): boolean {
  if (existsSync(envPath)) return false;
  writeFileSync(envPath, readFileSync(templatePath), { mode: 0o600 });
  chmodSync(envPath, 0o600); // the template's mode or the umask must not widen it
  return true;
}

/** A Notion page link or id → the 32-hex page id. */
export function notionPageId(input: string): string {
  const path = input.split(/[?#]/)[0]!.replace(/-/g, "");
  const hex = /([0-9a-f]{32})\/?$/i.exec(path)?.[1];
  if (!hex) throw new Error(`Not a Notion page link or id: ${input}`);
  return hex.toLowerCase();
}

/** The Tasks board's fields. Names must match what board.ts reads and writes. */
export function taskProperties(appNames: string[]): NonNullable<Parameters<Client["databases"]["create"]>[0]["initial_data_source"]>["properties"] {
  const opts = (names: string[]) => names.map((name) => ({ name }));
  return {
    Task: { title: {} },
    ID: { unique_id: { prefix: "NS" } },
    Status: { status: { options: opts([...STATUSES]) } },
    App: { select: { options: opts(appNames) } },
    Priority: { select: { options: opts(["P1", "P2", "P3"]) } },
    Size: { select: { options: opts(["S", "M", "L"]) } },
    "Acceptance criteria": { rich_text: {} },
    "GitHub issue": { url: {} },
    PR: { url: {} },
    Branch: { rich_text: {} },
    "Blocked reason": { rich_text: {} },
    "Run log": { rich_text: {} },
    "Last run": { date: {} },
  };
}

interface RawConfig {
  source?: { type?: string; path?: string };
  notion?: { dataSourceId?: string; tokenEnv?: string };
  apps?: { name: string; repoPath: string; githubRepo: string; checks?: unknown; [k: string]: unknown }[];
}

/** Checks taken from package.json scripts when present (typecheck, lint, test). */
export function checksFromPackageJson(pkg: { scripts?: Record<string, unknown> } | undefined): string[] {
  const scripts = pkg?.scripts;
  if (!scripts) return [];
  const out: string[] = [];
  for (const key of ["typecheck", "lint", "test"] as const) {
    const val = scripts[key];
    if (typeof val !== "string" || !val.trim()) continue;
    if (key === "test" && /no test specified/i.test(val)) continue;
    out.push(key === "test" ? "npm test" : `npm run ${key}`);
  }
  return out;
}

/** Reads checks from dir/package.json; returns [] on any error. */
export function readPackageChecks(dir: string): string[] {
  try {
    const file = join(dir, "package.json");
    if (!existsSync(file)) return [];
    return checksFromPackageJson(JSON.parse(readFileSync(file, "utf8")) as { scripts?: Record<string, unknown> });
  } catch {
    return [];
  }
}

/** Fills empty/missing checks from each app's package.json without overwriting existing ones. */
export function fillMissingChecks(raw: RawConfig): { raw: RawConfig; filled: string[] } {
  const filled: string[] = [];
  const apps = (raw.apps ?? []).map((app) => {
    const existing = app.checks;
    if (Array.isArray(existing) && existing.length > 0) return app;
    const repoPath = expandHome(app.repoPath);
    if (!existsSync(repoPath)) return app;
    const checks = readPackageChecks(repoPath);
    if (!checks.length) return app;
    filled.push(app.name);
    return { ...app, checks };
  });
  return { raw: filled.length ? { ...raw, apps } : raw, filled };
}

/** `owner/repo` from a GitHub remote URL, or undefined for any other host or shape. */
export function githubRepoFromRemote(url: string): string | undefined {
  const m = /github\.com[:/]([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/.exec(url.trim());
  if (!m?.[1] || !m[2]) return undefined;
  const repo = `${m[1]}/${m[2]}`;
  return /^[\w.-]+\/[\w.-]+$/.test(repo) ? repo : undefined;
}

/** True when apps is missing, empty, or still the example template placeholders. */
export function hasOnlyTemplateApps(apps: RawConfig["apps"]): boolean {
  if (!apps || apps.length === 0) return true;
  return apps.every((app) => app.githubRepo?.startsWith("your-github-user/") === true);
}

export interface DetectedApp {
  name: string;
  repoPath: string;
  githubRepo: string;
  baseBranch: string;
  setupCommand: string;
  checks: string[];
  [k: string]: unknown;
}

/** Replace template apps with the detected repo. Does not mutate `raw`. */
export function withDetectedApp(raw: RawConfig, app: DetectedApp): RawConfig {
  return { ...raw, apps: [app] };
}

/** Current clone as one app, when cwd is inside a git repo with a GitHub origin. */
export async function detectRepoApp(cwd: string): Promise<DetectedApp | undefined> {
  try {
    const topResult = await run("git", ["rev-parse", "--show-toplevel"], { cwd, timeoutMs: 15_000 });
    if (topResult.code !== 0) return undefined;
    const top = topResult.stdout.trim();

    const remote = await run("git", ["remote", "get-url", "origin"], { cwd: top, timeoutMs: 15_000 });
    if (remote.code !== 0) return undefined;
    const githubRepo = githubRepoFromRemote(remote.stdout);
    if (!githubRepo) return undefined;

    const head = await run("git", ["symbolic-ref", "--short", "refs/remotes/origin/HEAD"], { cwd: top, timeoutMs: 15_000 });
    const baseBranch = head.code === 0 ? head.stdout.trim().replace(/^origin\//, "") : "main";

    return {
      name: basename(top),
      repoPath: top,
      githubRepo,
      baseBranch,
      setupCommand: existsSync(join(top, "package-lock.json")) ? "npm ci" : "",
      checks: readPackageChecks(top),
    };
  } catch {
    return undefined;
  }
}

async function setup(argv: string[]): Promise<void> {
  const configPath = defaultConfigPath();
  const root = dirname(configPath);
  const template = (name: string): string => join(packageRoot(), "templates", name);

  mkdirSync(root, { recursive: true });
  if (!existsSync(configPath)) {
    copyFileSync(template("nightshift.config.example.json"), configPath);
    console.log(`Created ${configPath}: put your apps (repo paths, GitHub repos, checks) in it.`);
  } else console.log(`Config: ${configPath}`);

  const sourceFlag = flag(argv, "source");
  if (sourceFlag !== undefined && !SOURCE_TYPES.includes(sourceFlag as SetupSource)) {
    throw new Error(`--source must be one of ${SOURCE_TYPES.join(", ")} (got ${sourceFlag})`);
  }

  let raw = JSON.parse(readFileSync(configPath, "utf8")) as RawConfig;
  let dirty = false;
  if (sourceFlag) {
    raw.source = { ...raw.source, type: sourceFlag };
    dirty = true;
  }
  const kind = (sourceFlag ?? raw.source?.type ?? "notion") as SetupSource;

  if (hasOnlyTemplateApps(raw.apps)) {
    const detected = await detectRepoApp(process.cwd());
    if (detected) {
      raw = withDetectedApp(raw, detected);
      dirty = true;
      console.log(`Set apps to this repo: ${detected.name} (${detected.githubRepo}, base ${detected.baseBranch}) at ${detected.repoPath}. checks: ${detected.checks.join(", ") || "none found; add them in"} ${configPath}.`);
    } else console.log(`Edit apps in ${configPath} (repo path, GitHub repo, checks), then run setup again. Tip: run setup from inside your repo's clone to fill this in.`);
  }
  const f = fillMissingChecks(raw);
  if (f.filled.length) {
    raw = f.raw;
    dirty = true;
    console.log(`Filled checks from package.json for ${f.filled.join(", ")}.`);
  }
  if (dirty) writeFileSync(configPath, `${JSON.stringify(raw, null, 2)}\n`);

  const envPath = resolve(root, ".env");
  if (createEnvFile(envPath, template("env.example"))) {
    if (kind === "notion") console.log(`Created ${envPath}: paste your Notion integration secret into NOTION_TOKEN.`);
    else console.log(`Created ${envPath}.`);
  }

  if (kind === "notion") {
    const page = flag(argv, "notion-page");
    if (page) {
      loadDotEnv(envPath);
      const tokenEnv = raw.notion?.tokenEnv ?? "NOTION_TOKEN";
      const token = process.env[tokenEnv];
      if (!token) throw new Error(`Set ${tokenEnv} in ${envPath} first, and share the page with your integration (••• → Connections).`);
      const notion = new Client({ auth: token });
      const db = await notion.databases.create({
        parent: { type: "page_id", page_id: notionPageId(page) },
        title: [{ type: "text", text: { content: "Tasks" } }],
        initial_data_source: { properties: taskProperties((raw.apps ?? []).map((a) => a.name)) },
      });
      const dataSourceId = "data_sources" in db ? db.data_sources[0]?.id : undefined;
      if (!dataSourceId) throw new Error("Notion created the board but returned no data source id; copy it from the board's ••• → Copy data source ID.");
      raw.notion = { ...raw.notion, dataSourceId };
      writeFileSync(configPath, `${JSON.stringify(raw, null, 2)}\n`);
      console.log(`Created the Tasks board ("${"url" in db ? db.url : dataSourceId}") and saved its id in the config.`);
    } else {
      console.log("To create the Notion board: nightshift setup --notion-page <link to a page shared with your integration>");
    }
  } else if (kind === "github") {
    for (const app of raw.apps ?? []) {
      if (app.githubRepo?.startsWith("your-github-user/")) continue;
      await ensureStatusLabels(app.githubRepo);
      console.log(`Created the nightshift:* labels in ${app.githubRepo}`);
    }
    console.log("Label an issue nightshift:ready to hand it to nightshift.");
  } else {
    const rel = raw.source?.path ?? "tasks.md";
    for (const app of raw.apps ?? []) {
      const repoPath = expandHome(app.repoPath);
      if (!existsSync(repoPath)) {
        console.log(`Skipped ${app.name}: ${repoPath} does not exist (edit apps in ${configPath}).`);
        continue;
      }
      const file = isAbsolute(rel) ? expandHome(rel) : join(repoPath, rel);
      if (!existsSync(file)) {
        mkdirSync(dirname(file), { recursive: true });
        writeFileSync(file, TASKS_MD_TEMPLATE);
        console.log(`Wrote ${file}`);
      } else console.log(`Tasks file already exists: ${file}`);
    }
  }

  console.log("Then: nightshift install (schedule + dashboard), and nightshift doctor.");
}

export const setupCommand: Command = {
  name: "setup",
  args: "[--source notion|github|markdown] [--notion-page <link>]",
  summary: "First-time setup: config, .env, and the task source (Notion board, GitHub labels, or tasks.md)",
  flags: [{ name: "source", value: true }, { name: "notion-page", value: true }],
  run: setup,
};
