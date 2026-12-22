/** Pure checklist builder: doctor checks + last-run age → items with one fix hint each. */
import { STALL_ISSUE_URL } from "./links.js";

export interface Check {
  name: string;
  ok: boolean;
  detail: string;
  /** Not a failure: shown with a dash, doesn't fail the exit code. */
  info?: boolean;
}

export type CheckState = "ok" | "fail" | "info";

export interface ChecklistItem {
  name: string;
  state: CheckState;
  detail: string;
  /** One fix hint, only when state !== "ok". May contain `backticked` commands. */
  hint?: string;
}

export interface Checklist {
  items: ChecklistItem[];
  counts: { ok: number; fail: number; info: number };
  allGreen: boolean;
  checkedAt: string;
  lastRunAt?: string;
  /** Set when anything is red: the Setup stalled issue form. */
  stallUrl?: string;
}

export const STALE_RUN_MS = 48 * 3600_000;

export function formatAge(ms: number): string {
  if (ms < 60_000) return "just now";
  if (ms < 60 * 60_000) return `${Math.floor(ms / 60_000)}m ago`;
  if (ms < 24 * 60 * 60_000) return `${Math.floor(ms / (60 * 60_000))}h ago`;
  return `${Math.floor(ms / (24 * 60 * 60_000))}d ago`;
}

export function fixHint(c: Check): string | undefined {
  if (c.ok) return undefined;
  const { name } = c;
  if (name === "node >= 22") return "Install Node.js 22 or newer, then run `nightshift install` again.";
  if (name === "config") return "Run `nightshift setup` to create or fix the config.";
  if (name.startsWith("tasks (github)")) return "Run `gh auth login` and make sure gh can see each app's repo.";
  if (name === "tasks (markdown)") return "Run `nightshift setup --source markdown`.";
  if (name.startsWith("tasks (")) return "Share the Tasks database with your Notion integration.";
  if (name.endsWith(" job") || name === "agents") {
    return "Install or turn on Claude Code, Cursor CLI, Codex or a local model (Settings → Agents & jobs).";
  }
  if (name === "claude signed in") return "Run `claude` once and sign in with your subscription.";
  if (name === "claude uses your subscription") {
    return "Unset ANTHROPIC_API_KEY and sign in with `claude`, so runs use your subscription instead of per-token billing.";
  }
  if (name === "codex signed in") return "Run `codex login` with your ChatGPT account.";
  if (name === "codex uses your subscription") {
    return "Sign in with `codex login` using ChatGPT, not an API key, so runs use your plan instead of per-token billing.";
  }
  if (name === "gh signed in") return "Run `gh auth login`.";
  if (name.startsWith("repo ")) {
    return "Check this app's repoPath in Settings → Apps: it must be a git clone with an origin remote.";
  }
  if (name === "scheduled node exists") return "Run `nightshift install` again from this terminal, so the schedule uses a node that exists.";
  if (name === "schedule" || name.startsWith("schedule (")) {
    return "Run `nightshift install` to schedule the nightly runs.";
  }
  if (name.startsWith("schedule ")) {
    return "Run `nightshift install` again from a terminal where git, gh and your agents work.";
  }
  return c.detail;
}

export function buildChecklist(checks: Check[], opts: { lastRunAt?: string; now?: Date }): Checklist {
  const now = opts.now ?? new Date();
  const items: ChecklistItem[] = checks.map((c) => {
    const hint = fixHint(c);
    const item: ChecklistItem = {
      name: c.name,
      detail: c.detail,
      state: c.ok ? "ok" : c.info ? "info" : "fail",
    };
    if (hint !== undefined && hint !== c.detail) item.hint = hint;
    return item;
  });

  if (!items.some((it) => it.name === "schedule" || it.name.startsWith("schedule"))) {
    items.push({ name: "schedule", state: "info", detail: "not checked: fix the config first" });
  }

  if (!opts.lastRunAt) {
    items.push({
      name: "last run",
      state: "info",
      detail: "no runs yet",
      hint: "Move a task to Ready, or press Run now.",
    });
  } else {
    const age = now.getTime() - new Date(opts.lastRunAt).getTime();
    if (age <= STALE_RUN_MS) {
      items.push({ name: "last run", state: "ok", detail: formatAge(age) });
    } else {
      items.push({
        name: "last run",
        state: "fail",
        detail: formatAge(age),
        hint: "No run for a while: check the schedule line above and the Live log.",
      });
    }
  }

  const rank: Record<CheckState, number> = { fail: 0, info: 1, ok: 2 };
  items.sort((a, b) => rank[a.state] - rank[b.state]);

  const counts = { ok: 0, fail: 0, info: 0 };
  for (const it of items) counts[it.state]++;

  return {
    items,
    counts,
    allGreen: counts.fail === 0,
    checkedAt: now.toISOString(),
    lastRunAt: opts.lastRunAt,
    stallUrl: counts.fail > 0 ? STALL_ISSUE_URL : undefined,
  };
}
