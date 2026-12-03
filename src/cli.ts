#!/usr/bin/env node
import { dirname, resolve } from "node:path";
import { callClaude } from "./claude.js";
import { defaultConfigPath, loadConfig, loadDotEnv, type Config } from "./config.js";
import { callCursor } from "./cursor.js";
import { LimitReachedError, pauseUntil, type Tool } from "./limits.js";
import { TaskBoard } from "./notion.js";
import { notify } from "./notify.js";
import { runTask } from "./pipeline.js";
import { run } from "./proc.js";
import { StateStore } from "./store.js";
import { decide, refresh, windowEnd, type State } from "./window.js";

const HELP = `nightshift: Notion tasks → Claude Code plans → Cursor codes → PR

Usage:
  nightshift run [--dry-run]     One tick: start Ready tasks while the window and budgets allow
  nightshift status              Window, pauses and the Notion board at a glance
  nightshift resume [tool]       Clear a pause (claude | cursor | all) after you've checked your plan
  nightshift doctor [--live]     Check setup; --live also sends one tiny prompt to each tool
`;

function setup(): { cfg: Config; store: StateStore; board: TaskBoard } {
  const configPath = defaultConfigPath();
  loadDotEnv(resolve(dirname(configPath), ".env"));
  const cfg = loadConfig(configPath);
  const token = process.env[cfg.notion.tokenEnv];
  if (!token) throw new Error(`Set ${cfg.notion.tokenEnv} (Notion integration secret) in .env next to the config.`);
  return { cfg, store: new StateStore(cfg.stateDir), board: new TaskBoard(token, cfg.notion.dataSourceId) };
}

/** Puts tasks that a now-expired pause had parked back in the Ready column. */
async function releaseExpiredPauses(before: State, after: State, board: TaskBoard, log: (m: string) => void): Promise<void> {
  for (const tool of ["claude", "cursor"] as const) {
    const was = before.paused[tool];
    if (was?.taskId && !after.paused[tool]) {
      await board.update(was.taskId, { status: "Ready", blockedReason: null });
      log(`${tool} pause ended; task back to Ready`);
    }
  }
}

async function tick(dryRun: boolean): Promise<void> {
  const { cfg, store, board } = setup();
  if (!store.acquire()) {
    console.log("Another nightshift run is in progress; exiting.");
    return;
  }
  const log = (m: string): void => store.log(m);
  try {
    const before = store.read();
    const refreshed = refresh(before, new Date(), cfg.window);
    await releaseExpiredPauses(before, refreshed, board, log);
    store.write({ ...refreshed, lastTick: new Date().toISOString() });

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
          await handleLimit(cfg, store, board, task.pageId, task.key, task.title, err, log);
          return;
        }
        const message = err instanceof Error ? err.message : String(err);
        log(`${task.key}: failed: ${message}`);
        await board.update(task.pageId, { status: "Blocked", blockedReason: message.slice(0, 1800), touchLastRun: true }).catch(() => undefined);
        await notify(cfg.notify, `nightshift · ${task.key} blocked`, message.slice(0, 200));
        // A missing program fails every task the same way: stop instead of burning the window on them.
        if (/\bENOENT\b/.test(message)) {
          log("Stopping this run: a required program wasn't found. Run `node dist/cli.js doctor`.");
          return;
        }
      }
    }
  } finally {
    store.release();
  }
}

async function handleLimit(cfg: Config, store: StateStore, board: TaskBoard, pageId: string, key: string, title: string, err: LimitReachedError, log: (m: string) => void): Promise<void> {
  const { hit } = err;
  const now = new Date();
  const state = store.read();
  const end = state.window ? windowEnd(state.window, cfg.window.hours) : new Date(now.getTime() + cfg.window.hours * 3600_000);
  const until = pauseUntil(hit, now, end);
  const untilText = until === "manual" ? "until you run `nightshift resume`" : `until ${until.toLocaleString()}, then it continues by itself`;
  store.update((s) => ({ ...s, paused: { ...s.paused, [hit.tool]: { until: until === "manual" ? "manual" : until.toISOString(), reason: hit.reason, taskId: pageId } } }));
  const reason = `Paused (${hit.tool}, ${hit.kind}) ${untilText}. ${hit.reason} No credits were bought; work so far is kept on the branch.`;
  log(`${key}: ${reason}`);
  await board.update(pageId, { status: "Blocked", blockedReason: reason, touchLastRun: true }).catch(() => undefined);
  await board.comment(pageId, reason).catch(() => undefined);
  await notify(cfg.notify, `nightshift paused · ${hit.tool} limit`, `${key} "${title}": ${hit.reason}`);
}

async function status(): Promise<void> {
  const { cfg, store, board } = setup();
  const s = refresh(store.read(), new Date(), cfg.window);
  console.log(`Last tick: ${s.lastTick ?? "never"}`);
  if (s.window) {
    const util = s.window.claudeUtilization === undefined ? "unknown" : `${Math.round(s.window.claudeUtilization * 100)}%`;
    console.log(`Window: started ${new Date(s.window.startedAt).toLocaleString()}, ends ${windowEnd(s.window, cfg.window.hours).toLocaleString()}, ${s.window.tasksStarted}/${cfg.window.maxTasksPerWindow} tasks, Claude usage ${util}`);
  } else console.log("Window: none open (the next task opens one)");
  for (const tool of ["claude", "cursor"] as const) {
    const p = s.paused[tool];
    console.log(`${tool}: ${p ? `paused ${p.until === "manual" ? "until resume" : `until ${new Date(p.until).toLocaleString()}`}: ${p.reason}` : "ok"}`);
  }
  console.log(`Tasks this month: ${s.tasksThisMonth}`);
  console.log("Board:", JSON.stringify(await board.countByStatus()));
}

async function resume(which: string | undefined): Promise<void> {
  const { store, board } = setup();
  const tools: Tool[] = which === "claude" || which === "cursor" ? [which] : ["claude", "cursor"];
  const s = store.read();
  for (const tool of tools) {
    const p = s.paused[tool];
    if (!p) continue;
    if (p.taskId) await board.update(p.taskId, { status: "Ready", blockedReason: null });
    delete s.paused[tool];
    console.log(`${tool}: resumed${p.taskId ? " (its task is Ready again)" : ""}`);
  }
  store.write(s);
}

interface Check {
  name: string;
  ok: boolean;
  detail: string;
}

async function probe(cmd: string, args: string[], cwd = process.cwd(), env?: NodeJS.ProcessEnv): Promise<{ ok: boolean; out: string }> {
  try {
    const r = await run(cmd, args, { cwd, env, timeoutMs: 60_000 });
    return { ok: r.code === 0, out: `${r.stdout}${r.stderr}`.trim() };
  } catch (e) {
    return { ok: false, out: e instanceof Error ? e.message : String(e) };
  }
}

async function doctor(live: boolean): Promise<void> {
  const checks: Check[] = [];
  const add = (name: string, ok: boolean, detail: string): void => void checks.push({ name, ok, detail });

  add("node >= 22", Number(process.versions.node.split(".")[0]) >= 22, process.versions.node);
  let ctx: ReturnType<typeof setup> | undefined;
  try {
    ctx = setup();
    add("config", true, defaultConfigPath());
  } catch (e) {
    add("config", false, e instanceof Error ? e.message : String(e));
  }
  if (ctx) {
    const { cfg, board } = ctx;
    try {
      add("notion", true, `connected to "${await board.ping()}"`);
    } catch (e) {
      add("notion", false, `${e instanceof Error ? e.message : String(e)} (share the Tasks database with your integration)`);
    }

    const cv = await probe(cfg.claude.command, ["--version"]);
    add("claude installed", cv.ok, cv.out.split("\n")[0] ?? "");
    const auth = await probe(cfg.claude.command, ["auth", "status", "--json"]);
    try {
      const a = JSON.parse(auth.out) as { loggedIn?: boolean; authMethod?: string };
      add("claude uses your subscription", a.loggedIn === true && a.authMethod !== "api_key", `loggedIn=${a.loggedIn} authMethod=${a.authMethod} (api_key would bill per token)`);
    } catch {
      add("claude uses your subscription", false, auth.out.slice(0, 200));
    }

    const cur = await probe(cfg.cursor.command, ["--version"]);
    add("cursor CLI installed", cur.ok, cur.out.split("\n")[0] ?? "install: curl https://cursor.com/install -fsS | bash");
    if (cur.ok) {
      const help = (await probe(cfg.cursor.command, ["--help"])).out;
      const missing = cfg.cursor.args.filter((a) => a.startsWith("-") && !help.includes(a));
      add("cursor CLI flags", missing.length === 0, missing.length ? `not in --help: ${missing.join(" ")}; adjust cursor.args` : cfg.cursor.args.join(" "));
      const st = await probe(cfg.cursor.command, ["status"]);
      add("cursor signed in", st.ok && !/not (logged|signed) in/i.test(st.out), st.out.split("\n").slice(0, 2).join(" "));
    }

    const ghAuth = await probe("gh", ["auth", "status"]);
    add("gh signed in", ghAuth.ok, ghAuth.out.split("\n").find((l) => /Logged in/i.test(l))?.trim() ?? ghAuth.out.slice(0, 160));
    for (const app of cfg.apps) {
      const origin = await probe("git", ["-C", app.repoPath, "remote", "get-url", "origin"]);
      add(`repo ${app.name}`, origin.ok, origin.ok ? `${app.repoPath} → ${origin.out}` : `${app.repoPath}: ${origin.out}`);
    }

    if (process.platform === "darwin") {
      const uid = process.getuid?.() ?? 0;
      const ld = await probe("launchctl", ["print", `gui/${uid}/com.rzcodes.nightshift`]);
      add("schedule (launchd)", ld.ok, ld.ok ? "loaded" : "not loaded: run scripts/install.sh");
      if (ld.ok) {
        // The schedule runs with launchd's PATH, not this terminal's: check it finds the tools.
        // Read PATH from the job's own plist: launchctl print also lists launchd's default PATH.
        const plist = `${process.env.HOME}/Library/LaunchAgents/com.rzcodes.nightshift.plist`;
        const pathOut = await probe("plutil", ["-extract", "EnvironmentVariables.PATH", "raw", plist]);
        const jobPath = pathOut.ok ? pathOut.out.trim() : undefined;
        const tools = [cfg.claude.command, cfg.cursor.command, "gh", "git"];
        const found = jobPath
          ? await probe("/bin/zsh", ["-lc", `for t in ${tools.map((t) => `'${t}'`).join(" ")}; do command -v "$t" >/dev/null || echo "$t"; done`], process.cwd(), { HOME: process.env.HOME, USER: process.env.USER, PATH: jobPath })
          : undefined;
        const missing = found?.out.trim();
        add("schedule finds the tools", !!jobPath && !!found?.ok && !missing,
          !jobPath ? "the job sets no PATH: run scripts/install.sh again" : missing ? `not on the job's PATH: ${missing.split("\n").join(", ")}; run scripts/install.sh again` : tools.join(", "));
      }
    }

    if (live) {
      try {
        const r = await callClaude<{ ok: boolean }>(cfg.claude, {
          cwd: cfg.apps[0]!.repoPath,
          prompt: "Reply with ok=true. Do not read any files.",
          schema: { type: "object", properties: { ok: { type: "boolean" } }, required: ["ok"], additionalProperties: false },
          model: cfg.claude.reviewModel,
          onRateLimit: (i) => add("claude window", i.status !== "rejected", `status=${i.status} type=${i.rateLimitType ?? "?"} utilization=${i.utilization ?? "?"}`),
        });
        add("claude live call", r.output.ok === true, "structured output parsed");
      } catch (e) {
        add("claude live call", false, e instanceof Error ? e.message : String(e));
      }
      try {
        await callCursor({ ...cfg.cursor, args: cfg.cursor.args.filter((a) => a !== "--force") }, cfg.apps[0]!.repoPath, "Reply with the single word OK. Do not read or change any files.");
        add("cursor live call", true, "completed");
      } catch (e) {
        add("cursor live call", false, e instanceof Error ? e.message : String(e));
      }
    }
  }

  for (const c of checks) console.log(`${c.ok ? "✔" : "✘"} ${c.name}: ${c.detail}`);
  console.log(`
Billing switches only you can set (nightshift can't read them):
  • Claude: claude.ai → Settings → Usage → turn "Usage credits" OFF.
  • Cursor: dashboard → Spending → turn on-demand usage OFF (on The X Subscription: grok.com/dashboard/billing → monthly additional usage limit → 0).
With both off, a limit makes the tools refuse instead of charge, and nightshift pauses and tells you.`);
  if (checks.some((c) => !c.ok)) process.exitCode = 1;
}

async function main(): Promise<void> {
  if (process.env.NIGHTSHIFT === "1") {
    console.error("nightshift refuses to run inside one of its own agent sessions.");
    process.exit(2);
  }
  const [cmd, ...rest] = process.argv.slice(2);
  switch (cmd) {
    case "run":
      return tick(rest.includes("--dry-run"));
    case "status":
      return status();
    case "resume":
      return resume(rest[0]);
    case "doctor":
      return doctor(rest.includes("--live"));
    default:
      console.log(HELP);
  }
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
