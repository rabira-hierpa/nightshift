import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inflateRawSync } from "node:zlib";
import { afterEach, describe, expect, it } from "vitest";
import { EXCLUDED, packSkill } from "./pack.js";

const temps: string[] = [];
afterEach(() => {
  for (const t of temps.splice(0)) rmSync(t, { recursive: true, force: true });
});

function tempDir(): string {
  const d = mkdtempSync(join(tmpdir(), "ns-skill-"));
  temps.push(d);
  return d;
}

function zipNames(buf: Buffer): string[] {
  const eocdSig = 0x06054b50;
  let eocd = -1;
  for (let i = buf.length - 22; i >= 0; i--) {
    if (buf.readUInt32LE(i) === eocdSig) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error("EOCD not found");
  const entries = buf.readUInt16LE(eocd + 10);
  let off = buf.readUInt32LE(eocd + 16);
  const names: string[] = [];
  for (let i = 0; i < entries; i++) {
    if (buf.readUInt32LE(off) !== 0x02014b50) throw new Error("bad central dir");
    const nameLen = buf.readUInt16LE(off + 28);
    const extraLen = buf.readUInt16LE(off + 30);
    const commentLen = buf.readUInt16LE(off + 32);
    names.push(buf.subarray(off + 46, off + 46 + nameLen).toString("utf8"));
    off += 46 + nameLen + extraLen + commentLen;
  }
  return names;
}

function inflateNamed(buf: Buffer, want: string): Buffer {
  let off = 0;
  while (off + 30 <= buf.length && buf.readUInt32LE(off) === 0x04034b50) {
    const method = buf.readUInt16LE(off + 8);
    const compSize = buf.readUInt32LE(off + 18);
    const nameLen = buf.readUInt16LE(off + 26);
    const extraLen = buf.readUInt16LE(off + 28);
    const name = buf.subarray(off + 30, off + 30 + nameLen).toString("utf8");
    const dataStart = off + 30 + nameLen + extraLen;
    const data = buf.subarray(dataStart, dataStart + compSize);
    if (name === want) {
      if (method !== 8) throw new Error(`method ${method}`);
      return inflateRawSync(data);
    }
    off = dataStart + compSize;
  }
  throw new Error(`missing ${want}`);
}

describe("packSkill", () => {
  it("excludes secrets and packs allowed files; SKILL.md round-trips", () => {
    const dir = tempDir();
    mkdirSync(join(dir, "references"), { recursive: true });
    mkdirSync(join(dir, "state"), { recursive: true });
    mkdirSync(join(dir, "node_modules", "a"), { recursive: true });
    writeFileSync(join(dir, "SKILL.md"), "# skill\n");
    writeFileSync(join(dir, "references", "x.md"), "ref\n");
    writeFileSync(join(dir, ".env"), "SECRET=1\n");
    writeFileSync(join(dir, ".env.local"), "SECRET=2\n");
    writeFileSync(join(dir, ".env.example"), "NOTION_TOKEN=\n");
    writeFileSync(join(dir, "nightshift.config.json"), "{}\n");
    writeFileSync(join(dir, "state", "state.json"), "{}\n");
    writeFileSync(join(dir, "node_modules", "a", "index.js"), "1\n");
    writeFileSync(join(dir, "debug.log"), "log\n");

    const out = join(tempDir(), "out.zip");
    const entries = packSkill(dir, out);
    const names = zipNames(readFileSync(out)).sort();
    const expectEnvExample = !EXCLUDED.some((re) => re.test(".env.example"));
    const expected = expectEnvExample
      ? ["nightshift/.env.example", "nightshift/SKILL.md", "nightshift/references/x.md"]
      : ["nightshift/SKILL.md", "nightshift/references/x.md"];
    expect(names).toEqual(expected);
    expect(entries.sort()).toEqual(expected);
    expect(inflateNamed(readFileSync(out), "nightshift/SKILL.md").toString("utf8")).toBe("# skill\n");
  });

  it("packs the real skill/ folder without secrets", () => {
    const out = join(tempDir(), "real.zip");
    const root = join(import.meta.dirname, "..", "..", "..");
    packSkill(join(root, "skill"), out);
    const names = zipNames(readFileSync(out));
    expect(names).toContain("nightshift/SKILL.md");
    for (const n of names) {
      expect(n).not.toMatch(/(^|\/)(\.env$|nightshift\.config\.json|node_modules|state)/);
    }
  });

  it("SKILL.md has valid frontmatter and mentions the CLI commands", () => {
    const root = join(import.meta.dirname, "..", "..", "..");
    const text = readFileSync(join(root, "skill", "SKILL.md"), "utf8");
    expect(text.startsWith("---")).toBe(true);
    expect(text).toMatch(/^name:\s*nightshift\s*$/m);
    expect(text).toMatch(/^description:\s*\S+/m);
    for (const cmd of ["nightshift doctor", "nightshift add", "nightshift status", "nightshift resume"]) {
      expect(text).toContain(cmd);
    }
  });

  it("throws when SKILL.md is missing", () => {
    const dir = tempDir();
    expect(() => packSkill(dir, join(dir, "out.zip"))).toThrow(/SKILL\.md/);
  });
});
