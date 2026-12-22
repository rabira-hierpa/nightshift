/** `nightshift add`: queue a task on the Notion board (Ready unless --backlog). */
import { createContext } from "../../context.js";
import { flag, type Command } from "../../shared/command.js";
import { PRIORITIES, SIZES, TaskBoard, type NewTask } from "./board.js";

export function parseAddArgs(argv: string[], appNames: string[]): NewTask {
  const title = flag(argv, "title");
  const criteria = flag(argv, "criteria");
  if (!title?.trim()) throw new Error("--title is required and must not be blank");
  if (!criteria?.trim()) throw new Error("--criteria is required and must not be blank");

  let app = flag(argv, "app");
  if (!app) {
    if (appNames.length === 1) app = appNames[0]!;
    else throw new Error(`--app is required (valid: ${appNames.join(", ") || "none configured"})`);
  }
  if (!appNames.includes(app)) throw new Error(`Unknown app "${app}" (valid: ${appNames.join(", ")})`);

  const priority = flag(argv, "priority");
  if (!priority || !(PRIORITIES as readonly string[]).includes(priority)) {
    throw new Error(`--priority must be one of ${PRIORITIES.join(", ")}`);
  }
  const size = flag(argv, "size");
  if (!size || !(SIZES as readonly string[]).includes(size)) {
    throw new Error(`--size must be one of ${SIZES.join(", ")}`);
  }

  const task: NewTask = {
    title: title.trim(),
    app,
    priority: priority as NewTask["priority"],
    size: size as NewTask["size"],
    acceptanceCriteria: criteria.trim(),
  };
  const body = flag(argv, "body");
  if (body !== undefined) task.body = body;
  if (argv.includes("--backlog")) task.status = "Backlog";
  return task;
}

async function add(argv: string[]): Promise<void> {
  const { cfg, board } = createContext();
  if (!(board instanceof TaskBoard)) {
    throw new Error(`nightshift add only works with the Notion task source (current: ${cfg.source.type}); create the task in GitHub Issues or tasks.md instead`);
  }
  const task = parseAddArgs(
    argv,
    cfg.apps.map((a) => a.name),
  );
  const r = await board.createTask(task);
  console.log(`${r.key} queued as ${task.status ?? "Ready"}: ${r.url}`);
}

export const addCommand: Command = {
  name: "add",
  args: "--title <t> --app <name> --priority P1|P2|P3 --size S|M|L --criteria <text> [--body <text>] [--backlog]",
  summary: "Queue a task on the Notion board (Ready unless --backlog)",
  flags: [
    { name: "title", value: true },
    { name: "app", value: true },
    { name: "priority", value: true },
    { name: "size", value: true },
    { name: "criteria", value: true },
    { name: "body", value: true },
    { name: "backlog" },
  ],
  run: (argv) => add(argv),
};
