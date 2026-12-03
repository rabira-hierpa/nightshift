import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { renderCronBlock, spliceCrontab } from "./cron.js";
import { jobPath, packageRoot, type JobSpec } from "./job.js";
import { renderPlist } from "./launchd.js";
import { renderUnits } from "./systemd.js";
import { renderLauncher } from "./windows.js";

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

  it("renders valid launchd plists", () => {
    const tpl = readFileSync(join(packageRoot(), "launchd", "run.plist.template"), "utf8");
    const out = renderPlist(tpl, { ...job, path: "/a&b:/bin" });
    expect(out).not.toMatch(/__[A-Z]+__/);
    expect(out).toContain("<string>/a&amp;b:/bin</string>");
    expect(out).toContain("<integer>900</integer>");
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
