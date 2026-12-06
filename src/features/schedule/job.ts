/**
 * What gets scheduled, independent of the OS: one `nightshift run` every N seconds, plus an
 * always-on dashboard. Each OS backend (launchd, systemd, cron, Windows Task Scheduler) turns
 * a JobSpec into its own files and commands.
 */
import { existsSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, dirname, isAbsolute, join, resolve } from "node:path";
import { findOnPath } from "../../shared/proc.js";
import { packageRoot } from "../../shared/config.js";

export { packageRoot } from "../../shared/config.js";

export interface JobSpec {
  label: string;
  /** Absolute path of the node binary that runs nightshift. */
  node: string;
  /** Absolute path of dist/cli.js. */
  cli: string;
  /** The nightshift folder (working directory). */
  dir: string;
  configPath: string;
  /** PATH for the jobs: what this terminal sees, so agents, git hooks and checks find the same tools. */
  path: string;
  home: string;
  intervalSeconds: number;
  /** Omit to skip the dashboard. */
  dashboardPort?: number;
  logDir: string;
}

export interface ScheduleStatus {
  installed: boolean;
  detail: string;
  /** The PATH the run job uses, when the backend records one. */
  jobPath?: string;
}

export interface Scheduler {
  name: string;
  install(job: JobSpec): Promise<string[]>;
  uninstall(label: string, logDir: string): Promise<void>;
  status(label: string): Promise<ScheduleStatus>;
}

/** True when the path is under npm's npx cache (cleared at any time). */
export const isNpxCache = (p: string): boolean => /[\\/]_npx[\\/]/.test(p);

const packageName = (): string => (JSON.parse(readFileSync(join(packageRoot(), "package.json"), "utf8")) as { name: string }).name;

const POSIX_DEFAULTS = ["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin", "/usr/sbin", "/sbin"];

/**
 * This terminal's PATH, plus the folders of the given programs, plus the system defaults: absolute
 * folders that exist, without repeats. Schedulers start jobs with a bare PATH, and shells skip the
 * rc files where tools like nvm, bun or the agent CLIs usually get added.
 */
export function jobPath(programs: string[], terminalPath = process.env.PATH ?? ""): string {
  const dirs = terminalPath.split(delimiter);
  for (const p of programs) {
    const found = findOnPath(p, terminalPath);
    if (found) dirs.push(dirname(found));
  }
  if (process.platform !== "win32") dirs.push(...POSIX_DEFAULTS);
  const seen = new Set<string>();
  return dirs
    .filter((d) => {
      if (!d || !isAbsolute(d) || seen.has(d)) return false;
      seen.add(d);
      try {
        return statSync(d).isDirectory();
      } catch {
        return false;
      }
    })
    .join(delimiter);
}

export function defaultJob(opts: { label: string; configPath: string; logDir: string; intervalSeconds: number; dashboardPort?: number; programs: string[] }): JobSpec {
  const dir = packageRoot();
  if (isNpxCache(dir)) {
    throw new Error(
      "nightshift is running from the npx cache, which npm can clear at any time. Install it first: npm install -g " +
        packageName() +
        ", then run: nightshift install",
    );
  }
  const cli = resolve(dir, "dist", "cli.js");
  if (!existsSync(cli)) throw new Error(`${cli} is missing: run \`npm run build\` first.`);
  return {
    label: opts.label,
    node: process.execPath,
    cli,
    dir,
    configPath: resolve(opts.configPath),
    path: jobPath(opts.programs),
    home: homedir(),
    intervalSeconds: opts.intervalSeconds,
    dashboardPort: opts.dashboardPort,
    logDir: opts.logDir,
  };
}
