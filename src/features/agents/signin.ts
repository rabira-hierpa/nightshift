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

export async function checkSignIn(cfg: Config, id: AgentId, run: Probe = probe): Promise<SignIn | undefined> {
  if (id === "local") return undefined;
  if (id === "claude") {
    const command = cfg.agents.claude.command;
    const r = await run(command, ["auth", "status", "--json"]);
    return parseClaudeAuth(r.out, command);
  }
  const command = cfg.agents.cursor.command;
  const r = await run(command, ["status"]);
  return parseCursorStatus(r.ok, r.out, command);
}
