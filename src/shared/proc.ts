import { existsSync, statSync } from "node:fs";
import { delimiter, isAbsolute, join } from "node:path";
import spawn from "cross-spawn";
import type { AgentId } from "./agents.js";

export interface RunOptions {
  cwd: string;
  env?: NodeJS.ProcessEnv;
  timeoutMs?: number;
  /** Called for every complete stdout line. Return "stop" to end the process at once. */
  onStdoutLine?: (line: string) => void | "stop";
  input?: string;
}

export interface RunResult {
  code: number | null;
  signal: NodeJS.Signals | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  stoppedEarly: boolean;
}

/**
 * Spawns without a shell; args are passed as-is, so prompt text is never shell-parsed.
 * cross-spawn handles Windows: PATHEXT lookup and npm's .cmd shims (with safe argument escaping).
 */
export function run(command: string, args: string[], opts: RunOptions): Promise<RunResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd: opts.cwd, env: opts.env ?? process.env, stdio: ["pipe", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    let pending = "";
    let timedOut = false;
    let stoppedEarly = false;

    const stop = (): void => {
      if (child.exitCode !== null || child.signalCode !== null) return;
      child.kill("SIGINT");
      setTimeout(() => child.exitCode === null && child.signalCode === null && child.kill("SIGTERM"), 5_000).unref();
      setTimeout(() => child.exitCode === null && child.signalCode === null && child.kill("SIGKILL"), 15_000).unref();
    };

    const timer = opts.timeoutMs
      ? setTimeout(() => {
          timedOut = true;
          stop();
        }, opts.timeoutMs)
      : undefined;

    child.stdout!.setEncoding("utf8");
    child.stdout!.on("data", (chunk: string) => {
      stdout += chunk;
      pending += chunk;
      let idx: number;
      while ((idx = pending.indexOf("\n")) >= 0) {
        const line = pending.slice(0, idx);
        pending = pending.slice(idx + 1);
        if (opts.onStdoutLine && !stoppedEarly && opts.onStdoutLine(line) === "stop") {
          stoppedEarly = true;
          stop();
        }
      }
    });
    child.stderr!.setEncoding("utf8");
    child.stderr!.on("data", (chunk: string) => {
      stderr += chunk;
    });
    child.on("error", (err) => {
      if (timer) clearTimeout(timer);
      reject(err);
    });
    child.on("close", (code, signal) => {
      if (timer) clearTimeout(timer);
      if (pending && opts.onStdoutLine && !stoppedEarly) opts.onStdoutLine(pending);
      resolve({ code, signal, stdout, stderr, timedOut, stoppedEarly });
    });
    if (opts.input !== undefined) child.stdin!.end(opts.input);
    else child.stdin!.end();
  });
}

/**
 * Runs a setup or check command line ("npm ci && npm test").
 * POSIX: $SHELL -c (not -lc: a login shell re-reads ~/.zprofile, which can reorder PATH and pick
 * another node than the schedule was installed with). bash also reads ~/.bashrc when stdin is still
 * an open socket, which Node uses for pipes; --norc keeps the caller's PATH. zsh -f skips startup files.
 * Windows: cmd.exe, whose && works the same.
 */
/** Arguments for `$SHELL` so setup/start commands keep the caller's PATH (zsh `-f`, bash `--noprofile --norc`). */
export function shellArgs(commandLine: string): string[] {
  const shell = process.env.SHELL || "/bin/sh";
  const name = shell.slice(Math.max(shell.lastIndexOf("/"), shell.lastIndexOf("\\")) + 1).toLowerCase();
  return name === "bash" || name === "bash.exe"
    ? ["--noprofile", "--norc", "-c", commandLine]
    : name === "zsh"
      ? ["-f", "-c", commandLine]
      : ["-c", commandLine];
}

export function runShell(commandLine: string, opts: Omit<RunOptions, "onStdoutLine">): Promise<RunResult> {
  if (process.platform === "win32") return run(process.env.ComSpec || "cmd.exe", ["/d", "/s", "/c", commandLine], opts);
  const shell = process.env.SHELL || "/bin/sh";
  return run(shell, shellArgs(commandLine), opts);
}

/** Finds a program on PATH (or the given PATH) like `which`, including Windows' PATHEXT. */
export function findOnPath(command: string, path = process.env.PATH ?? ""): string | undefined {
  const exts = process.platform === "win32" ? ["", ...(process.env.PATHEXT ?? ".COM;.EXE;.BAT;.CMD").split(";").map((e) => e.toLowerCase())] : [""];
  const isFile = (f: string): boolean => {
    try {
      return statSync(f).isFile();
    } catch {
      return false;
    }
  };
  if (isAbsolute(command) || command.includes("/") || command.includes("\\")) return exts.map((e) => command + e).find(isFile);
  for (const dir of path.split(delimiter).filter(Boolean)) {
    if (!existsSync(dir)) continue;
    for (const ext of exts) {
      const f = join(dir, command + ext);
      if (isFile(f)) return f;
    }
  }
  return undefined;
}

/** Environment for the agents: drops variables that would switch them to pay-per-token billing. */
export function agentEnv(tool: AgentId, base: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const env = { ...base };
  const drop =
    tool === "claude"
      ? ["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "CLAUDE_CODE_USE_BEDROCK", "CLAUDE_CODE_USE_VERTEX", "CLAUDE_CODE_USE_FOUNDRY", "ANTHROPIC_BASE_URL"]
      : ["OPENAI_API_KEY", "CODEX_API_KEY", "OPENAI_BASE_URL", "ANTHROPIC_API_KEY", "XAI_API_KEY"];
  for (const key of drop) delete env[key];
  env.NIGHTSHIFT = "1";
  return env;
}

export function tail(text: string, maxChars = 4000): string {
  return text.length > maxChars ? `…${text.slice(-maxChars)}` : text;
}

/** Runs a short probe command; never throws. Used by doctor and status. */
export async function probe(
  cmd: string,
  args: string[],
  opts: { cwd?: string; env?: NodeJS.ProcessEnv; timeoutMs?: number } = {},
): Promise<{ ok: boolean; out: string; timedOut: boolean }> {
  try {
    const r = await run(cmd, args, { cwd: opts.cwd ?? process.cwd(), env: opts.env, timeoutMs: opts.timeoutMs ?? 60_000 });
    return { ok: r.code === 0 && !r.timedOut, out: `${r.stdout}${r.stderr}`.trim(), timedOut: r.timedOut };
  } catch (e) {
    return { ok: false, out: e instanceof Error ? e.message : String(e), timedOut: false };
  }
}
