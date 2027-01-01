#!/usr/bin/env bun
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deflateSync } from "node:zlib";

const REPO_ROOT = join(import.meta.dir, "..");
const ICONS_DIR = join(REPO_ROOT, "apps", "desktop", "src-tauri", "icons");

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(buf: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]!) & 0xff]! ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Uint8Array): Buffer {
  const typeBuf = Buffer.from(type, "ascii");
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const crcInput = Buffer.concat([typeBuf, data]);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(crcInput), 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

function encodePngRgba(width: number, height: number, rgba: Uint8Array): Buffer {
  const raw = Buffer.alloc(height * (1 + width * 4));
  for (let y = 0; y < height; y++) {
    const rowStart = y * (1 + width * 4);
    raw[rowStart] = 0; // filter type None
    rgba.subarray(y * width * 4, (y + 1) * width * 4).forEach((v, idx) => {
      raw[rowStart + 1 + idx] = v;
    });
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // color type RGBA
  ihdr[10] = 0; // compression
  ihdr[11] = 0; // filter
  ihdr[12] = 0; // interlace

  const idat = deflateSync(raw, { level: 9 });
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

  return Buffer.concat([
    signature,
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", idat),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp01((x - edge0) / (edge1 - edge0));
  return t * t * (3 - 2 * t);
}

function sdRoundedBox(
  px: number,
  py: number,
  bx: number,
  by: number,
  r: number,
): number {
  const qx = Math.abs(px) - bx + r;
  const qy = Math.abs(py) - by + r;
  const outDist = Math.hypot(Math.max(qx, 0), Math.max(qy, 0));
  const inDist = Math.min(Math.max(qx, qy), 0);
  return outDist + inDist - r;
}

function blendOver(
  dst: [number, number, number, number],
  sr: number,
  sg: number,
  sb: number,
  sa: number,
): void {
  const a = clamp01(sa);
  if (a <= 0) return;
  const outA = a + dst[3] * (1 - a);
  if (outA <= 0) return;
  dst[0] = (sr * a + dst[0] * dst[3] * (1 - a)) / outA;
  dst[1] = (sg * a + dst[1] * dst[3] * (1 - a)) / outA;
  dst[2] = (sb * a + dst[2] * dst[3] * (1 - a)) / outA;
  dst[3] = outA;
}

/**
 * Renders the Typibook editorial icon:
 * - Warm Xuan-paper rounded macOS tile (#FBF9F4 -> #F2ECE0 gradient)
 * - Subtle ink border & vermilion seal inset (#B8402E -> #983021)
 * - Minimalist ivory serif "T" + manuscript bar glyph inside the seal
 */
function renderTypibookIcon(size: number): Buffer {
  const rgba = new Uint8Array(size * size * 4);
  const aa = 1.6 / size;

  for (let py = 0; py < size; py++) {
    const ny = ((py + 0.5) / size) * 2 - 1; // [-1, 1]
    for (let px = 0; px < size; px++) {
      const nx = ((px + 0.5) / size) * 2 - 1; // [-1, 1]

      const acc: [number, number, number, number] = [0, 0, 0, 0];

      // 1. Outer rounded squircle tile (macOS icon margin ~ 8%)
      const outerD = sdRoundedBox(nx, ny, 0.84, 0.84, 0.22);
      const outerAlpha = 1 - smoothstep(-aa, aa, outerD);
      if (outerAlpha > 0) {
        const grad = clamp01((ny + 0.84) / 1.68);
        const r = 251 - grad * 11;
        const g = 249 - grad * 15;
        const b = 244 - grad * 22;
        blendOver(acc, r, g, b, outerAlpha);

        // Subtle warm paper rim
        const rimAlpha =
          (1 - smoothstep(-aa, aa, outerD)) *
          smoothstep(-0.032 - aa, -0.032 + aa, outerD);
        blendOver(acc, 186, 173, 152, rimAlpha * 0.45);
      }

      // 2. Inner vermilion editorial seal
      const sealD = sdRoundedBox(nx, ny, 0.62, 0.62, 0.14);
      const sealAlpha = 1 - smoothstep(-aa, aa, sealD);
      if (sealAlpha > 0) {
        const grad = clamp01((ny + 0.62) / 1.24);
        const r = 186 - grad * 26;
        const g = 67 - grad * 16;
        const b = 49 - grad * 13;
        blendOver(acc, r, g, b, sealAlpha);

        // Delicate inner ivory seal border
        const innerFrameOuter = sdRoundedBox(nx, ny, 0.54, 0.54, 0.1);
        const innerFrameInner = sdRoundedBox(nx, ny, 0.515, 0.515, 0.088);
        const frameAlpha =
          (1 - smoothstep(-aa, aa, innerFrameOuter)) *
          smoothstep(-aa, aa, innerFrameInner);
        blendOver(acc, 251, 246, 236, frameAlpha * 0.35);
      }

      // 3. Ivory literary monogram "T" + editorial underline mark
      const topBarD = sdRoundedBox(nx, ny + 0.23, 0.32, 0.055, 0.02);
      const stemD = sdRoundedBox(nx, ny - 0.02, 0.062, 0.27, 0.02);
      const leftSerifD = sdRoundedBox(nx + 0.275, ny + 0.195, 0.045, 0.055, 0.015);
      const rightSerifD = sdRoundedBox(nx - 0.275, ny + 0.195, 0.045, 0.055, 0.015);
      const footSerifD = sdRoundedBox(nx, ny - 0.27, 0.145, 0.036, 0.015);
      const glyphD = Math.min(
        topBarD,
        stemD,
        leftSerifD,
        rightSerifD,
        footSerifD,
      );
      const glyphAlpha = 1 - smoothstep(-aa, aa, glyphD);
      if (glyphAlpha > 0) {
        blendOver(acc, 252, 249, 243, glyphAlpha);
      }

      // Small vermilion-gold accent dot beneath (editorial colophon mark)
      const dotD = Math.hypot(nx - 0.29, ny - 0.27) - 0.042;
      const dotAlpha = 1 - smoothstep(-aa, aa, dotD);
      if (dotAlpha > 0) {
        blendOver(acc, 245, 222, 179, dotAlpha * 0.92);
      }

      const idx = (py * size + px) * 4;
      rgba[idx] = Math.round(acc[0]);
      rgba[idx + 1] = Math.round(acc[1]);
      rgba[idx + 2] = Math.round(acc[2]);
      rgba[idx + 3] = Math.round(acc[3] * 255);
    }
  }

  return encodePngRgba(size, size, rgba);
}

function encodeIcoFromPng256(png256: Buffer): Buffer {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0); // reserved
  header.writeUInt16LE(1, 2); // icon type
  header.writeUInt16LE(1, 4); // image count

  const dir = Buffer.alloc(16);
  dir[0] = 0; // width 256
  dir[1] = 0; // height 256
  dir[2] = 0; // color palette
  dir[3] = 0; // reserved
  dir.writeUInt16LE(1, 4); // planes
  dir.writeUInt16LE(32, 6); // bpp
  dir.writeUInt32LE(png256.length, 8);
  dir.writeUInt32LE(22, 12); // offset

  return Buffer.concat([header, dir, png256]);
}

function main(): void {
  mkdirSync(ICONS_DIR, { recursive: true });

  const png32 = renderTypibookIcon(32);
  const png128 = renderTypibookIcon(128);
  const png256 = renderTypibookIcon(256);
  const png512 = renderTypibookIcon(512);

  writeFileSync(join(ICONS_DIR, "32x32.png"), png32);
  writeFileSync(join(ICONS_DIR, "128x128.png"), png128);
  writeFileSync(join(ICONS_DIR, "128x128@2x.png"), png256);
  writeFileSync(join(ICONS_DIR, "icon.png"), png512);
  writeFileSync(join(ICONS_DIR, "icon.ico"), encodeIcoFromPng256(png256));

  let generatedIcns = false;
  if (process.platform === "darwin") {
    const tempBase = mkdtempSync(join(tmpdir(), "typibook-icons-"));
    const iconsetDir = join(tempBase, "Typibook.iconset");
    try {
      mkdirSync(iconsetDir, { recursive: true });
      const png16 = renderTypibookIcon(16);
      const png64 = renderTypibookIcon(64);
      const png1024 = renderTypibookIcon(1024);

      writeFileSync(join(iconsetDir, "icon_16x16.png"), png16);
      writeFileSync(join(iconsetDir, "icon_16x16@2x.png"), png32);
      writeFileSync(join(iconsetDir, "icon_32x32.png"), png32);
      writeFileSync(join(iconsetDir, "icon_32x32@2x.png"), png64);
      writeFileSync(join(iconsetDir, "icon_128x128.png"), png128);
      writeFileSync(join(iconsetDir, "icon_128x128@2x.png"), png256);
      writeFileSync(join(iconsetDir, "icon_256x256.png"), png256);
      writeFileSync(join(iconsetDir, "icon_256x256@2x.png"), png512);
      writeFileSync(join(iconsetDir, "icon_512x512.png"), png512);
      writeFileSync(join(iconsetDir, "icon_512x512@2x.png"), png1024);

      execFileSync(
        "iconutil",
        ["-c", "icns", iconsetDir, "-o", join(ICONS_DIR, "icon.icns")],
        { stdio: "inherit" },
      );
      generatedIcns = true;
    } finally {
      rmSync(tempBase, { recursive: true, force: true });
    }
  }

  console.log(
    JSON.stringify({
      ok: true,
      iconsDir: ICONS_DIR,
      generatedIcns,
    }),
  );
}

main();
