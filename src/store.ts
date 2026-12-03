import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync, appendFileSync } from "node:fs";
import { join } from "node:path";
import { emptyState, type State } from "./window.js";

export class StateStore {
  private readonly file: string;
  private readonly lock: string;
  readonly logFile: string;

  constructor(private readonly dir: string) {
    mkdirSync(dir, { recursive: true });
    this.file = join(dir, "state.json");
    this.lock = join(dir, "run.lock");
    this.logFile = join(dir, "nightshift.log");
  }

  read(now = new Date()): State {
    if (!existsSync(this.file)) return emptyState(now);
    try {
      return { ...emptyState(now), ...(JSON.parse(readFileSync(this.file, "utf8")) as State) };
    } catch {
      return emptyState(now);
    }
  }

  write(state: State): void {
    const tmp = `${this.file}.tmp`;
    writeFileSync(tmp, `${JSON.stringify(state, null, 2)}\n`);
    renameSync(tmp, this.file);
  }

  update(fn: (s: State) => State): State {
    const next = fn(this.read());
    this.write(next);
    return next;
  }

  /** One run at a time. A stale lock (dead pid) is taken over. */
  acquire(): boolean {
    if (existsSync(this.lock)) {
      const pid = Number(readFileSync(this.lock, "utf8"));
      if (pid && isAlive(pid)) return false;
    }
    writeFileSync(this.lock, String(process.pid));
    return true;
  }

  release(): void {
    if (existsSync(this.lock) && Number(readFileSync(this.lock, "utf8")) === process.pid) rmSync(this.lock);
  }

  log(message: string): void {
    const line = `${new Date().toISOString()} ${message}`;
    console.log(line);
    appendFileSync(this.logFile, `${line}\n`);
  }
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}
