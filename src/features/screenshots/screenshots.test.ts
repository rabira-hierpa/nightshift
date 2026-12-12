import { chmodSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { Task } from "../board/board.js";
import { prBody, type Credits, type Plan } from "../pipeline/prompts.js";
import { findBrowser } from "./capture.js";
import { isUiChange, renderScreenshotSection, screenshotLogLine } from "./screenshots.js";

describe("isUiChange", () => {
  it("detects UI files and the force flag", () => {
    expect(isUiChange(["src/App.tsx"])).toBe(true);
    expect(isUiChange(["a.css"])).toBe(true);
    expect(isUiChange(["a.vue"])).toBe(true);
    expect(isUiChange(["a.svelte"])).toBe(true);
    expect(isUiChange(["a.html"])).toBe(true);
    expect(isUiChange(["styles.CSS"])).toBe(true);
    expect(isUiChange(["src/api.ts", "README.md"])).toBe(false);
    expect(isUiChange([])).toBe(false);
    expect(isUiChange(["a.ts"], true)).toBe(true);
  });
});

describe("renderScreenshotSection", () => {
  it("renders a Before / After table for changed views", () => {
    const text = renderScreenshotSection({
      kind: "changed",
      rows: [
        {
          url: "http://localhost:4173/settings",
          viewport: "1280×800",
          before: "https://github.com/acme/app/raw/abc/NS-1/1/before.png",
          after: "https://github.com/acme/app/raw/abc/NS-1/1/after.png",
          ratio: 0.2,
        },
      ],
    });
    expect(text).toContain("### Before / After");
    expect(text).toContain("| Page | Viewport | Before | After |");
    expect(text).toContain("`/settings`");
    expect(text).toContain("1280×800");
    expect(text).toContain("https://github.com/acme/app/raw/abc/NS-1/1/before.png");
    expect(text).toContain("https://github.com/acme/app/raw/abc/NS-1/1/after.png");
  });

  it("notes no visible change", () => {
    expect(renderScreenshotSection({ kind: "no-change" })).toContain("No visible change");
  });

  it("returns empty for skipped and failed", () => {
    expect(renderScreenshotSection({ kind: "skipped", reason: "no screenshots config" })).toBe("");
    expect(renderScreenshotSection({ kind: "failed", reason: "boom" })).toBe("");
  });
});

describe("screenshotLogLine", () => {
  it("includes the failure reason", () => {
    expect(screenshotLogLine({ kind: "failed", reason: "boom" })).toContain("capture failed: boom");
  });
});

describe("prBody", () => {
  const task: Task = {
    pageId: "p1",
    url: "",
    key: "NS-1",
    title: "Paint the header",
    app: "App",
    acceptanceCriteria: "- header is blue",
    body: "Change the header.",
  };
  const plan: Plan = {
    summary: "Paint it",
    steps: [{ title: "Paint", details: "Set color", files: ["src/App.tsx"] }],
    testPlan: ["look"],
    risks: [],
    outOfScope: [],
  };
  const by: Credits = { plan: "Claude Code", code: "Cursor", review: "Claude Code" };

  it("inserts the screenshot section before the --- line", () => {
    const section = "### Before / After\nNo visible change.";
    const body = prBody(task, plan, undefined, "- pass", "3", by, section);
    const idx = body.indexOf(section);
    const sep = body.indexOf("\n---\n");
    expect(idx).toBeGreaterThan(-1);
    expect(sep).toBeGreaterThan(idx);
  });

  it("matches the old output when the section is omitted", () => {
    const without = prBody(task, plan, undefined, "- pass", "3", by);
    const empty = prBody(task, plan, undefined, "- pass", "3", by, "");
    expect(without).toBe(empty);
    expect(without).not.toContain("Before / After");
  });
});

describe("findBrowser", () => {
  it("returns undefined for a missing preferred path on an empty PATH", () => {
    expect(findBrowser(join(tmpdir(), "no-such-browser-xyz"), "")).toBeUndefined();
  });

  it.skipIf(process.platform === "win32")("finds chromium on the given PATH", () => {
    const dir = mkdtempSync(join(tmpdir(), "ns-browser-"));
    const file = join(dir, "chromium");
    writeFileSync(file, "#!/bin/sh\n");
    chmodSync(file, 0o755);
    expect(findBrowser(undefined, dir)).toBe(file);
  });
});
