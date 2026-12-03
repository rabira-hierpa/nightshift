import type { Config } from "./config.js";
import { run } from "./proc.js";

/** AppleScript string literal: backslashes and quotes escaped. */
export function appleScriptString(text: string): string {
  return `"${text.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

export async function notify(cfg: Config["notify"], title: string, message: string): Promise<void> {
  const jobs: Promise<unknown>[] = [];
  if (cfg.macos && process.platform === "darwin") {
    const script = `display notification ${appleScriptString(message.slice(0, 240))} with title ${appleScriptString(title)} sound name "Submarine"`;
    jobs.push(run("osascript", ["-e", script], { cwd: process.cwd() }).catch(() => undefined));
  }
  if (cfg.ntfyTopic) {
    jobs.push(
      fetch(`https://ntfy.sh/${encodeURIComponent(cfg.ntfyTopic)}`, { method: "POST", headers: { Title: title }, body: message }).catch(() => undefined),
    );
  }
  await Promise.all(jobs);
}
