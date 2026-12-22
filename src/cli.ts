#!/usr/bin/env node
/**
 * nightshift's entry point: parses the subcommand and hands off to its feature.
 * Each feature folder owns its command (features/<feature>/<name>.command.ts).
 */
import { COMMANDS } from "./commands.js";
import { dispatch } from "./shared/command.js";
import { packageVersion } from "./shared/config.js";

function help(): string {
  const width = Math.max(...COMMANDS.map((c) => `${c.name} ${c.args ?? ""}`.length));
  const lines = COMMANDS.map((c) => `  nightshift ${`${c.name} ${c.args ?? ""}`.padEnd(width)}  ${c.summary}`);
  return `nightshift: tasks.md / GitHub Issues / Notion → plan, code, review agents → PR, inside your subscription\n\nUsage:\n${lines.join("\n")}\n  nightshift --version  Print the installed version\n`;
}

async function main(): Promise<void> {
  if (process.env.NIGHTSHIFT === "1") {
    console.error("nightshift refuses to run inside one of its own agent sessions.");
    process.exit(2);
  }
  const [name, ...argv] = process.argv.slice(2);
  if (name === "--version" || name === "-v" || name === "version") {
    console.log(packageVersion());
    return;
  }
  const command = COMMANDS.find((c) => c.name === name);
  if (!command) {
    console.log(help());
    if (name && name !== "help" && name !== "--help" && name !== "-h") process.exitCode = 1;
    return;
  }
  process.exitCode = (await dispatch(command, argv)) || process.exitCode;
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
