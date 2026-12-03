/** Composition root: loads config and .env, then wires the state store and the Notion board. */
import { dirname, resolve } from "node:path";
import { TaskBoard } from "./features/board/board.js";
import { defaultConfigPath, loadConfig, loadDotEnv, type Config } from "./shared/config.js";
import { StateStore } from "./shared/state.js";

export interface AppContext {
  configPath: string;
  cfg: Config;
  store: StateStore;
  board: TaskBoard;
}

export function createContext(): AppContext {
  const configPath = defaultConfigPath();
  loadDotEnv(resolve(dirname(configPath), ".env"));
  const cfg = loadConfig(configPath);
  const token = process.env[cfg.notion.tokenEnv];
  if (!token) throw new Error(`Set ${cfg.notion.tokenEnv} (Notion integration secret) in .env next to the config.`);
  return { configPath, cfg, store: new StateStore(cfg.stateDir), board: new TaskBoard(token, cfg.notion.dataSourceId) };
}
