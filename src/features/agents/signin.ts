import type { AgentId } from "../../shared/agents.js";
import type { Config } from "../../shared/config.js";
import { probe } from "../../shared/proc.js";

export interface SignIn {
  signedIn: boolean;
  detail: string;
  authMethod?: string;
}

export type Probe = typeof probe;

export function parseClaudeAuth(out: string, command: string): SignIn {
  try {
    const a = JSON.parse(out) as { loggedIn?: boolean; authMethod?: string };
    const signedIn = a.loggedIn === true;
    return {
      signedIn,
      authMethod: a.authMethod,
      detail: signedIn ? `loggedIn=true authMethod=${a.authMethod}` : `signed out: run \`${command} auth login\``,
    };
  } catch {
    return { signedIn: false, detail: out.slice(0, 200) };
  }
}

export function parseCursorStatus(ok: boolean, out: string, command: string): SignIn {
  const signedIn = ok && !/not (logged|signed) in/i.test(out);
  return {
    signedIn,
    detail: signedIn ? out.split("\n").slice(0, 2).join(" ") : `signed out: run \`${command} login\``,
  };
}

export function parseCodexLoginStatus(ok: boolean, out: string, command: string): SignIn {
  const signedIn = ok && /logged in/i.test(out) && !/not logged in/i.test(out);
  const authMethod = /api key/i.test(out) ? "api_key" : /chatgpt/i.test(out) ? "chatgpt" : undefined;
  let detail: string;
  if (signedIn) {
    let line = out.split("\n").find((l) => l.trim().length > 0) ?? "";
    const sk = line.indexOf("sk-");
    if (sk >= 0) line = line.slice(0, sk).trimEnd();
    detail = line;
  } else {
    detail = `signed out: run \`${command} login\``;
  }
  return { signedIn, authMethod, detail };
}

export async function checkSignIn(cfg: Config, id: AgentId, run: Probe = probe): Promise<SignIn | undefined> {
  if (id === "local") return undefined;
  if (id === "claude") {
    const command = cfg.agents.claude.command;
    const r = await run(command, ["auth", "status", "--json"]);
    return parseClaudeAuth(r.out, command);
  }
  if (id === "codex") {
    const command = cfg.agents.codex.command;
    const r = await run(command, ["login", "status"]);
    return parseCodexLoginStatus(r.ok, r.out, command);
  }
  const command = cfg.agents.cursor.command;
  const r = await run(command, ["status"]);
  return parseCursorStatus(r.ok, r.out, command);
}
