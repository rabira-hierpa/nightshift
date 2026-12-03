/** Finds an app's logo in its repo and decides what icon its Notion task pages get. */
import { execFileSync } from "node:child_process";
import { existsSync, statSync } from "node:fs";
import { isAbsolute, resolve } from "node:path";
import type { AppConfig } from "../../shared/config.js";

export type AppIcon = { type: "emoji"; emoji: string } | { type: "external"; url: string } | { type: "file"; path: string };

const IMAGE = /\.(png|jpe?g|webp|gif|svg)$/i;
const SKIP = /(^|\/)(node_modules|vendor|Pods|\.git|dist|build\/intermediates)\/|AppIcon\.appiconset|mipmap-|drawable-|\/(test|tests|__tests__|fixtures|e2e)\//i;
const NAME_RANK: [RegExp, number][] = [
  [/^logo([-_.]?(mark|icon|square|512|1024))?\.[a-z]+$/i, 0],
  [/^(app[-_]?)?icon([-_.]?(512|1024|256))?\.[a-z]+$/i, 1],
  [/^apple-touch-icon.*\.[a-z]+$/i, 2],
  [/logo/i, 3],
  [/^favicon.*\.[a-z]+$/i, 4],
  [/icon/i, 5],
];

/** Picks the most logo-like image from a list of repo paths. Pure, so it is unit-tested. */
export function pickLogo(paths: string[]): string | undefined {
  let best: { path: string; score: number } | undefined;
  for (const path of paths) {
    if (!IMAGE.test(path) || SKIP.test(path)) continue;
    const base = path.split("/").pop()!;
    const rank = NAME_RANK.find(([re]) => re.test(base))?.[1];
    if (rank === undefined) continue;
    // Name first, then raster over SVG (Notion renders both, raster more reliably), then the shallowest path.
    const score = rank * 100 + (/\.svg$/i.test(base) ? 20 : 0) + path.split("/").length;
    if (!best || score < best.score) best = { path, score };
  }
  return best?.path;
}

/** The logo file tracked in the repo, if any. */
export function detectLogo(repoPath: string): string | undefined {
  try {
    const files = execFileSync("git", ["ls-files"], { cwd: repoPath, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 }).split("\n");
    const found = pickLogo(files);
    return found ? resolve(repoPath, found) : undefined;
  } catch {
    return undefined;
  }
}

/** What icon an app's task pages get: the configured one, else the logo found in its repo. */
export function appIcon(app: AppConfig): AppIcon | undefined {
  const icon = app.icon?.trim();
  if (icon) {
    if (/^https:\/\//i.test(icon)) return { type: "external", url: icon };
    if (!IMAGE.test(icon) && [...icon].length <= 4) return { type: "emoji", emoji: icon };
    const path = isAbsolute(icon) ? icon : resolve(app.repoPath, icon.replace(/^~\//, `${process.env.HOME}/`));
    return existsSync(path) ? { type: "file", path } : undefined;
  }
  const found = detectLogo(app.repoPath);
  return found ? { type: "file", path: found } : undefined;
}

/** Changes whenever the icon would change, so pages are only updated when needed. */
export function iconKey(app: string, icon: AppIcon): string {
  if (icon.type === "emoji") return `${app}|emoji|${icon.emoji}`;
  if (icon.type === "external") return `${app}|url|${icon.url}`;
  const st = statSync(icon.path);
  return `${app}|file|${icon.path}|${st.size}|${st.mtimeMs}`;
}
