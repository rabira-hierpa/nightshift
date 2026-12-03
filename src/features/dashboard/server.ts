/**
 * The dashboard's HTTP server: the page, JSON stats, and the log as a live stream (server-sent events).
 * Node built-ins only. Listens on 127.0.0.1 unless told otherwise; off-machine it requires a token.
 */
import { closeSync, existsSync, openSync, readSync, statSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { timingSafeEqual } from "node:crypto";
import type { AppContext } from "../../context.js";
import type { TaskSummary } from "../board/board.js";
import { resetUsageWindow } from "../scheduler/reset.js";
import { snapshot } from "../status/snapshot.js";
import { PAGE } from "./page.js";
import { computeStats } from "./stats.js";

export interface DashboardOptions {
  host: string;
  port: number;
  /** Required when host is not loopback. Sent as ?token= or "Authorization: Bearer". */
  token?: string;
}

const STATS_BYTES = 8 * 1024 * 1024;
const BACKLOG_LINES = 400;
const BOARD_TTL_MS = 60_000;

/** Reads up to maxBytes from the end of a file, dropping a cut-off first line. */
export function readTail(file: string, maxBytes: number): string[] {
  if (!existsSync(file)) return [];
  const size = statSync(file).size;
  const start = Math.max(0, size - maxBytes);
  const text = readRange(file, start, size);
  const lines = text.split("\n").filter(Boolean);
  return start > 0 ? lines.slice(1) : lines;
}

function readRange(file: string, start: number, end: number): string {
  if (end <= start) return "";
  const fd = openSync(file, "r");
  try {
    const buf = Buffer.alloc(end - start);
    readSync(fd, buf, 0, buf.length, start);
    return buf.toString("utf8");
  } finally {
    closeSync(fd);
  }
}

const isLoopback = (host: string): boolean => host === "127.0.0.1" || host === "localhost" || host === "::1";

function authorized(req: IncomingMessage, url: URL, token: string | undefined): boolean {
  if (!token) return true;
  const given = url.searchParams.get("token") ?? req.headers.authorization?.replace(/^Bearer /, "") ?? "";
  const a = Buffer.from(given);
  const b = Buffer.from(token);
  return a.length === b.length && timingSafeEqual(a, b);
}

/**
 * Guards the one state-changing route against other websites posting to the local dashboard:
 * the custom header forces a CORS preflight (which this server never approves), and Origin, when sent, must be this host.
 */
function sameOrigin(req: IncomingMessage): boolean {
  if (req.headers["x-nightshift"] !== "1") return false;
  const origin = req.headers.origin;
  if (!origin) return true;
  try {
    return new URL(origin).host === req.headers.host;
  } catch {
    return false;
  }
}

function json(res: ServerResponse, body: unknown, status = 200): void {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  res.end(JSON.stringify(body));
}

export function startDashboard(ctx: AppContext, opts: DashboardOptions): Promise<Server> {
  if (!isLoopback(opts.host) && !opts.token) {
    throw new Error(`Refusing to serve on ${opts.host} without a token: set NIGHTSHIFT_DASHBOARD_TOKEN, or keep the default host 127.0.0.1.`);
  }
  const { cfg, store, board } = ctx;
  let boardCache: { at: number; tasks?: TaskSummary[]; error?: string } | undefined;

  async function boardTasks(): Promise<{ tasks?: TaskSummary[]; error?: string; fetchedAt?: string }> {
    if (!boardCache || Date.now() - boardCache.at > BOARD_TTL_MS) {
      try {
        boardCache = { at: Date.now(), tasks: await board.listTasks() };
      } catch (e) {
        boardCache = { at: Date.now(), tasks: boardCache?.tasks, error: e instanceof Error ? e.message : String(e) };
      }
    }
    return { tasks: boardCache.tasks, error: boardCache.error, fetchedAt: new Date(boardCache.at).toISOString() };
  }

  function streamLog(req: IncomingMessage, res: ServerResponse): void {
    res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-store", connection: "keep-alive" });
    const send = (event: string, data: unknown): void => void res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    const file = store.logFile;
    send("backlog", readTail(file, 256 * 1024).slice(-BACKLOG_LINES));
    let offset = existsSync(file) ? statSync(file).size : 0;
    let partial = "";
    const timer = setInterval(() => {
      if (!existsSync(file)) return;
      const size = statSync(file).size;
      if (size < offset) offset = 0; // rotated or truncated
      if (size === offset) return;
      const chunk = partial + readRange(file, offset, size);
      offset = size;
      const lines = chunk.split("\n");
      partial = lines.pop() ?? "";
      if (lines.length) send("lines", lines.filter(Boolean));
    }, 1000);
    const ping = setInterval(() => res.write(": ping\n\n"), 25_000);
    req.on("close", () => {
      clearInterval(timer);
      clearInterval(ping);
    });
  }

  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    if (!authorized(req, url, opts.token)) {
      res.writeHead(401, { "content-type": "text/plain" });
      res.end("Unauthorized: add ?token=… to the URL.");
      return;
    }
    try {
      switch (url.pathname) {
        case "/":
          res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
          res.end(PAGE);
          return;
        case "/api/summary":
          json(res, {
            snapshot: snapshot(cfg, store),
            stats: computeStats(readTail(store.logFile, STATS_BYTES)),
            apps: cfg.apps.map((a) => ({ name: a.name, githubRepo: a.githubRepo, baseBranch: a.baseBranch })),
          });
          return;
        case "/api/board":
          if (url.searchParams.has("refresh")) boardCache = undefined;
          json(res, await boardTasks());
          return;
        case "/api/reset":
          if (req.method !== "POST") return json(res, { error: "POST only" }, 405);
          if (!sameOrigin(req)) return json(res, { error: "cross-site request refused" }, 403);
          json(res, await resetUsageWindow(store, board, { startRun: url.searchParams.get("run") !== "0" }));
          return;
        case "/api/logs":
          streamLog(req, res);
          return;
        default:
          json(res, { error: "not found" }, 404);
      }
    } catch (e) {
      json(res, { error: e instanceof Error ? e.message : String(e) }, 500);
    }
  });

  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(opts.port, opts.host, () => resolve(server));
  });
}
