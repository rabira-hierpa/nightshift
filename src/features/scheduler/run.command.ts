/** `nightshift run`: one scheduler tick. Starts Ready tasks while the window and budgets allow. */
import { createContext } from "../../context.js";
import { flag, type Command } from "../../shared/command.js";
import type { Config } from "../../shared/config.js";
import { notify } from "../../shared/notify.js";
import { TransientNetworkError } from "../../shared/network.js";
import { clearNetworkRetries, noteNetworkFailure, recordFollowUp, type State, type StateStore } from "../../shared/state.js";
import { LimitReachedError, pauseUntil, type ClaudeRateLimitInfo } from "../agents/limits.js";
import type { Task } from "../board/board.js";
import type { TaskSource } from "../board/source.js";
import { findFollowUps, runFollowUp } from "../followup/followup.js";
import { syncTaskIcons } from "../icons/icons.js";
import { syncMergedPullRequests } from "../merged/merged.js";
import { runTask } from "../pipeline/pipeline.js";
import { AGENT_IDS, AGENT_LABELS, ROLES, type AgentId, type Role } from "../../shared/agents.js";
import { detectAgents } from "../agents/registry.js";
import { pickNextReady, unmetDependencies } from "./deps.js";
import { findTask } from "./ondemand.js";
import { applyClaudeRateLimit, decide, refresh, windowEnd, type AgentSetup } from "./window.js";

/** "plan Claude Code · code Cursor · review Claude Code" */
export function describeAgents(agents: Record<Role, AgentId>): string {
  return ROLES.map((r) => `${r} ${AGENT_LABELS[agents[r]]}`).join(" · ");
}

type Log = (m: string) => void;

/** Puts tasks that a now-expired pause had parked back in the Ready column. */
async function releaseExpiredPauses(before: State, after: State, board: TaskSource, log: Log): Promise<void> {
  for (const tool of AGENT_IDS) {
    const was = before.paused[tool];
    if (was?.taskId && !after.paused[tool]) {
      await board.update(was.taskId, { status: "Ready", blockedReason: null });
      log(`${tool} pause ended; task back to Ready`);
    }
  }
}

/** Errors that fail every task the same way (a program missing from PATH): stop instead of burning the window. */
export function isEnvironmentError(message: string): boolean {
  return /\bENOENT\b|command not found|ECONNREFUSED/i.test(message);
}

/** Cap on network-failure requeues per task before marking Blocked. */
export const MAX_NETWORK_REQUEUES = 3;

function pauseAgent(cfg: Config, store: StateStore, hit: LimitReachedError["hit"], taskId?: string): string {
  const now = new Date();
  const state = store.read();
  const end = state.window ? windowEnd(state.window, cfg.window.hours) : new Date(now.getTime() + cfg.window.hours * 3600_000);
  const until = pauseUntil(hit, now, end);
  const untilText = until === "manual" ? "until you run `nightshift resume`" : `until ${until.toLocaleString()}, then it continues by itself`;
  store.update((s) => ({
    ...s,
    paused: {
      ...s.paused,
      [hit.tool]: {
        until: until === "manual" ? "manual" : until.toISOString(),
        reason: hit.reason,
        ...(taskId ? { taskId } : {}),
      },
    },
  }));
  return untilText;
}

async function followUpPullRequests(
  cfg: Config,
  store: StateStore,
  board: TaskSource,
  setup: AgentSetup,
  onClaudeRateLimit: (info: ClaudeRateLimitInfo) => void,
  log: Log,
): Promise<boolean> {
  let decisions;
  try {
    decisions = await findFollowUps(cfg, board, store, log);
  } catch (e: unknown) {
    log(`Couldn't check PRs for follow-ups: ${e instanceof Error ? e.message : String(e)}`);
    return false;
  }

  for (const decision of decisions) {
    if (decision.action === "block") {
      const { task, reason } = decision;
      await board.update(task.pageId, { status: "Blocked", blockedReason: reason, touchLastRun: true });
      await board.appendSection(task.pageId, "Follow-up limit", reason).catch(() => undefined);
      log(`${task.key}: ${reason}`);
      await notify(cfg.notify, `nightshift · ${task.key} needs you`, reason);
      continue;
    }

    const app = cfg.apps.find((a) => a.name === decision.task.app);
    if (!app) continue;
    const { task } = decision;

    const d = decide(store.read(), new Date(), cfg.window, setup);
    store.write(d.state);
    if (!d.go) {
      log(`Not starting follow-ups: ${d.why}`);
      return false;
    }

    store.update((s) => ({ ...s, window: s.window && { ...s.window, tasksStarted: s.window.tasksStarted + 1 } }));
    log(`Follow-up ${task.key} "${task.title}" (${app.name}) · ${describeAgents(d.agents)}`);

    try {
      const outcome = await runFollowUp({ cfg, board, log, agents: d.agents, onClaudeRateLimit }, store, decision, app);
      log(`${task.key}: follow-up ${outcome.summary}`);
      await notify(cfg.notify, `nightshift · ${task.key} follow-up`, outcome.summary);
    } catch (err) {
      if (err instanceof LimitReachedError) {
        const until = pauseAgent(cfg, store, err.hit);
        log(`${task.key}: follow-up paused (${err.hit.tool}) ${until}. ${err.hit.reason}`);
        await notify(cfg.notify, `nightshift paused · ${err.hit.tool} limit`, `${task.key}: ${err.hit.reason}`);
        continue;
      }
      const message = err instanceof Error ? err.message : String(err);
      log(`${task.key}: follow-up failed: ${message}`);
      await board.update(task.pageId, { status: "Blocked", blockedReason: `Follow-up failed: ${message}`.slice(0, 1800), touchLastRun: true }).catch(() => undefined);
      store.update((s) => recordFollowUp(s, task.pageId, { commentIds: [] }));
      if (isEnvironmentError(message)) return true;
    }
  }
  return false;
}

/** `--task`: a task started on demand. It goes first; follow-ups wait for the next run. */
async function tick(dryRun: boolean, taskRef?: string): Promise<void> {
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
    // Merged PRs → Done. Best effort too, and before agents are checked: it needs none.
    if (!dryRun) {
      await syncMergedPullRequests(cfg, board, store, log).catch((e: unknown) => log(`Couldn't check merged PRs: ${e instanceof Error ? e.message : String(e)}`));
    }

    // Which agents this machine has right now: one subscription (or a local model) is enough.
    const statuses = await detectAgents(cfg);
    const setup: AgentSetup = { available: statuses.filter((a) => a.available).map((a) => a.id), roles: cfg.roles };
    if (!setup.available.length) {
      log(`Not starting: no agent is available (${statuses.map((a) => `${a.label}: ${a.detail}`).join("; ")}). Run \`nightshift doctor\`.`);
      return;
    }

    const onClaudeRateLimit = (info: ClaudeRateLimitInfo): void => {
      store.update((s) => applyClaudeRateLimit(s, info, cfg.window.hours));
    };

    let pinned: Task | undefined;
    if (taskRef) {
      const all = await board.listTasks();
      const found = findTask(all, taskRef);
      const waitsOn = found ? unmetDependencies(found, all) : [];
      if (!found || found.status !== "Ready") log(`${taskRef}: not started on demand: ${found ? `it is ${found.status}, not Ready` : "not on the board"}`);
      else if (!cfg.apps.some((a) => a.name === found.app)) log(`${found.key}: not started on demand: no app "${found.app}" in the config`);
      else if (waitsOn.length) log(`${found.key}: not started on demand: it waits on ${waitsOn.join(", ")} (merge that first)`);
      else pinned = await board.getTask(found.pageId);
    }

    if (!dryRun && !pinned) {
      const stop = await followUpPullRequests(cfg, store, board, setup, onClaudeRateLimit, log);
      if (stop) return;
    }

    for (;;) {
      const d = decide(store.read(), new Date(), cfg.window, setup);
      store.write(d.state);
      if (!d.go) {
        log(`Not starting: ${d.why}`);
        return;
      }
      let task = pinned;
      pinned = undefined;
      if (!task) {
        const next = pickNextReady(await board.listTasks(), cfg.apps.map((a) => a.name));
        const held = next.waiting.map((w) => `${w.key} waits on ${w.on.join(", ")}`).join("; ");
        if (!next.task) {
          log(held ? `No Ready tasks to start: ${held}.` : "No Ready tasks.");
          return;
        }
        if (held) log(`Holding back: ${held}.`);
        task = await board.getTask(next.task.pageId);
      }
      const app = cfg.apps.find((a) => a.name === task.app)!;
      if (dryRun) {
        log(`Dry run: would start ${task.key} "${task.title}" (${app.name}) · ${describeAgents(d.agents)}. Window ends ${d.windowEnd.toLocaleString()}.`);
        return;
      }
      store.update((s) => ({ ...s, window: s.window && { ...s.window, tasksStarted: s.window.tasksStarted + 1 }, tasksThisMonth: s.tasksThisMonth + 1 }));
      log(`Starting ${task.key} "${task.title}" (${app.name})`);
      log(`${task.key}: agents · ${describeAgents(d.agents)}`);

      try {
        const outcome = await runTask({ cfg, board, log, agents: d.agents, onClaudeRateLimit }, task, app);
        store.update((s) => clearNetworkRetries(s, task.pageId));
        log(`${task.key}: ${outcome.summary} ${outcome.prUrl ?? ""}`);
        await notify(cfg.notify, `nightshift · ${task.key} ${outcome.ok ? "ready for review" : "needs you"}`, `${task.title}: ${outcome.summary}`);
      } catch (err) {
        if (err instanceof LimitReachedError) {
          await handleLimit(cfg, store, board, task, err, log);
          // Another agent may take over the paused one's job: then the task goes straight back in line.
          const next = decide(store.read(), new Date(), cfg.window, setup);
          if (!next.go) return;
          store.update((s) => {
            const pause = s.paused[err.hit.tool];
            return pause ? { ...s, paused: { ...s.paused, [err.hit.tool]: { ...pause, taskId: undefined } } } : s;
          });
          await board.update(task.pageId, { status: "Ready", blockedReason: null }).catch(() => undefined);
          log(`${task.key}: continuing without ${AGENT_LABELS[err.hit.tool]} · ${describeAgents(next.agents)}`);
          continue;
        }
        if (err instanceof TransientNetworkError) {
          let r!: ReturnType<typeof noteNetworkFailure>;
          store.update((s) => (r = noteNetworkFailure(s, task.pageId, MAX_NETWORK_REQUEUES)).state);
          if (r.requeue) {
            log(`${task.key}: network error after retries (${r.attempt}/${MAX_NETWORK_REQUEUES}), back to Ready for a later run: ${err.message}`);
            await board.update(task.pageId, { status: "Ready", blockedReason: null }).catch(() => undefined);
            log("Stopping this run: the network looks down.");
            return;
          }
          const reason = `Network error ${MAX_NETWORK_REQUEUES + 1} runs in a row, last: ${err.message}`.slice(0, 1800);
          log(`${task.key}: ${reason}`);
          await board.update(task.pageId, { status: "Blocked", blockedReason: reason, touchLastRun: true }).catch(() => undefined);
          await notify(cfg.notify, `nightshift · ${task.key} blocked`, reason.slice(0, 200));
          continue;
        }
        const message = err instanceof Error ? err.message : String(err);
        log(`${task.key}: failed: ${message}`);
        store.update((s) => clearNetworkRetries(s, task.pageId));
        await board.update(task.pageId, { status: "Blocked", blockedReason: message.slice(0, 1800), touchLastRun: true }).catch(() => undefined);
        await notify(cfg.notify, `nightshift · ${task.key} blocked`, message.slice(0, 200));
        if (isEnvironmentError(message)) {
          log("Stopping this run: a required program wasn't found on the schedule's PATH, or the local model server isn't answering. Run `nightshift doctor`, then `nightshift install` again if a program is missing.");
          return;
        }
      }
    }
  } finally {
    store.release();
  }
}

async function handleLimit(cfg: Config, store: StateStore, board: TaskSource, task: { pageId: string; key: string; title: string }, err: LimitReachedError, log: Log): Promise<void> {
  const { hit } = err;
  const untilText = pauseAgent(cfg, store, hit, task.pageId);
  const reason = `Paused (${hit.tool}, ${hit.kind}) ${untilText}. ${hit.reason} No credits were bought; work so far is kept on the branch.`;
  log(`${task.key}: ${reason}`);
  await board.update(task.pageId, { status: "Blocked", blockedReason: reason, touchLastRun: true }).catch(() => undefined);
  await board.comment(task.pageId, reason).catch(() => undefined);
  await notify(cfg.notify, `nightshift paused · ${hit.tool} limit`, `${task.key} "${task.title}": ${hit.reason}`);
}

export const runCommand: Command = {
  name: "run",
  args: "[--dry-run] [--task <NS-12>]",
  summary: "One tick: start Ready tasks while the window and budgets allow (--task: that task first)",
  flags: [{ name: "dry-run" }, { name: "task", value: true }],
  run: (argv) => tick(argv.includes("--dry-run"), flag(argv, "task")),
};
