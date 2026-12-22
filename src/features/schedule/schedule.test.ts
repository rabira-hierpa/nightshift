import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { nodeFromCrontab, renderCronBlock, spliceCrontab } from "./cron.js";
import { isNpxCache, jobPath, packageRoot, stableNodePath, type JobSpec } from "./job.js";
import { renderPlist } from "./launchd.js";
import { nodeFromService, renderUnits } from "./systemd.js";
import { nodeFromLauncher, renderLauncher } from "./windows.js";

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

describe("schedule", () => {
  it("builds the job PATH from this terminal and the tools' folders", () => {
    const tmp = mkdtempSync(join(tmpdir(), "ns-path-"));
    const p = jobPath(["sh"], `relative:${tmp}:${tmp}:/does/not/exist:/bin`).split(":");
    expect(p[0]).toBe(tmp);
    expect(p.filter((d) => d === tmp)).toHaveLength(1);
    expect(p).not.toContain("relative");
    expect(p).not.toContain("/does/not/exist");
    expect(p).toContain("/usr/bin");
  });

  it("isNpxCache detects the npx cache path", () => {
    expect(isNpxCache("/u/.npm/_npx/abc/node_modules/x")).toBe(true);
    expect(isNpxCache("C:\\a\\_npx\\b")).toBe(true);
    expect(isNpxCache("/usr/local/lib/node_modules/x")).toBe(false);
  });

  it("renders valid launchd plists", () => {
    const runTpl = readFileSync(join(packageRoot(), "templates", "launchd", "run.plist.template"), "utf8");
    const dashTpl = readFileSync(join(packageRoot(), "templates", "launchd", "dashboard.plist.template"), "utf8");
    const out = renderPlist(runTpl, { ...job, path: "/a&b:/bin" });
    expect(out).not.toMatch(/__[A-Z]+__/);
    expect(out).toContain("<string>/a&amp;b:/bin</string>");
    expect(out).toContain("<integer>900</integer>");
    expect(renderPlist(dashTpl, job)).not.toMatch(/__[A-Z]+__/);
  });

  it("renders systemd units with escaped values", () => {
    const u = renderUnits(job);
    expect(u.service).toContain('ExecStart="/usr/bin/node" "/opt/night shift/dist/cli.js" run');
    expect(u.service).toContain('Environment="PATH=/usr/bin:/bin:/home/me/100%%/bin"');
    expect(u.timer).toContain("OnUnitActiveSec=900s");
    expect(u.dashboard).toContain("dashboard --port 4777");
    expect(renderUnits({ ...job, dashboardPort: undefined }).dashboard).toBeUndefined();
  });

  it("renders and replaces its own crontab block only", () => {
    const block = renderCronBlock(job);
    expect(block).toMatch(/^# >>> nightshift dev\.nightshift\.run >>>\n\*\/15 \* \* \* \* cd '\/opt\/night shift' &&/);
    expect(block).toContain("100\\%");
    expect(block).toContain("@reboot");
    const mine = "MAILTO=me\n0 1 * * * backup\n";
    const added = spliceCrontab(mine, job.label, block);
    expect(added.startsWith(mine)).toBe(true);
    expect(spliceCrontab(spliceCrontab(added, job.label, block), job.label, undefined)).toBe(mine);
  });

  it("renders a Windows launcher", () => {
    const vbs = renderLauncher({ ...job, node: "C:\\node\\node.exe", cli: "C:\\ns\\dist\\cli.js", path: 'C:\\a;C:\\"b"' }, ["run"], "C:\\logs\\out.log");
    expect(vbs).toContain('env("PATH") = "C:\\a;C:\\""b"""');
    expect(vbs).toContain('sh.Run "cmd /d /c """"C:\\node\\node.exe"" ""C:\\ns\\dist\\cli.js"" run >> ""C:\\logs\\out.log"" 2>&1""", 0, True');
  });
});

describe("stableNodePath", () => {
  it("maps a Homebrew Cellar node@22 path to the opt link", () => {
    expect(
      stableNodePath("/opt/homebrew/Cellar/node@22/22.23.4/bin/node", {
        exists: () => true,
        realpath: () => "/opt/homebrew/Cellar/node@22/22.23.4/bin/node",
      }),
    ).toBe("/opt/homebrew/opt/node@22/bin/node");
  });

  it("maps the unversioned node formula to its opt link", () => {
    expect(
      stableNodePath("/usr/local/Cellar/node/23.1.0/bin/node", {
        exists: () => true,
        realpath: () => "/usr/local/Cellar/node/23.1.0/bin/node",
      }),
    ).toBe("/usr/local/opt/node/bin/node");
  });

  it("leaves a Cellar path unchanged when the opt link is missing", () => {
    const cellar = "/opt/homebrew/Cellar/node@22/22.23.4/bin/node";
    expect(stableNodePath(cellar, { exists: () => false, realpath: () => cellar })).toBe(cellar);
  });

  it("leaves a Cellar path unchanged when the opt link resolves to a different major", () => {
    const cellar = "/opt/homebrew/Cellar/node@22/22.23.4/bin/node";
    expect(
      stableNodePath(cellar, {
        exists: () => true,
        realpath: () => "/opt/homebrew/Cellar/node@22/23.0.0/bin/node",
      }),
    ).toBe(cellar);
  });

  it("leaves nvm and system node paths unchanged", () => {
    expect(stableNodePath("/Users/me/.nvm/versions/node/v22.3.0/bin/node")).toBe("/Users/me/.nvm/versions/node/v22.3.0/bin/node");
    expect(stableNodePath("/usr/bin/node")).toBe("/usr/bin/node");
  });
});

describe("job node round trips", () => {
  it("reads the node path back from systemd, cron, and Windows launchers", () => {
    expect(nodeFromService(renderUnits(job).service)).toBe(job.node);
    expect(nodeFromCrontab(renderCronBlock(job), job.label)).toBe(job.node);
    expect(nodeFromLauncher(renderLauncher({ ...job, node: "C:\\Program Files\\nodejs\\node.exe" }, ["run"], "C:\\log.txt"))).toBe(
      "C:\\Program Files\\nodejs\\node.exe",
    );
    expect(nodeFromCrontab("", "x")).toBeUndefined();
  });
});
