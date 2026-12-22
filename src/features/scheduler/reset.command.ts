/** `nightshift reset`: starts a fresh usage window now, e.g. after Claude's limit has reset early. */
import { createContext } from "../../context.js";
import type { Command } from "../../shared/command.js";
import { resetUsageWindow } from "./reset.js";

async function reset(argv: string[]): Promise<void> {
  const { store, board } = createContext();
  const r = await resetUsageWindow(store, board, { startRun: !argv.includes("--no-run") });
  console.log("Window reset: the next run starts a fresh window.");
  if (r.released.length) console.log(`Cleared timed pause: ${r.released.join(", ")} (its task is Ready again).`);
  if (r.kept.length) console.log(`Still paused: ${r.kept.join(", ")}. That pause needs \`nightshift resume\` after you've checked your plan.`);
  console.log(r.runStarted ? "Started a run now." : "The next scheduled run will pick up Ready tasks.");
}

export const resetCommand: Command = {
  name: "reset",
  args: "[--no-run]",
  summary: "Reset the usage window now and start a run (--no-run: just reset)",
  flags: [{ name: "no-run" }],
  run: reset,
};
