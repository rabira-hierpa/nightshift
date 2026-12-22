/**
 * Windows: Task Scheduler. Each task runs a small .vbs launcher through wscript.exe, which sets
 * the environment and starts node without flashing a console window.
 */
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { run } from "../../shared/proc.js";
import { dashboardLabel } from "./names.js";
import type { JobSpec, Scheduler } from "./job.js";

const taskName = (label: string): string => `nightshift\\${label}`;
const launcherDir = (): string => join(homedir(), ".nightshift", "launchers");

/** A VBScript string literal. */
const vbs = (s: string): string => `"${s.replace(/"/g, '""')}"`;

/** The node binary recorded in a launcher, or undefined if the cmd line is missing. */
export function nodeFromLauncher(vbsText: string): string | undefined {
  const m = /cmd \/d \/c """"(.*?)""/.exec(vbsText);
  return m?.[1]?.replace(/""/g, '"');
}

/** The launcher script for one job. Pure, so it is unit-tested. */
export function renderLauncher(job: JobSpec, args: string[], logFile: string): string {
  const cmd = `cmd /d /c ""${job.node}" "${job.cli}" ${args.join(" ")} >> "${logFile}" 2>&1"`;
  return [
    "' Written by `nightshift install`. Starts nightshift without a console window.",
    'Set sh = CreateObject("WScript.Shell")',
    'Set env = sh.Environment("Process")',
    `env("PATH") = ${vbs(job.path)}`,
    `env("NIGHTSHIFT_CONFIG") = ${vbs(job.configPath)}`,
    `env("NIGHTSHIFT_LABEL") = ${vbs(job.label)}`,
    `sh.CurrentDirectory = ${vbs(job.dir)}`,
    `sh.Run ${vbs(cmd)}, 0, True`,
    "",
  ].join("\r\n");
}

async function schtasks(args: string[]): Promise<{ code: number | null; out: string }> {
  const r = await run("schtasks", args, { cwd: homedir() });
  return { code: r.code, out: `${r.stdout}${r.stderr}`.trim() };
}

async function create(name: string, launcher: string, schedule: string[]): Promise<void> {
  const r = await schtasks(["/Create", "/F", "/TN", name, "/TR", `wscript.exe //B //Nologo "${launcher}"`, ...schedule]);
  if (r.code !== 0) throw new Error(`schtasks /Create ${name} failed: ${r.out}`);
}

export const windows: Scheduler = {
  name: "Task Scheduler",
  async install(job) {
    const dir = launcherDir();
    mkdirSync(dir, { recursive: true });
    mkdirSync(job.logDir, { recursive: true });
    const runVbs = join(dir, `${job.label}.vbs`);
    writeFileSync(runVbs, renderLauncher(job, ["run"], join(job.logDir, "task.out.log")));
    const minutes = Math.max(1, Math.round(job.intervalSeconds / 60));
    await create(taskName(job.label), runVbs, ["/SC", "MINUTE", "/MO", String(minutes)]);
    const out = [`Scheduled with Task Scheduler: ${taskName(job.label)}, every ${minutes} min.`];
    const dash = dashboardLabel(job.label);
    if (job.dashboardPort) {
      const dashVbs = join(dir, `${dash}.vbs`);
      writeFileSync(dashVbs, renderLauncher(job, ["dashboard", "--port", String(job.dashboardPort)], join(job.logDir, "dashboard.out.log")));
      await create(taskName(dash), dashVbs, ["/SC", "ONLOGON"]);
      await schtasks(["/Run", "/TN", taskName(dash)]);
      out.push(`Dashboard: http://127.0.0.1:${job.dashboardPort}`);
    } else {
      await schtasks(["/Delete", "/F", "/TN", taskName(dash)]);
    }
    return out;
  },
  async uninstall(label) {
    for (const l of [label, dashboardLabel(label)]) {
      await schtasks(["/End", "/TN", taskName(l)]).catch(() => undefined);
      await schtasks(["/Delete", "/F", "/TN", taskName(l)]).catch(() => undefined);
      rmSync(join(launcherDir(), `${l}.vbs`), { force: true });
    }
  },
  async status(label) {
    const r = await schtasks(["/Query", "/TN", taskName(label)]).catch(() => ({ code: 1, out: "" }));
    const file = join(launcherDir(), `${label}.vbs`);
    const vbsText = existsSync(file) ? readFileSync(file, "utf8") : undefined;
    const m = vbsText ? /env\("PATH"\) = "((?:[^"]|"")*)"/.exec(vbsText) : null;
    return { installed: r.code === 0, detail: r.code === 0 ? `scheduled task ${taskName(label)}` : "no scheduled task: run `nightshift install`", jobPath: m?.[1]?.replace(/""/g, '"'), jobNode: vbsText ? nodeFromLauncher(vbsText) : undefined };
  },
};
