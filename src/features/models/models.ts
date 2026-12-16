/**
 * Who does each job (plan, code, review) and with which model. Stored in the config:
 * roles.<role> is the agent order; agents.<agent>.models.<role> the model (unset = the tool's default).
 */
import { AGENT_IDS, isAgentId, ROLES, type AgentId, type Role } from "../../shared/agents.js";
import { defaultConfigPath, parseConfig, readRawConfig, writeRawConfig, type Config } from "../../shared/config.js";
import { run } from "../../shared/proc.js";
import { listLocalModels } from "../agents/local.js";

export interface ModelChoice {
  id: string;
  label: string;
}

/** Claude Code's model aliases (they follow the newest model of each family) plus pinned ids. */
export const CLAUDE_MODELS: ModelChoice[] = [
  { id: "opus", label: "Opus (latest) · deepest, uses the most of your plan" },
  { id: "sonnet", label: "Sonnet (latest) · balanced" },
  { id: "haiku", label: "Haiku (latest) · fastest, lightest on usage" },
  { id: "opusplan", label: "Opus plan mode, Sonnet otherwise" },
  { id: "claude-fable-5-2", label: "Fable 5.2 (pinned)" },
  { id: "claude-opus-5-5", label: "Opus 5.5 (pinned)" },
  { id: "claude-sonnet-5-5", label: "Sonnet 5.5 (pinned)" },
  { id: "claude-haiku-5-5", label: "Haiku 5.5 (pinned)" },
];

export interface AgentSettings {
  roles: Record<Role, AgentId[]>;
  models: Record<AgentId, Partial<Record<Role, string>>>;
  localDefault?: string;
}

export function currentSettings(cfg: Config): AgentSettings {
  const models = Object.fromEntries(AGENT_IDS.map((id) => [id, { ...cfg.agents[id].models }])) as AgentSettings["models"];
  return { roles: cfg.roles, models, localDefault: cfg.agents.local.model };
}

/** Parses `cursor-agent models` output: "id - Label" lines. Pure, so it is unit-tested. */
export function parseCursorModels(text: string): ModelChoice[] {
  const out: ModelChoice[] = [];
  for (const line of text.split("\n")) {
    const m = /^\s*([A-Za-z0-9][\w.\-[\]=,]*)\s+-\s+(.+?)\s*$/.exec(line.replace(/[​‌‍]/g, ""));
    if (m) out.push({ id: m[1]!, label: m[2]!.replace(/\s*\((current, )?default\)|\s*\(current\)/g, "").trim() });
  }
  return out;
}

let cursorCache: { at: number; models: ModelChoice[] } | undefined;

/** The models this Cursor account offers, from the CLI itself (cached for 10 minutes). */
export async function cursorModels(cfg: Config): Promise<ModelChoice[]> {
  if (cursorCache && Date.now() - cursorCache.at < 600_000) return cursorCache.models;
  const res = await run(cfg.agents.cursor.command, ["models"], { cwd: process.cwd(), timeoutMs: 30_000 });
  const models = parseCursorModels(res.stdout);
  if (models.length) cursorCache = { at: Date.now(), models };
  return models;
}

/** The choices for each agent. Failures give an empty list (the agent may not be installed or running). */
export async function modelChoices(cfg: Config): Promise<Record<AgentId, ModelChoice[]>> {
  const [cursor, local] = await Promise.all([
    cfg.agents.cursor.enabled ? cursorModels(cfg).catch(() => []) : Promise.resolve([]),
    cfg.agents.local.enabled ? listLocalModels(cfg.agents.local, 3000).then((ms) => ms.map((id) => ({ id, label: id })), () => []) : Promise.resolve([]),
  ]);
  return { claude: CLAUDE_MODELS, cursor, codex: [], local };
}

/**
 * One `--plan`/`--code`/`--review` value. Pure, so it is unit-tested.
 *   "claude:opus"     → claude first for the role, using opus
 *   "cursor"          → cursor first, its model unchanged
 *   "local:qwen3:8b"  → local first, using qwen3:8b (only the first colon splits)
 *   "sonnet"          → the model for the role's current first agent
 *   "default"         → clear that model
 */
export function parseRoleValue(value: string, currentFirst: AgentId): { agent: AgentId; makeFirst: boolean; model?: string | null } {
  const v = value.trim();
  const i = v.indexOf(":");
  const head = i < 0 ? v : v.slice(0, i);
  if (isAgentId(head)) {
    if (i < 0) return { agent: head, makeFirst: true };
    const m = v.slice(i + 1).trim();
    return { agent: head, makeFirst: true, model: !m || m === "default" ? null : m };
  }
  return { agent: currentFirst, makeFirst: false, model: !v || v === "default" ? null : v };
}

type Raw = { roles?: Partial<Record<Role, AgentId[]>>; agents?: Partial<Record<AgentId, { models?: Partial<Record<Role, string>> } & Record<string, unknown>>> };

function setModel(raw: Raw, agent: AgentId, role: Role, model: string | null): void {
  raw.agents ??= {};
  const a = (raw.agents[agent] ??= {});
  const models = (a.models ??= {});
  if (model === null) delete models[role];
  else models[role] = model;
}

/** Applies CLI values per role (see parseRoleValue) to the config file. */
export function saveRoleValues(change: Partial<Record<Role, string>>, path = defaultConfigPath()): Config {
  const raw = readRawConfig(path) as Raw;
  for (const role of ROLES) {
    const value = change[role];
    if (value === undefined) continue;
    const order = raw.roles?.[role] ?? parseConfig(raw).roles[role];
    const p = parseRoleValue(value, order[0]!);
    if (p.makeFirst) {
      raw.roles ??= {};
      raw.roles[role] = [p.agent, ...order.filter((a) => a !== p.agent)];
    }
    if (p.model !== undefined) setModel(raw, p.agent, role, p.model);
  }
  return writeRawConfig(raw, path);
}

/** Saves the dashboard's form: the full role orders and every agent's per-role models. */
export function saveAgentSettings(change: Partial<AgentSettings>, path = defaultConfigPath()): Config {
  const raw = readRawConfig(path) as Raw & { agents?: { local?: Record<string, unknown> } };
  if (change.roles) {
    raw.roles ??= {};
    for (const role of ROLES) {
      const order = change.roles[role];
      if (!order) continue;
      const clean = [...new Set(order.filter(isAgentId))];
      if (!clean.length) throw new Error(`${role}: pick at least one agent`);
      raw.roles[role] = clean;
    }
  }
  if (change.models) {
    for (const id of AGENT_IDS) {
      for (const role of ROLES) {
        const m = change.models[id]?.[role];
        if (m !== undefined) setModel(raw, id, role, m.trim() && m.trim() !== "default" ? m.trim() : null);
      }
    }
  }
  if (change.localDefault !== undefined) {
    raw.agents ??= {};
    const local = (raw.agents.local ??= {});
    const m = change.localDefault.trim();
    if (m) local.model = m;
    else delete local.model;
  }
  return writeRawConfig(raw, path);
}

