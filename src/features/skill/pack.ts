import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { deflateRawSync } from "node:zlib";

/** Path segments (and patterns) left out of the skill zip. */
export const EXCLUDED: RegExp[] = [
  /^\.env$/,
  /^\.env\.(?!example$).+/,
  /^nightshift\.config\.json$/,
  /^node_modules$/,
  /^state$/,
  /^state\.json$/,
  /^\.git$/,
  /^\.DS_Store$/,
  /\.log$/,
];

export function isExcluded(relPath: string): boolean {
  return relPath.split("/").some((seg) => EXCLUDED.some((re) => re.test(seg)));
}

export function listSkillFiles(dir: string): string[] {
  const out: string[] = [];
  const walk = (abs: string): void => {
    for (const name of readdirSync(abs)) {
      const child = join(abs, name);
      const rel = relative(dir, child).split(sep).join("/");
      if (isExcluded(rel)) continue;
      if (statSync(child).isDirectory()) walk(child);
      else out.push(rel);
    }
  };
  walk(dir);
  return out.sort();
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]!) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** Fixed DOS date/time for reproducible zips: 1980-01-01 00:00:00. */
const DOS_TIME = 0;
const DOS_DATE = 0x0021;

function u16(n: number): Buffer {
  const b = Buffer.alloc(2);
  b.writeUInt16LE(n, 0);
  return b;
}

function u32(n: number): Buffer {
  const b = Buffer.alloc(4);
  b.writeUInt32LE(n >>> 0, 0);
  return b;
}

export function zipFiles(root: string, files: string[], prefix: string): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;

  for (const rel of files) {
    const data = readFileSync(join(root, rel));
    const compressed = deflateRawSync(data);
    const name = `${prefix}/${rel}`;
    const nameBuf = Buffer.from(name, "utf8");
    const crc = crc32(data);

    const local = Buffer.concat([
      u32(0x04034b50),
      u16(20),
      u16(0),
      u16(8),
      u16(DOS_TIME),
      u16(DOS_DATE),
      u32(crc),
      u32(compressed.length),
      u32(data.length),
      u16(nameBuf.length),
      u16(0),
      nameBuf,
      compressed,
    ]);
    const central = Buffer.concat([
      u32(0x02014b50),
      u16(20),
      u16(20),
      u16(0),
      u16(8),
      u16(DOS_TIME),
      u16(DOS_DATE),
      u32(crc),
      u32(compressed.length),
      u32(data.length),
      u16(nameBuf.length),
      u16(0),
      u16(0),
      u16(0),
      u16(0),
      u32(0),
      u32(offset),
      nameBuf,
    ]);
    locals.push(local);
    centrals.push(central);
    offset += local.length;
  }

  const localPart = Buffer.concat(locals);
  const centralPart = Buffer.concat(centrals);
  const eocd = Buffer.concat([u32(0x06054b50), u16(0), u16(0), u16(files.length), u16(files.length), u32(centralPart.length), u32(localPart.length), u16(0)]);
  return Buffer.concat([localPart, centralPart, eocd]);
}

export function packSkill(skillDir: string, outFile: string): string[] {
  if (!existsSync(join(skillDir, "SKILL.md"))) throw new Error(`Missing SKILL.md in ${skillDir}`);
  const files = listSkillFiles(skillDir);
  const zip = zipFiles(skillDir, files, "nightshift");
  mkdirSync(dirname(outFile), { recursive: true });
  writeFileSync(outFile, zip);
  return files.map((f) => `nightshift/${f}`);
}
