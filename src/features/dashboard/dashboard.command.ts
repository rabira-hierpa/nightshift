/** `nightshift dashboard`: serves the live log and stats page. */
import { createContext } from "../../context.js";
import { flag, type Command } from "../../shared/command.js";
import { startDashboard } from "./server.js";

async function dashboard(argv: string[]): Promise<void> {
  const ctx = createContext();
  const host = flag(argv, "host") ?? process.env.NIGHTSHIFT_DASHBOARD_HOST ?? "127.0.0.1";
  const port = Number(flag(argv, "port") ?? process.env.NIGHTSHIFT_DASHBOARD_PORT ?? 4777);
  const token = process.env.NIGHTSHIFT_DASHBOARD_TOKEN || undefined;
  await startDashboard(ctx, { host, port, token });
  const shown = host === "0.0.0.0" || host === "::" ? "localhost" : host;
  console.log(`nightshift dashboard: http://${shown}:${port}/${token ? "?token=…" : ""}`);
  console.log(`Following ${ctx.store.logFile}. Ctrl-C to stop.`);
  await new Promise(() => undefined); // serve until stopped
}

export const dashboardCommand: Command = {
  name: "dashboard",
  args: "[--port 4777] [--host 127.0.0.1]",
  summary: "Web page with the live log, the usage window and run stats",
  flags: [{ name: "port", value: true }, { name: "host", value: true }],
  run: dashboard,
};
