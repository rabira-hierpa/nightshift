import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { packageRoot } from "../../shared/config.js";
import { parseTasks } from "../board/markdown.js";
import { notionPageId, taskProperties, TASKS_MD_TEMPLATE } from "./setup.command.js";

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
      files?: string[];
      bin?: { nightshift?: string };
      private?: boolean;
      scripts?: { prepack?: string };
      engines?: { node?: string };
      repository?: { url?: string };
    };
    expect(pkg.files).toEqual(["dist", "templates"]);
    expect(pkg.bin?.nightshift).toBe("dist/cli.js");
    expect(pkg.private).toBeUndefined();
    expect(pkg.scripts?.prepack).toContain("build");
    expect(pkg.engines?.node).toBeTruthy();
    expect(pkg.repository?.url).toContain("rabira-hierpa/nightshift");
  });
});
