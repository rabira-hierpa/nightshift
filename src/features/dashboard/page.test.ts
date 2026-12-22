import { createServer } from "node:http";
import { describe, expect, it } from "vitest";
import { ASSETS, PAGE } from "./page.js";
import { serveAsset } from "./server.js";

const WOF2 = Buffer.from("wOF2");

function topLevelNames(source: string): Set<string> {
  const names = new Set<string>();
  for (const m of source.matchAll(/^(?:function|async function) (\w+)/gm)) names.add(m[1]!);
  for (const m of source.matchAll(/^(?:const|let) (.+)$/gm)) {
    const decl = m[1]!;
    // Comma-separated bindings on one line (e.g. `let summary, boardTasks = []`), ignoring commas inside {}, [] or ().
    let depth = 0;
    let cur = "";
    const parts: string[] = [];
    for (const ch of decl) {
      if (ch === "{" || ch === "[" || ch === "(") depth++;
      else if (ch === "}" || ch === "]" || ch === ")") depth = Math.max(0, depth - 1);
      if (ch === "," && depth === 0) {
        parts.push(cur);
        cur = "";
      } else cur += ch;
    }
    if (cur) parts.push(cur);
    for (const part of parts) {
      const n = part.trim().match(/^(\w+)/);
      if (n) names.add(n[1]!);
    }
  }
  return names;
}

describe("dashboard assets", () => {
  it("whitelists non-empty CSS, JS and woff2 bodies with the right types", () => {
    expect(Object.keys(ASSETS).length).toBeGreaterThan(0);
    for (const [path, a] of Object.entries(ASSETS)) {
      expect(a.body.length, path).toBeGreaterThan(0);
      if (path.endsWith(".css")) expect(a.type).toMatch(/^text\/css/);
      if (path.endsWith(".js")) expect(a.type).toMatch(/^text\/javascript/);
      if (path.endsWith(".woff2")) {
        expect(a.type).toBe("font/woff2");
        expect(a.body.subarray(0, 4).equals(WOF2)).toBe(true);
      }
    }
  });

  it("page.html has no inline CSS/JS, no external URLs, and loads scripts in order", () => {
    expect(PAGE).not.toMatch(/<style\b/);
    expect(PAGE).not.toMatch(/<script(?![^>]*\bsrc=)/);
    const jsKeys = Object.keys(ASSETS).filter((k) => k.endsWith(".js"));
    const cssKeys = Object.keys(ASSETS).filter((k) => k.endsWith(".css"));
    for (const k of [...cssKeys, ...jsKeys]) expect(PAGE).toContain(k);
    const order = ["/assets/shared.js", "/assets/overview.js", "/assets/board.js", "/assets/settings.js"];
    const positions = order.map((src) => PAGE.indexOf(`src="${src}"`));
    expect(positions.every((p) => p >= 0)).toBe(true);
    expect([...positions].sort((a, b) => a - b)).toEqual(positions);
    expect(PAGE).not.toMatch(/<(?:link|script)\b[^>]*(?:href|src)=["'](?:https?:|\/\/)/);
  });

  it("dashboard.css has tokens, local fonts, focus-visible and reduced motion", () => {
    const css = ASSETS["/assets/dashboard.css"]!.body.toString("utf8");
    for (const needle of [
      "--bg: #020305",
      "--accent: #edbd86",
      "--link: #4a8fe8",
      "@font-face",
      "/assets/fonts/inter.woff2",
      "/assets/fonts/jetbrains-mono.woff2",
      "prefers-reduced-motion",
      ":focus-visible",
    ]) {
      expect(css).toContain(needle);
    }
    expect(css).not.toMatch(/googleapis/);
    expect(css).not.toMatch(/http/);
  });

  it("scripts share no top-level names and each parses", () => {
    const files = ["/assets/shared.js", "/assets/overview.js", "/assets/board.js", "/assets/settings.js"] as const;
    const seen = new Map<string, string>();
    for (const path of files) {
      const source = ASSETS[path]!.body.toString("utf8");
      expect(() => new Function(source), path).not.toThrow();
      for (const name of topLevelNames(source)) {
        expect(seen.has(name), `duplicate top-level ${name} in ${path} and ${seen.get(name)}`).toBe(false);
        seen.set(name, path);
      }
    }
  });
});

describe("overview tab", () => {
  const overviewHtml = PAGE.slice(PAGE.indexOf('id="view-overview"'), PAGE.indexOf('id="view-board"'));
  const overviewJs = ASSETS["/assets/overview.js"]!.body.toString("utf8");
  const dashboardCss = ASSETS["/assets/dashboard.css"]!.body.toString("utf8");

  it("has the Overview ids, switch roles, and filter label", () => {
    for (const id of [
      "ov-dateline", "ov-hello", "ov-first", "ov-first-run",
      "ov-check", "check-h", "check-meta", "check-refresh", "checks",
      "ov-feedback", "ov-feedback-link", "ov-feedback-dismiss",
      "tiles", "window", "ov-agents", "reset", "reset-msg", "outcome-legend", "days",
      "reasons", "phases", "apps", "runs", "recent-runs", "log", "log-filter",
      "log-quiet", "log-follow", "log-count",
    ]) {
      expect(overviewHtml).toContain(`id="${id}"`);
    }
    expect(overviewHtml).toContain("No runs yet.");
    expect(overviewHtml).toContain("Move a task to Ready in Notion, or press Run now.");
    expect(overviewHtml).toContain("Open the board");
    expect(overviewHtml).toContain('href="#board"');
    expect(overviewHtml).toMatch(/id="ov-first"[^>]*hidden/);
    expect(overviewHtml).toMatch(/id="ov-feedback"[^>]*hidden/);
    expect(overviewHtml).toMatch(/id="log-quiet"[^>]*role="switch"|role="switch"[^>]*id="log-quiet"/);
    expect(overviewHtml).toMatch(/id="log-follow"[^>]*role="switch"|role="switch"[^>]*id="log-follow"/);
    expect(overviewHtml).toContain('<label for="log-filter"');
    expect(overviewHtml).toContain('aria-labelledby="check-h"');
    expect(overviewHtml).toMatch(/id="check-meta"[^>]*role="status"[^>]*aria-live="polite"/);
    expect(overviewHtml).toMatch(/id="check-refresh"[^>]*type="button"|type="button"[^>]*id="check-refresh"/);
  });

  it("ovChecklist renders empty, green, and todo states", () => {
    const escImpl = (s: string) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));
    const constMatch = overviewJs.match(/^const OV_CHECK = .+$/m);
    const textMatch = overviewJs.match(/function ovCheckText[\s\S]*?\n}\n/);
    const itemMatch = overviewJs.match(/function ovCheckItem[\s\S]*?\n}\n/);
    const listMatch = overviewJs.match(/function ovChecklist[\s\S]*?\n}\n/);
    expect(constMatch).toBeTruthy();
    expect(textMatch).toBeTruthy();
    expect(itemMatch).toBeTruthy();
    expect(listMatch).toBeTruthy();
    const src = constMatch![0] + "\n" + textMatch![0] + itemMatch![0] + listMatch![0];
    const ovChecklist = new Function("esc", src + "; return ovChecklist;")(escImpl) as (res: unknown) => {
      meta: string; html: string; state: string;
    };

    expect(ovChecklist(null)).toMatchObject({ state: "empty", meta: "No checks yet" });
    expect(ovChecklist(null).html).toContain("nightshift doctor");
    expect(ovChecklist({ items: [] }).html).toContain("Re-check");
    const err = ovChecklist({ error: "boom" });
    expect(err.meta).toBe("Couldn't run the checks");
    expect(err.html).toContain("boom");

    const green = ovChecklist({
      allGreen: true,
      counts: { ok: 2, fail: 0, info: 0 },
      items: [
        { name: "config", state: "ok", detail: "ok" },
        { name: "last run", state: "ok", detail: "3h ago" },
      ],
    });
    expect(green.state).toBe("green");
    expect(green.meta).toMatch(/^All set/);
    expect(green.html).toContain("<details");
    expect(green.html).toContain("<summary");

    const todo = ovChecklist({
      allGreen: false,
      counts: { ok: 1, fail: 1, info: 0 },
      items: [
        { name: "schedule (launchd)", state: "fail", detail: "saw <img>", hint: "Run `nightshift install` to schedule the nightly runs." },
        { name: "last run", state: "ok", detail: "just now" },
      ],
    });
    expect(todo.meta).toBe("1 of 2 needs fixing");
    expect(todo.html.match(/<li /g)?.length).toBe(2);
    expect(todo.html).toContain('<span class="ov-sr">Needs fixing: </span>');
    expect(todo.html).toContain('aria-hidden="true"');
    expect(todo.html.match(/Fix:/g)?.length).toBe(1);
    expect(todo.html).toContain("<code>nightshift install</code>");
    expect(todo.html).toContain("&lt;img&gt;");
    expect(todo.html).not.toContain("<img>");

    const stallUrl = "https://github.com/rabira-hierpa/nightshift/issues/new?template=setup_stalled.yml";
    const todoStall = ovChecklist({
      allGreen: false,
      counts: { ok: 1, fail: 1, info: 0 },
      stallUrl,
      items: [
        { name: "schedule (launchd)", state: "fail", detail: "not installed" },
        { name: "last run", state: "ok", detail: "just now" },
      ],
    });
    expect(todoStall.html).toContain("Stuck?");
    expect(todoStall.html).toContain("nightshift doctor --report");
    expect(todoStall.html).toContain(stallUrl);
    expect(green.html).not.toContain("Stuck?");
  });

  it("ovFeedbackVisible is true only when show is true", () => {
    const m = overviewJs.match(/function ovFeedbackVisible[\s\S]*?\n}\n/);
    expect(m).toBeTruthy();
    const ovFeedbackVisible = new Function(m![0] + "; return ovFeedbackVisible;")() as (fb: unknown) => boolean;
    expect(ovFeedbackVisible(undefined)).toBe(false);
    expect(ovFeedbackVisible({ show: false })).toBe(false);
    expect(ovFeedbackVisible({ show: true })).toBe(true);
    expect(overviewJs).toContain('e.key === "Escape"');
    expect(overviewJs).toContain("ov-feedback");
  });

  it("ovGreeting words the greeting by hour and counts", () => {
    const m = overviewJs.match(/function ovGreeting[\s\S]*?\n}\n/);
    expect(m).toBeTruthy();
    const ovGreeting = new Function(m![0] + "; return ovGreeting;")() as (
      hour: number, drafts: number, blocked: number,
    ) => { hello: string; parts: { hash: string; text: string }[]; text: string };

    expect(ovGreeting(8, 3, 1).text).toBe("Good morning. 3 draft PRs are waiting for you, 1 task is blocked.");
    expect(ovGreeting(14, 1, 0).text).toBe("Good afternoon. 1 draft PR is waiting for you.");
    expect(ovGreeting(20, 0, 2).text).toBe("Good evening. 2 tasks are blocked.");
    const empty = ovGreeting(2, 0, 0);
    expect(empty.text).toBe("Good evening. Nothing needs you.");
    expect(empty.parts).toEqual([]);

    expect(ovGreeting(5, 0, 0).hello).toBe("Good morning.");
    expect(ovGreeting(11, 0, 0).hello).toBe("Good morning.");
    expect(ovGreeting(12, 0, 0).hello).toBe("Good afternoon.");
    expect(ovGreeting(17, 0, 0).hello).toBe("Good afternoon.");
    expect(ovGreeting(18, 0, 0).hello).toBe("Good evening.");

    const both = ovGreeting(8, 3, 1);
    expect(both.parts[0]!.hash).toBe("#board/in-review");
    expect(both.parts[1]!.hash).toBe("#board/blocked");
  });

  it("ovNightSpan counts runs since the previous evening", () => {
    const m = overviewJs.match(/function ovNightSpan[\s\S]*?\n}\n/);
    expect(m).toBeTruthy();
    const ovNightSpan = new Function(m![0] + "; return ovNightSpan;")() as (
      runs: { startedAt: string }[], now: Date,
    ) => { count: number; first: string | null; last: string | null };

    const now = new Date(2026, 11, 5, 9, 0);
    const excluded = new Date(2026, 11, 4, 17, 0).toISOString();
    const first = new Date(2026, 11, 4, 23, 0).toISOString();
    const mid = new Date(2026, 11, 5, 3, 10).toISOString();
    const last = new Date(2026, 11, 5, 7, 44).toISOString();
    const runs = [
      { startedAt: last },
      { startedAt: excluded },
      { startedAt: first },
      { startedAt: mid },
    ];
    expect(ovNightSpan(runs, now)).toEqual({ count: 3, first, last });
    expect(ovNightSpan([], now)).toEqual({ count: 0, first: null, last: null });
  });

  it("overview.js uses HTML bars, agents, and filter empty state", () => {
    expect(overviewJs).toContain("No lines match this filter.");
    expect(overviewJs).toContain('role="tooltip"');
    expect(overviewJs).toContain("ov-tip");
    expect(overviewJs).toContain("ov-sr");
    expect(overviewJs).toContain("aria-label");
    expect(overviewJs).toContain("/api/agents");
    expect(overviewJs).toContain("paused until");
    expect(overviewJs).not.toContain("<svg");
    expect(overviewJs).not.toContain("css(");
  });

  it("Overview CSS block is scoped to #view-overview or ov- classes", () => {
    expect(dashboardCss).toContain("/* ───── Overview ───── */");
    expect(dashboardCss).toContain(".ov-c-paused");
    expect(dashboardCss).toContain("repeating-linear-gradient");
    const start = dashboardCss.indexOf("/* ───── Overview ───── */");
    const end = dashboardCss.indexOf("/* Board */", start);
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    const slice = dashboardCss.slice(start, end);
    for (const line of slice.split("\n")) {
      if (!/[{}]/.test(line) && !line.trim()) continue;
      const trimmed = line.replace(/^\s+/, "");
      if (!trimmed || trimmed.startsWith("/*") || trimmed.startsWith("*") || trimmed.startsWith("//")) continue;
      // Rule-start lines: selectors or at-rules / closing braces
      if (line.includes("{") || /^\s*@media/.test(line) || /^\s*}/.test(line)) {
        expect(line).toMatch(/^(#view-overview|\.ov-|@media|\}|\s)/);
      }
    }
  });

  it("lineHtml highlights task keys, links URLs, and escapes HTML", () => {
    const escImpl = (s: string) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));
    const idleMatch = overviewJs.match(/^const IDLE = .+$/m);
    const fnMatch = overviewJs.match(/function lineHtml[\s\S]*?\n}\n/);
    expect(idleMatch).toBeTruthy();
    expect(fnMatch).toBeTruthy();
    const lineHtml = new Function("esc", idleMatch![0] + "\n" + fnMatch![0] + "; return lineHtml;")(escImpl) as (raw: string) => string;
    const linked = lineHtml("2026-12-06T07:00:00Z NS-27: Ready for review https://github.com/o/r/pull/12");
    expect(linked).toContain('<span class="k">NS-27</span>');
    expect(linked).toContain('<a href="https://github.com/o/r/pull/12"');
    const escaped = lineHtml("2026-12-06T07:00:00Z x <img>");
    expect(escaped).toContain("x &lt;img&gt;");
    expect(escaped).not.toContain("<img>");
  });
});

describe("board tab", () => {
  const boardHtml = PAGE.slice(PAGE.indexOf('id="view-board"'), PAGE.indexOf('id="view-settings"'));
  const boardJs = ASSETS["/assets/board.js"]!.body.toString("utf8");
  const dashboardCss = ASSETS["/assets/dashboard.css"]!.body.toString("utf8");

  it("has the Board ids, subtitle, search label, switch, and Try again", () => {
    for (const id of [
      "app-filters", "board-search", "board-priority", "board-done", "board-refresh",
      "board-reset-cols", "board-meta", "kanban", "board-error", "board-retry", "board-error-text",
      "board-scroll",
    ]) {
      expect(boardHtml).toContain(`id="${id}"`);
    }
    expect(boardHtml).toMatch(/<div class="bd-scroll" id="board-scroll" role="region" aria-label="[^"]+" tabindex="0">/);
    expect(boardHtml).toContain("Mirrors your Notion board. Drag a card to move it in Notion, or start one from here.");
    expect(boardHtml).toContain('id="board-notion"');
    expect(boardHtml).toContain("Open in Notion");
    expect(boardHtml).toContain('target="_blank"');
    expect(boardHtml).toContain('<label for="board-search"');
    expect(boardHtml).toMatch(/id="board-done"[^>]*role="switch"|role="switch"[^>]*id="board-done"/);
    expect(boardHtml).toContain("Try again");
    expect(boardHtml).toMatch(/id="board-reset-cols"[^>]*title="[^"]*Notion's API can't/);
  });

  it("board columns keep a fixed width and scroll inside .bd-scroll", () => {
    expect(dashboardCss).toMatch(/\.bd-scroll \{[^}]*min-width: 0;[^}]*overflow-x: auto/);
    expect(dashboardCss).toMatch(/\.bd-col \{[^}]*flex: 0 0 280px/);
    expect(dashboardCss).toMatch(/#view-board \{[^}]*min-width: 0/);
    expect(dashboardCss).toMatch(/\nmain \{[^}]*grid-template-columns: minmax\(0, 1fr\)/);
    expect(dashboardCss).not.toContain(".bd-col.empty { flex");
  });

  it("boardEdgeSpeed scrolls near the edges only", () => {
    const m = boardJs.match(/function boardEdgeSpeed[\s\S]*?\n}\n/);
    expect(m).toBeTruthy();
    const boardEdgeSpeed = new Function(m![0] + "; return boardEdgeSpeed;")() as (
      x: number, left: number, right: number, edge: number, max: number,
    ) => number;
    expect(boardEdgeSpeed(500, 0, 1000, 56, 18)).toBe(0);
    expect(boardEdgeSpeed(0, 0, 1000, 56, 18)).toBe(-18);
    expect(boardEdgeSpeed(1000, 0, 1000, 56, 18)).toBe(18);
    expect(boardEdgeSpeed(-50, 0, 1000, 56, 18)).toBe(-18);
    const partial = boardEdgeSpeed(28, 0, 1000, 56, 18);
    expect(partial).toBeLessThan(0);
    expect(Math.abs(partial)).toBeLessThanOrEqual(18);
    expect(Math.abs(partial)).toBeGreaterThanOrEqual(1);
    expect(boardEdgeSpeed(10, 0, 100, 56, 18)).toBe(0);
  });

  it("board.js has empty state, last-copy banner, refresh, and card copy", () => {
    for (const needle of [
      "Nothing here",
      "showing the last copy from",
      "?refresh=1",
      "not run yet",
      "edited ",
      "aria-pressed",
      "bd-reason",
      "/api/task/status",
      "Move to",
      "pointerdown",
      "localStorage",
      "bd-drop-ok",
      "Show fewer",
      "bd-waits",
      "waits on ",
      "Merge that pull request first",
      "notionUrl",
    ]) {
      expect(boardJs).toContain(needle);
    }
  });

  it("boardColSlice caps columns and boardWaitsOn filters unmet deps", () => {
    const sliceMatch = boardJs.match(/function boardColSlice[\s\S]*?\n}\n/);
    expect(sliceMatch).toBeTruthy();
    const boardColSlice = new Function(sliceMatch![0] + "; return boardColSlice;")() as (
      items: unknown[],
      expanded: boolean,
      cap: number,
    ) => { shown: unknown[]; hidden: number };
    expect(boardColSlice([1, 2, 3, 4, 5], false, 8)).toEqual({ shown: [1, 2, 3, 4, 5], hidden: 0 });
    const eleven = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
    expect(boardColSlice(eleven, false, 8)).toEqual({ shown: [1, 2, 3, 4, 5, 6, 7, 8], hidden: 3 });
    expect(boardColSlice(eleven, true, 8)).toEqual({ shown: eleven, hidden: 0 });

    const waitsMatch = boardJs.match(/function boardWaitsOn[\s\S]*?\n}\n/);
    expect(waitsMatch).toBeTruthy();
    const boardWaitsOn = new Function(waitsMatch![0] + "; return boardWaitsOn;")() as (
      t: { deps?: { key: string; done: boolean }[] },
    ) => string[];
    expect(boardWaitsOn({ deps: [{ key: "NS-1", done: true }, { key: "NS-2", done: false }] })).toEqual(["NS-2"]);
    expect(boardWaitsOn({})).toEqual([]);
  });

  it("boardStatusFilter maps hash slugs to statuses", () => {
    const hashMatch = boardJs.match(/^const BOARD_STATUS_HASH = .+$/m);
    const fnMatch = boardJs.match(/function boardStatusFilter[\s\S]*?\n}\n/);
    expect(hashMatch).toBeTruthy();
    expect(fnMatch).toBeTruthy();
    const boardStatusFilter = new Function(
      hashMatch![0] + "\n" + fnMatch![0] + "; return boardStatusFilter;",
    )() as (hash: string) => string;
    expect(boardStatusFilter("#board/in-review")).toBe("In review");
    expect(boardStatusFilter("#board/blocked")).toBe("Blocked");
    expect(boardStatusFilter("#board")).toBe("");
    expect(boardStatusFilter("#board/nope")).toBe("");
    expect(boardStatusFilter("#overview/blocked")).toBe("");
    expect(boardStatusFilter("")).toBe("");
  });

  it("boardColumnOrder merges saved order with the Notion base", () => {
    const fnMatch = boardJs.match(/function boardColumnOrder[\s\S]*?\n}\n/);
    expect(fnMatch).toBeTruthy();
    const boardColumnOrder = new Function(fnMatch![0] + "; return boardColumnOrder;")() as (
      base: string[],
      saved: unknown,
    ) => string[];
    expect(boardColumnOrder(["A", "B", "C"], null)).toEqual(["A", "B", "C"]);
    expect(boardColumnOrder(["A", "B", "C"], ["C", "A"])).toEqual(["C", "A", "B"]);
    expect(boardColumnOrder(["A", "B", "C"], ["X", "B"])).toEqual(["B", "A", "C"]);
    expect(boardColumnOrder(["A", "B", "C"], "nope")).toEqual(["A", "B", "C"]);
  });

  it("boardLiveText maps phase to agent and duration", () => {
    const roleMatch = boardJs.match(/^const BOARD_PHASE_ROLE = .+$/m);
    const fnMatch = boardJs.match(/function boardLiveText[\s\S]*?\n}\n/);
    expect(roleMatch).toBeTruthy();
    expect(fnMatch).toBeTruthy();
    const fmtDur = (ms: number | null | undefined) => {
      if (ms == null) return "—";
      const m = Math.round(ms / 60000);
      if (m < 1) return Math.round(ms / 1000) + "s";
      if (m < 60) return m + "m";
      if (m < 2880) return Math.floor(m / 60) + "h " + (m % 60) + "m";
      return Math.round(m / 1440) + "d";
    };
    const AGENT_LABELS = { claude: "Claude Code", cursor: "Cursor", local: "Local model" };
    const boardLiveText = new Function(
      "fmtDur",
      "AGENT_LABELS",
      roleMatch![0] + "\n" + fnMatch![0] + "; return boardLiveText;",
    )(fmtDur, AGENT_LABELS) as (run: { phase?: string; startedAt: string }, jobs: Record<string, { agent: string }> | undefined, now: number) => string;
    const now = Date.parse("2026-12-06T12:00:00Z");
    const started = new Date(now - 4 * 60_000).toISOString();
    expect(boardLiveText({ phase: "coding", startedAt: started }, { code: { agent: "cursor" } }, now)).toBe("coding with Cursor · 4m");
    expect(boardLiveText({ phase: "planning", startedAt: started }, { plan: { agent: "claude" } }, now)).toBe("planning with Claude Code · 4m");
    expect(boardLiveText({ phase: "coding", startedAt: started }, undefined, now)).toBe("coding · 4m");
  });

  it("Board CSS block is scoped to #view-board or bd- classes", () => {
    const start = dashboardCss.indexOf("/* Board */");
    const end = dashboardCss.indexOf("/* Settings */", start);
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    const slice = dashboardCss.slice(start, end);
    expect(slice).toContain("prefers-reduced-motion");
    expect(slice).toContain("-webkit-line-clamp: 2");
    expect(slice).toContain("bdPulse");
    for (const line of slice.split("\n")) {
      if (!/[{}]/.test(line) && !line.trim()) continue;
      const trimmed = line.replace(/^\s+/, "");
      if (!trimmed || trimmed.startsWith("/*") || trimmed.startsWith("*") || trimmed.startsWith("//")) continue;
      if (line.includes("{") || /^\s*@media/.test(line) || /^\s*@keyframes/.test(line) || /^\s*}/.test(line)) {
        expect(line).toMatch(/^(#view-board|\.bd-|@media|@keyframes|\}|\s)/);
      }
    }
  });
});

describe("settings tab", () => {
  const settingsHtml = PAGE.slice(PAGE.indexOf('id="view-settings"'));
  const settingsJs = ASSETS["/assets/settings.js"]!.body.toString("utf8");
  const sharedJs = ASSETS["/assets/shared.js"]!.body.toString("utf8");
  const dashboardCss = ASSETS["/assets/dashboard.css"]!.body.toString("utf8");

  it("has a section nav with six links and matching set-* sections", () => {
    expect(settingsHtml).toContain('aria-label="Settings sections"');
    for (const key of ["agents", "local", "apps", "scheduling", "notifications", "advanced"]) {
      expect(settingsHtml).toContain(`href="#settings/${key}"`);
      expect(settingsHtml).toContain(`id="set-${key}"`);
    }
  });

  it("has required field ids, s-follow 0–10, and switch roles", () => {
    for (const id of [
      "s-follow", "l-time", "t-claude", "t-cursor", "t-codex", "t-local", "l-remote",
      "raw", "raw-gutter", "raw-status", "save", "revert", "save-state",
      "local-test", "app-add", "icons-sync",
    ]) {
      expect(settingsHtml).toContain(`id="${id}"`);
    }
    expect(settingsHtml).toMatch(/id="s-follow"[^>]*min="0"|min="0"[^>]*id="s-follow"/);
    expect(settingsHtml).toMatch(/id="s-follow"[^>]*max="10"|max="10"[^>]*id="s-follow"/);
    expect(settingsHtml).toMatch(/id="l-remote"[^>]*role="switch"|role="switch"[^>]*id="l-remote"/);
    expect(settingsHtml).toMatch(/id="n-desktop"[^>]*role="switch"|role="switch"[^>]*id="n-desktop"/);
  });

  it("settings.js has sticky-nav behaviour and follow-up field wiring", () => {
    for (const needle of [
      "IntersectionObserver",
      "replaceState",
      "prefers-reduced-motion",
      "maxFollowUpRounds",
      "?? 3",
      "Unsaved changes",
      "Not found on PATH",
      "Server answering",
    ]) {
      expect(settingsJs).toContain(needle);
    }
    expect(settingsJs).not.toContain("s-ctime");
    expect(settingsJs).not.toContain("data-role-first");
  });

  it("shared.js show() takes the first hash segment", () => {
    expect(sharedJs).toContain('.split("/")[0]');
  });

  it("Settings CSS has sticky nav, savebar, and the 900px breakpoint", () => {
    expect(dashboardCss).toContain(".st-nav");
    expect(dashboardCss).toContain("position: sticky");
    expect(dashboardCss).toContain(".st-savebar");
    expect(dashboardCss).toContain("@media (max-width: 900px)");
  });

  it("stReorder moves an agent to its new index", () => {
    const fnMatch = settingsJs.match(/function stReorder[\s\S]*?\n}\n/);
    expect(fnMatch).toBeTruthy();
    const stReorder = new Function(fnMatch![0] + "; return stReorder;")() as (
      list: string[],
      from: number,
      to: number,
    ) => string[];
    const input = ["a", "b", "c"];
    expect(stReorder(input, 2, 0)).toEqual(["c", "a", "b"]);
    expect(stReorder(input, 0, 2)).toEqual(["b", "c", "a"]);
    expect(stReorder(input, 1, 1)).toEqual(["a", "b", "c"]);
    expect(stReorder(input, 5, 0)).toEqual(["a", "b", "c"]);
    expect(input).toEqual(["a", "b", "c"]);
  });

  it("stDropIndex counts chips before the pointer, across wrapped rows", () => {
    const fnMatch = settingsJs.match(/function stDropIndex[\s\S]*?\n}\n/);
    expect(fnMatch).toBeTruthy();
    const stDropIndex = new Function(fnMatch![0] + "; return stDropIndex;")() as (
      rects: { left: number; top: number; right: number; bottom: number }[],
      x: number,
      y: number,
    ) => number;
    const row = [
      { left: 0, top: 0, right: 50, bottom: 30 },
      { left: 60, top: 0, right: 110, bottom: 30 },
    ];
    expect(stDropIndex(row, 10, 15)).toBe(0);
    expect(stDropIndex(row, 40, 15)).toBe(1);
    expect(stDropIndex(row, 100, 15)).toBe(2);
    const wrapped = [
      ...row,
      { left: 0, top: 40, right: 50, bottom: 70 },
    ];
    expect(stDropIndex(wrapped, 5, 55)).toBe(2);
  });

  it("stOrderAnnouncement reads the order aloud", () => {
    const fnMatch = settingsJs.match(/function stOrderAnnouncement[\s\S]*?\n}\n/);
    expect(fnMatch).toBeTruthy();
    const stOrderAnnouncement = new Function(fnMatch![0] + "; return stOrderAnnouncement;")() as (
      roleLabel: string,
      labels: string[],
    ) => string;
    expect(stOrderAnnouncement("Plan", ["Cursor", "Claude Code"])).toBe(
      "Plan order: 1 Cursor, 2 Claude Code.",
    );
  });

  it("jobs rows support drag, keyboard arrows and an announced order", () => {
    for (const needle of [
      "pointerdown",
      "pointercancel",
      "setPointerCapture",
      "st-ord-grip",
      "data-up-role",
      "jobs-live",
      "st-ord-dim",
      '"roles." + role',
    ]) {
      expect(settingsJs).toContain(needle);
    }
    expect(settingsHtml).toMatch(/id="jobs-live"[^>]*aria-live="polite"/);
    expect(settingsHtml).toContain("Drag to reorder, or use the arrow.");
    expect(ASSETS["/assets/dashboard.css"]!.body.toString("utf8")).toContain(".st-ord-grip");
    expect(ASSETS["/assets/dashboard.css"]!.body.toString("utf8")).toContain("touch-action: none");
    expect(ASSETS["/assets/dashboard.css"]!.body.toString("utf8")).toContain("st-drop-before");
  });

  it("page.html has no duplicate ids", () => {
    const ids = [...PAGE.matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]!);
    expect(new Set(ids).size).toBe(ids.length);
  });
});

describe("toasts", () => {
  const sharedJs = ASSETS["/assets/shared.js"]!.body.toString("utf8");
  const css = ASSETS["/assets/dashboard.css"]!.body.toString("utf8");

  it("page has a polite toast container and no inline run message", () => {
    expect(PAGE).toMatch(/id="toasts"[^>]*aria-live="polite"/);
    expect(PAGE).not.toContain("run-msg");
    expect(sharedJs).not.toContain("run-msg");
  });

  it("runResultToast builds the Run now / Start now messages", () => {
    const escImpl = (s: string) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));
    const fnMatch = sharedJs.match(/function runResultToast[\s\S]*?\n}\n/);
    expect(fnMatch).toBeTruthy();
    const runResultToast = new Function("esc", fnMatch![0] + "; return runResultToast;")(escImpl) as (
      r: { runStarted?: boolean; alreadyRunning?: boolean; task?: string },
      key?: string,
    ) => { kind: string; html: string };

    const runNow = runResultToast({ runStarted: true, alreadyRunning: false });
    expect(runNow.kind).toBe("ok");
    expect(runNow.html).toContain("Run started");
    expect(runNow.html).toContain("follow the live log");
    expect(runNow.html).toContain("data-live-log");

    const started = runResultToast({ runStarted: true, alreadyRunning: false, task: "NS-7" });
    expect(started.html).toContain("NS-7 started");
    expect(started.html).not.toContain("data-live-log");

    const queued = runResultToast({ runStarted: false, alreadyRunning: true, task: "NS-7" });
    expect(queued.html).toBe("A run is in progress; NS-7 goes next");

    const keyFallback = runResultToast({ runStarted: false, alreadyRunning: true }, "NS-3");
    expect(keyFallback.html).toBe("A run is in progress; NS-3 goes next");

    const err = runResultToast({ runStarted: false, alreadyRunning: false });
    expect(err.kind).toBe("error");

    const escaped = runResultToast({ runStarted: true, alreadyRunning: false, task: "<b>" });
    expect(escaped.html).toContain("&lt;b&gt;");
  });

  it("toast() auto-dismisses after 5s and has a close button", () => {
    const toastMatch = sharedJs.match(/function toast[\s\S]*?\n}\n/);
    expect(toastMatch).toBeTruthy();
    expect(toastMatch![0]).toContain("5000");
    expect(toastMatch![0]).toContain('aria-label="Dismiss"');
    expect(toastMatch![0]).toContain('$("toasts")');
    const startMatch = sharedJs.match(/async function startRun[\s\S]*?\n}\n/);
    expect(startMatch).toBeTruthy();
    expect(startMatch![0]).toContain('toast(esc(e.message), "error")');
  });

  it("toast CSS stacks bottom right with error and reduced motion", () => {
    expect(css).toMatch(/\.toasts \{[^}]*position: fixed[^}]*flex-direction: column/);
    expect(css).toContain(".toast.error .toast-dot");
    expect(css).toContain("var(--critical)");
    expect(css).toMatch(/prefers-reduced-motion: reduce\) \{ \.toast \{ animation: none/);
  });
});

describe("serveAsset", () => {
  it("serves known assets and 404s unknown or traversal paths", async () => {
    const server = createServer((req, res) => {
      if (!serveAsset(new URL(req.url!, "http://x").pathname, res)) {
        res.writeHead(404);
        res.end();
      }
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as { port: number };
    const get = async (path: string) => {
      const r = await fetch(`http://127.0.0.1:${port}${path}`);
      return { status: r.status, type: r.headers.get("content-type") ?? "" };
    };
    try {
      const css = await get("/assets/dashboard.css");
      expect(css.status).toBe(200);
      expect(css.type).toMatch(/^text\/css/);
      const font = await get("/assets/fonts/inter.woff2");
      expect(font.status).toBe(200);
      expect(font.type).toBe("font/woff2");
      expect((await get("/assets/../page.html")).status).toBe(404);
      expect((await get("/assets/nope.js")).status).toBe(404);
    } finally {
      await new Promise<void>((resolve, reject) => server.close((e) => (e ? reject(e) : resolve())));
    }
  });
});
