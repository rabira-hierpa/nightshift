import { describe, expect, it } from "vitest";
import { emptyState } from "../../shared/state.js";
import type { Run } from "./stats.js";
import { feedbackLine } from "./feedback.js";

const run = (prUrl?: string): Run => ({
  key: "NS-1",
  title: "t",
  app: "App",
  startedAt: "2026-12-03T09:50:00.000Z",
  result: prUrl ? "ready" : "failed",
  prUrl,
  phaseMs: {},
  fixRounds: 0,
});

describe("feedbackLine", () => {
  it("is hidden with no runs and with runs that have no prUrl", () => {
    const state = emptyState(new Date("2026-12-03T12:00:00Z"));
    expect(feedbackLine(state, []).show).toBe(false);
    expect(feedbackLine(state, [run()]).show).toBe(false);
  });

  it("is shown after a run with a prUrl, and hidden once dismissed", () => {
    const state = emptyState(new Date("2026-12-03T12:00:00Z"));
    const shown = feedbackLine(state, [run("https://github.com/o/r/pull/9")]);
    expect(shown.show).toBe(true);
    expect(shown.url).toContain("/discussions");
    expect(feedbackLine({ ...state, feedbackDismissedAt: "2026-12-03T12:00:00.000Z" }, [run("https://github.com/o/r/pull/9")]).show).toBe(
      false,
    );
  });
});
