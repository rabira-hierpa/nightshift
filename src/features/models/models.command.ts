/** `nightshift models`: shows or sets which agent and model does each job. */
import { AGENT_LABELS, ROLES } from "../../shared/agents.js";
import type { Command } from "../../shared/command.js";
import { flag } from "../../shared/command.js";
import { loadConfig } from "../../shared/config.js";
import { modelFor } from "../agents/registry.js";
import { modelChoices, saveRoleValues } from "./models.js";

const DEFAULT_MODEL = { claude: "Claude Code's default", cursor: "your Cursor default, usually auto", codex: "your Codex default", local: "the server's first model" } as const;

async function models(argv: string[]): Promise<void> {
  const change = { plan: flag(argv, "plan"), code: flag(argv, "code"), review: flag(argv, "review") };
  const changed = Object.values(change).some((v) => v !== undefined);
  const cfg = changed ? saveRoleValues(change) : loadConfig();
  for (const role of ROLES) {
    const order = cfg.roles[role];
    const first = order[0]!;
    const model = modelFor(cfg, first, role) ?? `(default: ${DEFAULT_MODEL[first]})`;
    const fallback = order.slice(1).map((a) => `${a}${cfg.agents[a].enabled ? "" : " (off)"}`).join(" → ");
    console.log(`${role.padEnd(6)} · ${AGENT_LABELS[first].padEnd(12)} ${model}${fallback ? `   then ${fallback}` : ""}`);
  }
  console.log("\nThe first agent that is installed, enabled and not paused does each job.");
  if (argv.includes("--list")) {
    const choices = await modelChoices(cfg);
    for (const [id, list] of Object.entries(choices)) {
      console.log(`\n${AGENT_LABELS[id as keyof typeof AGENT_LABELS]} (${id}:<model>):`);
      if (!list.length) console.log(id === "local" ? "  (none: is the local model server running and agents.local.enabled true?)" : "  (couldn't list them)");
      for (const c of list) console.log(`  ${c.id.padEnd(34)} ${c.label}`);
    }
  } else if (!changed) {
    console.log('\nChange: nightshift models --plan claude:opus --code cursor --review local:qwen3-coder\n        (an agent alone puts it first; a model alone sets it for the first agent; "default" clears; --list shows choices)');
  } else console.log("\nSaved. The next run uses these.");
}

export const modelsCommand: Command = {
  name: "models",
  args: "[--plan <agent:model>] [--code <…>] [--review <…>] [--list]",
  summary: "Show or set which agent and model plans, codes and reviews",
  flags: [{ name: "plan", value: true }, { name: "code", value: true }, { name: "review", value: true }, { name: "list" }],
  positionals: [],
  run: models,
};
