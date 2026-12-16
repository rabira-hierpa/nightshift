import { describe, expect, it } from "vitest";
import { identityHint, remoteAccess } from "./checks.js";

describe("remoteAccess", () => {
  it("maps ok", () => {
    expect(remoteAccess({ ok: true, out: "abc", timedOut: false })).toEqual({ ok: true, kind: "ok", detail: "no prompt needed" });
  });

  it("maps auth output with gh auth setup-git hint", () => {
    const r = remoteAccess({ ok: false, out: "Authentication failed for https://github.com/x/y", timedOut: false });
    expect(r.ok).toBe(false);
    expect(r.kind).toBe("auth");
    expect(r.detail).toContain("gh auth setup-git");
  });

  it("maps network output and timedOut without gh hint", () => {
    const net = remoteAccess({ ok: false, out: "Could not resolve host: github.com", timedOut: false });
    expect(net.kind).toBe("network");
    expect(net.detail).not.toContain("gh auth setup-git");
    expect(net.detail).toContain("not a sign-in problem");

    const timed = remoteAccess({ ok: false, out: "still waiting", timedOut: true });
    expect(timed.kind).toBe("network");
    expect(timed.detail).not.toContain("gh auth setup-git");
  });

  it("maps other output", () => {
    const r = remoteAccess({ ok: false, out: "fatal: something else went wrong", timedOut: false });
    expect(r.kind).toBe("other");
    expect(r.detail).toContain("something else");
  });
});

describe("identityHint", () => {
  it("returns undefined when both are set", () => {
    expect(identityHint("Ada", "ada@example.com")).toBeUndefined();
  });

  it("returns git config commands when either is missing", () => {
    const hint = identityHint("", "");
    expect(hint).toContain("git config --global user.name");
    expect(hint).toContain("user.email");
    expect(identityHint("Ada", "")).toContain("user.email");
    expect(identityHint("", "a@b.c")).toContain("user.name");
  });
});
