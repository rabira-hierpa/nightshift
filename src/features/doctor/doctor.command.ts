/** `nightshift doctor`: checks the setup, including what the scheduled job can see. */
import { existsSync } from "node:fs";
import { createContext, type AppContext } from "../../context.js";
import type { Command } from "../../shared/command.js";
import { run } from "../../shared/proc.js";
import { plistPath, SCHEDULE_LABEL } from "../../shared/schedule.js";
import { callClaude } from "../agents/claude.js";
import { callCursor } from "../agents/cursor.js";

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

export async function doctor(live: boolean): Promise<void> {
  const checks: Check[] = [];
  const add = (name: string, ok: boolean, detail: string): void => void checks.push({ name, ok, detail });

  add("node >= 22", Number(process.versions.node.split(".")[0]) >= 22, process.versions.node);
  let ctx: AppContext | undefined;
  try {
    ctx = createContext();
    add("config", true, ctx.configPath);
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
      const ld = await probe("launchctl", ["print", `gui/${uid}/${SCHEDULE_LABEL}`]);
      add("schedule (launchd)", ld.ok, ld.ok ? "loaded" : "not loaded: run scripts/install.sh");
      if (ld.ok) {
        // The schedule runs with launchd's PATH, not this terminal's: check it finds the tools.
        // Read PATH from the job's own plist: launchctl print also lists launchd's default PATH.
        const plist = plistPath(SCHEDULE_LABEL);
        const pathOut = await probe("plutil", ["-extract", "EnvironmentVariables.PATH", "raw", plist]);
        const jobPath = pathOut.ok ? pathOut.out.trim() : undefined;
        const tools = [cfg.claude.command, cfg.cursor.command, "gh", "git"];
        const found = jobPath
          ? await probe("/bin/zsh", ["-lc", `for t in ${tools.map((t) => `'${t}'`).join(" ")}; do command -v "$t" >/dev/null || echo "$t"; done`], process.cwd(), { HOME: process.env.HOME, USER: process.env.USER, PATH: jobPath })
          : undefined;
        const missing = found?.out.trim();
        add("schedule finds the tools", !!jobPath && !!found?.ok && !missing,
          !jobPath ? "the job sets no PATH: run scripts/install.sh again" : missing ? `not on the job's PATH: ${missing.split("\n").join(", ")}; run scripts/install.sh again` : tools.join(", "));
        // Repo hooks and checks may need more (bun, pnpm, flutter...): the job should see what this terminal sees.
        if (jobPath) {
          const jobDirs = new Set(jobPath.split(":"));
          const notInJob = (process.env.PATH ?? "").split(":").filter((d) => d && !jobDirs.has(d) && existsSync(d));
          add("schedule PATH matches this terminal", notInJob.length === 0,
            notInJob.length ? `missing ${notInJob.join(", ")}: git hooks or checks that use them will fail; run scripts/install.sh from this terminal` : "same folders");
        }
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

export const doctorCommand: Command = {
  name: "doctor",
  args: "[--live]",
  summary: "Check setup; --live also sends one tiny prompt to each tool",
  run: (argv) => doctor(argv.includes("--live")),
};
