import { describe, expect, it } from "vitest";
import { branchName, issueNumber, slugify } from "./git.js";

describe("git helpers", () => {
  it("makes branch names", () => {
    expect(slugify("Copy note as Markdown!")).toBe("copy-note-as-markdown");
    expect(branchName({ key: "NS-1", title: "Copy note as Markdown" })).toBe("nightshift/ns-1-copy-note-as-markdown");
    expect(issueNumber("https://github.com/your-user/my-app/issues/12")).toBe("12");
  });

});
