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
      "tiles", "window", "ov-agents", "reset", "reset-msg", "outcome-legend", "days",
      "reasons", "phases", "apps", "runs", "recent-runs", "log", "log-filter",
      "log-quiet", "log-follow", "log-count",
    ]) {
      expect(overviewHtml).toContain(`id="${id}"`);
    }
    expect(overviewHtml).toMatch(/id="log-quiet"[^>]*role="switch"|role="switch"[^>]*id="log-quiet"/);
    expect(overviewHtml).toMatch(/id="log-follow"[^>]*role="switch"|role="switch"[^>]*id="log-follow"/);
    expect(overviewHtml).toContain('<label for="log-filter"');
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
