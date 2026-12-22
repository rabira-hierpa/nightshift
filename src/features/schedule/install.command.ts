/** `nightshift install` / `nightshift uninstall`: schedule runs and the dashboard with the OS's own scheduler. */
import { existsSync } from "node:fs";
import { join } from "node:path";
import { flag, type Command } from "../../shared/command.js";
import { defaultConfigPath, parseConfig, readRawConfig } from "../../shared/config.js";
import { findOnPath } from "../../shared/proc.js";
import { defaultJob } from "./job.js";
import { pickScheduler } from "./index.js";
import { SCHEDULE_LABEL } from "./names.js";

const REQUIRED = ["git", "gh"];

function loadConfig(configPath: string) {
  if (!existsSync(configPath)) throw new Error(`${configPath} not found: run \`nightshift setup\` first.`);
  return parseConfig(readRawConfig(configPath));
}

export const installCommand: Command = {
  name: "install",
  args: "[--interval <seconds>] [--port <port>] [--no-dashboard] [--label <label>]",
  summary: "Schedule runs (launchd, systemd/cron or Task Scheduler) and the dashboard",
  flags: [{ name: "interval", value: true }, { name: "port", value: true }, { name: "label", value: true }, { name: "no-dashboard" }],
  async run(argv) {
    const configPath = defaultConfigPath();
    const cfg = loadConfig(configPath);
    const missing = REQUIRED.filter((p) => !findOnPath(p));
    if (missing.length) throw new Error(`Not found on PATH: ${missing.join(", ")}. Install, then run this again.`);
    const agentPrograms = [cfg.agents.claude.enabled && cfg.agents.claude.command, cfg.agents.cursor.enabled && cfg.agents.cursor.command, cfg.agents.codex.enabled && cfg.agents.codex.command].filter((c): c is string => !!c && !!findOnPath(c));
    if (!agentPrograms.length && !cfg.agents.local.enabled) console.warn("Warning: no agent found (claude, cursor-agent, codex) and the local model is off. Runs will wait until one is available; see `nightshift doctor`.");
    const interval = Number(flag(argv, "interval") ?? process.env.NIGHTSHIFT_INTERVAL_SECONDS ?? 900);
    if (!Number.isInteger(interval) || interval < 60) throw new Error("--interval must be a whole number of seconds, 60 or more.");
    const noDashboard = argv.includes("--no-dashboard") || process.env.NIGHTSHIFT_DASHBOARD === "0";
    const port = Number(flag(argv, "port") ?? process.env.NIGHTSHIFT_DASHBOARD_PORT ?? 4777);
    if (!noDashboard && (!Number.isInteger(port) || port < 1 || port > 65535)) throw new Error("--port must be a port number.");
    const job = defaultJob({
      label: flag(argv, "label") ?? SCHEDULE_LABEL,
      configPath,
      logDir: cfg.stateDir,
      intervalSeconds: interval,
      dashboardPort: noDashboard ? undefined : port,
      programs: [...REQUIRED, ...agentPrograms],
    });
    const scheduler = await pickScheduler();
    for (const line of await scheduler.install(job)) console.log(line);
    console.log(`Logs: ${join(cfg.stateDir, "nightshift.log")}`);
    console.log("Next: nightshift doctor");
  },
};

export const uninstallCommand: Command = {
  name: "uninstall",
  args: "[--label <label>]",
  summary: "Remove the schedule and the dashboard (config, state and worktrees stay)",
  flags: [{ name: "label", value: true }],
  async run(argv) {
    const label = flag(argv, "label") ?? SCHEDULE_LABEL;
    const scheduler = await pickScheduler();
    let logDir = "";
    try {
      logDir = loadConfig(defaultConfigPath()).stateDir;
    } catch {
      // no config: nothing else to find
    }
    await scheduler.uninstall(label, logDir);
    console.log(`nightshift unscheduled (${scheduler.name}). Your config, state and worktrees stay.`);
  },
};
