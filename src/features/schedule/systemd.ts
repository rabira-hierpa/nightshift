/** Linux: systemd user units (a timer for runs, a service for the dashboard). */
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { run } from "../../shared/proc.js";
import { dashboardLabel } from "./names.js";
import type { JobSpec, Scheduler } from "./job.js";

const unitDir = (home: string): string => join(process.env.XDG_CONFIG_HOME || join(home, ".config"), "systemd", "user");

/** systemd expands % specifiers and splits on spaces: escape and quote every value. */
const q = (s: string): string => `"${s.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/%/g, "%%")}"`;

/** The node binary recorded in a unit's ExecStart, or undefined if the line is missing. */
export function nodeFromService(service: string): string | undefined {
  const m = /^ExecStart="((?:[^"\\]|\\.)*)"/m.exec(service);
  if (!m) return undefined;
  return m[1]!.replace(/\\(.)/g, "$1").replace(/%%/g, "%");
}

export interface Units {
  service: string;
  timer: string;
  dashboard?: string;
}

/** The unit files for a job. Pure, so it is unit-tested. */
export function renderUnits(job: JobSpec): Units {
  const env = [`Environment=${q(`PATH=${job.path}`)}`, `Environment=${q(`HOME=${job.home}`)}`, `Environment=${q(`NIGHTSHIFT_CONFIG=${job.configPath}`)}`, `Environment=${q(`NIGHTSHIFT_LABEL=${job.label}`)}`];
  const service = [
    "[Unit]",
    "Description=nightshift: one scheduler tick",
    "",
    "[Service]",
    "Type=oneshot",
    `WorkingDirectory=${q(job.dir)}`,
    ...env,
    `ExecStart=${q(job.node)} ${q(job.cli)} run`,
    `StandardOutput=append:${job.logDir}/systemd.out.log`,
    `StandardError=append:${job.logDir}/systemd.err.log`,
    "",
  ].join("\n");
  const timer = [
    "[Unit]",
    "Description=nightshift: check the board regularly",
    "",
    "[Timer]",
    "OnBootSec=2min",
    `OnUnitActiveSec=${job.intervalSeconds}s`,
    "Persistent=true",
    "",
    "[Install]",
    "WantedBy=timers.target",
    "",
  ].join("\n");
  const dashboard = job.dashboardPort
    ? [
        "[Unit]",
        "Description=nightshift dashboard",
        "",
        "[Service]",
        `WorkingDirectory=${q(job.dir)}`,
        ...env,
        `ExecStart=${q(job.node)} ${q(job.cli)} dashboard --port ${job.dashboardPort}`,
        "Restart=always",
        "RestartSec=5",
        `StandardOutput=append:${job.logDir}/dashboard.out.log`,
        `StandardError=append:${job.logDir}/dashboard.err.log`,
        "",
        "[Install]",
        "WantedBy=default.target",
        "",
      ].join("\n")
    : undefined;
  return { service, timer, dashboard };
}

const ctl = (...args: string[]) => run("systemctl", ["--user", ...args], { cwd: "/" });

async function must(args: string[]): Promise<void> {
  const r = await ctl(...args);
  if (r.code !== 0) throw new Error(`systemctl --user ${args.join(" ")} failed: ${r.stderr.trim() || r.stdout.trim()}`);
}

/** Usable when a user systemd instance answers (not in most containers or WSL1). */
export async function systemdAvailable(): Promise<boolean> {
  try {
    const r = await ctl("show-environment");
    return r.code === 0;
  } catch {
    return false;
  }
}

export const systemd: Scheduler = {
  name: "systemd",
  async install(job) {
    const dir = unitDir(job.home);
    mkdirSync(dir, { recursive: true });
    mkdirSync(job.logDir, { recursive: true });
    const u = renderUnits(job);
    writeFileSync(join(dir, `${job.label}.service`), u.service);
    writeFileSync(join(dir, `${job.label}.timer`), u.timer);
    const dash = dashboardLabel(job.label);
    if (u.dashboard) writeFileSync(join(dir, `${dash}.service`), u.dashboard);
    await must(["daemon-reload"]);
    await must(["enable", "--now", `${job.label}.timer`]);
    const out = [`Scheduled with systemd: ${job.label}.timer, every ${job.intervalSeconds}s.`];
    if (u.dashboard) {
      await must(["enable", "--now", `${dash}.service`]);
      await must(["restart", `${dash}.service`]);
      out.push(`Dashboard: http://127.0.0.1:${job.dashboardPort}`);
    } else {
      await ctl("disable", "--now", `${dash}.service`);
      rmSync(join(dir, `${dash}.service`), { force: true });
      await ctl("daemon-reload");
    }
    // User units stop at logout unless lingering is on. Enabling it is the user's call.
    const linger = await run("loginctl", ["show-user", process.env.USER ?? "", "--property=Linger"], { cwd: "/" }).catch(() => undefined);
    if (linger && !/Linger=yes/.test(linger.stdout)) out.push("To keep running while you're logged out: loginctl enable-linger $USER");
    return out;
  },
  async uninstall(label) {
    const dir = unitDir(homedir());
    const dash = dashboardLabel(label);
    await ctl("disable", "--now", `${label}.timer`).catch(() => undefined);
    await ctl("disable", "--now", `${dash}.service`).catch(() => undefined);
    for (const f of [`${label}.service`, `${label}.timer`, `${dash}.service`]) rmSync(join(dir, f), { force: true });
    await ctl("daemon-reload").catch(() => undefined);
  },
  async status(label) {
    const file = join(unitDir(homedir()), `${label}.timer`);
    if (!existsSync(file)) return { installed: false, detail: "no systemd timer: run `nightshift install`" };
    const serviceFile = join(unitDir(homedir()), `${label}.service`);
    const jobNode = existsSync(serviceFile) ? nodeFromService(readFileSync(serviceFile, "utf8")) : undefined;
    const r = await ctl("is-active", `${label}.timer`);
    const active = r.stdout.trim() === "active";
    return { installed: active, detail: active ? `systemd timer ${label}.timer active` : `systemd timer ${label}.timer is ${r.stdout.trim() || "inactive"}`, jobNode };
  },
};
