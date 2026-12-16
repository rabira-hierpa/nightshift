/**
 * The coding agents nightshift can drive, and the three jobs (roles) it gives them.
 * Shared by config, state, the scheduler and the dashboard, so it lives here and not in a feature.
 */

/** claude = Claude Code CLI, cursor = Cursor's CLI, codex = OpenAI Codex CLI, local = any OpenAI-compatible server (Ollama, LM Studio, llama.cpp, vLLM…). */
export const AGENT_IDS = ["claude", "cursor", "codex", "local"] as const;
export type AgentId = (typeof AGENT_IDS)[number];

/** plan and review only read the repo; code writes to it. */
export const ROLES = ["plan", "code", "review"] as const;
export type Role = (typeof ROLES)[number];

export const AGENT_LABELS: Record<AgentId, string> = {
  claude: "Claude Code",
  cursor: "Cursor",
  codex: "Codex",
  local: "Local model",
};

/**
 * Who does each job by default, best first. A role uses the first agent that is installed,
 * enabled and not paused, so one subscription (or one local model) is enough to run everything.
 */
export const DEFAULT_ROLES: Record<Role, AgentId[]> = {
  plan: ["claude", "cursor", "codex", "local"],
  code: ["cursor", "claude", "codex", "local"],
  review: ["claude", "cursor", "codex", "local"],
};

export const isAgentId = (v: unknown): v is AgentId => typeof v === "string" && (AGENT_IDS as readonly string[]).includes(v);
