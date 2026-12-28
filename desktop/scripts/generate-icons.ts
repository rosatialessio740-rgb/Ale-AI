import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Resvg } from '@resvg/resvg-js';
import pngToIco from 'png-to-ico';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const iconDir = path.join(root, 'src-tauri', 'icons');
const publicDir = path.join(root, 'public');
fs.mkdirSync(iconDir, { recursive: true });
fs.mkdirSync(publicDir, { recursive: true });

const svg = `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024" viewBox="0 0 1024 1024">
  <rect width="1024" height="1024" rx="220" fill="#f7f4ef"/>
  <ellipse cx="512" cy="860" rx="250" ry="36" fill="#e4ddd4"/>
  <circle cx="360" cy="250" r="54" fill="#e7d3bc"/>
  <circle cx="664" cy="242" r="50" fill="#e7d3bc"/>
  <ellipse cx="512" cy="430" rx="300" ry="270" fill="#ead6c0"/>
  <ellipse cx="512" cy="390" rx="190" ry="170" fill="#fff8f1"/>
  <ellipse cx="430" cy="430" rx="34" ry="20" fill="#f3b7b0"/>
  <ellipse cx="594" cy="430" rx="34" ry="20" fill="#f3b7b0"/>
  <ellipse cx="456" cy="372" rx="28" ry="34" fill="#171717"/>
  <ellipse cx="568" cy="372" rx="28" ry="34" fill="#171717"/>
  <circle cx="466" cy="360" r="9" fill="#ffffff"/>
  <circle cx="578" cy="360" r="9" fill="#ffffff"/>
  <path d="M470 470 Q512 508 554 470" fill="none" stroke="#2a2420" stroke-width="12" stroke-linecap="round"/>
  <ellipse cx="512" cy="690" rx="230" ry="190" fill="#f3e4d0"/>
  <path d="M470 640 Q512 612 554 640" fill="none" stroke="#3c8dff" stroke-width="14" stroke-linecap="round"/>
  <circle cx="512" cy="668" r="10" fill="#3c8dff"/>
</svg>`;

function render(size: number): Buffer {
  const resvg = new Resvg(svg, { fitTo: { mode: 'width', value: size } });
  return Buffer.from(resvg.render().asPng());
}

const png512 = render(512);
fs.writeFileSync(path.join(iconDir, 'icon.png'), png512);
fs.writeFileSync(path.join(iconDir, '32x32.png'), render(32));
fs.writeFileSync(path.join(iconDir, '128x128.png'), render(128));
fs.writeFileSync(path.join(iconDir, '128x128@2x.png'), render(256));
fs.writeFileSync(path.join(iconDir, 'icon.icns'), icns([
  ['icp4', render(16)],
  ['icp5', render(32)],
  ['ic07', render(128)],
  ['ic08', render(256)],
  ['ic09', render(512)],
  ['ic10', render(1024)],
]));
fs.writeFileSync(path.join(publicDir, 'favicon.png'), render(64));
fs.writeFileSync(path.join(root, '..', 'ios', 'ALEAI', 'Assets.xcassets', 'AppIcon.appiconset', 'icon-1024.png'), render(1024));

const ico = await pngToIco([render(16), render(32), render(48), render(64), render(128), render(256)]);
fs.writeFileSync(path.join(iconDir, 'icon.ico'), ico);
console.log('Wrote ALE AI icons');

function icns(entries: Array<[string, Buffer]>): Buffer {
  const chunks = entries.map(([type, data]) => {
    const header = Buffer.alloc(8);
    header.write(type, 0, 4, 'ascii');
    header.writeUInt32BE(data.length + 8, 4);
    return Buffer.concat([header, data]);
  });
  const body = Buffer.concat(chunks);
  const header = Buffer.alloc(8);
  header.write('icns', 0, 4, 'ascii');
  header.writeUInt32BE(body.length + 8, 4);
  return Buffer.concat([header, body]);
}
