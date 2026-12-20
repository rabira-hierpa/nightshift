import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { describe, expect, it } from "vitest";
import { packageRoot } from "../../shared/config.js";
import { parseTasks } from "../board/markdown.js";
import {
  checksFromPackageJson,
  detectRepoApp,
  fillMissingChecks,
  githubRepoFromRemote,
  hasOnlyTemplateApps,
  notionPageId,
  taskProperties,
  TASKS_MD_TEMPLATE,
  withDetectedApp,
} from "./setup.command.js";

describe("setup", () => {
  it("reads page ids from links and dashed ids", () => {
    expect(notionPageId("https://www.notion.so/me/nightshift-42b73442781d80a08966c2b3f96b945b?pvs=4")).toBe("42b73442781d80a08966c2b3f96b945b");
    expect(notionPageId("42b73442-781d-80a0-8966-c2b3f96b945b")).toBe("42b73442781d80a08966c2b3f96b945b");
    expect(() => notionPageId("nope")).toThrow();
  });

  it("creates every field the board reads", () => {
    const props = taskProperties(["Nota"])!;
    for (const name of ["Task", "ID", "Status", "App", "Priority", "Size", "Acceptance criteria", "GitHub issue", "PR", "Branch", "Blocked reason", "Run log", "Last run"]) {
      expect(props).toHaveProperty([name]);
    }
  });

  it("TASKS_MD_TEMPLATE parses to one task with a status", () => {
    const tasks = parseTasks(TASKS_MD_TEMPLATE);
    expect(tasks).toHaveLength(1);
    expect(tasks[0]!.fields.status).toBeTruthy();
  });

  it("ships templates under packageRoot", () => {
    const root = packageRoot();
    const configExample = join(root, "templates", "nightshift.config.example.json");
    const envExample = join(root, "templates", "env.example");
    expect(existsSync(configExample)).toBe(true);
    expect(existsSync(envExample)).toBe(true);
    expect(() => JSON.parse(readFileSync(configExample, "utf8"))).not.toThrow();
  });

  it("package.json is ready for npm", () => {
    const pkg = JSON.parse(readFileSync(join(packageRoot(), "package.json"), "utf8")) as {
      version?: string;
      files?: string[];
      bin?: { nightshift?: string };
      private?: boolean;
      scripts?: { prepack?: string };
      engines?: { node?: string };
      repository?: { url?: string };
    };
    expect(pkg.version).not.toBe("0.1.0");
    expect(pkg.files).toEqual(["dist", "templates"]);
    expect(pkg.bin?.nightshift).toBe("dist/cli.js");
    expect(pkg.private).toBeUndefined();
    expect(pkg.scripts?.prepack).toContain("build");
    expect(pkg.engines?.node).toBeTruthy();
    expect(pkg.repository?.url).toContain("rabira-hierpa/nightshift");
  });

  it("release workflow exists with trusted publishing", () => {
    const path = join(packageRoot(), ".github", "workflows", "release.yml");
    expect(existsSync(path)).toBe(true);
    const yaml = readFileSync(path, "utf8");
    expect(yaml).toContain("id-token: write");
    expect(yaml).toContain("--provenance");
    expect(yaml).toContain("tags:");
    expect(yaml).toContain("workflow_dispatch");
    expect(yaml).not.toContain("NPM_TOKEN");
    expect(yaml).not.toContain("NODE_AUTH_TOKEN:");
  });

  it("githubRepoFromRemote reads owner/repo from GitHub remotes", () => {
    expect(githubRepoFromRemote("https://github.com/o/r")).toBe("o/r");
    expect(githubRepoFromRemote("https://github.com/o/r.git")).toBe("o/r");
    expect(githubRepoFromRemote("https://github.com/o/r/")).toBe("o/r");
    expect(githubRepoFromRemote("https://github.com/o/r.git/")).toBe("o/r");
    expect(githubRepoFromRemote("git@github.com:o/r.git")).toBe("o/r");
    expect(githubRepoFromRemote("ssh://git@github.com/o/r.git")).toBe("o/r");
    expect(githubRepoFromRemote("https://github.com/o/my.repo")).toBe("o/my.repo");
    expect(githubRepoFromRemote("https://gitlab.com/o/r.git")).toBeUndefined();
    expect(githubRepoFromRemote("not a remote")).toBeUndefined();
  });

  it("hasOnlyTemplateApps is true for the example template, empty, or missing apps", () => {
    const example = JSON.parse(readFileSync(join(packageRoot(), "templates", "nightshift.config.example.json"), "utf8")) as {
      apps: { name: string; repoPath: string; githubRepo: string }[];
    };
    expect(hasOnlyTemplateApps(example.apps)).toBe(true);
    expect(hasOnlyTemplateApps([])).toBe(true);
    expect(hasOnlyTemplateApps(undefined)).toBe(true);
    expect(hasOnlyTemplateApps([{ name: "Widget", repoPath: "/tmp/widget", githubRepo: "acme/widget" }])).toBe(false);
    expect(
      hasOnlyTemplateApps([
        { name: "MyWebApp", repoPath: "~/code/my-web-app", githubRepo: "your-github-user/my-web-app" },
        { name: "Widget", repoPath: "/tmp/widget", githubRepo: "acme/widget" },
      ]),
    ).toBe(false);
    expect(hasOnlyTemplateApps([{ name: "HandEdited", repoPath: "/tmp/hand" } as { name: string; repoPath: string; githubRepo: string }])).toBe(false);
  });

  it("withDetectedApp replaces apps and leaves the input unchanged", () => {
    const input = {
      source: { type: "markdown" },
      stateDir: "~/.nightshift",
      apps: [{ name: "MyWebApp", repoPath: "~/code/my-web-app", githubRepo: "your-github-user/my-web-app" }],
    };
    const app = { name: "scratch", repoPath: "/tmp/scratch", githubRepo: "acme/scratch", baseBranch: "main", setupCommand: "", checks: [] as string[] };
    const out = withDetectedApp(input, app);
    expect(out.apps).toEqual([app]);
    expect(out.source).toEqual({ type: "markdown" });
    expect(out.stateDir).toBe("~/.nightshift");
    expect(input.apps).toEqual([{ name: "MyWebApp", repoPath: "~/code/my-web-app", githubRepo: "your-github-user/my-web-app" }]);
    expect(out).not.toBe(input);
  });

  it("detectRepoApp reads a GitHub origin and returns undefined outside git", async () => {
    const dir = mkdtempSync(join(tmpdir(), "ns-setup-"));
    execFileSync("git", ["init"], { cwd: dir });
    execFileSync("git", ["remote", "add", "origin", "git@github.com:acme/widget.git"], { cwd: dir });
    writeFileSync(
      join(dir, "package.json"),
      JSON.stringify({ scripts: { typecheck: "tsc -p .", lint: "eslint .", test: "vitest run" } }),
    );
    const detected = await detectRepoApp(dir);
    expect(detected).toMatchObject({
      name: basename(dir),
      githubRepo: "acme/widget",
      baseBranch: "main",
      setupCommand: "",
      checks: ["npm run typecheck", "npm run lint", "npm test"],
    });
    expect(detected?.repoPath).toBe(realpathSync(dir));

    const plain = mkdtempSync(join(tmpdir(), "ns-setup-"));
    expect(await detectRepoApp(plain)).toBeUndefined();
  });

  it("checksFromPackageJson maps scripts and skips npm's default test placeholder", () => {
    expect(
      checksFromPackageJson({
        scripts: { typecheck: "tsc -p .", lint: "eslint .", test: "vitest run" },
      }),
    ).toEqual(["npm run typecheck", "npm run lint", "npm test"]);
    expect(
      checksFromPackageJson({
        scripts: { test: 'echo "Error: no test specified" && exit 1' },
      }),
    ).toEqual([]);
    expect(checksFromPackageJson({ scripts: {} })).toEqual([]);
    expect(checksFromPackageJson(undefined)).toEqual([]);
  });

  it("fillMissingChecks fills empty checks from package.json and leaves existing ones", () => {
    const dir = mkdtempSync(join(tmpdir(), "ns-setup-pkg-"));
    writeFileSync(
      join(dir, "package.json"),
      JSON.stringify({ scripts: { lint: "eslint .", test: "vitest run" } }),
    );
    const raw = {
      apps: [
        { name: "Empty", repoPath: dir, githubRepo: "acme/empty", checks: [] as string[] },
        { name: "Missing", repoPath: dir, githubRepo: "acme/missing" },
        { name: "Kept", repoPath: dir, githubRepo: "acme/kept", checks: ["npm test"] },
        { name: "Gone", repoPath: join(dir, "nope"), githubRepo: "acme/gone", checks: [] as string[] },
      ],
    };
    const out = fillMissingChecks(raw);
    expect(out.filled).toEqual(["Empty", "Missing"]);
    expect(out.raw.apps![0]!.checks).toEqual(["npm run lint", "npm test"]);
    expect(out.raw.apps![1]!.checks).toEqual(["npm run lint", "npm test"]);
    expect(out.raw.apps![2]!.checks).toEqual(["npm test"]);
    expect(out.raw.apps![3]!.checks).toEqual([]);
    expect(raw.apps[0]!.checks).toEqual([]);
  });
});
