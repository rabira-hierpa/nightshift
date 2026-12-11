import { existsSync } from "node:fs";
import { dirname } from "node:path";
import spawn from "cross-spawn";
import { findOnPath, run, shellArgs, tail } from "../../shared/proc.js";

export const BROWSER_CANDIDATES: string[] = [
  "google-chrome",
  "google-chrome-stable",
  "chromium",
  "chromium-browser",
  "chrome",
  "microsoft-edge",
  "msedge",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/Applications/Chromium.app/Contents/MacOS/Chromium",
  "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
  "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
  "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
];

export function findBrowser(preferred?: string, path = process.env.PATH ?? ""): string | undefined {
  if (preferred) return findOnPath(preferred, path);
  for (const candidate of BROWSER_CANDIDATES) {
    const found = findOnPath(candidate, path);
    if (found) return found;
  }
  return undefined;
}

export async function screenshot(
  browser: string,
  url: string,
  viewport: { width: number; height: number },
  outFile: string,
  profileDir: string,
): Promise<void> {
  const res = await run(
    browser,
    [
      "--headless=new",
      "--disable-gpu",
      "--hide-scrollbars",
      "--no-first-run",
      "--no-default-browser-check",
      "--force-device-scale-factor=1",
      `--user-data-dir=${profileDir}`,
      `--window-size=${viewport.width},${viewport.height}`,
      "--virtual-time-budget=3000",
      `--screenshot=${outFile}`,
      url,
    ],
    { cwd: dirname(outFile), timeoutMs: 60_000 },
  );
  if (res.code !== 0 || res.timedOut || !existsSync(outFile)) {
    throw new Error(`screenshot failed: ${tail(res.stderr || res.stdout || (res.timedOut ? "timed out" : "output file missing"), 800)}`);
  }
}

export interface RunningApp {
  stop(): Promise<void>;
  exited: boolean;
}

function isEsrch(e: unknown): boolean {
  return typeof e === "object" && e !== null && "code" in e && (e as { code?: string }).code === "ESRCH";
}

export function startApp(commandLine: string, cwd: string): RunningApp {
  const win = process.platform === "win32";
  const child = win
    ? spawn(process.env.ComSpec || "cmd.exe", ["/d", "/s", "/c", commandLine], { cwd, stdio: "ignore" })
    : spawn(process.env.SHELL || "/bin/sh", shellArgs(commandLine), { cwd, detached: true, stdio: "ignore" });

  const app: RunningApp = {
    exited: false,
    async stop() {
      const pid = child.pid;
      if (app.exited || pid === undefined) return;
      if (win) {
        await run("taskkill", ["/pid", String(pid), "/T", "/F"], { cwd });
        await waitForExit(child, 5_000);
        return;
      }
      try {
        process.kill(-pid, "SIGTERM");
      } catch (e) {
        if (!isEsrch(e)) throw e;
        return;
      }
      const ended = await waitForExit(child, 5_000);
      if (!ended) {
        try {
          process.kill(-pid, "SIGKILL");
        } catch (e) {
          if (!isEsrch(e)) {
            // swallow only ESRCH; other errors still shouldn't block cleanup of a dead group
          }
        }
        await waitForExit(child, 2_000);
      }
    },
  };

  child.on("exit", () => {
    app.exited = true;
  });
  child.on("error", () => {
    app.exited = true;
  });

  return app;
}

function waitForExit(child: ReturnType<typeof spawn>, ms: number): Promise<boolean> {
  if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve(true);
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(child.exitCode !== null || child.signalCode !== null), ms);
    child.once("exit", () => {
      clearTimeout(timer);
      resolve(true);
    });
  });
}

export async function waitForUrl(url: string, timeoutMs: number, exited?: () => boolean): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  const seconds = timeoutMs / 1000;
  while (Date.now() < deadline) {
    if (exited?.()) throw new Error(`server exited before ${url} answered`);
    try {
      await fetch(url, { signal: AbortSignal.timeout(5000) });
      return;
    } catch {
      // not answering yet
    }
    if (exited?.()) throw new Error(`server exited before ${url} answered`);
    const remaining = deadline - Date.now();
    if (remaining <= 0) break;
    await new Promise((r) => setTimeout(r, Math.min(1000, remaining)));
  }
  throw new Error(`${url} did not answer within ${seconds}s`);
}
