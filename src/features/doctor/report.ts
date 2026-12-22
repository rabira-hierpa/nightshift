/**
 * Pure doctor --report builder. Each check's detail goes through its own allowlist
 * rule: never pass c.detail through except where stated. New doctor checks need
 * an allowlist entry here, or they fall back to "(detail hidden)".
 */
import { basename } from "node:path";
import type { Check } from "./checklist.js";
import { STALL_LINE } from "./links.js";

export interface ReportInput {
  version: string;
  os: string;
  node: string;
  agentVersions: { label: string; version?: string; note?: string }[];
  appNames: string[];
  env?: { found: boolean; keys: { key: string; set: boolean }[] };
  secrets: string[];
  home: string;
  checks: Check[];
  configError?: string;
}

const TOKEN_SHAPES =
  /\b(gh[pousr]_[A-Za-z0-9]{10,}|github_pat_[A-Za-z0-9_]{10,}|secret_[A-Za-z0-9]{10,}|ntn_[A-Za-z0-9]{10,}|sk-[A-Za-z0-9_-]{10,})\b/g;

export function redactText(s: string, opts: { home: string; secrets: string[] }): string {
  let out = s;
  for (const secret of opts.secrets) {
    if (secret) out = out.split(secret).join("***");
  }
  out = out.replace(/([a-z][a-z0-9+.-]*:\/\/)[^\s\/@]+@/gi, "$1***@");
  TOKEN_SHAPES.lastIndex = 0;
  out = out.replace(TOKEN_SHAPES, "***");
  if (opts.home) out = out.split(opts.home).join("~");
  out = out.replace(/\n/g, " ");
  return out.length > 200 ? out.slice(0, 200) : out;
}

type Allow = { name: string; detail: string } | { name: string; redact: true };

/** Allowlist for one doctor check. App-check names must stay in sync with collectChecks. */
export function reportCheck(c: Check, appNames: string[]): { name: string; detail: string } | { name: string; redact: true } {
  const keep = (detail: string, name = c.name): Allow => ({ name, detail });
  const hide = (name = c.name): Allow => ({ name, detail: "(detail hidden)" });

  // App checks first: a name like "Nightly job" must not hit the generic " job" / " signed in" rules.
  for (let i = 0; i < appNames.length; i++) {
    const n = appNames[i]!;
    const label = `app ${i + 1}`;
    if (c.name === `repo ${n}`) return keep(c.ok ? "origin set" : "no origin remote", `repo (${label})`);
    if (c.name === `git reaches ${n} origin`) {
      let detail = "failed";
      if (c.ok) detail = "no prompt needed";
      else if (c.detail.startsWith("git can't sign in")) detail = "auth: git can't sign in without prompting (run gh auth setup-git)";
      else if (c.detail.startsWith("couldn't reach origin")) detail = "network/timeout";
      return keep(detail, `git reaches origin (${label})`);
    }
    if (c.name === `git identity ${n}`) return keep(c.ok ? "set" : "user.name/user.email missing", `git identity (${label})`);
  }

  if (c.name === "node >= 22") return keep(c.detail);
  if (c.name === "config") return c.ok ? keep("found") : { name: c.name, redact: true };
  if (c.name.startsWith("tasks (")) return keep(c.ok ? "connected" : "not connected");
  if (c.name.startsWith("agent ")) {
    if (c.ok) return keep("found");
    return keep(c.detail === "turned off" ? "turned off" : "not available");
  }
  if (
    c.name.endsWith(" job") ||
    c.name === "agents" ||
    c.name === "claude uses your subscription" ||
    c.name === "claude 5-hour usage" ||
    c.name === "claude weekly usage"
  ) {
    return keep(c.detail);
  }
  if (c.name.endsWith(" signed in")) return keep(c.ok ? "signed in" : "signed out");
  if (c.name === "codex uses your subscription") return keep(c.ok ? "yes" : "API key login (bills per token)");
  if (c.name === "cursor CLI flags" || c.name === "codex CLI flags") return keep(c.ok ? "ok" : "flags missing from --help");

  if (c.name === "browser (screenshots)") return keep(c.ok ? "found" : "none found");
  if (c.name.startsWith("schedule (") && c.name.endsWith(")")) return keep(c.ok ? "installed" : "not installed");
  if (c.name === "schedule finds the tools") {
    if (c.ok) return keep("all found");
    const afterColon = c.detail.split(":").slice(1).join(":");
    const beforeSemi = afterColon.split(";")[0] ?? "";
    const tools = beforeSemi
      .split(", ")
      .map((t) => t.trim())
      .filter(Boolean)
      .map((t) => basename(t));
    return keep(`not on the job's PATH: ${tools.join(", ")}`);
  }
  if (c.name === "schedule PATH matches this terminal") {
    if (c.ok) return keep("same folders");
    const missing = /missing (.+?):/.exec(c.detail)?.[1] ?? "";
    const n = missing ? missing.split(", ").length : 0;
    return keep(`${n} folder(s) missing from the job's PATH`);
  }
  if (c.name === "schedule" || c.name === "doctor") return { name: c.name, redact: true };

  const hiddenName = appNames.some((n) => n && c.name.includes(n)) ? "check (hidden)" : c.name;
  return hide(hiddenName);
}

function envLine(env: ReportInput["env"]): string {
  if (!env?.found) return ".env: not found";
  const keys = env.keys.map((k) => `${k.key} ${k.set ? "set" : "unset"}`).join(", ");
  return `.env: found (${keys})`;
}

function agentLine(agentVersions: ReportInput["agentVersions"]): string {
  if (!agentVersions.length) return "agent CLIs: unknown (no config)";
  return `agent CLIs: ${agentVersions.map((a) => `${a.label} ${a.version ?? a.note ?? "unknown"}`).join(", ")}`;
}

export function buildReport(input: ReportInput): string {
  const redact = (s: string) => redactText(s, { home: input.home, secrets: input.secrets });
  const lines = [
    "### nightshift doctor --report",
    `nightshift: ${input.version}`,
    `os: ${input.os}`,
    `node: ${input.node}`,
    agentLine(input.agentVersions),
    `apps: ${input.appNames.length}`,
    envLine(input.env),
  ];
  if (input.configError !== undefined) lines.push(`config error: ${redact(input.configError)}`);
  lines.push("checks:");
  for (const c of input.checks) {
    const mapped = reportCheck(c, input.appNames);
    const detail = redact("redact" in mapped ? c.detail : mapped.detail);
    const icon = c.ok ? "✔" : c.info ? "–" : "✘";
    lines.push(`${icon} ${mapped.name}: ${detail}`);
  }
  return ["```text", ...lines, "```"].join("\n");
}

export function stallLine(checks: Check[]): string | undefined {
  return checks.some((c) => !c.ok && !c.info) ? STALL_LINE : undefined;
}
