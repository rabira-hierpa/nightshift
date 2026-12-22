import { isAuthError, isTransientNetworkError } from "../../shared/network.js";

export const GIT_NO_PROMPT_ENV = {
  GIT_TERMINAL_PROMPT: "0",
  GCM_INTERACTIVE: "never",
  GIT_ASKPASS: "",
  SSH_ASKPASS: "",
};

export function remoteAccess(r: { ok: boolean; out: string; timedOut: boolean }): {
  ok: boolean;
  kind: "ok" | "auth" | "network" | "other";
  detail: string;
} {
  if (r.ok) return { ok: true, kind: "ok", detail: "no prompt needed" };
  const first = r.out.split("\n")[0] ?? "";
  if (isAuthError(r.out)) {
    return {
      ok: false,
      kind: "auth",
      detail: `git can't sign in to origin without prompting. Run \`gh auth setup-git\` so git uses gh's login (SSH remotes: load your key in ssh-agent). git said: ${first}`,
    };
  }
  if (r.timedOut || isTransientNetworkError(r.out)) {
    return {
      ok: false,
      kind: "network",
      detail: `couldn't reach origin (network/timeout): ${first}. Check your connection or proxy; this is not a sign-in problem`,
    };
  }
  return { ok: false, kind: "other", detail: r.out.slice(0, 200) };
}

export function identityHint(name: string, email: string): string | undefined {
  const n = name.trim();
  const e = email.trim();
  if (n && e) return undefined;
  const missing = [!n && "user.name", !e && "user.email"].filter(Boolean).join("/");
  return `git has no ${missing} here; commits will fail or use a guessed identity. Set them: git config --global user.name "Your Name" && git config --global user.email you@example.com (drop --global to set them for this repo only). nightshift never sets them for you.`;
}

/** Doctor's "claude uses your subscription" check. An API-key login bills per token, which nightshift must never cause. */
export function subscriptionCheck(authMethod: string | undefined): { ok: boolean; detail: string } {
  return { ok: authMethod !== "api_key", detail: `authMethod=${authMethod} (api_key would bill per token)` };
}

const major = (v: string | undefined): string | undefined => /v?(\d+)\./.exec(v ?? "")?.[1];
/** Doctor's "scheduled node exists" line. A brew/nvm upgrade can delete the node the job was installed with, and then every scheduled run fails silently. */
export function scheduledNodeCheck(input: { installed: boolean; jobNode?: string; exists: boolean; version?: string; currentVersion: string }): { ok: boolean; detail: string; info: boolean } {
  const again = "run `nightshift install` again from this terminal";
  if (!input.installed || !input.jobNode) return { ok: false, info: true, detail: "no installed job to check" };
  if (!input.exists) return { ok: false, info: false, detail: `${input.jobNode} is missing (a node upgrade removed it?): ${again}` };
  const want = major(input.currentVersion);
  const got = major(input.version);
  if (got !== want) return { ok: false, info: false, detail: `${input.jobNode} is node ${input.version ?? "unknown"}, this terminal has ${input.currentVersion}: ${again}` };
  return { ok: true, info: false, detail: `${input.jobNode} (${input.version})` };
}
