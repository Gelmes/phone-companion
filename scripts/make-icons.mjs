// Generates the PWA icons (no image deps): node scripts/make-icons.mjs
import fs from 'node:fs';
import zlib from 'node:zlib';

const crcTable = Array.from({ length: 256 }, (_, n) => {
  let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0;
});
const crc = (buf) => { let c = 0xffffffff; for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type), data]);
  const c = Buffer.alloc(4); c.writeUInt32BE(crc(td));
  return Buffer.concat([len, td, c]);
}
function png(size, pixel) {
  const raw = Buffer.alloc((size * 4 + 1) * size);
  for (let y = 0; y < size; y++) {
    raw[y * (size * 4 + 1)] = 0;
    for (let x = 0; x < size; x++) {
      const [r, g, b, a] = pixel(x + 0.5, y + 0.5, size);
      raw.set([r, g, b, a], y * (size * 4 + 1) + 1 + x * 4);
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4); ihdr[8] = 8; ihdr[9] = 6;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

const clamp = (v) => Math.max(0, Math.min(1, v));
const BG = [13, 15, 18], ACCENT = [217, 119, 87];

// Coral ring with a centre dot on near-black, full bleed (safe for maskable).
function icon(x, y, s) {
  const d = Math.hypot(x - s / 2, y - s / 2) / s;
  const ring = clamp((0.035 - Math.abs(d - 0.22)) * s);   // anti-aliased ring
  const dot = clamp((0.085 - d) * s);
  const a = Math.max(ring, dot);
  return [0, 1, 2].map((i) => Math.round(BG[i] + (ACCENT[i] - BG[i]) * a)).concat(255);
}
// Notification badge: white alpha mask.
function badge(x, y, s) {
  const d = Math.hypot(x - s / 2, y - s / 2) / s;
  const a = Math.max(clamp((0.07 - Math.abs(d - 0.3)) * s), clamp((0.14 - d) * s));
  return [255, 255, 255, Math.round(a * 255)];
}

const out = new URL('../public/icons/', import.meta.url);
fs.mkdirSync(out, { recursive: true });
fs.writeFileSync(new URL('icon-192.png', out), png(192, icon));
fs.writeFileSync(new URL('icon-512.png', out), png(512, icon));
fs.writeFileSync(new URL('badge-96.png', out), png(96, badge));
console.log('icons written');
