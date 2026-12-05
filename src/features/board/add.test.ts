import { describe, expect, it } from "vitest";
import { taskProperties } from "../setup/setup.command.js";
import { parseAddArgs } from "./add.command.js";
import { newTaskProperties, type NewTask } from "./board.js";

const base = ["--title", "Ship skill zip", "--app", "Nota", "--priority", "P2", "--size", "M", "--criteria", "Zip has SKILL.md only"];

describe("parseAddArgs", () => {
  it("parses a full valid argv as Ready (status undefined)", () => {
    expect(parseAddArgs(base, ["Nota", "Other"])).toEqual({
      title: "Ship skill zip",
      app: "Nota",
      priority: "P2",
      size: "M",
      acceptanceCriteria: "Zip has SKILL.md only",
    } satisfies NewTask);
  });

  it("defaults app when exactly one is configured", () => {
    const argv = ["--title", "T", "--priority", "P1", "--size", "S", "--criteria", "done"];
    expect(parseAddArgs(argv, ["Solo"]).app).toBe("Solo");
  });

  it("sets Backlog with --backlog", () => {
    expect(parseAddArgs([...base, "--backlog"], ["Nota"]).status).toBe("Backlog");
  });

  it("rejects unknown app, bad priority/size, and missing title/criteria", () => {
    expect(() => parseAddArgs(base, ["Other"])).toThrow(/valid:/i);
    expect(() => parseAddArgs(["--title", "T", "--app", "Nota", "--priority", "P4", "--size", "M", "--criteria", "c"], ["Nota"])).toThrow(/P1/);
    expect(() => parseAddArgs(["--title", "T", "--app", "Nota", "--priority", "P1", "--size", "XL", "--criteria", "c"], ["Nota"])).toThrow(/S/);
    expect(() => parseAddArgs(["--app", "Nota", "--priority", "P1", "--size", "S", "--criteria", "c"], ["Nota"])).toThrow(/title/i);
    expect(() => parseAddArgs(["--title", "T", "--app", "Nota", "--priority", "P1", "--size", "S"], ["Nota"])).toThrow(/criteria/i);
  });
});

describe("newTaskProperties", () => {
  it("uses the same property keys as setup's taskProperties", () => {
    const task: NewTask = {
      title: "T",
      app: "Nota",
      priority: "P1",
      size: "S",
      acceptanceCriteria: "done",
    };
    const props = newTaskProperties(task);
    for (const key of ["Task", "Status", "App", "Priority", "Size", "Acceptance criteria"]) {
      expect(props).toHaveProperty(key);
    }
    expect((props.Status as { status: { name: string } }).status.name).toBe("Ready");
    const schema = taskProperties(["Nota"])!;
    for (const key of Object.keys(props)) {
      expect(schema).toHaveProperty(key);
    }
  });
});
