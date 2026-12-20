/**
 * Turns nightshift.log into runs and stats. Pure: no I/O, so it is unit-tested.
 * Every log line is "<ISO time> <message>", written by StateStore.log.
 */

export type RunResult = "ready" | "needs-you" | "failed" | "paused" | "running";
export type Phase = "setup" | "planning" | "coding" | "checks" | "review" | "fixing";

export interface LogLine {
  at: Date;
  message: string;
}

export interface Run {
  key: string;
  title: string;
  app: string;
  startedAt: string;
  endedAt?: string;
  durationMs?: number;
  result: RunResult;
  phase?: Phase;
  detail?: string;
  prUrl?: string;
  /** Milliseconds spent in each phase. */
  phaseMs: Partial<Record<Phase, number>>;
  /** Cursor fix rounds after failed checks or a review asking for changes. */
  fixRounds: number;
}

export type FailureKind = "Git push / hooks" | "Checks" | "Agent error" | "Timeout" | "Missing program" | "Setup" | "Cut off" | "Other";

/** Buckets a failure message so the dashboard can show what usually goes wrong. */
export function failureKind(detail: string): FailureKind {
  if (/Run ended without a result/.test(detail)) return "Cut off";
  if (/ENOENT|command not found|ECONNREFUSED/i.test(detail) && !/git push/i.test(detail)) return "Missing program";
  if (/git push|pre-push|hook/i.test(detail)) return "Git push / hooks";
  if (/timed out/i.test(detail)) return "Timeout";
  if (/check|typecheck|lint|test/i.test(detail)) return "Checks";
  if (/Claude|Cursor|Codex|local model|model server/i.test(detail)) return "Agent error";
  if (/worktree|setup|npm ci|install/i.test(detail)) return "Setup";
  return "Other";
}

export interface DayStats {
  day: string;
  ready: number;
  needsYou: number;
  failed: number;
  paused: number;
}

export interface LogStats {
  runs: Run[];
  totals: { started: number; ready: number; needsYou: number; failed: number; paused: number; running: number };
  /** Finished runs that ended with a PR ready for review, 0–1. */
  successRate?: number;
  avgDurationMs?: number;
  medianDurationMs?: number;
  p90DurationMs?: number;
  /** Runs that reached "Ready for review" without any fix round, 0–1 of PR-ready runs. */
  firstPassRate?: number;
  avgFixRounds?: number;
  /** PRs made ready in the last 7 days and the 7 before (throughput and its trend). */
  throughput: { last7: number; prev7: number };
  failureReasons: { kind: FailureKind; count: number; example: string }[];
  avgPhaseMs: Partial<Record<Phase, number>>;
  byApp: Record<string, { started: number; ready: number; needsYou: number; failed: number; medianDurationMs?: number }>;
  days: DayStats[];
  ticks: number;
  lastTick?: string;
}

export function parseLine(raw: string): LogLine | undefined {
  const m = /^(\d{4}-\d{2}-\d{2}T[\d:.]+Z) (.*)$/.exec(raw);
  if (!m) return undefined;
  const at = new Date(m[1]!);
  return Number.isNaN(at.getTime()) ? undefined : { at, message: m[2]! };
}

const PHASE_RULES: [RegExp, Phase][] = [
  [/: worktree /, "setup"],
  [/: (planning with |reusing saved plan)/, "planning"],
  [/: coding with /, "coding"],
  // Logged before the checks start; "checks round N: pass|fail" is logged after they end.
  [/: running checks/, "checks"],
  [/: reviewing with /, "review"],
  [/: fix round \d+ with /, "fixing"],
];

const localDay = (d: Date): string => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

export function computeStats(rawLines: string[], now = new Date(), days = 14): LogStats {
  const runs: Run[] = [];
  const open = new Map<string, { run: Run; phaseAt: number }>();
  let ticks = 0;
  let lastTick: string | undefined;

  const enterPhase = (key: string, phase: Phase | undefined, at: Date): void => {
    const o = open.get(key);
    if (!o) return;
    if (o.run.phase) o.run.phaseMs[o.run.phase] = (o.run.phaseMs[o.run.phase] ?? 0) + (at.getTime() - o.phaseAt);
    o.run.phase = phase;
    o.phaseAt = at.getTime();
  };
  const finish = (key: string, at: Date, result: RunResult, detail: string, prUrl?: string): void => {
    const o = open.get(key);
    if (!o) return;
    enterPhase(key, undefined, at);
    Object.assign(o.run, { result, detail, prUrl, endedAt: at.toISOString(), durationMs: at.getTime() - new Date(o.run.startedAt).getTime() });
    open.delete(key);
  };

  for (const raw of rawLines) {
    const line = parseLine(raw);
    if (!line) continue;
    const { at, message } = line;

    if (message.startsWith("Not starting:") || message === "No Ready tasks." || message.startsWith("Dry run:")) {
      ticks++;
      lastTick = at.toISOString();
      continue;
    }
    const start = /^Starting (\S+) "(.*)" \((.+)\)$/.exec(message);
    if (start) {
      const [, key, title, app] = start as unknown as [string, string, string, string];
      // A task that starts again without an outcome line was cut off (the run died): count it as failed.
      if (open.has(key)) finish(key, at, "failed", "Run ended without a result");
      const run: Run = { key, title, app, startedAt: at.toISOString(), result: "running", phaseMs: {}, fixRounds: 0 };
      runs.push(run);
      open.set(key, { run, phaseAt: at.getTime() });
      continue;
    }
    const keyMatch = /^(\S+): (.*)$/.exec(message);
    if (!keyMatch || !open.has(keyMatch[1]!)) continue;
    const [, key, rest] = keyMatch as unknown as [string, string, string];

    if (rest.startsWith("Ready for review")) finish(key, at, "ready", rest, /https:\/\/\S+/.exec(rest)?.[0]);
    else if (rest.startsWith("Needs you")) finish(key, at, "needs-you", rest, /https:\/\/\S+/.exec(rest)?.[0]);
    else if (rest.startsWith("failed: ")) finish(key, at, "failed", rest.slice(8));
    else if (rest.startsWith("Paused (")) finish(key, at, "paused", rest);
    else {
      const phase = PHASE_RULES.find(([re]) => re.test(message))?.[1];
      if (phase) enterPhase(key, phase, at);
      if (phase === "fixing") open.get(key)!.run.fixRounds++;
    }
  }

  const finished = runs.filter((r) => r.result !== "running");
  const count = (r: RunResult): number => runs.filter((x) => x.result === r).length;
  const totals = { started: runs.length, ready: count("ready"), needsYou: count("needs-you"), failed: count("failed"), paused: count("paused"), running: count("running") };

  const durations = finished.map((r) => r.durationMs!).filter((d) => d > 0);
  const avgPhaseMs: Partial<Record<Phase, number>> = {};
  for (const phase of ["setup", "planning", "coding", "checks", "review", "fixing"] as const) {
    const xs = finished.map((r) => r.phaseMs[phase]).filter((v): v is number => v !== undefined);
    if (xs.length) avgPhaseMs[phase] = xs.reduce((a, b) => a + b, 0) / xs.length;
  }

  const byApp: LogStats["byApp"] = {};
  for (const r of runs) {
    const a = (byApp[r.app] ??= { started: 0, ready: 0, needsYou: 0, failed: 0 });
    a.started++;
    if (r.result === "ready") a.ready++;
    if (r.result === "needs-you") a.needsYou++;
    if (r.result === "failed") a.failed++;
  }
  for (const [app, a] of Object.entries(byApp)) {
    a.medianDurationMs = quantile(finished.filter((r) => r.app === app && r.result !== "paused").map((r) => r.durationMs!), 0.5);
  }

  const shipped = runs.filter((r) => r.result === "ready");
  const dayMs = 86_400_000;
  const inRange = (r: Run, from: number, to: number): boolean => {
    const t = new Date(r.endedAt!).getTime();
    return t > now.getTime() - from * dayMs && t <= now.getTime() - to * dayMs;
  };
  const reasons = new Map<FailureKind, { kind: FailureKind; count: number; example: string }>();
  for (const r of runs.filter((x) => x.result === "failed")) {
    const kind = failureKind(r.detail ?? "");
    const e = reasons.get(kind) ?? { kind, count: 0, example: r.detail ?? "" };
    e.count++;
    reasons.set(kind, e);
  }
  const worked = finished.filter((r) => r.result !== "paused");

  const dayList: DayStats[] = [];
  for (let i = days - 1; i >= 0; i--) {
    const d = new Date(now);
    d.setDate(d.getDate() - i);
    dayList.push({ day: localDay(d), ready: 0, needsYou: 0, failed: 0, paused: 0 });
  }
  const byDay = new Map(dayList.map((d) => [d.day, d]));
  for (const r of finished) {
    const d = byDay.get(localDay(new Date(r.endedAt!)));
    if (!d) continue;
    if (r.result === "ready") d.ready++;
    else if (r.result === "needs-you") d.needsYou++;
    else if (r.result === "failed") d.failed++;
    else if (r.result === "paused") d.paused++;
  }

  return {
    runs: runs.reverse(),
    totals,
    successRate: finished.length ? totals.ready / finished.length : undefined,
    avgDurationMs: durations.length ? durations.reduce((a, b) => a + b, 0) / durations.length : undefined,
    medianDurationMs: quantile(durations, 0.5),
    p90DurationMs: quantile(durations, 0.9),
    firstPassRate: shipped.length ? shipped.filter((r) => r.fixRounds === 0).length / shipped.length : undefined,
    avgFixRounds: worked.length ? worked.reduce((a, r) => a + r.fixRounds, 0) / worked.length : undefined,
    throughput: { last7: shipped.filter((r) => inRange(r, 7, 0)).length, prev7: shipped.filter((r) => inRange(r, 14, 7)).length },
    failureReasons: [...reasons.values()].sort((a, b) => b.count - a.count),
    avgPhaseMs,
    byApp,
    days: dayList,
    ticks,
    lastTick,
  };
}

/** Nearest-rank quantile; undefined for no values. */
export function quantile(values: number[], q: number): number | undefined {
  const xs = values.filter((v) => Number.isFinite(v) && v > 0).sort((a, b) => a - b);
  if (!xs.length) return undefined;
  return xs[Math.min(xs.length - 1, Math.max(0, Math.ceil(q * xs.length) - 1))];
}
