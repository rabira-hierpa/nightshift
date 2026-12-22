import { describe, expect, it } from "vitest";
import { buildChecklist, fixHint, formatAge, type Check } from "./checklist.js";
import { STALL_ISSUE_URL } from "./links.js";

const now = new Date("2026-06-15T12:00:00.000Z");

describe("formatAge", () => {
  it("formats just now, minutes, hours, and days", () => {
    expect(formatAge(30_000)).toBe("just now");
    expect(formatAge(5 * 60_000)).toBe("5m ago");
    expect(formatAge(2 * 3600_000)).toBe("2h ago");
    expect(formatAge(49 * 3600_000)).toBe("2d ago");
  });
});

describe("fixHint", () => {
  it("returns undefined when ok", () => {
    expect(fixHint({ name: "config", ok: true, detail: "ok" })).toBeUndefined();
  });

  it("maps known failing names to one hint each", () => {
    expect(fixHint({ name: "schedule (launchd)", ok: false, detail: "not installed" })).toBe(
      "Run `nightshift install` to schedule the nightly runs.",
    );
    expect(fixHint({ name: "gh signed in", ok: false, detail: "no" })).toBe("Run `gh auth login`.");
    expect(fixHint({ name: "tasks (markdown)", ok: false, detail: "missing" })).toBe(
      "Run `nightshift setup --source markdown`.",
    );
  });

  it("falls back to detail for unknown names", () => {
    expect(fixHint({ name: "browser (screenshots)", ok: false, detail: "set browserCommand" })).toBe(
      "set browserCommand",
    );
  });

  it("hints to reinstall when the scheduled node is missing", () => {
    expect(fixHint({ name: "scheduled node exists", ok: false, detail: "x" })).toContain("nightshift install");
  });
});

describe("buildChecklist", () => {
  it("maps states and sorts fail, then info, then ok, keeping order within each group", () => {
    const checks: Check[] = [
      { name: "a-ok", ok: true, detail: "1" },
      { name: "b-fail", ok: false, detail: "2" },
      { name: "c-info", ok: false, detail: "3", info: true },
      { name: "d-ok", ok: true, detail: "4" },
      { name: "e-fail", ok: false, detail: "5" },
      { name: "schedule (launchd)", ok: true, detail: "installed" },
    ];
    const cl = buildChecklist(checks, { now, lastRunAt: now.toISOString() });
    const names = cl.items.map((i) => i.name);
    expect(names.indexOf("b-fail")).toBeLessThan(names.indexOf("e-fail"));
    expect(names.indexOf("e-fail")).toBeLessThan(names.indexOf("c-info"));
    expect(names.indexOf("c-info")).toBeLessThan(names.indexOf("a-ok"));
    expect(names.indexOf("a-ok")).toBeLessThan(names.indexOf("d-ok"));
    expect(cl.items.find((i) => i.name === "b-fail")!.state).toBe("fail");
    expect(cl.items.find((i) => i.name === "c-info")!.state).toBe("info");
    expect(cl.items.find((i) => i.name === "a-ok")!.state).toBe("ok");
  });

  it("gives at most one hint per non-ok item and omits hint when it equals detail", () => {
    const cl = buildChecklist(
      [
        { name: "schedule (launchd)", ok: false, detail: "missing" },
        { name: "gh signed in", ok: false, detail: "no" },
        { name: "tasks (markdown)", ok: false, detail: "gone" },
        { name: "weird check", ok: false, detail: "do the thing" },
      ],
      { now },
    );
    for (const it of cl.items) {
      if (it.state === "ok") expect(it.hint).toBeUndefined();
      else if (it.hint !== undefined) expect(it.hint).not.toBe(it.detail);
    }
    expect(cl.items.find((i) => i.name === "schedule (launchd)")!.hint).toContain("nightshift install");
    expect(cl.items.find((i) => i.name === "gh signed in")!.hint).toContain("gh auth login");
    expect(cl.items.find((i) => i.name === "tasks (markdown)")!.hint).toContain("setup --source markdown");
    expect(cl.items.find((i) => i.name === "weird check")!.hint).toBeUndefined();
  });

  it("adds an info schedule line when none is present; skips when one is", () => {
    const without = buildChecklist([{ name: "config", ok: false, detail: "nope" }], { now });
    expect(without.items.filter((i) => i.name === "schedule" || i.name.startsWith("schedule"))).toHaveLength(1);
    expect(without.items.find((i) => i.name === "schedule")).toMatchObject({
      state: "info",
      detail: "not checked: fix the config first",
    });

    const withSched = buildChecklist([{ name: "schedule (launchd)", ok: true, detail: "ok" }], { now });
    expect(withSched.items.filter((i) => i.name === "schedule" || i.name.startsWith("schedule"))).toHaveLength(1);
  });

  it("appends last run with age, allGreen, and counts", () => {
    const noRun = buildChecklist([{ name: "schedule", ok: true, detail: "ok" }], { now });
    const last = noRun.items.find((i) => i.name === "last run")!;
    expect(last).toMatchObject({ state: "info", detail: "no runs yet" });
    expect(last.hint).toContain("Run now");

    const recent = buildChecklist([{ name: "schedule", ok: true, detail: "ok" }], {
      now,
      lastRunAt: new Date(now.getTime() - 3 * 3600_000).toISOString(),
    });
    expect(recent.items.find((i) => i.name === "last run")).toMatchObject({ state: "ok", detail: "3h ago" });
    expect(recent.allGreen).toBe(true);
    expect(recent.counts).toEqual({ ok: 2, fail: 0, info: 0 });

    const stale = buildChecklist([{ name: "schedule", ok: true, detail: "ok" }], {
      now,
      lastRunAt: new Date(now.getTime() - 3 * 24 * 3600_000).toISOString(),
    });
    const staleItem = stale.items.find((i) => i.name === "last run")!;
    expect(staleItem).toMatchObject({ state: "fail", detail: "3d ago" });
    expect(staleItem.hint).toBeTruthy();
    expect(stale.allGreen).toBe(false);

    const oneFail = buildChecklist(
      [
        { name: "config", ok: false, detail: "bad" },
        { name: "schedule", ok: true, detail: "ok" },
      ],
      { now, lastRunAt: now.toISOString() },
    );
    expect(oneFail.allGreen).toBe(false);
    expect(oneFail.counts.fail).toBe(1);
  });

  it("counts an info-state scheduled node exists check as info, not fail", () => {
    const cl = buildChecklist(
      [
        { name: "schedule (launchd)", ok: true, detail: "installed" },
        { name: "scheduled node exists", ok: false, detail: "no installed job to check", info: true },
      ],
      { now, lastRunAt: now.toISOString() },
    );
    expect(cl.items.find((i) => i.name === "scheduled node exists")!.state).toBe("info");
    expect(cl.counts.fail).toBe(0);
    expect(cl.counts.info).toBe(1);
  });

  it("sets stallUrl when anything is red and leaves it unset when all are green", () => {
    const red = buildChecklist(
      [
        { name: "config", ok: false, detail: "bad" },
        { name: "schedule", ok: true, detail: "ok" },
      ],
      { now, lastRunAt: now.toISOString() },
    );
    expect(red.stallUrl).toBe(STALL_ISSUE_URL);

    const green = buildChecklist([{ name: "schedule", ok: true, detail: "ok" }], {
      now,
      lastRunAt: now.toISOString(),
    });
    expect(green.stallUrl).toBeUndefined();
  });
});
