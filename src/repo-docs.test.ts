import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const root = (...parts: string[]) => join(process.cwd(), ...parts);
const pkg = JSON.parse(readFileSync(root("package.json"), "utf8")) as { version: string };
const version = pkg.version;

describe("repo docs", () => {
  it("CHANGELOG has Unreleased and current version headings", () => {
    const changelog = readFileSync(root("CHANGELOG.md"), "utf8");
    expect(changelog).toContain("# Changelog");
    expect(changelog).toContain("## [Unreleased]");
    expect(changelog).toContain(`## [${version}]`);
  });

  it("SECURITY has private reporting and no email", () => {
    const security = readFileSync(root("SECURITY.md"), "utf8");
    expect(security).toContain("## Reporting a vulnerability");
    expect(security).toContain("security/advisories/new");
    expect(security).not.toMatch(/@[a-z0-9-]+\.[a-z]{2,}/i);
  });

  it("CONTRIBUTING lists checks and the dev branch", () => {
    const contributing = readFileSync(root("CONTRIBUTING.md"), "utf8");
    expect(contributing).toContain("npm run typecheck");
    expect(contributing).toContain("npm test");
    expect(contributing).toContain("npm run build");
    expect(contributing).toContain("dev");
  });

  it("issue and PR templates exist with valid front matter", () => {
    const pr = root(".github/pull_request_template.md");
    const bug = root(".github/ISSUE_TEMPLATE/bug_report.md");
    const feature = root(".github/ISSUE_TEMPLATE/feature_request.md");
    const config = root(".github/ISSUE_TEMPLATE/config.yml");
    expect(existsSync(pr)).toBe(true);
    expect(existsSync(bug)).toBe(true);
    expect(existsSync(feature)).toBe(true);
    expect(existsSync(config)).toBe(true);
    expect(readFileSync(bug, "utf8").startsWith("---\nname:")).toBe(true);
    expect(readFileSync(feature, "utf8").startsWith("---\nname:")).toBe(true);
  });

  it("feature request template has Acceptance criteria", () => {
    const feature = readFileSync(root(".github/ISSUE_TEMPLATE/feature_request.md"), "utf8");
    expect(feature).toContain("Acceptance criteria");
  });

  it("setup stalled form and bug template ask for doctor --report", () => {
    const stalled = root(".github/ISSUE_TEMPLATE/setup_stalled.yml");
    expect(existsSync(stalled)).toBe(true);
    const yml = readFileSync(stalled, "utf8");
    expect(yml).toContain("nightshift doctor --report");
    expect(yml).toContain(".env");
    expect(readFileSync(root(".github/ISSUE_TEMPLATE/bug_report.md"), "utf8")).toContain("doctor --report");
  });

  it("CI has the ubuntu first-run smoke job and docs say what it skips", () => {
    const ci = readFileSync(root(".github/workflows/ci.yml"), "utf8");
    expect(ci).toContain("scripts/smoke-first-run.sh");
    expect(ci).toContain("ubuntu-latest");
    expect(existsSync(root("scripts/smoke-first-run.sh"))).toBe(true);
    const script = readFileSync(root("scripts/smoke-first-run.sh"), "utf8");
    expect(script).toContain("setup --source markdown");
    expect(script).toContain("doctor");
    expect(script).toContain("run --dry-run");
    const contributing = readFileSync(root("CONTRIBUTING.md"), "utf8");
    expect(contributing).toMatch(/smoke/i);
    expect(contributing).toContain("real agents");
    expect(contributing).toMatch(/systemd|cron/);
  });
});
