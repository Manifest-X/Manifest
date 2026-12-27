#!/usr/bin/env node
/**
 * Is mnfst-publish's mnfst-render pin behind?
 *   publish: before releasing mnfst-publish; fails if the pin is behind npm or not on it
 *   render:  after releasing mnfst-render; warns only
 */
import { execFileSync } from 'node:child_process';
import { readFileSync, realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { RENDER_VERSION } from '../packages/publish/manifest.publish.mjs';

export function isBehind(pin, latest) {
  const a = pin.split('.').map(Number), b = latest.split('.').map(Number);
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] < b[i];
  return false;
}

const npmView = (spec) => execFileSync('npm', ['view', spec, 'version'], { encoding: 'utf8', shell: process.platform === 'win32' }).trim();
const fix = (v) => `set RENDER_VERSION to '${v}' in packages/publish/manifest.publish.mjs`;

function main(mode) {
  if (mode === 'publish') {
    const latest = npmView('mnfst-render');
    if (isBehind(RENDER_VERSION, latest)) throw new Error(`mnfst-publish pins mnfst-render ${RENDER_VERSION}, npm latest is ${latest}: ${fix(latest)}.`);
    if (npmView(`mnfst-render@${RENDER_VERSION}`) !== RENDER_VERSION) throw new Error(`mnfst-render ${RENDER_VERSION} is not on npm.`);
    console.log(`render-pin-check: mnfst-render ${RENDER_VERSION} is current`);
  } else if (mode === 'render') {
    // The tree's version is the one just bumped and published; npm view can lag it
    const released = JSON.parse(readFileSync(new URL('../packages/render/package.json', import.meta.url), 'utf8')).version;
    if (isBehind(RENDER_VERSION, released)) console.log(`::warning title=mnfst-publish render pin is behind::mnfst-render ${released} is out, mnfst-publish pins ${RENDER_VERSION}: ${fix(released)} and release mnfst-publish.`);
  } else {
    throw new Error('usage: node scripts/render-pin-check.mjs publish|render');
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === realpathSync(process.argv[1])) {
  try { main(process.argv[2]); } catch (e) { console.log(`::error title=mnfst-publish render pin::${e.message.trim().split('\n')[0]}`); process.exit(1); }
}
