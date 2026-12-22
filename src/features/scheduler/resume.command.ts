/** `nightshift resume`: clears a pause after you've checked your plan, and puts its task back to Ready. */
import { createContext } from "../../context.js";
import type { Command } from "../../shared/command.js";
import { AGENT_IDS, isAgentId } from "../../shared/agents.js";

async function resume(which: string | undefined): Promise<void> {
  const { store, board } = createContext();
  const tools = isAgentId(which) ? [which] : [...AGENT_IDS];
  const s = store.read();
  for (const tool of tools) {
    const p = s.paused[tool];
    if (!p) continue;
    if (p.taskId) await board.update(p.taskId, { status: "Ready", blockedReason: null });
    delete s.paused[tool];
    console.log(`${tool}: resumed${p.taskId ? " (its task is Ready again)" : ""}`);
  }
  store.write(s);
}

export const resumeCommand: Command = {
  name: "resume",
  args: "[claude|cursor|codex|local|all]",
  summary: "Clear a pause after you've checked your plan",
  flags: [],
  positionals: ["agent"],
  run: (argv) => resume(argv[0]),
};
