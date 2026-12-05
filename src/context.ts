/** Composition root: loads config and .env, then wires the state store and the task source (Notion, GitHub Issues or tasks.md). */
import { dirname, resolve } from "node:path";
import { TaskBoard } from "./features/board/board.js";
import { GitHubTaskSource } from "./features/board/github.js";
import { MarkdownTaskSource } from "./features/board/markdown.js";
import type { TaskSource } from "./features/board/source.js";
import { defaultConfigPath, loadConfig, loadDotEnv, type Config } from "./shared/config.js";
import { StateStore } from "./shared/state.js";

export interface AppContext {
  configPath: string;
  cfg: Config;
  store: StateStore;
  board: TaskSource;
}

export function createTaskSource(cfg: Config): TaskSource {
  switch (cfg.source.type) {
    case "github":
      return new GitHubTaskSource(cfg.apps);
    case "markdown":
      return new MarkdownTaskSource(cfg.apps, cfg.source.path);
    default: {
      const n = cfg.notion!; // guaranteed by the schema refinement
      const token = process.env[n.tokenEnv];
      if (!token) throw new Error(`Set ${n.tokenEnv} (Notion integration secret) in .env next to the config.`);
      return new TaskBoard(token, n.dataSourceId);
    }
  }
}

export function createContext(): AppContext {
  const configPath = defaultConfigPath();
  loadDotEnv(resolve(dirname(configPath), ".env"));
  const cfg = loadConfig(configPath);
  return { configPath, cfg, store: new StateStore(cfg.stateDir), board: createTaskSource(cfg) };
}
