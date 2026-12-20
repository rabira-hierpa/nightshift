#!/usr/bin/env node
/**
 * nightshift's entry point: parses the subcommand and hands off to its feature.
 * Each feature folder owns its command (features/<feature>/<name>.command.ts).
 */
import { addCommand } from "./features/board/add.command.js";
import { dashboardCommand } from "./features/dashboard/dashboard.command.js";
import { doctorCommand } from "./features/doctor/doctor.command.js";
import { installCommand, uninstallCommand } from "./features/schedule/install.command.js";
import { iconsCommand } from "./features/icons/icons.command.js";
import { modelsCommand } from "./features/models/models.command.js";
import { resetCommand } from "./features/scheduler/reset.command.js";
import { resumeCommand } from "./features/scheduler/resume.command.js";
import { runCommand } from "./features/scheduler/run.command.js";
import { syncCommand } from "./features/merged/sync.command.js";
import { setupCommand } from "./features/setup/setup.command.js";
import { statusCommand } from "./features/status/status.command.js";
import type { Command } from "./shared/command.js";
import { packageVersion } from "./shared/config.js";

const COMMANDS: Command[] = [runCommand, statusCommand, addCommand, dashboardCommand, resetCommand, resumeCommand, syncCommand, modelsCommand, iconsCommand, doctorCommand, setupCommand, installCommand, uninstallCommand];

function help(): string {
  const width = Math.max(...COMMANDS.map((c) => `${c.name} ${c.args ?? ""}`.length));
  const lines = COMMANDS.map((c) => `  nightshift ${`${c.name} ${c.args ?? ""}`.padEnd(width)}  ${c.summary}`);
  return `nightshift: Notion tasks → an agent plans → an agent codes → an agent reviews → draft PR\n\nUsage:\n${lines.join("\n")}\n  nightshift --version  Print the installed version\n`;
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
  await command.run(argv);
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
