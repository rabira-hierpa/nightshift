/**
 * After the PR: each run, before new tasks, checks the open PR of every In review task for
 * failing CI, merge conflicts and unresolved review comments. The code agent fixes the PR in
 * the task's worktree, checks and the review agent run, then nightshift pushes and replies.
 * Never merges, never force-pushes, never marks a draft ready.
 */
import type { AppConfig, Config } from "../../shared/config.js";
import { run, tail } from "../../shared/proc.js";
import { recordFollowUp, type FollowUpState, type StateStore } from "../../shared/state.js";
import { LimitReachedError } from "../agents/limits.js";
import { driver, modelFor } from "../agents/registry.js";
import type { TaskSummary } from "../board/board.js";
import type { TaskSource } from "../board/source.js";
import * as git from "../git/git.js";
import { isPullRequestUrl } from "../merged/merged.js";
import { runSetup, verifyAndFix, type PipelineContext } from "../pipeline/pipeline.js";
import * as P from "../pipeline/prompts.js";
import type { FollowUpComment, FollowUpWork } from "../pipeline/prompts.js";

export interface PrCheck {
  name: string;
  conclusion: string;
  url?: string;
}

export interface PrSnapshot {
  url: string;
  number: number;
  state: "OPEN" | "MERGED" | "CLOSED";
  isDraft: boolean;
  headRefName: string;
  headSha: string;
  baseRefName: string;
  mergeable: "MERGEABLE" | "CONFLICTING" | "UNKNOWN";
  checks: PrCheck[];
  comments: FollowUpComment[];
  reviews: { id: string; author: string; state: string; body: string; url: string }[];
  authorIsBot: Record<string, boolean>;
}

export type FollowUpDecision =
  | { task: TaskSummary; action: "work"; work: FollowUpWork; headSha: string; branch: string; ciSha?: string; conflictSha?: string }
  | { task: TaskSummary; action: "block"; reason: string };

export function followUpCandidates(tasks: TaskSummary[]): TaskSummary[] {
  return tasks.filter((t) => t.status === "In review" && isPullRequestUrl(t.pr));
}

const FAILING = new Set(["FAILURE", "TIMED_OUT", "CANCELLED", "ACTION_REQUIRED", "STARTUP_FAILURE", "ERROR"]);

export function isFailing(c: PrCheck): boolean {
  return FAILING.has(c.conclusion);
}

function isBot(login: string, authorIsBot: Record<string, boolean>): boolean {
  return !!authorIsBot[login] || login.endsWith("[bot]");
}

export function actionableComments(pr: PrSnapshot, writers: Set<string>, handled: Set<string>): FollowUpComment[] {
  const out: FollowUpComment[] = [];
  const keep = (c: FollowUpComment): boolean =>
    writers.has(c.author) && !isBot(c.author, pr.authorIsBot) && !c.body.includes(P.FOLLOW_UP_MARKER) && c.body.trim().length > 0 && !handled.has(c.id);

  for (const c of pr.comments) {
    if (keep(c)) out.push(c);
  }

  for (const r of pr.reviews) {
    if (!writers.has(r.author) || isBot(r.author, pr.authorIsBot) || handled.has(r.id)) continue;
    if (r.body.includes(P.FOLLOW_UP_MARKER)) continue;
    const empty = !r.body.trim();
    if (r.state === "CHANGES_REQUESTED") {
      const body = empty ? "(changes requested, no summary; see the review's inline comments)" : r.body;
      out.push({ id: r.id, author: r.author, body, url: r.url, kind: "review" });
    } else if (r.state === "COMMENTED" && !empty) {
      out.push({ id: r.id, author: r.author, body: r.body, url: r.url, kind: "review" });
    }
  }
  return out;
}

function needsSummary(failing: PrCheck[], conflict: boolean, comments: FollowUpComment[]): string {
  const parts: string[] = [];
  if (failing.length) parts.push(`failing CI (${failing.map((c) => c.name).join(", ")})`);
  if (conflict) parts.push("merge conflict");
  if (comments.length) parts.push(`${comments.length} review comment(s)`);
  return parts.join("; ") || "pending work";
}

export function decideFollowUp(
  task: TaskSummary,
  pr: PrSnapshot,
  writers: Set<string>,
  prev: FollowUpState | undefined,
  maxRounds: number,
): FollowUpDecision | undefined {
  if (pr.state !== "OPEN") return undefined;

  const failing = prev?.ciSha === pr.headSha ? [] : pr.checks.filter(isFailing);
  const conflict = pr.mergeable === "CONFLICTING" && prev?.conflictSha !== pr.headSha;
  const comments = actionableComments(pr, writers, new Set(prev?.handled ?? []));

  if (!failing.length && !conflict && !comments.length) return undefined;

  if ((prev?.rounds ?? 0) >= maxRounds) {
    return {
      task,
      action: "block",
      reason: `The PR still needs work after ${maxRounds} follow-up round(s): ${needsSummary(failing, conflict, comments)}. ${task.pr}`,
    };
  }

  return {
    task,
    action: "work",
    headSha: pr.headSha,
    branch: pr.headRefName,
    ciSha: failing.length ? pr.headSha : undefined,
    conflictSha: conflict ? pr.headSha : undefined,
    work: {
      prUrl: task.pr!,
      failingChecks: failing.map((c) => ({ name: c.name, url: c.url })),
      conflict,
      comments,
    },
  };
}

function parsePrUrl(url: string): { owner: string; name: string; number: number } | undefined {
  const m = /^https:\/\/github\.com\/([\w.-]+)\/([\w.-]+)\/pull\/(\d+)/.exec(url);
  return m ? { owner: m[1]!, name: m[2]!, number: Number(m[3]) } : undefined;
}

const COMMENTS_QUERY =
  "query($owner:String!,$name:String!,$number:Int!){repository(owner:$owner,name:$name){pullRequest(number:$number){reviewThreads(first:100){nodes{isResolved comments(first:50){nodes{id author{login __typename} body path line url}}}} reviews(last:50){nodes{id author{login __typename} state body url}} comments(last:100){nodes{id author{login __typename} body url}}}}}";

interface GhAuthor {
  login?: string;
  __typename?: string;
}

interface GhViewJson {
  number: number;
  state: string;
  isDraft: boolean;
  headRefName: string;
  headRefOid: string;
  baseRefName: string;
  mergeable: string;
  statusCheckRollup?: (
    | { __typename?: string; name?: string; conclusion?: string; detailsUrl?: string; context?: string; state?: string; targetUrl?: string }
  )[];
}

export async function readPullRequest(url: string, repoPath: string): Promise<PrSnapshot | undefined> {
  const parsed = parsePrUrl(url);
  if (!parsed) return undefined;

  const view = await run(
    "gh",
    ["pr", "view", url, "--json", "number,state,isDraft,headRefName,headRefOid,baseRefName,mergeable,statusCheckRollup"],
    { cwd: repoPath, timeoutMs: 60_000 },
  );
  if (view.code !== 0) return undefined;

  let v: GhViewJson;
  try {
    v = JSON.parse(view.stdout) as GhViewJson;
  } catch {
    return undefined;
  }

  const gql = await run(
    "gh",
    ["api", "graphql", "-f", `query=${COMMENTS_QUERY}`, "-F", `owner=${parsed.owner}`, "-F", `name=${parsed.name}`, "-F", `number=${parsed.number}`],
    { cwd: repoPath, timeoutMs: 60_000 },
  );
  if (gql.code !== 0) return undefined;

  let g: {
    data?: {
      repository?: {
        pullRequest?: {
          reviewThreads?: { nodes?: { isResolved?: boolean; comments?: { nodes?: { id: string; author?: GhAuthor; body?: string; path?: string; line?: number; url?: string }[] } }[] };
          reviews?: { nodes?: { id: string; author?: GhAuthor; state?: string; body?: string; url?: string }[] };
          comments?: { nodes?: { id: string; author?: GhAuthor; body?: string; url?: string }[] };
        };
      };
    };
  };
  try {
    g = JSON.parse(gql.stdout);
  } catch {
    return undefined;
  }

  const authorIsBot: Record<string, boolean> = {};
  const mark = (a?: GhAuthor): string => {
    const login = a?.login ?? "";
    if (login && a?.__typename === "Bot") authorIsBot[login] = true;
    return login;
  };

  const checks: PrCheck[] = [];
  for (const item of v.statusCheckRollup ?? []) {
    if (item.name && item.conclusion !== undefined) {
      checks.push({ name: item.name, conclusion: item.conclusion ?? "", url: item.detailsUrl });
    } else if (item.context) {
      checks.push({ name: item.context, conclusion: item.state ?? "", url: item.targetUrl });
    }
  }

  const comments: FollowUpComment[] = [];
  const prNode = g.data?.repository?.pullRequest;
  for (const thread of prNode?.reviewThreads?.nodes ?? []) {
    if (thread.isResolved) continue;
    for (const n of thread.comments?.nodes ?? []) {
      comments.push({
        id: n.id,
        author: mark(n.author),
        body: n.body ?? "",
        url: n.url ?? url,
        path: n.path,
        line: n.line,
        kind: "thread",
      });
    }
  }
  for (const n of prNode?.comments?.nodes ?? []) {
    comments.push({ id: n.id, author: mark(n.author), body: n.body ?? "", url: n.url ?? url, kind: "comment" });
  }

  const reviews = (prNode?.reviews?.nodes ?? []).map((n) => ({
    id: n.id,
    author: mark(n.author),
    state: n.state ?? "",
    body: n.body ?? "",
    url: n.url ?? url,
  }));

  const state = v.state === "MERGED" || v.state === "CLOSED" || v.state === "OPEN" ? v.state : "OPEN";
  const mergeable = v.mergeable === "CONFLICTING" || v.mergeable === "MERGEABLE" ? v.mergeable : "UNKNOWN";

  return {
    url,
    number: v.number,
    state,
    isDraft: !!v.isDraft,
    headRefName: v.headRefName,
    headSha: v.headRefOid,
    baseRefName: v.baseRefName,
    mergeable,
    checks,
    comments,
    reviews,
    authorIsBot,
  };
}

export async function writePermission(repo: string, login: string, repoPath: string): Promise<boolean> {
  const r = await run("gh", ["api", `repos/${repo}/collaborators/${login}/permission`, "--jq", ".permission"], {
    cwd: repoPath,
    timeoutMs: 60_000,
  });
  if (r.code !== 0) return false;
  const p = r.stdout.trim();
  return p === "admin" || p === "maintain" || p === "write";
}

export async function failedCheckLogs(app: AppConfig, checks: { name: string; url?: string; log?: string }[]): Promise<void> {
  const seen = new Set<string>();
  let total = 0;
  for (const c of checks) {
    if (total >= 20_000) break;
    const m = c.url ? /\/actions\/runs\/(\d+)/.exec(c.url) : null;
    if (!m) continue;
    const runId = m[1]!;
    if (seen.has(runId)) continue;
    seen.add(runId);
    const r = await run("gh", ["run", "view", runId, "--repo", app.githubRepo, "--log-failed"], {
      cwd: app.repoPath,
      timeoutMs: 60_000,
    });
    if (r.code !== 0) continue;
    const log = tail(r.stdout, 6000);
    c.log = log;
    total += log.length;
  }
}

export async function findFollowUps(cfg: Config, board: TaskSource, store: StateStore, log: (m: string) => void): Promise<FollowUpDecision[]> {
  if (cfg.maxFollowUpRounds === 0) return [];

  const appByName = new Map(cfg.apps.map((a) => [a.name, a]));
  const candidates = followUpCandidates(await board.listTasks()).filter((t) => appByName.has(t.app));

  const pairs: { task: TaskSummary; pr: PrSnapshot; app: AppConfig }[] = [];
  for (let i = 0; i < candidates.length; i += 4) {
    await Promise.all(
      candidates.slice(i, i + 4).map(async (t) => {
        const app = appByName.get(t.app)!;
        const pr = await readPullRequest(t.pr!, app.repoPath);
        if (!pr) {
          log(`Couldn't read the PR of ${t.key}`);
          return;
        }
        pairs.push({ task: t, pr, app });
      }),
    );
  }

  const permCache = new Map<string, boolean>();
  const isWriter = async (repo: string, login: string, repoPath: string): Promise<boolean> => {
    const key = `${repo}:${login}`;
    if (permCache.has(key)) return permCache.get(key)!;
    const ok = await writePermission(repo, login, repoPath);
    permCache.set(key, ok);
    return ok;
  };

  const followUps = store.read().followUps;
  const decisions: FollowUpDecision[] = [];
  for (const { task, pr, app } of pairs) {
    const logins = new Set<string>();
    for (const c of pr.comments) if (c.author) logins.add(c.author);
    for (const r of pr.reviews) if (r.author) logins.add(r.author);
    const writers = new Set<string>();
    for (const login of logins) {
      if (await isWriter(app.githubRepo, login, app.repoPath)) writers.add(login);
    }
    const d = decideFollowUp(task, pr, writers, followUps?.[task.pageId], cfg.maxFollowUpRounds);
    if (d) decisions.push(d);
  }
  return decisions;
}

/** What the round will work on, as Notion text, so the task page shows the PR feedback as soon as it is picked up. */
export function feedbackSection(work: FollowUpWork): string {
  const lines: string[] = [];
  for (const c of work.comments) {
    const where = c.path ? ` on ${c.path}${c.line ? `:${c.line}` : ""}` : "";
    const body = c.body.replace(/\s+/g, " ").trim();
    lines.push(`- ${c.author}${where}: ${body.length > 300 ? `${body.slice(0, 297)}...` : body} (${c.url})`);
  }
  for (const c of work.failingChecks) lines.push(`- Failing check: ${c.name}${c.url ? ` (${c.url})` : ""}`);
  if (work.conflict) lines.push("- Merge conflict with the base branch");
  return [`From ${work.prUrl}:`, ...lines].join("\n");
}

export interface FollowUpOutcome {
  ok: boolean;
  pushed: boolean;
  summary: string;
}

export async function runFollowUp(
  ctx: PipelineContext,
  store: StateStore,
  decision: Extract<FollowUpDecision, { action: "work" }>,
  app: AppConfig,
): Promise<FollowUpOutcome> {
  const { cfg, board, log } = ctx;
  const coder = driver(cfg, ctx.agents.code);
  const reviewer = driver(cfg, ctx.agents.review);
  const planner = driver(cfg, ctx.agents.plan);
  const onClaudeRateLimit = ctx.onClaudeRateLimit;
  const pageId = decision.task.pageId;
  const work: FollowUpWork = {
    prUrl: decision.work.prUrl,
    failingChecks: decision.work.failingChecks.map((c) => ({ ...c })),
    conflict: decision.work.conflict,
    comments: [...decision.work.comments],
  };

  const task = await board.getTask(pageId);
  await board.update(pageId, { touchLastRun: true });

  // Keep status In review for the whole round so a crash or usage limit leaves the PR watched
  // (verifyAndFix briefly sets Verifying/Coding; restore on LimitReachedError before rethrowing).
  try {
    const ws = await git.prepareFollowUpWorkspace(app, task, cfg.stateDir, decision.branch);
    await runSetup(app, ws);

    if (work.failingChecks.length) await failedCheckLogs(app, work.failingChecks);

    if (work.conflict) {
      const clean = await git.mergeBaseBranch(ws);
      if (clean) work.conflict = false;
    }

    const round = (store.read().followUps?.[pageId]?.rounds ?? 0) + 1;
    log(`${task.key}: follow-up round ${round} with ${coder.label}`);
    await board.appendSection(pageId, `PR feedback (follow-up ${round})`, feedbackSection(work)).catch(() => undefined);

    let coderSummary = "";
    if (work.failingChecks.length || work.conflict || work.comments.length) {
      const edited = await coder.edit({
        cwd: ws.dir,
        prompt: P.followUpPrompt(task, work, app.checks),
        model: modelFor(cfg, coder.id, "code"),
        onClaudeRateLimit,
      });
      coderSummary = edited.summary;
    }

    const left = await git.conflictMarkers(ws.dir);
    if (left.length) throw new Error(`Conflict markers left in: ${left.join(", ")}`);
    await git.commitAll(ws.dir, `${task.key}: address PR feedback (follow-up round ${round})`);

    const v = await verifyAndFix(ctx, task, app, ws, {
      review: (d, r) => P.followUpReviewPrompt(task, work, d, r),
      fix: (p) => P.followUpFixPrompt(task, work, p),
      commitLabel: (k, n) => `${task.key}: follow-up ${k} (round ${round}.${n})`,
    });

    store.update((s) =>
      recordFollowUp(s, pageId, {
        commentIds: work.comments.map((c) => c.id),
        ciSha: decision.ciSha,
        conflictSha: decision.conflictSha,
      }),
    );

    let pushed = false;
    if (v.ok && (await git.commitsAhead(ws)) > 0) {
      await git.push(ws);
      pushed = true;
    }

    const labels: P.Credits = { plan: planner.label, code: coder.label, review: reviewer.label };
    const summary = v.ok
      ? pushed
        ? `follow-up round ${round} pushed`
        : `follow-up round ${round} ok (nothing to push)`
      : `Follow-up round ${round}: ${v.checks.ok ? "the reviewer still requests changes" : "checks still fail"}; not pushed. Work is in the worktree.`;

    await git.commentOnPullRequest(
      app,
      decision.task.pr!,
      P.followUpReply({
        round,
        max: cfg.maxFollowUpRounds,
        work,
        coderSummary: coderSummary || "(no code changes this round)",
        diffStat: await git.diffStat(ws),
        checkReport: v.checks.report,
        review: v.review,
        ok: v.ok,
        pushed,
        agents: labels,
      }),
    );

    if (!v.ok) {
      await board.update(pageId, { status: "Blocked", blockedReason: summary, touchLastRun: true });
    } else {
      // verifyAndFix sets Verifying; put the task back so the next run still watches this PR.
      await board.update(pageId, { status: "In review", blockedReason: null, touchLastRun: true });
    }

    await board.appendSection(pageId, `Follow-up ${round}`, `${summary}\n\n${v.checks.report}`).catch(() => undefined);

    return { ok: v.ok, pushed, summary };
  } catch (err) {
    if (err instanceof LimitReachedError) {
      await board.update(pageId, { status: "In review" }).catch(() => undefined);
      throw err;
    }
    throw err;
  }
}
