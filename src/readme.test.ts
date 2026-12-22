import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const readme = readFileSync(join(process.cwd(), "README.md"), "utf8");
const site = readFileSync(join(process.cwd(), "site/index.html"), "utf8");
const PITCH = "tasks.md / GitHub Issues / Notion → plan, code, review agents → PR, inside your subscription";

describe("README quickstart", () => {
  it("has a Quickstart that uses tasks.md before Notion", () => {
    expect(readme).toContain("## Quickstart");
    const start = readme.indexOf("## Quickstart");
    const rest = readme.slice(start + "## Quickstart".length);
    const next = rest.search(/\n## /);
    const section = next === -1 ? rest : rest.slice(0, next);
    expect(section).toContain("--source markdown");
    expect(section).not.toContain("NOTION_TOKEN");
    expect(section).not.toContain("--notion-page");
  });

  it("Notion is an optional section", () => {
    expect(readme).toMatch(/^## Notion \(optional\)/m);
  });

  it("has billing switches checklist", () => {
    expect(readme).toContain("## Billing switches");
    expect(readme).toContain("Usage credits: off");
    expect(readme).toContain("on-demand usage: off");
    const checks = (readme.match(/- \[ \]/g) ?? []).length;
    expect(checks).toBeGreaterThanOrEqual(2);
  });

  it("has troubleshooting", () => {
    expect(readme).toContain("## Troubleshooting");
    expect(readme).toContain("gh auth setup-git");
    expect(readme).toContain("doctor --report");
  });

  it("labels platforms", () => {
    expect(readme).toContain("## Platform support");
    expect(readme).toMatch(/Linux[^\n]*Beta/i);
    expect(readme).toMatch(/Windows[^\n]*Beta/i);
    expect(readme).toMatch(/macOS[^\n]*Supported/i);
  });

  it("uses one pitch in the CLI help, README and site", () => {
    const cli = readFileSync(join(process.cwd(), "src/cli.ts"), "utf8");
    expect(cli).toContain(`nightshift: ${PITCH}`);
    expect(cli).not.toContain("Notion tasks");
    expect(readme).toContain(PITCH);
    expect(site).toContain(PITCH);
  });

  it("labels Windows as not tested in CI", () => {
    expect(readme).toContain("Windows: beta, not tested in CI");
    expect(site).toContain("Windows: beta, not tested in CI");
  });

  it("has a How it differs section", () => {
    expect(readme).toMatch(/^## How it differs/m);
    const start = readme.indexOf("## How it differs");
    const rest = readme.slice(start + "## How it differs".length);
    const next = rest.search(/\n## /);
    const section = next === -1 ? rest : rest.slice(0, next);
    expect(section).toContain("review agent");
    expect(section).toContain("Copilot");
    expect(section).toContain("Cursor background agents");
  });

  it("site links to an existing README anchor", () => {
    const site = readFileSync(join(process.cwd(), "site/index.html"), "utf8");
    expect(site).toContain("#quickstart");
    expect(site).not.toContain("#set-it-up");
  });

  it("lists every shipped agent", () => {
    const site = readFileSync(join(process.cwd(), "site/index.html"), "utf8");
    const pkg = JSON.parse(readFileSync(join(process.cwd(), "package.json"), "utf8")) as {
      description: string;
    };
    for (const text of [readme, site, pkg.description]) {
      expect(text).toContain("Claude Code");
      expect(text).toContain("Cursor");
      expect(text).toContain("Codex");
      expect(text).toMatch(/local model/i);
    }
  });

  it("homepage points at the site", () => {
    const pkg = JSON.parse(readFileSync(join(process.cwd(), "package.json"), "utf8")) as {
      homepage: string;
    };
    expect(pkg.homepage).toBe("https://nightshift.rzcodes.com");
  });
});
