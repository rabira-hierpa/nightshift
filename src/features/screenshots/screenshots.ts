import { mkdirSync, readFileSync } from "node:fs";
import { basename, extname, join } from "node:path";
import type { AppConfig } from "../../shared/config.js";
import { runShell, tail } from "../../shared/proc.js";
import type { Task } from "../board/board.js";
import * as git from "../git/git.js";
import type { Workspace } from "../git/git.js";
import { publishAssets, rawUrl } from "./assets.js";
import { findBrowser, screenshot, startApp, waitForUrl } from "./capture.js";
import { decodePng, diffRatio, isNoticeable } from "./png.js";

export const UI_EXTENSIONS = [".html", ".htm", ".css", ".scss", ".sass", ".less", ".tsx", ".jsx", ".vue", ".svelte"];

export function isUiChange(files: string[], force = false): boolean {
  return force || files.some((f) => UI_EXTENSIONS.includes(extname(f).toLowerCase()));
}

export interface ShotRow {
  url: string;
  viewport: string /* "1280×800" */;
  before: string;
  after: string /* image URLs */;
  ratio: number;
}

export type ScreenshotResult =
  | { kind: "skipped"; reason: string }
  | { kind: "no-change" }
  | { kind: "changed"; rows: ShotRow[] }
  | { kind: "failed"; reason: string };

export function renderScreenshotSection(r: ScreenshotResult): string {
  if (r.kind === "changed") {
    const rows = r.rows.map((row) => {
      const u = new URL(row.url);
      return `| \`${u.pathname}${u.search}\` | ${row.viewport} | ![before](${row.before}) | ![after](${row.after}) |`;
    });
    return ["### Before / After", "", "| Page | Viewport | Before | After |", "|---|---|---|---|", ...rows].join("\n");
  }
  if (r.kind === "no-change") return "### Before / After\nNo visible change.";
  return "";
}

export function screenshotLogLine(r: ScreenshotResult): string {
  if (r.kind === "skipped") return `Screenshots: skipped (${r.reason})`;
  if (r.kind === "no-change") return "Screenshots: no visible change";
  if (r.kind === "changed") return `Screenshots: ${r.rows.length} changed view(s) added`;
  return `Screenshots: capture failed: ${r.reason}`;
}

interface CapturedShot {
  url: string;
  viewport: { width: number; height: number };
  file: string;
}

export async function captureBeforeAfter(
  app: AppConfig,
  ws: Workspace,
  task: Pick<Task, "key">,
  stateDir: string,
  log: (m: string) => void,
): Promise<ScreenshotResult> {
  try {
    if (!app.screenshots) return { kind: "skipped", reason: "no screenshots config" };
    const cfg = app.screenshots;
    const files = await git.changedFiles(ws);
    if (!isUiChange(files, cfg.ui)) return { kind: "skipped", reason: "no UI files changed" };

    const browser = findBrowser(cfg.browserCommand);
    if (!browser) throw new Error("no Chrome/Chromium/Edge found; set apps[].screenshots.browserCommand");

    const out = join(stateDir, "screenshots", task.key, String(Date.now()));
    mkdirSync(out, { recursive: true });

    const shoot = async (dir: string, label: string): Promise<CapturedShot[]> => {
      const server = startApp(cfg.startCommand, dir);
      const shots: CapturedShot[] = [];
      try {
        await waitForUrl(cfg.urls[0]!, cfg.startTimeoutSeconds * 1000, () => server.exited);
        let i = 0;
        for (const url of cfg.urls) {
          for (const vp of cfg.viewports) {
            const file = join(out, `${i}-${vp.width}x${vp.height}-${label}.png`);
            await screenshot(browser, url, vp, file, join(out, `profile-${label}`));
            shots.push({ url, viewport: vp, file });
            i++;
          }
        }
        return shots;
      } finally {
        await server.stop();
      }
    };

    const baseDir = join(stateDir, "worktrees", app.name, `__base-${task.key.toLowerCase()}`);
    let beforeShots: CapturedShot[];
    try {
      await git.addDetachedWorktree(app.repoPath, baseDir, ws.base);
      if (app.setupCommand) {
        const setup = await runShell(app.setupCommand, { cwd: baseDir, timeoutMs: 30 * 60_000 });
        if (setup.code !== 0 || setup.timedOut) {
          throw new Error(`Setup "${app.setupCommand}" failed: ${tail(setup.stderr || setup.stdout, 1200)}`);
        }
      }
      beforeShots = await shoot(baseDir, "before");
    } finally {
      await git.removeWorktreeDir(app.repoPath, baseDir).catch(() => {});
    }

    const afterShots = await shoot(ws.dir, "after");

    const kept: { before: CapturedShot; after: CapturedShot; ratio: number }[] = [];
    const n = Math.min(beforeShots.length, afterShots.length);
    for (let i = 0; i < n; i++) {
      const before = beforeShots[i]!;
      const after = afterShots[i]!;
      const ratio = diffRatio(decodePng(readFileSync(before.file)), decodePng(readFileSync(after.file)));
      log(`diff ${before.url} ${before.viewport.width}x${before.viewport.height}: ${ratio}`);
      if (isNoticeable(ratio, cfg.diffThreshold)) kept.push({ before, after, ratio });
    }

    if (kept.length === 0) return { kind: "no-change" };

    const assetFiles = kept.flatMap((p) => [
      { path: `${task.key}/${basename(out)}/${basename(p.before.file)}`, file: p.before.file },
      { path: `${task.key}/${basename(out)}/${basename(p.after.file)}`, file: p.after.file },
    ]);
    const sha = await publishAssets(app.repoPath, assetFiles, `${task.key}: screenshots`);
    const rows: ShotRow[] = kept.map((p) => ({
      url: p.before.url,
      viewport: `${p.before.viewport.width}×${p.before.viewport.height}`,
      before: rawUrl(app.githubRepo, sha, `${task.key}/${basename(out)}/${basename(p.before.file)}`),
      after: rawUrl(app.githubRepo, sha, `${task.key}/${basename(out)}/${basename(p.after.file)}`),
      ratio: p.ratio,
    }));
    return { kind: "changed", rows };
  } catch (e) {
    return { kind: "failed", reason: e instanceof Error ? e.message : String(e) };
  }
}
