import { inflateSync } from "node:zlib";

export interface Image {
  width: number;
  height: number;
  /** RGBA, 4 bytes per pixel */
  data: Uint8Array;
}

const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function paeth(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

export function decodePng(buf: Buffer): Image {
  if (buf.length < 8 || !buf.subarray(0, 8).equals(SIGNATURE)) {
    throw new Error("unsupported PNG: not a PNG");
  }

  let offset = 8;
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  let interlace = 0;
  let sawIhdr = false;
  const idat: Buffer[] = [];

  while (offset + 8 <= buf.length) {
    const length = buf.readUInt32BE(offset);
    const type = buf.subarray(offset + 4, offset + 8).toString("ascii");
    const dataStart = offset + 8;
    const dataEnd = dataStart + length;
    if (dataEnd + 4 > buf.length) throw new Error("unsupported PNG: truncated chunk");
    const data = buf.subarray(dataStart, dataEnd);
    offset = dataEnd + 4; // skip CRC

    if (type === "IHDR") {
      if (data.length < 13) throw new Error("unsupported PNG: short IHDR");
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      bitDepth = data[8]!;
      colorType = data[9]!;
      interlace = data[12]!;
      sawIhdr = true;
      if (bitDepth !== 8 || (colorType !== 2 && colorType !== 6) || interlace !== 0) {
        throw new Error(`unsupported PNG: bitDepth ${bitDepth}, colorType ${colorType}, interlace ${interlace}`);
      }
    } else if (type === "IDAT") {
      idat.push(Buffer.from(data));
    } else if (type === "IEND") {
      break;
    }
  }

  if (!sawIhdr) throw new Error("unsupported PNG: missing IHDR");
  if (idat.length === 0) throw new Error("unsupported PNG: missing IDAT");

  const bpp = colorType === 6 ? 4 : 3;
  const inflated = inflateSync(Buffer.concat(idat));
  const stride = width * bpp;
  const expected = height * (1 + stride);
  if (inflated.length < expected) throw new Error("unsupported PNG: truncated image data");

  const pixels = new Uint8Array(height * stride);
  let src = 0;
  for (let y = 0; y < height; y++) {
    const filter = inflated[src++]!;
    const rowStart = y * stride;
    for (let x = 0; x < stride; x++) {
      const filt = inflated[src++]!;
      const a = x >= bpp ? pixels[rowStart + x - bpp]! : 0;
      const b = y > 0 ? pixels[rowStart - stride + x]! : 0;
      const c = y > 0 && x >= bpp ? pixels[rowStart - stride + x - bpp]! : 0;
      let val: number;
      switch (filter) {
        case 0:
          val = filt;
          break;
        case 1:
          val = filt + a;
          break;
        case 2:
          val = filt + b;
          break;
        case 3:
          val = filt + Math.floor((a + b) / 2);
          break;
        case 4:
          val = filt + paeth(a, b, c);
          break;
        default:
          throw new Error(`unsupported PNG: filter ${filter}`);
      }
      pixels[rowStart + x] = val & 0xff;
    }
  }

  const data = new Uint8Array(width * height * 4);
  if (colorType === 6) {
    data.set(pixels);
  } else {
    for (let i = 0, j = 0; i < pixels.length; i += 3, j += 4) {
      data[j] = pixels[i]!;
      data[j + 1] = pixels[i + 1]!;
      data[j + 2] = pixels[i + 2]!;
      data[j + 3] = 255;
    }
  }
  return { width, height, data };
}

export function diffRatio(a: Image, b: Image, channelTolerance = 24): number {
  if (a.width !== b.width || a.height !== b.height) return 1;
  const total = a.width * a.height;
  if (total === 0) return 0;
  let changed = 0;
  for (let i = 0; i < total; i++) {
    const o = i * 4;
    if (
      Math.abs(a.data[o]! - b.data[o]!) > channelTolerance ||
      Math.abs(a.data[o + 1]! - b.data[o + 1]!) > channelTolerance ||
      Math.abs(a.data[o + 2]! - b.data[o + 2]!) > channelTolerance ||
      Math.abs(a.data[o + 3]! - b.data[o + 3]!) > channelTolerance
    ) {
      changed++;
    }
  }
  return changed / total;
}

export function isNoticeable(ratio: number, threshold: number): boolean {
  return ratio > threshold;
}
