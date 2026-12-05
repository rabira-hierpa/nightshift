/**
 * Puts each app's logo on its Notion task pages, so the board shows at a glance which app a task is for.
 * Logo files are uploaded to Notion once and reused; icons.json in the state dir remembers what was set.
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Config } from "../../shared/config.js";
import type { TaskSource } from "../board/source.js";
import { appIcon, iconKey, type AppIcon } from "./logo.js";

interface IconState {
  /** iconKey → Notion file upload id. */
  uploads: Record<string, string>;
  /** page id → iconKey last set on it. */
  pages: Record<string, string>;
}

export interface IconSyncResult {
  updated: string[];
  skipped: { app: string; why: string }[];
}

function load(file: string): IconState {
  try {
    if (!existsSync(file)) return { uploads: {}, pages: {} };
    const raw = JSON.parse(readFileSync(file, "utf8")) as Partial<IconState>;
    return { uploads: raw.uploads ?? {}, pages: raw.pages ?? {} };
  } catch {
    return { uploads: {}, pages: {} };
  }
}

export async function syncTaskIcons(cfg: Config, board: TaskSource, opts: { force?: boolean } = {}): Promise<IconSyncResult> {
  if (!board.setIcon || !board.uploadFile) return { updated: [], skipped: [] };
  const setIcon = board.setIcon.bind(board);
  const uploadFile = board.uploadFile.bind(board);
  const file = join(cfg.stateDir, "icons.json");
  const state = load(file);
  const result: IconSyncResult = { updated: [], skipped: [] };
  const icons = new Map<string, { icon: AppIcon; key: string } | undefined>();
  for (const app of cfg.apps) {
    const icon = appIcon(app);
    icons.set(app.name, icon && { icon, key: iconKey(app.name, icon) });
    if (!icon) result.skipped.push({ app: app.name, why: "no logo found: set apps[].icon (emoji, https URL or image path)" });
  }

  const upload = async (key: string, path: string, fresh: boolean): Promise<string> => {
    if (!fresh && state.uploads[key]) return state.uploads[key]!;
    const id = await uploadFile(path);
    state.uploads[key] = id;
    return id;
  };

  try {
    for (const task of await board.listTasks()) {
      const entry = icons.get(task.app);
      if (!entry || (!opts.force && state.pages[task.pageId] === entry.key)) continue;
      const { icon, key } = entry;
      if (icon.type === "file") {
        try {
          await setIcon(task.pageId, { type: "file_upload", id: await upload(key, icon.path, false) });
        } catch {
          // A cached upload Notion no longer accepts: upload again once.
          await setIcon(task.pageId, { type: "file_upload", id: await upload(key, icon.path, true) });
        }
      } else await setIcon(task.pageId, icon.type === "emoji" ? { type: "emoji", emoji: icon.emoji } : { type: "external", url: icon.url });
      state.pages[task.pageId] = key;
      result.updated.push(task.key);
    }
  } finally {
    writeFileSync(file, `${JSON.stringify(state, null, 2)}\n`);
  }
  return result;
}
