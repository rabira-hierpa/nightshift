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
  avgPhaseMs: Partial<Record<Phase, number>>;
  byApp: Record<string, { started: number; ready: number; failed: number }>;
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
  [/: (planning with Claude Code|reusing saved plan)/, "planning"],
  [/: coding with Cursor/, "coding"],
  // Logged before the checks start; "checks round N: pass|fail" is logged after they end.
  [/: running checks/, "checks"],
  [/: reviewing with Claude Code/, "review"],
  [/: fix round \d+ with Cursor/, "fixing"],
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
      const run: Run = { key, title, app, startedAt: at.toISOString(), result: "running", phaseMs: {} };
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
    const a = (byApp[r.app] ??= { started: 0, ready: 0, failed: 0 });
    a.started++;
    if (r.result === "ready") a.ready++;
    if (r.result === "failed") a.failed++;
  }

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
    avgPhaseMs,
    byApp,
    days: dayList,
    ticks,
    lastTick,
  };
}
