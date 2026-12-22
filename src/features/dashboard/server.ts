/**
 * The dashboard's HTTP server: the page, JSON stats, and the log as a live stream (server-sent events).
 * Node built-ins only. Listens on 127.0.0.1 unless told otherwise; off-machine it requires a token.
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { timingSafeEqual } from "node:crypto";
import { closeSync, createReadStream, existsSync, openSync, readSync, statSync } from "node:fs";
import { extname } from "node:path";
import { ZodError } from "zod";
import { createContext, type AppContext } from "../../context.js";
import { readRawConfig, writeRawConfig } from "../../shared/config.js";
import { syncTaskIcons } from "../icons/icons.js";
import { appIcon } from "../icons/logo.js";
import { currentSettings, modelChoices, saveAgentSettings, type AgentSettings } from "../models/models.js";
import { detectAgents, modelFor, resolveRoles, type AgentStatus } from "../agents/registry.js";
import { listLocalModels } from "../agents/local.js";
import { ROLES } from "../../shared/agents.js";
import type { TaskSummary } from "../board/board.js";
import { dependencyStates, type DependencyState } from "../scheduler/deps.js";
import { resetUsageWindow } from "../scheduler/reset.js";
import { startNow } from "../scheduler/ondemand.js";
import { moveTask } from "../scheduler/move.js";
import { snapshot } from "../status/snapshot.js";
import { collectChecks } from "../doctor/doctor.command.js";
import { buildChecklist, type Check, type Checklist } from "../doctor/checklist.js";
import { ASSETS, LOGO_SVG, PAGE } from "./page.js";
import { computeStats } from "./stats.js";
import { feedbackLine } from "./feedback.js";

/** Serves a fixed dashboard asset (CSS, JS, fonts). Returns false when the path isn't one. */
export function serveAsset(pathname: string, res: ServerResponse): boolean {
  const a = ASSETS[pathname];
  if (!a) return false;
  res.writeHead(200, { "content-type": a.type, "cache-control": a.cache, "x-content-type-options": "nosniff" });
  res.end(a.body);
  return true;
}

export interface DashboardOptions {
  host: string;
  port: number;
  /** Required when host is not loopback. Sent as ?token= or "Authorization: Bearer". */
  token?: string;
  /** Runs the setup checks; tests inject a fake. Defaults to doctor's checks without --live. */
  checks?: () => Promise<Check[]>;
}

const STATS_BYTES = 8 * 1024 * 1024;
const BACKLOG_LINES = 400;
const BOARD_TTL_MS = 60_000;
const CHECKLIST_TTL_MS = 5 * 60_000;

/** What the server remembers of the board: the last good list, when it was fetched (okAt), and the last error. */
export interface BoardCache { at: number; okAt?: number; tasks?: TaskSummary[]; error?: string }
export interface BoardTask extends TaskSummary {
  /** Depends on as task keys, each with whether it is Done. Only set when the task has dependencies on the board. */
  deps?: DependencyState[];
}
export interface BoardResponse { tasks?: BoardTask[]; error?: string; fetchedAt?: string; statuses?: string[]; notionUrl?: string }

/** Attach deps (keys + Done) for tasks that have dependencies still on the board. */
export function withDependencies(tasks: TaskSummary[]): BoardTask[] {
  return tasks.map((t) => {
    const deps = dependencyStates(t, tasks);
    return deps.length ? { ...t, deps } : t;
  });
}

/** Returns prev while it is fresh (unless force). Otherwise asks the source again; a failure keeps the last list and okAt and records the error. */
export async function readBoard(prev: BoardCache | undefined, list: () => Promise<TaskSummary[]>, opts: { force?: boolean; ttlMs?: number; now?: () => number } = {}): Promise<BoardCache> {
  const now = opts.now ?? Date.now;
  const ttl = opts.ttlMs ?? BOARD_TTL_MS;
  if (prev && !opts.force && now() - prev.at <= ttl) return prev;
  try {
    const tasks = await list();
    const t = now();
    return { at: t, okAt: t, tasks };
  } catch (e) {
    return { at: now(), okAt: prev?.okAt, tasks: prev?.tasks, error: e instanceof Error ? e.message : String(e) };
  }
}

/** fetchedAt is when the list shown was fetched (the last good fetch), or undefined if none has worked yet. */
export function boardResponse(c: BoardCache): BoardResponse {
  return { tasks: c.tasks && withDependencies(c.tasks), error: c.error, fetchedAt: c.okAt !== undefined ? new Date(c.okAt).toISOString() : undefined };
}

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

/** With no token the dashboard is loopback-only, so the Host header must name this machine. This stops DNS-rebinding pages from reading it. */
export function allowedHost(hostHeader: string | undefined, token: string | undefined): boolean {
  if (token) return true; // non-loopback binds need the token, which already guards every route
  if (!hostHeader) return false;
  let hostname: string;
  try {
    hostname = new URL(`http://${hostHeader}`).hostname;
  } catch {
    return false;
  }
  return isLoopback(hostname.replace(/^\[|\]$/g, ""));
}

function authorized(req: IncomingMessage, url: URL, token: string | undefined): boolean {
  if (!token) return true;
  const given = url.searchParams.get("token") ?? req.headers.authorization?.replace(/^Bearer /, "") ?? "";
  const a = Buffer.from(given);
  const b = Buffer.from(token);
  return a.length === b.length && timingSafeEqual(a, b);
}

/**
 * Guards the state-changing routes against other websites posting to the local dashboard:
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

const MAX_BODY = 1024 * 1024;

function readJson(req: IncomingMessage): Promise<unknown> {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => {
      size += c.length;
      if (size > MAX_BODY) {
        reject(new Error("Request body too large"));
        req.destroy();
      } else chunks.push(c);
    });
    req.on("end", () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString("utf8") || "null"));
      } catch {
        reject(new Error("Body is not valid JSON"));
      }
    });
    req.on("error", reject);
  });
}

/** Zod's issues as "path: message" lines the settings page can show. */
function configErrors(e: unknown): string[] {
  if (e instanceof ZodError) return e.issues.map((i) => `${i.path.join(".") || "config"}: ${i.message}`);
  return [e instanceof Error ? e.message : String(e)];
}

const IMAGE_TYPES: Record<string, string> = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp", ".gif": "image/gif", ".svg": "image/svg+xml" };

export function startDashboard(initial: AppContext, opts: DashboardOptions): Promise<Server> {
  if (!isLoopback(opts.host) && !opts.token) {
    throw new Error(`Refusing to serve on ${opts.host} without a token: set NIGHTSHIFT_DASHBOARD_TOKEN, or keep the default host 127.0.0.1.`);
  }
  // Settings changes reload the context, so these are reassigned.
  let { cfg, store, board } = initial;
  let configPath = initial.configPath;
  let checklistCache: { at: number; body: Checklist } | undefined;
  let checklistPending: Promise<Checklist> | undefined;
  const runChecks = opts.checks ?? (() => collectChecks(false));
  async function checklist(force: boolean): Promise<Checklist> {
    if (!force && checklistCache && Date.now() - checklistCache.at <= CHECKLIST_TTL_MS) return checklistCache.body;
    checklistPending ??= (async () => {
      try {
        const lastRunAt = computeStats(readTail(store.logFile, STATS_BYTES)).runs[0]?.startedAt; // runs are newest first
        const body = buildChecklist(await runChecks(), { lastRunAt });
        checklistCache = { at: Date.now(), body };
        return body;
      } finally {
        checklistPending = undefined;
      }
    })();
    return checklistPending;
  }
  const reload = (): void => {
    ({ cfg, store, board, configPath } = createContext());
    boardCache = undefined;
    statusOrder = undefined;
    notionUrl = undefined;
    agentsCache = undefined;
    checklistCache = undefined;
  };
  const appInfo = (): unknown[] =>
    cfg.apps.map((a) => {
      const icon = appIcon(a);
      return { name: a.name, githubRepo: a.githubRepo, baseBranch: a.baseBranch, icon: icon ? (icon.type === "emoji" ? { type: "emoji", emoji: icon.emoji } : { type: "image" }) : undefined };
    });
  let boardCache: BoardCache | undefined;
  let statusOrder: { at: number; list: string[] } | undefined;
  let notionUrl: string | undefined;

  async function boardStatuses(force: boolean): Promise<string[] | undefined> {
    if (!board.statusOptions) return undefined;
    if (!force && statusOrder && Date.now() - statusOrder.at <= BOARD_TTL_MS) return statusOrder.list;
    try {
      statusOrder = { at: Date.now(), list: await board.statusOptions() };
    } catch {
      /* keep the last order */
    }
    return statusOrder?.list;
  }

  async function boardLink(): Promise<string | undefined> {
    if (!board.boardUrl) return undefined;
    if (notionUrl === undefined) {
      try {
        notionUrl = await board.boardUrl();
      } catch {
        /* try again next time */
      }
    }
    return notionUrl || undefined;
  }

  async function boardTasks(force = false): Promise<BoardResponse> {
    const [c, statuses, link] = await Promise.all([readBoard(boardCache, () => board.listTasks(), { force }), boardStatuses(force), boardLink()]);
    boardCache = c;
    return { ...boardResponse(c), statuses: statuses?.length ? statuses : undefined, notionUrl: link };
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

  // Agent detection asks the local model server too: cache it briefly.
  let agentsCache: { at: number; list: AgentStatus[] } | undefined;
  const agents = async (fresh = false): Promise<AgentStatus[]> => {
    if (fresh || !agentsCache || Date.now() - agentsCache.at > 30_000) agentsCache = { at: Date.now(), list: await detectAgents(cfg) };
    return agentsCache.list;
  };
  const jobs = async () => {
    const list = await agents();
    const usable = new Set(list.filter((a) => a.available && !store.read().paused[a.id]).map((a) => a.id));
    const { assignment } = resolveRoles(cfg.roles, (id) => usable.has(id));
    return Object.fromEntries(ROLES.map((r) => [r, assignment[r] ? { agent: assignment[r], model: modelFor(cfg, assignment[r]!, r) ?? null } : null]));
  };

  const server = createServer(async (req, res) => {
    if (!allowedHost(req.headers.host, opts.token)) {
      res.writeHead(403, { "content-type": "text/plain" });
      res.end("Refused: unexpected Host header. Open the dashboard at http://127.0.0.1:<port>.");
      return;
    }
    const url = new URL(req.url ?? "/", "http://localhost");
    // The logo and dashboard assets are public (they're in the repo), so the browser can fetch them without the token.
    if (url.pathname === "/favicon.svg") {
      res.writeHead(200, { "content-type": "image/svg+xml", "cache-control": "max-age=86400" });
      res.end(LOGO_SVG);
      return;
    }
    if (serveAsset(url.pathname, res)) return;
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
        case "/api/summary": {
          const stats = computeStats(readTail(store.logFile, STATS_BYTES));
          json(res, {
            snapshot: snapshot(cfg, store),
            stats,
            apps: appInfo(),
            jobs: await jobs(),
            feedback: feedbackLine(store.read(), stats.runs),
          });
          return;
        }
        case "/api/app-logo": {
          const app = cfg.apps.find((a) => a.name === url.searchParams.get("app"));
          const icon = app && appIcon(app);
          if (icon?.type === "external") {
            res.writeHead(302, { location: icon.url });
            res.end();
          } else if (icon?.type === "file" && IMAGE_TYPES[extname(icon.path).toLowerCase()]) {
            res.writeHead(200, { "content-type": IMAGE_TYPES[extname(icon.path).toLowerCase()]!, "cache-control": "max-age=300", "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'" });
            createReadStream(icon.path).pipe(res);
          } else json(res, { error: "no logo" }, 404);
          return;
        }
        case "/api/config":
          if (req.method === "GET") return json(res, { path: configPath, raw: readRawConfig(configPath) });
          if (req.method !== "PUT") return json(res, { error: "GET or PUT" }, 405);
          if (!sameOrigin(req)) return json(res, { error: "cross-site request refused" }, 403);
          try {
            writeRawConfig(await readJson(req), configPath);
          } catch (e) {
            return json(res, { error: "The config didn't validate; nothing was saved.", issues: configErrors(e) }, 400);
          }
          reload();
          return json(res, { ok: true, addedAppOptions: (await board.ensureAppOptions?.(cfg.apps.map((a) => a.name)).catch(() => [])) ?? [] });
        case "/api/agents":
          return json(res, { agents: await agents(url.searchParams.has("refresh")), jobs: await jobs() });
        case "/api/local/test": {
          // Tests the local server settings from the form before they are saved.
          if (req.method !== "POST") return json(res, { error: "POST only" }, 405);
          if (!sameOrigin(req)) return json(res, { error: "cross-site request refused" }, 403);
          const body = (await readJson(req)) as Partial<typeof cfg.agents.local>;
          const local = { ...cfg.agents.local, ...(body?.baseUrl ? { baseUrl: String(body.baseUrl) } : {}), allowRemote: body?.allowRemote === true, apiKeyEnv: body?.apiKeyEnv ? String(body.apiKeyEnv) : cfg.agents.local.apiKeyEnv };
          try {
            return json(res, { ok: true, models: await listLocalModels(local, 5000) });
          } catch (e) {
            return json(res, { ok: false, error: (e instanceof Error ? e.message : String(e)).replace(/ ECONNREFUSED$/, "") });
          }
        }
        case "/api/models":
          if (req.method === "GET") return json(res, { current: currentSettings(cfg), choices: await modelChoices(cfg) });
          if (req.method !== "POST") return json(res, { error: "GET or POST" }, 405);
          if (!sameOrigin(req)) return json(res, { error: "cross-site request refused" }, 403);
          try {
            saveAgentSettings((await readJson(req)) as Partial<AgentSettings>, configPath);
          } catch (e) {
            return json(res, { error: "Couldn't save the agents and models.", issues: configErrors(e) }, 400);
          }
          reload();
          agentsCache = undefined;
          return json(res, { ok: true, current: currentSettings(cfg) });
        case "/api/icons/sync":
          if (req.method !== "POST") return json(res, { error: "POST only" }, 405);
          if (!sameOrigin(req)) return json(res, { error: "cross-site request refused" }, 403);
          return json(res, await syncTaskIcons(cfg, board, { force: url.searchParams.has("force") }));
        case "/api/board":
          json(res, await boardTasks(url.searchParams.has("refresh")));
          return;
        case "/api/reset":
          if (req.method !== "POST") return json(res, { error: "POST only" }, 405);
          if (!sameOrigin(req)) return json(res, { error: "cross-site request refused" }, 403);
          json(res, await resetUsageWindow(store, board, { startRun: url.searchParams.get("run") !== "0" }));
          return;
        case "/api/feedback/dismiss":
          if (req.method !== "POST") return json(res, { error: "POST only" }, 405);
          if (!sameOrigin(req)) return json(res, { error: "cross-site request refused" }, 403);
          store.update((s) => ({ ...s, feedbackDismissedAt: new Date().toISOString() }));
          json(res, { ok: true });
          return;
        case "/api/run": {
          // Run now, or with ?task=<pageId|NS-12>: put that task in Ready and start it first.
          if (req.method !== "POST") return json(res, { error: "POST only" }, 405);
          if (!sameOrigin(req)) return json(res, { error: "cross-site request refused" }, 403);
          try {
            const r = await startNow(store, board, url.searchParams.get("task") ?? undefined);
            boardCache = undefined;
            return json(res, r);
          } catch (e) {
            return json(res, { error: e instanceof Error ? e.message : String(e) }, 400);
          }
        }
        case "/api/task/status": {
          // Drag and drop on the Board: set a task's Status in the source. Body: { task: <pageId|NS-12>, status }.
          if (req.method !== "POST") return json(res, { error: "POST only" }, 405);
          if (!sameOrigin(req)) return json(res, { error: "cross-site request refused" }, 403);
          try {
            const task = await moveTask(board, await readJson(req));
            boardCache = undefined;
            store.log(`${task.key}: moved to ${task.status} from the dashboard`);
            return json(res, { ok: true, task });
          } catch (e) {
            return json(res, { error: e instanceof Error ? e.message : String(e) }, 400);
          }
        }
        case "/api/logs":
          streamLog(req, res);
          return;
        case "/api/checklist":
          if (req.method !== "GET") return json(res, { error: "GET only" }, 405);
          return json(res, await checklist(url.searchParams.has("refresh")));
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
