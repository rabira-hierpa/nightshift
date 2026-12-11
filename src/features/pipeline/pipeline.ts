import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { AgentId, Role } from "../../shared/agents.js";
import type { AppConfig, Config } from "../../shared/config.js";
import { driver, modelFor } from "../agents/registry.js";
import * as git from "../git/git.js";
import type { ClaudeRateLimitInfo } from "../agents/limits.js";
import type { Task } from "../board/board.js";
import type { TaskSource } from "../board/source.js";
import { runShell, tail } from "../../shared/proc.js";
import { captureBeforeAfter, renderScreenshotSection, screenshotLogLine } from "../screenshots/screenshots.js";
import * as P from "./prompts.js";

export interface PipelineContext {
  cfg: Config;
  board: TaskSource;
  log: (msg: string) => void;
  onClaudeRateLimit: (info: ClaudeRateLimitInfo) => void;
  /** Which agent does each job for this task (the scheduler picks them). */
  agents: Record<Role, AgentId>;
}

export interface TaskOutcome {
  ok: boolean;
  prUrl?: string;
  summary: string;
}

export interface CheckResult {
  ok: boolean;
  report: string;
  failures: string;
}

export async function runChecks(app: AppConfig, dir: string): Promise<CheckResult> {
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

export async function runSetup(app: AppConfig, ws: git.Workspace): Promise<void> {
  if (!ws.resumed && app.setupCommand) {
    const setup = await runShell(app.setupCommand, { cwd: ws.dir, timeoutMs: 30 * 60_000 });
    if (setup.code !== 0) throw new Error(`Setup "${app.setupCommand}" failed: ${tail(setup.stderr || setup.stdout, 1200)}`);
  }
}

export interface VerifyPrompts {
  review(diff: string, checkReport: string): string;
  fix(problems: string): string;
  commitLabel(kind: "review" | "failing checks", round: number): string;
}

export async function verifyAndFix(
  ctx: PipelineContext,
  task: Task,
  app: AppConfig,
  ws: git.Workspace,
  prompts: VerifyPrompts,
): Promise<{ checks: CheckResult; review?: P.Review; ok: boolean }> {
  const { cfg, board, log } = ctx;
  const coder = driver(cfg, ctx.agents.code);
  const reviewer = driver(cfg, ctx.agents.review);
  const onClaudeRateLimit = ctx.onClaudeRateLimit;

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
      log(`${task.key}: reviewing with ${reviewer.label}`);
      review = await reviewer.ask<P.Review>({
        cwd: ws.dir,
        prompt: prompts.review(await git.diffAgainstBase(ws), checks.report),
        schema: P.REVIEW_SCHEMA,
        role: "review",
        model: modelFor(cfg, reviewer.id, "review"),
        onClaudeRateLimit,
      });
      if (review.verdict === "approve") break;
      problems = `The reviewer asked for changes:\n\n${P.renderReview(review)}`;
    }
    if (round >= cfg.maxFixRounds) break;
    log(`${task.key}: fix round ${round + 1} with ${coder.label}`);
    await board.update(task.pageId, { status: "Coding" });
    await coder.edit({ cwd: ws.dir, prompt: prompts.fix(problems), model: modelFor(cfg, coder.id, "code"), onClaudeRateLimit });
    await git.commitAll(ws.dir, prompts.commitLabel(checks.ok ? "review" : "failing checks", round + 1));
  }

  const ok = checks.ok && review?.verdict === "approve";
  return { checks, review, ok };
}

export async function runTask(ctx: PipelineContext, task: Task, app: AppConfig): Promise<TaskOutcome> {
  const { cfg, board, log } = ctx;
  const planner = driver(cfg, ctx.agents.plan);
  const coder = driver(cfg, ctx.agents.code);
  const reviewer = driver(cfg, ctx.agents.review);
  const onClaudeRateLimit = ctx.onClaudeRateLimit;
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
  await runSetup(app, ws);

  // 3. Plan (read-only). A resumed task reuses its saved plan instead of spending usage again.
  let plan: P.Plan;
  if (ws.resumed && existsSync(planFile)) {
    plan = JSON.parse(readFileSync(planFile, "utf8")) as P.Plan;
    log(`${task.key}: reusing saved plan`);
  } else {
    log(`${task.key}: planning with ${planner.label}`);
    plan = await planner.ask<P.Plan>({ cwd: ws.dir, prompt: P.planPrompt(task, app.checks), schema: P.PLAN_SCHEMA, role: "plan", model: modelFor(cfg, planner.id, "plan"), onClaudeRateLimit });
    writeFileSync(planFile, JSON.stringify(plan, null, 2));
    await board.appendSection(task.pageId, `Plan (${planner.label})`, P.renderPlan(plan));
  }

  // 4. Code. Skipped when a resumed worktree already has work in it.
  const commitMsg = `${task.key}: ${task.title}${git.issueNumber(task.githubIssue) ? ` (#${git.issueNumber(task.githubIssue)})` : ""}`;
  const hasWork = ws.resumed && ((await git.commitsAhead(ws)) > 0 || (await git.hasUncommitted(ws.dir)));
  await board.update(task.pageId, { status: "Coding" });
  if (!hasWork) {
    log(`${task.key}: coding with ${coder.label}`);
    await coder.edit({ cwd: ws.dir, prompt: P.codePrompt(task, plan, app.checks), model: modelFor(cfg, coder.id, "code"), onClaudeRateLimit });
  }
  await git.commitAll(ws.dir, `${commitMsg}\n\nPlanned by ${planner.label}, written by ${coder.label} (nightshift).`);
  if ((await git.commitsAhead(ws)) === 0) {
    throw new Error(`${coder.label} finished without changing any files.`);
  }

  // 5. Verify: checks, then review; the coding agent fixes what fails, up to maxFixRounds.
  const { checks, review, ok } = await verifyAndFix(ctx, task, app, ws, {
    review: (d, r) => P.reviewPrompt(task, plan, d, r),
    fix: (p) => P.fixPrompt(task, plan, p),
    commitLabel: (k, n) => `${task.key}: address ${k} (round ${n})`,
  });
  if (review) await board.appendSection(task.pageId, `Review (${reviewer.label})`, P.renderReview(review));

  // 6. Push and open the PR. Never merged here: a human merges.
  await git.push(ws);
  const shots = await captureBeforeAfter(app, ws, task, cfg.stateDir, (m) => log(`${task.key}: ${m}`));
  const shotLine = screenshotLogLine(shots);
  log(`${task.key}: ${shotLine}`);
  const prTitle = `${task.key}: ${task.title}`;
  const prUrl = await git.openPullRequest(app, ws, prTitle, P.prBody(task, plan, review, checks.report, git.issueNumber(task.githubIssue), { plan: planner.label, code: coder.label, review: reviewer.label }, renderScreenshotSection(shots)), app.draftPullRequests || !ok);
  const stat = await git.diffStat(ws);
  const summary = ok
    ? `Ready for review. ${stat.split("\n").pop() ?? ""}`
    : `Needs you: ${checks.ok ? "the reviewer still requests changes" : "checks still fail"} after ${cfg.maxFixRounds} fix round(s). Draft PR opened.`;
  const runLogBase = `${new Date().toISOString()} ${summary}\n${checks.report}`;
  await board.update(task.pageId, {
    status: ok ? "In review" : "Blocked",
    pr: prUrl,
    blockedReason: ok ? null : summary,
    runLog: shots.kind !== "skipped" || app.screenshots ? `${runLogBase}\n${shotLine}` : runLogBase,
    touchLastRun: true,
  });
  await board.appendSection(task.pageId, "Result", `${summary}\n\nPR: ${prUrl}\n\n${checks.report}`);
  if (ok) await git.removeWorkspace(app, ws).catch(() => undefined);
  return { ok, prUrl, summary };
}
