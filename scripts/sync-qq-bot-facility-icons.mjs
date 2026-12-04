// Refresh the QQ renderer's offline copy of existing project SVGs.
// Run: node scripts/sync-qq-bot-facility-icons.mjs
import { readFileSync, writeFileSync } from 'node:fs';
const names = [
  'accessible-elevator',
  'wheelchair-lift',
  'wheelchair',
  'escalator',
  'stairs-two-way',
  'stairs-up',
  'stairs-down',
  'restroom',
  'mens-restroom',
  'womens-restroom',
  'family-restroom',
  'accessible-restroom',
  'nursing-room',
  'accessible-ramp',
];
const assets = Object.fromEntries(
  names.map((name) => [
    name,
    readFileSync(
      new URL(`../apps/web/public/metro-facilities/plain/${name}.svg`, import.meta.url),
      'utf8',
    ),
  ]),
);
const target = new URL('../apps/web/lib/qq-bot-card.ts', import.meta.url);
const source = readFileSync(target, 'utf8');
const pattern = /const metroExitFacilityAssets: Record<string, string> = [\s\S]*?\n};/;
if (!pattern.test(source)) throw new Error('Missing facility asset block');
writeFileSync(
  target,
  source.replace(
    pattern,
    `const metroExitFacilityAssets: Record<string, string> = ${JSON.stringify(assets, null, 2)};`,
  ),
);
