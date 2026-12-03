/** `nightshift models`: shows or sets the model for planning and review (Claude Code) and coding (Cursor). */
import type { Command } from "../../shared/command.js";
import { flag } from "../../shared/command.js";
import { loadConfig } from "../../shared/config.js";
import { CLAUDE_MODELS, currentModels, cursorModels, saveModels } from "./models.js";

async function models(argv: string[]): Promise<void> {
  const change = { plan: flag(argv, "plan"), review: flag(argv, "review"), code: flag(argv, "code") };
  const cfg = Object.values(change).some((v) => v !== undefined) ? saveModels(change) : loadConfig();
  const m = currentModels(cfg);
  const show = (v: string | undefined, def: string): string => v ?? `(default: ${def})`;
  console.log(`Plan   · Claude Code  ${show(m.plan, "Claude Code's default")}`);
  console.log(`Review · Claude Code  ${show(m.review, "Claude Code's default")}`);
  console.log(`Code   · Cursor       ${show(m.code, "your Cursor default, usually auto")}`);
  if (argv.includes("--list")) {
    console.log("\nClaude Code (--plan, --review):");
    for (const c of CLAUDE_MODELS) console.log(`  ${c.id.padEnd(22)} ${c.label}`);
    console.log("\nCursor (--code), from `cursor-agent models`:");
    const list = await cursorModels(cfg).catch(() => []);
    if (!list.length) console.log("  (couldn't list them: run `cursor-agent models`)");
    for (const c of list) console.log(`  ${c.id.padEnd(34)} ${c.label}`);
  } else if (!Object.values(change).some((v) => v !== undefined)) {
    console.log("\nChange: nightshift models --plan opus --review sonnet --code auto   (\"default\" clears one; --list shows choices)");
  } else console.log("\nSaved. The next run uses these.");
}

export const modelsCommand: Command = {
  name: "models",
  args: "[--plan <m>] [--review <m>] [--code <m>] [--list]",
  summary: "Show or set the models: Claude Code plans and reviews, Cursor codes",
  run: models,
};
