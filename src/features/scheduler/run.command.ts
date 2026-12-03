/** `nightshift run`: one scheduler tick. Starts Ready tasks while the window and budgets allow. */
import { createContext } from "../../context.js";
import type { Command } from "../../shared/command.js";
import type { Config } from "../../shared/config.js";
import { notify } from "../../shared/notify.js";
import type { State, StateStore } from "../../shared/state.js";
import { LimitReachedError, pauseUntil } from "../agents/limits.js";
import type { TaskBoard } from "../board/board.js";
import { syncTaskIcons } from "../icons/icons.js";
import { runTask } from "../pipeline/pipeline.js";
import { decide, refresh, windowEnd } from "./window.js";

type Log = (m: string) => void;

/** Puts tasks that a now-expired pause had parked back in the Ready column. */
async function releaseExpiredPauses(before: State, after: State, board: TaskBoard, log: Log): Promise<void> {
  for (const tool of ["claude", "cursor"] as const) {
    const was = before.paused[tool];
    if (was?.taskId && !after.paused[tool]) {
      await board.update(was.taskId, { status: "Ready", blockedReason: null });
      log(`${tool} pause ended; task back to Ready`);
    }
  }
}

/** Errors that fail every task the same way (a program missing from PATH): stop instead of burning the window. */
export function isEnvironmentError(message: string): boolean {
  return /\bENOENT\b|command not found/i.test(message);
}

async function tick(dryRun: boolean): Promise<void> {
  const { cfg, store, board } = createContext();
  if (!store.acquire()) {
    console.log("Another nightshift run is in progress; exiting.");
    return;
  }
  const log: Log = (m) => store.log(m);
  try {
    const before = store.read();
    const refreshed = refresh(before, new Date(), cfg.window);
    await releaseExpiredPauses(before, refreshed, board, log);
    store.write({ ...refreshed, lastTick: new Date().toISOString() });
    // Best effort: a Notion or upload hiccup must never stop tasks from running.
    await syncTaskIcons(cfg, board).then(
      (r) => r.updated.length && log(`Set app icons on ${r.updated.join(", ")}`),
      (e: unknown) => log(`Couldn't set app icons: ${e instanceof Error ? e.message : String(e)}`),
    );

    for (;;) {
      const d = decide(store.read(), new Date(), cfg.window);
      store.write(d.state);
      if (!d.go) {
        log(`Not starting: ${d.why}`);
        return;
      }
      const task = await board.nextReady(cfg.apps.map((a) => a.name));
      if (!task) {
        log("No Ready tasks.");
        return;
      }
      const app = cfg.apps.find((a) => a.name === task.app)!;
      if (dryRun) {
        log(`Dry run: would start ${task.key} "${task.title}" (${app.name}). Window ends ${d.windowEnd.toLocaleString()}.`);
        return;
      }
      store.update((s) => ({ ...s, window: s.window && { ...s.window, tasksStarted: s.window.tasksStarted + 1 }, tasksThisMonth: s.tasksThisMonth + 1 }));
      log(`Starting ${task.key} "${task.title}" (${app.name})`);

      try {
        const outcome = await runTask(
          {
            cfg,
            board,
            log,
            onClaudeRateLimit: (info) =>
              store.update((s) => {
                if (!s.window) return s;
                const w = { ...s.window };
                if (info.utilization !== undefined) w.claudeUtilization = info.utilization;
                // Align our window with Claude's real one, which may have started in your own session.
                if (info.rateLimitType === "five_hour" && info.resetsAt) {
                  const reset = info.resetsAt < 1e12 ? info.resetsAt * 1000 : info.resetsAt;
                  w.startedAt = new Date(reset - cfg.window.hours * 3600_000).toISOString();
                }
                return { ...s, window: w };
              }),
          },
          task,
          app,
        );
        log(`${task.key}: ${outcome.summary} ${outcome.prUrl ?? ""}`);
        await notify(cfg.notify, `nightshift · ${task.key} ${outcome.ok ? "ready for review" : "needs you"}`, `${task.title}: ${outcome.summary}`);
      } catch (err) {
        if (err instanceof LimitReachedError) {
          await handleLimit(cfg, store, board, task, err, log);
          return;
        }
        const message = err instanceof Error ? err.message : String(err);
        log(`${task.key}: failed: ${message}`);
        await board.update(task.pageId, { status: "Blocked", blockedReason: message.slice(0, 1800), touchLastRun: true }).catch(() => undefined);
        await notify(cfg.notify, `nightshift · ${task.key} blocked`, message.slice(0, 200));
        if (isEnvironmentError(message)) {
          log("Stopping this run: a required program wasn't found on the schedule's PATH. Run `nightshift doctor`, then scripts/install.sh again.");
          return;
        }
      }
    }
  } finally {
    store.release();
  }
}

async function handleLimit(cfg: Config, store: StateStore, board: TaskBoard, task: { pageId: string; key: string; title: string }, err: LimitReachedError, log: Log): Promise<void> {
  const { hit } = err;
  const now = new Date();
  const state = store.read();
  const end = state.window ? windowEnd(state.window, cfg.window.hours) : new Date(now.getTime() + cfg.window.hours * 3600_000);
  const until = pauseUntil(hit, now, end);
  const untilText = until === "manual" ? "until you run `nightshift resume`" : `until ${until.toLocaleString()}, then it continues by itself`;
  store.update((s) => ({ ...s, paused: { ...s.paused, [hit.tool]: { until: until === "manual" ? "manual" : until.toISOString(), reason: hit.reason, taskId: task.pageId } } }));
  const reason = `Paused (${hit.tool}, ${hit.kind}) ${untilText}. ${hit.reason} No credits were bought; work so far is kept on the branch.`;
  log(`${task.key}: ${reason}`);
  await board.update(task.pageId, { status: "Blocked", blockedReason: reason, touchLastRun: true }).catch(() => undefined);
  await board.comment(task.pageId, reason).catch(() => undefined);
  await notify(cfg.notify, `nightshift paused · ${hit.tool} limit`, `${task.key} "${task.title}": ${hit.reason}`);
}

export const runCommand: Command = {
  name: "run",
  args: "[--dry-run]",
  summary: "One tick: start Ready tasks while the window and budgets allow",
  run: (argv) => tick(argv.includes("--dry-run")),
};
