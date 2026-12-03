import { spawn } from "node:child_process";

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

/** Spawns without a shell; args are passed as-is, so prompt text is never shell-parsed. */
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

    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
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
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk: string) => {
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
    if (opts.input !== undefined) child.stdin.end(opts.input);
    else child.stdin.end();
  });
}

/** Runs a command line through the login shell, for repo checks like "npm test". */
/**
 * Runs a setup or check command line. Not a login shell (-c, not -lc): a login shell re-reads
 * ~/.zprofile, which can reorder PATH (e.g. `brew shellenv` puts Homebrew's node first) and so pick
 * a different node than the one the schedule was installed with.
 */
export function runShell(commandLine: string, opts: Omit<RunOptions, "onStdoutLine">): Promise<RunResult> {
  return run(process.env.SHELL || "/bin/zsh", ["-c", commandLine], opts);
}

/** Environment for the agents: drops variables that would switch them to pay-per-token billing. */
export function agentEnv(tool: "claude" | "cursor", base: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const env = { ...base };
  const drop =
    tool === "claude"
      ? ["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "CLAUDE_CODE_USE_BEDROCK", "CLAUDE_CODE_USE_VERTEX", "CLAUDE_CODE_USE_FOUNDRY", "ANTHROPIC_BASE_URL"]
      : ["OPENAI_API_KEY", "ANTHROPIC_API_KEY", "XAI_API_KEY"];
  for (const key of drop) delete env[key];
  env.NIGHTSHIFT = "1";
  return env;
}

export function tail(text: string, maxChars = 4000): string {
  return text.length > maxChars ? `…${text.slice(-maxChars)}` : text;
}
