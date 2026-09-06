import sharp from 'sharp';
import { writeFileSync } from 'fs';

// Calendar icon SVG with indigo/blue background — matches Shiftcraft brand
const svg = (size) => {
  const scale = size / 512;
  const r = Math.round(80 * scale); // corner radius
  return Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#4f6ef7"/>
      <stop offset="100%" stop-color="#3451d1"/>
    </linearGradient>
  </defs>
  <!-- Rounded square background -->
  <rect width="${size}" height="${size}" rx="${r}" ry="${r}" fill="url(#bg)"/>
  <!-- Calendar icon scaled to fill nicely (icon occupies ~60% of tile) -->
  <g transform="translate(${size * 0.18}, ${size * 0.18}) scale(${size * 0.64 / 24})">
    <!-- Calendar body -->
    <rect x="3" y="4" width="18" height="18" rx="2" ry="2" fill="none" stroke="white" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>
    <!-- Top peg lines -->
    <line x1="16" y1="2" x2="16" y2="6" stroke="white" stroke-width="2" stroke-linecap="round"/>
    <line x1="8" y1="2" x2="8" y2="6" stroke="white" stroke-width="2" stroke-linecap="round"/>
    <!-- Horizontal divider -->
    <line x1="3" y1="10" x2="21" y2="10" stroke="white" stroke-width="2" stroke-linecap="round"/>
    <!-- Calendar date dots (3x2 grid) -->
    <circle cx="8" cy="14.5" r="1.1" fill="white"/>
    <circle cx="12" cy="14.5" r="1.1" fill="white"/>
    <circle cx="16" cy="14.5" r="1.1" fill="white"/>
    <circle cx="8" cy="18.5" r="1.1" fill="white"/>
    <circle cx="12" cy="18.5" r="1.1" fill="white"/>
    <circle cx="16" cy="18.5" r="1.1" fill="white"/>
  </g>
</svg>`);
};

const sizes = [
  { size: 192,  file: 'public/icon-192.png' },
  { size: 512,  file: 'public/icon-512.png' },
  { size: 180,  file: 'public/apple-touch-icon.png' },
];

for (const { size, file } of sizes) {
  const png = await sharp(svg(size))
    .png()
    .toBuffer();
  writeFileSync(file, png);
  console.log(`✓ ${file}`);
}
