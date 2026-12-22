/** Linux and other Unixes without a user systemd: a block of crontab lines between markers. */
import { mkdirSync, openSync } from "node:fs";
import spawn from "cross-spawn";
import { run } from "../../shared/proc.js";
import type { JobSpec, Scheduler } from "./job.js";

const begin = (label: string): string => `# >>> nightshift ${label} >>>`;
const end = (label: string): string => `# <<< nightshift ${label} <<<`;

/** Single-quotes for /bin/sh. */
const sh = (s: string): string => `'${s.replace(/'/g, `'\\''`)}'`;
/** cron treats % as a newline. */
const cronSafe = (s: string): string => s.replace(/%/g, "\\%");

/** The node binary recorded in this label's crontab block, or undefined if the block is absent. */
export function nodeFromCrontab(tab: string, label: string): string | undefined {
  const start = tab.indexOf(begin(label));
  if (start < 0) return undefined;
  const stop = tab.indexOf(end(label), start);
  const block = stop < 0 ? tab.slice(start) : tab.slice(start, stop);
  const m = /NIGHTSHIFT_LABEL='[^']*' '((?:[^']|'\\'')*)'/.exec(block);
  if (!m) return undefined;
  return m[1]!.replace(/'\\''/g, "'").replace(/\\%/g, "%");
}

/** The crontab block for a job. Pure, so it is unit-tested. */
export function renderCronBlock(job: JobSpec): string {
  const minutes = Math.max(1, Math.round(job.intervalSeconds / 60));
  const schedule = minutes >= 60 ? `0 */${Math.min(23, Math.round(minutes / 60))} * * *` : `*/${minutes} * * * *`;
  const env = `PATH=${sh(job.path)} HOME=${sh(job.home)} NIGHTSHIFT_CONFIG=${sh(job.configPath)} NIGHTSHIFT_LABEL=${sh(job.label)}`;
  const cd = `cd ${sh(job.dir)} &&`;
  const lines = [begin(job.label), `${schedule} ${cronSafe(`${cd} ${env} ${sh(job.node)} ${sh(job.cli)} run >> ${sh(`${job.logDir}/cron.out.log`)} 2>&1`)}`];
  if (job.dashboardPort) lines.push(`@reboot ${cronSafe(`${cd} ${env} ${sh(job.node)} ${sh(job.cli)} dashboard --port ${job.dashboardPort} >> ${sh(`${job.logDir}/dashboard.out.log`)} 2>&1`)}`);
  lines.push(end(job.label));
  return lines.join("\n");
}

/** Replaces (or removes, with block undefined) this label's block, keeping everything else. */
export function spliceCrontab(current: string, label: string, block: string | undefined): string {
  const out: string[] = [];
  let skipping = false;
  for (const line of current.split("\n")) {
    if (line === begin(label)) skipping = true;
    else if (line === end(label)) skipping = false;
    else if (!skipping) out.push(line);
  }
  while (out.length && out[out.length - 1] === "") out.pop();
  if (block) out.push(block);
  return out.length ? `${out.join("\n")}\n` : "";
}

async function readCrontab(): Promise<string> {
  const r = await run("crontab", ["-l"], { cwd: "/" });
  return r.code === 0 ? r.stdout : ""; // exit 1: no crontab yet
}

async function writeCrontab(text: string): Promise<void> {
  const r = await run("crontab", ["-"], { cwd: "/", input: text });
  if (r.code !== 0) throw new Error(`crontab failed: ${r.stderr.trim()}`);
}

export const cron: Scheduler = {
  name: "cron",
  async install(job) {
    mkdirSync(job.logDir, { recursive: true });
    await writeCrontab(spliceCrontab(await readCrontab(), job.label, renderCronBlock(job)));
    const out = [`Scheduled with cron: ${job.label}, every ${Math.max(1, Math.round(job.intervalSeconds / 60))} min.`];
    if (job.dashboardPort) {
      // @reboot covers the next boot; start it now too.
      const log = openSync(`${job.logDir}/dashboard.out.log`, "a");
      const child = spawn(job.node, [job.cli, "dashboard", "--port", String(job.dashboardPort)], {
        cwd: job.dir,
        env: { ...process.env, PATH: job.path, NIGHTSHIFT_CONFIG: job.configPath, NIGHTSHIFT_LABEL: job.label },
        detached: true,
        stdio: ["ignore", log, log],
      });
      child.unref();
      out.push(`Dashboard: http://127.0.0.1:${job.dashboardPort} (if one was already running on that port, this one exits)`);
    }
    return out;
  },
  async uninstall(label) {
    await writeCrontab(spliceCrontab(await readCrontab(), label, undefined));
  },
  async status(label) {
    const tab = await readCrontab().catch(() => "");
    const installed = tab.includes(begin(label));
    const m = /PATH='([^']*)'/.exec(tab.slice(tab.indexOf(begin(label))));
    return { installed, detail: installed ? `cron entry ${label}` : "no cron entry: run `nightshift install`", jobPath: installed ? m?.[1] : undefined, jobNode: installed ? nodeFromCrontab(tab, label) : undefined };
  },
};
