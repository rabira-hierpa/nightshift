/** `nightshift doctor`: checks the setup, including what the scheduled job can see. */
import { existsSync, readFileSync } from "node:fs";
import { arch, homedir, platform, release } from "node:os";
import { delimiter, dirname, resolve } from "node:path";
import { createContext, type AppContext } from "../../context.js";
import { AGENT_LABELS, ROLES } from "../../shared/agents.js";
import type { Command } from "../../shared/command.js";
import { defaultConfigPath, loadConfig, packageVersion, parseDotEnv, type Config } from "../../shared/config.js";
import { findOnPath, probe } from "../../shared/proc.js";
import { checkSignIn } from "../agents/signin.js";
import { detectAgents, driver, modelFor, resolveRoles } from "../agents/registry.js";
import { findBrowser } from "../screenshots/capture.js";
import { pickScheduler } from "../schedule/index.js";
import { SCHEDULE_LABEL } from "../schedule/names.js";
import { snapshot } from "../status/snapshot.js";
import { GIT_NO_PROMPT_ENV, identityHint, remoteAccess, scheduledNodeCheck, subscriptionCheck } from "./checks.js";
import type { Check } from "./checklist.js";
import { buildReport, stallLine } from "./report.js";

const message = (e: unknown): string => (e instanceof Error ? e.message : String(e));

export async function collectChecks(live: boolean): Promise<Check[]> {
  const checks: Check[] = [];
  const add = (name: string, ok: boolean, detail: string, info = false): void => void checks.push({ name, ok, detail, info });

  add("node >= 22", Number(process.versions.node.split(".")[0]) >= 22, process.versions.node);
  let ctx: AppContext | undefined;
  try {
    ctx = createContext();
    add("config", true, ctx.configPath);
  } catch (e) {
    add("config", false, message(e));
  }
  if (ctx) {
    const { cfg, board } = ctx;
    const kind = cfg.source.type;
    const taskHint = kind === "github" ? "(gh must be signed in with access to each app's repo)" : kind === "markdown" ? "(run nightshift setup --source markdown)" : "(share the Tasks database with your integration)";
    try {
      add(`tasks (${kind})`, true, `connected: ${await board.ping()}`);
    } catch (e) {
      add(`tasks (${kind})`, false, `${message(e)} ${taskHint}`);
    }

    // Agents: one is enough. Missing ones are information, not failures.
    const agents = await detectAgents(cfg);
    for (const a of agents) add(`agent ${a.label}`, a.available, a.detail, !a.available);
    const usable = new Set(agents.filter((a) => a.available).map((a) => a.id));
    const { assignment, missing } = resolveRoles(cfg.roles, (id) => usable.has(id));
    for (const role of ROLES) {
      const id = assignment[role];
      add(`${role} job`, !!id, id ? `${AGENT_LABELS[id]} · ${modelFor(cfg, id, role) ?? "default model"}` : `no usable agent among ${cfg.roles[role].join(", ")}`);
    }
    if (missing.length) add("agents", false, "install or enable one of Claude Code, Cursor CLI, Codex CLI, or a local model server (see README)");

    const snap = snapshot(cfg, ctx.store);
    add(
      "claude 5-hour usage",
      true,
      snap.window?.claudeUtilization === undefined
        ? "not reported yet"
        : `${Math.round(snap.window.claudeUtilization * 100)}% (stops at ${Math.round(cfg.window.stopAtUtilization * 100)}%)`,
      true,
    );
    add(
      "claude weekly usage",
      true,
      snap.claudeWeekly
        ? `${Math.round(snap.claudeWeekly.utilization * 100)}% of ${snap.claudeWeekly.type ?? "weekly"}${snap.claudeWeekly.resetsAt ? `, resets ${new Date(snap.claudeWeekly.resetsAt).toLocaleString()}` : ""} (reserve from ${Math.round(cfg.window.weeklyMaxUtilization * 100)}%)`
        : "not reported yet",
      true,
    );

    if (usable.has("claude")) {
      const s = (await checkSignIn(cfg, "claude"))!;
      add("claude signed in", s.signedIn, s.detail);
      if (s.signedIn) {
        const sub = subscriptionCheck(s.authMethod);
        add("claude uses your subscription", sub.ok, sub.detail);
      }
    }
    if (usable.has("cursor")) {
      const c = cfg.agents.cursor;
      const help = (await probe(c.command, ["--help"])).out;
      const missingFlags = c.args.filter((a) => a.startsWith("-") && !help.includes(a));
      add("cursor CLI flags", missingFlags.length === 0, missingFlags.length ? `not in --help: ${missingFlags.join(" ")}; adjust agents.cursor.args` : c.args.join(" "));
      const s = (await checkSignIn(cfg, "cursor"))!;
      add("cursor signed in", s.signedIn, s.detail);
    }
    if (usable.has("codex")) {
      const c = cfg.agents.codex;
      const help = (await probe(c.command, ["exec", "--help"])).out;
      const missingFlags = [...c.args.filter((a) => a.startsWith("-") && !help.includes(a)), ...(!help.includes("--sandbox") ? ["--sandbox"] : [])];
      add("codex CLI flags", missingFlags.length === 0, missingFlags.length ? `not in --help: ${missingFlags.join(" ")}; adjust agents.codex.args` : c.args.join(" "));
      const s = (await checkSignIn(cfg, "codex"))!;
      add("codex signed in", s.signedIn, s.detail);
      if (s.signedIn) add("codex uses your subscription", s.authMethod !== "api_key", `${s.detail} (an API key would bill per token; run \`codex login\` with ChatGPT)`);
    }

    const ghAuth = await probe("gh", ["auth", "status"]);
    add("gh signed in", ghAuth.ok, ghAuth.out.split("\n").find((l) => /Logged in/i.test(l))?.trim() ?? ghAuth.out.slice(0, 160));
    for (const app of cfg.apps) {
      const origin = await probe("git", ["-C", app.repoPath, "remote", "get-url", "origin"]);
      add(`repo ${app.name}`, origin.ok, origin.ok ? `${app.repoPath} → ${origin.out}` : `${app.repoPath}: ${origin.out}`);
      if (origin.ok) {
        const reach = await probe("git", ["-C", app.repoPath, "ls-remote", "origin", "HEAD"], {
          env: { ...process.env, ...GIT_NO_PROMPT_ENV, GIT_SSH_COMMAND: process.env.GIT_SSH_COMMAND ?? "ssh -o BatchMode=yes" },
          timeoutMs: 20_000,
        });
        const ra = remoteAccess(reach);
        add(`git reaches ${app.name} origin`, ra.ok, ra.ok ? "no prompt needed" : ra.detail);

        const nameProbe = await probe("git", ["-C", app.repoPath, "config", "user.name"]);
        const emailProbe = await probe("git", ["-C", app.repoPath, "config", "user.email"]);
        const name = nameProbe.ok ? nameProbe.out : "";
        const email = emailProbe.ok ? emailProbe.out : "";
        const hint = identityHint(name, email);
        if (hint) add(`git identity ${app.name}`, false, hint, true);
        else add(`git identity ${app.name}`, true, `${name} <${email}>`);
      }
    }

    const shotApps = cfg.apps.filter((a) => a.screenshots);
    const browser = findBrowser(shotApps.find((a) => a.screenshots?.browserCommand)?.screenshots?.browserCommand);
    add("browser (screenshots)", !!browser || shotApps.length === 0, browser ?? (shotApps.length ? "no Chrome/Chromium/Edge found; before/after screenshots will be skipped (set apps[].screenshots.browserCommand)" : "none found (only needed for apps[].screenshots)"), shotApps.length === 0);

    // The schedule runs with its own PATH, not this terminal's: check it finds the tools.
    try {
      const scheduler = await pickScheduler();
      const st = await scheduler.status(SCHEDULE_LABEL);
      add(`schedule (${scheduler.name})`, st.installed, st.detail);
      const nodeExists = !!st.jobNode && existsSync(st.jobNode);
      const nodeVersion = nodeExists ? (await probe(st.jobNode!, ["--version"], { timeoutMs: 10_000 })).out.trim() : undefined;
      const sn = scheduledNodeCheck({ installed: st.installed, jobNode: st.jobNode, exists: nodeExists, version: nodeVersion || undefined, currentVersion: process.versions.node });
      add("scheduled node exists", sn.ok, sn.detail, sn.info);
      if (st.installed && st.jobPath !== undefined) {
        const tools = ["git", "gh", ...(["claude", "cursor", "codex"] as const).filter((id) => usable.has(id)).map((id) => cfg.agents[id].command)];
        const notFound = tools.filter((t) => !findOnPath(t, st.jobPath));
        add("schedule finds the tools", notFound.length === 0, notFound.length ? `not on the job's PATH: ${notFound.join(", ")}; run \`nightshift install\` again` : tools.join(", "));
        // Repo hooks and checks may need more (bun, pnpm, flutter...): the job should see what this terminal sees.
        const jobDirs = new Set(st.jobPath.split(delimiter));
        const notInJob = (process.env.PATH ?? "").split(delimiter).filter((d) => d && !jobDirs.has(d) && existsSync(d));
        add("schedule PATH matches this terminal", notInJob.length === 0, notInJob.length ? `missing ${notInJob.join(", ")}: git hooks or checks that use them will fail; run \`nightshift install\` from this terminal` : "same folders");
      }
    } catch (e) {
      add("schedule", false, message(e));
    }

    if (live) {
      const cwd = cfg.apps[0]!.repoPath;
      const schema = { type: "object", properties: { ok: { type: "boolean" } }, required: ["ok"], additionalProperties: false };
      for (const id of usable) {
        try {
          const r = await driver(cfg, id).ask<{ ok: boolean }>({
            cwd,
            role: "review",
            schema,
            prompt: "Reply with ok=true. Do not read or change any files.",
            model: modelFor(cfg, id, "review"),
            onClaudeRateLimit: (i) =>
              add(
                i.rateLimitType?.startsWith("seven_day") ? "claude weekly" : "claude window",
                i.status !== "rejected",
                `status=${i.status} type=${i.rateLimitType ?? "?"} utilization=${i.utilization ?? "?"}`,
              ),
          });
          add(`${AGENT_LABELS[id]} live call`, r.ok === true, "structured answer parsed");
        } catch (e) {
          add(`${AGENT_LABELS[id]} live call`, false, message(e));
        }
      }
    }
  }

  return checks;
}

export async function doctor(live: boolean): Promise<void> {
  const checks = await collectChecks(live);
  for (const c of checks) console.log(`${c.ok ? "✔" : c.info ? "–" : "✘"} ${c.name}: ${c.detail}`);
  console.log(`
Billing switches only you can set (nightshift can't read them):
  • Claude: claude.ai → Settings → Usage → turn "Usage credits" OFF.
  • Cursor: dashboard → Spending → turn on-demand usage OFF.
  • Codex: chatgpt.com → Codex usage settings → don't buy or keep extra credits.
  • Local models: free on your own machine. A hosted OpenAI-compatible API is refused unless agents.local.allowRemote is true, because it can bill per token.
With these off, a limit makes the tools refuse instead of charge, and nightshift pauses and tells you.`);
  const stall = stallLine(checks);
  if (stall) console.log(`\n${stall}`);
  if (checks.some((c) => !c.ok && !c.info)) process.exitCode = 1;
}

export async function doctorReport(
  deps: { collect?: () => Promise<Check[]>; configPath?: string; home?: string } = {},
): Promise<string> {
  const configPath = deps.configPath ?? defaultConfigPath();
  const home = deps.home ?? homedir();
  const envPath = resolve(dirname(configPath), ".env");
  let env: { found: boolean; keys: { key: string; set: boolean }[] } | undefined;
  let secrets: string[] = [];
  if (existsSync(envPath)) {
    try {
      const entries = parseDotEnv(readFileSync(envPath, "utf8"));
      env = { found: true, keys: entries.map((e) => ({ key: e.key, set: e.value !== "" })) };
      secrets = entries.map((e) => e.value).filter((v) => v.length >= 4);
    } catch {
      env = { found: false, keys: [] };
    }
  } else {
    env = { found: false, keys: [] };
  }

  let cfg: Config | undefined;
  let configError: string | undefined;
  try {
    cfg = loadConfig(configPath);
  } catch (e) {
    configError = message(e);
  }

  const appNames = cfg?.apps.map((a) => a.name) ?? [];
  const agentVersions: { label: string; version?: string; note?: string }[] = [];
  if (cfg) {
    for (const id of ["claude", "cursor", "codex"] as const) {
      const label = AGENT_LABELS[id];
      if (!cfg.agents[id].enabled) {
        agentVersions.push({ label, note: "turned off" });
        continue;
      }
      const command = cfg.agents[id].command;
      if (!findOnPath(command)) {
        agentVersions.push({ label, note: "not found" });
        continue;
      }
      const probed = await probe(command, ["--version"], { timeoutMs: 5000 });
      const version = /\d+\.\d+(?:\.\d+)?(?:[-+.][\w.]+)?/.exec(probed.out)?.[0] ?? "unknown";
      agentVersions.push({ label, version });
    }
    agentVersions.push({ label: AGENT_LABELS.local, note: cfg.agents.local.enabled ? "enabled" : "turned off" });
  }

  let checks: Check[];
  try {
    checks = await (deps.collect ?? (() => collectChecks(false)))();
  } catch (e) {
    checks = [{ name: "doctor", ok: false, detail: message(e) }];
  }

  return buildReport({
    version: packageVersion(),
    os: `${platform()} ${release()} (${arch()})`,
    node: process.versions.node,
    agentVersions,
    appNames,
    env,
    secrets,
    home,
    checks,
    configError,
  });
}

export const doctorCommand: Command = {
  name: "doctor",
  args: "[--live] [--report]",
  summary: "Check setup; --live also sends one tiny prompt to each available agent; --report prints a redacted block to paste into an issue",
  flags: [{ name: "live" }, { name: "report" }],
  run: (argv) => (argv.includes("--report") ? doctorReport().then((text) => console.log(text)) : doctor(argv.includes("--live"))),
};
