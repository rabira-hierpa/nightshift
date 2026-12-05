import { describe, expect, it } from "vitest";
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
});
