import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { COMMANDS } from "../commands.js";
import { renderCronBlock } from "../features/schedule/cron.js";
import { packageRoot, type JobSpec } from "../features/schedule/job.js";
import { renderPlist } from "../features/schedule/launchd.js";
import { renderUnits } from "../features/schedule/systemd.js";
import { renderLauncher } from "../features/schedule/windows.js";
import { checkArgv, dispatch, usage } from "./command.js";

const recordingIo = () => {
  const outs: string[] = [];
  const errs: string[] = [];
  return { outs, errs, io: { out: (s: string) => outs.push(s), err: (s: string) => errs.push(s) } };
};

const byName = (name: string) => {
  const c = COMMANDS.find((x) => x.name === name);
  if (!c) throw new Error(`missing command ${name}`);
  return c;
};

describe("command argv guard", () => {
  it("lists all 13 commands", () => {
    expect(COMMANDS.length).toBe(13);
  });

  it.each(COMMANDS.map((c) => [c.name, c] as const))("%s --help / -h prints usage and does not run", async (_name, c) => {
    const spy = vi.spyOn(c, "run").mockResolvedValue();
    try {
      for (const flag of ["--help", "-h"] as const) {
        const { outs, io } = recordingIo();
        await expect(dispatch(c, [flag], io)).resolves.toBe(0);
        expect(outs).toContain(usage(c));
        expect(spy).not.toHaveBeenCalled();
      }
    } finally {
      spy.mockRestore();
    }
  });

  it.each(COMMANDS.map((c) => [c.name, c] as const))("%s unknown flag exits 1 and does not run", async (_name, c) => {
    const spy = vi.spyOn(c, "run").mockResolvedValue();
    try {
      const { errs, io } = recordingIo();
      await expect(dispatch(c, ["--definitely-not-a-flag"], io)).resolves.toBe(1);
      expect(errs.some((e) => e.includes(`unknown option --definitely-not-a-flag for ${c.name}`))).toBe(true);
      expect(errs).toContain(usage(c));
      expect(spy).not.toHaveBeenCalled();
    } finally {
      spy.mockRestore();
    }
  });

  it("treats --help / -h anywhere as help, even with unknown flags", () => {
    const run = byName("run");
    expect(checkArgv(run, ["--dry-run", "-h"])).toEqual({ kind: "help" });
    expect(checkArgv(run, ["--bogus", "--help"])).toEqual({ kind: "help" });
  });

  it("lets a value flag consume a following token that looks like a flag or help", () => {
    const add = byName("add");
    expect(checkArgv(add, ["--title", "--x", "--criteria", "c"])).toEqual({ kind: "run" });
    expect(checkArgv(add, ["--title=--x", "--criteria", "c"])).toEqual({ kind: "run" });
    // `-h` is the title, not help, so `--title "--x"` still works
    expect(checkArgv(add, ["--title", "-h", "--criteria", "c"])).toEqual({ kind: "run" });
  });

  it("rejects missing values, boolean =value, extra positionals, and short unknown flags", () => {
    const run = byName("run");
    const status = byName("status");
    const resume = byName("resume");
    expect(checkArgv(run, ["--task"])).toEqual({ kind: "error", message: "option --task for run needs a value" });
    expect(checkArgv(run, ["--dry-run=1"])).toEqual({ kind: "error", message: "option --dry-run for run takes no value" });
    expect(checkArgv(status, ["extra"])).toEqual({ kind: "error", message: "unexpected argument extra for status" });
    expect(checkArgv(resume, ["claude", "extra"])).toEqual({ kind: "error", message: "unexpected argument extra for resume" });
    expect(checkArgv(resume, ["claude"])).toEqual({ kind: "run" });
    expect(checkArgv(run, ["-x"])).toEqual({ kind: "error", message: "unknown option -x for run" });
  });
});

const job: JobSpec = {
  label: "dev.nightshift.run",
  node: "/usr/bin/node",
  cli: "/opt/night shift/dist/cli.js",
  dir: "/opt/night shift",
  configPath: "/opt/night shift/nightshift.config.json",
  path: "/usr/bin:/bin:/home/me/100%/bin",
  home: "/home/me",
  intervalSeconds: 900,
  dashboardPort: 4777,
  logDir: "/home/me/.nightshift",
};

const stringsInProgramArguments = (plist: string): string[] => {
  const block = /<key>ProgramArguments<\/key>\s*<array>([\s\S]*?)<\/array>/.exec(plist)?.[1] ?? "";
  return [...block.matchAll(/<string>([^<]*)<\/string>/g)].map((m) => m[1]!);
};

const afterCli = (line: string, cliMarker: string): string[] => {
  const i = line.indexOf(cliMarker);
  expect(i).toBeGreaterThanOrEqual(0);
  const rest = line.slice(i + cliMarker.length);
  const until = rest.split(">>")[0] ?? "";
  return until.trim().split(/\s+/).filter(Boolean);
};

const execStartArgs = (unit: string): string[] => {
  const line = unit.split("\n").find((l) => l.startsWith("ExecStart="));
  expect(line).toBeDefined();
  return afterCli(line!, `"${job.cli}"`);
};

describe("scheduler arguments pass the guard", () => {
  const expectRun = (argv: string[]) => {
    const [name, ...rest] = argv;
    const cmd = byName(name!);
    expect(checkArgv(cmd, rest)).toEqual({ kind: "run" });
  };

  it("accepts argv extracted from launchd, systemd, cron, Windows, and in-process spawns", () => {
    const runTpl = readFileSync(join(packageRoot(), "templates", "launchd", "run.plist.template"), "utf8");
    const dashTpl = readFileSync(join(packageRoot(), "templates", "launchd", "dashboard.plist.template"), "utf8");
    const launchdRun = stringsInProgramArguments(renderPlist(runTpl, job)).slice(2);
    const launchdDash = stringsInProgramArguments(renderPlist(dashTpl, job)).slice(2);
    expect(launchdRun).toEqual(["run"]);
    expect(launchdDash).toEqual(["dashboard", "--port", "4777"]);

    const units = renderUnits(job);
    const systemdRun = execStartArgs(units.service);
    const systemdDash = execStartArgs(units.dashboard!);
    expect(systemdRun).toEqual(["run"]);
    expect(systemdDash).toEqual(["dashboard", "--port", "4777"]);

    const cron = renderCronBlock(job);
    const cronLines = cron.split("\n").filter((l) => l.includes(`'${job.cli}'`));
    expect(cronLines).toHaveLength(2);
    const cronRun = afterCli(cronLines[0]!, `'${job.cli}'`);
    const cronDash = afterCli(cronLines[1]!, `'${job.cli}'`);
    expect(cronRun).toEqual(["run"]);
    expect(cronDash).toEqual(["dashboard", "--port", "4777"]);

    const winRun = afterCli(renderLauncher(job, ["run"], join(job.logDir, "task.out.log")), `""${job.cli}""`);
    const winDash = afterCli(renderLauncher(job, ["dashboard", "--port", "4777"], join(job.logDir, "dashboard.out.log")), `""${job.cli}""`);
    expect(winRun).toEqual(["run"]);
    expect(winDash).toEqual(["dashboard", "--port", "4777"]);
    // Same argv arrays windows.ts passes to renderLauncher.
    const windowsRunArgs = ["run"];
    const windowsDashArgs = ["dashboard", "--port", String(job.dashboardPort)];
    expect(windowsRunArgs).toEqual(["run"]);
    expect(windowsDashArgs).toEqual(["dashboard", "--port", "4777"]);

    for (const argv of [
      launchdRun,
      launchdDash,
      systemdRun,
      systemdDash,
      cronRun,
      cronDash,
      winRun,
      winDash,
      windowsRunArgs,
      windowsDashArgs,
      ["run", "--task", "page-id-1"],
      ["run"],
      ["dashboard", "--port", "4777"],
    ]) {
      expectRun(argv);
    }
  });
});
