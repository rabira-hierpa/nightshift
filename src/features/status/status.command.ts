/** `nightshift status`: the window, the agents, pauses and the task board at a glance. */
import { createContext } from "../../context.js";
import { AGENT_LABELS, ROLES, type AgentId } from "../../shared/agents.js";
import type { Command } from "../../shared/command.js";
import { checkSignIn } from "../agents/signin.js";
import { detectAgents, modelFor, resolveRoles } from "../agents/registry.js";
import { overnightReport } from "./report.js";
import { snapshot } from "./snapshot.js";

async function status(): Promise<void> {
  const { cfg, store, board } = createContext();
  const s = snapshot(cfg, store);
  console.log(`Last tick: ${s.lastTick ? new Date(s.lastTick).toLocaleString() : "never"}${s.runningPid ? ` (running now, pid ${s.runningPid})` : ""}`);
  if (s.window) {
    const util = s.window.claudeUtilization === undefined ? "unknown" : `${Math.round(s.window.claudeUtilization * 100)}%`;
    console.log(`Window: started ${new Date(s.window.startedAt).toLocaleString()}, ends ${new Date(s.window.endsAt).toLocaleString()}, ${s.window.tasksStarted}${s.window.maxTasks ? `/${s.window.maxTasks}` : ""} task(s) started, Claude 5-hour usage ${util}`);
  } else console.log("Window: none open (the next task opens one)");
  {
    const util = s.claudeWeekly === undefined ? "unknown" : `${Math.round(s.claudeWeekly.utilization * 100)}%`;
    const resetsAt = s.claudeWeekly?.resetsAt ? `, resets ${new Date(s.claudeWeekly.resetsAt).toLocaleString()}` : "";
    const stop =
      s.weeklyMaxUtilization >= 1 ? "no reserve" : `new Claude jobs stop at ${Math.round(s.weeklyMaxUtilization * 100)}%`;
    console.log(`Claude weekly: ${util}${resetsAt}; ${stop}`);
  }

  const agents = await detectAgents(cfg);
  const signIns = new Map(await Promise.all(agents.filter((a) => a.available).map(async (a) => [a.id, await checkSignIn(cfg, a.id)] as const)));
  const signedOut = (id: AgentId) => signIns.get(id)?.signedIn === false;
  console.log("\nAgents:");
  for (const a of agents) {
    const p = s.pauses.find((x) => x.tool === a.id);
    const state = !a.enabled ? "off" : !a.available ? "unavailable" : signedOut(a.id) ? "signed out" : p ? `paused ${p.until === "manual" ? "until `nightshift resume`" : `until ${new Date(p.until).toLocaleString()}`}` : "ready";
    console.log(`  ${a.label.padEnd(12)} ${state.padEnd(12)} ${p ? p.reason : signedOut(a.id) ? signIns.get(a.id)!.detail : a.detail}`);
  }
  const usable = new Set(agents.filter((a) => a.available && !signedOut(a.id) && !s.pauses.some((p) => p.tool === a.id)).map((a) => a.id));
  const { assignment, missing } = resolveRoles(cfg.roles, (id) => usable.has(id));
  console.log("\nJobs:");
  for (const role of ROLES) {
    const id = assignment[role];
    console.log(`  ${role.padEnd(7)} ${id ? `${AGENT_LABELS[id]}${modelFor(cfg, id, role) ? ` (${modelFor(cfg, id, role)})` : ""}` : "nobody available"}   order: ${cfg.roles[role].join(" → ")}`);
  }
  if (missing.length) console.log(`  Tasks won't start until something can ${missing.join(", ")}.`);
  console.log(`\nTasks this month: ${s.tasksThisMonth}`);
  const tasks = await board.listTasks();
  const counts: Record<string, number> = {};
  for (const t of tasks) counts[t.status] = (counts[t.status] ?? 0) + 1;
  console.log(`Tasks (${cfg.source.type}):`, JSON.stringify(counts));
  console.log(`\n${overnightReport(tasks).join("\n")}`);
}

export const statusCommand: Command = { name: "status", summary: "Window, agents, pauses and the task board at a glance", flags: [], run: () => status() };
