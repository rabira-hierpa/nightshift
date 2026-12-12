import { deflateSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { decodePng, diffRatio, isNoticeable, type Image } from "./png.js";

function crc32(buf: Buffer): number {
  let c = ~0;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i]!;
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return ~c >>> 0;
}

function chunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}

function encodePng(width: number, height: number, rgba: Uint8Array, colorType: 2 | 6, filters?: number[]): Buffer {
  const bpp = colorType === 6 ? 4 : 3;
  const raw: number[] = [];
  let prev = new Uint8Array(width * bpp);
  for (let y = 0; y < height; y++) {
    const row = new Uint8Array(width * bpp);
    for (let x = 0; x < width; x++) {
      const si = (y * width + x) * 4;
      const di = x * bpp;
      row[di] = rgba[si]!;
      row[di + 1] = rgba[si + 1]!;
      row[di + 2] = rgba[si + 2]!;
      if (bpp === 4) row[di + 3] = rgba[si + 3]!;
    }
    const filter = filters?.[y] ?? 0;
    raw.push(filter);
    for (let x = 0; x < row.length; x++) {
      const v = row[x]!;
      const left = x >= bpp ? row[x - bpp]! : 0;
      const up = prev[x]!;
      if (filter === 1) raw.push((v - left) & 0xff);
      else if (filter === 2) raw.push((v - up) & 0xff);
      else raw.push(v);
    }
    prev = row;
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = colorType;
  const idat = deflateSync(Buffer.from(raw));
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", idat),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

function solid(width: number, height: number, r: number, g: number, b: number, a = 255): Uint8Array {
  const data = new Uint8Array(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    data[i * 4] = r;
    data[i * 4 + 1] = g;
    data[i * 4 + 2] = b;
    data[i * 4 + 3] = a;
  }
  return data;
}

function imageFrom(width: number, height: number, data: Uint8Array): Image {
  return { width, height, data };
}

describe("decodePng", () => {
  it("round-trips RGBA", () => {
    const pixels = solid(3, 2, 10, 20, 30, 200);
    pixels[4] = 40;
    const decoded = decodePng(encodePng(3, 2, pixels, 6));
    expect(decoded.width).toBe(3);
    expect(decoded.height).toBe(2);
    expect([...decoded.data]).toEqual([...pixels]);
  });

  it("round-trips RGB and sets alpha to 255", () => {
    const pixels = solid(2, 2, 7, 8, 9, 255);
    const decoded = decodePng(encodePng(2, 2, pixels, 2));
    expect([...decoded.data]).toEqual([...pixels]);
    expect(decoded.data[3]).toBe(255);
  });

  it("unfilters Sub and Up rows", () => {
    const pixels = solid(4, 3, 11, 22, 33, 255);
    pixels[16] = 90;
    pixels[17] = 80;
    const decoded = decodePng(encodePng(4, 3, pixels, 6, [0, 1, 2]));
    expect([...decoded.data]).toEqual([...pixels]);
  });

  it("throws on a non-PNG buffer", () => {
    expect(() => decodePng(Buffer.from("not a png"))).toThrow();
  });

  it("throws on a 16-bit IHDR", () => {
    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(1, 0);
    ihdr.writeUInt32BE(1, 4);
    ihdr[8] = 16;
    ihdr[9] = 6;
    const buf = Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      chunk("IHDR", ihdr),
      chunk("IEND", Buffer.alloc(0)),
    ]);
    expect(() => decodePng(buf)).toThrow(/unsupported PNG/);
  });
});

describe("diffRatio", () => {
  it("is 0 for identical images", () => {
    const data = solid(4, 4, 1, 2, 3);
    expect(diffRatio(imageFrom(4, 4, data), imageFrom(4, 4, data.slice()))).toBe(0);
  });

  it("is 1 for a size mismatch", () => {
    expect(diffRatio(imageFrom(2, 2, solid(2, 2, 0, 0, 0)), imageFrom(3, 2, solid(3, 2, 0, 0, 0)))).toBe(1);
  });

  it("is exactly 1/100 when 1 pixel of a 10×10 image differs by more than the tolerance", () => {
    const a = solid(10, 10, 10, 10, 10);
    const b = a.slice();
    b[0] = 10 + 25;
    expect(diffRatio(imageFrom(10, 10, a), imageFrom(10, 10, b))).toBe(1 / 100);
  });

  it("is 0 when the difference is below the tolerance", () => {
    const a = solid(4, 4, 10, 10, 10);
    const b = a.slice();
    b[0] = 10 + 24;
    expect(diffRatio(imageFrom(4, 4, a), imageFrom(4, 4, b))).toBe(0);
  });
});

describe("isNoticeable", () => {
  it("is strictly above the threshold", () => {
    expect(isNoticeable(0.01, 0.001)).toBe(true);
    expect(isNoticeable(0.0005, 0.001)).toBe(false);
    expect(isNoticeable(0.001, 0.001)).toBe(false);
  });
});
