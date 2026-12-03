import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { callClaude } from "../agents/claude.js";
import type { AppConfig, Config } from "../../shared/config.js";
import { callCursor } from "../agents/cursor.js";
import * as git from "../git/git.js";
import type { ClaudeRateLimitInfo } from "../agents/limits.js";
import type { Task, TaskBoard } from "../board/board.js";
import { runShell, tail } from "../../shared/proc.js";
import * as P from "./prompts.js";

export interface PipelineContext {
  cfg: Config;
  board: TaskBoard;
  log: (msg: string) => void;
  onClaudeRateLimit: (info: ClaudeRateLimitInfo) => void;
}

export interface TaskOutcome {
  ok: boolean;
  prUrl?: string;
  summary: string;
}

interface CheckResult {
  ok: boolean;
  report: string;
  failures: string;
}

async function runChecks(app: AppConfig, dir: string): Promise<CheckResult> {
  const lines: string[] = [];
  const failures: string[] = [];
  for (const check of app.checks) {
    const res = await runShell(check, { cwd: dir, timeoutMs: 20 * 60_000 });
    const ok = res.code === 0 && !res.timedOut;
    lines.push(`- ${ok ? "pass" : "FAIL"}: \`${check}\``);
    if (!ok) failures.push(`$ ${check}\n${tail(`${res.stdout}\n${res.stderr}`, 6000)}`);
  }
  return { ok: failures.length === 0, report: lines.join("\n") || "- no checks configured", failures: failures.join("\n\n") };
}

export async function runTask(ctx: PipelineContext, task: Task, app: AppConfig): Promise<TaskOutcome> {
  const { cfg, board, log } = ctx;
  const plansDir = join(cfg.stateDir, "plans");
  mkdirSync(plansDir, { recursive: true });
  const planFile = join(plansDir, `${task.key}.json`);

  await board.update(task.pageId, { status: "Planning", touchLastRun: true, blockedReason: null });

  // 1. GitHub issue, so the PR can close it.
  if (!task.githubIssue && app.createIssues) {
    task.githubIssue = await git.createIssue(app, task.title, P.issueBody(task));
    await board.update(task.pageId, { githubIssue: task.githubIssue });
    log(`${task.key}: opened ${task.githubIssue}`);
  }

  // 2. Isolated worktree on a nightshift/ branch.
  const ws = await git.prepareWorkspace(app, task, cfg.stateDir);
  await board.update(task.pageId, { branch: ws.branch });
  log(`${task.key}: worktree ${ws.dir} (${ws.resumed ? "resumed" : "new"})`);
  if (!ws.resumed && app.setupCommand) {
    const setup = await runShell(app.setupCommand, { cwd: ws.dir, timeoutMs: 30 * 60_000 });
    if (setup.code !== 0) throw new Error(`Setup "${app.setupCommand}" failed: ${tail(setup.stderr || setup.stdout, 1200)}`);
  }

  // 3. Plan (Claude Code, read-only). A resumed task reuses its saved plan instead of spending usage again.
  let plan: P.Plan;
  if (ws.resumed && existsSync(planFile)) {
    plan = JSON.parse(readFileSync(planFile, "utf8")) as P.Plan;
    log(`${task.key}: reusing saved plan`);
  } else {
    log(`${task.key}: planning with Claude Code`);
    const planned = await callClaude<P.Plan>(cfg.claude, {
      cwd: ws.dir,
      prompt: P.planPrompt(task, app.checks),
      schema: P.PLAN_SCHEMA,
      model: cfg.claude.planModel,
      onRateLimit: ctx.onClaudeRateLimit,
    });
    plan = planned.output;
    writeFileSync(planFile, JSON.stringify(plan, null, 2));
    await board.appendSection(task.pageId, "Plan (Claude Code)", P.renderPlan(plan));
  }

  // 4. Code (Cursor). Skipped when a resumed worktree already has work in it.
  const commitMsg = `${task.key}: ${task.title}${git.issueNumber(task.githubIssue) ? ` (#${git.issueNumber(task.githubIssue)})` : ""}`;
  const hasWork = ws.resumed && ((await git.commitsAhead(ws)) > 0 || (await git.hasUncommitted(ws.dir)));
  await board.update(task.pageId, { status: "Coding" });
  if (!hasWork) {
    log(`${task.key}: coding with Cursor`);
    await callCursor(cfg.cursor, ws.dir, P.codePrompt(task, plan, app.checks));
  }
  await git.commitAll(ws.dir, `${commitMsg}\n\nPlanned by Claude Code, written by Cursor (nightshift).`);
  if ((await git.commitsAhead(ws)) === 0) {
    throw new Error("Cursor finished without changing any files.");
  }

  // 5. Verify: checks, then Claude review; Cursor fixes what fails, up to maxFixRounds.
  let checks: CheckResult = { ok: false, report: "", failures: "" };
  let review: P.Review | undefined;
  for (let round = 0; ; round++) {
    await board.update(task.pageId, { status: "Verifying" });
    log(`${task.key}: running checks (round ${round})`);
    checks = await runChecks(app, ws.dir);
    log(`${task.key}: checks round ${round}: ${checks.ok ? "pass" : "fail"}`);
    let problems = checks.ok ? "" : `These checks fail:\n\n${checks.failures}`;
    review = undefined;
    if (checks.ok) {
      log(`${task.key}: reviewing with Claude Code`);
      const reviewed = await callClaude<P.Review>(cfg.claude, {
        cwd: ws.dir,
        prompt: P.reviewPrompt(task, plan, await git.diffAgainstBase(ws), checks.report),
        schema: P.REVIEW_SCHEMA,
        model: cfg.claude.reviewModel,
        onRateLimit: ctx.onClaudeRateLimit,
      });
      review = reviewed.output;
      if (review.verdict === "approve") break;
      problems = `The reviewer asked for changes:\n\n${P.renderReview(review)}`;
    }
    if (round >= cfg.maxFixRounds) break;
    log(`${task.key}: fix round ${round + 1} with Cursor`);
    await board.update(task.pageId, { status: "Coding" });
    await callCursor(cfg.cursor, ws.dir, P.fixPrompt(task, plan, problems));
    await git.commitAll(ws.dir, `${task.key}: address ${checks.ok ? "review" : "failing checks"} (round ${round + 1})`);
  }

  const ok = checks.ok && review?.verdict === "approve";
  if (review) await board.appendSection(task.pageId, "Review (Claude Code)", P.renderReview(review));

  // 6. Push and open the PR. Never merged here: a human merges.
  await git.push(ws);
  const prTitle = `${task.key}: ${task.title}`;
  const prUrl = await git.openPullRequest(app, ws, prTitle, P.prBody(task, plan, review, checks.report, git.issueNumber(task.githubIssue)), app.draftPullRequests || !ok);
  const stat = await git.diffStat(ws);
  const summary = ok
    ? `Ready for review. ${stat.split("\n").pop() ?? ""}`
    : `Needs you: ${checks.ok ? "the reviewer still requests changes" : "checks still fail"} after ${cfg.maxFixRounds} fix round(s). Draft PR opened.`;
  await board.update(task.pageId, {
    status: ok ? "In review" : "Blocked",
    pr: prUrl,
    blockedReason: ok ? null : summary,
    runLog: `${new Date().toISOString()} ${summary}\n${checks.report}`,
    touchLastRun: true,
  });
  await board.appendSection(task.pageId, "Result", `${summary}\n\nPR: ${prUrl}\n\n${checks.report}`);
  if (ok) await git.removeWorkspace(app, ws).catch(() => undefined);
  return { ok, prUrl, summary };
}
