/**
 * One way to drive any agent, which agents are usable on this machine, and who does each job.
 * The pipeline only talks to AgentDriver, so adding an agent means one driver here.
 */
import { AGENT_IDS, AGENT_LABELS, ROLES, type AgentId, type Role } from "../../shared/agents.js";
import type { Config } from "../../shared/config.js";
import { findOnPath } from "../../shared/proc.js";
import { callClaude } from "./claude.js";
import { callCodex } from "./codex.js";
import { callCursor } from "./cursor.js";
import { conform, extractJson, jsonInstructions } from "./json.js";
import type { ClaudeRateLimitInfo } from "./limits.js";
import { assertEndpointAllowed, callLocal, listLocalModels } from "./local.js";

export interface AskCall {
  cwd: string;
  prompt: string;
  /** JSON Schema of the answer. */
  schema: object;
  role: "plan" | "review";
  model?: string;
  onClaudeRateLimit?: (info: ClaudeRateLimitInfo) => void;
}

export interface EditCall {
  cwd: string;
  prompt: string;
  model?: string;
  onClaudeRateLimit?: (info: ClaudeRateLimitInfo) => void;
}

export interface AgentDriver {
  id: AgentId;
  label: string;
  /** Read-only: look at the repo and answer in the schema's shape. */
  ask<T>(call: AskCall): Promise<T>;
  /** Change the code in cwd. */
  edit(call: EditCall): Promise<{ summary: string }>;
}

export function driver(cfg: Config, id: AgentId): AgentDriver {
  const label = AGENT_LABELS[id];
  switch (id) {
    case "claude":
      return {
        id,
        label,
        ask: async <T>(c: AskCall) => (await callClaude<T>(cfg.agents.claude, { cwd: c.cwd, prompt: c.prompt, schema: c.schema, model: c.model, onRateLimit: c.onClaudeRateLimit })).output,
        edit: async (c) => ({ summary: (await callClaude(cfg.agents.claude, { cwd: c.cwd, prompt: c.prompt, write: true, model: c.model, onRateLimit: c.onClaudeRateLimit })).text }),
      };
    case "cursor":
      return {
        id,
        label,
        ask: async <T>(c: AskCall) => {
          const r = await callCursor(cfg.agents.cursor, { cwd: c.cwd, prompt: `${c.prompt}\n${jsonInstructions(c.schema)}`, model: c.model, readOnly: c.role === "plan" ? "plan" : "ask" });
          return conform<T>(extractJson(r.summary), c.schema);
        },
        edit: (c) => callCursor(cfg.agents.cursor, { cwd: c.cwd, prompt: c.prompt, model: c.model }),
      };
    case "codex":
      return {
        id,
        label,
        ask: async <T>(c: AskCall) => {
          const r = await callCodex(cfg.agents.codex, { cwd: c.cwd, prompt: `${c.prompt}\n${jsonInstructions(c.schema)}`, model: c.model, readOnly: true });
          return conform<T>(extractJson(r.summary), c.schema);
        },
        edit: (c) => callCodex(cfg.agents.codex, { cwd: c.cwd, prompt: c.prompt, model: c.model }),
      };
    case "local":
      return {
        id,
        label,
        ask: async <T>(c: AskCall) => (await callLocal<T>(cfg.agents.local, { cwd: c.cwd, prompt: c.prompt, schema: c.schema, model: c.model })).output as T,
        edit: async (c) => ({ summary: (await callLocal(cfg.agents.local, { cwd: c.cwd, prompt: c.prompt, model: c.model })).summary }),
      };
  }
}

/** The model an agent uses for a role: its per-role choice, else (local) its default, else the tool's own default. */
export function modelFor(cfg: Config, id: AgentId, role: Role): string | undefined {
  const a = cfg.agents[id];
  return a.models[role] ?? (id === "local" ? cfg.agents.local.model : undefined);
}

export interface AgentStatus {
  id: AgentId;
  label: string;
  enabled: boolean;
  /** Installed (CLIs) or answering (local server). */
  available: boolean;
  detail: string;
  /** Local server only: the models it lists. */
  models?: string[];
}

/** Which agents this machine can use right now. Cheap: a PATH lookup per CLI, one short request to a local server. */
export async function detectAgents(cfg: Config, opts: { path?: string; timeoutMs?: number } = {}): Promise<AgentStatus[]> {
  return Promise.all(
    AGENT_IDS.map(async (id): Promise<AgentStatus> => {
      const label = AGENT_LABELS[id];
      const enabled = cfg.agents[id].enabled;
      if (!enabled) return { id, label, enabled, available: false, detail: "turned off" };
      if (id === "local") {
        try {
          assertEndpointAllowed(cfg.agents.local);
          const models = await listLocalModels(cfg.agents.local, opts.timeoutMs ?? 3000);
          const chosen = cfg.agents.local.model ?? models[0];
          return { id, label, enabled, available: models.length > 0 || !!cfg.agents.local.model, detail: models.length ? `${cfg.agents.local.baseUrl} · ${models.length} model(s) · using ${chosen}` : `${cfg.agents.local.baseUrl} lists no models`, models };
        } catch (e) {
          return { id, label, enabled, available: false, detail: e instanceof Error ? e.message.replace(/ ECONNREFUSED$/, "") : String(e) };
        }
      }
      const command = cfg.agents[id].command;
      const found = findOnPath(command, opts.path);
      return { id, label, enabled, available: !!found, detail: found ?? `${command} not found on PATH` };
    }),
  );
}

export interface RoleAssignment {
  assignment: Partial<Record<Role, AgentId>>;
  /** Roles no usable agent can take. */
  missing: Role[];
}

/** Each role gets the first usable agent in its preference list. Pure, so it is unit-tested. */
export function resolveRoles(roles: Record<Role, AgentId[]>, usable: (id: AgentId) => boolean): RoleAssignment {
  const assignment: Partial<Record<Role, AgentId>> = {};
  const missing: Role[] = [];
  for (const role of ROLES) {
    const id = roles[role].find(usable);
    if (id) assignment[role] = id;
    else missing.push(role);
  }
  return { assignment, missing };
}
