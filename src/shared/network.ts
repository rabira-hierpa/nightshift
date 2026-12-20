import { run, type RunOptions, type RunResult } from "./proc.js";

const AUTH_RE =
  /Authentication failed|could not read Username|could not read Password|terminal prompts disabled|Permission denied \(publickey|HTTP 401|HTTP 403|\b401\b Unauthorized|Bad credentials|Repository not found|gh auth login|invalid username or password/i;

const TRANSIENT_RE =
  /Could not resolve host|Could not resolve hostname|Temporary failure in name resolution|Name or service not known|nodename nor servname|EAI_AGAIN|ENOTFOUND|ECONNRESET|ETIMEDOUT|Connection reset|Connection timed out|Operation timed out|timed out|Failed to connect to|Couldn't connect to server|early EOF|remote end hung up unexpectedly|RPC failed|error connecting to|i\/o timeout|TLS handshake timeout|HTTP 50[234]|502 Bad Gateway|503 Service Unavailable|504 Gateway/i;

export function isAuthError(text: string): boolean {
  return AUTH_RE.test(text);
}

export function isTransientNetworkError(text: string): boolean {
  if (isAuthError(text)) return false;
  return TRANSIENT_RE.test(text);
}

export class TransientNetworkError extends Error {
  override name = "TransientNetworkError";
}

export const NETWORK_RETRY_DELAYS_MS = [2_000, 10_000];

export interface RetryOptions {
  delaysMs?: number[];
  sleep?: (ms: number) => Promise<void>;
  runner?: typeof run;
}

export async function runWithNetworkRetry(
  command: string,
  args: string[],
  opts: RunOptions,
  retry: RetryOptions = {},
): Promise<RunResult & { transient: boolean }> {
  const delays = retry.delaysMs ?? NETWORK_RETRY_DELAYS_MS;
  const sleep = retry.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const runner = retry.runner ?? run;

  let i = 0;
  for (;;) {
    const res = await runner(command, args, opts);
    const transient = res.code !== 0 && (res.timedOut || isTransientNetworkError(`${res.stderr}\n${res.stdout}`));
    if (!transient || i >= delays.length) return { ...res, transient };
    await sleep(delays[i]!);
    i++;
  }
}
