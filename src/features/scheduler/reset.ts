/** Resetting the usage window by hand, shared by `nightshift reset` and the dashboard's Reset button. */
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { plistPath, SCHEDULE_LABEL } from "../../shared/schedule.js";
import type { StateStore } from "../../shared/state.js";
import type { TaskBoard } from "../board/board.js";
import { resetWindow } from "./window.js";

export interface ResetResult {
  /** Tools whose timed pause was cleared. */
  released: string[];
  /** Pauses left in place because they need `nightshift resume` (paywall or overage). */
  kept: string[];
  /** Whether a scheduled run was started right away. */
  runStarted: boolean;
}

export async function resetUsageWindow(store: StateStore, board: TaskBoard, opts: { startRun: boolean }): Promise<ResetResult> {
  const { state, released } = resetWindow(store.read());
  store.write(state);
  for (const r of released) {
    if (r.taskId) await board.update(r.taskId, { status: "Ready", blockedReason: null }).catch(() => undefined);
  }
  const kept = (["claude", "cursor"] as const).filter((t) => state.paused[t]);
  store.log(`Window reset by hand${released.length ? `; cleared pause: ${released.map((r) => r.tool).join(", ")}` : ""}.`);
  const runStarted = opts.startRun && !store.runningPid() && (await kickstart());
  return { released: released.map((r) => r.tool), kept, runStarted };
}

/** Asks launchd to start the scheduled run now instead of at the next interval. */
function kickstart(): Promise<boolean> {
  if (process.platform !== "darwin" || !existsSync(plistPath(SCHEDULE_LABEL))) return Promise.resolve(false);
  const uid = process.getuid?.();
  if (uid === undefined) return Promise.resolve(false);
  return new Promise((resolve) => execFile("launchctl", ["kickstart", `gui/${uid}/${SCHEDULE_LABEL}`], (err) => resolve(!err)));
}
