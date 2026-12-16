/** Resetting the usage window by hand, shared by `nightshift reset` and the dashboard's Reset button. */
import { spawn } from "node:child_process";
import { openSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { StateStore } from "../../shared/state.js";
import type { TaskSource } from "../board/source.js";
import { resetWindow } from "./window.js";

export interface ResetResult {
  /** Tools whose timed pause was cleared. */
  released: string[];
  /** Pauses left in place because they need `nightshift resume` (paywall or overage). */
  kept: string[];
  /** Whether a scheduled run was started right away. */
  runStarted: boolean;
}

export async function resetUsageWindow(store: StateStore, board: TaskSource, opts: { startRun: boolean }): Promise<ResetResult> {
  const { state, released } = resetWindow(store.read());
  store.write(state);
  for (const r of released) {
    if (r.taskId) await board.update(r.taskId, { status: "Ready", blockedReason: null }).catch(() => undefined);
  }
  const kept = (["claude", "cursor", "codex"] as const).filter((t) => state.paused[t]);
  store.log(`Window reset by hand${released.length ? `; cleared pause: ${released.map((r) => r.tool).join(", ")}` : ""}.`);
  const runStarted = opts.startRun && !store.runningPid() && startRunInBackground(store);
  return { released: released.map((r) => r.tool), kept, runStarted };
}

/**
 * Starts a run now in the background, the same on every OS: a detached `nightshift run` with this
 * process's environment (the dashboard has the schedule's). The run lock keeps it from doubling up.
 */
export function startRunInBackground(store: StateStore, args: string[] = []): boolean {
  try {
    const cli = fileURLToPath(new URL("../../cli.js", import.meta.url));
    const out = openSync(join(store.dir, "run.out.log"), "a");
    const child = spawn(process.execPath, [cli, "run", ...args], { detached: true, stdio: ["ignore", out, out], env: process.env, windowsHide: true });
    child.unref();
    return true;
  } catch {
    return false;
  }
}
