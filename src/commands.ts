/** Command table with no side effects, so tests can spy on each command's run. */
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

export const COMMANDS: Command[] = [runCommand, statusCommand, addCommand, dashboardCommand, resetCommand, resumeCommand, syncCommand, modelsCommand, iconsCommand, doctorCommand, setupCommand, installCommand, uninstallCommand];
