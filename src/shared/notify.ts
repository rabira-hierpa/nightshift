/** Desktop and phone notifications. Best effort: a notification that fails never stops a run. */
import type { Config } from "./config.js";
import { findOnPath, run } from "./proc.js";

/** AppleScript string literal: backslashes and quotes escaped. */
export function appleScriptString(text: string): string {
  return `"${text.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

/** PowerShell single-quoted string: quotes doubled. */
export function powerShellString(text: string): string {
  return `'${text.replace(/'/g, "''")}'`;
}

function desktop(title: string, message: string): Promise<unknown> {
  const body = message.slice(0, 240);
  const opts = { cwd: process.cwd(), timeoutMs: 15_000 };
  if (process.platform === "darwin") {
    return run("osascript", ["-e", `display notification ${appleScriptString(body)} with title ${appleScriptString(title)} sound name "Submarine"`], opts);
  }
  if (process.platform === "win32") {
    // A tray balloon: works on every Windows without extra modules.
    const script = [
      "Add-Type -AssemblyName System.Windows.Forms",
      "$n = New-Object System.Windows.Forms.NotifyIcon",
      "$n.Icon = [System.Drawing.SystemIcons]::Information",
      "$n.Visible = $true",
      `$n.ShowBalloonTip(10000, ${powerShellString(title)}, ${powerShellString(body)}, 'Info')`,
      "Start-Sleep -Seconds 6",
      "$n.Dispose()",
    ].join("; ");
    return run("powershell.exe", ["-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-Command", script], opts);
  }
  // Linux and the BSDs: freedesktop notifications, when a desktop session is there to show them.
  if (findOnPath("notify-send")) return run("notify-send", ["--app-name=nightshift", title, body], opts);
  return Promise.resolve();
}

export async function notify(cfg: Config["notify"], title: string, message: string): Promise<void> {
  const jobs: Promise<unknown>[] = [];
  if (cfg.desktop) jobs.push(desktop(title, message).catch(() => undefined));
  if (cfg.ntfyTopic) {
    jobs.push(
      fetch(`https://ntfy.sh/${encodeURIComponent(cfg.ntfyTopic)}`, { method: "POST", headers: { Title: title }, body: message }).catch(() => undefined),
    );
  }
  await Promise.all(jobs);
}
