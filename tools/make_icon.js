'use strict';
// Generates assets/gemi.ico (64x64 PNG-in-ICO) with Gemini gradient badge & 'G'
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const W = 64, H = 64;
const raw = Buffer.alloc((W * 4 + 1) * H);

for (let y = 0; y < H; y++) {
  const rowStart = y * (W * 4 + 1);
  raw[rowStart] = 0; // PNG filter none
  for (let x = 0; x < W; x++) {
    const idx = rowStart + 1 + x * 4;
    const dx = x - 31.5, dy = y - 31.5;
    const dist = Math.sqrt(dx * dx + dy * dy);
    let r = 0, g = 0, b = 0, a = 0;
    if (dist <= 30) {
      const t = (x + y) / (W + H);
      r = Math.round(66 * (1 - t) + 155 * t);
      g = Math.round(133 * (1 - t) + 114 * t);
      b = Math.round(244 * (1 - t) + 203 * t);
      a = dist > 28.5 ? Math.round(255 * Math.max(0, (30 - dist) / 1.5)) : 255;

      // Crisp white "G" ring + bar
      const ang = Math.atan2(dy, dx); // -PI..PI, 0 is right
      const inRing = dist >= 11 && dist <= 18.5 && !(ang > -0.45 && ang < 0.15);
      const inBar = y >= 29 && y <= 35 && x >= 32 && x <= 49 && dist <= 19;
      if (inRing || inBar) { r = 255; g = 255; b = 255; a = 255; }
    }
    raw[idx] = r; raw[idx + 1] = g; raw[idx + 2] = b; raw[idx + 3] = a;
  }
}

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length, 0);
  const t = Buffer.from(type, 'ascii');
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(Buffer.concat([t, data])), 0);
  return Buffer.concat([len, t, data, crc]);
}

const ihdr = Buffer.alloc(13);
ihdr.writeUInt32BE(W, 0); ihdr.writeUInt32BE(H, 4);
ihdr[8] = 8; ihdr[9] = 6; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
const idat = zlib.deflateSync(raw);
const png = Buffer.concat([
  Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
  chunk('IHDR', ihdr),
  chunk('IDAT', idat),
  chunk('IEND', Buffer.alloc(0)),
]);

// Wrap PNG into ICO
const icoHdr = Buffer.alloc(6 + 16);
icoHdr.writeUInt16LE(0, 0);
icoHdr.writeUInt16LE(1, 2);
icoHdr.writeUInt16LE(1, 4);
icoHdr[6] = W; icoHdr[7] = H; icoHdr[8] = 0; icoHdr[9] = 0;
icoHdr.writeUInt16LE(1, 10);
icoHdr.writeUInt16LE(32, 12);
icoHdr.writeUInt32LE(png.length, 14);
icoHdr.writeUInt32LE(22, 18);

const assetsDir = path.join(__dirname, '..', 'assets');
fs.mkdirSync(assetsDir, { recursive: true });
fs.writeFileSync(path.join(assetsDir, 'gemi.png'), png);
fs.writeFileSync(path.join(assetsDir, 'gemi.ico'), Buffer.concat([icoHdr, png]));
console.log('Generated assets/gemi.ico and assets/gemi.png');
