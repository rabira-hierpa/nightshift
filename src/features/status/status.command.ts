/** `nightshift status`: the window, pauses and the Notion board at a glance. */
import { createContext } from "../../context.js";
import type { Command } from "../../shared/command.js";
import { snapshot } from "./snapshot.js";

async function status(): Promise<void> {
  const { cfg, store, board } = createContext();
  const s = snapshot(cfg, store);
  console.log(`Last tick: ${s.lastTick ? new Date(s.lastTick).toLocaleString() : "never"}${s.runningPid ? ` (running now, pid ${s.runningPid})` : ""}`);
  if (s.window) {
    const util = s.window.claudeUtilization === undefined ? "unknown" : `${Math.round(s.window.claudeUtilization * 100)}%`;
    console.log(`Window: started ${new Date(s.window.startedAt).toLocaleString()}, ends ${new Date(s.window.endsAt).toLocaleString()}, ${s.window.tasksStarted}${s.window.maxTasks ? `/${s.window.maxTasks}` : ""} task(s) started, Claude usage ${util}`);
  } else console.log("Window: none open (the next task opens one)");
  console.log(`Runs until Claude reports ${Math.round((s.window?.stopAtUtilization ?? cfg.window.stopAtUtilization) * 100)}% of its window used. Reset by hand: nightshift reset`);
  for (const tool of ["claude", "cursor"] as const) {
    const p = s.pauses.find((x) => x.tool === tool);
    console.log(`${tool}: ${p ? `paused ${p.until === "manual" ? "until resume" : `until ${new Date(p.until).toLocaleString()}`}: ${p.reason}` : "ok"}`);
  }
  console.log(`Tasks this month: ${s.tasksThisMonth}`);
  console.log("Board:", JSON.stringify(await board.countByStatus()));
}

export const statusCommand: Command = { name: "status", summary: "Window, pauses and the Notion board at a glance", run: () => status() };
