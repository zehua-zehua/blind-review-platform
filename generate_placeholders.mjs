// Generate simple solid-color placeholder PNG images for each case/option
import { writeFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { deflateSync } from "node:zlib";

const __dirname = dirname(fileURLToPath(import.meta.url));
const imageDir = join(__dirname, "data", "images");

// Color palette for different cases - varied to look distinct
const caseColors = [
  [232, 180, 184], // case-01: soft pink (cherry blossom)
  [120, 140, 180], // case-02: muted blue (moonlight)
  [180, 200, 220], // case-03: light blue (seaside)
  [160, 170, 180], // case-04: grey (city)
  [140, 120, 180], // case-05: purple (sci-fi)
  [180, 210, 140], // case-06: green (market)
  [80, 150, 180],  // case-07: teal (ocean)
  [200, 160, 100], // case-08: amber (autumn)
  [140, 180, 140], // case-09: sage green (zen)
  [180, 150, 120], // case-10: brown (cafe)
];

// Slight variations for each option
const optionShifts = [
  [0, 0, 0],
  [-15, -10, 10],
  [10, -15, -10],
  [-10, 10, -15],
  [15, 5, 5],
];

function clamp(v) {
  return Math.max(0, Math.min(255, v));
}

function createPng(width, height, r, g, b) {
  // Create a minimal valid PNG with solid color
  // PNG signature
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

  // IHDR chunk
  const ihdrData = Buffer.alloc(13);
  ihdrData.writeUInt32BE(width, 0);
  ihdrData.writeUInt32BE(height, 4);
  ihdrData[8] = 8;  // bit depth
  ihdrData[9] = 2;  // color type: RGB
  ihdrData[10] = 0; // compression
  ihdrData[11] = 0; // filter
  ihdrData[12] = 0; // interlace
  const ihdr = makeChunk("IHDR", ihdrData);

  // IDAT chunk - raw pixel data
  const rawData = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y++) {
    rawData[y * (width * 3 + 1)] = 0; // filter: none
    for (let x = 0; x < width; x++) {
      const offset = y * (width * 3 + 1) + 1 + x * 3;
      rawData[offset] = r;
      rawData[offset + 1] = g;
      rawData[offset + 2] = b;
    }
  }
  const compressed = deflateSync(rawData);
  const idat = makeChunk("IDAT", compressed);

  // IEND chunk
  const iend = makeChunk("IEND", Buffer.alloc(0));

  return Buffer.concat([signature, ihdr, idat, iend]);
}

function makeChunk(type, data) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);
  const typeBuffer = Buffer.from(type, "ascii");
  const crcInput = Buffer.concat([typeBuffer, data]);
  const crc = crc32(crcInput);
  const crcBuffer = Buffer.alloc(4);
  crcBuffer.writeUInt32BE(crc, 0);
  return Buffer.concat([length, typeBuffer, data, crcBuffer]);
}

// CRC32 implementation for PNG
function crc32(buf) {
  let crc = 0xFFFFFFFF;
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
    }
    table[n] = c;
  }
  for (let i = 0; i < buf.length; i++) {
    crc = table[(crc ^ buf[i]) & 0xFF] ^ (crc >>> 8);
  }
  return (crc ^ 0xFFFFFFFF) >>> 0;
}

// Generate 50 images (10 cases x 5 options)
for (let caseNo = 1; caseNo <= 10; caseNo++) {
  const baseColor = caseColors[caseNo - 1];
  for (let optNo = 1; optNo <= 5; optNo++) {
    const shift = optionShifts[optNo - 1];
    const r = clamp(baseColor[0] + shift[0]);
    const g = clamp(baseColor[1] + shift[1]);
    const b = clamp(baseColor[2] + shift[2]);

    const fileName = `case-${String(caseNo).padStart(2, "0")}-option-${String(optNo).padStart(2, "0")}.jpg`;
    const png = createPng(320, 200, r, g, b);
    writeFileSync(join(imageDir, fileName), png);
  }
}

console.log("Generated 50 placeholder images in data/images/");
