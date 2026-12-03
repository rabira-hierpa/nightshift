/** Picks the scheduler for this OS. */
import { findOnPath } from "../../shared/proc.js";
import { cron } from "./cron.js";
import type { Scheduler } from "./job.js";
import { launchd } from "./launchd.js";
import { systemd, systemdAvailable } from "./systemd.js";
import { windows } from "./windows.js";

export async function pickScheduler(): Promise<Scheduler> {
  if (process.platform === "darwin") return launchd;
  if (process.platform === "win32") return windows;
  if (await systemdAvailable()) return systemd;
  if (findOnPath("crontab")) return cron;
  throw new Error("No scheduler found: nightshift needs a user systemd instance or cron. You can also run `nightshift run` from any scheduler every 15 minutes.");
}

export type { JobSpec, Scheduler, ScheduleStatus } from "./job.js";
