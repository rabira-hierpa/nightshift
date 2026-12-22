/** macOS: LaunchAgents in ~/Library/LaunchAgents, rendered from templates/launchd/*.plist.template. */
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { run } from "../../shared/proc.js";
import { dashboardLabel, LEGACY_LABELS } from "./names.js";
import { packageRoot, type JobSpec, type Scheduler } from "./job.js";

const agentsDir = (home: string): string => join(home, "Library", "LaunchAgents");
export const plistPath = (home: string, label: string): string => join(agentsDir(home), `${label}.plist`);
const domain = (): string => `gui/${process.getuid?.() ?? 0}`;

const xml = (s: string): string => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** Fills a plist template. Values are XML-escaped. Pure, so it is unit-tested. */
export function renderPlist(template: string, job: JobSpec): string {
  const values: Record<string, string> = {
    __LABEL__: job.label,
    __NODE__: job.node,
    __CLI__: job.cli,
    __DIR__: job.dir,
    __CONFIG__: job.configPath,
    __PATH__: job.path,
    __HOME__: job.home,
    __INTERVAL__: String(job.intervalSeconds),
    __PORT__: String(job.dashboardPort ?? 4777),
    __LOGDIR__: job.logDir,
  };
  return template.replace(/__[A-Z]+__/g, (k) => (k in values ? xml(values[k]!) : k));
}

async function bootout(label: string): Promise<void> {
  await run("launchctl", ["bootout", `${domain()}/${label}`], { cwd: "/" }).catch(() => undefined);
  // bootout returns before the job is gone; bootstrapping too soon fails with error 5.
  for (let i = 0; i < 20; i++) {
    const r = await run("launchctl", ["print", `${domain()}/${label}`], { cwd: "/" });
    if (r.code !== 0) return;
    await new Promise((res) => setTimeout(res, 500));
  }
}

async function load(file: string, label: string): Promise<void> {
  const lint = await run("plutil", ["-lint", file], { cwd: "/" });
  if (lint.code !== 0) throw new Error(`Invalid plist ${file}: ${lint.stdout}${lint.stderr}`);
  await bootout(label);
  const r = await run("launchctl", ["bootstrap", domain(), file], { cwd: "/" });
  if (r.code !== 0) throw new Error(`launchctl bootstrap ${label} failed: ${r.stderr.trim() || r.stdout.trim()}`);
}

export const launchd: Scheduler = {
  name: "launchd",
  async install(job) {
    const dir = agentsDir(job.home);
    mkdirSync(dir, { recursive: true });
    mkdirSync(job.logDir, { recursive: true });
    for (const old of LEGACY_LABELS.filter((l) => l !== job.label)) {
      await bootout(old);
      rmSync(plistPath(job.home, old), { force: true });
    }
    const tpl = (name: string): string => readFileSync(join(packageRoot(), "templates", "launchd", name), "utf8");
    const runFile = plistPath(job.home, job.label);
    writeFileSync(runFile, renderPlist(tpl("run.plist.template"), job));
    await load(runFile, job.label);
    const out = [`Scheduled with launchd: ${job.label}, every ${job.intervalSeconds}s and at login.`];
    const dash = dashboardLabel(job.label);
    if (job.dashboardPort) {
      const dashFile = plistPath(job.home, dash);
      writeFileSync(dashFile, renderPlist(tpl("dashboard.plist.template"), job));
      await load(dashFile, dash);
      out.push(`Dashboard: http://127.0.0.1:${job.dashboardPort}`);
    } else {
      await bootout(dash);
      rmSync(plistPath(job.home, dash), { force: true });
    }
    return out;
  },
  async uninstall(label) {
    const home = homedir();
    for (const l of [label, dashboardLabel(label), ...LEGACY_LABELS]) {
      await bootout(l);
      rmSync(plistPath(home, l), { force: true });
    }
  },
  async status(label) {
    const r = await run("launchctl", ["print", `${domain()}/${label}`], { cwd: "/" });
    const file = plistPath(homedir(), label);
    let jobPath: string | undefined;
    let jobNode: string | undefined;
    if (existsSync(file)) {
      const p = await run("plutil", ["-extract", "EnvironmentVariables.PATH", "raw", file], { cwd: "/" });
      if (p.code === 0) jobPath = p.stdout.trim();
      const n = await run("plutil", ["-extract", "ProgramArguments.0", "raw", file], { cwd: "/" });
      if (n.code === 0) jobNode = n.stdout.trim();
    }
    return { installed: r.code === 0, detail: r.code === 0 ? `launchd job ${label} loaded` : "not loaded: run `nightshift install`", jobPath, jobNode };
  },
};
