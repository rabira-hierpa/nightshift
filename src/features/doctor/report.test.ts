import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { doctorReport } from "./doctor.command.js";
import type { Check } from "./checklist.js";
import { buildReport, redactText, stallLine, type ReportInput } from "./report.js";

const planted = {
  secret: "secret_PLANTEDabcdef123456",
  ghp: "ghp_PLANTED1234567890",
  account: "alice-secret",
  home: "/home/alice",
  repo: "acme",
  privateRepo: "private-repo",
  app: "App",
  taskTitle: "Ship the planted login rewrite",
};

const plantedInput = (): ReportInput => ({
  version: "0.2.0",
  os: "linux 6.1 (x64)",
  node: "22.11.0",
  agentVersions: [{ label: "Claude Code", version: "2.1.0" }],
  appNames: [planted.app],
  env: { found: true, keys: [{ key: "NOTION_TOKEN", set: true }] },
  secrets: [planted.secret],
  home: planted.home,
  checks: [
    { name: "node >= 22", ok: true, detail: "22.11.0" },
    { name: "config", ok: true, detail: `${planted.home}/.nightshift/nightshift.config.json` },
    {
      name: `repo ${planted.app}`,
      ok: true,
      detail: `${planted.home}/code/${planted.privateRepo} → https://${planted.ghp}@github.com/${planted.repo}/${planted.privateRepo}`,
    },
    {
      name: `git reaches ${planted.app} origin`,
      ok: false,
      detail: `https://x-access-token:${planted.ghp}@github.com/${planted.repo}/${planted.privateRepo}.git`,
    },
    {
      name: "gh signed in",
      ok: true,
      detail: `✓ Logged in to github.com account ${planted.account} (keyring)`,
    },
    { name: "unknown extra", ok: false, detail: planted.taskTitle },
  ],
});

describe("redactText", () => {
  it("masks URL credentials, token shapes and the home dir, and truncates to 200 chars", () => {
    const home = "/home/alice";
    const raw =
      "see https://user:pass@github.com/o/r and ghp_PLANTED1234567890 and github_pat_PLANTED1234567890 and secret_PLANTEDabcdef123456 and ntn_PLANTEDabcdef12 and sk-PLANTEDabcdef12 at /home/alice/code";
    const out = redactText(raw, { home, secrets: [] });
    expect(out).not.toContain("user:pass");
    expect(out).toContain("https://***@github.com/o/r");
    expect(out).not.toContain("ghp_PLANTED1234567890");
    expect(out).not.toContain("github_pat_PLANTED1234567890");
    expect(out).not.toContain("secret_PLANTEDabcdef123456");
    expect(out).not.toContain("ntn_PLANTEDabcdef12");
    expect(out).not.toContain("sk-PLANTEDabcdef12");
    expect(out).toContain("~/code");
    expect(out).not.toContain("/home/alice");

    const long = "x".repeat(250);
    expect(redactText(long, { home: "", secrets: [] }).length).toBe(200);
  });
});

describe("buildReport", () => {
  it("never prints planted secrets, paths, repo or app names, or task titles", () => {
    const out = buildReport(plantedInput());
    for (const needle of [
      "secret_PLANTED",
      "ghp_PLANTED",
      "x-access-token",
      "alice-secret",
      "/home/alice",
      "acme",
      "private-repo",
      planted.app,
      planted.taskTitle,
    ]) {
      expect(out, needle).not.toContain(needle);
    }
    expect(out).toContain("NOTION_TOKEN set");
    expect(out).toContain("apps: 1");
    expect(out).toContain("repo (app 1)");
    expect(out).toContain("gh signed in: signed in");
  });

  it("anonymises app checks even when the app name collides with a generic suffix", () => {
    const jobApp = "Nightly job";
    const signedApp = "prod signed in";
    const out = buildReport({
      ...plantedInput(),
      appNames: [jobApp, signedApp],
      checks: [
        {
          name: `repo ${jobApp}`,
          ok: true,
          detail: `${planted.home}/code/${planted.privateRepo} → https://${planted.ghp}@github.com/${planted.repo}/${planted.privateRepo}`,
        },
        {
          name: `repo ${signedApp}`,
          ok: true,
          detail: `${planted.home}/code/${planted.privateRepo} → https://github.com/${planted.repo}/${planted.privateRepo}`,
        },
      ],
    });
    expect(out).toContain("repo (app 1)");
    expect(out).toContain("repo (app 2)");
    expect(out).not.toContain(jobApp);
    expect(out).not.toContain(signedApp);
    expect(out).not.toContain(planted.home);
    expect(out).not.toContain(planted.privateRepo);
    expect(out).not.toContain(planted.ghp);
    expect(out).not.toContain(planted.repo);
  });

  it("still prints version, os, node and a redacted config error when configError is set", () => {
    const out = buildReport({
      ...plantedInput(),
      configError: "No config at /home/alice/.nightshift/nightshift.config.json",
    });
    expect(out).toContain("nightshift: 0.2.0");
    expect(out).toContain("os: linux 6.1 (x64)");
    expect(out).toContain("node: 22.11.0");
    expect(out).toMatch(/config error:.*~\//);
    expect(out).not.toContain("/home/alice");
  });
});

describe("doctorReport", () => {
  it("prints a report when collect throws", async () => {
    const dir = mkdtempSync(join(tmpdir(), "ns-report-"));
    const out = await doctorReport({
      collect: async () => {
        throw new Error("boom /home/alice/x");
      },
      configPath: join(dir, "missing.json"),
      home: "/home/alice",
    });
    expect(out).toContain("✘ doctor: boom ~/x");
    expect(out).toContain("nightshift:");
  });

  it("prints a report when the .env path cannot be read", async () => {
    const dir = mkdtempSync(join(tmpdir(), "ns-report-env-"));
    mkdirSync(join(dir, ".env"));
    const out = await doctorReport({
      collect: async () => [{ name: "node >= 22", ok: true, detail: "22.11.0" }],
      configPath: join(dir, "missing.json"),
      home: "/home/alice",
    });
    expect(out).toContain("nightshift:");
    expect(out).toContain(".env:");
    expect(out).toContain("node >= 22");
  });
});

describe("stallLine", () => {
  it("returns the stall line when a check fails, and undefined when every check is ok or info", () => {
    const fail: Check[] = [{ name: "config", ok: false, detail: "missing" }];
    const line = stallLine(fail);
    expect(line).toBeDefined();
    expect(line).toContain("nightshift doctor --report");
    expect(line).toContain("setup_stalled.yml");

    expect(stallLine([{ name: "node >= 22", ok: true, detail: "22" }])).toBeUndefined();
    expect(
      stallLine([
        { name: "node >= 22", ok: true, detail: "22" },
        { name: "agent Cursor", ok: false, detail: "turned off", info: true },
      ]),
    ).toBeUndefined();
  });
});
