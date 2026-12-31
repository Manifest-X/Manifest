#!/usr/bin/env node
/**
 * mnfst-run — zero-dependency dev server for Manifest projects.
 *
 * Usage:
 *   npx mnfst-run [dir] [--port 5001] [--idle-shutdown 30] [--no-idle-shutdown]
 *                 [--open | --no-open] [--edit]
 *   npx mnfst-run --list
 *
 *   dir                 Directory to serve (default: current directory). Any
 *                       depth of nesting is valid, e.g.
 *                       npx mnfst-run docs/articles/publishing
 *                       If a server is already running for this directory,
 *                       prints its URL and exits instead of starting a
 *                       duplicate. Use `--list` to see everything running.
 *   --port              Preferred port (default: PORT env var, then 5001).
 *                       Auto-increments if the port is already in use.
 *   --idle-shutdown N   Exit N seconds after the last preview tab closes
 *                       (default 30). A tab is only considered closed when
 *                       it fires `pagehide` (real close/navigation) and the
 *                       browser sends an explicit close beacon — SSE drops
 *                       from sleep, network blips, or backgrounding do not
 *                       count, so the server survives e.g. a laptop sleeping
 *                       overnight with the preview tab still open.
 *   --no-idle-shutdown  Disable auto-shutdown (useful in CI / headless cases
 *                       where no browser will connect).
 *   --open / --no-open  Force / suppress auto-opening an OS browser tab on
 *                       start. Default: open for manual runs, but SUPPRESSED
 *                       under CI and Claude Code (CLAUDECODE /
 *                       CLAUDE_CODE_ENTRYPOINT) — there the LLM app's preview
 *                       panel already shows the page, so a second browser tab
 *                       is just noise. Put `--no-open` in an LLM preview's
 *                       launch config to guarantee suppression.
 *   --edit              Editable preview: an edit bar on every page saves changes
 *                       to the project's files. Off by default; AI clients pass it
 *                       for the preview in their browser pane. MNFST_EDIT=1 too.
 *   --attach            Supervised/agent mode (e.g. an LLM preview panel that
 *                       assigns a port and tracks the process it spawns). Never
 *                       starts a SECOND dev server for a project already running:
 *                       if a server for this root exists on another port, it
 *                       binds the assigned port and reverse-proxies to that real
 *                       server (live reload included); if it's already on the
 *                       assigned port it just attaches; otherwise it starts one
 *                       normally. Let the supervisor pick the port (no --port;
 *                       it's read from PORT). Pair with `--no-open`.
 *   --list              Print all mnfst-run servers currently running on this
 *                       machine and exit.
 *   --help              Print this text and exit.
 *
 * Environment:
 *   PORT                Preferred port when --port is not given.
 *   MNFST_EDIT=1        Same as --edit.
 *   MNFST_EDITOR        Command that opens a file from the edit bar (else VISUAL,
 *                       EDITOR, then an installed editor).
 *   DO_NOT_TRACK=1, MANIFEST_TELEMETRY=0, or CI
 *                       Turn off the edit bar's anonymous usage stats.
 *
 * SPA vs MPA is auto-detected: if the root index.html contains
 * <meta name="manifest:prerendered"> the server disables SPA fallback.
 *
 * Live reload:
 *   .css            → hot-swaps the matching stylesheet href (no reload, no flash)
 *   .csv/.json/etc. → dispatches manifest:dev-reload; data plugin re-fetches local
 *                     sources and updates Alpine store reactively (no reload)
 *   other           → full page reload
 */
import { createServer, get as httpGet, request as httpRequest }  from 'http';
import { request as httpsRequest } from 'https';
import { connect as tlsConnect } from 'tls';
import { lookup as dnsLookup } from 'dns';
import { isIP } from 'net';
import {
  readFileSync, statSync, lstatSync, watch,
  existsSync, writeFileSync, unlinkSync, rmdirSync,
  mkdirSync, readdirSync, renameSync, accessSync, chmodSync, realpathSync, constants as fsConstants,
} from 'fs';
import { join, extname, resolve, basename, sep, dirname, relative, isAbsolute, posix } from 'path';
import { exec, execFileSync, spawn }     from 'child_process';
import { tmpdir, homedir }               from 'os';
import { createHash, randomBytes }       from 'crypto';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js':   'application/javascript; charset=utf-8',
  '.mjs':  'application/javascript; charset=utf-8',
  '.css':  'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg':  'image/svg+xml',
  '.png':  'image/png',
  '.jpg':  'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif':  'image/gif',
  '.webp': 'image/webp',
  '.ico':  'image/x-icon',
  '.woff': 'font/woff',
  '.woff2':'font/woff2',
  '.ttf':  'font/ttf',
  '.xml':  'application/xml; charset=utf-8',
  '.txt':  'text/plain; charset=utf-8',
  '.md':   'text/plain; charset=utf-8',
  '.webmanifest': 'application/manifest+json',
  '.map':  'application/json',
};

// Built once at startup. Injected only into full HTML documents (not fragments).
// - CSS changes       → hot-swaps the matching <link> href (no reload, no flash)
// - data file changes → dispatches manifest:dev-reload (data plugin re-fetches)
// - other changes     → full page reload
//
// Tab lifecycle:
//   The script generates a per-tab id and passes it on every SSE connect so
//   the server can match auto-reconnects (after sleep / network blips) back
//   to the same tab. On real tab close it fires a `sendBeacon` to
//   /__mnfst_close__ — that beacon, not the SSE drop, is what tells the
//   server the tab is gone.
const LIVE_RELOAD_SCRIPT = `<script>
(function () {
  window.__mnfstRun = true; // dev marker: the framework loader skips its service worker here
  var tabId = (window.crypto && crypto.randomUUID)
    ? crypto.randomUUID()
    : (Math.random().toString(36).slice(2) + Date.now().toString(36));
  var es, seen = 0, restored = false;
  function reload(files) {
    // Cancelable: a page that wrote these files itself (and is already up to date) may keep its state
    if (window.dispatchEvent(new CustomEvent('manifest:live-reload', { cancelable: true, detail: { files: files } }))) location.reload();
  }
  function connect() {
    es = new EventSource('/__mnfst_sse__?tabId=' + encodeURIComponent(tabId));
    es.onmessage = onMessage;
    // The server's change count: a page back from the cache reloads if it missed any
    es.addEventListener('seq', function (e) {
      var n = +e.data, missed = restored && n !== seen;
      restored = false; seen = n;
      if (missed) reload([]);
    });
  }
  function onMessage(e) {
    seen++;
    var d = JSON.parse(e.data);
    var files = d.files || (d.rel ? [{ rel: d.rel, hash: d.hash }] : []);
    files.forEach(function (f) { window.dispatchEvent(new CustomEvent('manifest:source-change', { detail: { file: f.rel, hash: f.hash } })); });
    if (d.type === 'css') {
      document.querySelectorAll('link[rel="stylesheet"]').forEach(function (l) {
        var base = l.href.split('?')[0];
        if (base.endsWith(d.file)) l.href = base + '?t=' + Date.now();
      });
    } else if (d.type === 'data') {
      window.dispatchEvent(new CustomEvent('manifest:dev-reload'));
    } else {
      reload(files);
    }
  }
  connect();
  // Don't close on error — let EventSource auto-reconnect (carries the same
  // tabId, so the server sees it as the same tab waking back up).
  function notifyClose() {
    var url = '/__mnfst_close__?tabId=' + encodeURIComponent(tabId);
    if (navigator.sendBeacon) navigator.sendBeacon(url);
    else { try { fetch(url, { method: 'POST', keepalive: true }); } catch (_) {} }
  }
  // pagehide w/ persisted=false = real tab close or cross-doc navigation.
  // persisted=true means BFCache: free the connection, reopen it if the page comes back.
  window.addEventListener('pagehide', function (e) {
    if (e.persisted) { es.close(); return; }
    notifyClose();
  });
  window.addEventListener('pageshow', function (e) {
    if (e.persisted) { restored = true; connect(); }
  });
})();
\x3c/script>`;

// Read a dotenv-style file from the project root and return two maps: `public`
// (vars eligible to ship to the browser) and `private` (vars kept server-side).
// Only the public map is injected into `window.env`; the private map is logged
// at startup so devs can see what was withheld, but never reaches HTML.
//
// Public/private split is by name prefix — matching the established convention
// (Astro `PUBLIC_`, SvelteKit `PUBLIC_`, Vite `VITE_`, Next `NEXT_PUBLIC_`):
//   - PUBLIC_FOO=…   → exposed via window.env.PUBLIC_FOO
//   - MANIFEST_API_KEY=…, STRIPE_SECRET=…, anything else → server-side only
//
// Rationale: prior versions injected the entire .env, so the scaffold's own
// MANIFEST_API_KEY (which create-starter writes with a "treat like a password"
// comment) was visible in view-source on every served page. The prefix gate
// makes the rule explicit at the call site rather than relying on devs to know
// that .env values reach the browser.
//
// Supported parse subset (intentionally minimal, no expansion / multiline):
//   - KEY=value                  (whitespace around `=` ok)
//   - KEY="quoted"  /  KEY='…'   (surrounding quotes stripped)
//   - # comments and blank lines ignored
//   - lines without `=` ignored
//
// Production note: env injection happens ONLY through this dev server.
// Static deploys (Netlify/Vercel/Cloudflare Pages/S3/etc.) serve manifest.json
// verbatim, so any `${VAR}` placeholder that needs a value in production must
// be hardcoded in manifest.json, baked in at prerender time, or substituted
// by the host. See the Appwrite setup doc for the full pattern.
function loadEnvFile(rootDir) {
  const envPath = join(rootDir, '.env');
  if (!existsSync(envPath)) return { public: {}, private: [], privateValues: {} };
  const publicEnv = {};
  const privateNames = [];
  const privateValues = {};   // server-side only — NEVER injected into window.env
  try {
    const text = readFileSync(envPath, 'utf8');
    for (const line of text.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const eqIdx = trimmed.indexOf('=');
      if (eqIdx === -1) continue;
      const key = trimmed.slice(0, eqIdx).trim();
      if (!key) continue;
      let value = trimmed.slice(eqIdx + 1).trim();
      if ((value.startsWith('"') && value.endsWith('"')) ||
          (value.startsWith("'") && value.endsWith("'"))) {
        value = value.slice(1, -1);
      }
      if (key.startsWith('PUBLIC_')) publicEnv[key] = value;
      else { privateNames.push(key); privateValues[key] = value; }
    }
  } catch (error) {
    console.warn('[mnfst-run] Failed to parse .env:', error.message);
  }
  return { public: publicEnv, private: privateNames, privateValues };
}

// Build a `<script>window.env = {…};</script>` tag from the public env map.
// Returns '' when there are no public vars (so the injection is a no-op for
// projects whose .env contains only server-side secrets). Escapes any
// `</script` substring inside string values so an env value can't break out
// of the script tag.
function buildEnvInjectScript(publicEnv) {
  const keys = Object.keys(publicEnv);
  if (keys.length === 0) return '';
  const json = JSON.stringify(publicEnv).replace(/<\/script/gi, '<\\/script');
  return `<script>window.env = ${json};</script>`;
}

// --- CLI args ---
const args = process.argv.slice(2);
let dir  = '.';
let port = process.env.PORT ? parseInt(process.env.PORT, 10) : 5001;
// Auto-shutdown: when the last preview tab is explicitly closed (the page's
// `pagehide` handler beacons /__mnfst_close__) and stays closed for
// `idleShutdownSec`, the server exits. SSE drops from sleep, network blips,
// or background-throttling do NOT count as a close — the server is happy to
// sit idle overnight if the tab is still open. Disabled by
// `--no-idle-shutdown` for CI / headless cases where no browser will connect.
let idleShutdownSec = 30;
// Auto-disable idle shutdown when running under CI or Claude Code, where the
// host browser (puppeteer / headless Chromium) does not produce the normal
// `pagehide` beacon + SSE heartbeats that the live-tab tracker relies on.
// Without this, the server would self-exit 30s after launch even while the
// automation is actively driving it. Manual override still works via the
// `--no-idle-shutdown` / `--idle-shutdown <sec>` flags below.
let idleShutdownEnabled = !(
  process.env.CI === 'true' ||
  process.env.CLAUDE_CODE_ENTRYPOINT ||
  process.env.CLAUDECODE
);

// Auto-open a browser tab on start — a convenience for manual terminal/IDE
// runs (saves copy-pasting the URL). Suppressed by default under CI / Claude
// Code, where an LLM app's preview panel IS the browser and already shows the
// page — popping a second OS browser tab is just noise. Override either way
// with `--open` / `--no-open` (and `--no-open` belongs in an LLM preview's
// launch config to guarantee suppression regardless of env detection).
let openBrowserEnabled = !(
  process.env.CI === 'true' ||
  process.env.CLAUDE_CODE_ENTRYPOINT ||
  process.env.CLAUDECODE
);

let listMode = false;
// --attach: supervised/agent mode (e.g. Claude Code's preview panel). Guarantees
// a live server in the FOREGROUND on the requested --port: if that exact port is
// already serving this root, stay attached to it (don't exit) instead of bailing;
// a separate server the user started on another port is left alone. Never writes
// or deletes the running-server registry, so it can't clobber the user's entry.
let attachMode = false;

if (args.includes('--help') || args.includes('-h')) {
  console.log(readFileSync(new URL(import.meta.url), 'utf8').split('*/')[0].split('\n').slice(2).map(l => l.replace(/^ \* ?/, '')).join('\n').trimEnd());
  process.exit(0);
}

for (let i = 0; i < args.length; i++) {
  if ((args[i] === '--port' || args[i] === '-p') && args[i + 1]) { port = parseInt(args[++i], 10); continue; }
  if (args[i] === '--no-idle-shutdown') { idleShutdownEnabled = false; continue; }
  if (args[i] === '--idle-shutdown' && args[i + 1]) { idleShutdownSec = parseInt(args[++i], 10); continue; }
  if (args[i] === '--no-open') { openBrowserEnabled = false; continue; }
  if (args[i] === '--open')    { openBrowserEnabled = true;  continue; }
  if (args[i] === '--attach') { attachMode = true; continue; }
  if (args[i] === '--list' || args[i] === '-l') { listMode = true; continue; }
  if (!args[i].startsWith('-')) dir = args[i];
}

// --- Running-server registry ---
// One JSON file per project under `$TMPDIR/mnfst-run/`, keyed by a hash of
// the absolute root. Each holds `{ root, port, pid, startedAt }`. Used for:
//   1. Dedup — a second `mnfst-run <dir>` for an already-running project
//      prints the existing URL instead of spinning up another port.
//   2. `--list` — show what's currently running across all projects.
// Cleanup happens on graceful exit (idle-shutdown, Ctrl+C, SIGTERM). Crash
// recovery is automatic: stale entries are detected by the next startup via
// PID-alive + identity-endpoint check and unlinked.
const REGISTRY_DIR = join(tmpdir(), 'mnfst-run');
const IDENTITY_PATH = '/__mnfst_run__';

function registryFileFor(rootPath) {
  const hash = createHash('sha1').update(rootPath).digest('hex').slice(0, 16);
  return join(REGISTRY_DIR, hash + '.json');
}

function readRegistryEntry(file) {
  try { return JSON.parse(readFileSync(file, 'utf8')); }
  catch { return null; }
}

function pidAlive(pid) {
  try { process.kill(pid, 0); return true; } catch { return false; }
}

// Quick probe of /__mnfst_run__ to confirm the entry isn't stale (PID may
// have been recycled to an unrelated process). Resolves to the parsed
// identity object on success, null on timeout / non-mnfst response.
function probeIdentity(p, timeoutMs = 400) {
  return new Promise((resolveProbe) => {
    let done = false;
    const finish = (v) => { if (done) return; done = true; resolveProbe(v); };
    const req = httpGet({ host: '127.0.0.1', port: p, path: IDENTITY_PATH, timeout: timeoutMs }, (res) => {
      let body = '';
      res.on('data', (c) => { body += c; if (body.length > 4096) { res.destroy(); finish(null); } });
      res.on('end', () => { try { finish(JSON.parse(body)); } catch { finish(null); } });
    });
    req.on('error', () => finish(null));
    req.on('timeout', () => { req.destroy(); finish(null); });
  });
}

async function findRunningServer(rootPath) {
  const file = registryFileFor(rootPath);
  if (!existsSync(file)) return null;
  const entry = readRegistryEntry(file);
  if (!entry || entry.root !== rootPath || !pidAlive(entry.pid)) {
    try { unlinkSync(file); } catch {}
    return null;
  }
  const id = await probeIdentity(entry.port);
  if (!id || id.root !== rootPath) {
    try { unlinkSync(file); } catch {}
    return null;
  }
  // Older servers don't say: ask for the edit script instead
  const edit = typeof id.edit === 'boolean' ? id.edit : await probeEdit(entry.port);
  return { ...entry, edit, version: typeof id.version === 'string' ? id.version : null };
}

function probeEdit(p, timeoutMs = 400) {
  return new Promise((resolveProbe) => {
    const req = httpRequest({ host: '127.0.0.1', port: p, path: '/__mnfst_preview_edit__.js', method: 'HEAD', timeout: timeoutMs }, (res) => { res.resume(); resolveProbe(res.statusCode === 200); });
    req.on('error', () => resolveProbe(false));
    req.on('timeout', () => { req.destroy(); resolveProbe(false); });
    req.end();
  });
}

function writeRegistry(rootPath, p) {
  try { mkdirSync(REGISTRY_DIR, { recursive: true }); } catch {}
  try {
    writeFileSync(registryFileFor(rootPath), JSON.stringify({
      root: rootPath,
      port: p,
      pid: process.pid,
      startedAt: new Date().toISOString(),
    }) + '\n');
  } catch { /* registry is best-effort; serving still works without it */ }
}

function removeRegistry(rootPath) {
  try { unlinkSync(registryFileFor(rootPath)); } catch {}
}

async function listRunningServers() {
  let files;
  try { files = readdirSync(REGISTRY_DIR); } catch { files = []; }
  const rows = [];
  for (const f of files) {
    if (!f.endsWith('.json')) continue;
    const file = join(REGISTRY_DIR, f);
    const entry = readRegistryEntry(file);
    if (!entry || !pidAlive(entry.pid)) { try { unlinkSync(file); } catch {} continue; }
    const id = await probeIdentity(entry.port);
    if (!id || id.root !== entry.root) { try { unlinkSync(file); } catch {} continue; }
    rows.push(entry);
  }
  if (rows.length === 0) { console.log('No mnfst-run servers running.'); return; }
  const portW = Math.max(4, ...rows.map(r => String(r.port).length));
  const pidW  = Math.max(3, ...rows.map(r => String(r.pid).length));
  console.log(`${'PORT'.padEnd(portW)}  ${'PID'.padEnd(pidW)}  URL                          ROOT`);
  for (const r of rows) {
    const url = `http://localhost:${r.port}`;
    console.log(`${String(r.port).padEnd(portW)}  ${String(r.pid).padEnd(pidW)}  ${url.padEnd(28)}  ${r.root}`);
  }
}

if (listMode) {
  await listRunningServers();
  process.exit(0);
}

const root = resolve(process.cwd(), dir);
// Editable preview (--edit or MNFST_EDIT=1; off by default): the edit bar on every page, and the Edit
// module's source write-back. AI clients pass it when they open a preview in their browser pane.
const EDIT_ENABLED = process.argv.includes('--edit') || process.env.MNFST_EDIT === '1';
// The token keeps other sites' pages out of the edit endpoints.
const PREVIEW_EDIT_ENABLED = EDIT_ENABLED;
const PREVIEW_EDIT_TOKEN = randomBytes(16).toString('hex');
// Where the project is hosted, read fresh: the Manifest block in CLAUDE.md/AGENTS.md, else .mcp.json for the id.
const HOSTINGS = ['Manifest managed', 'Own host via GitHub', 'External (self-managed)'];
function projectInfo(manifest = {}) {
  const out = {}, names = new Set();
  // Components the bar can add: registered ones, and the components folder's.
  for (const r of [...(manifest.preloadedComponents || []), ...(manifest.components || [])]) { const n = basename(String(r), '.html'); if (NEW_COMPONENT.test(n)) names.add(n); }
  try { for (const f of readdirSync(join(root, 'components'))) if (f.endsWith('.html') && NEW_COMPONENT.test(basename(f, '.html'))) names.add(basename(f, '.html')); } catch { }
  if (names.size) out.components = [...names].sort();
  const el = elementCatalog();
  out.elements = { groups: el.groups, items: el.items.map(m => ({ key: m.key, name: m.name, group: m.group, icon: m.icon, holds: m.holds, tag: (String(m.markup).match(/^\s*<([a-z][\w-]*)/i) || [])[1] || null })) };
  const field = (text, name) => { const m = text.match(new RegExp('^\\s*[-*]\\s*\\*\\*' + name + ':\\*\\*\\s*(.+?)\\s*$', 'mi')); return m ? m[1].replace(/^[`<]+|[`>]+$/g, '') : ''; };
  const url = (v) => { try { const u = new URL(v); return /^https?:$/.test(u.protocol) ? u.href : ''; } catch { return ''; } };
  for (const f of ['CLAUDE.md', 'AGENTS.md']) {
    let text; try { text = readFileSync(join(root, f), 'utf8'); } catch { continue; }
    const block = text.match(/<!-- manifest:project -->([\s\S]*?)<!-- \/manifest:project -->/);
    if (block) text = block[1];
    const hosting = field(text, 'Hosting'), id = field(text, 'Project id'), name = field(text, 'Name');
    if (HOSTINGS.includes(hosting)) out.hosting = hosting;
    if (name && name.length <= 120) out.name = name;
    if (/^[\w-]{1,64}$/.test(id)) out.project = id;
    const staging = url(field(text, 'Staging URL')), live = url(field(text, 'Production URL'));
    if (staging) out.staging = staging;
    if (live) out.live = live;
    if (out.hosting || out.project || staging || live || out.name) break;
  }
  if (!out.name) { try { const n = (manifest.name || '').trim(); if (n && n.length <= 120) out.name = n; } catch { } }
  if (!out.name) out.name = basename(root);
  if (!out.project) try {
    const servers = JSON.parse(readFileSync(join(root, '.mcp.json'), 'utf8')).mcpServers || {};
    for (const s of Object.values(servers)) {
      const id = s && s.headers && s.headers['X-Manifest-Project'];
      if (typeof id === 'string' && /^[\w-]{1,64}$/.test(id)) { out.project = id; break; }
    }
  } catch { }
  return out;
}
// The plan, read from the hosted site itself: Manifest hosting adds the badge's script to Free pages only.
const planCache = new Map();
// Answers from the cache straight away; a miss starts the check and says so (the bar asks again shortly).
function hostedPlan(info) {
  if (process.env.MNFST_PLAN_CHECK === '0' || info.hosting !== 'Manifest managed') return {};
  const url = info.staging || info.live; if (!url) return {};
  const hit = planCache.get(url);
  if (hit && (hit.busy || Date.now() - hit.at < 300000)) return hit.busy ? { pending: true } : { plan: hit.plan };
  planCache.set(url, { busy: true });
  (async () => {
    let plan = null;
    try {
      const r = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(4000), headers: { 'User-Agent': 'mnfst-run' } });
      if (r.ok && /text\/html/.test(r.headers.get('content-type') || '')) plan = /<script[^>]+src="\/__mnfst\/badge\.js"/.test(await r.text()) ? 'free' : 'pro';
    } catch { }
    planCache.set(url, { at: Date.now(), plan });
  })();
  return { pending: true };
}
// Editor usage: per-day counts kept on this machine, each sent after its day ends; on unless turned off.
const USAGE_API = (process.env.MANIFEST_API_URL || 'https://api.manifestx.dev').replace(/\/+$/, '');
const USAGE_OFF = process.env.DO_NOT_TRACK === '1' || process.env.MANIFEST_TELEMETRY === '0' || !!process.env.CI;
const USAGE_FILE = join(process.env.XDG_CONFIG_HOME || (process.platform === 'win32' ? process.env.APPDATA || join(homedir(), 'AppData', 'Roaming') : join(homedir(), '.config')), 'manifest', 'editor.json');
const RUN_VERSION = (() => { try { return String(JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')).version).slice(0, 20); } catch { return 'unknown'; } })();
const USAGE_OS = process.platform === 'darwin' ? 'mac' : process.platform === 'win32' ? 'windows' : process.platform === 'linux' ? 'linux' : 'other';
const USAGE_LAUNCHER = (() => {
  const e = process.env;
  if (e.CLAUDECODE || e.CLAUDE_CODE_ENTRYPOINT) return /desktop/i.test(e.CLAUDE_CODE_ENTRYPOINT || '') ? 'claude-desktop' : 'claude-code';
  if (Object.keys(e).some(k => /^CODEX_/.test(k))) return 'codex';
  if (/cursor/i.test(e.TERM_PROGRAM || '') || e.CURSOR_TRACE_ID) return 'cursor';
  if (e.TERM_PROGRAM === 'vscode') return 'vscode';
  return e.TERM_PROGRAM || e.TERM ? 'terminal' : 'other';
})();
const USAGE_ACT = /^[a-z][a-z0-9:._-]{0,47}$/, USAGE_BROWSERS = ['chrome', 'safari', 'firefox', 'edge', 'app', 'other'], USAGE_LANG = /^[a-z]{2,3}(-[a-z0-9]{2,4})?$/i;
let usageSending = false;
const usageDay = () => new Date().toISOString().slice(0, 10);
// On unless turned off; read fresh each time, as several dev servers share the file and a no from any of them wins.
function usageState() {
  let u; try { u = JSON.parse(readFileSync(USAGE_FILE, 'utf8')); } catch { u = {}; }
  if (!u || typeof u !== 'object' || Array.isArray(u)) u = {};
  if (u.share === false) return { share: false, days: {} };
  if (!u.days || typeof u.days !== 'object' || Array.isArray(u.days)) u.days = {};
  return { share: true, install: /^[0-9a-f]{32}$/.test(u.install || '') ? u.install : null, days: u.days, tried: u.tried };
}
function usageShare() { return USAGE_OFF ? 'off' : usageState().share; }
function usageWrite(u) {
  try {
    mkdirSync(dirname(USAGE_FILE), { recursive: true });
    const tmp = USAGE_FILE + '.' + process.pid + '.tmp';
    writeFileSync(tmp, JSON.stringify(u.share === false ? { share: false } : { install: u.install, days: u.days, ...(u.tried ? { tried: u.tried } : {}) }), { mode: 0o600 });
    renameSync(tmp, USAGE_FILE);
  } catch { }
}
function usageEdit(p) {
  if (USAGE_OFF || !p || typeof p !== 'object') return { status: 'ok', share: usageShare() };
  if (typeof p.share === 'boolean') { if (p.share !== usageState().share) usageWrite({ share: p.share, install: null, days: {} }); return { status: 'ok', share: p.share }; }
  const u = usageState();
  if (!u.share) return { status: 'ok', share: false };
  const acts = p.actions && typeof p.actions === 'object' ? Object.entries(p.actions).slice(0, 200).filter(([k, v]) => USAGE_ACT.test(k) && Number.isInteger(v) && v > 0) : [];
  const mins = Number.isInteger(p.minutes) && p.minutes > 0 ? Math.min(p.minutes, 60) : 0;
  if (!acts.length && !mins && p.session !== true) return { status: 'ok', share: true };
  // A random id made on this computer, never tied to an account; turning stats off forgets it.
  if (!u.install) u.install = randomBytes(16).toString('hex');
  const d = u.days[usageDay()] || (u.days[usageDay()] = { minutes: 0, sessions: 0, actions: {} });
  d.version = RUN_VERSION; d.os = USAGE_OS; d.launcher = USAGE_LAUNCHER;
  if (typeof p.lang === 'string' && USAGE_LANG.test(p.lang)) d.lang = p.lang.slice(0, 8);
  if (USAGE_BROWSERS.includes(p.browser)) d.browser = p.browser;
  d.minutes = Math.min(1440, (d.minutes | 0) + mins);
  if (p.session === true) d.sessions = Math.min(500, (d.sessions | 0) + 1);
  if (!d.actions || typeof d.actions !== 'object') d.actions = {};
  for (const [k, v] of acts) if (k in d.actions || Object.keys(d.actions).length < 200) d.actions[k] = Math.min(100000, (d.actions[k] || 0) + Math.min(v, 1000));
  usageWrite(u); usageSend();
  return { status: 'ok', share: true };
}
// The oldest finished day goes up, one per call, so days go one at a time with use between them; a failed send waits six hours; days older than 29 are dropped.
function usageSend() {
  const u = usageState(), today = usageDay();
  if (USAGE_OFF || !u.share || usageSending || !u.install) return;
  const cutoff = new Date(Date.now() - 29 * 864e5).toISOString().slice(0, 10);
  let pruned = false;
  for (const k of Object.keys(u.days)) if (!/^\d{4}-\d\d-\d\d$/.test(k) || k < cutoff || !u.days[k] || typeof u.days[k] !== 'object') { delete u.days[k]; pruned = true; }
  if (pruned) usageWrite(u);
  if (u.tried && Date.now() - u.tried < 6 * 3600e3) return;
  const day = Object.keys(u.days).filter(k => k < today).sort()[0];
  if (!day) return;
  const d = u.days[day], top = Object.entries(d.actions || {}).sort((a, b) => b[1] - a[1]).slice(0, 200);
  const body = { install: u.install, days: [{ day, version: d.version || RUN_VERSION, lang: d.lang || 'en', os: d.os || USAGE_OS, browser: d.browser || 'other', launcher: d.launcher || USAGE_LAUNCHER, minutes: Math.min(1440, d.minutes | 0), sessions: Math.min(500, d.sessions | 0), actions: Object.fromEntries(top) }] };
  usageSending = true;
  const settle = (sent) => { const now = usageState(); if (now.share) { if (sent) { delete now.days[day]; delete now.tried; } else now.tried = Date.now(); usageWrite(now); } usageSending = false; };
  fetch(USAGE_API + '/v1/editor/usage', { method: 'POST', headers: { 'Content-Type': 'application/json', 'User-Agent': 'mnfst-run/' + RUN_VERSION }, body: JSON.stringify(body), signal: AbortSignal.timeout(5000) })
    .then(r => settle(r.ok || r.status === 400), () => settle(false));
}
// Feedback from the bar, relayed with the editor's version, language, browser, and the project's id.
function sendFeedback(p, manifest) {
  const message = p && typeof p.message === 'string' ? p.message.trim() : '', email = p && typeof p.email === 'string' ? p.email.trim() : '';
  if (!p || message.length < 3) return Promise.resolve({ status: 'error', reason: 'Write a few words first.' });
  if (message.length > 4000) return Promise.resolve({ status: 'error', reason: 'That\'s a bit long. Keep it under 4,000 characters.' });
  if (email && (email.length > 200 || !/^[^\s@<>"]+@[^\s@<>".]+(\.[^\s@<>".]+)+$/.test(email))) return Promise.resolve({ status: 'error', reason: 'That email address doesn\'t look right.' });
  const info = projectInfo(manifest), body = { message, version: RUN_VERSION, os: USAGE_OS, launcher: USAGE_LAUNCHER };
  if (email) body.email = email;
  if (info.project) body.project = info.project;
  if (typeof p.lang === 'string' && USAGE_LANG.test(p.lang)) body.lang = p.lang.slice(0, 8);
  if (USAGE_BROWSERS.includes(p.browser)) body.browser = p.browser;
  return fetch(USAGE_API + '/v1/editor/feedback', { method: 'POST', headers: { 'Content-Type': 'application/json', 'User-Agent': 'mnfst-run/' + RUN_VERSION }, body: JSON.stringify(body), signal: AbortSignal.timeout(8000) })
    .then(r => r.ok ? { status: 'ok' } : { status: 'error', reason: r.status === 429 ? 'That\'s all the feedback we can take from here today. Thank you! Try again tomorrow, or email team@manifestx.dev.' : 'Couldn\'t send it. Check your connection and try again, or email team@manifestx.dev.' }, () => ({ status: 'error', reason: 'Couldn\'t send it. Check your connection and try again, or email team@manifestx.dev.' }));
}
function revealRoot() {
  const [cmd, args] = process.platform === 'darwin' ? ['open', [root]] : process.platform === 'win32' ? ['explorer', [root]] : ['xdg-open', [root]];
  try { const c = spawn(cmd, args, { detached: true, stdio: 'ignore' }); c.on('error', () => { }); c.unref(); return { status: 'ok' }; }
  catch (e) { return { status: 'error', reason: `Couldn't open the folder: ${e.message}` }; }
}
// The edit bar is read once, so the page and this server always run the same version; a later change to either shows a restart notice.
const EDIT_CODE = ['./serve.mjs', './preview-edit.js', './preview-edit-elements.json'].map(f => new URL(f, import.meta.url));
const codeStamp = () => EDIT_CODE.map(u => { try { return statSync(u).mtimeMs; } catch { return 0; } }).join();
const EDIT_STAMP = PREVIEW_EDIT_ENABLED ? codeStamp() : '', EDIT_JS = PREVIEW_EDIT_ENABLED ? readFileSync(new URL('./preview-edit.js', import.meta.url)) : null;
if (PREVIEW_EDIT_ENABLED && !USAGE_OFF) { const t = setTimeout(usageSend, 15000); if (t.unref) t.unref(); }
const PREVIEW_EDIT_SCRIPT = `<script src="/__mnfst_preview_edit__.js" data-token="${PREVIEW_EDIT_TOKEN}" defer>\x3c/script>`;

// Load .env from the serving root (if present) and pre-build the inject
// script. Kept as a single string so serveFile doesn't re-stringify on every
// HTML response. Empty string when no public vars exist — the injection step
// becomes a no-op for projects whose .env holds only server-side secrets.
const { public: publicEnv, private: privateEnvNames, privateValues: privateEnv } = loadEnvFile(root);
// Appwrite dev proxy: when APPWRITE_PROXY_TARGET is set (server-side .env), the
// dev server proxies /_appwrite/* to that Appwrite origin so the session cookie
// is FIRST-PARTY on localhost. Cross-origin Appwrite Cloud blocks the third-party
// session cookie, and some endpoints (e.g. Presences) don't honour the
// X-Fallback-Cookies workaround the SDK uses for the others — so user-scoped
// calls land as the anonymous "guests" role. Proxying makes Appwrite same-origin
// and fixes it uniformly (HTTP + Realtime WebSocket).
const APPWRITE_PROXY_TARGET = (process.env.APPWRITE_PROXY_TARGET || privateEnv.APPWRITE_PROXY_TARGET || '').trim();
const APPWRITE_PROXY_PREFIX = '/_appwrite';

let envInjectScript = buildEnvInjectScript(publicEnv);
// Edit mode marker: the edit plugin reads /__edit/base only when it is served
if (EDIT_ENABLED) envInjectScript += '<script>window.__mnfstEdit=true;</script>';
if (APPWRITE_PROXY_TARGET) {
  // Point the Appwrite endpoint at the same-origin proxy. Computed in the browser
  // from location.origin so it's port-independent (auto-port safe) and prod-safe
  // (production sets PUBLIC_APPWRITE_ENDPOINT to the real/custom domain instead).
  envInjectScript += `<script>window.env=Object.assign(window.env||{},{PUBLIC_APPWRITE_ENDPOINT:location.origin+'${APPWRITE_PROXY_PREFIX}/v1'});</script>`;
}


// --- Turnkey AI relay (gates the same-origin /_ai/chat route) ---------------
// Reads the optional `ai` block from manifest.json and the LLM key from .env
// (server-side only). When the `ai` block is present, the dev server hosts the
// relay so a chat adapter can POST to `/_ai/chat` with no separate proxy, no
// CORS, and no key in the browser. No key → MOCK replies (try keyless); add the
// key for real. Published sites get the same route from Manifest hosting, so
// the relay mirrors it: the `ai` block sets model and system, not the client.
const aiConfig = (() => {
  try { return JSON.parse(readFileSync(join(root, 'manifest.json'), 'utf8')).ai || null; }
  catch { return null; }
})();

// Doc-grounding: `ai.system` (persona/instructions) + optional `ai.grounding`
// (https URL or project-relative file whose text is appended to the system prompt).
// Resolved ONCE at startup so the combined prompt is byte-identical across
// requests — the precondition for the server-side prompt cache to hit.
let aiSystemResolved = (aiConfig && aiConfig.system) || '';
async function resolveAiGrounding() {
  const src = aiConfig && aiConfig.grounding;
  if (!src) return;
  try {
    let text;
    if (/^http:\/\//i.test(src)) {
      console.warn(`[mnfst-run] AI grounding must be https or a project file; ignoring ${src}`);
      return;
    }
    if (/^https:\/\//i.test(src)) {
      const r = await fetch(src);
      if (!r.ok) throw new Error(`http ${r.status}`);
      text = await r.text();
    } else {
      text = readFileSync(join(root, src), 'utf8');
    }
    aiSystemResolved = (aiSystemResolved ? aiSystemResolved + '\n\n' : '')
      + '<reference_documentation>\n' + text + '\n</reference_documentation>';
    console.log(`[mnfst-run] AI grounding loaded from ${src} (${text.length} bytes)`);
  } catch (e) {
    console.warn(`[mnfst-run] AI grounding failed to load from ${src}: ${e.message} — continuing without it`);
  }
}
if (aiConfig) resolveAiGrounding();
const aiKey = process.env.ANTHROPIC_API_KEY || privateEnv.ANTHROPIC_API_KEY || '';
if (publicEnv.PUBLIC_ANTHROPIC_API_KEY) {
  // The one footgun: a PUBLIC_-prefixed LLM key would ship to every visitor.
  console.warn('[mnfst-run] ⚠ PUBLIC_ANTHROPIC_API_KEY is injected into the BROWSER and exposes your key to every visitor. Rename it to ANTHROPIC_API_KEY (no PUBLIC_ prefix) — the dev server uses it server-side via /_ai/chat.');
}
if (aiConfig) {
  console.log(`[mnfst-run] AI relay on /_ai/chat — provider=${aiConfig.provider || 'anthropic'} model=${aiConfig.model || 'claude-haiku-4-5'} mode=${aiKey ? 'REAL' : 'MOCK (no ANTHROPIC_API_KEY)'}`);
}

const AI_MAX_BODY = 5 * 1024 * 1024;
const AI_MAX_MESSAGES = 100;
const AI_IMAGE_TYPES = new Set(['image/jpeg', 'image/png', 'image/gif', 'image/webp']);
const aiMaxTokens = (() => {
  const n = Number(aiConfig && aiConfig.maxTokens);
  return Number.isInteger(n) && n > 0 ? Math.min(n, 4096) : 1024;
})();
function aiJson(res, status, error, message) {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ error, message }));
}
// Same shape rules as hosting: empty text dropped, other blocks allowlisted (else refused),
// last 100 messages, user turn first.
function aiBlock(b) {
  if (!b || typeof b !== 'object') return null;
  if (b.type === 'text') return typeof b.text !== 'string' ? null : b.text.trim() ? { type: 'text', text: b.text } : 'empty';
  const src = b.source;
  if (!src || src.type !== 'base64' || typeof src.data !== 'string' || typeof src.media_type !== 'string') return null;
  if (b.type === 'image' && AI_IMAGE_TYPES.has(src.media_type)) return { type: 'image', source: { type: 'base64', media_type: src.media_type, data: src.data } };
  if (b.type === 'document' && src.media_type === 'application/pdf') return { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: src.data } };
  return null;
}
function aiMessages(raw) {
  if (!Array.isArray(raw)) return null;
  const out = [];
  for (const m of raw) {
    if (!m || (m.role !== 'user' && m.role !== 'assistant')) return null;
    if (typeof m.content === 'string') { if (m.content.trim()) out.push({ role: m.role, content: m.content }); continue; }
    if (!Array.isArray(m.content)) return null;
    const content = m.content.map(aiBlock);
    if (content.includes(null)) return null;
    const kept = content.filter(b => b !== 'empty');
    if (kept.length) out.push({ role: m.role, content: kept });
  }
  const tail = out.slice(-AI_MAX_MESSAGES);
  while (tail.length && tail[0].role !== 'user') tail.shift();
  return tail.length ? tail : null;
}

function aiSse(res, o) { res.write(`event: ${o.type}\ndata: ${JSON.stringify(o)}\n\n`); }
function streamMockAi(res) {
  res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
  aiSse(res, { type: 'message_start', message: { id: 'mock', role: 'assistant' } });
  aiSse(res, { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } });
  const text = "Here's a **mock** reply from the in-server relay:\n\n- no separate proxy\n- the key stays server-side\n- add `ANTHROPIC_API_KEY` to `.env` for real Claude\n\n```js\nconst turnkey = true;\n```";
  const chunks = text.match(/\S+\s*/g) || [text];
  let i = 0;
  const tick = setInterval(() => {
    if (i >= chunks.length) { clearInterval(tick); aiSse(res, { type: 'content_block_stop', index: 0 }); aiSse(res, { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: chunks.length } }); aiSse(res, { type: 'message_stop' }); res.end(); return; }
    aiSse(res, { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: chunks[i++] } });
  }, 45);
  res.on('close', () => clearInterval(tick));
}
async function streamRealAi(res, payload) {
  // System prompt as a cache_control block: the (instructions + grounding) text
  // is byte-identical every request, so Anthropic serves it from the prompt
  // cache (~0.1× input price) after the first request — long doc-grounded
  // prompts cost near-nothing per message.
  const systemText = aiSystemResolved;
  const asked = Number(payload.max_tokens);
  const upstream = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-api-key': aiKey, 'anthropic-version': '2023-06-01' },
    body: JSON.stringify({
      model: aiConfig.model || 'claude-haiku-4-5',
      max_tokens: Number.isInteger(asked) && asked > 0 ? Math.min(asked, aiMaxTokens) : aiMaxTokens,
      stream: true,
      system: systemText ? [{ type: 'text', text: systemText, cache_control: { type: 'ephemeral' } }] : undefined,
      messages: payload.messages
    })
  });
  if (!upstream.ok) {
    const body = await upstream.text();
    res.writeHead(upstream.status, { 'Content-Type': 'text/event-stream' });
    aiSse(res, { type: 'error', error: { message: `upstream ${upstream.status}: ${body.slice(0, 300)}` } });
    return res.end();
  }
  res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
  for await (const chunk of upstream.body) res.write(chunk);   // passthrough — exact Anthropic SSE
  res.end();
}
const publicCount = Object.keys(publicEnv).length;
if (publicCount > 0) {
  console.log(`Loaded ${publicCount} PUBLIC_ env var(s) into window.env`);
}
if (privateEnvNames.length > 0) {
  // Loud about what was withheld so devs notice when something they expected
  // in the browser is server-side only — and so a misplaced PUBLIC_ prefix is
  // obvious from the startup log.
  console.log(
    `[mnfst-run] ${privateEnvNames.length} non-PUBLIC_ var(s) NOT injected ` +
    `into window.env (kept server-side): ${privateEnvNames.join(', ')}`
  );
}

const label = dir === '.' ? basename(process.cwd()) : dir.replace(/\\/g, '/');

// If a server is already serving this exact root, REUSE it — never start a
// second dev server for the same project.
//   - manual use: print the URL and exit.
//   - --attach (supervisor, e.g. Claude Code's preview panel): the panel only
//     uses a server on the port it assigned us, and can't point at a server it
//     didn't spawn. So if the existing server is on OUR port, just attach; if
//     it's on a different port, bind our port and reverse-proxy to it — the
//     existing server stays the only real dev server (file-watch, live reload),
//     and the proxy is a thin pass-through the panel can track.
const existing = await findRunningServer(root);
if (existing) {
  const editOff = EDIT_ENABLED && !existing.edit
    ? `Editing is off in the preview that is already running. To edit, stop it (pid ${existing.pid}) and start the preview again.`
    : '';
  if (attachMode) {
    if (editOff) console.error(`\n${editOff}`);
    if (existing.port === port) attachToExisting(existing.port);  // already on our port — just keep alive
    else startProxy(port, existing.port);                          // bridge our port → the real server
    await new Promise(() => {});       // block here — never fall through and start a duplicate
  }
  const url = `http://localhost:${existing.port}`;
  console.log(`\n${label} already running at ${url} (pid ${existing.pid}, editing ${existing.edit ? 'on' : 'off'}${existing.version ? `, mnfst-run ${existing.version}` : ''})\n`);
  if (editOff) { console.error(`${editOff}\n`); process.exit(1); }
  // Open the browser anyway — matches the experience of starting fresh.
  // (Skipped under --no-open / Claude Code, where the preview panel is the browser.)
  if (openBrowserEnabled) {
    const cmd = process.platform === 'win32' ? `start ${url}`
      : process.platform === 'darwin'        ? `open ${url}`
      : `xdg-open ${url}`;
    exec(cmd);
  }
  process.exit(0);
}

// --- Auto-detect MPA ---
function detectMPA(rootDir) {
  try {
    return /name=["']manifest:prerendered["']/i.test(readFileSync(join(rootDir, 'index.html'), 'utf8'));
  } catch { return false; }
}
const spa = !detectMPA(root);

// --- SSE clients & tab presence ---
// `clients` is the live SSE socket list (used to broadcast reload events).
// `openTabs` is the durable set of tabs the server thinks are still open —
// only mutated when a tab connects for the first time, when it sends an
// explicit close beacon, or when its SSE has been disconnected longer than
// ORPHAN_GRACE_MS (a safety net for browser crashes / kill -9, not a normal
// path). `staleTimers` holds the per-tab orphan timers so they can be
// cancelled on reconnect.
let clients = [];        // [{ res, tabId }]
let openTabs = new Set();
let staleTimers = new Map(); // tabId -> setTimeout handle
let debounce = null;

// If a tab's SSE drops and never reconnects within this window we give up on
// it. Long enough to survive overnight sleep, multi-hour breaks, and Chrome
// background-tab discards; short enough that a server orphaned by a real
// browser crash eventually exits on its own.
const ORPHAN_GRACE_MS = 24 * 60 * 60 * 1000;

let changeSeq = 0;
function broadcast(data) {
  changeSeq++;
  const msg = `data: ${JSON.stringify(data)}\n\n`;
  clients.forEach(({ res }) => { try { res.write(msg); } catch { /* client gone */ } });
}

// --- Idle auto-shutdown ---
// `everConnected` keeps the timer dormant until at least one tab has opened —
// otherwise the server would exit before the auto-launched browser tab
// finishes loading. `idleTimer` runs only while openTabs is empty; any new
// tab (or reconnect) cancels it. The grace window also covers hard-reload
// churn and same-site navigation: pagehide → close beacon → new page loads
// and reconnects, all within a second or two.
let everConnected = false;
let idleTimer = null;

function armIdleShutdown() {
  if (!idleShutdownEnabled || !everConnected || idleTimer) return;
  if (openTabs.size > 0) return;
  idleTimer = setTimeout(() => {
    console.log(`\nmnfst-run: all preview tabs closed for ${idleShutdownSec}s — shutting down.\n`);
    process.exit(0);
  }, idleShutdownSec * 1000);
}

function cancelIdleShutdown() {
  if (idleTimer) { clearTimeout(idleTimer); idleTimer = null; }
}

function dropTab(tabId) {
  if (!tabId) return;
  openTabs.delete(tabId);
  const t = staleTimers.get(tabId);
  if (t) { clearTimeout(t); staleTimers.delete(tabId); }
}

// --- File watcher ---
// Source-writer temps (`<name>.mnfst-edit-<pid>-<time>.tmp`) never trigger a reload, and
// paths a failed commit touched (staging, rollback) stay quiet while it unwinds.
const EDIT_TEMP = /\.mnfst-edit-\d+-\d+\.tmp$/;
const IGNORE = /node_modules|\.git|\.mnfst-edit-\d+-\d+\.tmp$/;
const quietPaths = new Map();   // root-relative path → quiet until (ms)
const relKey = (p) => String(p).replace(/\\/g, '/').replace(/^\/+/, '');
const pendingChanges = new Set();
// A folder the editor makes doesn't reload the page on its own.
function makeDir(dir) {
  for (let d = dir; d !== root && !existsSync(d) && !outside(relative(root, d)); d = dirname(d)) quietPaths.set(relKey(relative(root, d)), Date.now() + 3000);
  mkdirSync(dir, { recursive: true });
}
// Served files, checked on a timer for changes the watcher missed.
const served = new Map(), doubted = new Map(), told = new Map();   // root-relative path → mtime and size; real path → what was last reported
const fresh = new Set();   // served to the page now loading, while no tab is connected
const stampOf = (rel) => { try { const st = statSync(join(root, rel)); return st.mtimeMs + ':' + st.size; } catch { return null; } };
const seen = (rel) => { if (served.has(rel)) { served.set(rel, stampOf(rel)); doubted.delete(rel); } };
function noteServed(file, page) {
  const rel = relKey(relative(root, file));
  if (outside(rel) || IGNORE.test(rel)) return;
  if (!clients.length) { if (page) fresh.clear(); fresh.add(rel); doubted.delete(rel); }
  else if (served.has(rel)) return;
  const now = stampOf(rel);
  if (served.has(rel) && served.get(rel) !== now) changeSeq++;
  if (!served.has(rel) && served.size >= 3000) { const old = served.keys().next().value; served.delete(old); fresh.delete(old); doubted.delete(old); }
  served.set(rel, now);
}
// What the last report of a file is kept under.
function toldKey(rel) {
  const file = join(root, rel);
  if (extname(rel).toLowerCase() === '.css') return file;
  try { return realpathSync.native(file); } catch { try { return join(realpathSync.native(dirname(file)), basename(file)); } catch { return null; } }
}
let sweepFrom = 0;
function sweepServed() {
  if (!clients.length) return;
  const all = [...served.keys()];
  if (sweepFrom >= all.length) sweepFrom = 0;
  for (const rel of new Set([...doubted.keys(), ...all.slice(sweepFrom, sweepFrom += 500)])) {
    if (!served.has(rel)) { doubted.delete(rel); continue; }
    const was = served.get(rel), now = stampOf(rel);
    if (now === was) { doubted.delete(rel); continue; }
    if (doubted.get(rel) === now) onFsChange(rel, true); else doubted.set(rel, now);
  }
}
function onFsChange(filename, swept) {
  if (!filename || IGNORE.test(filename)) return;
  const until = quietPaths.get(relKey(filename));
  if (until && until > Date.now()) { told.delete(toldKey(relKey(filename))); return void (until === Infinity || seen(relKey(filename))); }
  if (swept === true) seen(relKey(filename));
  pendingChanges.add(relKey(filename));
  clearTimeout(debounce);
  debounce = setTimeout(() => {
    const changed = [...pendingChanges]; pendingChanges.clear();
    const reload = [];
    for (const rel of changed) {
      seen(rel);
      const ext = extname(rel).toLowerCase();
      hashCache.delete(join(root, rel));
      let hash = null; try { hash = fileHash(join(root, rel)); } catch { }
      // One report per change, whichever names reach it; a stylesheet is told under each name.
      const real = toldKey(rel), mark = stampOf(rel) + ':' + hash;
      if (real && told.get(real) === mark) continue;
      if (told.size >= 5000) told.delete(told.keys().next().value);
      told.delete(real); if (real) told.set(real, mark);
      if (ext === '.css') broadcast({ type: 'css', file: '/' + rel, rel, hash });
      else if (['.csv', '.json', '.yaml', '.yml', '.md'].includes(ext)) broadcast({ type: 'data', rel, hash });
      else reload.push({ rel, hash });
    }
    // One reload naming every file (with its hash), so a page can tell its own publish from other changes
    if (reload.length) broadcast({ type: 'reload', files: reload });
  }, 60);
}
// Linux's recursive fs.watch loses a file once it is replaced by rename (atomic saves),
// so there every directory gets its own watcher, which survives renames inside it.
function watchTree(top, onChange) {
  if (process.platform !== 'linux') return void watch(top, { recursive: true }, (_e, f) => onChange(f && relKey(f)));
  const dirs = new Map();   // abs → watcher
  const relOf = (abs) => relKey(relative(top, abs));
  let limitWarned = false;
  const drop = (abs) => { for (const [d, w] of dirs) if (d === abs || d.startsWith(abs + sep)) { try { w.close(); } catch { } dirs.delete(d); } };
  const addTree = (abs, report, depth = 0) => {
    const rel = relOf(abs);
    if (dirs.has(abs) || depth > 24 || (rel && IGNORE.test(rel))) return;
    let w;
    try {
      w = watch(abs, (event, f) => {
        if (!f) return;
        const child = join(abs, String(f));
        onChange(relOf(child));
        let st = null; try { st = lstatSync(child); } catch { }
        if (!st) return drop(child);
        if (!st.isDirectory()) return;
        // A directory rename event is a create, delete or swap: re-watch, since the old watcher may sit on a dead inode
        if (event === 'rename') drop(child);
        addTree(child, true, depth + 1);
      });
    } catch (e) {
      if (e && e.code === 'ENOSPC' && !limitWarned) { limitWarned = true; console.warn('Live reload: the inotify watch limit is reached (fs.inotify.max_user_watches); some folders are not watched.'); }
      return;
    }
    w.on('error', () => { if (dirs.get(abs) === w) drop(abs); else try { w.close(); } catch { } });
    dirs.set(abs, w);
    let entries = []; try { entries = readdirSync(abs, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const child = join(abs, e.name);
      if (e.isDirectory()) addTree(child, report, depth + 1);
      else if (report) onChange(relOf(child));   // written before this directory was watched
    }
  };
  addTree(top, false);
}
try {
  if (process.env.MNFST_WATCH !== '0') watchTree(root, onFsChange);
} catch {
  // fs.watch unavailable in this environment — live reload disabled
}
setInterval(sweepServed, 700).unref();

// A crash between staging and renaming can leave temps behind: sweep them at startup.
function sweepEditTemps(dir, depth = 0) {
  if (depth > 12) return;
  let entries = [];
  try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return; }
  for (const e of entries) {
    if (e.name === 'node_modules' || e.name === '.git') continue;
    const p = join(dir, e.name);
    if (e.isDirectory()) sweepEditTemps(p, depth + 1);
    else if (EDIT_TEMP.test(e.name)) { try { unlinkSync(p); } catch { } }
  }
}
if (EDIT_ENABLED) sweepEditTemps(root);

// --- File serving ---
function isFile(p) {
  try { return statSync(p).isFile(); } catch { return false; }
}

// Reorder a data file's rows/items to match `order` (array of ids). CSV (tabular,
// header with an `id` column) or JSON (array of {id}). Ids not in `order` keep their
// relative order at the end. Returns true if written. Used by /__edit/save (spike).
// Source writes go through an in-memory overlay during a save batch: every patch is
// prepared against it, and the files are written only if all of them succeed.
let VFS = null;
// Write a batch atomically: every target is resolved through symlinks to the real file,
// checked writable, staged as a temp file beside it (mode kept), then renamed over it;
// any failure restores the files already replaced and removes the temps. While the
// commit runs its paths are quiet for the watcher; after a rollback they stay quiet
// briefly, so a failed publish never live-reloads the page.
function commitFiles(files) {
  const jobs = [...files].map(([file, content]) => {
    let real = file;
    try { real = realpathSync(file); } catch { try { real = join(realpathSync(dirname(file)), basename(file)); } catch { } }
    return { file, real, content };
  });
  const keys = new Set();
  jobs.forEach(j => { for (const p of [j.file, j.real]) { const r = relative(root, p); if (!r.startsWith('..')) keys.add(relKey(r)); } });
  const quiet = (until) => keys.forEach(k => quietPaths.set(k, until));
  quiet(Infinity);
  try {
    for (const j of jobs) { const why = writeRefusal(j.file, 'any'); if (why) throw new Error(`${relKey(relative(root, j.file))} refused: ${why}`); }
    for (const j of jobs) if (typeof j.content === 'string' && !utf8Ok(j.real)) throw new Error(NOT_UTF8);
    for (const j of jobs) {
      try { accessSync(existsSync(j.real) ? j.real : dirname(j.real), fsConstants.W_OK); accessSync(dirname(j.real), fsConstants.W_OK); }
      catch { throw new Error(`${basename(j.file)} is not writable`); }
    }
    const tag = `.mnfst-edit-${process.pid}-${Date.now()}.tmp`;
    const cleanup = () => jobs.forEach(j => { if (j.tmp) try { unlinkSync(j.tmp); } catch { } });
    try {
      for (const j of jobs) {
        j.tmp = j.real + tag;
        writeFileSync(j.tmp, j.content);
        if (existsSync(j.real)) { j.orig = readFileSync(j.real); try { chmodSync(j.tmp, statSync(j.real).mode); } catch { } }
      }
    } catch (e) { cleanup(); throw e; }
    const done = [];
    try {
      for (const j of jobs) { renameSync(j.tmp, j.real); j.tmp = null; done.push(j); }
    } catch (e) {
      for (const j of done) { try { if (j.orig == null) unlinkSync(j.real); else writeFileSync(j.real, j.orig); } catch { } }
      cleanup();
      throw e;
    }
    keys.forEach(k => quietPaths.delete(k));   // success: the watcher reports the change as usual
  } catch (e) {
    quiet(Date.now() + 2000);
    throw e;
  }
}
let READS = null;   // files a save batch read, for the base-version check
const vread = (file) => { if (READS) READS.add(file); return VFS && VFS.has(file) ? VFS.get(file) : readFileSync(file, 'utf8'); };
// What the source writer may touch. Every target must have its kind's extension,
// stay inside the project once symlinks are resolved, and never go through a hidden
// (dot) segment or node_modules.
const WRITE_EXT = { html: ['.html'], css: ['.css'], data: ['.json', '.csv', '.yaml', '.yml', '.md'] };
WRITE_EXT.any = [...WRITE_EXT.html, ...WRITE_EXT.css, ...WRITE_EXT.data];
let REAL_ROOT = null;
const realRoot = () => REAL_ROOT || (REAL_ROOT = realpathSync.native(root));
// Case-insensitive (APFS/NTFS), and segments Windows would alias (trailing dot or space).
const hiddenSegment = (rel) => rel.split(/[\\/]/).some(seg => seg.startsWith('.') || seg.toLowerCase() === 'node_modules' || /[. ]$/.test(seg));
const outside = (rel) => !rel || rel.startsWith('..') || isAbsolute(rel);
function realTarget(file) {
  try { return realpathSync.native(file); } catch { }
  try { return join(realpathSync.native(dirname(file)), basename(file)); } catch { return null; }
}
function writeRefusal(file, kind) {
  const exts = WRITE_EXT[kind] || WRITE_EXT.any, ext = extname(file).toLowerCase();
  if (!exts.includes(ext)) return `${kind === 'any' ? 'the editor' : kind} writes only ${exts.join(' ')} files`;
  const rel = relative(root, file);
  if (outside(rel)) return 'outside the project';
  if (hiddenSegment(rel)) return 'a hidden or node_modules path';
  const real = realTarget(file);
  if (!real) return 'its folder does not exist';
  const rrel = relative(realRoot(), real);
  if (outside(rrel)) return 'it resolves outside the project';
  if (hiddenSegment(rrel)) return 'it resolves into a hidden or node_modules path';
  if (!exts.includes(extname(real).toLowerCase())) return 'it resolves to another file type';
  return null;
}
// Base versions: content hashes of the files publish can write, so a publish can tell
// whether one changed since its page loaded. Cached by mtime+size.
const hashCache = new Map();
function fileHash(file) {
  const st = statSync(file), c = hashCache.get(file);
  if (c && c.mtimeMs === st.mtimeMs && c.size === st.size) return c.hash;
  const hash = createHash('sha1').update(readFileSync(file)).digest('hex');
  hashCache.set(file, { mtimeMs: st.mtimeMs, size: st.size, hash });
  return hash;
}
function baseHashes() {
  const out = {}; let n = 0;
  const walk = (dir, depth) => {
    if (depth > 12 || n > 5000) return;
    let entries = []; try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return; }
    const dirs = [];
    for (const e of entries) {
      if (e.name.startsWith('.') || e.name === 'node_modules' || EDIT_TEMP.test(e.name)) continue;
      const p = join(dir, e.name);
      let real; try { real = realpathSync.native(p); } catch { continue; }
      const rrel = relative(realRoot(), real);
      if (outside(rrel) && real !== realRoot()) continue;
      if (hiddenSegment(rrel)) continue;
      let st; try { st = statSync(p); } catch { continue; }
      if (st.isDirectory()) { if (!e.isSymbolicLink()) dirs.push(p); }
      else if (WRITE_EXT.any.includes(extname(e.name).toLowerCase())) { try { out[relKey(relative(root, p))] = fileHash(p); n++; } catch { } }
    }
    dirs.forEach(d => walk(d, depth + 1));
  };
  walk(root, 0);
  return out;
}
const vwrite = (file, content) => { if (!VFS) throw new Error('source writes happen only inside a save batch'); VFS.set(file, String(content)); };
const vexists = (file) => (VFS && VFS.has(file)) || isFile(file);
// Reordering goes by id, so every record needs one of its own.
function ownIds(ids) { if (ids.some(id => id === '') || new Set(ids).size !== ids.length) throw new Error('Some records here have no id or share one, so they can\'t be reordered. Ask your AI to give each record its own id.'); }
// CSV records: a quoted cell can hold line breaks.
function csvRecords(text) {
  const out = []; let from = 0, q = false;
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '"') q = !q;
    else if (text[i] === '\n' && !q) { out.push(text.slice(from, text[i - 1] === '\r' ? i - 1 : i)); from = i + 1; }
  }
  out.push(text.slice(from));
  return out;
}
function reorderDataFile(file, order) {
  const why = writeRefusal(file, 'data'); if (why) throw new Error(`refused: ${why}`);
  const ext = extname(file).toLowerCase();
  const text = vread(file);
  const ord = (order || []).map(String);
  if (ext === '.json') {
    const data = JSON.parse(text);
    if (!Array.isArray(data)) return false;
    ownIds(data.map(it => it && it.id != null ? String(it.id) : ''));
    const byId = new Map(data.map(it => [String(it.id), it]));
    const next = ord.map(id => byId.get(id)).filter(Boolean);
    data.forEach(it => { if (!ord.includes(String(it.id))) next.push(it); });
    vwrite(file, JSON.stringify(next, null, 2) + (text.endsWith('\n') ? '\n' : ''));
    return true;
  }
  if (ext === '.csv') {
    const eol = text.includes('\r\n') ? '\r\n' : '\n';
    const lines = csvRecords(text);
    const trailing = lines.length && lines[lines.length - 1] === '';
    if (trailing) lines.pop();
    if (lines.length < 2) return false;
    const header = lines[0];
    const idIdx = parseCsvLine(header).map(s => s.trim().toLowerCase()).indexOf('id');
    if (idIdx < 0) return false;
    const rows = lines.slice(1);
    const idOf = (r) => (parseCsvLine(r)[idIdx] || '').trim();
    ownIds(rows.map(idOf));
    const byId = new Map(rows.map(r => [idOf(r), r]));
    const next = ord.map(id => byId.get(id)).filter(Boolean);
    rows.forEach(r => { if (!ord.includes(idOf(r))) next.push(r); });
    vwrite(file, [header, ...next].join(eol) + (trailing ? eol : ''));
    return true;
  }
  return false;
}

// Quote-aware CSV line split + cell quoting (so editing an early column doesn't corrupt
// a later quoted field with commas).
function parseCsvLine(line) {
  const out = []; let cur = '', q = false;
  for (let i = 0; i < line.length; i++) { const ch = line[i]; if (q) { if (ch === '"') { if (line[i + 1] === '"') { cur += '"'; i++; } else q = false; } else cur += ch; } else { if (ch === ',') { out.push(cur); cur = ''; } else if (ch === '"') q = true; else cur += ch; } }
  out.push(cur); return out;
}
const csvCell = (v) => /[",\r\n]|^\s|\s$/.test(v) ? '"' + String(v).replace(/"/g, '""') + '"' : String(v);
// A number in JSON text that JavaScript can't hold exactly, so rewriting the file would change it.
function jsonLossyNumber(text) {
  for (const m of text.replace(/"(?:[^"\\]|\\.)*"/g, '""').matchAll(/-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/g)) {
    if (/^-?\d+$/.test(m[0]) ? !Number.isSafeInteger(Number(m[0])) : !Number.isFinite(Number(m[0]))) return m[0];
  }
  return null;
}
// Why a data source is not a file mnfst-run writes.
const dataSourceRefusal = (name, manifest) => (manifest.data || {})[name] == null
  ? `data source '${name}' is not declared in manifest.json: mnfst-run writes data only to CSV/JSON/YAML files declared there`
  : `data source '${name}' is not a file (a cloud or remote source): save it with $x.${name}.$update, not mnfst-run`;
// Data-value write-back (local CSV/JSON cell). Cloud sources are not files → caller should
// persist via $x.<source>.$update(id,{field}) instead.
function writeDataValue(p, manifest) {
  const src = (manifest.data || {})[p.source], rel = typeof src === 'string' ? src : null;
  if (!rel) return { kind: 'data-val', source: p.source, status: 'error', reason: dataSourceRefusal(p.source, manifest) };
  const file = resolveRel(rel); if (!file || !isFile(file)) return { kind: 'data-val', source: p.source, status: 'error', reason: `file not found: ${rel}` };
  const refused = writeRefusal(file, 'data'); if (refused) return { kind: 'data-val', source: p.source, status: 'error', reason: `refused: ${refused}` };
  const ext = extname(file).toLowerCase(), text = vread(file);
  if (ext === '.json') {
    const data = JSON.parse(text); if (!Array.isArray(data)) return { kind: 'data-val', source: p.source, status: 'error', reason: 'JSON is not an array' };
    const rec = data.find(r => String(r.id) === String(p.id)); if (!rec) return { kind: 'data-val', source: p.source, status: 'error', reason: `id ${p.id} not found` };
    const lossy = jsonLossyNumber(text); if (lossy) return { kind: 'data-val', source: p.source, status: 'error', reason: `${rel} holds a number too large to rewrite safely (${lossy})` };
    const indent = (text.match(/\n([ \t]+)\S/) || [])[1];
    rec[p.field] = p.value; vwrite(file, JSON.stringify(data, null, indent || 2) + (text.endsWith('\n') ? '\n' : ''));
    return { kind: 'data-val', source: p.source, id: p.id, field: p.field, status: 'written', file: basename(file) };
  }
  if (ext === '.csv') {
    // Cells are found where they sit, quotes and line breaks included, and only the one cell is rewritten.
    const cells = csvCells(text), rows = [];
    for (const c of cells) (rows[c.row] = rows[c.row] || []).push(c);
    if (rows.length < 2) return { kind: 'data-val', source: p.source, status: 'error', reason: 'empty CSV' };
    const quoted = (c) => text[c.s - 1] === '"' && text[c.e] === '"';
    const value = (c) => quoted(c) ? text.slice(c.s, c.e).replace(/""/g, '"') : text.slice(c.s, c.e);
    const header = rows[0].map(c => value(c).trim().toLowerCase());
    const idIdx = header.indexOf('id'), fIdx = header.indexOf(String(p.field).toLowerCase());
    if (idIdx < 0 || fIdx < 0) return { kind: 'data-val', source: p.source, status: 'error', reason: `column not found (id/${p.field})` };
    const row = rows.slice(1).find(r => r[idIdx] && value(r[idIdx]).trim() === String(p.id));
    if (!row) return { kind: 'data-val', source: p.source, status: 'error', reason: `id ${p.id} not found` };
    const cell = row[fIdx] || row[row.length - 1];
    if (!row[fIdx]) vwrite(file, text.slice(0, cell.to) + ','.repeat(fIdx - row.length + 1) + csvCell(p.value) + text.slice(cell.to));
    else vwrite(file, text.slice(0, cell.from) + csvCell(p.value) + text.slice(cell.to));
    return { kind: 'data-val', source: p.source, id: p.id, field: p.field, status: 'written', file: basename(file) };
  }
  return { kind: 'data-val', source: p.source, status: 'error', reason: `unsupported ext ${ext}` };
}

// --- Dependency-free HTML editor ---
// packages/run is zero-dep by design, so the source writer carries its own small HTML
// parser: tokenizer (raw-text elements, comments and attribute quoting as browsers read
// them) plus the tree builder's implied end tags and implied <tbody>, which is what makes
// its element tree match the DOM the client keyed.
const escapeReg = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
// Index of the '>' that ends the tag opened at `from`, reading attributes as a browser does.
function tagEnd(s, from) {
  let i = from + 1;
  while (i < s.length && !/[\s/>]/.test(s[i])) i++;
  for (;;) {
    while (i < s.length && /[\s/]/.test(s[i])) i++;
    if (i >= s.length) return -1;
    if (s[i] === '>') return i;
    i++;
    while (i < s.length && !/[\s/>=]/.test(s[i])) i++;
    while (i < s.length && /\s/.test(s[i])) i++;
    if (s[i] !== '=') continue;
    i++;
    while (i < s.length && /\s/.test(s[i])) i++;
    if (s[i] === '"' || s[i] === "'") { const q = s.indexOf(s[i], i + 1); if (q < 0) return -1; i = q + 1; }
    else while (i < s.length && !/[\s>]/.test(s[i])) i++;
  }
}

// Opening-tag attribute scanner: attributes in order, with the exact span each occupies
// (leading whitespace included), so edits replace or remove in place and quoted values
// can never be mistaken for attributes.
function scanTag(openTag) {
  const m = /^<([a-zA-Z][^\s/>]*)/.exec(openTag); if (!m) return null;
  const re = /(\s*)([^\s"'>\/=]+)(?:\s*=\s*("[^"]*"|'[^']*'|[^\s"'=<>`]+))?/y;
  const attrs = []; let i = m[0].length;
  for (;;) {
    while (i < openTag.length && /[\s/]/.test(openTag[i]) && openTag.slice(i, i + 2) !== '/>') i++;
    if (i >= openTag.length || openTag[i] === '>' || openTag.slice(i, i + 2) === '/>') break;
    let j = i; while (j > m[0].length && /\s/.test(openTag[j - 1])) j--;
    re.lastIndex = i;
    const a = re.exec(openTag); if (!a || !a[0]) break;
    let v = a[3] === undefined ? null : a[3];
    if (v != null && /^["']/.test(v)) v = v.slice(1, -1);
    attrs.push({ name: a[2], lower: a[2].toLowerCase(), value: v, start: j, end: re.lastIndex });
    i = re.lastIndex;
  }
  while (i > m[0].length && /\s/.test(openTag[i - 1])) i--;
  return { tag: m[1], attrs, end: i };
}
const escAttr = (v) => String(v).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
// Set (null removes) one attribute; repeats of the name collapse into the first.
function setAttr(openTag, name, value) {
  const t = scanTag(openTag); if (!t) return openTag;
  const lower = String(name).toLowerCase(), hits = t.attrs.filter(a => a.lower === lower);
  const put = value == null ? '' : value === '' ? ` ${name}` : ` ${name}="${escAttr(value)}"`;
  if (!hits.length) return value == null ? openTag : openTag.slice(0, t.end) + put + openTag.slice(t.end);
  let out = openTag;
  for (let i = hits.length - 1; i >= 0; i--) out = out.slice(0, hits[i].start) + (i === 0 ? put : '') + out.slice(hits[i].end);
  return out;
}
const removeAttr = (openTag, name) => setAttr(openTag, name, null);
const attrOf = (openTag, name) => { const t = scanTag(openTag); const a = t && t.attrs.find(x => x.lower === String(name).toLowerCase()); return a ? (a.value == null ? '' : decodeEntities(a.value, true)) : null; };
const hasAttrNamed = (openTag, test) => { const t = scanTag(openTag); return !!t && t.attrs.some(a => test(a.lower)); };

// Character references: the full WHATWG table (html-entities.json, generated by
// scripts/gen-html-entities.mjs), legacy semicolon-less names, and numeric references
// with the spec's replacements.
let ENTITIES = null;
const entityTable = () => ENTITIES || (ENTITIES = JSON.parse(readFileSync(new URL('./html-entities.json', import.meta.url), 'utf8')));
const C1 = { 0x80: 0x20AC, 0x82: 0x201A, 0x83: 0x0192, 0x84: 0x201E, 0x85: 0x2026, 0x86: 0x2020, 0x87: 0x2021, 0x88: 0x02C6, 0x89: 0x2030, 0x8A: 0x0160, 0x8B: 0x2039, 0x8C: 0x0152, 0x8E: 0x017D, 0x91: 0x2018, 0x92: 0x2019, 0x93: 0x201C, 0x94: 0x201D, 0x95: 0x2022, 0x96: 0x2013, 0x97: 0x2014, 0x98: 0x02DC, 0x99: 0x2122, 0x9A: 0x0161, 0x9B: 0x203A, 0x9C: 0x0153, 0x9E: 0x017E, 0x9F: 0x0178 };
function decodeEntities(s, attr) {
  const t = entityTable();
  return String(s).replace(/&(#[xX][0-9a-fA-F]+;?|#[0-9]+;?|[A-Za-z][A-Za-z0-9]*;?)/g, (m, e, off, str) => {
    if (e[0] === '#') {
      let n = /^#[xX]/.test(e) ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      if (!Number.isFinite(n) || n === 0 || n > 0x10FFFF || (n >= 0xD800 && n <= 0xDFFF)) return '�';
      return String.fromCodePoint(C1[n] || n);
    }
    if (e.endsWith(';') && t[e] !== undefined) return t[e];
    const name = e.replace(/;$/, '');
    for (let k = name.length; k > 1; k--) {
      const p = name.slice(0, k);
      if (t[p] === undefined) continue;
      if (attr) { const next = k < name.length ? name[k] : (e.endsWith(';') ? ';' : str[off + m.length] || ''); if (/[A-Za-z0-9=]/.test(next)) return m; }
      return t[p] + e.slice(k);
    }
    return m;
  });
}

const VOID_TAGS = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr', 'keygen', 'frame']);
const RAW_TEXT = new Set(['script', 'style', 'xmp', 'iframe', 'noembed', 'noframes', 'noscript']);
const RCDATA = new Set(['textarea', 'title']);
const SCOPE = ['applet', 'caption', 'html', 'table', 'td', 'th', 'marquee', 'object', 'template', '#root'];
const BUTTON_SCOPE = new Set([...SCOPE, 'button']);
const LIST_STOP = new Set([...SCOPE, 'ol', 'ul']);
const DL_STOP = new Set([...SCOPE, 'dl']);
const CLOSES_P = new Set(['address', 'article', 'aside', 'blockquote', 'center', 'details', 'dialog', 'dir', 'div', 'dl', 'fieldset', 'figcaption', 'figure', 'footer', 'form', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'header', 'hgroup', 'hr', 'main', 'menu', 'nav', 'ol', 'p', 'pre', 'section', 'search', 'summary', 'table', 'ul', 'li', 'dd', 'dt', 'listing', 'plaintext', 'xmp']);
const HEADINGS = new Set(['h1', 'h2', 'h3', 'h4', 'h5', 'h6']);
const set = (...a) => new Set(a);

// Element tree of s[from, to). Nodes: { name, tag, tagStart, openEnd, innerStart, innerEnd,
// closeEnd, void?, implied? (no tags in source), impliedEnd? (no end tag), children, content }.
function parseHTML(s, from = 0, to = s.length) {
  const root = { name: '#root', tag: '#root', tagStart: from, openEnd: from - 1, innerStart: from, innerEnd: to, closeEnd: to, children: [], content: [], parent: null };
  const stack = [root];
  const top = () => stack[stack.length - 1];
  const close = (idx, at, end) => {
    while (stack.length > idx) {
      const el = stack.pop();
      if (stack.length === idx && end) { el.innerEnd = end.start; el.closeEnd = end.end; }
      else { el.innerEnd = at; el.closeEnd = at; el.impliedEnd = true; }
    }
  };
  const find = (names, stops) => { for (let k = stack.length - 1; k > 0; k--) { const n = stack[k].name; if (names.has(n)) return k; if (stops && stops.has(n)) return -1; } return -1; };
  const insert = (name, tag, start, openEnd, extra) => {
    const el = Object.assign({ name, tag, tagStart: start, openEnd, innerStart: openEnd + 1, children: [], content: [], parent: top() }, extra);
    top().children.push(el); top().content.push({ el });
    return el;
  };
  const implied = (name, at) => stack.push(insert(name, name, at, at - 1, { implied: true }));
  const text = (a, b, raw) => { if (b > a) top().content.push({ text: raw ? s.slice(a, b) : decodeEntities(s.slice(a, b)) }); };
  const foreign = () => stack.some(n => n.name === 'svg' || n.name === 'math');
  let i = from;
  while (i < to) {
    const lt = s.indexOf('<', i);
    if (lt < 0 || lt >= to) { text(i, to); break; }
    text(i, lt);
    if (s.startsWith('<!--', lt)) {
      // Comments end at --> or --!>; <!--> and <!---> are complete (empty) comments.
      if (s.startsWith('<!-->', lt)) { i = lt + 5; continue; }
      if (s.startsWith('<!--->', lt)) { i = lt + 6; continue; }
      const re = /--!?>/g; re.lastIndex = lt + 4; const e = re.exec(s);
      i = !e || e.index + e[0].length > to ? to : e.index + e[0].length; continue;
    }
    const c = s[lt + 1];
    if (s.startsWith('<![CDATA[', lt) && foreign()) { const e = s.indexOf(']]>', lt + 9); const end = e < 0 || e >= to ? to : e; text(lt + 9, end, true); i = Math.min(to, end + 3); continue; }
    if (c === '!' || c === '?') { const e = s.indexOf('>', lt); i = e < 0 || e >= to ? to : e + 1; continue; }
    if (c === '/') {
      const m = /^<\/([a-zA-Z][^\s/>]*)/.exec(s.slice(lt, lt + 80));
      const e = s.indexOf('>', lt), end = e < 0 || e >= to ? to : e + 1;
      if (m) {
        const name = m[1].toLowerCase(), k = find(set(name));
        if (name === 'br' && !foreign()) insert('br', 'br', lt, end - 1, { void: true, implied: true, innerEnd: end, closeEnd: end });   // </br> is a <br>
        else if (name === 'p' && find(set('p'), BUTTON_SCOPE) < 0 && !foreign()) insert('p', 'p', lt, lt - 1, { implied: true, innerEnd: lt, closeEnd: end });   // stray </p> makes an empty <p>
        else if (k > 0) close(k, lt, { start: lt, end });
      }
      i = end; continue;
    }
    const m = /^<([a-zA-Z][^\s/>]*)/.exec(s.slice(lt, lt + 80));
    if (!m) { text(lt, lt + 1); i = lt + 1; continue; }
    const e = tagEnd(s, lt);
    if (e < 0 || e >= to) { i = to; break; }
    const tag = m[1], name = tag.toLowerCase(), inForeign = foreign();
    if (!inForeign) {
      if (CLOSES_P.has(name)) { const k = find(set('p'), BUTTON_SCOPE); if (k > 0) close(k, lt); }
      if (HEADINGS.has(name) && HEADINGS.has(top().name)) close(stack.length - 1, lt);
      if (name === 'li') { const k = find(set('li'), LIST_STOP); if (k > 0) close(k, lt); }
      if (name === 'dd' || name === 'dt') { const k = find(set('dd', 'dt'), DL_STOP); if (k > 0) close(k, lt); }
      if (name === 'option' || name === 'optgroup') { if (top().name === 'option') close(stack.length - 1, lt); if (name === 'optgroup' && top().name === 'optgroup') close(stack.length - 1, lt); }
      if (name === 'td' || name === 'th') {
        const k = find(set('td', 'th', 'tr', 'tbody', 'thead', 'tfoot', 'table'));
        if (k > 0 && (stack[k].name === 'td' || stack[k].name === 'th')) close(k, lt);
        if (top().name === 'table') implied('tbody', lt);
        if (/^t(body|head|foot)$/.test(top().name)) implied('tr', lt);
      }
      if (name === 'tr') {
        const k = find(set('tr', 'tbody', 'thead', 'tfoot', 'table'));
        if (k > 0 && stack[k].name === 'tr') close(k, lt);
        if (top().name === 'table') implied('tbody', lt);
      }
      if (name === 'tbody' || name === 'thead' || name === 'tfoot') { const k = find(set('tbody', 'thead', 'tfoot', 'table')); if (k > 0 && stack[k].name !== 'table') close(k, lt); }
    }
    const el = insert(name, tag, lt, e);
    i = e + 1;
    if (VOID_TAGS.has(name) || ((inForeign || name === 'svg' || name === 'math') && s[e - 1] === '/')) { el.void = true; el.innerEnd = el.closeEnd = e + 1; continue; }
    stack.push(el);
    if (!inForeign && (RAW_TEXT.has(name) || RCDATA.has(name))) {
      const re = new RegExp(`</${escapeReg(name)}(?=[\\s/>])`, 'ig'); re.lastIndex = i;
      const r = re.exec(s);
      if (!r || r.index >= to) { text(i, to, RAW_TEXT.has(name)); i = to; break; }
      text(i, r.index, RAW_TEXT.has(name));
      const ce = s.indexOf('>', r.index);
      close(stack.length - 1, r.index, { start: r.index, end: ce + 1 });
      i = ce + 1;
    }
  }
  close(1, to);
  return root;
}
const openOf = (s, n) => n.implied ? '' : s.slice(n.tagStart, n.openEnd + 1);
const isPluginNode = (s, n) => !n.implied && /\sdata-edit-(handle|ghost|grip)[\s=/>]/.test(openOf(s, n));
const kidsOf = (s, n) => n.children.filter(k => !isPluginNode(s, k));
const ancestorsOf = (n) => { const out = []; for (let p = n.parent; p && p.name; p = p.parent) out.push(p.name); return out; };
function allElements(root) { const out = []; const walk = (n) => n.children.forEach(k => { out.push(k); walk(k); }); walk(root); return out; }
// The element carrying x-edit*="<key>" as a real attribute.
function locateEditEl(html, key, doc) {
  doc = doc || parseHTML(html);
  return allElements(doc).find(n => !n.implied && (scanTag(openOf(html, n)) || { attrs: [] }).attrs.some(a => /^x-edit(\.|$)/.test(a.lower) && a.value === key)) || null;
}
const escapeText = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

// Attribute guardrails — the same rules the client applies, checked here on both the
// raw and the entity-decoded value.
const SVG_ANIM = new Set(['set', 'animate', 'animatetransform', 'animatemotion']);
const DATA_IMAGE = /^data:image\/(png|jpeg|gif|webp|avif)[;,]/;
const LOADS = { script: ['src', 'type'], iframe: ['src', 'srcdoc'], embed: ['src', 'srcdoc'], object: ['src', 'srcdoc', 'data'], frame: ['src', 'srcdoc'], link: ['href', 'rel'], base: ['href', 'rel'], meta: ['http-equiv', 'content'] };
// Tooltip text is written as one quoted string, which the page shows and never runs.
const TIP_NAME = /^x-tooltip(\.(top|bottom|start|end|center|corner))*$/;
// Only the escapes the bar writes (\\\\ and \\'): any other escape fails to parse in the browser, and modules then show the raw value as markup.
function plainTip(v) { v = String(v); return v.length < 1000 && /^'(?:[^'\\\r\n\u2028\u2029]|\\['\\])*'$/.test(v); }
const WORD = /^[a-z0-9][\w-]{0,79}$/i, ICON_NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*:[a-z0-9]+(?:-[a-z0-9]+)*$/;
const BAR_DIRECTIVES = [
  [/^x-icon$/, (v) => ICON_NAME.test(v)],
  [/^x-code$/, (v, t) => t === 'pre' && (v === '' || WORD.test(v))],
  [/^x-date(\.(range|multiple))?$/, (v, t) => /^(input|button)$/.test(t) && v === ''],
  [/^x-combobox(\.(multiple|chips|create|strict))*$/, (v, t) => /^(input|textarea|button)$/.test(t) && (v === '' || WORD.test(v))],
  [/^x-colorpicker\.swatch$/, (v, t) => t === 'button' && (v === '' || /^\[\s*(['"])(solid|gradient|library)\1(\s*,\s*(['"])(solid|gradient|library)\4){0,2}\s*\]$/.test(v))],
  [/^x-submit$/, (v, t) => t === 'form' && v === ''],
  [/^x-dropdown(\.(hover|context))?$/, (v, t) => WORD.test(v)],
  [/^x-tab$/, (v) => WORD.test(v)],
  [/^x-tabpanel$/, (v) => v === '' || WORD.test(v)],
  [/^x-toast(\.(brand|accent|positive|negative|dismiss|long))*$/, (v) => plainTip(v)],
  [/^x-chart(\.[a-z]+)?$/, (v, t) => /^(div|figure|section)$/.test(t) && chartLiteral(v)]
];
// A chart's settings as plain values: keys, quoted words, numbers, true, false, null, lists and groups; nothing that runs.
function chartLiteral(v) {
  v = String(v); if (v.length > 20000) return false;
  const re = /\s+|'(?:[^'\\\r\n\u2028\u2029]|\\['"\\])*'|"(?:[^"\\\r\n\u2028\u2029]|\\['"\\])*"|-?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?|[{}\[\]:,]|[A-Za-z_$][\w$]*/gy;
  const t = [];
  while (re.lastIndex < v.length) { const at = re.lastIndex, m = re.exec(v); if (!m || m.index !== at) return false; if (m[0].trim()) t.push(m[0]); }
  if (t[0] !== '{') return false;
  const open = [];
  for (let i = 0; i < t.length; i++) {
    const x = t[i];
    if (x === '{' || x === '[') open.push(x);
    else if (x === '}' || x === ']') { if (open.pop() !== (x === '}' ? '{' : '[')) return false; if (!open.length && i !== t.length - 1) return false; }
    else if (/^[A-Za-z_$]/.test(x) && !/^(true|false|null)$/.test(x) && !(/^[{,]$/.test(t[i - 1]) && t[i + 1] === ':' && open[open.length - 1] === '{')) return false;
  }
  return !open.length;
}
// undefined: not one of these, so the usual rules apply.
function barDirective(n, value, t) {
  const d = BAR_DIRECTIVES.find(x => x[0].test(n)); if (!d) return undefined;
  return value == null || d[1](String(value).trim(), t) ? null : 'That setting takes a name here, not code';
}
function attrRefusal(name, value, tag, bar) {
  const n = String(name || '').trim().toLowerCase(), t = String(tag || '').toLowerCase();
  if (!n || !/^[a-z_][\w:.-]*$/i.test(n)) return 'invalid name';
  if (TIP_NAME.test(n)) return value != null && !plainTip(value) ? 'tooltips hold plain text here' : null;
  // In the preview bar, an SVG element may name one file in the project, quoted, never an expression.
  if (bar && n === 'x-svg') return value != null && /^'\/?(?![\/\\])[\w%.-][^'\\\s"<>`:]*'$/.test(String(value).trim()) ? null : 'SVG elements take one file in this project here';
  // In the preview bar, the settings an element's own controls write: a name, an id or nothing, never an expression.
  if (bar && n.startsWith('x-')) { const why = barDirective(n, value, t); if (why !== undefined) return why; }
  // A declarative chart evaluates these as code.
  if (bar && (n === 'labels' || n === 'values')) return 'refused name';
  if (bar && n === 'action' && t === 'form') return value == null || /^(\/_forms(\/[a-z0-9_-]{1,40})?|https:\/\/[^\s"'<>\\]+)$/i.test(String(value).trim()) ? null : 'A form sends to Manifest Forms or a web address starting with https://';
  if (n === 'text' || n === 'srcdoc' || n === 'action' || n === 'formaction' || n.startsWith('on') || n.startsWith('x-') || n.startsWith('data-edit-')) return 'refused name';
  // In the preview bar, an embedded page may show a web address or one of the site's pages, never script.
  if (bar && t === 'iframe' && n === 'src' && (value == null || /^(https?:\/\/[^\s"'<>\\]+|\/(?![\/\\])[^\s"'<>\\]*)$/i.test(String(value).trim()))) return null;
  if (LOADS[t] && LOADS[t].includes(n)) return 'loads or runs content';
  if (SVG_ANIM.has(t) && ['attributename', 'to', 'values', 'from', 'by'].includes(n)) return 'SVG animation target';
  if (value == null) return null;
  for (const raw of [String(value), decodeEntities(value, true)]) {
    const v = raw.replace(/[\u0000- \u007f]/g, '').toLowerCase();
    if (/(^|[,(;'"=])(javascript|vbscript):/.test(v)) return 'script URL';
    const datas = v.match(/(^|[,(;'"=])data:[^,)]*/g) || [];
    if (datas.length && !((t === 'img' || t === 'source') && (n === 'src' || n === 'srcset') && datas.every(d => DATA_IMAGE.test(d.replace(/^[,(;'"=]/, ''))))) return 'data URL';
  }
  return null;
}
// HTML content model: drops the parser would re-nest, foster-parent or drop. Mirrors
// the client's CONTENT_RULES (manifest.edit.core.js).
const CONTENT_RULES = {
  only: {   // parent → the only children it takes
    table: ['caption', 'colgroup', 'thead', 'tbody', 'tfoot', 'script', 'template', 'style'],
    thead: ['tr', 'script', 'template'], tbody: ['tr', 'script', 'template'], tfoot: ['tr', 'script', 'template'],
    tr: ['td', 'th', 'script', 'template'], colgroup: ['col', 'template'],
    ul: ['li', 'script', 'template'], ol: ['li', 'script', 'template'], menu: ['li', 'script', 'template'],
    dl: ['dt', 'dd', 'div', 'script', 'template'],
    select: ['option', 'optgroup', 'hr', 'script', 'template'], datalist: ['option', 'script', 'template'], optgroup: ['option', 'script', 'template']
  },
  parent: {   // child → the parents it needs
    tr: ['thead', 'tbody', 'tfoot'], td: ['tr'], th: ['tr'], caption: ['table'], colgroup: ['table'], col: ['colgroup'],
    thead: ['table'], tbody: ['table'], tfoot: ['table'], li: ['ul', 'ol', 'menu'], dt: ['dl', 'div'], dd: ['dl', 'div'],
    option: ['select', 'datalist', 'optgroup'], optgroup: ['select']
  },
  interactive: ['a', 'button', 'input', 'select', 'textarea', 'details', 'label', 'iframe', 'embed', 'object', 'audio', 'video', 'keygen'],
  phrasingOnly: ['p', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'pre'],
  block: ['address', 'article', 'aside', 'blockquote', 'details', 'dialog', 'div', 'dl', 'fieldset', 'figcaption', 'figure', 'footer', 'form', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'header', 'hgroup', 'hr', 'main', 'menu', 'nav', 'ol', 'p', 'pre', 'search', 'section', 'table', 'ul', 'li', 'dd', 'dt']
};
// Reason a <child> (with its subtree's tag names) cannot be placed in <parent> (whose
// ancestor tag names are given, nearest first), or null.
function contentRefusal(child, parent, ancestors, subtree) {
  const R = CONTENT_RULES;
  if (R.only[parent] && !R.only[parent].includes(child)) return `<${parent}> takes only ${R.only[parent].filter(t => t !== 'script' && t !== 'template' && t !== 'style').join(', ')}`;
  if (R.parent[child] && !R.parent[child].includes(parent)) return `<${child}> belongs in ${R.parent[child].join(' or ')}`;
  if ((child === 'dt' || child === 'dd') && parent === 'div' && ancestors[1] !== 'dl') return `<${child}> belongs in a dl`;
  if (subtree.has('form') && ancestors.includes('form')) return 'a form cannot contain a form';
  if ((ancestors.includes('a') || ancestors.includes('button')) && R.interactive.some(t => subtree.has(t))) return 'interactive content cannot go inside a link or button';
  if (R.phrasingOnly.includes(parent) && R.block.some(t => subtree.has(t))) return `<${parent}> takes only inline content`;
  return null;
}
// Elements whose content is not markup: never given text edits.
const RAW_EDIT = new Set(['script', 'style', 'textarea', 'title', 'noscript', 'template', 'xmp', 'iframe', 'noembed', 'noframes']);

// Text sanitizer for edited content: the client's allowlist (inline marks, plus the
// rich editor's blocks), script-bearing elements dropped with their content, other
// tags unwrapped, attributes allowlisted per tag.
const SAN_OK = new Set(['b', 'i', 'em', 'strong', 'u', 's', 'del', 'ins', 'small', 'code', 'mark', 'sub', 'sup', 'br', 'wbr', 'span', 'a', 'kbd', 'samp', 'var', 'abbr', 'cite', 'q', 'dfn', 'time', 'data', 'bdi', 'bdo', 'img',
  'p', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'blockquote', 'pre', 'address', 'figure', 'figcaption', 'dl', 'dt', 'dd', 'ul', 'ol', 'li', 'hr', 'table', 'thead', 'tbody', 'tr', 'td', 'th', 'caption', 'colgroup', 'col', 'input']);
const SAN_DROP = new Set(['script', 'style', 'iframe', 'object', 'embed', 'link', 'meta', 'noscript', 'template', 'svg', 'math', 'textarea', 'title', 'select', 'frame', 'frameset', 'base', 'form', 'button', 'xmp', 'noembed', 'noframes', 'plaintext']);
// The one attribute Rich Text keeps on each of these inline tags.
const TEXT_ATTR = { abbr: 'title', dfn: 'title', bdo: 'dir', data: 'value', time: 'datetime' };
function textAttrOk(tag, n, v) {
  if (tag === 'a' && (n === 'href' || n === 'title')) return !attrRefusal(n, v, tag);
  if (tag === 'img' && (n === 'alt' || n === 'src')) return !attrRefusal(n, v, tag);
  if (TEXT_ATTR[tag] === n) return n === 'dir' ? /^(ltr|rtl|auto)$/i.test(v) : !attrRefusal(n, v, tag);
  if (tag === 'input') return n === 'type' ? /^checkbox$/i.test(v) : n === 'checked';
  if ((tag === 'td' || tag === 'th') && (n === 'colspan' || n === 'rowspan')) return /^[1-9]\d{0,2}$/.test(v);
  if (n === 'style') return !/expression|url\s*\(|javascript:|@import/i.test(v) && !attrRefusal(n, v, tag);
  return false;
}
function sanitizeHTML(html) {
  const s = String(html == null ? '' : html);
  let out = '', i = 0;
  while (i < s.length) {
    const lt = s.indexOf('<', i);
    if (lt < 0) { out += s.slice(i); break; }
    out += s.slice(i, lt);
    // A comment is kept verbatim when the HTML spec allows its text, so it parses back the same
    if (s.startsWith('<!--', lt)) { const e = s.indexOf('-->', lt + 4); if (e >= 0 && !/^-?>|--!>|<!-$/.test(s.slice(lt + 4, e))) out += s.slice(lt, e + 3); i = e < 0 ? s.length : e + 3; continue; }
    const m = /^<(\/?)([a-zA-Z][^\s/>]*)/.exec(s.slice(lt, lt + 80));
    if (!m) { out += '&lt;'; i = lt + 1; continue; }
    const end = m[1] ? s.indexOf('>', lt) : tagEnd(s, lt);
    if (end < 0) break;
    const name = m[2].toLowerCase(), closing = !!m[1];
    i = end + 1;
    if (SAN_DROP.has(name)) {
      if (!closing && s[end - 1] !== '/') { const r = new RegExp(`</${escapeReg(name)}(?=[\\s/>])`, 'ig'); r.lastIndex = i; const c = r.exec(s); i = c ? s.indexOf('>', c.index) + 1 || s.length : s.length; }
      continue;
    }
    if (!SAN_OK.has(name)) continue;
    if (closing) { out += `</${name}>`; continue; }
    let tag = '<' + name;
    const seen = new Set();
    for (const a of scanTag(s.slice(lt, end + 1)).attrs) {
      if (seen.has(a.lower)) continue;   // the first of a repeated attribute wins, as in the browser
      seen.add(a.lower);
      const v = a.value == null ? '' : decodeEntities(a.value, true);
      if (textAttrOk(name, a.lower, v)) tag += a.lower === 'checked' ? ' checked' : ` ${a.lower}="${escAttr(v)}"`;
    }
    out += tag + '>';
  }
  return out;
}

// Plugin-rendered hosts: their children are produced at runtime, not authored.
const ICON_REF = /^[a-z0-9]+(?:-[a-z0-9]+)*:[a-z0-9]+(?:-[a-z0-9]+)*$/, WEB_SRC = /^https:\/\/[^\s"'<>`\\]{1,2000}$/;
const RENDERED = ['x-html', 'x-text', 'x-markdown', 'x-icon', 'x-svg', 'x-code', 'x-code-group', 'x-chart', 'x-anchors', 'x-carousel', 'x-color', 'x-colorpicker', 'x-combobox', 'x-date', 'x-defer', 'x-virtual', 'x-import'];
const isRenderedAttr = (a) => RENDERED.some(r => a === r || a.startsWith(r + '.'));

// A static area's identities, mirroring the client: origin area + tag + the first 24
// chars of source text (rendered content left out), ordinal per repeat, document order;
// plus each element's path and the comment titling it (moves with it).
const canonKey = (region, k) => '@' + encodeURIComponent(region) + '@' + k;
function indexRegion(html, name, node) {
  const reg = { name, root: node, byKey: new Map(), byPath: new Map() };
  const open = (n) => openOf(html, n);
  const rendered = (n) => !n.implied && hasAttrNamed(open(n), isRenderedAttr);
  const textOf = (n) => {
    if (n.void || n.name === 'template' || rendered(n)) return '';
    let t = '';
    for (const c of n.content) t += c.text != null ? c.text : (isPluginNode(html, c.el) || c.el.name === 'template' ? '' : textOf(c.el));
    return t;
  };
  const baseOf = (n) => n.name.toUpperCase() + ':' + textOf(n).replace(/\s+/g, ' ').trim().slice(0, 24);
  const seen = Object.create(null);
  const visit = (n) => {
    const base = n.base = baseOf(n);
    const c = seen[base] = (seen[base] || 0) + 1;
    n.key = canonKey(name, c > 1 ? base + '#' + c : base);
    reg.byKey.set(n.key, n); reg.byPath.set(n.path, n);
    n.kids = kidsOf(html, n);
    let floor = n.innerStart;
    n.kids.forEach((k, i) => { k.path = (n.path ? n.path + '.' : '') + i; k.lead = leadOf(html, k, floor, i === 0); floor = k.closeEnd; });
    if (n.name === 'template' || rendered(n) || (!n.implied && hasAttrNamed(open(n), a => a.startsWith('x-rich-text')))) return;
    n.kids.forEach(visit);
  };
  node.path = '';
  visit(node);
  // Fingerprint: the opening tag and own text; where the key has twins, also their number,
  // the element's ancestors (tag and key) and its whole source, so a reordered or changed twin cannot match.
  const count = Object.create(null);
  for (const n of reg.byKey.values()) count[n.base] = (count[n.base] || 0) + 1;
  for (const n of reg.byKey.values()) {
    if (n === node) continue;
    let own = open(n);
    for (const c of n.content) if (c.text != null) own += '\0' + c.text.replace(/\s+/g, ' ').trim();
    n.fp = fpHash(own);
    if (count[n.base] > 1) {
      // Twins: a content id from the whole source slice (tells them apart after a reload)
      n.cid = fpHash(html.slice(n.tagStart, n.closeEnd).replace(/\s+/g, ' '));
      let ctx = String(count[n.base]);
      for (let a = n.parent; a && a !== node; a = a.parent) ctx += '\0' + open(a) + '\0' + a.base;
      n.fp += '.' + fpHash(ctx + '\0' + n.cid);
    }
  }
  return reg;
}
const fpHash = (s) => createHash('sha1').update(s).digest('hex').slice(0, 12);
// Fingerprints and content ids of every static element by file: index.html and each component file.
function allSourceIds(files, wrote) {
  let manifest = {}; try { manifest = JSON.parse(readFileSync(join(root, 'manifest.json'), 'utf8')); } catch {}
  const ids = {}, cids = {}, paths = {}, instances = {};
  const text = (rel) => wrote && wrote.get(rel);   // a file this save just wrote: as written
  const add = (rel) => { const r = sourceIds(join(root, rel), text(rel)); ids[rel] = r.ids; cids[rel] = r.cids; if (r.inst && Object.keys(r.inst).length) instances[rel] = r.inst; };
  add('index.html');
  for (const rel of files) {
    if (rel === 'index.html' || !/\.html$/i.test(rel)) continue;
    if (isComponentRel(rel, manifest)) { add(rel); paths[rel] = componentPathIds(join(root, rel), text(rel)); }
    else if (!inRenderOutput(join(root, rel), manifest)) add(rel);
  }
  return { ids, cids, paths, instances };
}
function isComponentRel(rel, manifest) {
  const names = [basename(rel, '.html'), rel.replace(/^components\//, '').replace(/\.html$/i, '')];
  return names.some(n => resolveComponentFile(manifest, n) === rel);
}
// Component files: each element's fingerprint by path (as navigateToNode walks it). The
// opening tag and own text, as for static elements; twins add their count, ordinal and whole source.
const pathIdCache = new Map();
function componentPathIds(file, text) {
  let html = text; if (html == null) try { html = readFileSync(file, 'utf8'); } catch { return {}; }
  const h = fpHash(html), hit = pathIdCache.get(file);
  if (hit && hit.h === h) return hit.r;
  const r = readPathIds(html);
  pathIdCache.set(file, { h, r });
  return r;
}
function readPathIds(html) {
  const out = {}, doc = parseHTML(html);
  if (checkNesting(doc)) return out;
  const top = kidsOf(html, doc)[0]; if (!top) return out;
  const nodes = [];
  const walk = (n, path) => { nodes.push([n, path]); kidsOf(html, n).forEach((k, i) => walk(k, path ? path + '.' + i : String(i))); };
  walk(top, '');
  const fps = nodes.map(([n]) => ownFp(html, n)), count = {}, seen = {};
  fps.forEach(f => { count[f] = (count[f] || 0) + 1; });
  nodes.forEach(([n, path], i) => { const f = fps[i], c = seen[f] = (seen[f] || 0) + 1; out[path] = count[f] > 1 ? f + '.' + fpHash(count[f] + '\0' + c + '\0' + html.slice(n.tagStart, n.closeEnd).replace(/\s+/g, ' ')) : f; });
  return out;
}
// The refusal for a component patch whose paths do not all match what the page loaded, or null.
function componentFpRefusal(p, html) {
  const paths = [...new Set([...(p.edits || []).map(e => e && e.path), ...(p.reverts || [])].filter(x => x !== '*').map(x => x == null ? '' : String(x)))];
  if (!paths.length) return null;
  if (!p.fps || typeof p.fps !== 'object') return `component '${p.component}': this page's Edit module sends component edits without the fingerprints this server checks them by; update mnfst and reload`;
  const now = readPathIds(html);
  for (const path of paths) {
    const fp = p.fps[path];
    if (typeof fp !== 'string') return `component '${p.component}' element ${path || 'root'} came without the fingerprint it loaded with; reload to continue`;
    if (now[path] !== fp) return `component '${p.component}' element ${path || 'root'} changed or moved since this page loaded; reload to continue`;
  }
  return null;
}
// Cached per file by content (the parse is the cost; the base is read on every page load)
const sourceIdCache = new Map();
function sourceIds(file, text) {
  let html = text; if (html == null) try { html = readFileSync(file, 'utf8'); } catch { return { ids: {}, cids: {} }; }
  const h = fpHash(html), hit = sourceIdCache.get(file);
  if (hit && hit.h === h) return hit.r;
  const r = readSourceIds(html);
  sourceIdCache.set(file, { h, r });
  return r;
}
function readSourceIds(html) {
  const ids = {}, cids = {}, inst = {};
  const doc = parseHTML(html);
  if (checkNesting(doc)) return { ids, cids, inst };
  for (const n of allElements(doc)) {
    if (n.implied) continue;
    const a = (scanTag(openOf(html, n)) || { attrs: [] }).attrs.find(x => /^x-edit(\.|$)/.test(x.lower));
    if (!a || !a.value) continue;
    for (const [k, m] of indexRegion(html, a.value, n).byKey) if (m.fp) { ids[k] = m.fp; if (m.cid) cids[k] = m.cid; }
    const by = instancesIn(html, n);
    if (Object.keys(by).length) inst[a.value] = by;
  }
  return { ids, cids, inst };
}
// A region's component instances by tag: the instance's fingerprint (opening tag and own
// text), or null where the tag has more than one.
const ownFp = (html, n) => { let s = openOf(html, n); for (const c of n.content) if (c.text != null) s += '\0' + c.text.replace(/\s+/g, ' ').trim(); return fpHash(s); };
function instancesIn(html, region) {
  const by = {};
  for (const n of allElements(region)) if (!n.implied && /^x-/.test(n.name)) by[n.name] = n.name in by ? null : ownFp(html, n);
  return by;
}
// The one instance of `tag` in region `key` of `html`, checked against the fingerprint it loaded with.
function findInstance(html, key, tag, fp) {
  const loc = locateEditEl(html, key);
  if (!loc) return { error: `x-edit="${key}" not found` };
  const all = allElements(loc).filter(n => !n.implied && n.name === tag);
  if (all.length !== 1) return { error: `x-edit="${key}" holds ${all.length ? all.length + ' <' + tag + '> instances' : 'no <' + tag + '> instance'}, so the instance this page edited cannot be identified; reload to continue` };
  if (typeof fp !== 'string') return { error: `<${tag}> in x-edit="${key}" came without the fingerprint it loaded with; reload to continue` };
  if (ownFp(html, all[0]) !== fp) return { error: `<${tag}> in x-edit="${key}" changed since this page loaded; reload to continue` };
  return { node: all[0] };
}
// A comment directly above an element (whitespace between, no blank line) titles it.
// A comment that opens its container titles the section, not the first child.
function leadOf(html, n, floor, first) {
  let lead = n.tagStart;
  for (;;) {
    const before = html.slice(floor, lead);
    const m = /<!--(?:(?!-->)[\s\S])*-->([ \t]*\r?\n?[ \t]*)$/.exec(before);
    if (!m || (m[1].match(/\n/g) || []).length > 1) return lead;
    if (first && !before.slice(0, m.index).trim()) return lead;
    lead = floor + m.index;
  }
}
// Element skeleton (tags only), for checking the written file parses as intended.
const skeletonOf = (html, n) => n.name + (n.name === 'template' ? '()' : '(' + kidsOf(html, n).map(k => skeletonOf(html, k)).join(',') + ')');
// Returns the first element whose range does not nest in its parent, or null.
function checkNesting(n) {
  let prev = n.innerStart;
  for (const k of n.children) {
    if (k.tagStart < prev || k.closeEnd > n.innerEnd || k.closeEnd < k.tagStart) return k;
    prev = k.closeEnd;
    const bad = checkNesting(k);
    if (bad) return bad;
  }
  return null;
}
// Where two skeletons first differ, as "<tag> ... (expected …, got …)".
function skeletonDiff(want, got) {
  let i = 0; while (i < want.length && want[i] === got[i]) i++;
  const ctx = (s) => s.slice(Math.max(0, i - 40), i + 40);
  return `expected …${ctx(want)}… got …${ctx(got || '')}…`;
}

// Rebuild every static area from the client's final trees, from the original files: one
// writer per file; an element moved between files is rendered by its own file's writer.
// All files render, then all are checked, then all are written (or none).
function writeStaticTrees(groups, manifest) {
  const writers = [], byRegion = new Map(), early = new Map();
  for (const [file, patches] of groups) {
    const w = staticWriter(file, patches, (name) => byRegion.get(name) || null, manifest || {});
    if (w.refusal) { patches.forEach(p => early.set(p, { region: p.region, status: 'error', reason: w.refusal })); continue; }
    writers.push(w); patches.forEach(p => byRegion.set(p.region, w));
  }
  const all = groups.flatMap(([, ps]) => ps), results = new Map(early);
  if (early.size) { all.forEach(p => { if (!results.has(p)) results.set(p, { region: p.region, status: 'skipped', reason: 'batch aborted: another patch failed; nothing was written' }); }); return results; }
  try {
    writers.forEach(w => w.render());
    writers.forEach(w => w.check());
  } catch (e) {
    if (!e.edit) throw e;
    if (!all.some(p => p.region === e.region)) e.region = null;
    all.forEach(p => results.set(p, e.region == null || p.region === e.region ? { region: p.region, status: 'error', reason: e.message, ...(e.region != null ? { failed: e.region } : {}) }
      : { region: p.region, status: 'skipped', reason: `not written: x-edit="${e.region}" failed; nothing was written` }));
    return results;
  }
  const texts = [];
  for (const w of writers) {
    const r = w.assemble();
    if (r.error) { all.forEach(p => results.set(p, { region: p.region, status: 'error', reason: r.error })); return results; }
    texts.push([w, r.next]);
  }
  for (const [w, next] of texts) if (next !== null) vwrite(w.file, next);
  writers.forEach(w => w.patches.forEach(p => results.set(p, { region: p.region, status: 'written', file: relKey(relative(root, w.file)) })));
  return results;
}
function staticWriter(file, patches, foreign, manifest) {
  const self = { file, patches };
  const refused = writeRefusal(file, 'html');
  if (refused) return { refusal: `refused: ${refused}` };
  const html = vread(file);
  const doc = parseHTML(html);
  // A failure names the area it is in, so the page can publish the others without it.
  let current = null;
  const regionOfKey = (k) => { const m = /^(?:~[a-z0-9]+~)?@([^@]*)@/.exec(String(k || '')); return m ? decodeURIComponent(m[1]) : current; };
  const fail = (msg, region) => { const e = new Error(msg); e.edit = true; e.region = region === undefined ? current : region; throw e; };
  const bad = checkNesting(doc);
  if (bad) return { refusal: `source does not nest cleanly at <${bad.name}> (offset ${bad.tagStart}); not editing it` };
  // A component's <x-name> host counts as what the component renders: its first root's tag, and every tag in it.
  const hosts = new Map();
  const hostOf = (tag) => {
    if (!/^x-/.test(tag)) return null;
    if (!hosts.has(tag)) {
      let info = null;
      const rel = resolveComponentFile(manifest, tag.slice(2));
      if (rel) { try { const f = resolveRel(rel), t = f && readFileSync(f, 'utf8'), d = t && parseHTML(t), top = d && kidsOf(t, d); if (top && top.length) info = { tag: top[0].name, tags: new Set(allElements(d).map(k => k.name)) }; } catch { } }
      hosts.set(tag, info);
    }
    return hosts.get(tag);
  };
  // Whether component `tag` includes `target`, directly or through other components.
  const reaches = (tag, target) => {
    const seen = new Set(), stack = [tag];
    while (stack.length) {
      const t = stack.pop();
      if (t === target) return true;
      if (seen.has(t)) continue; seen.add(t);
      const h = hostOf(t); if (h) h.tags.forEach(x => { if (/^x-/.test(x) && !seen.has(x)) stack.push(x); });
    }
    return false;
  };
  const ownComponent = /^components\//.test(relKey(relative(root, file))) || basename(file) !== 'index.html' ? 'x-' + basename(file, '.html') : null;
  const regions = new Map();
  const region = (name) => {
    if (!regions.has(name)) { const node = locateEditEl(html, name, doc); regions.set(name, node ? indexRegion(html, name, node) : null); }
    return regions.get(name);
  };
  const removed = new Set(patches.flatMap(p => p.removed || []));
  const placed = new Map(), rebuilt = new Set(), renderedUnder = new Map();
  // `kids` (the node's listed children) lets a container whose text changed (its children
  // reordered elsewhere) be found by path: its listed children must all sit in it.
  // A node the page sent with a fingerprint must still match it in the source.
  const resolve = (t) => {
    const { key: k, at, children: kids, fp } = t || {};
    const m = /^(?:~([a-z0-9]+)~)?@([^@]*)@([\s\S]*)$/.exec(String(k || ''));
    if (!m) fail(`not a source element: ${k}`);
    const reg = region(decodeURIComponent(m[2]));
    if (!reg) { const w = foreign(decodeURIComponent(m[2])); if (w && w !== self) return Object.assign(w.resolve(t), { w }); }
    if (!reg) fail(`x-edit="${decodeURIComponent(m[2])}" not found in ${basename(file)}`);
    let node = reg.byKey.get('@' + m[2] + '@' + m[3]);
    // The path is a fallback only when tag and text agree, i.e. just the ordinal differs.
    if (!node && at != null) {
      const p = reg.byPath.get(String(at));
      if (p && p.base === m[3].replace(/#\d+$/, '')) node = p;
      else if (p && p.name.toUpperCase() === m[3].split(':')[0] && Array.isArray(kids) && kids.some(c => !/^~/.test(c.key))
        && kids.every(c => { if (/^~/.test(c.key)) return true; try { return resolve(c).node.parent === p; } catch { return false; } })) node = p;
    }
    if (!node) fail(`element '${m[3]}' not found in x-edit="${reg.name}": it changed or was removed since this page loaded; reload to continue`);
    // Required on source elements; a copy names one only when its source has one.
    if (typeof fp !== 'string' && !m[1] && node !== reg.root) fail(`'${m[3]}' came without the fingerprint it loaded with; reload to continue`);
    if (typeof fp === 'string' && node !== reg.root && fp !== node.fp) {
      if (fp.includes('.') || String(node.fp).includes('.')) fail(`identical elements '${m[3].replace(/#\d+$/, '')}' were reordered or changed since this page loaded; reload to continue`);
      fail(`'${m[3]}' changed or moved since this page loaded; reload to continue`);
    }
    return { node, copy: !!m[1] };
  };
  const indentOf = (n) => { const nl = html.lastIndexOf('\n', n.tagStart); const pre = html.slice(nl + 1, n.tagStart); return /^[ \t]*$/.test(pre) ? pre : ''; };
  const EOL = html.includes('\r\n') ? '\r\n' : '\n';
  // The separator a gap ends with: its last line break and indent (no blank lines, no comments).
  const trailingWs = (s) => { const t = s.replace(/<!--[\s\S]*?-->/g, ''); return (/\r?\n[ \t]*$/.exec(t) || /[ \t]*$/.exec(t))[0]; };
  const fragSkeleton = (frag) => { const d = parseHTML(frag); return kidsOf(frag, d).map(k => skeletonOf(frag, k)).join(','); };
  // Returns [markup, skeleton].
  // `anc`: tag names of the node's final ancestors, nearest first (the node itself excluded).
  function renderAt(node, n, copy, inRebuilt, anc) {
    let open = node.implied ? `<${node.name}>` : openOf(html, node);
    const e = n.edits || {};
    let attrsEdited = false;
    for (const [prop, v] of Object.entries(e)) {
      if (prop === 'text') continue;
      const val = (prop === 'class' || prop === 'style') && (v === '' || v == null) ? null : v === false ? null : v === true ? '' : v;
      const why = attrRefusal(prop, val, node.name);
      if (why) fail(`${prop} on ${node.name}: ${why}`);
      const cur = ((scanTag(open) || { attrs: [] }).attrs.find(a => a.lower === String(prop).toLowerCase()) || {}).value;
      if (cur && /\$modify\(/.test(cur)) fail(`${prop} on ${node.name} is set by a component prop ($modify); edit it where the component is used`);
      open = setAttr(open, prop, val == null ? null : String(val));
      attrsEdited = true;
    }
    if (node.implied && !attrsEdited) open = '';
    if (node.void) return [node.implied && !attrsEdited ? html.slice(node.tagStart, node.closeEnd) : open, node.name + '()'];
    let inner, sk;
    if ('text' in e) {
      if (RAW_EDIT.has(node.name)) fail(`text edits are refused on <${node.name}>`);
      inner = sanitizeHTML(e.text); sk = fragSkeleton(inner);
      const chain = [node.name, ...(anc || [])];
      for (let p = node.parent; !anc && p && p.name; p = p.parent) chain.push(p.name);
      const nested = allElements(parseHTML(inner)).find(k => CONTENT_RULES.interactive.includes(k.name) && (chain.includes('a') || chain.includes('button') || ancestorsOf(k).some(t => CONTENT_RULES.interactive.includes(t))));
      if (nested) fail(`text in <${node.name}>: <${nested.name}> is interactive content and cannot go inside a link or button`);
    } else if (Array.isArray(n.children)) [inner, sk] = n.path && !copy
      ? renderPathInner(node, n.children, [node.name, ...(anc || [])])
      : rebuildInner(node, n.children, copy, [node.name, ...(anc || [])], n.base);
    else { inner = html.slice(node.innerStart, node.innerEnd); sk = kidsOf(html, node).map(k => skeletonOf(html, k)).join(','); }
    let close = html.slice(node.innerEnd, node.closeEnd);
    if ((node.implied && attrsEdited) || (node.impliedEnd && inRebuilt && !node.implied)) close = `</${node.name}>`;
    return [open + inner + close, node.name + '(' + (node.name === 'template' ? '' : sk) + ')'];
  }
  function renderNode(n, parentRebuilt, anc) {
    if (!n || typeof n !== 'object') fail('malformed tree');
    const { node, copy, w } = resolve(n);
    if (w) { const was = current; try { return w.renderNode(n, parentRebuilt, anc, regionOfKey(n.key)); } finally { current = was; } }
    return renderHere(n, parentRebuilt, anc, node, copy);
  }
  function renderHere(n, parentRebuilt, anc, node, copy) {
    if (copy && [...regions.values()].some(r => r && r.root === node)) fail(`an area cannot be copied: ${n.key}`);
    if (!copy) {
      if (placed.has(node)) fail(`'${n.key}' placed twice`);
      if (removed.has(node.key)) fail(`'${n.key}' is both placed and removed`);
      placed.set(node, Array.isArray(n.children) ? (n.path ? 'path' : 'rebuilt') : 'kept');
    }
    const [markup, sk] = renderAt(node, n, copy, parentRebuilt, anc);
    return [(copy ? '' : html.slice(node.lead ?? node.tagStart, node.tagStart)) + markup, sk];
  }
  // Source ancestors of a node (for content-model checks on what moves in).
  // Tag names in a node's final subtree: listed children as placed, otherwise its source
  // subtree (template contents included — an x-if can render them here); text edits by
  // what they parse to.
  function finalSubtree(n, out = new Set()) {
    const { node } = resolve(n);
    const add = (name) => { out.add(name); const h = hostOf(name); if (h) h.tags.forEach(t => out.add(t)); };
    add(node.name);
    if (n.edits && 'text' in n.edits) { const f = sanitizeHTML(n.edits.text); allElements(parseHTML(f)).forEach(k => out.add(k.name)); }
    else if (Array.isArray(n.children)) n.children.forEach(c => finalSubtree(c, out));
    else allElements(node).forEach(k => add(k.name));
    return out;
  }
  // A container listed only as a path to edits: its current children, in the source's
  // current order; listed ones render with their edits, the rest stay as written.
  function renderPathInner(node, listed, anc) {
    const kids = node.kids || kidsOf(html, node);
    const want = new Map();
    for (const c of listed) {
      const { node: k, copy } = resolve(c);
      if (copy || k.parent !== node) fail(`'${c.key}' is no longer in its <${node.name}> (the source changed since this page loaded); reload to continue`);
      want.set(k, c);
    }
    let out = '', prev = node.innerStart;
    const sk = [];
    for (const k of kids) {
      const c = want.get(k);
      if (!c) { sk.push(skeletonOf(html, k)); continue; }
      out += html.slice(prev, k.lead ?? k.tagStart);
      renderedUnder.set(k, node);
      const [m, s2] = renderNode(c, false, anc);
      out += m; sk.push(s2); prev = k.closeEnd;
    }
    return [out + html.slice(prev, node.innerEnd), sk.join(',')];
  }
  function rebuildInner(node, children, copy, anc, base) {
    if (!copy) rebuilt.add(node);
    const kids = node.kids || kidsOf(html, node);
    // A restructured container must still hold what the page loaded with.
    if (Array.isArray(base) && !copy) {
      const changed = () => fail(`<${node.name}> ${node.key ? `'${node.key}' ` : ''}changed since this page loaded; reload to continue`);
      const current = kids.filter(k => k.name !== 'template');
      if (base.length !== current.length) changed();
      base.forEach((b, i) => { let r; try { r = resolve(b); } catch (e) { if (/reordered or changed/.test(e.message)) throw e; changed(); } if (r.node !== current[i]) changed(); });
    }
    for (const c of children) {
      const { node: child } = resolve(c);
      if (child.parent === node && !/^~/.test(c.key)) continue;    // authored placement is left as written
      const sub = finalSubtree(c);
      const loop = ownComponent && [...sub].find(t => reaches(t, ownComponent));
      if (loop) fail(loop === ownComponent ? `<${ownComponent}> cannot go into its own component file` : `<${loop}> cannot go into ${basename(file)}: it includes <${ownComponent}>, which would then include itself`);
      const h = hostOf(child.name);
      const why = contentRefusal(h ? h.tag : child.name, node.name, anc, sub);
      if (why) fail(`<${child.name}> cannot go into <${node.name}>: ${why}`);
    }
    children.forEach(c => { const r = resolve(c); if (!r.copy) (r.w ? r.w.renderedUnder : renderedUnder).set(r.node, node); });
    const rendered = children.map(c => renderNode(c, true, anc));
    const sk = rendered.map(r => r[1]).join(',');
    const gaps = []; let prev = node.innerStart;
    for (const k of kids) { const start = k.lead ?? k.tagStart; gaps.push(html.slice(prev, start)); prev = k.closeEnd; }
    gaps.push(html.slice(prev, node.innerEnd));
    if (!kids.length) {
      if (!rendered.length) return [gaps[0], sk];
      const ind = indentOf(node);
      return [rendered.map(r => EOL + ind + '    ' + r[0]).join('') + EOL + ind, sk];
    }
    if (!rendered.length) return [trailingWs(gaps[kids.length]) || '', sk];
    const extra = trailingWs(kids.length > 1 ? gaps[kids.length - 1] : gaps[0]);
    let out = gaps[0];
    rendered.forEach((r, i) => { if (i > 0) out += i < kids.length ? gaps[i] : extra; out += r[0]; });
    return [out + gaps[kids.length], sk];
  }

  const out = [];
  self.resolve = resolve;
  self.renderedUnder = renderedUnder;
  // An element of this file placed by another file's tree.
  self.renderNode = (n, parentRebuilt, anc, region) => { current = region; const r = resolve(n); return renderHere(n, parentRebuilt, anc, r.node, r.copy); };
  self.render = () => {
    for (const p of patches) {
      current = p.region;
      const reg = region(p.region);
      if (!reg) fail(`x-edit="${p.region}" not found in ${basename(file)}`);
      const t = p.tree || {};
      if (!t.edits && !Array.isArray(t.children)) continue;
      placed.set(reg.root, Array.isArray(t.children) ? (t.path ? 'path' : 'rebuilt') : 'kept');
      const rootAnc = []; for (let a = reg.root.parent; a && a !== doc; a = a.parent) rootAnc.push(a.name);
      const [markup, sk] = renderAt(reg.root, t, false, false, rootAnc);
      out.push({ reg, text: markup, sk });
    }
  };
  self.check = () => {
    for (const r of rebuilt) for (const k of r.kids || []) if (!placed.has(k) && !removed.has(k.key)) fail(`'${k.key}' would be lost (not placed, not removed)`, regionOfKey(k.key));
    const roots = new Set([...regions.values()].filter(Boolean).map(r => r.root));
    // Every placed element's source ancestors must be rebuilt (or removed), up to its area.
    for (const [node] of placed) {
      if (roots.has(node) || renderedUnder.get(node) === node.parent) continue;   // in place: its parent is checked in turn
      for (let a = node.parent; a; a = a.parent) {
        // Its source parent must be rebuilt; higher up, a path (rendered from the tree) is fine too.
        const how = placed.get(a);
        if (how === 'rebuilt' || (how === 'path' && a !== node.parent)) { if (roots.has(a)) break; continue; }
        if (how) fail(`'${node.key}' would appear twice: its source container is kept as is`, regionOfKey(node.key));
        if (removed.has(a.key)) break;
        if (roots.has(a) || !a.parent || a.parent === doc) fail(`'${node.key}' moved, but its source area is not rebuilt`, regionOfKey(node.key));
      }
    }
    // A removal needs its container rebuilt (or an ancestor removed), or it stays in the file.
    for (const k of removed) {
      const m = /^@([^@]*)@/.exec(k); if (!m) fail(`not a source element: ${k}`, null);
      current = decodeURIComponent(m[1]);
      const reg = region(current); const node = reg && reg.byKey.get(k);
      if (!node) fail(`removed element '${k}' not found`);
      let ok = placed.get(node.parent) === 'rebuilt';
      for (let a = node.parent; !ok && a && !roots.has(a); a = a.parent) if (removed.has(a.key)) ok = true;
      if (!ok) fail(`'${k}' removed, but its container is kept as is`);
    }
  };
  // The written file must parse into exactly the structure that was rendered.
  self.assemble = () => {
    let next = html;
    out.slice().sort((a, b) => b.reg.root.tagStart - a.reg.root.tagStart).forEach(({ reg, text }) => { next = next.slice(0, reg.root.tagStart) + text + next.slice(reg.root.closeEnd); });
    if (next === html) return { next: null };
    const after = parseHTML(next);
    for (const { reg, sk } of out) {
      const node = locateEditEl(next, reg.name, after);
      const got = node && skeletonOf(next, node), want = sk;
      if (got !== want) return { error: `x-edit="${reg.name}" would not parse as rebuilt (${skeletonDiff(want, got)}); nothing written` };
    }
    return { next };
  };
  return self;
}
// Pages: the file the dev server serves for a URL path (a file, a directory's index.html,
// else the SPA fallback), as the request handler resolves it.
function servedFile(urlPath) {
  if (typeof urlPath !== 'string' || urlPath[0] !== '/') return null;
  const exact = safeResolve(urlPath);
  if (exact && isFile(exact)) return exact;
  const index = safeResolve(urlPath.replace(/\/$/, '') + '/index.html');
  if (index && isFile(index)) return index;
  const fallback = join(root, 'index.html');
  return spa && isFile(fallback) ? fallback : null;
}
// Prerendered output: the render output folder (compared as real paths, so a symlink or
// another letter case of it counts), or a page the renderer baked.
function inRenderOutput(file, manifest) {
  const pre = (manifest && (manifest.render || manifest.prerender)) || {};
  const out = resolve(root, typeof pre.output === 'string' ? pre.output : 'website');
  if (out === root) return false;
  const under = (f, o) => f === o || f.startsWith(o + sep);
  const realOut = realTarget(out), real = realTarget(file);
  return under(file, out) || (!!realOut && !!real && under(real, realOut));
}
// Pages other than index.html: HTML files that are not components or prerendered output.
const otherPages = (manifest) => Object.keys(baseHashes()).some(rel => /\.html$/i.test(rel) && rel !== 'index.html' && !isComponentRel(rel, manifest) && !inRenderOutput(join(root, rel), manifest));
function pageRefusal(file, manifest) {
  const why = writeRefusal(file, 'html');
  if (why) return why;
  if (!isFile(file)) return 'no such file';
  if (inRenderOutput(file, manifest)) return 'prerendered output';
  try { if (/<meta[^>]*\sname=["']manifest:prerendered["']/i.test(readFileSync(file, 'utf8'))) return 'a prerendered page'; } catch { return 'unreadable'; }
  return null;
}
// A file as the project names it: its real path's letter case and target, under the project root.
function canonical(file) {
  const real = realTarget(file); if (!real) return file;
  const r = relative(realRoot(), real);
  return outside(r) ? file : join(root, r);
}
// The project-relative page a URL path is served from, if it is a writable page.
function pageOf(urlPath, manifest) {
  const file = servedFile(urlPath);
  return file && !pageRefusal(file, manifest) ? relKey(relative(root, canonical(file))) : null;
}
// The page a static or instance patch writes: the file it names, checked; a patch that names
// none (an Edit module older than this server) writes index.html, unless its Referer is
// served from another file.
// Preview edits to text. The page sends the clicked element's tag and its text nodes before and
// after; the source element whose text runs match is found in the page or a component file,
// and only the runs that changed are rewritten.
const COMMENTS = /<!--[\s\S]*?(?:--!?>|$)/g;
function textRuns(s, n, out = []) {
  if (n.void || RAW_TEXT.has(n.name) || RCDATA.has(n.name) || n.name === 'svg') return out;
  const gap = (a, b) => {
    let at = a;
    for (const m of s.slice(a, b).matchAll(COMMENTS)) { if (a + m.index > at) out.push({ start: at, end: a + m.index }); at = a + m.index + m[0].length; }
    if (b > at) out.push({ start: at, end: b });
  };
  let at = n.innerStart;
  for (const k of n.children) { if (k.implied && k.name !== 'br') { textRuns(s, k, out); continue; } gap(at, k.tagStart); textRuns(s, k, out); at = k.closeEnd; }
  gap(at, n.innerEnd);
  return out;
}
const runKey = (texts) => texts.map(t => String(t).replace(/\s+/g, ' ')).join('\u0001');
const escText = (t, keepNbsp) => String(t).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/ /g, keepNbsp ? '&nbsp;' : ' ');
const BOUND_TEXT = /^(x-text|x-html|x-markdown)(\.|$)/;
function textEditFiles(page, manifest) {
  const files = [];
  const pf = servedFile(page);
  if (pf && !pageRefusal(pf, manifest)) files.push(canonical(pf));
  const rels = new Set([...(manifest.preloadedComponents || []), ...(manifest.components || [])].map(r => String(r).replace(/^\/+/, '')));
  try { for (const f of readdirSync(join(root, 'components'))) if (/\.html$/i.test(f)) rels.add('components/' + f); } catch { }
  for (const rel of rels) {
    if (/(^|\/)\.\.?(\/|$)/.test(rel)) continue;
    const f = resolveRel(rel);
    if (f && isFile(f) && !writeRefusal(f, 'html') && !files.includes(canonical(f))) files.push(canonical(f));
  }
  return files;
}
const strs = (a) => Array.isArray(a) && a.length && a.length < 500 && a.every(t => typeof t === 'string');
const lineAt = (text, index) => text.slice(0, index).split('\n').length;
const componentName = (rel, manifest) => isComponentRel(rel, manifest) ? basename(rel, '.html') : null;
function malformedText(p, needAfter) {
  if (!p || typeof p.page !== 'string' || typeof p.tag !== 'string' || !/^[a-z][a-z0-9-]*$/.test(p.tag) || !strs(p.before) || (needAfter && !strs(p.after))) return 'malformed edit';
  if (needAfter && p.before.length !== p.after.length) return 'Only text changes can be saved here, not formatting.';
  return null;
}
// Of several look-alikes, the one in the file the element was rendered from (its component, else the page).
function pickScoped(found, p) {
  if (typeof p.scope !== 'string' || !Number.isInteger(p.snth) || !Number.isInteger(p.scount)) return null;
  const page = servedFile(p.page), pf = page && canonical(page);
  const mine = found.filter(m => p.scope ? m.file !== pf && basename(m.file, '.html') === p.scope : m.file === pf);
  return mine.length && mine.length === p.scount && mine[p.snth] ? mine[p.snth] : null;
}
// New utilities go in a fixed order of kinds (layout, text, backgrounds, borders, effects) among the utilities already there; other classes and what's written stay put.
const CLASS_GROUPS = [
  /^(container|block|inline|inline-block|inline-flex|inline-grid|flex|grid|contents|flow-root|table(-.+)?|hidden|static|fixed|absolute|relative|sticky|isolate|isolation-auto|visible|invisible|collapse|col|row|center|(float|clear|box|overflow|overscroll|object|inset|flex|grow|shrink|basis|order|grid|col|row|gap|justify|items|content|self|place|w|h|min-w|min-h|max-w|max-h|size|aspect|columns)(-.+)?|-?(top|right|bottom|left|start|end|z|p[xytrblse]?|m[xytrblse]?|space-[xy])-.+)$/,
  /^((text|font|leading|tracking|line-clamp|decoration|underline-offset|whitespace|break|wrap|hyphens|align|list|indent|placeholder|caret)-.+|prose.*|selection.*|uppercase|lowercase|capitalize|normal-case|italic|not-italic|underline|overline|line-through|no-underline|truncate|antialiased|subpixel-antialiased)$/,
  /^(bg|from|via|to)-.+$/,
  /^(border|rounded|outline|ring|divide)(-.+)?$/,
  /^((shadow|inset-shadow|drop-shadow|blur|backdrop|transition|transform|perspective)(-.+)?|(opacity|brightness|contrast|grayscale|hue-rotate|invert|saturate|sepia|mix-blend|bg-blend|duration|ease|delay|animate|origin)-.+|-?(scale|rotate|translate|skew)-.+)$/
];
function classGroup(c) {
  let b = c.replace(/^!/, ''); for (let m; (m = b.match(/^(?:[^\[:]|\[[^\]]*\])+?:/)); ) b = b.slice(m[0].length);
  b = b.replace(/^!/, '').replace(/^-/, '').replace(/^inset-shadow/, 'shadow');
  const i = CLASS_GROUPS.findIndex(re => re.test(b)); return i < 0 ? CLASS_GROUPS.length : i;
}
function placeClasses(have, add) {
  const out = have.slice();
  const other = CLASS_GROUPS.length;
  for (const c of add) {
    const g = classGroup(c), known = out.map((x, i) => [classGroup(x), i]).filter(x => x[0] < other);
    if (g === other || !known.length) { out.push(c); continue; }
    const before = known.filter(x => x[0] <= g).pop(), after = known.find(x => x[0] > g);
    out.splice(before ? before[1] + 1 : after ? after[1] : out.length, 0, c);
  }
  return out;
}
// Of identical look-alikes, the one whose neighbours and parent show what the clicked element's do.
function nearKey(html, n) { return n ? n.name + ':' + textRuns(html, n).map(r => decodeEntities(html.slice(r.start, r.end))).join('').replace(/\s+/g, '').slice(0, 200) : ''; }
function byNeighbours(found, p) {
  const c = p.near; if (!c || typeof c !== 'object' || !['prev', 'next', 'parent'].every(k => typeof c[k] === 'string')) return null;
  const score = (m) => {
    if (!m.n) return -1;
    const sib = (m.n.parent ? m.n.parent.children : []).filter(k => !k.implied), i = sib.indexOf(m.n);
    return nearKey(m.html, sib[i - 1]) === c.prev && nearKey(m.html, sib[i + 1]) === c.next && !!m.n.parent && m.n.parent.name === c.parent ? 1 : 0;
  };
  // Both neighbours and the parent must agree, and they must say something: empty edges alone prove nothing.
  if (!c.prev && !c.next) return null;
  const top = found.filter(m => score(m));
  return top.length === 1 ? top[0] : null;
}
// Source elements in the page or a component file whose text runs match the clicked element's.
function structuralMatch(p, manifest) {
  const want = runKey(p.before), matches = [];
  for (const file of textEditFiles(p.page, manifest)) {
    const html = readFileSync(file, 'utf8');
    for (const n of allElements(htmlTree(file, html))) {
      if (n.implied || n.name !== p.tag) continue;
      if (hasAttrNamed(openOf(html, n), (a) => BOUND_TEXT.test(a))) continue;
      const runs = textRuns(html, n);
      if (runs.length !== p.before.length) continue;
      const texts = runs.map(r => decodeEntities(html.slice(r.start, r.end).replace(/\r\n?/g, '\n')));
      if (runKey(texts) === want) matches.push({ file, html, runs, n });
    }
  }
  if (!matches.length) return null;
  if (matches.length === 1) return { match: matches[0] };
  const scoped = pickScoped(matches, p); if (scoped) return { match: scoped };
  const oneFile = matches.every(x => x.file === matches[0].file);
  if (!oneFile || matches.length !== p.count || !Number.isInteger(p.nth) || !matches[p.nth]) { const near = byNeighbours(matches, p); if (near) return { match: near }; return { error: `This text appears ${matches.length} times in the source, so it can't be told apart. Ask your AI to make this change.` }; }
  return { match: matches[p.nth] };
}
// Elements whose content is code or raw text, never page copy.
const NOT_COPY = /^(script|style|title|textarea|noscript|template|iframe|object|xmp|noembed|noframes|plaintext|svg|math)$/i;
// Text an attribute shows from a local data source, translations included: replaced in the data file that holds it.
function dataTextFiles(manifest) {
  const out = new Set(), ok = (f) => { try { return statSync(f).size < 2e6; } catch { return false; } };
  const walk = (v) => { if (typeof v === 'string') { if (/^\.?\/?[\w./-]+\.(json|csv|ya?ml)$/i.test(v)) { const f = resolveRel(v); if (f && !SEARCH_SKIP.has(basename(f)) && isFile(f) && ok(f) && !inRenderOutput(f, manifest) && !writeRefusal(f, 'data')) out.add(f); } } else if (v && typeof v === 'object') Object.values(v).forEach(walk); };
  walk(manifest.data || {});
  return [...out];
}
function writeDataText(p, manifest) {
  if (p.before.length !== 1 || p.after.length !== 1) return { status: 'error', reason: 'malformed edit' };
  const oldT = p.before[0].trim(), newT = p.after[0].trim();
  if (!oldT || !newT) return { status: 'error', reason: 'Only existing text can be edited here.' };
  if (oldT === newT) return { status: 'noop' };
  const files = dataTextFiles(manifest), hits = searchHits(files, oldT, newT);
  if (!hits.length) return { status: 'error', reason: searchHits(files, oldT, oldT).length ? 'Those words can\'t be written in that data file as typed. Ask your AI to change it.' : 'This comes from data that isn\'t in a file here. Ask your AI to change it.' };
  if (hits.length > 1) return { status: 'error', reason: `This text appears ${hits.length} times (${whereList(hits)}), so it can't be told apart. Ask your AI to change it.` };
  const h = hits[0], rel = relKey(relative(root, h.file));
  if (h.code) return { status: 'error', reason: 'Those words can\'t be written in that data file as typed. Ask your AI to change it.' };
  if (!utf8Ok(h.file)) return { status: 'error', reason: NOT_UTF8 };
  commitFiles(new Map([[h.file, h.text.slice(0, h.index) + h.to + h.text.slice(h.index + h.len)]]));
  return { status: 'written', file: rel, files: [rel] };
}
// A run's new source: unchanged ends keep their entities, and line endings follow the file.
function patchRun(src, before, after, crlf) {
  const esc = (t) => { const e = escText(t, /&nbsp;|\u00a0/.test(src)); return crlf ? e.replace(/\r?\n/g, '\r\n') : e; };
  const toks = src.match(/&(?:#\d+|#x[\da-f]+|[a-z][a-z\d]*);|\r\n|[\s\S]/giu) || [];
  const dec = toks.map(t => t === '\r\n' ? '\n' : t.length > 1 && t[0] === '&' ? decodeEntities(t) : t);
  if (dec.join('') !== before) return esc(after);
  let i = 0, a = 0, j = toks.length, b = after.length;
  while (i < j && after.startsWith(dec[i], a)) a += dec[i++].length;
  while (j > i && b - dec[j - 1].length >= a && after.endsWith(dec[j - 1], b)) b -= dec[--j].length;
  const keep = (list) => list.map(t => t === '&' ? '&amp;' : t).join('');
  return keep(toks.slice(0, i)) + esc(after.slice(a, b)) + keep(toks.slice(j));
}
const NOT_UTF8 = 'This file uses an older text encoding, so saving here could damage its accented letters. Ask your AI to convert it to UTF-8.';
const utf8Ok = (file) => { try { const b = readFileSync(file); return Buffer.from(b.toString('utf8')).equals(b); } catch { return true; } };
const IN_CODE = 'This text is set in code, so it can\'t be changed here. Ask your AI to change it.';
function writeTextEdit(p, manifest) {
  const bad = malformedText(p, true); if (bad) return { status: 'error', reason: bad };
  if (p.data === true) return writeDataText(p, manifest);
  if (NOT_COPY.test(String(p.tag))) return { status: 'error', reason: 'This can\'t be changed here. Ask your AI to change it.' };
  const found = structuralMatch(p, manifest);
  if (!found) return writeTextSearch(p, manifest);
  if (found.error) return { status: 'error', reason: found.error };
  const m = found.match;
  let out = m.html, first = -1;
  for (let i = m.runs.length - 1; i >= 0; i--) {
    if (p.after[i] === p.before[i]) continue;
    first = i;
    const r = m.runs[i], src = out.slice(r.start, r.end);
    out = out.slice(0, r.start) + patchRun(src, p.before[i], p.after[i], /\r\n/.test(m.html)) + out.slice(r.end);
  }
  const rel = relKey(relative(root, m.file));
  if (out === m.html) return { status: 'noop', file: rel };
  if (!utf8Ok(m.file)) return { status: 'error', reason: NOT_UTF8 };
  const snap = snapshot(new Map([[m.file, out]]));
  commitFiles(new Map([[m.file, out]]));
  return { status: 'written', file: rel, snap, line: lineAt(m.html, m.runs[first].start), component: componentName(rel, manifest), hash: createHash('sha1').update(out).digest('hex') };
}
// Fallback for text rendered from markdown, data or translation files: each changed text node
// is found by its exact text across the project's text files, in that file type's escaping,
// and must occur exactly once.
const SEARCH_EXT = new Set(['.md', '.html', '.json', '.csv', '.yaml', '.yml']);
const SEARCH_SKIP = new Set(['package.json', 'package-lock.json', 'manifest.json']);
function textSearchFiles(manifest) {
  return Object.keys(baseHashes()).filter(rel => SEARCH_EXT.has(extname(rel).toLowerCase()) && !SEARCH_SKIP.has(basename(rel)) && !/\.min\./.test(rel))
    .map(rel => join(root, rel)).filter(f => { try { return statSync(f).size < 2e6 && !inRenderOutput(f, manifest) && !writeRefusal(f, 'any'); } catch { return false; } });
}
const flexible = (t) => new RegExp(escapeReg(t).replace(/\s+/g, '\\s+'), 'g');
// Parsed HTML, kept while the file's text is unchanged.
const treeCache = new Map();
function htmlTree(file, html) {
  const c = treeCache.get(file); if (c && c.html === html) return c.tree;
  if (treeCache.size > 300) treeCache.clear();
  const tree = parseHTML(html); treeCache.set(file, { html, tree });
  return tree;
}
const WORD_CHAR = /[\p{L}\p{N}]/u;
const escapeLetter = (text, i) => { let n = 0; while (text[i - 1 - n] === '\\') n++; return n % 2 === 1; };
const wordCut = (text, a, b, esc) => (a > 0 && WORD_CHAR.test(text[a]) && WORD_CHAR.test(text[a - 1]) && !(esc && escapeLetter(text, a - 1))) || (b < text.length && WORD_CHAR.test(text[b - 1]) && WORD_CHAR.test(text[b]));
// A hit must be a whole value, or whole words of a value holding markup.
const RICH = /[<*_`\[#\n]|\\n/;
const partOk = (text, a, b, va, vb, esc) => a >= va && b <= vb && ((!text.slice(va, a).trim() && !text.slice(b, vb).trim()) || (RICH.test(text.slice(va, vb)) && !wordCut(text, a, b, esc)));
const yamlPlain = (s) => !!s && s === s.trim() && !/[\n\r\t]|: | #|:$|^[-?:](\s|$)|^[,\[\]{}#&*!|>'"%@`]/.test(s)
  && !/^(true|false|yes|no|on|off|null|~|[-+]?(\d[\d_]*)?\.?\d+(e[-+]?\d+)?|0x[\da-f]+|0o[0-7]+|[-+]?\.(inf|nan))$/i.test(s);
// exact: a number only when it reads back as written.
const yamlKind = (s, exact) => yamlPlain(s) ? 'text' : /^(true|True|TRUE|false|False|FALSE)$/.test(s) ? 'flag' : /^(null|~)$/i.test(s) ? 'null'
  : (exact ? Number.isFinite(Number(s)) && String(Number(s)) === s : /^([-+]?(\d[\d_]*)?\.?\d+(e[-+]?\d+)?|0x[\da-f]+|0o[0-7]+)$/i.test(s)) ? 'number' : 'other';
const jsonEnc = (t) => JSON.stringify(t).slice(1, -1);
function csvCells(text) {
  const out = []; let i = 0, row = 0;
  while (i < text.length) {
    let s = i, e; const from = i;
    if (text[i] === '"') {
      i++; s = i;
      while (i < text.length && (text[i] !== '"' || text[i + 1] === '"')) i += text[i] === '"' ? 2 : 1;
      e = i;
      while (i < text.length && !/[,\r\n]/.test(text[i])) i++;
    } else { while (i < text.length && !/[,\r\n]/.test(text[i])) i++; e = i; }
    out.push({ s, e, row, from, to: i });
    if (text[i] === ',') { if (++i === text.length) out.push({ s: i, e: i, row, from: i, to: i }); } else { if (text[i] === '\r' && text[i + 1] === '\n') i++; i++; row++; }
  }
  return out;
}
// Where a YAML hit sits: null for no value there, false for one that can't take the new text.
function yamlPlace(text, a, b, styles, oldT, newT, from = 0) {
  const same = newT === oldT, raw = { index: a, len: b - a, to: same ? text.slice(a, b) : newT };
  const added = (re) => re.test(newT) && !re.test(oldT);
  const loose = () => same || (styles.includes('plain') && yamlPlain(newT) && !added(/["'\\]/)) ? raw : false;
  const ls = text.lastIndexOf('\n', a - 1) + 1; let le = text.indexOf('\n', ls); if (le < 0) le = text.length;
  if (b > le) return wordCut(text, a, b) ? null : loose();
  if (text[le - 1] === '\r') le--;
  const line = text.slice(ls, le), ind = line.match(/^ */)[0].length;
  if (/^\s*#/.test(line)) return null;
  for (let p = ls, cur = ind; p > from && cur > 0;) {
    const ps = text.lastIndexOf('\n', p - 2) + 1, pl = text.slice(ps, p - 1).replace(/\r$/, ''); p = ps;
    if (!pl.trim()) continue;
    const pi = pl.match(/^ */)[0].length; if (pi >= cur) continue;
    if (/(^|[:\-]\s+)[|>][+-]?\d*[+-]?\s*(#.*)?$/.test(pl.trim())) return wordCut(text, a, b) ? null : added(/[\r\n]/) ? false : styles.includes('plain') ? raw : null;
    cur = pi;
  }
  const km = line.match(/^(\s*(?:-\s+)*)(?:(?:"(?:[^"\\]|\\.)*"|'(?:[^']|'')*'|[^\s"'#\[{][^#]*?)\s*:(?:\s+|$))?/);
  const vs = ls + km[0].length, value = text.slice(vs, le);
  if (a < vs) return null;
  if (value[0] === '"') {
    const m = value.match(/^"((?:[^"\\]|\\.)*)"/);
    if (!m) return loose();
    if (!styles.includes('dq') || !partOk(text, a, b, vs + 1, vs + 1 + m[1].length, true)) return null;
    return same ? raw : { index: a, len: b - a, to: jsonEnc(newT) };
  }
  if (value[0] === "'") {
    const m = value.match(/^'((?:[^']|'')*)'/);
    if (!m) return loose();
    if (!styles.includes('sq') || !partOk(text, a, b, vs + 1, vs + 1 + m[1].length)) return null;
    return same ? raw : added(/[\r\n]/) ? false : { index: a, len: b - a, to: newT.replace(/'/g, "''") };
  }
  if (!styles.includes('plain')) return null;
  if (/^[|>]/.test(value)) return null;
  if (/^[&*!]/.test(value)) return same ? raw : false;
  if (/^[\[{]/.test(value)) return wordCut(text, a, b) ? null : same || (yamlPlain(newT) && !added(/[,\[\]{}"'\\]/)) ? raw : false;
  const cm = value.search(/\s+#/), ve = vs + (cm < 0 ? value.trimEnd().length : cm);
  if (!partOk(text, a, b, vs, ve)) return null;
  // A scalar wrapped over several lines.
  const next = (text.slice(le).match(/^(?:\r?\n[ \t]*)*\r?\n( *)\S/) || [])[1];
  if (!km[0].trim() || (next != null && next.length > km[1].length)) return loose();
  const whole = text.slice(vs, a) + newT + text.slice(b, ve);
  const kind = yamlKind(whole, true);
  if (same || kind === 'text' || (kind !== 'other' && kind === yamlKind(text.slice(vs, ve)))) return raw;
  return { index: vs, len: ve - vs, to: JSON.stringify(whole) };
}
const mdEsc = (oldT, newT) => newT.replace(/([*_`\\[\]<])/g, (m, c) => oldT.includes(c) ? c : '\\' + c);
function mdPlace(text, a, b, styles, oldT, newT) {
  const fm = text.match(/^\uFEFF?---[ \t]*\r?\n(?:[\s\S]*?\r?\n)?(?:---|\.\.\.)[ \t]*(?:\r?\n|$)/), body = fm ? fm[0].length : 0;
  if (a < body) return b > body ? null : yamlPlace(text, a, b, styles, oldT, newT, text.indexOf('\n') + 1);
  if (!styles.includes('plain') || wordCut(text, a, b)) return null;
  const raw = { index: a, len: b - a, to: newT };
  let fence = null;
  for (const l of text.slice(body, a).split('\n').slice(0, -1)) {
    const m = l.match(/^ {0,3}(`{3,}|~{3,})(.*)$/); if (!m) continue;
    if (!fence) fence = m[1]; else if (m[1][0] === fence[0] && m[1].length >= fence.length && !m[2].trim()) fence = null;
  }
  if (fence) return raw;
  const ls = text.lastIndexOf('\n', a - 1) + 1;
  if ((text.slice(ls, a).match(/`+/g) || []).length % 2) return newT.includes('`') && !oldT.includes('`') ? false : raw;
  const lead = /^(#{1,6}\s|[-+>]\s|\d+[.)]\s)/, to = text.slice(ls, a).trim() || lead.test(oldT) ? mdEsc(oldT, newT) : mdEsc(oldT, newT).replace(/^(#|[-+>](?=\s))/, '\\$1').replace(/^(\d+)(?=[.)]\s)/, '$1\\');
  const up = text.lastIndexOf('\n\n', a), down = text.indexOf('\n\n', b), block = text.slice(up < 0 ? 0 : up, down < 0 ? text.length : down).replace(/\r/g, '');
  const table = /^\s*\|/.test(text.slice(ls, a)) || block.split('\n').some(l => l.includes('|') && /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/.test(l));
  return { index: a, len: b - a, to: table ? to.replace(/\|/g, '\\|') : to };
}
// Forms the text can take in a file; each hit is then placed by what surrounds it.
function textForms(ext, oldT, newT) {
  const unsafe = (re) => re.test(newT) && !re.test(oldT);
  if (ext === '.json') return [{ re: new RegExp(escapeReg(jsonEnc(oldT)), 'g'), to: jsonEnc(newT) }];
  if (ext === '.csv') { if (unsafe(/[,"\r\n]/)) return []; const enc = (t) => t.replace(/"/g, '""'); return [{ re: new RegExp(escapeReg(enc(oldT)), 'g'), to: enc(newT) }]; }
  if (ext === '.html') { const forms = [{ re: flexible(escText(oldT)), to: escText(newT) }]; if (escText(oldT) !== oldT) forms.push({ re: flexible(oldT), to: escText(newT) }); return forms; }
  const forms = [];
  for (const [style, t] of [['plain', oldT], ['dq', jsonEnc(oldT)], ['sq', oldT.replace(/'/g, "''")]]) {
    const had = forms.find(f => f.t === t);
    if (had) had.styles.push(style); else forms.push({ re: flexible(t), t, styles: [style] });
  }
  return forms;
}
function hitPlacer(file, ext, text, oldT, newT) {
  if (ext === '.json') {
    const strs = [...text.matchAll(/"(?:[^"\\]|\\.)*"/g)].map(m => ({ s: m.index + 1, e: m.index + m[0].length - 1 }));
    return (a, b, f) => { const v = strs.find(x => a >= x.s && b <= x.e); return v && !/^\s*:/.test(text.slice(v.e + 1, v.e + 40)) && partOk(text, a, b, v.s, v.e, true) ? { index: a, len: b - a, to: f.to } : null; };
  }
  if (ext === '.csv') {
    const cells = csvCells(text);
    return (a, b, f) => { const c = cells.find(x => a >= x.s && b <= x.e); return c && c.row > 0 && partOk(text, a, b, c.s, c.e) ? { index: a, len: b - a, to: f.to } : null; };
  }
  if (ext === '.html') {
    const tree = htmlTree(file, text), els = allElements(tree).filter(n => !n.implied), runs = textRuns(text, tree);
    // Text inside x-text/x-html elements is a placeholder the page replaces.
    const bound = els.filter(n => hasAttrNamed(openOf(text, n), (x) => BOUND_TEXT.test(x))), code = els.filter(n => NOT_COPY.test(n.name));
    const inside = (list, a) => list.some(n => a >= n.innerStart && a < n.innerEnd);
    return (a, b, f) => {
      if (inside(bound, a)) return null;
      if (inside(code, a) || !runs.some(r => a >= r.start && b <= r.end)) return false;
      return wordCut(text, a, b) ? null : { index: a, len: b - a, to: f.to };
    };
  }
  if (ext === '.md') return (a, b, f) => mdPlace(text, a, b, f.styles, oldT, newT);
  return (a, b, f) => yamlPlace(text, a, b, f.styles, oldT, newT);
}
// Each hit: where it is and what to write there; code marks one in an attribute, script or comment.
function searchHits(files, oldT, newT, edits) {
  const hits = [];
  for (const file of files) {
    const text = (edits && edits.get(file)) ?? readFileSync(file, 'utf8'), ext = extname(file).toLowerCase();
    let place = null;
    for (const f of textForms(ext, oldT, newT)) for (const m of text.matchAll(f.re)) {
      place = place || hitPlacer(file, ext, text, oldT, newT);
      const at = place(m.index, m.index + m[0].length, f);
      if (at === false) hits.push({ file, text, index: m.index, len: m[0].length, code: true });
      else if (at && !hits.some(h => h.file === file && h.index < at.index + at.len && at.index < h.index + h.len)) hits.push({ file, text, ...at });
    }
  }
  return hits;
}
const whereList = (hits) => { const where = [...new Set(hits.map(h => relKey(relative(root, h.file))))]; return where.slice(0, 3).join(', ') + (where.length > 3 ? ', …' : ''); };
const NOT_FOUND = 'This text wasn\'t found in the project\'s files, or the new text can\'t be written in that file type. Ask your AI to change it.';
function writeTextSearch(p, manifest) {
  const files = textSearchFiles(manifest), edits = new Map();
  let firstHit = null;
  for (let i = 0; i < p.before.length; i++) {
    if (p.after[i] === p.before[i]) continue;
    const oldT = p.before[i].trim().replace(/ /g, ' '), newT = p.after[i].trim().replace(/ /g, ' ');
    if (!oldT) return { status: 'error', reason: 'Only existing text can be edited here.' };
    const hits = searchHits(files, oldT, newT, edits);
    if (!hits.length) return { status: 'error', reason: NOT_FOUND };
    if (hits.length > 1) return { status: 'error', reason: `This text appears ${hits.length} times (${whereList(hits)}), so it can't be told apart. Ask your AI to change it.` };
    const h = hits[0];
    if (h.code) return { status: 'error', reason: IN_CODE };
    if (!edits.has(h.file) && !utf8Ok(h.file)) return { status: 'error', reason: NOT_UTF8 };
    if (!firstHit) firstHit = h;
    edits.set(h.file, h.text.slice(0, h.index) + h.to + h.text.slice(h.index + h.len));
  }
  if (!edits.size) return { status: 'noop' };
  const snap = snapshot(edits);
  commitFiles(edits);
  const rel = relKey(relative(root, firstHit.file));
  return { status: 'written', file: rel, snap, files: [...edits.keys()].map(f => relKey(relative(root, f))), line: lineAt(firstHit.text, firstHit.index), component: componentName(rel, manifest), hash: createHash('sha1').update(edits.get(firstHit.file)).digest('hex') };
}
// Where the clicked text would save, before anything is typed: its files, or why it can't.
function locateText(p, manifest) {
  const bad = malformedText(p, false); if (bad) return { status: 'error', reason: bad };
  const found = structuralMatch(p, manifest);
  if (found && found.error) return { status: 'error', reason: found.error };
  if (found) { const rel = relKey(relative(root, found.match.file)), r = found.match.runs.find(x => found.match.html.slice(x.start, x.end).trim()) || found.match.runs[0]; return { status: 'ok', files: [rel], line: lineAt(found.match.html, r ? r.start : 0) }; }
  const files = textSearchFiles(manifest), out = [];
  let line = null, any = false, dup = null;
  // The run holding the caret, if it's found on its own.
  if (Number.isInteger(p.run) && typeof p.before[p.run] === 'string' && p.before[p.run].trim()) {
    const t = p.before[p.run].trim().replace(/\u00a0/g, ' '), hits = searchHits(files, t, t);
    if (hits.length === 1 && !hits[0].code) return { status: 'ok', files: [relKey(relative(root, hits[0].file))], line: lineAt(hits[0].text, hits[0].index) };
  }
  for (const t of p.before) {
    const oldT = t.trim().replace(/ /g, ' ');
    if (!oldT) continue;
    const hits = searchHits(files, oldT, oldT);
    if (hits.length) any = true;
    if (hits.length > 1) { dup = dup || hits; continue; }
    if (hits.length === 1 && !hits[0].code) { const rel = relKey(relative(root, hits[0].file)); if (!out.includes(rel)) out.push(rel); if (line == null) line = lineAt(hits[0].text, hits[0].index); }
  }
  if (!any) return { status: 'error', reason: NOT_FOUND };
  if (!out.length) return { status: 'error', reason: !dup ? IN_CODE : `This text appears ${dup.length} times (${whereList(dup)}), so it can't be told apart. Ask your AI to change it.` };
  return { status: 'ok', files: out, line };
}
// Preview edits to attributes. The page sends the element's tag, its attributes and text as
// shown, and which of the identical elements it is; the source element whose written
// attributes all agree is found in the page or a component file.
const DIRECTIVE = (a) => a.startsWith(':') || a.startsWith('@') || a.startsWith('x-') || a.startsWith('v-');
const boundAttr = (open, name) => hasAttrNamed(open, (a) => a === ':' + name || a === 'x-bind:' + name);
function malformedAttr(p, needSet) {
  if (!p || typeof p.page !== 'string' || typeof p.tag !== 'string' || !/^[a-z][a-z0-9-]*$/.test(p.tag)) return 'malformed edit';
  if (!p.match || typeof p.match !== 'object' || Object.keys(p.match).length > 200 || !Object.values(p.match).every(v => typeof v === 'string')) return 'malformed edit';
  if (p.before != null && !Array.isArray(p.before)) return 'malformed edit';
  if (p.classes != null) {
    const c = p.classes, ok = (a) => Array.isArray(a) && a.length < 50 && a.every(t => typeof t === 'string' && /^[^\s"'<>`]{1,120}$/.test(t));
    if (typeof c !== 'object' || !ok(c.add || []) || !ok(c.remove || [])) return 'malformed edit';
  }
  if (needSet) {
    if ((!p.set || typeof p.set !== 'object' || !Object.keys(p.set).length) && !p.classes) return 'malformed edit';
    for (const [n, v] of Object.entries(p.set || {})) {
      if (v != null && typeof v !== 'string') return 'malformed edit';
      const why = attrRefusal(n, v, p.tag, true);
      if (why) return `The ${n} attribute can't be set here (${why}).`;
    }
  }
  return null;
}
// Directives Manifest swaps for others as the page starts: tabs become a click and a show condition.
function rewritten(name, v, tag, match) {
  const re = (x) => String(x).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), prop = '^tab(_[A-Za-z0-9_$]+)?';
  if (name === 'x-tab') return !!v && new RegExp(prop + ' = \'' + re(v) + '\'$').test(match['x-on:click'] || '');
  if (name === 'x-tabpanel') {
    // The panel's id, else its first class; a value names the group.
    const of = (n) => { const a = tag.attrs.find(x => x.lower === n); return a && a.value; };
    const id = of('id') || String(of('class') || '').trim().split(/\s+/)[0], group = v ? '_' + v.replace(/[^a-zA-Z0-9_$]/g, '_') : '';
    return !!id && new RegExp('^tab' + re(group) + ' === \'' + re(id) + '\'$').test(match['x-show'] || '');
  }
  return false;
}
function attrsAgree(open, match, loose) {
  const t = scanTag(open); if (!t) return false;
  if (Object.keys(match).some(k => k !== k.toLowerCase())) match = Object.fromEntries(Object.entries(match).map(([k, v]) => [k.toLowerCase(), v]));
  for (const a of t.attrs) {
    const v = a.value == null ? '' : decodeEntities(a.value, true), shown = match[a.lower];
    // Directives stay on the rendered element, so they must be there too (x-cloak is removed).
    if (DIRECTIVE(a.lower)) { if (a.lower !== 'x-cloak' && shown !== v && !(shown == null && rewritten(a.lower, v, t, match))) return false; continue; }
    if (a.lower === 'class') {
      if (loose) continue;
      const have = new Set(String(shown || '').split(/\s+/));
      if (!v.split(/\s+/).filter(Boolean).every(c => have.has(c))) return false;
    } else if (shown !== v && !moduleRewrote(a.lower, v, shown, t)) return false;
  }
  return true;
}
// Attributes a module changes once it runs: the date picker's field type, the combobox's placeholder and name.
function moduleRewrote(name, v, shown, t) {
  const has = (re) => t.attrs.some(a => re.test(a.lower));
  if (name === 'type' && shown === 'text' && /^(date|time|datetime-local)$/i.test(v)) return has(/^x-date(\.|$)/);
  if ((name === 'placeholder' || name === 'name') && shown == null) return has(/^x-combobox(\.|$)/);
  return false;
}
const wordsKey = (texts) => texts.join(' ').replace(/\s+/g, ' ').trim();
// No directives, bindings, components or script-filled parts anywhere inside: what's written is what shows.
function plainTree(html, n) {
  if (n.implied || /-/.test(n.name) || /^(template|slot|script|style|textarea|noscript|svg|math|iframe|object)$/.test(n.name)) return false;
  const t = scanTag(openOf(html, n)); if (!t || t.attrs.some(a => /^(x-|:|@)/.test(a.lower))) return false;
  return n.children.every(k => plainTree(html, k));
}
// The words an element writes that show as written: none that a directive, component or template fills in.
const KEEPS_TEXT = (a) => a.startsWith('@') || a.startsWith('x-on:') || /^(x-route|x-data|x-show|x-cloak|x-ref|x-init|x-transition)([.:]|$)/.test(a) || /^(:|x-bind:)(class|style|id|href|src|alt|title)$/.test(a);
function writtenWords(html, n) {
  const filled = allElements(n).filter(k => !k.implied && (/-/.test(k.name) || /^(template|slot|noscript|iframe|object|math)$/.test(k.name) || hasAttrNamed(openOf(html, k), a => DIRECTIVE(a) && !KEEPS_TEXT(a))));
  return textRuns(html, n).filter(r => !filled.some(k => r.start >= k.tagStart && r.end <= k.closeEnd))
    .map(r => decodeEntities(html.slice(r.start, r.end)).replace(/\s+/g, ' ').trim()).filter(Boolean);
}
function findElement(p, manifest) {
  const pass = (loose) => {
    const out = [];
    for (const file of textEditFiles(p.page, manifest)) {
      const html = readFileSync(file, 'utf8');
      for (const n of allElements(parseHTML(html))) {
        if (n.implied || n.name !== p.tag || isPluginNode(html, n)) continue;
        const open = openOf(html, n);
        if (attrsAgree(open, p.match, loose)) out.push({ file, html, n, open });
      }
    }
    return out;
  };
  let found = pass(false);
  if (!found.length) found = pass(true);
  // Plain written markup shows exactly its own words, so a look-alike showing others (a wrapper a script made) isn't it.
  if (Array.isArray(p.before) && (!p.before.length || strs(p.before))) {
    const shown = wordsKey(p.before);
    found = found.filter(m => !plainTree(m.html, m.n) || wordsKey(textRuns(m.html, m.n).map(r => decodeEntities(m.html.slice(r.start, r.end)))) === shown);
  }
  // Prefer the elements that write the most of what's shown (others agree only by having less).
  const score = (m) => scanTag(m.open).attrs.filter(a => a.lower !== 'x-cloak' && a.lower in p.match).length;
  const best = Math.max(...found.map(score));
  found = found.filter(m => score(m) === best);
  if (found.length > 1 && Array.isArray(p.before) && strs(p.before)) {
    const want = runKey(p.before);
    const same = found.filter(m => runKey(textRuns(m.html, m.n).map(r => decodeEntities(m.html.slice(r.start, r.end).replace(/\r\n?/g, '\n')))) === want);
    if (same.length) found = same;
  }
  // Of look-alikes partly filled in by logic, the only one whose written words all show, in order.
  if (found.length > 1 && Array.isArray(p.before) && strs(p.before)) {
    const shown = wordsKey(p.before);
    const fits = found.filter(m => { let at = 0; return writtenWords(m.html, m.n).every(w => { const i = shown.indexOf(w, at); at = i + w.length; return i >= 0; }); });
    if (fits.length === 1 && writtenWords(fits[0].html, fits[0].n).length) found = fits;
  }
  if (!found.length) return null;
  if (found.length === 1) return { match: found[0] };
  const scoped = pickScoped(found, p); if (scoped) return { match: scoped };
  if (found.every(m => m.file === found[0].file) && found.length === p.count && Number.isInteger(p.nth) && found[p.nth]) return { match: found[p.nth] };
  const near = byNeighbours(found, p); if (near) return { match: near };
  return { error: `This element appears ${found.length} times in the source, so it can't be told apart. Ask your AI to make this change.` };
}
// Forms an attribute value takes in a file, for values filled in from markdown or data.
function valueForms(ext, oldV, newV) {
  const unsafe = (re) => re.test(newV) && !re.test(oldV);
  if (ext === '.md') return unsafe(/[\n\[\]()<>]/) ? [] : [{ re: new RegExp(escapeReg(oldV), 'g'), to: newV }];
  if (ext === '.html') return [{ re: new RegExp(escapeReg(escAttr(oldV)), 'g'), to: escAttr(newV) }];
  return textForms(ext, oldV, newV);
}
// The hit is a whole value where it's written, not part of a longer one.
function wholeValue(ext, text, from, to) {
  const a = text[from - 1] || '\n', b = text[to] || '\n';
  if (ext === '.json') return a === '"' && b === '"';
  if (ext === '.csv') return /[,"\n]/.test(a) && /[,"\r\n]/.test(b);
  if (ext === '.html') { if (/["']/.test(a)) return a === b; return />\s*$/.test(text.slice(Math.max(0, from - 200), from)) && /^\s*</.test(text.slice(to, to + 200)); }
  if (ext === '.md') return !/[\p{L}\p{N}]/u.test(a) && !/[\p{L}\p{N}]/u.test(b);
  if (/["']/.test(a)) return a === b;
  return /(^|[:-][ \t]+)$/.test(text.slice(text.lastIndexOf('\n', from - 1) + 1, from).trimStart()) && /^[ \t]*\r?(\n|$)/.test(text.slice(to, to + 200));
}
function writeAttrSearch(p, manifest) {
  if (p.classes) return { status: 'error', reason: 'Styles can\'t be changed on content from markdown or data. Ask your AI to change it.' };
  const files = textSearchFiles(manifest), edits = new Map();
  let first = null;
  for (const [name, v] of Object.entries(p.set)) {
    const oldV = p.match[name];
    if (oldV === v) continue;
    if (v == null || oldV == null || oldV.trim().length < 3) return { status: 'error', reason: 'This element isn\'t written in the page\'s files, so it can\'t be changed here. Ask your AI to change it.' };
    const hits = [];
    for (const file of files) {
      const text = edits.get(file) ?? readFileSync(file, 'utf8');
      const ext = extname(file).toLowerCase();
      for (const f of valueForms(ext, oldV, v)) for (const m of text.matchAll(f.re)) {
        const a = m.index, b = a + m[0].length;
        if (!wholeValue(ext, text, a, b)) continue;
        const at = f.styles ? yamlPlace(text, a, b, f.styles, oldV, v) : { index: a, len: b - a, to: f.to };
        if (at && !hits.some(h => h.file === file && h.index < at.index + at.len && at.index < h.index + h.len)) hits.push({ file, text, ...at });
      }
    }
    if (!hits.length) return { status: 'error', reason: 'This value wasn\'t found in the project\'s files, or the new value can\'t be written there. Ask your AI to change it.' };
    if (hits.length > 1) return { status: 'error', reason: `This value appears ${hits.length} times (${whereList(hits)}), so it can't be told apart. Ask your AI to change it.` };
    const h = hits[0];
    if (!first) first = h;
    edits.set(h.file, h.text.slice(0, h.index) + h.to + h.text.slice(h.index + h.len));
  }
  if (!edits.size) return { status: 'noop' };
  const snap = snapshot(edits);
  commitFiles(edits);
  const rel = relKey(relative(root, first.file));
  return { status: 'written', file: rel, snap, files: [...edits.keys()].map(f => relKey(relative(root, f))), line: lineAt(first.text, first.index), component: componentName(rel, manifest) };
}
function writeAttrEdit(p, manifest) {
  const bad = malformedAttr(p, true); if (bad) return { status: 'error', reason: bad };
  if (p.instance) return writeInstanceAttr(p, manifest);
  const found = findElement(p, manifest);
  if (!found) return writeAttrSearch(p, manifest);
  if (found.error) return { status: 'error', reason: found.error };
  const m = found.match;
  p.set = p.set || {};
  if (Object.keys(p.set || {}).some(n => boundAttr(m.open, n))) {
    if (p.classes) return { status: 'error', reason: 'Styles can\'t be changed together with values filled in from data.' };
    return writeAttrSearch(p, manifest);
  }
  let open = Object.entries(p.set || {}).reduce((o, [n, v]) => setAttr(o, n, v), m.open);
  if (p.classes) {
    const have = (attrOf(open, 'class') || '').split(/\s+/).filter(Boolean), drop = p.classes.remove || [];
    const missing = drop.filter(c => !have.includes(c));
    if (missing.length) return { status: 'error', reason: `The ${missing.join(', ')} style is added by the page's logic, not written on the element, so it can't be removed here.` };
    const next = placeClasses(have.filter(c => !drop.includes(c)), (p.classes.add || []).filter((c, i, a) => !have.includes(c) && a.indexOf(c) === i));
    open = setAttr(open, 'class', next.length ? next.join(' ') : null);
  }
  const rel = relKey(relative(root, m.file));
  if (open === m.open) return { status: 'noop', file: rel };
  const out = m.html.slice(0, m.n.tagStart) + open + m.html.slice(m.n.openEnd + 1);
  const snap = snapshot(new Map([[m.file, out]]));
  commitFiles(new Map([[m.file, out]]));
  return { status: 'written', file: rel, snap, line: lineAt(m.html, m.n.tagStart), component: componentName(rel, manifest) };
}
// Every copy: what the copy's own tag carries changes there; the rest changes on the component's top element.
function writeEveryCopy(p, manifest, found) {
  const comp = readComponent(p.instance.name, manifest); if (!comp) return { status: 'error', reason: 'The component file wasn\'t found.' };
  const tops = parseHTML(comp.html).children.filter(n => !n.implied && !['script', 'style', 'template'].includes(n.name));
  if (tops.length !== 1) return { status: 'error', reason: 'This component has more than one top-level element, so change it in its file or ask your AI.' };
  // Every copy changes the component; the clicked copy drops its own override so it follows. Copies that can't be told apart change the component only.
  const m = found && !found.error ? found.match : null, top = tops[0], wired = modifyNames(comp);
  let own = m ? m.open : '', base = openOf(comp.html, top);
  for (const [n, v] of Object.entries(p.set || {})) {
    if (wired.has(n.toLowerCase()) || /^(x-|:|@|data-component$)/.test(n)) return { status: 'error', reason: `${n} can't be changed here.` };
    base = setAttr(base, n, v);
    if (m && attrOf(own, n) != null) own = setAttr(own, n, null);
  }
  if (p.classes) {
    const mine = m ? (attrOf(own, 'class') || '').split(/\s+/).filter(Boolean) : [], theirs = (attrOf(base, 'class') || '').split(/\s+/).filter(Boolean);
    const drop = p.classes.remove || [], add = (p.classes.add || []).filter((c, i, a) => a.indexOf(c) === i && !theirs.includes(c));
    const missing = drop.filter(c => !mine.includes(c) && !theirs.includes(c));
    if (missing.length) return { status: 'error', reason: m ? `The ${missing.join(', ')} style is added by the page's logic, not written on the element, so it can't be removed here.` : found.error };
    const keepMine = mine.filter(c => !drop.includes(c) && !add.includes(c)), nextBase = placeClasses(theirs.filter(c => !drop.includes(c)), add);
    if (keepMine.length !== mine.length) own = setAttr(own, 'class', keepMine.length ? keepMine.join(' ') : null);
    if (nextBase.length !== theirs.length || add.length) base = setAttr(base, 'class', nextBase.length ? nextBase.join(' ') : null);
  }
  const edits = new Map();
  if (base !== openOf(comp.html, top)) edits.set(comp.file, comp.html.slice(0, top.tagStart) + base + comp.html.slice(top.openEnd + 1));
  if (m && own !== m.open) edits.set(m.file, (edits.get(m.file) || m.html).slice(0, m.n.tagStart) + own + m.html.slice(m.n.openEnd + 1));
  if (!edits.size) return { status: 'noop', file: relKey(relative(root, comp.file)) };
  const undo = snapshot(edits);
  commitFiles(edits);
  const rel = relKey(relative(root, comp.file));
  return { status: 'written', file: rel, files: [...edits.keys()].map(f => relKey(relative(root, f))), undo, component: componentName(rel, manifest) || p.instance.name };
}
// A component copy's own tag: its attributes and styles apply to that copy alone (the component appends them to its root).
function writeInstanceAttr(p, manifest) {
  const found = findInstanceTag(p, manifest);
  if (p.copies === 'every') return writeEveryCopy(p, manifest, found);
  if (!found) return { status: 'error', reason: 'This copy wasn\'t found in the page\'s files. Ask your AI to change it.' };
  if (found.error) return { status: 'error', reason: found.error };
  const m = found.match, wired = modifyNames(readComponent(p.instance.name, manifest));
  let open = m.open;
  for (const [n, v] of Object.entries(p.set || {})) {
    if (wired.has(n.toLowerCase()) || /^(x-|:|@|data-component$)/.test(n)) return { status: 'error', reason: `${n} can't be changed on this copy here.` };
    open = setAttr(open, n, v);
  }
  if (p.classes) {
    const have = (attrOf(open, 'class') || '').split(/\s+/).filter(Boolean), drop = p.classes.remove || [];
    const missing = drop.filter(c => !have.includes(c));
    if (missing.length) return { status: 'error', reason: `The ${missing.join(', ')} style comes from the component. Choose Every copy to remove it from all of them.` };
    const next = placeClasses(have.filter(c => !drop.includes(c)), (p.classes.add || []).filter((c, i, a) => !have.includes(c) && a.indexOf(c) === i));
    open = setAttr(open, 'class', next.length ? next.join(' ') : null);
  }
  const rel = relKey(relative(root, m.file));
  if (open === m.open) return { status: 'noop', file: rel };
  commitFiles(new Map([[m.file, m.html.slice(0, m.n.tagStart) + open + m.html.slice(m.n.openEnd + 1)]]));
  return { status: 'written', file: rel, line: lineAt(m.html, m.n.tagStart) };
}
// Per-copy content: words, links and images saved as the copy's props, read by $modify in the component,
// whose own content stays the default for copies without the prop.
const MODIFY_REF = /^\s*\$modify\(\s*['"]([\w-]+)['"]\s*\)\s*$/;
const SINKS = { text: ['x-text', 'x-html'], href: [':href'], src: [':src'], alt: [':alt'] };
const ALL_SINKS = [].concat(...Object.values(SINKS));
const RESERVED_PROP = /^(id|class|style|title|hidden|href|src|alt|lang|dir|slot|is|role|tabindex|draggable|name|value|type|x-.*|data-.*|aria-.*|on.*)$/;
function readComponent(name, manifest) { const f = componentFile(name, manifest); return f ? { file: f, html: readFileSync(f, 'utf8') } : null; }
function modifyNames(comp) {
  const out = new Set(); if (!comp) return out;
  for (const m of comp.html.matchAll(/\$modify\(\s*['"]([\w-]+)['"]/g)) out.add(m[1].toLowerCase());
  return out;
}
// Props wired to content: prop name → { i (index among the file's elements), n, sink }.
function wiredProps(html) {
  const out = new Map();
  allElements(parseHTML(html)).forEach((n, i) => {
    if (n.implied) return;
    const open = openOf(html, n);
    for (const sink of ALL_SINKS) { const v = attrOf(open, sink), m = v && v.match(MODIFY_REF); if (m) out.set(m[1].toLowerCase(), { i, n, sink }); }
  });
  return out;
}
// Every copy's tag of a component across the project's files.
const BUILD_DIRS = new Set(['node_modules', 'coverage', 'dist', 'build', 'out']);
function projectFiles(manifest, re) {
  const out = [], walk = (dir, depth) => {
    if (depth > 8 || out.length > 4000) return;
    let names = []; try { names = readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const d of names) {
      if (d.name.startsWith('.') || d.name === 'node_modules' || (depth === 0 && BUILD_DIRS.has(d.name))) continue;
      const f = join(dir, d.name);
      if (d.isDirectory()) { if (!inRenderOutput(f, manifest)) walk(f, depth + 1); }
      else if (d.isFile() && re.test(d.name) && !inRenderOutput(f, manifest)) out.push(f);
    }
  };
  walk(root, 0);
  return out;
}
const projectHtmlFiles = (manifest) => projectFiles(manifest, /\.html$/i);
function instanceTags(name, page, manifest) {
  const out = [], files = new Set([...textEditFiles(page, manifest), ...projectHtmlFiles(manifest).map(canonical)]);
  for (const file of files) {
    const html = readFileSync(file, 'utf8');
    for (const n of allElements(parseHTML(html))) if (!n.implied && n.name === 'x-' + name) out.push({ file, open: openOf(html, n), at: n.tagStart });
  }
  return out;
}
function propBase(tag, kind) {
  if (kind === 'href') return 'link';
  if (kind === 'src') return 'image';
  if (kind === 'alt') return 'image-description';
  if (/^h[1-6]$/.test(tag)) return 'heading';
  return { a: 'link-text', button: 'label', li: 'item', label: 'label', figcaption: 'caption', blockquote: 'quote', summary: 'summary' }[tag] || 'text';
}
// A value as its sink stores it. fromMarkup: the bar's text arrives as markup (entities), stored text is plain.
function sinkValue(sink, value, fromMarkup) {
  if (typeof value !== 'string' || value.length > 20000) return { why: 'malformed edit' };
  if (sink === 'x-html') { const c = cleanInner(value); return c.why ? c : { value: c.markup }; }
  if (sink === 'x-text') return { value: fromMarkup ? decodeEntities(value).replace(/ /g, ' ') : value };
  if ((sink === ':href' || sink === ':src') && !safeUrl(value)) return { why: sink === ':href' ? 'That link can\'t be used.' : 'That image address can\'t be used.' };
  return { value };
}
// A prop as written on the copy's tag: static text, or a JS string where static text would read as an expression.
function propAttr(open, prop, value) {
  open = setAttr(setAttr(open, prop, null), ':' + prop, null);
  if (value == null) return open;
  const v = String(value);
  return v.trimStart().startsWith('$') ? setAttr(open, ':' + prop, "'" + v.replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/\r/g, '\\r').replace(/\n/g, '\\n').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029') + "'") : setAttr(open, prop, v);
}
// The copy's own value for a prop: a string, null when it has none, undefined when it's an expression (data).
function propOf(open, prop) {
  const bound = attrOf(open, ':' + prop);
  if (bound != null) { const m = bound.match(/^'((?:[^'\\]|\\.)*)'$/); return m ? m[1].replace(/\\(u2028|u2029|.)/g, (x, c) => ({ n: '\n', r: '\r', u2028: '\u2028', u2029: '\u2029' })[c] || c) : undefined; }
  const v = attrOf(open, prop);
  if (v == null || !v.trim()) return null;
  return v.trimStart().startsWith('$') ? undefined : v;
}
// A component's markup with props written into its static content (strip: drop the $modify hookups too).
function writeProps(html, wired, props, strip) {
  const per = new Map();
  for (const [k, w] of wired) {
    const e = per.get(w.n) || { n: w.n, attrs: {}, inner: null, drop: [] };
    if (strip) e.drop.push(w.sink);
    if (typeof props[k] === 'string') {
      const v = sinkValue(w.sink, props[k], false); if (v.why) return v;
      if (w.sink === 'x-text') e.inner = escText(v.value); else if (w.sink === 'x-html') e.inner = v.value; else e.attrs[w.sink.slice(1)] = v.value;
    }
    per.set(w.n, e);
  }
  // Later elements first, from one parse; elements inside replaced content are skipped.
  const inside = (n, a) => { for (let x = n.parent; x; x = x.parent) if (x === a) return true; return false; };
  const all = [...per.values()], list = all.filter(e => !all.some(o => o !== e && o.inner != null && inside(e.n, o.n))).sort((a, b) => b.n.tagStart - a.n.tagStart);
  let out = html;
  for (const e of list) {
    let open = Object.entries(e.attrs).reduce((o, [a, v]) => setAttr(o, a, v), openOf(html, e.n));
    for (const d of e.drop) open = setAttr(open, d, null);
    const keepInner = e.inner == null || e.n.void;
    out = out.slice(0, e.n.tagStart) + open + (keepInner ? '' : e.inner) + out.slice(keepInner ? e.n.openEnd + 1 : e.n.innerEnd);
  }
  return { html: out };
}
function topLevel(doc) { const out = []; const walk = (n) => n.children.forEach(k => k.implied ? walk(k) : out.push(k)); walk(doc); return out; }
// Delete a component: every copy becomes the component's markup with its own content and attributes, the file goes,
// and manifest.json stops listing it.
function deleteComponent(p, manifest) {
  const name = String((p && p.name) || '').toLowerCase();
  if (!NEW_COMPONENT.test(name)) return { status: 'error', reason: 'malformed edit' };
  const cf = componentFile(name, manifest); if (!cf) return { status: 'error', reason: 'The component\'s file wasn\'t found.' };
  for (const f of [cf]) { const why = writeRefusal(f, 'html'); if (why) return { status: 'error', reason: why }; }
  const body = readFileSync(cf, 'utf8').trim(), wired = wiredProps(body);
  const ASK = 'Some copies of this component are set up in ways that need care. Ask your AI to delete it.';
  // Every $modify must be a whole text, link or image hookup (one element per prop), which deleting can write out.
  let sinks = 0; const seen = new Set();
  for (const n of allElements(parseHTML(body))) if (!n.implied) for (const a of scanTag(openOf(body, n)).attrs) { const m = ALL_SINKS.includes(a.lower) && (a.value || '').match(MODIFY_REF); if (m) { sinks++; seen.add(m[1].toLowerCase()); } }
  if ((body.match(/\$modify\(/g) || []).length !== sinks || seen.size !== sinks || /<slot\b|x-slot/.test(body)) return { status: 'error', reason: ASK };
  const files = new Map(); let copies = 0;
  const others = new Set([...projectHtmlFiles(manifest).map(canonical), ...textEditFiles('/', manifest)]); others.delete(canonical(cf));
  // Copies the delete can't rewrite (other kinds of files) would be left pointing at nothing.
  const tagRe = new RegExp('<x-' + name + '(?![\\w-])', 'i');
  for (const f of projectFiles(manifest, /\.(htm|md|markdown|json|js|mjs|ts|yaml|yml|csv|txt|svelte|vue|jsx|tsx)$/i)) {
    let t = ''; try { t = readFileSync(f, 'utf8'); } catch { continue; }
    if (tagRe.test(t)) return { status: 'error', reason: `${relKey(relative(root, f))} also uses this component, and it can't be updated here. Ask your AI to delete the component.` };
  }
  for (const file of others) {
    const html = readFileSync(file, 'utf8');
    if (!tagRe.test(html)) continue;
    if (writeRefusal(file, 'html')) return { status: 'error', reason: `${relKey(relative(root, file))} also uses this component, and it can't be updated here. Ask your AI to delete the component.` };
    const tags = allElements(parseHTML(html)).filter(n => !n.implied && n.name === 'x-' + name).sort((a, b) => b.tagStart - a.tagStart);
    if (!tags.length) continue;
    let out = html;
    for (const n of tags) {
      if (tags.some(o => o !== n && o.tagStart < n.tagStart && o.closeEnd >= n.closeEnd)) return { status: 'error', reason: ASK };
      if (html.slice(n.openEnd + 1, n.innerEnd).trim()) return { status: 'error', reason: ASK };
      const open = openOf(html, n), props = {}, rootAttrs = [];
      for (const a of scanTag(open).attrs) {
        const bare = a.lower.replace(/^:/, '');
        if (wired.has(bare)) { const v = propOf(open, bare); if (v === undefined) return { status: 'error', reason: ASK }; if (v != null) props[bare] = v; }
        else if (/^(:|@|x-)/.test(a.lower)) return { status: 'error', reason: ASK };
        else rootAttrs.push(a);
      }
      const made = writeProps(body, wired, props, true); if (made.why) return { status: 'error', reason: made.why };
      let markup = made.html;
      if (rootAttrs.length) {
        const r = topLevel(parseHTML(markup));
        if (r.length !== 1) return { status: 'error', reason: ASK };
        let ro = openOf(markup, r[0]);
        for (const a of rootAttrs) {
          const v = a.value == null ? '' : decodeEntities(a.value, true);
          if (a.lower === 'class') { const have = (attrOf(ro, 'class') || '').split(/\s+/).filter(Boolean); for (const c of v.split(/\s+/)) if (c && !have.includes(c)) have.push(c); ro = setAttr(ro, 'class', have.join(' ')); }
          else ro = setAttr(ro, a.lower, v);
        }
        markup = markup.slice(0, r[0].tagStart) + ro + markup.slice(r[0].openEnd + 1);
      }
      const nl = out.lastIndexOf('\n', n.tagStart - 1), lead = out.slice(nl + 1, n.tagStart), indent = /^[ \t]*$/.test(lead) ? lead : '';
      out = out.slice(0, n.tagStart) + reindent(markup, '', indent) + out.slice(n.closeEnd);
      copies++;
    }
    files.set(file, out);
  }
  files.set(cf, null);
  // manifest.json: drop the listing, keeping the file's own formatting.
  const mf = join(root, 'manifest.json');
  if (isFile(mf)) {
    const text = readFileSync(mf, 'utf8'); let next = text;
    const isCf = (r) => { const f = resolveRel(String(r).replace(/^\/+/, '')); return !!f && canonical(f) === canonical(cf); };
    let listed = [];
    try { const a = JSON.parse(text); listed = [...(a.components || []), ...(a.preloadedComponents || [])].filter(r => typeof r === 'string' && isCf(r)); } catch { }
    for (const r of new Set(listed)) {
      const lit = JSON.stringify(r).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      next = next.replace(new RegExp('(,\\s*)?' + lit + '(\\s*,)?', 'g'), (m, before, after) => before && after ? ',' : '');
    }
    try {
      const a = JSON.parse(text), b = JSON.parse(next), drop = (l) => (l || []).filter(r => !(typeof r === 'string' && isCf(r)));
      if (JSON.stringify({ ...a, components: drop(a.components), preloadedComponents: drop(a.preloadedComponents) }) === JSON.stringify({ ...b, components: b.components || [], preloadedComponents: b.preloadedComponents || [] }) && next !== text) files.set(mf, next);
      else if (next !== text) return { status: 'error', reason: 'manifest.json couldn\'t be updated cleanly. Ask your AI to delete the component.' };
    } catch { if (next !== text) return { status: 'error', reason: 'manifest.json couldn\'t be updated cleanly. Ask your AI to delete the component.' }; }
  }
  const id = snapshot(files); writeAll(files);
  return { status: 'written', files: [...files.keys()].map(f => relKey(relative(root, f))), undo: id, copies, component: name };
}
const DATA_PROP = 'This copy\'s content comes from data, so change it there, or ask your AI.';
const hookups = new Map();
function copyEdit(p, manifest) {
  if (!p || !p.instance || !['set', 'apply', 'reset', 'prop'].includes(p.op)) return { status: 'error', reason: 'malformed edit' };
  const found = findInstanceTag(p, manifest);
  if (!found) return { status: 'error', reason: 'This copy wasn\'t found in the page\'s files. Ask your AI to change it.' };
  if (found.error) return { status: 'error', reason: found.error };
  const comp = readComponent(p.instance.name, manifest); if (!comp) return { status: 'error', reason: 'The component file wasn\'t found.' };
  for (const f of [found.match.file, comp.file]) { const why = writeRefusal(f, 'html'); if (why) return { status: 'error', reason: why }; }
  const inst = found.match, wired = wiredProps(comp.html), irel = relKey(relative(root, inst.file));
  const writeInst = (open, compHtml, extra) => {
    const files = new Map();
    if (open !== inst.open) files.set(inst.file, inst.html.slice(0, inst.n.tagStart) + open + inst.html.slice(inst.n.openEnd + 1));
    if (compHtml != null && compHtml !== comp.html) files.set(comp.file, compHtml);
    if (!files.size) return { status: 'noop', file: irel };
    commitFiles(files);
    return Object.assign({ status: 'written', file: irel, files: [...files.keys()].map(f => relKey(relative(root, f))), component: p.instance.name, line: lineAt(inst.html, inst.n.tagStart) }, extra);
  };
  // Undo and redo: one prop back to a stored value (null removes it), checked like any other.
  if (p.op === 'prop') {
    let w = typeof p.prop === 'string' && wired.get(p.prop.toLowerCase()), compHtml = null;
    // A hookup this session's edit added goes with its undo, and comes back with its redo.
    const hook = typeof p.prop === 'string' && hookups.get(comp.file + '\0' + p.prop.toLowerCase()), el = hook && allElements(parseHTML(comp.html))[hook.i];
    const rehook = (v) => comp.html.slice(0, el.tagStart) + setAttr(openOf(comp.html, el), hook.sink, v) + comp.html.slice(el.openEnd + 1);
    if (!w && el && !el.implied && el.name === hook.name && p.value != null && !ALL_SINKS.some(x => attrOf(openOf(comp.html, el), x) != null)) { w = hook; compHtml = rehook(`$modify('${p.prop}')`); }
    if (!w) return { status: 'error', reason: 'malformed edit' };
    if (propOf(inst.open, p.prop) === undefined) return { status: 'error', reason: DATA_PROP };
    if (p.value == null) {
      const lone = hook && w.i === hook.i && w.sink === hook.sink && !instanceTags(p.instance.name, p.page, manifest).some(t => !(t.file === inst.file && t.at === inst.n.tagStart) && propOf(t.open, p.prop) !== null);
      return writeInst(propAttr(inst.open, p.prop, null), lone ? rehook(null) : null);
    }
    const v = sinkValue(w.sink, p.value, false); if (v.why) return { status: 'error', reason: v.why };
    return writeInst(propAttr(inst.open, p.prop, v.value), compHtml);
  }
  const mine = [...wired.keys()].filter(k => typeof propOf(inst.open, k) === 'string');
  const props = Object.fromEntries(mine.map(k => [k, propOf(inst.open, k)]));
  if (p.op === 'reset' || p.op === 'apply') {
    if (!mine.length) return { status: 'noop', file: irel, reason: 'This copy has no content of its own.' };
    let html = null;
    if (p.op === 'apply') {
      const w = writeProps(comp.html, wired, props, false);
      if (w.why) return { status: 'error', reason: w.why };
      html = w.html;
    }
    return writeInst(mine.reduce((o, k) => propAttr(o, k, null), inst.open), html, { props });
  }
  // set: one element's words, link or image on this copy.
  const kind = p.kind, sinks = SINKS[kind];
  if (!sinks || typeof p.tag !== 'string' || !/^[a-z][a-z0-9-]*$/.test(p.tag) || typeof p.value !== 'string' || p.value.length > 20000) return { status: 'error', reason: 'malformed edit' };
  if (!Number.isInteger(p.tnth) || !Number.isInteger(p.tcount)) return { status: 'error', reason: 'malformed edit' };
  const els = allElements(parseHTML(comp.html)).filter(n => !n.implied && n.name === p.tag && !inTemplate(n));
  const REPEATED = 'This part of the component is repeated or filled in by its logic, so this copy\'s version can\'t be saved. Open the component file, or ask your AI.';
  if (els.length !== p.tcount || !els[p.tnth]) return { status: 'error', reason: REPEATED };
  const n = els[p.tnth], open = openOf(comp.html, n);
  for (let a = n.parent; a && a.name !== '#root'; a = a.parent) if (hasAttrNamed(openOf(comp.html, a), (x) => x === 'x-text' || x === 'x-html' || x === ':innerhtml' || x === ':textcontent')) return { status: 'error', reason: REPEATED };
  if (kind === 'text' && (NOT_COPY.test(n.name) || n.void)) return { status: 'error', reason: 'This can\'t be changed here.' };
  if (kind === 'text' && !p.value.replace(/&nbsp;|\s/g, '')) return { status: 'error', reason: 'A copy\'s text can\'t be empty. Delete the element, or edit the component.' };
  // The element's existing prop and sink, else a new prop named for what it holds.
  let prop = null, have = null;
  for (const s of sinks) {
    const v = attrOf(open, s); if (v == null) continue;
    const m = v.match(MODIFY_REF);
    if (!m) return { status: 'error', reason: 'This is filled in by the page\'s logic, so it can\'t be changed here.' };
    prop = m[1]; have = s;
  }
  const others = instanceTags(p.instance.name, p.page, manifest).filter(t => !(t.file === inst.file && t.at === inst.n.tagStart));
  let sink = sinks[0];
  if (kind === 'text') {
    const rich = /</.test(p.value);
    sink = have === 'x-html' || rich ? 'x-html' : 'x-text';
    // Other copies' values were written for plain text; reading them as markup would change them.
    if (have === 'x-text' && sink === 'x-html' && others.some(t => propOf(t.open, prop) != null)) return { status: 'error', reason: 'Other copies have their own text here, so formatting can\'t be added in this copy. Apply or reset theirs first.' };
  }
  if (prop && propOf(inst.open, prop) === undefined) return { status: 'error', reason: DATA_PROP };
  const v = sinkValue(sink, p.value, true); if (v.why) return { status: 'error', reason: v.why };
  let compOpen = open;
  const fresh = !prop;
  if (!prop) {
    const taken = new Set([...modifyNames(comp)]);
    for (const t of [{ open: inst.open }, ...others]) for (const a of scanTag(t.open).attrs) taken.add(a.lower.replace(/^:/, ''));
    const base = propBase(n.name, kind); let i = 1;
    do { prop = base + (i > 1 ? '-' + i : ''); i++; } while (taken.has(prop) || RESERVED_PROP.test(prop));
  }
  if (fresh) hookups.set(comp.file + '\0' + prop.toLowerCase(), { i: allElements(parseHTML(comp.html)).findIndex(k => k.tagStart === n.tagStart), name: n.name, sink });
  if (have !== sink) compOpen = setAttr(have ? setAttr(compOpen, have, null) : compOpen, sink, `$modify('${prop}')`);
  const compHtml = comp.html.slice(0, n.tagStart) + compOpen + comp.html.slice(n.openEnd + 1);
  const from = propOf(inst.open, prop);
  return writeInst(propAttr(inst.open, prop, v.value), compHtml, { prop, from: from == null ? null : from, value: v.value });
}

// Where an element is written, for opening its file or describing it in chat.
function locateElement(p, manifest) {
  const bad = malformedAttr(p, false); if (bad) return { status: 'error', reason: bad };
  const found = (p.instance && findInstanceTag(p, manifest)) || findElement(p, manifest);
  if (!found) return { status: 'error', reason: 'This element isn\'t written in the page\'s files; it comes from data or a script.' };
  if (found.error) return { status: 'error', reason: found.error };
  const { file, html, n } = found.match, rel = relKey(relative(root, file)), at = lineOf(html, n);
  return { status: 'ok', file: rel, line: lineAt(html, n.tagStart), component: componentName(rel, manifest), markup: reindent(html.slice(n.tagStart, n.closeEnd), at.indent, '') };
}
// Structural edits: duplicate, delete, copy, cut, paste, make or detach a component. Each is
// snapshotted so it can be undone while the files are as it left them.
const clips = new Map(), snaps = new Map();
let snapSeq = 0;
function snapshot(files) {
  const id = 's' + (++snapSeq) + randomBytes(4).toString('hex');
  snaps.set(id, [...files].map(([file, after]) => ({ file, before: existsSync(file) ? readFileSync(file, 'utf8') : null, after })));
  if (snaps.size > 200) snaps.delete(snaps.keys().next().value);
  return id;
}
function writeAll(files) {
  const keep = new Map([...files].filter(([, c]) => c != null));
  for (const [f] of keep) makeDir(dirname(f));
  if (keep.size) commitFiles(keep);
  for (const [f, c] of files) if (c == null && existsSync(f) && !writeRefusal(f, 'html')) { quietPaths.set(relKey(relative(root, f)), Date.now() + 2000); unlinkSync(f); }
}
// Pages: the routes x-route names in the page and its components, and the links that reach them.
const ROUTE_TOKEN = /^[a-z0-9][a-z0-9._~-]*(?:\/[a-z0-9][a-z0-9._~-]*)*$/i;
function routeOf(token) { const t = token.replace(/^=/, '').replace(/^\/+|\/+$/g, ''); return '/' + t; }
function pageFiles(manifest) {
  const files = textSearchFiles(manifest).filter(f => extname(f).toLowerCase() === '.html');
  const idx = join(root, 'index.html'); if (isFile(idx) && !files.includes(idx)) files.unshift(idx);
  return files;
}
function listPages(manifest) {
  const byRoute = new Map(), files = pageFiles(manifest), texts = new Map();
  for (const f of textSearchFiles(manifest)) { try { texts.set(f, readFileSync(f, 'utf8')); } catch { } }
  for (const file of files) {
    const html = texts.get(file) ?? (() => { try { return readFileSync(file, 'utf8'); } catch { return ''; } })();
    for (const n of allElements(parseHTML(html))) {
      if (n.implied) continue;
      const open = openOf(html, n), value = attrOf(open, 'x-route'); if (value == null) continue;
      const head = allElements(parseHTML(html, n.innerStart, n.innerEnd)).find(k => /^h[1-3]$/.test(k.name));
      const title = head ? decodeEntities(html.slice(head.innerStart, head.innerEnd).replace(/<[^>]*>/g, '')).replace(/\s+/g, ' ').trim().slice(0, 80) : '';
      const cf = /^x-[a-z0-9-]+$/.test(n.name) ? componentFile(n.name.slice(2), manifest) : null;
      for (const raw of value.split(',')) {
        const token = raw.trim(); if (!token || token.startsWith('!')) continue;
        const pattern = /[*:]/.test(token), route = pattern ? '/' + token.replace(/^[=/]+/, '') : routeOf(token);
        const ref = { file: relKey(relative(root, file)), at: n.tagStart, value, token, line: lineAt(html, n.tagStart) };
        if (cf) ref.component = relKey(relative(root, cf));
        let pg = byRoute.get(route.toLowerCase());
        if (!pg) byRoute.set(route.toLowerCase(), pg = { route, pattern, title: '', refs: [] });
        if (!pg.title && title) pg.title = title;
        pg.refs.push(ref);
      }
    }
  }
  const pages = [...byRoute.values()];
  for (const pg of pages) {
    if (pg.pattern || pg.route === '/') { pg.linked = true; continue; }
    const r = escapeReg(pg.route), re = new RegExp('["\'(=]' + r + '(?=["\'#?)])|^[ \\t]*(?:-[ \\t]*)?(?:[\\w-]+:[ \\t]*)?' + r + '[ \\t]*$', 'm');
    pg.linked = [...texts.values()].some(t => re.test(t));
  }
  if (!byRoute.has('/')) pages.unshift({ route: '/', implicit: true, linked: true, title: '', refs: [] });
  pages.sort((a, b) => a.route === '/' ? -1 : b.route === '/' ? 1 : a.route.localeCompare(b.route));
  return pages;
}
// Every element a page is made of, checked against its file: the tag's position and the x-route value it had.
function pageRefs(p, pages) {
  if (typeof p.route !== 'string' || !Array.isArray(p.refs) || !p.refs.length || p.refs.length > 200) return { error: 'malformed edit' };
  const pg = pages.find(x => x.route === p.route && !x.implicit && !x.pattern); if (!pg) return { error: 'The page changed in its file since this list was read. Try again.' };
  const same = (a, b) => a.file === b.file && a.at === b.at && a.value === b.value && a.token === b.token;
  if (p.refs.length !== pg.refs.length || !p.refs.every(r => r && pg.refs.some(x => same(x, r)))) return { error: 'The page changed in its file since this list was read. Try again.' };
  for (const r of pg.refs) { const f = resolveRel(r.file.replace(/^\/+/, '')); if (!f || !isFile(f) || extname(f).toLowerCase() !== '.html' || writeRefusal(f, 'html')) return { error: 'That page\'s file can\'t be changed here.' }; r.abs = f; }
  return { pg, refs: pg.refs };
}
// Applies a change to each element, last in its file first, so earlier positions still hold.
// Every ref to one element folds into a single change of its x-route (one element can list a page twice).
function editRefs(refs, change, files = new Map()) {
  const order = [...refs].sort((a, b) => a.abs < b.abs ? -1 : a.abs > b.abs ? 1 : b.at - a.at);
  for (let i = 0; i < order.length;) {
    let j = i; while (j < order.length && order[j].abs === order[i].abs && order[j].at === order[i].at) j++;
    const r0 = order[i]; let html = files.get(r0.abs) ?? readFileSync(r0.abs, 'utf8');
    const n = allElements(parseHTML(html)).find(k => k.tagStart === r0.at && !k.implied), open = n && openOf(html, n);
    if (!n || attrOf(open, 'x-route') == null) return null;
    let value = attrOf(open, 'x-route'), remove = false, after = null, changed = false;
    for (let k = i; k < j && !remove; k++) {
      const c = change({ ...order[k], value }, html, n, open); if (c == null) return null;
      if (c.remove) remove = true;
      if (c.after && after == null) after = c.after;
      if (c.value != null) { value = c.value; changed = true; }
    }
    if (remove) html = removeNode(html, n);
    else {
      if (after) html = insertAfter(html, n, after, lineOf(html, n).indent);
      if (changed) html = html.slice(0, n.tagStart) + setAttr(open, 'x-route', value) + html.slice(n.openEnd + 1);
    }
    files.set(r0.abs, html);
    i = j;
  }
  return files;
}
function withToken(value, from, to) {
  const parts = value.split(','), i = parts.findIndex(x => x.trim() === from); if (i < 0) return null;
  if (to == null) { parts.splice(i, 1); return parts.map(x => x.trim()).filter(Boolean).join(', '); }
  parts[i] = parts[i].match(/^\s*/)[0] + tokenLike(from, to); return parts.join(',');
}
// A new address written the way the old one was: exact (=) and path (/) prefixes kept.
function tokenLike(from, to) { return to === '/' ? '/' : (from === '/' ? '/' : (from.match(/^[=/]?/)[0])) + to; }
const positive = (value) => value.split(',').some(x => x.trim() && !x.trim().startsWith('!'));
function cleanToken(t) { if (typeof t !== 'string') return null; t = t.trim().replace(/^\/+|\/+$/g, '').replace(/\s+/g, '-'); return t === '' ? '/' : ROUTE_TOKEN.test(t) ? t.toLowerCase() : null; }
function relink(texts, from, to) {
  const r = escapeReg(from), quoted = new RegExp('(["\'(])' + r + '(?=/?["\'#?)])', 'g'), out = new Map(); let count = 0;
  const line = new RegExp('^([ \\t]*(?:-[ \\t]*)?(?:[\\w-]+:[ \\t]*)?)' + r + '(?=/?[ \\t]*\\r?$)', 'gm'), put = (m, a) => { count++; return a + to; };
  for (const [f, t] of texts) {
    const csv = /\.csv$/i.test(f), head = csv ? (csvCells(t).find(c => c.row > 0) || { from: t.length }).from : 0;
    let u = t.slice(0, head) + t.slice(head).replace(quoted, put);
    if (csv) { for (const c of csvCells(u).reverse()) { const v = u.slice(c.s, c.e); if (c.row > 0 && u[c.s - 1] !== '"' && (v === from || v === from + '/')) { count++; u = u.slice(0, c.s) + to + u.slice(c.s + from.length); } } }
    else if (!/\.html?$/i.test(f)) u = u.replace(line, put);
    if (u !== t) out.set(f, u);
  }
  return { out, count };
}
function pagesEdit(p, manifest) {
  if (!p || typeof p.op !== 'string') return { status: 'error', reason: 'malformed edit' };
  if (p.op === 'list') return { status: 'ok', pages: listPages(manifest) };
  const pages = listPages(manifest), got = pageRefs(p, pages); if (got.error) return { status: 'error', reason: got.error };
  const { pg, refs } = got, from = pg.route, stale = { status: 'error', reason: 'The page changed in its file since this list was read. Try again.' };
  const taken = (r) => pages.some(x => x !== pg && x.route.toLowerCase() === r.toLowerCase());
  const save = (files, extra) => { const id = snapshot(files); writeAll(files); return { status: 'written', file: refs[0].file, undo: id, ...extra }; };
  if (p.op === 'rename' || p.op === 'duplicate') {
    const to = cleanToken(p.to); if (!to) return { status: 'error', reason: 'Use letters, numbers, and dashes for the address, like about or blog/first-post.' };
    const route = to === '/' ? '/' : '/' + to; if (route === from && p.op === 'rename') return { status: 'noop', file: refs[0].file };
    if (taken(route) || route === from) return { status: 'error', reason: `Another page already uses ${route}.` };
    if (p.op === 'duplicate') {
      const files = editRefs(refs, (r, html, n, open) => {
        if (allElements(parseHTML(html)).some(k => !k.implied && k !== n && k.tagStart > n.tagStart && k.closeEnd <= n.closeEnd && attrOf(openOf(html, k), 'x-route') != null)) return null;
        return { after: freshIds(setAttr(open, 'x-route', tokenLike(r.token, to)) + html.slice(n.openEnd + 1, n.closeEnd), html) };
      });
      if (!files) return { status: 'error', reason: 'This page has other pages inside it, so it can\'t be duplicated here. Ask your AI to copy it.' };
      return save(files, { route });
    }
    const files = editRefs(refs, (r) => { const v = withToken(r.value, r.token, to); return v == null ? null : { value: v }; });
    if (!files) return stale;
    let links = 0;
    if (p.links && from !== '/') {
      const texts = new Map(); for (const f of new Set([...pageFiles(manifest), ...textSearchFiles(manifest)])) { try { texts.set(f, files.get(f) ?? readFileSync(f, 'utf8')); } catch { } }
      const moved = relink(texts, from, route); links = moved.count; for (const [f, t] of moved.out) files.set(f, t);
    }
    return save(files, { route, links });
  }
  if (p.op === 'delete') {
    const files = editRefs(refs, (r) => { const v = withToken(r.value, r.token, null); return v && positive(v) ? { value: v } : { remove: true }; });
    return files ? save(files, { route: from }) : stale;
  }
  if (p.op === 'home') {
    if (from === '/') return { status: 'noop', file: refs[0].file };
    const home = pages.find(x => x.route === '/');
    if (!home || home.implicit) return { status: 'error', reason: 'This project\'s home page is everything that isn\'t on another page, so it can\'t be swapped here. Ask your AI to make this the home page.' };
    const away = cleanToken(p.away); if (!away || away === '/') return { status: 'error', reason: 'Give the current home page a new address first.' };
    if (taken('/' + away) && '/' + away !== from) return { status: 'error', reason: `Another page already uses /${away}.` };
    for (const r of home.refs) { r.abs = resolveRel(r.file.replace(/^\/+/, '')); if (!r.abs || writeRefusal(r.abs, 'html')) return { status: 'error', reason: 'The home page\'s file can\'t be changed here.' }; r.home = true; }
    // An element that is both pages swaps both of its tokens at once.
    const all = [...refs]; for (const h of home.refs) { const m = all.find(r => r.file === h.file && r.at === h.at); if (m) m.alsoHome = h.token; else all.push(h); }
    const files = editRefs(all, (r) => {
      let v = r.value;
      if (r.home) v = withToken(v, r.token, away);
      else { if (r.alsoHome) v = withToken(v, r.alsoHome, away); v = v == null ? null : withToken(v, r.token, '/'); }
      return v == null ? null : { value: v };
    });
    return files ? save(files, { route: '/' }) : stale;
  }
  return { status: 'error', reason: 'malformed edit' };
}
// What each written file holds now, for the page to tell its own write from another's.
function writtenHashes(out) {
  const hashes = {};
  for (const rel of [out.file, out.created, out.also, ...(out.files || [])]) {
    if (typeof rel !== 'string' || !rel || outside(rel)) continue;
    try { hashes[relKey(rel)] = fileHash(join(root, rel)); } catch { hashes[relKey(rel)] = null; }
  }
  return hashes;
}
function restoreSnap(p) {
  const entry = p && snaps.get(p.id);
  if (!entry) return { status: 'error', gone: true, reason: 'This change can\'t be undone any more (the dev server restarted).' };
  const files = new Map();
  for (const e of entry) {
    const now = existsSync(e.file) ? readFileSync(e.file, 'utf8') : null;
    if (now !== (p.back ? e.after : e.before)) return { status: 'error', gone: true, reason: `${relKey(relative(root, e.file))} changed since, so this can't be undone here.` };
    files.set(e.file, p.back ? e.before : e.after);
  }
  writeAll(files);
  return { status: 'written', files: entry.map(e => relKey(relative(root, e.file))) };
}
function lineOf(html, n) {
  const start = html.lastIndexOf('\n', n.tagStart - 1) + 1, lead = html.slice(start, n.tagStart);
  let end = html.indexOf('\n', n.closeEnd); if (end < 0) end = html.length;
  const alone = !lead.trim() && !html.slice(n.closeEnd, end).trim();
  return { alone, indent: alone ? lead : '', start, end };
}
const reindent = (markup, from, to) => markup.split('\n').map((l, i) => i && l.startsWith(from) ? to + l.slice(from.length) : i ? to + l.replace(/^\s+/, '') : l).join('\n');
const eolOf = (html, text) => html.includes('\r\n') ? text.replace(/\r?\n/g, '\r\n') : text;
function insertAfter(html, n, markup, fromIndent) {
  const at = lineOf(html, n);
  return at.alone ? html.slice(0, n.closeEnd) + eolOf(html, '\n' + at.indent + reindent(markup, fromIndent, at.indent)) + html.slice(n.closeEnd)
    : html.slice(0, n.closeEnd) + ' ' + markup + html.slice(n.closeEnd);
}
function removeNode(html, n, titled) {
  const at = lineOf(html, n);
  return at.alone ? html.slice(0, titled ? titleLine(html, n) : at.start) + html.slice(Math.min(at.end + 1, html.length)) : html.slice(0, n.tagStart) + html.slice(n.closeEnd);
}
// Where an element starts with its title: the comment line directly above an element that has no sibling directly below.
function titleStart(html, n) {
  const at = lineOf(html, n); if (!at.alone) return n.tagStart;
  const stop = html.indexOf('\n', at.end + 1), below = html.slice(at.end + 1, stop < 0 ? html.length : stop).trim();
  if (below && !/^(<!--|<\/)/.test(below)) return n.tagStart;
  let start = at.start;
  if (start > 0) { const ps = html.lastIndexOf('\n', start - 2) + 1; if (/^[ \t]*<!--(?:(?!-->)[^\n])*-->[ \t]*\r?\n$/.test(html.slice(ps, start))) start = ps; }
  return start === at.start ? n.tagStart : start + html.slice(start).search(/\S/);
}
const titleLine = (html, n) => { const t = titleStart(html, n); return t === n.tagStart ? lineOf(html, n).start : html.lastIndexOf('\n', t - 1) + 1; };
function inLoop(html, n) {
  for (let a = n.parent; a && a.name !== '#root'; a = a.parent) if (a.name === 'template' && hasAttrNamed(openOf(html, a), (x) => x === 'x-for')) return true;
  return false;
}
// A component copy on the page: its <x-name> tag, the nth of those in the page's files.
function findInstanceTag(p, manifest) {
  const name = p.instance && p.instance.name;
  if (typeof name !== 'string' || !/^[a-z][a-z0-9-]*$/.test(name)) return null;
  const found = [];
  for (const file of textEditFiles(p.page, manifest)) {
    const html = readFileSync(file, 'utf8');
    for (const n of allElements(parseHTML(html))) if (!n.implied && n.name === 'x-' + name) found.push({ file, html, n, open: openOf(html, n) });
  }
  if (found.length === 1) return { match: found[0] };
  if (found.length && found.every(m => m.file === found[0].file) && found.length === p.instance.count && found[p.instance.nth]) return { match: found[p.instance.nth] };
  return found.length ? { error: `This component appears ${found.length} times in the source, so this copy can't be told apart. Ask your AI to make this change.` } : null;
}
const NEW_COMPONENT = /^[a-z][a-z0-9]*(-[a-z0-9]+)*$/;
// The file's indentation step, for markup placed inside an element.
const indentUnit = (html) => [...html.matchAll(/\n([ \t]+)\S/g)].map(m => m[1]).sort((a, b) => a.length - b.length)[0] || '  ';
// Where and how markup goes before, after or inside (at the end of) an element.
// flat: the same markup on one line, for when it goes inside a line of other markup.
function placement(html, t, where, markup, fromIndent, flat = markup, moving) {
  const at = placeAt(html, t, where, markup, fromIndent, flat, moving);
  return at && { ...at, text: eolOf(html, at.text) };
}
function placeAt(html, t, where, markup, fromIndent, flat, moving) {
  const tl = lineOf(html, t);
  if (where === 'after') return { start: t.closeEnd, end: t.closeEnd, text: tl.alone ? '\n' + tl.indent + reindent(markup, fromIndent, tl.indent) : ' ' + flat };
  if (where === 'before') {
    if (!tl.alone) return { start: t.tagStart, end: t.tagStart, text: flat + ' ' };
    // Above the target's title; a blank line keeps the title of the element above that.
    const ts = titleLine(html, t), sibs = t.parent ? t.parent.children.filter(k => !k.implied) : [], prev = sibs[sibs.indexOf(t) - 1];
    const gap = ts !== tl.start && prev && !(moving && prev.tagStart === moving.tagStart) && titleStart(html, prev) !== prev.tagStart && lineOf(html, prev).end + 1 === ts;
    return { start: ts, end: ts, text: (gap ? '\n' : '') + tl.indent + reindent(markup, fromIndent, tl.indent) + '\n' };
  }
  if (where !== 'inside' || t.void) return null;
  // Added at the end, but ahead of the scripts a page ends with.
  const own = t.children.filter(k => !k.implied);
  let tail = own.length;
  while (tail > 0 && own[tail - 1].name === 'script') tail--;
  if (tail < own.length) return placeAt(html, own[tail], 'before', markup, fromIndent, flat, moving);
  const inner = html.slice(t.innerStart, t.innerEnd), base = tl.alone ? tl.indent : '', step = indentUnit(html);
  if (!inner.trim()) return { start: t.innerStart, end: t.innerEnd, text: tl.alone ? '\n' + base + step + reindent(markup, fromIndent, base + step) + '\n' + base : flat };
  const last = t.children.filter(k => !k.implied).pop(), ll = last && lineOf(html, last);
  let at = t.innerEnd; while (at > t.innerStart && /\s/.test(html[at - 1])) at--;
  if (!/\n/.test(inner)) return { start: at, end: at, text: ' ' + flat };
  const ind = ll && ll.alone ? ll.indent : base + step;
  return { start: at, end: at, text: '\n' + ind + reindent(markup, fromIndent, ind) };
}
// Where a list item's own words end: before the sub-lists it ends with.
function ownEnd(html, n) {
  if (n.name !== 'li') return n.innerEnd;
  const own = n.children.filter(k => !k.implied); let i = own.length;
  while (i > 0 && (own[i - 1].name === 'ul' || own[i - 1].name === 'ol')) i--;
  if (i === own.length) return n.innerEnd;
  for (let j = i; j < own.length; j++) if (/\S/.test(html.slice(own[j].closeEnd, j + 1 < own.length ? own[j + 1].tagStart : n.innerEnd))) return n.innerEnd;
  return own[i].tagStart;
}
const removal = (html, n) => { const at = lineOf(html, n); return at.alone ? [titleLine(html, n), Math.min(at.end + 1, html.length)] : [n.tagStart, n.closeEnd]; };
// One edit that removes [r0, r1) and writes ins elsewhere in the same text.
function moveText(html, r, ins) {
  if (ins.start >= r[1]) return html.slice(0, r[0]) + html.slice(r[1], ins.start) + ins.text + html.slice(ins.end);
  if (ins.end <= r[0]) return html.slice(0, ins.start) + ins.text + html.slice(ins.end, r[0]) + html.slice(r[1]);
  return null;
}
// New markup laid out as it would be written: an element holding several elements, or any block, puts each on its own line.
function layout(s, step) {
  const raw = (n) => s.slice(n.tagStart, n.closeEnd);
  const fmt = (n) => {
    if (n.void || n.implied || /^(svg|math|pre|textarea|script|style|template)$/.test(n.name) || PHRASING.has(n.name) && !/^(select|datalist)$/.test(n.name) && !(n.name === 'label' && n.children.some(k => /^(select|datalist)$/.test(k.name)))) return raw(n);
    const kids = n.children;
    if (!kids.length || kids.some(k => k.implied) || n.content.some(c => c.text != null && c.text.trim())) return raw(n);
    if (kids.length < 2 && kids.every(k => PHRASING.has(k.name))) return raw(n);
    return s.slice(n.tagStart, n.openEnd + 1) + '\n' + kids.map(k => fmt(k).split('\n').map(l => step + l).join('\n')).join('\n') + '\n' + s.slice(n.innerEnd, n.closeEnd);
  };
  const top = parseHTML(s).children;
  return top.length === 1 && top[0].tagStart === 0 && top[0].closeEnd === s.length ? fmt(top[0]) : s;
}
// Elements the bar can add or swap to: Manifest's (as its docs write them) and every HTML element.
let ELEMENT_CATALOG = null;
const elementCatalog = () => ELEMENT_CATALOG || (ELEMENT_CATALOG = JSON.parse(readFileSync(new URL('./preview-edit-elements.json', import.meta.url), 'utf8')));
if (PREVIEW_EDIT_ENABLED) elementCatalog();
function freshId(html, base) { for (;;) { const id = base + '-' + randomBytes(2).toString('hex'); if (!html.includes(id)) return id; } }
// The markup for a catalog element; inner (an element's own content, when replacing it) fills its text.
function catalogMarkup(p, html, inner) {
  const m = typeof p.element === 'string' && elementCatalog().items.find(x => x.key === p.element); if (!m) return null;
  const id = m.markup.includes('{{id}}') ? freshId(html, m.key.replace(/s$/, '')) : '';
  return { markup: m.markup.replaceAll('{{id}}', id).replace('{{text}}', () => inner != null && inner.trim() ? inner : (m.fill || '')), holds: m.holds, linked: !!id, nested: !!m.nested };
}
// Where the browser would move or drop an element: parents that take only certain children, and SVG or MathML.
const ONLY_CHILDREN = { ul: /^li$/, ol: /^li$/, menu: /^li$/, dl: /^(dt|dd|div)$/, table: /^(caption|colgroup|thead|tbody|tfoot|tr)$/, thead: /^tr$/, tbody: /^tr$/, tfoot: /^tr$/, tr: /^(td|th)$/, colgroup: /^col$/, select: /^(option|optgroup|hr)$/, optgroup: /^option$/, datalist: /^option$/ };
const PHRASING = new Set([...INLINE_FORMAT_LIST(), 'img', 'svg', 'input', 'select', 'textarea', 'button', 'label', 'picture', 'audio', 'video', 'iframe', 'canvas', 'meter', 'progress', 'output', 'template', 'slot']);
function INLINE_FORMAT_LIST() { return ['a', 'abbr', 'b', 'bdi', 'bdo', 'br', 'cite', 'code', 'data', 'del', 'dfn', 'em', 'i', 'ins', 'kbd', 'mark', 'q', 's', 'samp', 'small', 'span', 'strong', 'sub', 'sup', 'time', 'u', 'var', 'wbr']; }
function inForeign(n) { for (let a = n; a && a.name !== '#root'; a = a.parent) if (a.name === 'svg' || a.name === 'math') return true; return false; }
// Parts that belong only inside one kind of parent.
const ONLY_PARENT = { li: /^(ul|ol|menu)$/, dt: /^(dl|div)$/, dd: /^(dl|div)$/, tr: /^(table|thead|tbody|tfoot)$/, td: /^tr$/, th: /^tr$/, thead: /^table$/, tbody: /^table$/, tfoot: /^table$/, caption: /^table$/, colgroup: /^table$/, col: /^colgroup$/, option: /^(select|datalist|optgroup)$/, optgroup: /^select$/, legend: /^fieldset$/, summary: /^details$/, figcaption: /^figure$/ };
// Parents that hold only text and inline elements.
const TEXT_ONLY = new Set(['p', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'pre', 'summary', 'legend', 'caption', 'dt', ...INLINE_FORMAT_LIST(), 'button', 'label']);
function placeRefusal(parent, rootTag) {
  const no = { error: 'It can\'t go there.' }, only = parent && ONLY_CHILDREN[parent.name];
  if (only && !only.test(rootTag)) return no.error;
  if (ONLY_PARENT[rootTag] && !(parent && ONLY_PARENT[rootTag].test(parent.name))) return no.error;
  if (parent && TEXT_ONLY.has(parent.name) && !PHRASING.has(rootTag) && !/^x-/.test(rootTag)) return 'That holds only text, so it can\'t go there.';
  if (/^(a|button)$/.test(rootTag)) for (let a = parent; a && a.name !== '#root'; a = a.parent) if (a.name === 'a' || a.name === 'button') return 'Links and buttons can\'t go inside each other.';
  if (parent && inForeign(parent)) return 'It can\'t go inside a drawing.';
  return null;
}
// Ids a copy brings along are made new, with whatever in the copy points at them.
const ID_ONE = set('for', 'popovertarget', 'commandfor', 'list', 'form', 'anchor', 'aria-activedescendant', 'aria-details', 'aria-errormessage', 'x-dropdown', 'x-tab');
const ID_LIST = set('aria-labelledby', 'aria-describedby', 'aria-controls', 'aria-owns', 'aria-flowto', 'headers');
const ID_HASH = set('href', 'xlink:href', 'data-target');
function freshIds(markup, html) {
  const tags = allElements(parseHTML(markup)).filter(n => !n.implied).map(n => ({ at: n.tagStart, t: scanTag(markup.slice(n.tagStart, n.openEnd + 1)) })).filter(x => x.t);
  const next = new Map(); let taken = html + markup;
  for (const { t } of tags) for (const a of t.attrs) if (a.lower === 'id' && a.value && !/\s/.test(a.value) && !next.has(a.value)) { const id = freshId(taken, a.value.replace(/-[0-9a-f]{4}$/, '')); next.set(a.value, id); taken += id; }
  if (!next.size) return markup;
  const swap = (v) => next.has(v) ? next.get(v) : v, edits = [];
  for (const { at, t } of tags) for (const a of t.attrs) {
    if (a.value == null) continue;
    const base = a.lower.split('.')[0];
    const v = base === 'id' || ID_ONE.has(base) ? swap(a.value)
      : ID_LIST.has(base) ? a.value.split(/(\s+)/).map(swap).join('')
      : ID_HASH.has(base) && a.value[0] === '#' ? '#' + swap(a.value.slice(1)) : a.value;
    if (v !== a.value) { const end = at + a.end - (/["']/.test(markup[at + a.end - 1]) ? 1 : 0); edits.push([end - a.value.length, end, v]); }
  }
  for (const [from, to, v] of edits.reverse()) markup = markup.slice(0, from) + v + markup.slice(to);
  return markup;
}
// Text blocks a list can start in; in the second set (flow content) it goes inside, elsewhere the block splits around it.
const LIST_HOST = new Set(['p', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'small', 'figcaption', 'blockquote', 'dd', 'td', 'th']), LIST_IN = new Set(['figcaption', 'blockquote', 'dd', 'td', 'th']);
const INLINE_FORMAT = new Set(['a', 'abbr', 'b', 'bdi', 'bdo', 'br', 'cite', 'code', 'data', 'del', 'dfn', 'em', 'i', 'ins', 'kbd', 'mark', 'q', 's', 'samp', 'small', 'span', 'strong', 'sub', 'sup', 'time', 'u', 'var', 'wbr']);
const INLINE_ATTRS = new Set(['href', 'target', 'rel', 'title', 'class', 'lang', 'dir', 'datetime', 'cite', 'id']);
// A link or citation that stays a link: relative, web, mail or phone.
function safeUrl(v) {
  const u = decodeEntities(v, true).replace(/[\u0000- \u007f-\u009f]/g, '');
  const m = u.match(/^([a-z][a-z0-9+.-]*):/i);
  return !m || /^(https?|mailto|tel)$/i.test(m[1]);
}
// New inner markup for text, rebuilt from a strict reading: inline formatting only, no scripts or directives.
function cleanInner(markup) {
  if (typeof markup !== 'string' || markup.length > 20000) return { why: 'malformed edit' };
  const TAG = /<(\/?)([a-z][a-z0-9]*)((?:\s+[a-z][a-z-]*(?:="[^"<>]*")?)*)\s*>/y, ATTR = /\s+([a-z][a-z-]*)(?:="([^"<>]*)")?/g;
  let out = '', i = 0; const open = [];
  while (i < markup.length) {
    const lt = markup.indexOf('<', i);
    const text = markup.slice(i, lt < 0 ? markup.length : lt);
    if (/&(?![a-z][a-z0-9]*;|#\d+;|#x[0-9a-f]+;)/i.test(text)) return { why: 'malformed edit' };
    out += text.replace(/>/g, '&gt;');
    if (lt < 0) break;
    TAG.lastIndex = lt; const m = TAG.exec(markup);
    if (!m) return { why: 'malformed edit' };
    const name = m[2];
    if (!INLINE_FORMAT.has(name)) return { why: 'Only bold, italic, links, and other text formatting can be saved here.' };
    if (m[1]) {
      if (m[3] || open.pop() !== name) return { why: 'malformed edit' };
      out += '</' + name + '>';
    } else {
      let tag = '<' + name; const seen = new Set();
      for (const a of m[3].matchAll(ATTR)) {
        const k = a[1], v = a[2];
        // An Iconify icon placed in text: a span or i with only its name.
        if (k === 'x-icon' && (name === 'span' || name === 'i') && !seen.has(k) && /^[a-z0-9]+(?:-[a-z0-9]+)*:[a-z0-9]+(?:-[a-z0-9]+)*$/.test(v || '')) { seen.add(k); tag += ' x-icon="' + v + '"'; continue; }
        if (!INLINE_ATTRS.has(k) || seen.has(k)) return { why: `The ${k} attribute can't be saved in text formatting here.` };
        seen.add(k);
        if ((k === 'href' || k === 'cite') && !safeUrl(v || '')) return { why: 'That link can\'t be used.' };
        tag += v == null ? ' ' + k : ' ' + k + '="' + v + '"';
      }
      out += tag + '>';
      if (name !== 'br' && name !== 'wbr') open.push(name);
    }
    i = TAG.lastIndex;
  }
  return open.length ? { why: 'malformed edit' } : { markup: out };
}
// An element rebuilt by the bar's settings (a label's position, an avatar's picture, a pasted SVG): its own markup, checked tag by tag.
const OUTER_TAGS = new Set(['div', 'span', 'p', 'small', 'strong', 'em', 'b', 'i', 'u', 'a', 'br', 'label', 'data', 'input', 'textarea', 'select', 'option', 'datalist', 'button', 'figure', 'figcaption', 'img', 'form', 'fieldset', 'legend', 'table', 'caption', 'thead', 'tbody', 'tfoot', 'tr', 'th', 'td', 'ul', 'ol', 'li', 'header', 'footer', 'main', 'section', 'article', 'nav', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'hr']);
const SVG_TAGS = new Set(['svg', 'g', 'path', 'circle', 'ellipse', 'line', 'polyline', 'polygon', 'rect', 'defs', 'lineargradient', 'radialgradient', 'stop', 'clippath', 'mask', 'pattern', 'symbol', 'use', 'title', 'desc', 'text', 'tspan']);
function cleanOuter(markup) {
  if (typeof markup !== 'string' || markup.length > SVG_MAX || /<!--|<!\[|<\?/.test(markup)) return { why: 'malformed edit' };
  const TAG = /<(\/?)([a-zA-Z][a-zA-Z0-9]*)((?:\s+[a-zA-Z_:][\w:.-]*(?:="[^"<>]*")?)*)\s*(\/?)>/y, ATTR = /\s+([a-zA-Z_:][\w:.-]*)(?:="([^"<>]*)")?/g;
  const open = [], roots = [], tree = [{ name: '#root' }], pairs = []; let i = 0, inSvg = 0;
  while (i < markup.length) {
    const lt = markup.indexOf('<', i), text = markup.slice(i, lt < 0 ? markup.length : lt);
    if (/&(?![a-z][a-z0-9]*;|#\d+;|#x[0-9a-f]+;)/i.test(text) || />/.test(text)) return { why: 'malformed edit' };
    if (text.trim() && !open.length) return { why: 'malformed edit' };
    if (lt < 0) break;
    TAG.lastIndex = lt; const m = TAG.exec(markup); if (!m) return { why: 'malformed edit' };
    const name = m[2].toLowerCase(), svgish = SVG_TAGS.has(name) && (name === 'svg' || inSvg);
    if (!svgish && !OUTER_TAGS.has(name)) return { why: 'That has parts that can\'t be saved here. Ask your AI to add it.' };
    if (m[1]) {
      if (m[3] || m[4] || open.pop() !== name) return { why: 'malformed edit' };
      tree.pop();
      if (name === 'svg') inSvg--;
    } else {
      const seen = new Set();
      for (const a of m[3].matchAll(ATTR)) {
        const k = a[1].toLowerCase(); if (seen.has(k)) return { why: 'malformed edit' }; seen.add(k);
        const val = a[2] == null ? '' : decodeEntities(a[2], true), why = attrRefusal(k, val, name, true);
        if (why || k === 'ping' || /url\s*\(\s*['"]?(?!#)/i.test(val) || (k === 'href' && !safeUrl(a[2] || '')) || (svgish && /href$/.test(k) && !/^#/.test(a[2] || ''))) return { why: `The ${a[1]} attribute can't be saved here.` };
      }
      if (!open.length) roots.push(name);
      const self = !!m[4] || VOID_TAGS.has(name);
      if (m[4] && !svgish) return { why: 'malformed edit' };
      const node = { name, parent: tree[tree.length - 1] }; pairs.push(node);
      if (!self) { open.push(name); tree.push(node); if (name === 'svg') inSvg++; }
    }
    i = TAG.lastIndex;
  }
  return open.length || roots.length !== 1 ? { why: 'malformed edit' } : { markup: markup.trim(), root: roots[0], nodes: pairs };
}
// SVG code for the bar: a project .svg file, or one fetched from a public https address.
const SVG_MAX = 60000;
function publicAddress(ip) {
  const v = isIP(ip); if (!v) return false;
  if (v === 6) {
    const a = ip.toLowerCase(), mapped = a.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
    if (mapped) return publicAddress(mapped[1]);
    return !(a === '::' || a === '::1' || /^f[cd]/.test(a) || /^fe[89ab]/.test(a) || /^ff/.test(a) || /^::ffff:/.test(a) || /^64:ff9b:/.test(a) || /^2001:db8:/.test(a));
  }
  const [a, b] = ip.split('.').map(Number);
  return !(a === 0 || a === 10 || a === 127 || a >= 224 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || (a === 198 && (b === 18 || b === 19)));
}
function fetchSvg(url, hops = 0) {
  return new Promise((done) => {
    let u; try { u = new URL(url); } catch { return done(null); }
    const host = u.hostname.replace(/^\[|\]$/g, '');
    if (u.protocol !== 'https:' || u.username || u.password || (isIP(host) && !publicAddress(host)) || /^localhost$|\.localhost$/i.test(host)) return done(null);
    const lookup = (name, opts, cb) => dnsLookup(name, { ...opts, all: true }, (err, list) => {
      if (err || !list.length || list.some(x => !publicAddress(x.address))) return cb(err || new Error('not public'));
      opts && opts.all ? cb(null, list) : cb(null, list[0].address, list[0].family);
    });
    let settled = false; const finish = (v) => { if (!settled) { settled = true; done(v); } };
    const req = httpsRequest(u, { method: 'GET', lookup, timeout: 8000, headers: { 'accept-encoding': 'identity', accept: 'image/svg+xml,text/plain;q=0.5' } }, (res) => {
      const enc = res.headers['content-encoding'];
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location && hops < 3) { res.resume(); let next; try { next = new URL(res.headers.location, u).href; } catch { return finish(null); } return fetchSvg(next, hops + 1).then(finish); }
      if (res.statusCode !== 200 || (enc && enc !== 'identity') || +(res.headers['content-length'] || 0) > SVG_MAX) { res.resume(); return finish(null); }
      const chunks = []; let size = 0;
      res.on('data', (c) => { size += c.length; if (size > SVG_MAX) { req.destroy(); finish(null); } else chunks.push(c); });
      res.on('end', () => finish(Buffer.concat(chunks).toString('utf8')));
      res.on('error', () => finish(null));
    });
    req.on('timeout', () => req.destroy());
    req.on('error', () => finish(null));
    req.end();
  });
}
const svgOnly = (text) => { const m = String(text || '').match(/<svg[\s>][\s\S]*<\/svg>/i); return m && m[0].length <= SVG_MAX ? m[0] : null; };
async function svgSource(from) {
  const v = String(from || '').trim(), bad = { status: 'error', reason: 'Use an SVG file in this project, like /assets/icon.svg, or a web address starting with https://.' };
  if (/^https:\/\//i.test(v)) {
    const svg = svgOnly(await fetchSvg(v));
    return svg ? { status: 'ok', svg } : { status: 'error', reason: 'That address didn\'t send back an SVG.' };
  }
  if (!/^\/?(?![\/\\])[\w%./ -]+\.svg$/i.test(v) || /(^|\/)\.\.(\/|$)/.test(v)) return bad;
  const f = resolveRel(decodeURIComponent(v).replace(/^\/+/, ''));
  if (!f || !isFile(f)) return { status: 'error', reason: 'There\'s no SVG file at that address in this project.' };
  const svg = svgOnly(readFileSync(f, 'utf8'));
  return svg ? { status: 'ok', svg } : bad;
}
// Roots a settings change may swap between: a control and the label around it, an SVG file and its drawing.
const FIELD_ROOTS = new Set(['label', 'input', 'textarea', 'select', 'button']);
// Inside a <template>: x-for repeats it, x-if shows only its first element.
function inTemplate(n) { for (let a = n.parent; a && a.name !== '#root'; a = a.parent) if (a.name === 'template') return true; return false; }
function componentFile(name, manifest) {
  for (const r of [...(manifest.preloadedComponents || []), ...(manifest.components || [])]) if (basename(String(r), '.html') === name) { const f = resolveRel(String(r).replace(/^\/+/, '')); if (f && isFile(f)) return f; }
  const f = join(root, 'components', name + '.html');
  return isFile(f) ? f : null;
}
// Several selected elements changed as one: each is found before anything is written, tagged in memory so
// earlier edits can't make the later ones lose their place, then changed in turn and snapshotted once.
const GROUP_OPS = ['delete', 'cut', 'copy', 'duplicate', 'lock', 'classes', 'move'];
function groupEdit(p, manifest) {
  const items = Array.isArray(p.items) ? p.items : [], op = p.op, no = (reason) => ({ status: 'error', reason });
  if (items.length < 2 || items.length > 200 || !GROUP_OPS.includes(op)) return no('malformed edit');
  const hits = [];
  for (const it of items) {
    if (!it || typeof it !== 'object' || Array.isArray(it)) return no('malformed edit');
    const bad = malformedAttr(it, false); if (bad) return no(bad);
    const found = it.instance ? findInstanceTag(it, manifest) : findElement(it, manifest);
    if (!found) return no('One of these isn\'t written in the page\'s files (it comes from data, markdown, or a script), so they can\'t be changed together. Ask your AI to change them.');
    if (found.error) return no(found.error);
    const { file, html, n } = found.match, rel = relKey(relative(root, file)), component = componentName(rel, manifest);
    if (['html', 'head', 'body'].includes(n.name) || n.implied) return no('The page itself can\'t be changed with other elements.');
    if (op !== 'lock' && inLoop(html, n)) return no('One of these repeats for each item in a list of data, so they can\'t be changed together. Ask your AI to change them.');
    if (!it.instance && component && n.parent && n.parent.name === '#root' && !['lock', 'classes', 'copy'].includes(op)) return no('One of these is a whole component. Select its copy on the page instead.');
    if ((op === 'duplicate' || op === 'move') && inTemplate(n)) return no('One of these shows only when something on the page is true, so they can\'t be ' + (op === 'move' ? 'moved' : 'duplicated') + ' together. Ask your AI to do it.');
    hits.push({ file, html, n, i: hits.length });
  }
  const nests = op !== 'lock' && op !== 'classes';
  for (const a of hits) for (const b of hits) if (a !== b && a.file === b.file && (a.n.tagStart === b.n.tagStart || nests && a.n.tagStart <= b.n.tagStart && b.n.closeEnd <= a.n.closeEnd)) return no(a.n.tagStart === b.n.tagStart ? 'The same element is picked twice.' : 'Pick elements that aren\'t inside one another.');
  let target = null;
  if (op === 'move') {
    if (!['before', 'after', 'inside'].includes(p.where) || !p.target || typeof p.target !== 'object') return no('malformed edit');
    const tbad = malformedAttr(p.target, false); if (tbad) return no(tbad);
    const tf = p.target.instance ? findInstanceTag(p.target, manifest) : findElement(p.target, manifest);
    if (!tf) return no('Where they would go isn\'t written in the page\'s files, so they can\'t go there. Ask your AI to place them.');
    if (tf.error) return no(tf.error);
    if (hits.some(h => h.file !== tf.match.file)) return no('Moving between a component and the page isn\'t possible here. Ask your AI to move them.');
    const t = tf.match.n;
    if (t.implied || t.name === 'html' || t.name === 'head' || inTemplate(t) || t.name === 'body' && p.where !== 'inside' || p.where === 'inside' && t.name === 'template') return no('They can\'t go there.');
    if (hits.some(h => h.n.tagStart <= t.tagStart && t.closeEnd <= h.n.closeEnd)) return no('They can\'t go inside themselves.');
    if (componentName(relKey(relative(root, tf.match.file)), manifest) && !p.target.instance && t.parent && t.parent.name === '#root' && p.where !== 'inside') return no('That\'s the whole component. Select its copy on the page instead.');
    if (p.where === 'inside' && (t.void || /^(p|h[1-6]|a|button|span|label|img|svg|strong|em|b|i|small|code|input|select|textarea)$/.test(t.name) || /^x-/.test(t.name))) return no('That can\'t hold other elements.');
    for (const h of hits) { const why = placeRefusal(p.where === 'inside' ? t : t.parent, h.n.name); if (why) return no(why); }
    target = t;
  }
  const tok = 'data-pe-' + randomBytes(5).toString('hex'), texts = new Map();
  const tag = (html, n, v) => { const at = n.tagStart + 1 + n.name.length; return html.slice(0, at) + ' ' + tok + '="' + v + '"' + html.slice(at); };
  const marks = hits.map(h => ({ at: h.n.tagStart, file: h.file, n: h.n, v: String(h.i) }));
  if (target) marks.push({ at: target.tagStart, file: hits[0].file, n: target, v: 't' });
  for (const m of marks.sort((a, b) => b.at - a.at)) texts.set(m.file, tag(texts.get(m.file) ?? hits.find(h => h.file === m.file).html, m.n, m.v));
  const strip = (t) => t.split(' ' + tok + '="').map((part, k) => k ? part.slice(part.indexOf('"') + 1) : part).join('');
  const nodeIn = (html, v) => allElements(parseHTML(html)).find(k => !k.implied && attrOf(openOf(html, k), tok) === v);
  const lead = (html, n) => lineOf(html, n).indent;
  const markups = hits.map(h => { const html = texts.get(h.file), n = nodeIn(html, String(h.i)); return { file: h.file, markup: strip(html.slice(n.tagStart, n.closeEnd)), indent: lead(html, n) }; });
  let clip = null, joined = null;
  if (op === 'copy' || op === 'cut') {
    joined = markups.map((m, k) => k ? '\n' + markups[0].indent + reindent(m.markup, m.indent, markups[0].indent) : m.markup).join('');
    clip = 'c' + randomBytes(6).toString('hex');
    clips.set(clip, { markup: joined, indent: markups[0].indent }); if (clips.size > 50) clips.delete(clips.keys().next().value);
    if (op === 'copy') return { status: 'ok', clip, markup: joined };
  }
  for (const h of hits) {
    let html = texts.get(h.file); const n = nodeIn(html, String(h.i)), open = openOf(html, n);
    if (op === 'delete' || op === 'cut') html = removeNode(html, n, op === 'delete');
    else if (op === 'duplicate') { const at = lineOf(html, n); html = insertAfter(html, n, freshIds(strip(html.slice(n.tagStart, n.closeEnd)), strip(html)), at.indent); }
    else if (op === 'lock') { const next = setAttr(open, 'data-locked', p.locked ? '' : null).replace(/ data-locked=""/, ' data-locked'); html = html.slice(0, n.tagStart) + next + html.slice(n.openEnd + 1); }
    else if (op === 'classes') {
      const add = Array.isArray(p.classes && p.classes.add) ? p.classes.add : [], drop = Array.isArray(p.classes && p.classes.remove) ? p.classes.remove : [];
      const fine = (a) => a.length < 50 && a.every(c => typeof c === 'string' && /^[^\s"'<>`]{1,120}$/.test(c));
      if (!fine(add) || !fine(drop)) return no('malformed edit');
      // Each member loses the styles it has: swapping one style for another clears whichever each had.
      const have = (attrOf(open, 'class') || '').split(/\s+/).filter(Boolean), gone = drop.filter(c => !add.includes(c));
      const list = placeClasses(have.filter(c => !gone.includes(c)), add.filter((c, k, a) => !have.includes(c) && a.indexOf(c) === k));
      html = html.slice(0, n.tagStart) + setAttr(open, 'class', list.length ? list.join(' ') : null) + html.slice(n.openEnd + 1);
    }
    else if (op === 'move') {
      // The first goes where it was dropped, each next one after the one before.
      const prev = h.i ? nodeIn(html, String(h.i - 1)) : nodeIn(html, 't'), where = h.i ? 'after' : p.where, at = lineOf(html, n);
      const ins = placement(html, prev, where, html.slice(n.tagStart, n.closeEnd), at.indent), out = ins && moveText(html, removal(html, n), ins);
      if (out == null) return no('They can\'t go there.');
      html = out;
    }
    texts.set(h.file, html);
  }
  const files = new Map();
  for (const [file, html] of texts) { const out = strip(html), was = hits.find(h => h.file === file).html; if (out !== was) files.set(file, out); }
  if (!files.size) return { status: 'noop', file: relKey(relative(root, hits[0].file)) };
  const id = snapshot(files); writeAll(files);
  return { status: 'written', file: relKey(relative(root, hits[0].file)), files: [...files.keys()].map(f => relKey(relative(root, f))), undo: id, ...(clip ? { clip, markup: joined } : {}) };
}
function structureEdit(p, manifest) {
  if (!p || typeof p.op !== 'string') return { status: 'error', reason: 'malformed edit' };
  if (p.group === true) return groupEdit(p, manifest);
  if (p.op === 'paste' && !clips.has(p.clip)) return { status: 'error', reason: 'Nothing to paste. Copy or cut an element first.' };
  const bad = malformedAttr(p, false); if (bad) return { status: 'error', reason: bad };
  const found = p.instance ? findInstanceTag(p, manifest) : findElement(p, manifest);
  if (!found) return { status: 'error', reason: 'This isn\'t written in the page\'s files (it comes from data, markdown, or a script), so it can\'t be changed here. Ask your AI to change it.' };
  if (found.error) return { status: 'error', reason: found.error };
  const { file, html, n } = found.match, rel = relKey(relative(root, file));
  // The page itself only takes new elements inside it.
  if (['html', 'head'].includes(n.name) || n.name === 'body' && !(p.op === 'insert' && p.where === 'inside' && p.target == null) || n.implied) return { status: 'error', reason: 'This element can\'t be changed here.' };
  if (p.op === 'lock') {
    const open = setAttr(found.match.open, 'data-locked', p.locked ? '' : null).replace(/ data-locked=""/, ' data-locked');
    if (open === found.match.open) return { status: 'noop', file: rel };
    const files = new Map([[file, html.slice(0, n.tagStart) + open + html.slice(n.openEnd + 1)]]), id = snapshot(files);
    writeAll(files);
    return { status: 'written', file: rel, component: componentName(rel, manifest), undo: id };
  }
  if (inLoop(html, n)) return { status: 'error', reason: 'This repeats for each item in a list of data, so it can\'t be changed here. Ask your AI to change it.' };
  const at = lineOf(html, n), markup = html.slice(n.tagStart, n.closeEnd), component = componentName(rel, manifest);
  const write = (files, extra) => { const id = snapshot(files); writeAll(files); return { status: 'written', file: rel, component, undo: id, ...(inTemplate(n) ? { templated: true } : {}), ...extra }; };
  // A select's options: each keeps its value and attributes by position; new ones take their words as the value.
  if (p.op === 'options') {
    const list = Array.isArray(p.options) ? p.options.map(o => String(o).trim()).filter(Boolean) : [];
    if (n.name !== 'select' || !list.length || list.length > 500 || list.some(o => o.length > 500)) return { status: 'error', reason: 'malformed edit' };
    const kids = n.children.filter(k => !k.implied);
    if (kids.some(k => k.name !== 'option' || k.children.length || hasAttrNamed(openOf(html, k), DIRECTIVE))) return { status: 'error', reason: 'These options are filled in by the page. Ask your AI to change them.' };
    if (/<!--/.test(html.slice(n.innerStart, n.innerEnd)) || n.content.some(c => c.text != null && c.text.trim())) return { status: 'error', reason: 'This list has notes in its source, so it can\'t be changed here. Ask your AI to change it.' };
    const escText = (t) => t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'), escAttr = (t) => escText(t).replace(/"/g, '&quot;');
    const opens = kids.map(k => openOf(html, k)), words = kids.map(k => decodeEntities(html.slice(k.innerStart, k.innerEnd)).trim());
    // Same words keep their option; a renamed one keeps the place it had.
    const items = list.map((t, i) => {
      let j = words.indexOf(t);
      if (j < 0 && i < kids.length && words[i] != null && !list.includes(words[i])) j = i;
      if (j >= 0) words[j] = null;
      return (j >= 0 ? opens[j] : '<option value="' + escAttr(t) + '">') + escText(t) + '</option>';
    });
    const inner = html.slice(n.innerStart, n.innerEnd), lined = /\n/.test(inner);
    const ind = lineOf(html, n).indent, unit = indentUnit(html);
    const next = lined || items.length > 1 ? '\n' + items.map(x => ind + unit + x).join('\n') + '\n' + ind : items.join('');
    if (next === inner) return { status: 'noop', file: rel };
    return write(new Map([[file, html.slice(0, n.innerStart) + next + html.slice(n.innerEnd)]]));
  }
  // A code block's words, as plain text (in its <code> when it has one).
  if (p.op === 'code') {
    if (typeof p.text !== 'string' || p.text.length > 2e5) return { status: 'error', reason: 'malformed edit' };
    if (!hasAttrNamed(found.match.open, (a) => /^x-code(\.|$)/.test(a))) return { status: 'error', reason: 'This isn\'t a code block.' };
    const kids = n.children.filter(k => !k.implied), one = kids.length === 1 && kids[0].name === 'code' && !html.slice(n.innerStart, kids[0].tagStart).trim() && !html.slice(kids[0].closeEnd, n.innerEnd).trim() ? kids[0] : null;
    if (kids.length && !one || one && one.children.length) return { status: 'error', reason: 'This code block has parts the page adds, so it can\'t be changed here. Ask your AI to change it.' };
    const box = one || n, next = p.text.replace(/\r\n?/g, '\n').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    if (next === html.slice(box.innerStart, box.innerEnd)) return { status: 'noop', file: rel };
    const out = html.slice(0, box.innerStart) + next + html.slice(box.innerEnd);
    return write(new Map([[file, out]]), { region: out.slice(n.tagStart, n.closeEnd + next.length - (box.innerEnd - box.innerStart)), was: html.slice(n.tagStart, n.closeEnd) });
  }
  if (p.op === 'inner') {
    if (NOT_COPY.test(n.name)) return { status: 'error', reason: 'This can\'t be changed here. Ask your AI to change it.' };
    const clean = cleanInner(p.inner); if (clean.why) return { status: 'error', reason: clean.why };
    if (attrOf(found.match.open, 'x-icon') != null && /\sx-icon=/.test(clean.markup)) return { status: 'error', reason: 'This text has an icon the page adds, so its formatting can\'t be changed here. Ask your AI to change it.' };
    if (n.void || hasAttrNamed(found.match.open, (a) => BOUND_TEXT.test(a))) return { status: 'error', reason: 'This text is filled in by the page, so its formatting can\'t be changed here. Ask your AI to change it.' };
    const stop = ownEnd(html, n), kids = allElements(parseHTML(html, n.innerStart, stop));
    if (kids.some(k => !k.implied && (!INLINE_FORMAT.has(k.name) || hasAttrNamed(openOf(html, k), (d) => DIRECTIVE(d) && !(d === 'x-icon' && /^(span|i)$/.test(k.name)))))) return { status: 'error', reason: 'This text has parts the page fills in, so its formatting can\'t be changed here. Ask your AI to change it.' };
    if (html.slice(n.innerStart, stop).includes('<!--')) return { status: 'error', reason: 'This text has notes in its source, so its formatting can\'t be changed here. Ask your AI to change it.' };
    const src = html.slice(n.innerStart, stop), lead = src.match(/^\s*/)[0], trail = src.slice(lead.length).match(/\s*$/)[0];
    // Before an item's sub-list, its words start the item and the space before the list stays.
    const next = stop < n.innerEnd ? clean.markup.trim() + (src.match(/\s*$/)[0] || ' ') : lead + clean.markup.trim() + trail;
    if (next === src) return { status: 'noop', file: rel };
    return write(new Map([[file, html.slice(0, n.innerStart) + next + html.slice(stop)]]), { line: lineAt(html, n.tagStart) });
  }
  // Text turned into list items or split into paragraphs: the element is replaced by the blocks given.
  if (p.op === 'blocks') {
    const no = { status: 'error', reason: 'This text can\'t be turned into a list here. Ask your AI to change it.' };
    const inside = p.inside === true && LIST_IN.has(n.name);
    if (p.inside != null && !inside) return { status: 'error', reason: 'malformed edit' };
    if (p.instance || !(n.name === 'li' || LIST_HOST.has(n.name)) || inTemplate(n) || inForeign(n) || n.void || hasAttrNamed(found.match.open, (a) => BOUND_TEXT.test(a) || DIRECTIVE(a))) return no;
    // An item's sub-lists stay with its last part.
    const stop = ownEnd(html, n), subs = html.slice(stop, n.innerEnd).trim(), subAt = subs ? lineOf(html, n.children.find(k => k.tagStart === stop)).indent : '';
    const kids = allElements(parseHTML(html, n.innerStart, stop));
    if (kids.some(k => !k.implied && (!INLINE_FORMAT.has(k.name) || hasAttrNamed(openOf(html, k), (a) => DIRECTIVE(a) && !(a === 'x-icon' && /^(span|i)$/.test(k.name)))))) return no;
    if (html.slice(n.innerStart, n.innerEnd).includes('<!--')) return no;
    const list = Array.isArray(p.blocks) ? p.blocks : null, tail = p.after == null ? null : p.after;
    if (!list || list.length > 3 || tail != null && (typeof tail !== 'string' || n.name !== 'li' || n.parent.children.filter(k => !k.implied).pop() !== n)) return { status: 'error', reason: 'malformed edit' };
    const own = found.match.open.replace(/^<[a-z][a-z0-9-]*/i, ''), unit = indentUnit(html), clean = (v) => { const c = cleanInner(typeof v === 'string' ? v : ''); return c.why ? null : c.markup.trim(); };
    let kept = false; const keep = (tag) => { if (kept || tag !== n.name && !(tag === 'li' && n.name === 'p')) return '<' + tag + '>'; kept = true; return '<' + tag + own; };
    const parts = [];
    for (const b of list) {
      if (!b || typeof b !== 'object') return { status: 'error', reason: 'malformed edit' };
      if (b.tag === 'ul' || b.tag === 'ol') {
        if (!LIST_HOST.has(n.name) || !Array.isArray(b.items) || !b.items.length || b.items.length > 50) return { status: 'error', reason: 'malformed edit' };
        const why = placeRefusal(inside ? n : n.parent, b.tag); if (why) return { status: 'error', reason: why };
        const items = b.items.map(clean); if (items.some(x => x == null)) return { status: 'error', reason: 'Only bold, italic, links, and other text formatting can be saved here.' };
        if (b.start != null && (b.tag !== 'ol' || !Number.isInteger(b.start) || b.start < 2 || b.start > 9999)) return { status: 'error', reason: 'malformed edit' };
        if (b.type != null && (b.tag !== 'ol' || !/^[aAiI]$/.test(b.type))) return { status: 'error', reason: 'malformed edit' };
        parts.push('<' + b.tag + (b.type ? ' type="' + b.type + '"' : '') + (b.start ? ' start="' + b.start + '"' : '') + '>\n' + items.map(x => unit + keep('li') + x + '</li>').join('\n') + '\n</' + b.tag + '>');
      } else if (b.tag === (inside ? 'p' : n.name)) {
        const x = clean(b.inner); if (x == null) return { status: 'error', reason: 'Only bold, italic, links, and other text formatting can be saved here.' };
        parts.push(keep(b.tag) + x + '</' + b.tag + '>');
      } else return { status: 'error', reason: 'malformed edit' };
    }
    if (subs) {
      if (tail != null || !parts.length || !/^<li[\s>]/.test(parts[parts.length - 1])) return no;
      parts[parts.length - 1] = parts[parts.length - 1].replace(/<\/li>$/, '\n' + unit + reindent(subs, subAt, unit) + '\n</li>');
    }
    if (inside) {
      if (!parts.length || tail != null) return { status: 'error', reason: 'malformed edit' };
      const ind = at.indent + unit, wrapped = '<' + n.name + own + '\n' + parts.map(m => ind + reindent(m, '', ind)).join('\n') + '\n' + at.indent + '</' + n.name + '>';
      return write(new Map([[file, html.slice(0, n.tagStart) + wrapped + html.slice(n.closeEnd)]]), { markup: wrapped });
    }
    const made = parts.map((m, k) => k ? '\n' + at.indent + reindent(m, '', at.indent) : reindent(m, '', at.indent)).join('');
    if (tail == null) {
      if (!parts.length) return { status: 'error', reason: 'malformed edit' };
      return write(new Map([[file, html.slice(0, n.tagStart) + made + html.slice(n.closeEnd)]]), { markup: parts.join('\n') });
    }
    // Leaving a list: the empty last item goes, and a paragraph follows the list.
    const x = clean(tail); if (x == null || parts.length) return { status: 'error', reason: 'malformed edit' };
    const ul = n.parent, para = '<p>' + x + '</p>', why = placeRefusal(ul.parent, 'p'); if (why) return { status: 'error', reason: why };
    if (html.slice(n.innerStart, n.innerEnd).replace(/<br\s*\/?>/gi, '').trim() || hasAttrNamed(openOf(html, ul), DIRECTIVE) || html.slice(ul.innerStart, ul.innerEnd).includes('<!--')) return no;
    if (ul.children.filter(k => !k.implied).length === 1) return write(new Map([[file, html.slice(0, ul.tagStart) + para + html.slice(ul.closeEnd)]]), { markup: '', after: para, whole: true });
    const less = removeNode(html, n), listEl = allElements(parseHTML(less)).find(k => k.tagStart === ul.tagStart && k.name === ul.name);
    if (!listEl) return no;
    const pl = placement(less, listEl, 'after', para, '');
    return write(new Map([[file, less.slice(0, pl.start) + pl.text + less.slice(pl.end)]]), { markup: '', after: para });
  }
  // A list item nested under the one before it (indent), or moved out a level (outdent). Out of the top level it becomes a paragraph, splitting the list.
  // Typed words come along as `inner`; the reply carries the outermost list's new markup so the page can show it.
  if (p.op === 'indent' || p.op === 'outdent' || p.op === 'join') {
    const no = { status: 'error', reason: 'This list can\'t be rearranged here. Ask your AI to change it.' }, bad = { status: 'error', reason: 'malformed edit' };
    const isList = (k) => k && (k.name === 'ul' || k.name === 'ol'), okText = (from, at) => !allElements(parseHTML(from, at.innerStart, ownEnd(from, at))).some(k => !k.implied && (!INLINE_FORMAT.has(k.name) || hasAttrNamed(openOf(from, k), (x) => DIRECTIVE(x) && !(x === 'x-icon' && /^(span|i)$/.test(k.name)))));
    if (p.instance || n.name !== 'li' || !isList(n.parent) || inTemplate(n) || inForeign(n) || inLoop(html, n) || hasAttrNamed(found.match.open, (x) => BOUND_TEXT.test(x) || DIRECTIVE(x))) return no;
    let src = html, li = n;
    if (p.inner != null) {
      const c = cleanInner(p.inner); if (c.why) return { status: 'error', reason: c.why === 'malformed edit' ? c.why : 'Only bold, italic, links, and other text formatting can be saved here.' };
      if (!okText(html, n)) return no;
      const stop = ownEnd(html, n), gap = stop < n.innerEnd ? html.slice(n.innerStart, stop).match(/\s*$/)[0] : '';
      src = html.slice(0, n.innerStart) + c.markup.trim() + gap + html.slice(stop);
      li = allElements(parseHTML(src)).find(k => k.tagStart === n.tagStart && k.name === 'li'); if (!li) return no;
    }
    let outer = li.parent; while (outer.parent && outer.parent.name === 'li' && isList(outer.parent.parent)) outer = outer.parent.parent;
    for (let k = li.parent; ; k = k.parent.parent) { if (hasAttrNamed(openOf(src, k), DIRECTIVE)) return no; if (k === outer) break; if (hasAttrNamed(openOf(src, k.parent), DIRECTIVE)) return no; }
    // A second copy of a list's opening tag: no id, and numbering picks up where the first left off.
    const copyOpen = (l, start) => { const o = openOf(src, l).replace(/\s(?:id|start)(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]*))?(?=[\s/>])/gi, ''); return l.name === 'ol' && start > 1 && attrOf(o, 'reversed') == null ? o.replace(/\s*\/?>$/, ' start="' + start + '">') : o; };
    const startOf = (l) => { const v = parseInt(attrOf(openOf(src, l), 'start') || '1', 10); return Number.isFinite(v) ? v : 1; };
    if (src.slice(outer.tagStart, outer.closeEnd).includes('<!--')) return no;
    const list = li.parent, own = list.children.filter(k => !k.implied), i = own.indexOf(li), unit = indentUnit(src), item = src.slice(li.tagStart, li.closeEnd), from = lineOf(src, li).indent;
    const done = (next) => { const end = outer.closeEnd + next.length - src.length; return write(new Map([[file, next]]), { region: next.slice(outer.tagStart, end), line: lineAt(html, n.tagStart) }); };
    if (p.op === 'indent') {
      const prev = own[i - 1]; if (!prev || prev.name !== 'li' || hasAttrNamed(openOf(src, prev), DIRECTIVE)) return no;
      const less = removeNode(src, li), pv = allElements(parseHTML(less)).find(k => k.tagStart === prev.tagStart && k.name === 'li'); if (!pv) return no;
      const sub = pv.children.filter(k => !k.implied).pop(), pind = lineOf(less, pv).indent;
      if (isList(sub)) { if (hasAttrNamed(openOf(less, sub), DIRECTIVE)) return no; const pl = placement(less, sub, 'inside', item, from); if (!pl) return no; return done(less.slice(0, pl.start) + pl.text + less.slice(pl.end)); }
      let end = pv.innerEnd; while (end > pv.innerStart && /\s/.test(less[end - 1])) end--;
      return done(less.slice(0, end) + '\n' + pind + unit + '<' + list.name + '>\n' + pind + unit + unit + reindent(item, from, pind + unit + unit) + '\n' + pind + unit + '</' + list.name + '>\n' + pind + less.slice(pv.innerEnd));
    }
    // Backspace at an item's start: its words join the line above; an empty item just goes.
    if (p.op === 'join') {
      if (li.children.some(k => isList(k))) return no;
      const body = src.slice(li.innerStart, li.innerEnd).trim(), empty = !body.replace(/<br\b[^>]*>|&nbsp;|&#160;|&#xa0;|\u00a0/gi, '').trim(), prev = own[i - 1];
      if (!prev) return empty && own.length > 1 ? done(removeNode(src, li)) : no;
      let tg = prev;
      for (;;) { const last = tg.children.filter(k => !k.implied).pop(), kids = isList(last) ? last.children.filter(k => !k.implied && k.name === 'li') : []; if (isList(last) && !kids.length) return no; if (!kids.length) break; if (hasAttrNamed(openOf(src, last), DIRECTIVE)) return no; tg = kids[kids.length - 1]; }
      if (tg.name !== 'li' || hasAttrNamed(openOf(src, tg), DIRECTIVE) || !okText(src, tg)) return no;
      const less = removeNode(src, li);
      let end = tg.innerEnd; while (end > tg.innerStart && /\s/.test(less[end - 1])) end--;
      let start = end; const brs = less.slice(tg.innerStart, end).match(/(?:<br\b[^>]*>\s*)+$/); if (brs && !empty) start = end - brs[0].length;
      return done(less.slice(0, start) + (empty ? '' : body.replace(/(?:<br\b[^>]*>\s*)+$/i, '')) + less.slice(end));
    }
    if (p.op !== 'outdent') return bad;
    const pli = list.parent;
    if (pli && pli.name === 'li' && isList(pli.parent)) {
      // Moved after its parent item, bringing the items below it as its sub-items.
      if (ownEnd(src, pli) > list.tagStart) return no;
      const rest = own.slice(i + 1), cut = (k) => src.slice(k.tagStart, k.closeEnd), sind = from + unit;
      let moved = item;
      if (rest.length) {
        const mine = ownEnd(src, li) < li.innerEnd ? li.children.filter(k => !k.implied).pop() : null;
        if (mine) {
          const kept = mine.children.filter(k => !k.implied), ind = kept.length ? lineOf(src, kept[kept.length - 1]).indent : lineOf(src, mine).indent + unit;
          let at = mine.innerEnd; while (at > mine.innerStart && /\s/.test(src[at - 1])) at--;
          moved = src.slice(li.tagStart, at) + rest.map(k => '\n' + ind + reindent(cut(k), lineOf(src, k).indent, ind)).join('') + src.slice(at, li.closeEnd);
        } else moved = src.slice(li.tagStart, li.innerStart) + src.slice(li.innerStart, li.innerEnd).replace(/\s+$/, '') + '\n' + sind + copyOpen(list, 1) + '\n' + rest.map(k => sind + unit + reindent(cut(k), lineOf(src, k).indent, sind + unit)).join('\n') + '\n' + sind + '</' + list.name + '>\n' + from + '</li>';
      }
      let next;
      if (!i) {
        // The emptied sub-list goes, with the space around it.
        let a0 = list.tagStart, b0 = list.closeEnd;
        while (a0 > pli.innerStart && /\s/.test(src[a0 - 1])) a0--;
        while (b0 < pli.innerEnd && /\s/.test(src[b0])) b0++;
        next = src.slice(0, a0) + src.slice(b0);
      } else {
        const last = rest.length ? rest[rest.length - 1] : li, fl = lineOf(src, li), ll = lineOf(src, last);
        next = src.slice(0, fl.alone ? fl.start : li.tagStart) + src.slice(ll.alone ? Math.min(ll.end + 1, src.length) : last.closeEnd);
      }
      const p2 = allElements(parseHTML(next)).find(k => k.tagStart === pli.tagStart && k.name === 'li'); if (!p2) return no;
      const pl = placement(next, p2, 'after', moved, from); if (!pl) return no;
      return done(next.slice(0, pl.start) + pl.text + next.slice(pl.end));
    }
    if (ownEnd(src, li) < li.innerEnd) return { status: 'error', reason: 'Move this item\'s sub-items out first.' };
    if (!okText(src, li)) return no;
    const why = placeRefusal(list.parent, 'p'); if (why) return { status: 'error', reason: why };
    const L = lineOf(src, list).alone ? lineOf(src, list).indent : '', open = openOf(src, list), cut = (k) => src.slice(k.tagStart, k.closeEnd);
    const group = (ks, o) => o + '\n' + ks.map(k => L + unit + reindent(cut(k), lineOf(src, k).indent, L + unit)).join('\n') + '\n' + L + '</' + list.name + '>';
    const parts = []; if (i) parts.push(group(own.slice(0, i), open));
    parts.push('<p>' + src.slice(li.innerStart, li.innerEnd).trim() + '</p>');
    if (i < own.length - 1) parts.push(group(own.slice(i + 1), i ? copyOpen(list, startOf(list) + i) : open));
    return done(src.slice(0, list.tagStart) + parts.join('\n' + L) + src.slice(list.closeEnd));
  }
  if (p.op === 'move' || p.op === 'insert') {
    const where = p.where;
    if (!['before', 'after', 'inside'].includes(where) || (p.op === 'move' || p.target != null) && (!p.target || typeof p.target !== 'object')) return { status: 'error', reason: 'malformed edit' };
    const tbad = p.target && malformedAttr(p.target, false); if (tbad) return { status: 'error', reason: tbad };
    const tf = !p.target ? found : p.target.instance ? findInstanceTag(p.target, manifest) : findElement(p.target, manifest);
    if (!tf) return { status: 'error', reason: 'Where it would go isn\'t written in the page\'s files, so it can\'t go there. Ask your AI to place it.' };
    if (tf.error) return { status: 'error', reason: tf.error };
    if (tf.match.file !== file) return { status: 'error', reason: 'Moving between a component and the page isn\'t possible here. Ask your AI to move it.' };
    const t = allElements(parseHTML(html)).find(k => k.tagStart === tf.match.n.tagStart && k.name === tf.match.n.name);
    if (!t || t.implied || t.name === 'html' || t.name === 'head' || inTemplate(t) || t.name === 'body' && where !== 'inside') return { status: 'error', reason: 'It can\'t go there.' };
    if (where === 'inside' && t.name === 'template' || p.op === 'move' && inTemplate(n)) return { status: 'error', reason: 'That shows only when something on the page is true, so it can\'t be moved here. Ask your AI to move it.' };
    if (p.op === 'move' && !p.instance && component && n.parent && n.parent.name === '#root') return { status: 'error', reason: 'This is the whole component. Select its copy on the page instead.' };
    if (component && !(p.target ? p.target.instance : p.instance) && t.parent && t.parent.name === '#root' && where !== 'inside') return { status: 'error', reason: 'That\'s the whole component. Select its copy on the page instead.' };
    if (where === 'inside' && (t.void || /^(p|h[1-6]|a|button|span|label|img|svg|strong|em|b|i|small|code|input|select|textarea)$/.test(t.name) || /^x-/.test(t.name))) return { status: 'error', reason: 'That can\'t hold other elements.' };
    if (p.op === 'move') {
      if (t.tagStart >= n.tagStart && t.closeEnd <= n.closeEnd) return { status: 'error', reason: 'It can\'t go inside itself.' };
      const why = placeRefusal(where === 'inside' ? t : t.parent, n.name); if (why) return { status: 'error', reason: why };
      const ins = placement(html, t, where, html.slice(titleStart(html, n), n.closeEnd), at.indent, markup, n), out = ins && moveText(html, removal(html, n), ins);
      if (out == null) return { status: 'error', reason: 'It can\'t go there.' };
      if (out === html) return { status: 'noop', file: rel };
      return write(new Map([[file, out]]));
    }
    let add = null;
    if (typeof p.component === 'string') { if (!NEW_COMPONENT.test(p.component) || !componentFile(p.component, manifest)) return { status: 'error', reason: 'That component wasn\'t found.' }; add = `<x-${p.component}></x-${p.component}>`; }
    else if (p.kind === 'icon') {
      const name = String(p.icon || ''); if (!ICON_REF.test(name)) return { status: 'error', reason: 'malformed edit' };
      add = `<span x-icon="${name}"></span>`;
    }
    else if (p.kind === 'image' || p.kind === 'media') {
      const src = String(p.src || ''), key = p.kind === 'image' ? 'img' : p.element, web = WEB_SRC.test(src);
      if (!web && (!/^\/?[\w%][\w%./ -]*$/.test(src) || /\.\./.test(src))) return { status: 'error', reason: 'malformed edit' };
      const kinds = { img: IMAGE_EXT, figure: IMAGE_EXT, svgs: new Set(['.svg']), video: VIDEO_EXT, audio: AUDIO_EXT }, fits = Object.hasOwn(kinds, key) ? kinds[key] : null;
      if (!fits) return { status: 'error', reason: 'malformed edit' };
      if (web && key === 'svgs') return { status: 'error', reason: 'SVG elements take a file in this project.' };
      if (!web && !fits.has(extname(src).toLowerCase())) return { status: 'error', reason: 'That kind of file can\'t go in this element.' };
      const a = escAttr(src);
      add = { img: `<img src="${a}" alt="">`, figure: `<figure><img src="${a}" alt="" class="w-full"><figcaption>Caption</figcaption></figure>`, svgs: `<div class="size-10" x-svg="'${a}'"></div>`, video: `<video controls src="${a}"></video>`, audio: `<audio controls src="${a}"></audio>` }[key];
    }
    else {
      const c = catalogMarkup(p, html, null); add = c && c.markup;
      // A caption inside a figure is the figure's own caption.
      const into = where === 'inside' ? t : t.parent;
      if (add && p.element === 'caption' && into && into.name === 'figure' && !into.children.some(k => k.name === 'figcaption')) add = add.replace(/^<p class="caption">([\s\S]*)<\/p>$/, '<figcaption>$1</figcaption>');
      if (c && c.linked && component) return { status: 'error', reason: 'This has parts that open each other, and every copy of a component would share them. Add it on the page, or ask your AI to add it here.' };
    }
    if (!add) return { status: 'error', reason: 'malformed edit' };
    const why = placeRefusal(where === 'inside' ? t : t.parent, add.match(/^<([a-z][a-z0-9-]*)/)[1]); if (why) return { status: 'error', reason: why };
    const laid = layout(add, indentUnit(html)), ins = placement(html, t, where, laid, '', add);
    if (!ins) return { status: 'error', reason: 'It can\'t go inside there.' };
    // The page gets what the file got, so the new element's text still matches it.
    const out = ins.text.trim() === add ? add : laid, files = new Map([[file, html.slice(0, ins.start) + ins.text + html.slice(ins.end)]]);
    // Code blocks take Manifest's code stylesheet, which pages don't load by default: it goes in beside the main one.
    let stylesheet;
    if (/^<pre\b[^>]*\bx-code\b/.test(add)) {
      const home = join(root, 'index.html'), page = files.has(home) ? files.get(home) : existsSync(home) ? readFileSync(home, 'utf8') : '';
      const head = page.match(/<head\b[^>]*>[\s\S]*?<\/head>/i), main = head && head[0].match(/<link\b[^>]*\bhref=["']((?:[^"']*\/)?)manifest(\.min)?\.css["'][^>]*>/i);
      if (main && !/manifest\.code(\.min)?\.css/.test(head[0])) {
        stylesheet = main[1] + 'manifest.code' + (main[2] || '') + '.css';
        if (!/^([a-z][\w+.-]*:|\/)/i.test(stylesheet)) stylesheet = '/' + stylesheet;
        const at = head.index + head[0].indexOf(main[0]) + main[0].length, ind = (page.slice(0, head.index + head[0].indexOf(main[0])).match(/\n([ \t]*)$/) || [, ''])[1];
        files.set(home, page.slice(0, at) + '\n' + ind + '<link rel="stylesheet" href="' + escAttr(main[1] + 'manifest.code' + (main[2] || '') + '.css') + '">' + page.slice(at));
      }
    }
    return write(files, { markup: out, created: null, ...(stylesheet ? { stylesheet, also: 'index.html' } : {}) });
  }
  if (!p.instance && component && n.parent && n.parent.name === '#root' && ['delete', 'cut', 'duplicate', 'component', 'up', 'down', 'move', 'retag'].includes(p.op)) return { status: 'error', reason: 'This is the whole component. Select its copy on the page instead.' };
  const done = (files, extra) => { const id = snapshot(files); writeAll(files); return { status: 'written', file: rel, component, undo: id, ...(inTemplate(n) ? { templated: true } : {}), ...extra }; };
  if (p.op === 'copy' || p.op === 'cut') {
    const clip = 'c' + randomBytes(6).toString('hex');
    clips.set(clip, { markup, indent: at.indent }); if (clips.size > 50) clips.delete(clips.keys().next().value);
    if (p.op === 'copy') return { status: 'ok', clip, markup };
    return done(new Map([[file, removeNode(html, n)]]), { clip, markup });
  }
  if (p.op === 'delete') return done(new Map([[file, removeNode(html, n, true)]]));
  if ((p.op === 'duplicate' || p.op === 'paste') && n.parent && n.parent.name === 'template') return { status: 'error', reason: 'That shows only when something on the page is true, so a second one wouldn\'t show. Ask your AI to add it.' };
  if (p.op === 'paste') { const tops = parseHTML(clips.get(p.clip).markup).children.filter(k => !k.implied); for (const k of tops.length ? tops : [{ name: '' }]) { const why = placeRefusal(n.parent, k.name); if (why) return { status: 'error', reason: why }; } }
  if (p.op === 'duplicate') { const m = freshIds(markup, html); return done(new Map([[file, insertAfter(html, n, m, at.indent)]]), { markup: m }); }
  if (p.op === 'paste') { const c = clips.get(p.clip), m = freshIds(c.markup, html); return done(new Map([[file, insertAfter(html, n, m, c.indent)]]), { markup: m }); }
  if (p.op === 'outer') {
    const no = { status: 'error', reason: 'This can\'t be changed here. Ask your AI to change it.' };
    if (p.instance || /^x-/.test(n.name) || inTemplate(n) || (n.name === 'svg' ? n.parent && inForeign(n.parent) : inForeign(n))) return no;
    const from = n.name, svgFile = attrOf(found.match.open, 'x-svg') != null;
    if (from !== 'svg' && NOT_COPY.test(from)) return no;
    // What's written in the source must be what the page shows, or the swap would lose it.
    // Settings the bar writes on an empty element (an avatar's or divider's x-icon) are fine: the page fills them, not the source.
    const own = (k, a) => { const v = a.value == null ? '' : decodeEntities(a.value, true); return TIP_NAME.test(a.lower) ? plainTip(v) : barDirective(a.lower, v, k.name) === null && !k.children.length; };
    const bound = (k) => k.implied || /-/.test(k.name) || /^(template|slot|script|style|textarea|noscript)$/.test(k.name) || scanTag(openOf(html, k)).attrs.some(a => /^(x-|:|@)/.test(a.lower) && !own(k, a)) || k.children.some(bound);
    if (svgFile ? n.children.some(bound) : bound(n)) return { status: 'error', reason: 'Part of this comes from data or a script, so it can\'t be changed here. Ask your AI to change it.' };
    const clean = cleanOuter(p.markup); if (clean.why) return { status: 'error', reason: clean.why };
    const to = clean.root;
    if (!(to === from || (FIELD_ROOTS.has(to) && FIELD_ROOTS.has(from)) || (to === 'svg' && svgFile))) return no;
    let made = clean.markup;
    if (svgFile) {
      const was = scanTag(found.match.open), have = scanTag(made.slice(0, made.indexOf('>') + 1));
      let head = made.slice(0, made.indexOf('>') + 1);
      for (const a of was.attrs) if (!/^(x-svg|class|style)$/.test(a.lower) && !have.attrs.some(b => b.lower === a.lower)) head = setAttr(head, a.name, a.value == null ? '' : decodeEntities(a.value, true));
      made = head + made.slice(made.indexOf('>') + 1);
    }
    const why = placeRefusal(n.parent, to); if (why) return { status: 'error', reason: why };
    for (const k of clean.nodes) if (k.parent.name !== '#root' && !inForeign(k.parent)) { const w = placeRefusal(k.parent, k.name); if (w) return { status: 'error', reason: w }; }
    if (made === markup) return { status: 'noop', file: rel };
    return write(new Map([[file, html.slice(0, n.tagStart) + made + html.slice(n.closeEnd)]]), { region: made });
  }
  // A field's label: above or beside it (text fields), after or before it (ticks and switches), or hidden as its accessible name.
  if (p.op === 'label') {
    const no = { status: 'error', reason: 'This label holds more than its field, so it can\'t be moved here. Ask your AI to change it.' };
    const pos = String(p.position || ''), text = typeof p.text === 'string' ? p.text.replace(/\s+/g, ' ').trim() : '';
    if (!/^(above|beside|after|before|hidden)$/.test(pos) || text.length > 300 || !FIELD_ROOTS.has(n.name) || p.instance || inTemplate(n)) return { status: 'error', reason: 'malformed edit' };
    const par = n.parent, wrapped = par && par.name === 'label';
    let box = n, labelOpen = '<label>';
    if (wrapped) {
      const others = par.children.filter(k => !k.implied && k !== n);
      if (others.length > 1 || others.some(k => !/^(span|data)$/.test(k.name) || k.children.length || scanTag(openOf(html, k)).attrs.length)) return no;
      if (others.length && par.content.some(c => c.text != null && c.text.trim())) return no;
      box = par; labelOpen = openOf(html, par);
    }
    let open = found.match.open; open = setAttr(open, 'aria-label', pos === 'hidden' && text ? text : null);
    const ctrl = open + html.slice(n.openEnd + 1, n.closeEnd), words = escapeText(text);
    const next = pos === 'hidden' ? ctrl
      : labelOpen + (pos === 'above' ? '<span>' + words + '</span>' + ctrl : pos === 'after' ? ctrl + '<span>' + words + '</span>' : '<data>' + words + '</data>' + ctrl) + '</label>';
    const why = placeRefusal(box.parent, pos === 'hidden' ? n.name : 'label'); if (why) return { status: 'error', reason: why };
    const src = html.slice(box.tagStart, box.closeEnd);
    if (next === src) return { status: 'noop', file: rel };
    return write(new Map([[file, html.slice(0, box.tagStart) + next + html.slice(box.closeEnd)]]), { region: next });
  }
  if (p.op === 'redirect') {
    const to = p.to == null ? null : String(p.to).trim();
    if (n.name !== 'form' || p.instance || inTemplate(n) || (to != null && !/^\/(?![\/\\])[^\s"'<>`\\]{0,300}$/.test(to))) return { status: 'error', reason: 'malformed edit' };
    const hids = allElements(parseHTML(html, n.innerStart, n.innerEnd)).filter(k => !k.implied && k.name === 'input' && !inTemplate(k) && (scanTag(html.slice(k.tagStart, k.openEnd + 1)).attrs.find(a => a.lower === 'name') || {}).value === '_redirect');
    const open = setAttr(html.slice(n.tagStart, n.openEnd + 1), 'x-submit', to || p.submit === false ? null : '');
    let inner = '', at = n.innerStart;
    for (const k of hids.sort((a, b) => a.tagStart - b.tagStart)) { inner += html.slice(at, k.tagStart); at = k.closeEnd; }
    inner += html.slice(at, n.innerEnd);
    if (to) inner = '<input type="hidden" name="_redirect" value="' + escAttr(to) + '">' + inner;
    const next = open + inner + html.slice(n.innerEnd, n.closeEnd), src = html.slice(n.tagStart, n.closeEnd);
    if (next === src) return { status: 'noop', file: rel };
    return write(new Map([[file, html.slice(0, n.tagStart) + next + html.slice(n.closeEnd)]]), { region: next });
  }
  // A button that goes to a page becomes a link styled as a button, and back again.
  if (p.op === 'linkbutton') {
    const no = { status: 'error', reason: 'This can\'t be changed here. Ask your AI to change it.' };
    const to = p.to === 'a' ? 'a' : p.to === 'button' ? 'button' : null;
    if (!to || n.name !== (to === 'a' ? 'button' : 'a') || p.instance || inTemplate(n) || n.void) return no;
    const open = html.slice(n.tagStart, n.openEnd + 1), close = html.slice(n.innerEnd, n.closeEnd);
    if (!new RegExp('^</' + n.name + '\\s*>$', 'i').test(close)) return no;
    const href = to === 'a' ? String(p.href || '/').trim() : null;
    if (to === 'a' && (!href || /[\s"'<>`\\]/.test(href) || attrRefusal('href', href, 'a', true))) return { status: 'error', reason: 'That address can\'t be used here.' };
    const why = placeRefusal(n.parent, to); if (why) return { status: 'error', reason: why };
    const drop = to === 'a' ? /^(role|:href|x-bind:href|type|popovertarget|popovertargetaction|disabled|form|formaction|formmethod|formtarget|formnovalidate|name|value|x-toast(\..*)?)$/ : /^(href|target|rel|download|hreflang|ping|referrerpolicy|role)$/;
    let root = '<' + to;
    for (const a of scanTag(open).attrs) if (!drop.test(a.lower)) root += ' ' + open.slice(a.start, a.end).trim();
    if (to === 'a') root += ' href="' + escAttr(href) + '" role="button"';
    const made = root + '>' + html.slice(n.innerStart, n.innerEnd) + '</' + to + '>';
    return write(new Map([[file, html.slice(0, n.tagStart) + made + html.slice(n.closeEnd)]]), { region: made });
  }
  if (p.op === 'retag') {
    const no = { status: 'error', reason: 'This can\'t be replaced here. Ask your AI to change it.' };
    if (p.instance || /^x-/.test(n.name) || NOT_COPY.test(n.name) || inTemplate(n) || n.name === 'svg' || n.name === 'math' || inForeign(n)) return no;
    const open = html.slice(n.tagStart, n.openEnd + 1), close = n.void ? '' : html.slice(n.innerEnd, n.closeEnd);
    if (!n.void && !new RegExp('^</' + escapeReg(n.name) + '\\s*>$', 'i').test(close)) return no;
    const inner = n.void ? '' : html.slice(n.innerStart, n.innerEnd), made = catalogMarkup(p, html, inner);
    if (!made) return { status: 'error', reason: 'malformed edit' };
    if (made.linked && component) return { status: 'error', reason: 'This has parts that open each other, and every copy of a component would share them. Ask your AI to make the change.' };
    const kids = n.void ? [] : allElements(parseHTML(html, n.innerStart, n.innerEnd)).filter(k => !k.implied);
    if (inner.trim() && made.holds === 'none') return { status: 'error', reason: 'That can\'t hold what\'s inside this, so it would be lost. Ask your AI to make the change.' };
    if (made.holds === 'text' && kids.some(k => !PHRASING.has(k.name) && !/^x-/.test(k.name))) return { status: 'error', reason: 'That holds only text, and this has more inside it. Ask your AI to make the change.' };
    const m = made.markup.match(/^<([a-z][a-z0-9-]*)([^>]*)>/);
    const why = placeRefusal(n.parent, m[1]); if (why) return { status: 'error', reason: why };
    if (ONLY_CHILDREN[n.name] && m[1] !== n.name && kids.length) return { status: 'error', reason: 'What\'s inside this belongs only in a ' + n.name + ', so it would break. Ask your AI to make the change.' };
    const own = scanTag(open).attrs;
    if (own.some(a => /^(x-text|x-html|x-markdown|x-icon|x-svg|x-code|x-chart|x-for|x-if)(\.|$)/.test(a.lower)) && (made.holds === 'none' || made.nested)) return { status: 'error', reason: 'What\'s inside this is filled in by the page, so it can\'t be replaced with that. Ask your AI to make the change.' };
    if (made.nested && own.some(a => DIRECTIVE(a.lower))) return { status: 'error', reason: 'This has its own behavior, which would land on the wrong part. Ask your AI to make the change.' };
    if (/^(a|button)$/.test(m[1]) && kids.some(k => /^(a|button|input|select|textarea)$/.test(k.name))) return { status: 'error', reason: 'Links and buttons can\'t go inside each other.' };
    let root = m[0];
    for (const a of own) {
      if (a.lower === 'class') { const have = (attrOf(root, 'class') || '').split(/\s+/).filter(Boolean); for (const c of decodeEntities(a.value || '', true).split(/\s+/)) if (c && !have.includes(c)) have.push(c); root = setAttr(root, 'class', have.join(' ')); }
      else if (attrOf(root, a.lower) == null) root = root.slice(0, -1) + open.slice(a.start, a.end) + '>';
      else if (a.lower !== 'type' && a.lower !== 'role') root = removeAttr(root, a.lower).slice(0, -1) + open.slice(a.start, a.end) + '>';
    }
    const out = root + made.markup.slice(m[0].length);
    if (out === markup) return { status: 'noop', file: rel };
    return done(new Map([[file, html.slice(0, n.tagStart) + out + html.slice(n.closeEnd)]]), { markup: out });
  }
  if (p.op === 'up' || p.op === 'down') {
    const sibs = n.parent.children.filter(k => !k.implied), i = sibs.indexOf(n), o = sibs[p.op === 'up' ? i - 1 : i + 1];
    if (!o) return { status: 'error', reason: p.op === 'up' ? 'It\'s already first.' : 'It\'s already last.' };
    const [a, b] = p.op === 'up' ? [o, n] : [n, o], as = titleStart(html, a), bs = titleStart(html, b);
    return done(new Map([[file, html.slice(0, as) + html.slice(bs, b.closeEnd) + html.slice(a.closeEnd, bs) + html.slice(as, a.closeEnd) + html.slice(b.closeEnd)]]), { sib: o.name });
  }
  if (p.op === 'component') {
    const name = String(p.name || '').trim().toLowerCase();
    if (!NEW_COMPONENT.test(name) || name.length > 40) return { status: 'error', reason: 'Use lowercase letters, numbers, and dashes for the name, like feature-card.' };
    if (p.instance || /^x-/.test(n.name)) return { status: 'error', reason: 'This is already a component.' };
    const target = join(root, 'components', name + '.html');
    if (existsSync(target) || componentFile(name, manifest)) return { status: 'error', reason: `There's already a component called ${name}.` };
    const tag = `<x-${name}></x-${name}>`;
    return done(new Map([[file, html.slice(0, n.tagStart) + tag + html.slice(n.closeEnd)], [target, reindent(markup, at.indent, '') + '\n']]), { created: relKey(relative(root, target)), markup: tag });
  }
  if (p.op === 'detach') {
    if (!p.instance) return { status: 'error', reason: 'This isn\'t a component copy.' };
    const cf = componentFile(p.instance.name, manifest);
    if (!cf) return { status: 'error', reason: 'The component\'s file wasn\'t found.' };
    const body = readFileSync(cf, 'utf8').trim();
    if (scanTag(found.match.open).attrs.length || /\$modify\(/.test(body)) return { status: 'error', reason: 'This copy has its own settings, so detaching it needs care. Ask your AI to detach it.' };
    return done(new Map([[file, html.slice(0, n.tagStart) + reindent(body, '', at.indent) + html.slice(n.closeEnd)]]));
  }
  return { status: 'error', reason: 'malformed edit' };
}
// Images the bar uploads: a project folder (made if new) that isn't hidden, node_modules or render output.
const IMAGE_EXT = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.avif', '.svg', '.ico']);
const VIDEO_EXT = new Set(['.mp4', '.webm', '.ogv', '.mov']);
const AUDIO_EXT = new Set(['.mp3', '.wav', '.ogg', '.oga', '.m4a', '.aac', '.opus', '.flac', '.weba']);
const UPLOAD_EXT = new Set([...IMAGE_EXT, ...VIDEO_EXT, ...AUDIO_EXT]);
const folderRefusal = (folder) => typeof folder !== 'string' || folder.length > 200 || !folder.split('/').every(s => /^[\w][\w .-]*$/.test(s) && !/[. ]$/.test(s) && s.toLowerCase() !== 'node_modules');
function saveUpload(name, folder, data, manifest) {
  const ext = extname(String(name || '')).toLowerCase();
  if (!UPLOAD_EXT.has(ext)) return { status: 'error', reason: 'Only images, videos, and audio can be added here (like PNG, JPEG, SVG, MP4, or MP3).' };
  folder = String(folder || '').replace(/^\/+|\/+$/g, '');
  if (folderRefusal(folder)) return { status: 'error', reason: 'That folder name can\'t be used.' };
  const dir = join(root, folder);
  if (inRenderOutput(dir, manifest)) return { status: 'error', reason: 'That folder is generated by the render, so files there would be lost.' };
  let probe = dir; while (!existsSync(probe)) probe = dirname(probe);
  const preal = relative(realRoot(), realpathSync.native(probe));
  if ((preal && outside(preal)) || hiddenSegment(preal)) return { status: 'error', reason: 'That folder resolves outside the project.' };
  makeDir(dir);
  const rdir = relative(realRoot(), realpathSync.native(dir));
  if (outside(rdir) || hiddenSegment(rdir)) return { status: 'error', reason: 'That folder resolves outside the project.' };
  const base = basename(String(name), extname(String(name))).toLowerCase().normalize('NFKD').replace(/[^\w.-]+/g, '-').replace(/^[-.]+|[-.]+$/g, '').slice(0, 80) || 'image';
  let file, i = 1;
  for (;;) {
    file = join(dir, base + (i > 1 ? '-' + i : '') + ext);
    if (!existsSync(file)) break;
    if (readFileSync(file).equals(data)) break;
    i++;
  }
  const rel = relKey(relative(root, file));
  if (!existsSync(file)) {
    quietPaths.set(rel, Date.now() + 3000);
    const tmp = file + `.mnfst-edit-${process.pid}-${Date.now()}.tmp`;
    writeFileSync(tmp, data); renameSync(tmp, file);
    console.log(`[mnfst-run] file added at ${rel}`);
  }
  return { status: 'ok', path: rel };
}
// Folders that hold images, most first, for choosing where an upload goes.
function imageFolders(manifest) {
  const out = [];
  let seen = 0;
  const walk = (dir, depth) => {
    if (depth > 5 || ++seen > 2000) return;
    let entries; try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return; }
    let images = 0;
    for (const e of entries) {
      if (e.name.startsWith('.') || e.name === 'node_modules') continue;
      if (e.isDirectory()) { const d = join(dir, e.name); if (!inRenderOutput(d, manifest)) walk(d, depth + 1); }
      else if (IMAGE_EXT.has(extname(e.name).toLowerCase())) images++;
    }
    const rel = relKey(relative(root, dir));
    if (images && rel) out.push({ path: rel, images });
  };
  walk(root, 0);
  return out.sort((a, b) => b.images - a.images || a.path.localeCompare(b.path)).slice(0, 30);
}
// Opens a project file in the developer's editor: MNFST_EDITOR, else the first of these on PATH, else the OS default app.
// Editors by command on PATH, then (macOS) by the launcher inside an installed app.
const EDITORS = [['code', 'goto', 'VS Code'], ['cursor', 'goto', 'Cursor'], ['windsurf', 'goto', 'Windsurf'], ['zed', 'colon', 'Zed'], ['subl', 'colon', 'Sublime Text']];
const MAC_APP = { 'VS Code': 'Visual Studio Code', Cursor: 'Cursor', Windsurf: 'Windsurf', Zed: 'Zed', 'Sublime Text': 'Sublime Text' };
// A running editor takes the file without coming forward, so bring it to the front (macOS).
function bringForward(name) {
  if (process.platform !== 'darwin' || !MAC_APP[name]) return;
  try { const c = spawn('open', ['-a', MAC_APP[name]], { detached: true, stdio: 'ignore' }); c.on('error', () => { }); c.unref(); } catch { }
}
const MAC_EDITORS = [
  ['Cursor.app/Contents/Resources/app/bin/cursor', 'goto', 'Cursor'],
  ['Visual Studio Code.app/Contents/Resources/app/bin/code', 'goto', 'VS Code'],
  ['Windsurf.app/Contents/Resources/app/bin/windsurf', 'goto', 'Windsurf'],
  ['Zed.app/Contents/MacOS/cli', 'colon', 'Zed'],
  ['Sublime Text.app/Contents/SharedSupport/bin/subl', 'colon', 'Sublime Text']
];
function editorStyle(cmd) { const b = basename(cmd).toLowerCase(); return /code|cursor|windsurf/.test(b) ? 'goto' : /zed|subl|^cli$/.test(b) ? 'colon' : 'plain'; }
let editorPick;
function pickEditor() {
  if (editorPick !== undefined) return editorPick;
  editorPick = null;
  // MNFST_EDITOR, VISUAL or EDITOR ("code --wait" works; terminal editors like vim can't open from a background server).
  const env = (process.env.MNFST_EDITOR || process.env.VISUAL || process.env.EDITOR || '').trim().split(/\s+/).filter(a => a && a !== '--wait' && a !== '-w');
  if (env.length && !/^(vi|vim|nvim|nano|emacs|pico|ed|micro|hx)$/.test(basename(env[0]))) return (editorPick = [env[0], editorStyle(env[0]), basename(env[0]), env.slice(1)]);
  for (const [cmd, style, name] of EDITORS) { try { execFileSync(process.platform === 'win32' ? 'where' : 'which', [cmd], { stdio: 'ignore' }); return (editorPick = [cmd, style, name]); } catch { } }
  if (process.platform === 'darwin') {
    for (const dir of ['/Applications', join(homedir(), 'Applications')]) for (const [rel, style, name] of MAC_EDITORS) {
      const bin = join(dir, rel); if (existsSync(bin)) return (editorPick = [bin, style, name]);
    }
  }
  return editorPick;
}
function openInEditor(rel, line) {
  const file = resolveRel(rel);
  if (!file || !isFile(file) || writeRefusal(file, 'any')) return { status: 'error', reason: 'That file can\'t be opened from here.' };
  // Windows opens through cmd, which would run these
  if (process.platform === 'win32' && /[&|<>^%!"]/.test(file)) return { status: 'error', reason: 'That file can\'t be opened from here.' };
  const at = Number.isInteger(line) && line > 0 ? line : 1, pick = pickEditor();
  let cmd, args, name;
  if (pick) { const [c, style, n, extra = []] = pick; cmd = c; name = n; args = [...extra, ...(style === 'goto' ? ['-g', `${file}:${at}`] : style === 'colon' ? [`${file}:${at}`] : [file])]; }
  else if (process.platform === 'darwin') { cmd = 'open'; args = ['-t', file]; name = 'your text editor'; }
  else if (process.platform === 'win32') { cmd = 'cmd'; args = ['/c', 'start', '', file]; name = 'the default app'; }
  else { cmd = 'xdg-open'; args = [file]; name = 'the default app'; }
  return new Promise(resolve => {
    let c;
    try { c = spawn(cmd, args, { detached: true, stdio: 'ignore', shell: process.platform === 'win32' && cmd !== 'cmd' }); }
    catch (e) { return resolve({ status: 'error', reason: `Couldn't open ${name}: ${e.message}` }); }
    const ok = () => { c.unref(); bringForward(name); resolve({ status: 'ok', editor: name }); };
    const timer = setTimeout(ok, 1500);
    c.on('error', (e) => { clearTimeout(timer); resolve({ status: 'error', reason: `Couldn't open ${name}: ${e.message}` }); });
    c.on('exit', (code) => { clearTimeout(timer); code ? resolve({ status: 'error', reason: `Couldn't open ${name} (exit ${code}). Set MNFST_EDITOR to your editor's command.` }) : ok(); });
  });
}
function pageTarget(p, manifest, referer) {
  if (p.file !== undefined) {
    if (typeof p.file !== 'string' || !p.file || /\0/.test(p.file)) return { error: `x-edit="${p.region}": this page is not a source file mnfst-run can write` };
    const file = safeResolve('/' + p.file);
    const why = file ? pageRefusal(file, manifest) : 'outside the project';
    return why ? { error: `refused: ${p.file}: ${why}` } : { file: canonical(file) };
  }
  const indexFile = join(root, 'index.html');
  let from = null;
  try { if (referer) from = servedFile(decodeURIComponent(new URL(referer).pathname)); } catch { }
  if (!referer && otherPages(manifest)) return { error: `x-edit="${p.region}": this page's Edit module does not name its page's file, and the project has other pages than index.html; update mnfst and reload` };
  if (from && from !== indexFile) return { error: `x-edit="${p.region}": this page is ${relKey(relative(root, from))}, but its Edit module writes every page into index.html; update mnfst and reload` };
  const why = isFile(indexFile) && pageRefusal(indexFile, manifest);
  return why ? { error: `refused: index.html: ${why}` } : { file: indexFile };
}
// Component files: the first top-level element, then paths through element children.
function navigateToNode(html, path) {
  const doc = parseHTML(html);
  let node = kidsOf(html, doc)[0]; if (!node) return null;
  if (!path) return node;
  for (const i of path.split('.').map(Number)) { node = kidsOf(html, node)[i]; if (!node) return null; }
  return node;
}
// A project-relative path from manifest.json ("components/x.html", "/data/a.csv").
const resolveRel = (rel) => safeResolve('/' + String(rel).replace(/^\/+/, ''));
// A component the project declares: a manifest.json entry (matched by file name, as the
// client names components by tag), or the convention components/<name>.html.
const COMPONENT_NAME = /^[\w-]+(\/[\w-]+)*$/;
function resolveComponentFile(manifest, name) {
  if (typeof name !== 'string' || !COMPONENT_NAME.test(name)) return null;
  const all = [...(manifest.preloadedComponents || []), ...(manifest.components || [])];
  const listed = all.find(p => String(p).split('/').pop().replace('.html', '') === name.split('/').pop());
  if (listed) { const rel = String(listed).replace(/^\/+/, ''); return /(^|\/)\.\.?(\/|$)/.test(rel) ? null : rel; }
  // Convention component: components/<name>.html needs no manifest entry.
  const rel = 'components/' + name + '.html';
  const file = safeResolve('/' + rel);
  return file && isFile(file) ? rel : null;
}

// Theme var write: rewrite (or append) a single `--var: value;` in the target CSS file.
// Global vars go to the theme stylesheet the page links (else the default path);
// a patch may name another stylesheet the page links. Surgical — rewrites the existing declaration in place, else
// appends into the first :root{} block, else creates one.
const DEFAULT_THEME_FILE = 'styles/core/manifest.theme.css';
// A custom-property value must stay inside its declaration. A small tokenizer: strings
// and url(...) are opaque, so ; { } and comment openers are refused only outside them.
// Script schemes in url() and expression() are refused anywhere; data: urls only as images.
function themeValueRefusal(v) {
  const s = String(v == null ? '' : v);
  if (!s.trim()) return 'empty';
  if (/expression\s*\(/i.test(s)) return 'expression()';
  if (/`|\$\(/.test(s)) return 'contains ` or $(';
  const stack = [];
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (ch === '"' || ch === "'") {
      let j = i + 1;
      for (; j < s.length && s[j] !== ch; j++) { if (s[j] === '\\') j++; else if (s[j] === '\n') return 'unbalanced quotes'; }
      if (j >= s.length) return 'unbalanced quotes';
      i = j; continue;
    }
    if (/^url\(/i.test(s.slice(i, i + 4)) && !/[\w-]/.test(s[i - 1] || '')) {
      let j = i + 4, q = null, body = '';
      for (; j < s.length; j++) {
        const c = s[j];
        if (q) { if (c === '\\') { body += s[++j] || ''; continue; } if (c === q) { q = null; continue; } body += c; continue; }
        if (c === '"' || c === "'") { q = c; continue; }
        if (c === ')') break;
        body += c;
      }
      if (j >= s.length) return 'unterminated url()';
      const u = body.replace(/[\u0000-\u0020\u007f]/g, '').toLowerCase();
      if (/^(javascript|vbscript):/.test(u)) return 'script URL';
      if (u.startsWith('data:') && !u.startsWith('data:image/')) return 'data URL';
      i = j; continue;
    }
    if (ch === ';' || ch === '{' || ch === '}' || ch === '\\') return `contains ${ch}`;
    if (s.startsWith('/*', i) || s.startsWith('<!--', i) || s.startsWith('</', i)) return 'contains a comment or markup';
    if (ch === '(' || ch === '[') stack.push(ch);
    else if (ch === ')' || ch === ']') { if (stack.pop() !== (ch === ')' ? '(' : '[')) return 'unbalanced brackets'; }
  }
  return stack.length ? 'unbalanced brackets' : null;
}
// Stylesheets a theme edit may write: the default theme file and stylesheets index.html links.
// The theme stylesheet index.html links (manifest.theme.css, wherever it lives), else the framework's default path.
function defaultThemeFile() {
  let html = '';
  try { html = readFileSync(join(root, 'index.html'), 'utf8'); } catch { return DEFAULT_THEME_FILE; }
  for (const n of allElements(parseHTML(html))) {
    if (n.implied || n.name !== 'link') continue;
    const open = openOf(html, n), href = String(attrOf(open, 'href') || '').trim().split(/[?#]/)[0];
    if (!/(^|\s)stylesheet(\s|$)/i.test(attrOf(open, 'rel') || '') || /^[a-z][\w+.-]*:|^\/\//i.test(href)) continue;
    if (basename(href) === 'manifest.theme.css') { const rel = posix.normalize(href.replace(/^\/+/, '')); if (!rel.startsWith('..')) return rel; }
  }
  return DEFAULT_THEME_FILE;
}
function themeTargets() {
  const out = new Set([DEFAULT_THEME_FILE, defaultThemeFile()]);
  let html = '';
  try { html = readFileSync(join(root, 'index.html'), 'utf8'); } catch { return out; }   // read off-batch: not a base-checked input
  const add = (href) => {
    const h = String(href || '').trim().split(/[?#]/)[0];
    if (!h || /^[a-z][\w+.-]*:|^\/\//i.test(h)) return;   // other origins and schemes
    const rel = posix.normalize(h.replace(/^\/+/, ''));
    if (!rel.startsWith('..')) out.add(rel);
  };
  for (const n of allElements(parseHTML(html))) {
    if (n.implied) continue;
    const open = openOf(html, n);
    if (n.name === 'link' && /(^|\s)stylesheet(\s|$)/i.test(attrOf(open, 'rel') || '')) add(attrOf(open, 'href'));
  }
  return out;
}
// Why a scoped theme value is not written to a stylesheet, for the case at hand
function scopedThemeRefusal(p) {
  const what = `scoped value ${p.scope}:${p.var}`;
  for (const rel of Object.keys(baseHashes()).filter(f => /\.html?$/i.test(f))) {
    const file = safeResolve('/' + rel); if (!file) continue;
    let html = ''; try { html = readFileSync(file, 'utf8'); } catch { continue; }
    if (locateEditEl(html, p.scope)) return `${what} applies on its scope element (x-edit="${p.scope}" in ${rel}): it is written there as an inline style edit, not to a stylesheet, which would apply it site-wide`;
  }
  return `${what}: no source file mnfst-run can write holds x-edit="${p.scope}" (generated content, or not on any page), and a stylesheet would apply it site-wide`;
}
function writeThemeVar(p) {
  if (!/^--[\w-]+$/.test(p.var || '')) return { region: p.var, status: 'error', reason: 'bad var name' };
  // A scoped value applies on its scope element: the page writes it there (its inline style).
  // One sent here has no element mnfst-run can address; a stylesheet would apply it site-wide.
  if (p.scope) return { region: `${p.scope}:${p.var}`, status: 'error', reason: scopedThemeRefusal(p) };
  const rel = posix.normalize(String(p.file || defaultThemeFile()).replace(/^\/+/, ''));
  if (!themeTargets().has(rel)) return { region: p.var, status: 'error', reason: `${rel} is not a stylesheet this page links` };
  const file = safeResolve('/' + rel);
  if (!file) return { region: p.var, status: 'error', reason: `path outside root: ${rel}` };
  // No theme stylesheet of the project's own: the fallback path is written only when it exists
  if (!p.file && rel === DEFAULT_THEME_FILE && defaultThemeFile() === DEFAULT_THEME_FILE && !vexists(file))
    return { region: p.var, status: 'error', reason: `theme value ${p.var}: no local manifest.theme.css is linked from index.html (a CDN copy can't be written); link your project's own manifest.theme.css` };
  const refused = writeRefusal(file, 'css'); if (refused) return { region: p.var, status: 'error', reason: `refused: ${refused}` };
  const why = themeValueRefusal(p.value);
  if (why) return { region: p.var, status: 'error', reason: `value refused (${why})` };
  const value = String(p.value).trim();
  let css = vexists(file) ? vread(file) : '';
  const decl = `${p.var}: ${value};`;
  const head = new RegExp(`(^|[\\s;{])${escapeReg(p.var)}\\s*:`).exec(css);
  if (head) {
    // The declaration ends at the first ; or } outside strings and url(), as CSS reads it.
    const from = head.index + head[0].length;
    let i = from;
    for (; i < css.length; i++) {
      const ch = css[i];
      if (ch === '"' || ch === "'") { for (i++; i < css.length && css[i] !== ch; i++) if (css[i] === '\\') i++; continue; }
      if (/^url\(/i.test(css.slice(i, i + 4))) { const e = css.indexOf(')', i); i = e < 0 ? css.length : e; continue; }
      if (ch === ';' || ch === '}') break;
    }
    css = css.slice(0, from) + ' ' + value + (css[i] === ';' ? '' : ';') + css.slice(i);
  } else if (/:root\s*[^{]*\{/.test(css)) css = css.replace(/(:root\s*[^{]*\{)/, (m) => `${m}\n    ${decl}`);
  else css = `:root {\n    ${decl}\n}\n${css}`;
  vwrite(file, css);
  return { region: `${p.scope ? p.scope + ':' : ''}${p.var}`, status: 'written', file: rel };
}
// The preview bar's theme editor: custom properties in the theme stylesheet, light (:root) and dark (.dark,
// [data-theme=dark] or a prefers-color-scheme: dark query), read and rewritten in place.
function themeBlocks(css) {
  const blank = css.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' ')), blocks = [], stack = [];
  let from = 0;
  for (let i = 0; i < blank.length; i++) {
    const ch = blank[i];
    if (ch === '"' || ch === "'") { for (i++; i < blank.length && blank[i] !== ch; i++) if (blank[i] === '\\') i++; continue; }
    if (ch === ';') from = i + 1;
    else if (ch === '{') { stack.push({ sel: blank.slice(from, i).trim(), open: i }); from = i + 1; }
    else if (ch === '}') {
      const b = stack.pop(); from = i + 1;
      if (!b || /^@/.test(b.sel)) continue;
      const outer = stack.map(x => x.sel).join(' '), sel = b.sel.split(',').map(x => x.trim());
      if (stack.some(x => /^@(media|supports|container)\b/.test(x.sel) && !/prefers-color-scheme/.test(x.sel))) continue;
      const dark = /prefers-color-scheme\s*:\s*dark/.test(outer) || sel.some(x => /^(html|:root)?(\.dark|\[data-theme=["']?dark["']?\])$/.test(x));
      const light = !dark && sel.some(x => /^(:root|html|:host)$/.test(x));
      if (!dark && !light) continue;
      const decls = [], body = blank.slice(b.open + 1, i), re = /(^|[;\s])(--[\w-]+)\s*:/g;
      let m;
      while ((m = re.exec(body))) {
        const vs = b.open + 1 + m.index + m[0].length;
        let j = vs, depth = 0;
        for (; j < i; j++) {
          const c = blank[j];
          if (c === '"' || c === "'") { for (j++; j < i && blank[j] !== c; j++) if (blank[j] === '\\') j++; continue; }
          if (c === '(') depth++; else if (c === ')') depth--; else if (c === ';' && depth <= 0) break;
        }
        decls.push({ name: m[2], start: vs, end: j, value: css.slice(vs, j).trim() });
        re.lastIndex = j - (b.open + 1);
      }
      blocks.push({ scope: dark ? 'dark' : 'light', open: b.open, close: i, decls });
    }
  }
  return blocks;
}
// Google Fonts: the family list (cached a day), and installing one into the project as self-hosted files.
const FONT_LIST_CACHE = join(tmpdir(), 'mnfst-run', 'google-fonts.json');
let fontList = null;
async function googleFonts() {
  if (fontList) return fontList;
  try { const st = statSync(FONT_LIST_CACHE); if (Date.now() - st.mtimeMs < 864e5) return (fontList = JSON.parse(readFileSync(FONT_LIST_CACHE, 'utf8'))); } catch { }
  const r = await fetch('https://fonts.google.com/metadata/fonts', { signal: AbortSignal.timeout(15000) });
  if (!r.ok) throw new Error('Google Fonts didn\'t answer.');
  const t = await r.text(), d = JSON.parse(t.slice(t.indexOf('{')));
  fontList = d.familyMetadataList.filter(f => f.isOpenSource !== false && !f.isBrandFont)
    .sort((a, b) => a.popularity - b.popularity)
    .map(f => {
      const w = f.axes && f.axes.find(a => a.tag === 'wght');
      return w ? { f: f.family, c: f.category, w: [w.min, w.max], v: 1 } : { f: f.family, c: f.category, w: Object.keys(f.fonts || {}).filter(k => /^\d+$/.test(k)).map(Number).sort((a, b) => a - b) };
    });
  try { mkdirSync(dirname(FONT_LIST_CACHE), { recursive: true }); writeFileSync(FONT_LIST_CACHE, JSON.stringify(fontList)); } catch { }
  return fontList;
}
const FONT_FALLBACK = { 'Serif': 'ui-serif, Georgia, serif', 'Monospace': 'ui-monospace, SFMono-Regular, Menlo, monospace', 'Handwriting': 'cursive' };
let fontBusy = false;
async function installFont(p, manifest) {
  if (p && p.op === 'remove') return removeFont(p);
  if (fontBusy) return { status: 'error', reason: 'Another font is still being added. Try again in a moment.' };
  fontBusy = true;
  try { return await installFontNow(p, manifest); } finally { fontBusy = false; }
}
async function installFontNow(p, manifest) {
  const list = await googleFonts(), meta = list.find(x => x.f === (p && p.family));
  if (!meta || !/^[A-Za-z0-9][A-Za-z0-9 ]{0,60}$/.test(meta.f)) return { status: 'error', reason: 'That font isn\'t in Google Fonts.' };
  const t = themeFileOf(); if (t.error) return { status: 'error', reason: t.error };
  const refused = writeRefusal(t.file, 'css'); if (refused) return { status: 'error', reason: refused };
  // A variable font's weight axis comes as [min, max]; a static font lists its weights.
  const variable = meta.w.length === 2 && meta.v;
  const axis = meta.w.length ? ':wght@' + (variable ? meta.w[0] + '..' + meta.w[1] : meta.w.join(';')) : '';
  const url = 'https://fonts.googleapis.com/css2?family=' + encodeURIComponent(meta.f).replace(/%20/g, '+') + axis + '&display=swap';
  const r = await fetch(url, { signal: AbortSignal.timeout(15000), headers: { 'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36' } });
  if (!r.ok) return { status: 'error', reason: 'Google Fonts didn\'t send that font.' };
  const css = await r.text(), faces = [];
  for (const m of css.matchAll(/(?:\/\*\s*([^*]+?)\s*\*\/\s*)?@font-face\s*{([^}]*)}/g)) {
    const body = m[2], src = (body.match(/url\((https:\/\/fonts\.gstatic\.com\/[^)]+\.woff2)\)/) || [])[1];
    if (!src || /font-style:\s*italic/.test(body)) continue;
    faces.push({ subset: (m[1] || '').trim(), src, weight: ((body.match(/font-weight:\s*([^;]+);/) || [])[1] || '400').trim(), range: ((body.match(/unicode-range:\s*([^;]+);/) || [])[1] || '').trim() });
  }
  const named = faces.filter(x => x.subset && !/^\[\d+\]$/.test(x.subset)), use = named.length ? named : faces;
  if (!use.length) return { status: 'error', reason: 'Google Fonts didn\'t send that font.' };
  // Folder: where the theme already loads fonts from, else assets/fonts (or fonts/ without an assets folder).
  const theme = readFileSync(t.file, 'utf8'), tdir = dirname(t.file);
  const faceOf = (fam) => new RegExp('\\n*@font-face\\s*{[^}]*font-family:\\s*[\'"]?' + fam.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '[\'"]?\\s*;[^}]*}', 'g');
  const fresh = !faceOf(meta.f).test(theme);
  const seen = (theme.match(/url\(\s*['"]?([^'")]+\.(?:woff2?|ttf|otf))/i) || [])[1];
  let dir = seen && !/^(https?:)?\/\//.test(seen) ? (seen.startsWith('/') ? join(root, dirname(seen)) : join(tdir, dirname(seen))) : join(root, existsSync(join(root, 'assets')) && statSync(join(root, 'assets')).isDirectory() ? 'assets/fonts' : 'fonts');
  const rdir = relative(root, dir); if (outside(rdir) || folderRefusal(relKey(rdir)) || inRenderOutput(dir, manifest)) dir = join(root, 'assets/fonts');
  const slug = meta.f.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  const many = new Set(use.map(x => x.weight)).size > 1;
  const files = new Map(), indent = (theme.match(/\n([ \t]+)--/) || [])[1] || '    ';
  const rules = [];
  for (const face of use) {
    const name = slug + (many ? '-' + face.weight.replace(/\s+/g, '-') : '') + (use.length > 1 && face.subset ? '-' + face.subset.replace(/[^\w-]+/g, '') : '') + '.woff2';
    const fr = await fetch(face.src, { signal: AbortSignal.timeout(20000) });
    if (!fr.ok) return { status: 'error', reason: 'Couldn\'t download the font files.' };
    files.set(join(dir, name), Buffer.from(await fr.arrayBuffer()));
    const href = relKey(relative(tdir, join(dir, name)));
    rules.push('@font-face {\n' + indent + 'font-family: \'' + meta.f + '\';\n' + indent + 'src: url(\'' + href + '\') format(\'woff2\');\n' + indent + 'font-weight: ' + face.weight + ';\n' + indent + 'font-display: swap;' + (face.range && use.length > 1 ? '\n' + indent + 'unicode-range: ' + face.range + ';' : '') + '\n}');
  }
  let probe = dir; while (!existsSync(probe)) probe = dirname(probe);
  const preal = relative(realRoot(), realpathSync.native(probe));
  if ((preal && outside(preal)) || hiddenSegment(preal)) return { status: 'error', reason: 'That folder resolves outside the project.' };
  makeDir(dir);
  const rreal = relative(realRoot(), realpathSync.native(dir));
  if (outside(rreal) || hiddenSegment(rreal)) return { status: 'error', reason: 'That folder resolves outside the project.' };
  for (const [file, data] of files) {
    quietPaths.set(relKey(relative(root, file)), Date.now() + 3000);
    const tmp = file + `.mnfst-edit-${process.pid}-${Date.now()}.tmp`;
    writeFileSync(tmp, data); renameSync(tmp, file);
  }
  // The theme as it is now (it may have changed during the downloads), without this family's old rules.
  const now = readFileSync(t.file, 'utf8').replace(faceOf(meta.f), (rule) => /font-style:\s*(italic|oblique)/.test(rule) ? rule : '');
  const nl = /\r\n/.test(now) ? '\r\n' : '\n';
  commitFiles(new Map([[t.file, now.replace(/\s*$/, '') + nl + nl + rules.join(nl + nl).replace(/\n/g, nl) + nl]]));
  console.log(`[mnfst-run] font ${meta.f} added to ${relKey(relative(root, dir))}`);
  const stack = (/\s/.test(meta.f) ? '\'' + meta.f + '\'' : meta.f) + ', ' + (FONT_FALLBACK[meta.c] || 'ui-sans-serif, system-ui, sans-serif');
  return { status: 'written', file: t.rel, family: meta.f, stack, folder: relKey(relative(root, dir)), ...(fresh ? { fresh: true } : {}) };
}
// Undoing a newly added font: its rules and files go, unless the theme still uses it.
function removeFont(p) {
  const fam = p && p.family;
  if (typeof fam !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9 ]{0,60}$/.test(fam)) return { status: 'error', reason: 'malformed request' };
  const t = themeFileOf(); if (t.error) return { status: 'error', reason: t.error };
  const refused = writeRefusal(t.file, 'css'); if (refused) return { status: 'error', reason: refused };
  const theme = readFileSync(t.file, 'utf8'), esc = fam.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const faces = new RegExp('\\n*@font-face\\s*{[^}]*font-family:\\s*[\'"]?' + esc + '[\'"]?\\s*;[^}]*}', 'g');
  const rules = theme.match(faces) || []; if (!rules.length) return { status: 'noop' };
  const rest = theme.replace(faces, '');
  if (new RegExp('(^|[\\s,:\'"])' + esc + '([\'"]|\\s*[,;])').test(rest)) return { status: 'noop' };
  const tdir = dirname(t.file), gone = [];
  for (const r of rules) for (const m of r.matchAll(/url\(\s*['"]?([^'")]+\.woff2)['"]?\s*\)/g)) {
    if (/^(https?:)?\/\//.test(m[1]) || rest.includes(m[1])) continue;
    const file = m[1].startsWith('/') ? join(root, m[1]) : join(tdir, m[1]), rel = relative(root, file);
    if (outside(rel) || hiddenSegment(rel) || !isFile(file)) continue;
    let real = ''; try { real = realpathSync(file); } catch { continue; }
    if (outside(relative(realRoot(), real))) continue;
    gone.push(file);
  }
  const nl = /\r\n/.test(theme) ? '\r\n' : '\n';
  commitFiles(new Map([[t.file, rest.replace(/\s*$/, '') + nl]]));
  for (const f of gone) { quietPaths.set(relKey(relative(root, f)), Date.now() + 3000); try { unlinkSync(f); } catch { } }
  for (const d of new Set(gone.map(f => dirname(f)))) try { if (d !== root && !readdirSync(d).length) { quietPaths.set(relKey(relative(root, d)), Date.now() + 3000); rmdirSync(d); } } catch { }
  return { status: 'written', file: t.rel, removed: gone.length };
}
function themeFileOf() {
  const rel = defaultThemeFile(), file = safeResolve('/' + rel);
  if (!file || !isFile(file)) return { error: 'This project has no theme stylesheet of its own (manifest.theme.css linked from index.html), so the theme can\'t be edited here.' };
  return { rel, file };
}
function themeList() {
  const t = themeFileOf(); if (t.error) return { status: 'error', reason: t.error };
  const vars = new Map();
  for (const b of themeBlocks(readFileSync(t.file, 'utf8'))) for (const d of b.decls) {
    const v = vars.get(d.name) || { name: d.name };
    if (v[b.scope] == null) v[b.scope] = d.value;
    vars.set(d.name, v);
  }
  return { status: 'ok', file: t.rel, vars: [...vars.values()], tags: tagFonts(readFileSync(t.file, 'utf8')) };
}
// The edit bar's translations, packages/run/locales/<lang>.json, keyed by its English text.
const localeCache = new Map();
function editLocale(p) {
  const lang = p && p.lang;
  if (typeof lang !== 'string' || !/^[a-z]{2}$/.test(lang)) return { status: 'error', reason: 'malformed edit' };
  if (!localeCache.has(lang)) { try { localeCache.set(lang, JSON.parse(readFileSync(new URL('./locales/' + lang + '.json', import.meta.url), 'utf8'))); } catch { localeCache.set(lang, null); } }
  const strings = localeCache.get(lang);
  return strings ? { status: 'ok', lang, strings } : { status: 'error', reason: 'No translation for ' + lang + '.' };
}
// Font roles (--font-<name>) and which role each kind of text uses, as rules in the theme's base layer.
const FONT_TAGS = { body: [':where(html)', ':host'], headings: [':where(h1, h2, h3, h4, h5, h6)'], code: [':where(code, kbd, samp, pre)'] };
const TAG_KEYS = { headings: [':where(h1,h2,h3,h4,h5,h6)', 'h1,h2,h3,h4,h5,h6'], code: [':where(code,kbd,samp,pre)', 'code,kbd,samp,pre', ':where(code,samp,pre)', 'code,samp,pre', ':where(code,kbd,samp,pre,tt)'] };
// One kind of text on its own: a plain type selector, so it outranks the :where() group rules.
const FONT_ONE = ['h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'p', 'blockquote', 'li', 'a', 'button', 'label', 'figcaption', 'small'];
for (const t of FONT_ONE) { FONT_TAGS[t] = [t]; TAG_KEYS[t] = [t]; }
const oneRule = (r) => FONT_ONE.includes(r.key);
const selKey = (s) => s.replace(/\s+/g, '').toLowerCase();
// Comments blanked to spaces, leaving strings (which may hold "/*") alone.
function blankCss(css) {
  let out = '';
  for (let i = 0; i < css.length; i++) {
    const ch = css[i];
    if (ch === '"' || ch === "'") { let j = i + 1; for (; j < css.length && css[j] !== ch; j++) if (css[j] === '\\') j++; out += css.slice(i, j + 1); i = j; }
    else if (ch === '/' && css[i + 1] === '*') { let j = css.indexOf('*/', i + 2); j = j < 0 ? css.length : j + 2; out += css.slice(i, j).replace(/[^\n]/g, ' '); i = j - 1; }
    else out += ch;
  }
  return out;
}
function cssRules(css) {
  const blank = blankCss(css), out = [], stack = [];
  let from = 0;
  for (let i = 0; i < blank.length; i++) {
    const ch = blank[i];
    if (ch === '"' || ch === "'") { for (i++; i < blank.length && blank[i] !== ch; i++) if (blank[i] === '\\') i++; continue; }
    if (ch === ';') from = i + 1;
    else if (ch === '{') { stack.push({ sel: blank.slice(from, i).trim(), start: from, open: i, depth: stack.length }); from = i + 1; }
    else if (ch === '}') { const b = stack.pop(); from = i + 1; if (b) out.push({ ...b, close: i, key: selKey(b.sel), anc: stack.map(x => x.sel), blank }); }
  }
  return out;
}
// Top level or in a cascade layer only: a rule under @media or @supports is a special case, not the default.
const isTagRule = (r, tag) => !/^@/.test(r.sel) && r.anc.every(a => /^@layer\b/.test(a)) && (tag === 'body' ? r.sel.split(',').map(selKey).some(x => x === ':where(html)' || x === 'html' || x === 'body' || x === ':where(body)') : TAG_KEYS[tag].includes(r.key));
// The font-family declaration directly in a rule (not in a nested one).
function familyDecl(css, r) {
  const b = r.blank;
  let depth = 0;
  for (let i = r.open + 1; i < r.close; i++) {
    const c = b[i];
    if (c === '{') depth++; else if (c === '}') depth--;
    else if (!depth && /[\s{;]/.test(b[i - 1]) && b.startsWith('font-family', i) && /^font-family\s*:/.test(b.slice(i, i + 40))) {
      const vs = b.indexOf(':', i) + 1; let j = vs, d = 0;
      for (; j < r.close; j++) {
        const x = b[j];
        if (x === '"' || x === "'") { for (j++; j < r.close && b[j] !== x; j++) if (b[j] === '\\') j++; continue; }
        if (x === '(') d++; else if (x === ')') d--; else if ((x === ';' || x === '{') && d <= 0) break;
      }
      while (j > vs && /\s/.test(b[j - 1])) j--;
      const value = css.slice(vs, j).trim(), imp = /\s*!important$/i.test(value);
      return { start: i, vs, end: j, value: value.replace(/\s*!important$/i, ''), important: imp };
    }
  }
  return null;
}
function tagFonts(css) {
  const out = {}, rules = cssRules(css);
  for (const tag of Object.keys(FONT_TAGS)) {
    let v = null;
    for (const r of rules) if (isTagRule(r, tag)) { const d = familyDecl(css, r); if (d) v = d.value; }
    // Headings or code styled by a rule the picker doesn't write (h1 alone, say): shown as set in the theme file.
    if (!v && (tag === 'headings' || tag === 'code')) { const re = tag === 'headings' ? /^(:where\()?h[1-6]\b/ : /^(:where\()?(code|kbd|samp|pre)\b/; if (rules.some(r => !/^@/.test(r.sel) && !oneRule(r) && r.anc.every(x => /^@layer\b/.test(x)) && r.sel.split(',').some(x => re.test(x.trim())) && familyDecl(css, r))) v = 'custom'; }
    const m = v && v.match(/^var\(\s*(--font-[\w-]+)\s*\)$/);
    const val = m ? m[1] : v ? 'custom' : null;
    if (val || !FONT_ONE.includes(tag)) out[tag] = val;
  }
  return out;
}
function setTagFont(css, tag, role) {
  const rules = cssRules(css), mine = rules.filter(r => isTagRule(r, tag));
  const withDecl = mine.filter(r => familyDecl(css, r)), r = withDecl[withDecl.length - 1] || (role ? mine[mine.length - 1] : null);
  if (r) {
    const d = familyDecl(css, r);
    if (d && role) return css.slice(0, d.vs) + ' var(' + role + ')' + (d.important ? ' !important' : '') + css.slice(d.end);
    if (d) {
      const rest = (css.slice(r.open + 1, d.start) + css.slice(css[d.end] === ';' ? d.end + 1 : d.end, r.close)).trim();
      if (!rest && tag !== 'body') return css.slice(0, r.start) + css.slice(r.close + 1);
      let a = d.start; const ls = css.lastIndexOf('\n', a - 1) + 1; if (!css.slice(ls, a).trim()) a = ls;
      let e = css[d.end] === ';' ? d.end + 1 : d.end; if (css[e] === '\n' && a === ls) e++;
      return css.slice(0, a) + css.slice(e);
    }
    let at = r.close; while (at > r.open + 1 && /\s/.test(css[at - 1])) at--;
    const sep = css[at - 1] === ';' || css[at - 1] === '{' ? '' : ';', ind = ' '.repeat(4 * (r.depth + 1));
    return css.slice(0, at) + sep + '\n' + ind + 'font-family: var(' + role + ')' + css.slice(at);
  }
  if (!role) return css;
  const layer = rules.filter(x => /^@layer\s+base\s*$/.test(x.sel) && x.depth === 0).pop();
  const rule = (ind) => ind + FONT_TAGS[tag].join(',\n' + ind) + ' {\n' + ind + '    font-family: var(' + role + ')\n' + ind + '}';
  if (layer) { let at = layer.close; while (at > layer.open + 1 && /\s/.test(css[at - 1])) at--; return css.slice(0, at) + '\n\n' + rule('    ') + '\n' + css.slice(layer.close); }
  return css.replace(/\s*$/, '') + '\n\n@layer base {\n' + rule('    ') + '\n}\n';
}
// Project files outside the theme that use a font role: its font-<name> class or var(--font-<name>).
function fontUses(name, manifest, theme) { return classUses(name.slice(2), name, manifest, theme); }
// A gradient's bg-<name> class or var(--background-image-<name>).
function gradientUses(name, manifest, theme) { return classUses('bg-' + name.slice(GRADIENT.length), name, manifest, theme); }
function classUses(className, name, manifest, theme) {
  // A class in markup or scripts; in CSS only as a selector, since font-display (say) is also a property.
  const cls = new RegExp('(^|[\\s"\'`:])' + className + '(?![\\w-]|\\s*:)'), sel = new RegExp('\\.' + className + '(?![\\w-])'), v = new RegExp('var\\(\\s*' + name + '\\s*[,)]'), files = [];
  for (const f of projectFiles(manifest, /\.(html|css|js|mjs|md|json)$/i)) {
    if (f === theme) continue;
    let t = ''; try { t = readFileSync(f, 'utf8'); } catch { continue; }
    if ((/\.css$/i.test(f) ? sel : cls).test(t) || v.test(t)) files.push(relative(root, f));
  }
  return files;
}
const usedIn = (what, used) => what + ' is used in ' + used.slice(0, 3).join(', ') + (used.length > 3 ? ' and ' + (used.length - 3) + ' more' : '');
const GRADIENT = '--background-image-';
// bg-<name> classes Tailwind already has for backgrounds.
const GRADIENT_RESERVED = /^(none|cover|contain|auto|fixed|local|scroll|center|top|bottom|left|right|(left|right)-(top|bottom)|(top|bottom)-(left|right)|(no-)?repeat(-.*)?|space|round|clip-.*|origin-.*|blend-.*|linear(-.*)?|radial(-.*)?|conic(-.*)?|gradient-.*|transparent|current|inherit|white|black|position-.*|size-.*)$/;
// Utility class names a font role can't take: font-bold and the rest are font weights.
const FONT_RESERVED = /^(thin|extralight|light|normal|medium|semibold|bold|extrabold|black|weight(-.*)?)$/;
function themeFonts(p, manifest) {
  const t = themeFileOf(); if (t.error) return { status: 'error', reason: t.error };
  const refused = writeRefusal(t.file, 'css'); if (refused) return { status: 'error', reason: refused };
  const css = readFileSync(t.file, 'utf8'), names = new Set(themeBlocks(css).flatMap(b => b.decls.map(d => d.name)));
  const role = (n) => typeof n === 'string' && /^--font-[a-z0-9][\w-]*$/.test(n);
  const slug = (s) => String(s || '').trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  const save = (out, extra) => { if (out === css) return { status: 'noop', file: t.rel }; const files = new Map([[t.file, out]]), id = snapshot(files); writeAll(files); return { status: 'written', file: t.rel, undo: id, ...extra }; };
  const refs = (n, src) => (src.match(new RegExp('var\\(\\s*' + n + '\\s*[,)]', 'g')) || []).length;
  if (p.op === 'tag') {
    if (!FONT_TAGS[p.tag] || (p.role !== null && !role(p.role))) return { status: 'error', reason: 'malformed edit' };
    if (p.role && !names.has(p.role)) return { status: 'error', reason: 'The theme has no font named ' + p.role + '.' };
    if (p.role === null && p.tag === 'body') return { status: 'error', reason: 'Body text always needs a font.' };
    return save(setTagFont(css, p.tag, p.role));
  }
  if (p.op === 'addfont') {
    const s = slug(p.label); if (!s) return { status: 'error', reason: 'Give the font a name, like Headings or Display.' };
    const n = '--font-' + s; if (names.has(n)) return { status: 'error', reason: 'There\'s already a font named ' + s + '.' };
    if (FONT_RESERVED.test(s)) return { status: 'error', reason: 'That name is taken by a font weight. Choose another.' };
    const taken = fontUses(n, manifest, t.file); if (taken.length) return { status: 'error', reason: usedIn('The class font-' + s, taken) + ' already. Choose another name.' };
    const r = themeSet({ name: n, scope: 'light', value: 'var(--font-sans)', dry: true }); if (r.status === 'error') return r;
    return save(r.out, { name: n });
  }
  if (p.op === 'renamefont') {
    if (!role(p.name) || !names.has(p.name)) return { status: 'error', reason: 'malformed edit' };
    const s = slug(p.label); if (!s) return { status: 'error', reason: 'Give the font a name.' };
    const n = '--font-' + s; if (n === p.name) return { status: 'noop', file: t.rel };
    if (p.name === '--font-sans') return { status: 'error', reason: 'The main font can\'t be renamed: Manifest itself uses it.' };
    if (names.has(n)) return { status: 'error', reason: 'There\'s already a font named ' + s + '.' };
    if (FONT_RESERVED.test(s)) return { status: 'error', reason: 'That name is taken by a font weight. Choose another.' };
    const used = fontUses(p.name, manifest, t.file);
    if (used.length) return { status: 'error', reason: usedIn('This font', used) + ', so renaming it would break it there.' };
    const taken = fontUses(n, manifest, t.file); if (taken.length) return { status: 'error', reason: usedIn('The class font-' + s, taken) + ' already. Choose another name.' };
    const out = css.replace(new RegExp(p.name.replace(/-/g, '\\-') + '(?![\\w-])', 'g'), n);
    return save(out, { name: n });
  }
  if (p.op === 'addgradient') {
    const s = slug(p.label); if (!s) return { status: 'error', reason: 'Give the gradient a name, like Hero or Sunset.' };
    const n = GRADIENT + s; if (names.has(n)) return { status: 'error', reason: 'There\'s already a gradient named ' + s + '.' };
    if (names.has('--color-' + s)) return { status: 'error', reason: 'A colour is already named ' + s + ', and bg-' + s + ' would set both. Choose another name.' };
    if (GRADIENT_RESERVED.test(s)) return { status: 'error', reason: 'bg-' + s + ' is already a background style. Choose another name.' };
    const taken = gradientUses(n, manifest, t.file); if (taken.length) return { status: 'error', reason: usedIn('The class bg-' + s, taken) + ' already. Choose another name.' };
    const c = (a, b) => names.has(a) ? 'var(' + a + ')' : names.has(b) ? 'var(' + b + ')' : null;
    const from = c('--color-brand-surface', '--color-brand') || '#3b82f6', to = c('--color-accent-surface', '--color-accent') || '#a855f7';
    const r = themeSet({ name: n, scope: 'light', value: 'linear-gradient(90deg, ' + from + ', ' + to + ')', dry: true }); if (r.status === 'error') return r;
    return save(r.out, { name: n });
  }
  if (p.op === 'removegradient') {
    if (typeof p.name !== 'string' || !/^--background-image-[a-z0-9][\w-]*$/.test(p.name) || !names.has(p.name)) return { status: 'error', reason: 'malformed edit' };
    if (refs(p.name, css)) return { status: 'error', reason: 'Other theme settings use this gradient. Change them first.' };
    const used = gradientUses(p.name, manifest, t.file);
    if (used.length) return { status: 'error', reason: usedIn('This gradient', used) + '. Remove it there first.' };
    let out = css;
    for (;;) { const r = themeDeclRemove(out, p.name); if (r == null) break; out = r; }
    return save(out);
  }
  if (p.op === 'removefont') {
    if (!role(p.name) || !names.has(p.name)) return { status: 'error', reason: 'malformed edit' };
    if (p.name === '--font-sans') return { status: 'error', reason: 'The main font can\'t be removed.' };
    if (refs(p.name, css)) return { status: 'error', reason: 'Other theme settings use this font. Point them at another font first.' };
    const used = fontUses(p.name, manifest, t.file);
    if (used.length) return { status: 'error', reason: usedIn('This font', used) + '. Remove it there first.' };
    let out = css;
    for (;;) { const r = themeDeclRemove(out, p.name); if (r == null) break; out = r; }
    return save(out);
  }
  return { status: 'error', reason: 'malformed edit' };
}
function themeDeclRemove(css, name) {
  for (const b of themeBlocks(css)) {
    const d = b.decls.find(x => x.name === name); if (!d) continue;
    let a = css.lastIndexOf(name, d.start), e = css[d.end] === ';' ? d.end + 1 : d.end;
    const ls = css.lastIndexOf('\n', a - 1) + 1; if (!css.slice(ls, a).trim()) a = ls;
    if (css[e] === '\r') e++;
    if (css[e] === '\n' && a === ls) e++;
    return css.slice(0, a) + css.slice(e);
  }
  return null;
}
function themeSet(p) {
  if (!p || !/^--[\w-]+$/.test(p.name || '') || (p.scope !== 'light' && p.scope !== 'dark')) return { status: 'error', reason: 'malformed edit' };
  const t = themeFileOf(); if (t.error) return { status: 'error', reason: t.error };
  const refused = writeRefusal(t.file, 'css'); if (refused) return { status: 'error', reason: refused };
  const css = readFileSync(t.file, 'utf8'), blocks = themeBlocks(css).filter(b => b.scope === p.scope);
  // No value: the declaration goes (undoing one that was added).
  if (p.value === null) {
    for (const b of blocks) {
      const d = b.decls.find(x => x.name === p.name); if (!d) continue;
      let a = css.lastIndexOf(p.name, d.start), e = css[d.end] === ';' ? d.end + 1 : d.end;
      const ls = css.lastIndexOf('\n', a - 1) + 1; if (!css.slice(ls, a).trim()) a = ls;
      if (css[e] === '\r') e++;
      if (css[e] === '\n' && a === ls) e++;
      commitFiles(new Map([[t.file, css.slice(0, a) + css.slice(e)]]));
      return { status: 'written', file: t.rel, from: d.value };
    }
    return { status: 'noop', file: t.rel };
  }
  const why = themeValueRefusal(p.value); if (why) return { status: 'error', reason: `That value can't be used (${why}).` };
  const value = String(p.value).trim();
  let out = null, from = null, differs = false;
  for (const b of blocks.slice().reverse()) { const d = b.decls.find(x => x.name === p.name); if (d) { from = d.value; differs = differs || d.value !== value; out = (out ?? css).slice(0, d.start) + ' ' + value + (out ?? css).slice(d.end); } }
  if (out == null) {
    const b = blocks[0];
    if (!b && p.scope === 'dark') {
      const light = themeBlocks(css).find(x => x.scope === 'light');
      const at = light ? light.close + 1 : css.length;
      out = css.slice(0, at) + '\n\n.dark {\n    ' + p.name + ': ' + value + ';\n}' + css.slice(at);
      commitFiles(new Map([[t.file, out]]));
      return { status: 'written', file: t.rel, from: null };
    }
    if (!b) return { status: 'error', reason: 'The theme has no :root block to add this to.' };
    let at = b.close; while (at > b.open + 1 && /\s/.test(css[at - 1])) at--;
    const sep = css[at - 1] === ';' || css[at - 1] === '{' ? '' : ';';
    out = css.slice(0, at) + sep + '\n    ' + p.name + ': ' + value + ';' + css.slice(at);
  }
  if (p.dry) return { status: 'ok', out };
  if (from === value && !differs) return { status: 'noop', file: t.rel };
  commitFiles(new Map([[t.file, out]]));
  return { status: 'written', file: t.rel, from };
}
const modParamIn = (openTag, attr) => { const v = attrOf(openTag, attr); const mm = v && v.match(/\$modify\(['"]([\w-]+)['"]\)/); return mm ? mm[1] : null; };
// A value placed inside a single-quoted JS string in an Alpine expression.
const jsStr = (v) => String(v).replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/\r?\n/g, '\\n').replace(/\u2028|\u2029/g, '');
const allModifyParams = (html) => { const s = new Set(); let m; const re = /\$modify\(['"]([\w-]+)['"]\)/g; while ((m = re.exec(html))) s.add(m[1]); return [...s]; };
const classOf = (openTag) => attrOf(openTag, 'class') || '';

// Component edits, per node (structural path), per prop (text|class), routed by scope.
//   main     → edit the component source literal/class (affects every instance)
//   instance → set the $modify instance attr; AUTO-PROMOTE a plain node first
//              (text → x-text="$modify('p_…') ?? 'orig'"; class → :class="$modify('c_…') ?? 'orig'")
//   reverts  → remove the instance's $modify attrs so it falls back to the component default
function writeComponentEdits(p, manifest, pageFile) {
  const compRel = resolveComponentFile(manifest, p.component);
  if (!compRel) return { region: p.region, status: 'error', reason: `component '${p.component}' not registered` };
  const compFile = resolveRel(compRel);
  if (!compFile || !isFile(compFile)) return { region: p.region, status: 'error', reason: `component file not found: ${compRel}` };
  const refused = writeRefusal(compFile, 'html'); if (refused) return { region: p.region, status: 'error', reason: `refused: ${refused}` };
  const instanceAttrs = {}, removeNames = new Set(), applied = [];
  // Checked against the file as it is on disk, before this batch's own writes to it
  vread(compFile);
  const stale = componentFpRefusal(p, readFileSync(compFile, 'utf8'));
  if (stale) return { region: p.region, status: 'error', reason: stale };
  const tag = 'x-' + String(p.component).split('/').pop().toLowerCase();
  if (p.scope !== 'main') {
    vread(pageFile);
    const found = findInstance(readFileSync(pageFile, 'utf8'), p.region, tag, p.instance);
    if (found.error) return { region: p.region, status: 'error', reason: found.error };
  }
  for (const ed of (p.edits || [])) {
    const prop = ed.prop || 'text';
    let html = vread(compFile);
    const node = navigateToNode(html, ed.path);
    if (!node) { applied.push({ path: ed.path, status: 'not-found' }); continue; }
    let openTag = html.slice(node.tagStart, node.openEnd + 1);
    const seg = ed.path === '' ? 'root' : ed.path.replace(/\./g, '_');

    if (prop === 'style') {
      if (p.scope !== 'main') { applied.push({ path: ed.path, prop, status: 'error', reason: 'instance styles are not written (only the component\'s own, in main scope)' }); continue; }
      const why = attrRefusal('style', ed.value, node.tag);
      if (why) { applied.push({ path: ed.path, prop, status: 'error', reason: why }); continue; }
      vwrite(compFile, html.slice(0, node.tagStart) + setAttr(openTag, 'style', ed.value ? String(ed.value) : null) + html.slice(node.openEnd + 1));
      applied.push({ path: ed.path, prop, status: 'main' });
      continue;
    }
    if (prop === 'class') {
      const param = modParamIn(openTag, ':class');
      if (p.scope === 'main') { vwrite(compFile, html.slice(0, node.tagStart) + setAttr(openTag, 'class', ed.value ? String(ed.value) : null) + html.slice(node.openEnd + 1)); applied.push({ path: ed.path, prop, status: 'main' }); }
      else if (param) { instanceAttrs[param] = ed.value; applied.push({ path: ed.path, prop, status: 'instance', param }); }
      else { const name = 'c_' + seg; vwrite(compFile, html.slice(0, node.tagStart) + setAttr(openTag, ':class', `$modify('${name}') ?? '${jsStr(classOf(openTag))}'`) + html.slice(node.openEnd + 1)); instanceAttrs[name] = ed.value; applied.push({ path: ed.path, prop, status: 'promoted', param: name }); }
      continue;
    }

    // text — value is innerHTML, sanitized like the client's; bound via x-html when it has markup.
    const value = sanitizeHTML(ed.value);
    const hasMarkup = /<[a-z!\/][\s\S]*>/i.test(value);
    const param = modParamIn(openTag, 'x-html') || modParamIn(openTag, 'x-text');
    if (p.scope === 'main') {
      if (param) {
        const bound = attrOf(openTag, 'x-html') != null && modParamIn(openTag, 'x-html') ? 'x-html' : 'x-text';
        const expr = attrOf(openTag, bound).replace(/((?:\?\?|\|\|)\s*)(['"])(?:\\.|(?!\2)[^\\])*\2/, (_, op) => `${op}'${jsStr(value)}'`);
        vwrite(compFile, html.slice(0, node.tagStart) + setAttr(openTag, bound, expr) + html.slice(node.openEnd + 1));
      } else vwrite(compFile, html.slice(0, node.innerStart) + value + html.slice(node.innerEnd));
      applied.push({ path: ed.path, prop, status: 'main' });
    } else if (param) {
      if (hasMarkup && attrOf(openTag, 'x-text') != null && attrOf(openTag, 'x-html') == null) { vwrite(compFile, html.slice(0, node.tagStart) + setAttr(setAttr(openTag, 'x-text', null), 'x-html', attrOf(openTag, 'x-text')) + html.slice(node.openEnd + 1)); }
      instanceAttrs[param] = value; applied.push({ path: ed.path, prop, status: 'instance', param });
    } else {                                        // PROMOTE: x-html if rich, else x-text
      const name = 'p_' + seg, bind = hasMarkup ? 'x-html' : 'x-text';
      const orig = jsStr(html.slice(node.innerStart, node.innerEnd).trim());
      vwrite(compFile, html.slice(0, node.tagStart) + setAttr(openTag, bind, `$modify('${name}') ?? '${orig}'`) + html.slice(node.openEnd + 1));
      instanceAttrs[name] = value; applied.push({ path: ed.path, prop, status: 'promoted', param: name, bind });
    }
  }
  if (p.scope === 'instance' && (p.reverts || []).length) {
    const html = vread(compFile);
    for (const rp of p.reverts) {
      if (rp === '*') { allModifyParams(html).forEach(n => removeNames.add(n)); applied.push({ path: '*', status: 'revert-all' }); continue; }
      const node = navigateToNode(html, rp); if (!node) continue;
      const openTag = html.slice(node.tagStart, node.openEnd + 1);
      [modParamIn(openTag, 'x-text'), modParamIn(openTag, 'x-html'), modParamIn(openTag, ':class')].forEach(n => { if (n) removeNames.add(n); });
      applied.push({ path: rp, status: 'reverted' });
    }
  }
  const inst = (Object.keys(instanceAttrs).length || removeNames.size) ? writeComponentInstance(pageFile, p.region, tag, instanceAttrs, [...removeNames]) : null;
  const failed = applied.find(x => x.status === 'error' || x.status === 'not-found') || (inst && inst.status === 'error' && inst);
  if (failed) return { region: p.region, status: 'error', reason: failed.reason || `node ${failed.path} not found`, applied };
  return { region: p.region, status: 'written', scope: p.scope, file: basename(compFile), applied, instance: inst && inst.status };
}
function writeComponentInstance(file, key, tag, overrides, removals) {
  const refused = writeRefusal(file, 'html'); if (refused) return { region: key, status: 'error', reason: `refused: ${refused}` };
  let html = vread(file);
  const loc = locateEditEl(html, key);
  if (!loc) return { region: key, status: 'error', reason: `x-edit="${key}" not found in ${basename(file)}` };
  const all = allElements(loc).filter(n => !n.implied && n.name === tag);
  if (all.length !== 1) return { region: key, status: 'error', reason: `x-edit="${key}" holds ${all.length} <${tag}> instances` };
  const cm = all[0];
  const instStart = cm.tagStart, instEnd = cm.openEnd;
  let openTag = html.slice(instStart, instEnd + 1);
  for (const [k, v] of Object.entries(overrides || {})) { if (attrRefusal(k, v, 'x')) continue; openTag = setAttr(openTag, k, v == null ? null : String(v)); }
  for (const name of (removals || [])) openTag = removeAttr(openTag, name);
  html = html.slice(0, instStart) + openTag + html.slice(instEnd + 1);
  vwrite(file, html);
  return { region: key, status: 'written', file: basename(file), applied: Object.keys(overrides || {}), removed: removals || [] };
}

// No-op service worker served at /sw.js when the project has none: a stale
// production worker (cached shell from a previous deploy) can never hold a
// dev session. It replaces that worker at the next update check, clears the
// framework's caches and unregisters itself.
const NOOP_SW = `// mnfst-run: no-op service worker (unregisters itself, clears Manifest caches)
self.addEventListener('install', function () { self.skipWaiting(); });
self.addEventListener('activate', function (e) {
  e.waitUntil((async function () {
    try { var keys = await caches.keys(); await Promise.all(keys.filter(function (k) { return k.indexOf('mnfst-sw:') === 0; }).map(function (k) { return caches.delete(k); })); } catch (_) {}
    try { await self.registration.unregister(); } catch (_) {}
  })());
});
`;

// Resolve a request path against `root` and refuse anything that escapes.
// `path.join` does NOT prevent `..` traversal — `join('/a/b', '/../../etc/passwd')`
// returns `/etc/passwd`. Use `path.resolve` + an explicit prefix check.
// Returns the absolute path on success, or null if the request would escape root
// (or contains a NUL byte).
function safeResolve(urlPath) {
  if (urlPath.includes('\0')) return null;
  const candidate = resolve(root, '.' + urlPath);
  if (candidate !== root && !candidate.startsWith(root + sep)) return null;
  return candidate;
}

function serveFile(res, filePath) {
  const ext  = extname(filePath).toLowerCase();
  const mime = MIME[ext] || 'application/octet-stream';
  let body   = readFileSync(filePath);
  noteServed(filePath);
  if (ext === '.html') {
    const html = body.toString('utf8');
    // Only inject into full HTML documents — not component fragments
    const isFullDoc = /<!doctype\s/i.test(html) || /<html[\s>]/i.test(html);
    if (isFullDoc) {
      noteServed(filePath, true);
      // 1) Inject window.env into <head> (when public env vars exist) so the
      //    framework's manifest.json env-var substitution can resolve
      //    `${VAR}` placeholders before any plugin reads the manifest.
      //    Must come BEFORE framework scripts execute — <head> insertion
      //    guarantees that ordering regardless of where script tags sit.
      //    ONLY PUBLIC_-prefixed vars are eligible; see loadEnvFile().
      let injected = html;
      if (envInjectScript) {
        injected = injected.includes('</head>')
          ? injected.replace('</head>', envInjectScript + '</head>')
          : envInjectScript + injected;
      }
      // 2) Inject the live-reload script before </body> (or at end).
      const tail = LIVE_RELOAD_SCRIPT + (PREVIEW_EDIT_ENABLED ? PREVIEW_EDIT_SCRIPT : '');
      injected = injected.includes('</body>')
        ? injected.replace('</body>', tail + '</body>')
        : injected + tail;
      body = Buffer.from(injected, 'utf8');
    }
  }
  res.writeHead(200, { 'Content-Type': mime });
  res.end(body);
}

// DNS-rebinding defence. Even though the server binds 127.0.0.1, a malicious
// public page (attacker.com) can perform DNS rebinding: initial resolution
// returns the attacker's IP so the dev visits it, then DNS is flipped to
// 127.0.0.1 so subsequent fetches reach mnfst-run while the browser still
// treats the page origin as attacker.com (giving attacker JS read access).
// The browser sends `Host: attacker.com` after the rebind — so reject any
// request whose Host header isn't a known-local form on our listening port.
function isLocalHostHeader(host, port) {
  if (!host || typeof host !== 'string') return false;
  const allowed = new Set([
    `127.0.0.1:${port}`,
    `localhost:${port}`,
    `[::1]:${port}`,
  ]);
  return allowed.has(host.toLowerCase());
}

// Stricter check used by state-changing endpoints (close beacon). Same
// allowlist applied to the Origin header.
function isLocalOrigin(origin, port) {
  if (!origin || typeof origin !== 'string') return false;
  const allowed = new Set([
    `http://127.0.0.1:${port}`,
    `http://localhost:${port}`,
    `http://[::1]:${port}`,
  ]);
  return allowed.has(origin.toLowerCase());
}

// Edit request bodies: collected as bytes, decoded once
const EDIT_MAX_BODY = 1e6;
function tooLarge(res, body) {
  res.writeHead(413, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
}

// --- HTTP server ---
// --- Appwrite dev proxy (see APPWRITE_PROXY_TARGET above) ---

// Rewrite upstream Set-Cookie so the session cookie is storable + sent on
// http://localhost: drop Domain (defaults to our host), drop Secure (we're http),
// and downgrade SameSite=None → Lax (None requires Secure, which we just removed).
function rewriteAppwriteSetCookie(values) {
  return (Array.isArray(values) ? values : [values]).map(v => v
    .replace(/;\s*Domain=[^;]*/ig, '')
    .replace(/;\s*Secure\b/ig, '')
    .replace(/;\s*SameSite=None/ig, '; SameSite=Lax'));
}

// /_appwrite/v1/account?x → /v1/account?x  (strip our prefix, keep path + query)
function appwriteUpstreamPath(reqUrl, urlPath) {
  const search = reqUrl.includes('?') ? reqUrl.slice(reqUrl.indexOf('?')) : '';
  return urlPath.slice(APPWRITE_PROXY_PREFIX.length) + search;
}

function proxyAppwriteHttp(req, res, urlPath) {
  let u;
  try { u = new URL(APPWRITE_PROXY_TARGET); } catch { res.writeHead(502); res.end('bad APPWRITE_PROXY_TARGET'); return; }
  const headers = { ...req.headers, host: u.host };
  delete headers.connection;
  // Force cookie-only auth. Appwrite emits X-Fallback-Cookies (because the
  // forwarded Origin looks cross-origin) and the SDK then replays it on every
  // request — but the Presences endpoint REJECTS any request carrying the
  // fallback, even with a valid session cookie present. Strip it both ways so
  // the real first-party cookie (which the proxy makes same-origin) is used.
  delete headers['x-fallback-cookies'];
  const transport = u.protocol === 'https:' ? httpsRequest : httpRequest;
  const upstream = transport({
    protocol: u.protocol, hostname: u.hostname,
    port: u.port || (u.protocol === 'https:' ? 443 : 80),
    method: req.method, path: appwriteUpstreamPath(req.url, urlPath), headers,
  }, (up) => {
    const outHeaders = { ...up.headers };
    delete outHeaders.connection; delete outHeaders['transfer-encoding'];
    delete outHeaders['x-fallback-cookies']; // keep the SDK out of localStorage-fallback mode
    if (up.headers['set-cookie']) outHeaders['set-cookie'] = rewriteAppwriteSetCookie(up.headers['set-cookie']);
    res.writeHead(up.statusCode || 502, outHeaders);
    up.pipe(res);
  });
  upstream.on('error', (e) => { try { res.writeHead(502, { 'Content-Type': 'text/plain' }); res.end('appwrite proxy error: ' + e.message); } catch { /* client gone */ } });
  req.pipe(upstream);
}

// Raw WebSocket tunnel for Appwrite Realtime (wss). Replays the HTTP upgrade over
// a TLS socket to the upstream and pipes both ways; the browser's first-party
// localhost cookie rides the upgrade headers, so realtime auth works too.
function proxyAppwriteWs(req, socket, head, urlPath) {
  let u;
  try { u = new URL(APPWRITE_PROXY_TARGET); } catch { socket.destroy(); return; }
  const upstream = tlsConnect({ host: u.hostname, port: u.port || 443, servername: u.hostname }, () => {
    const headers = { ...req.headers, host: u.host };
    delete headers['x-fallback-cookies']; // cookie-only auth (see HTTP proxy)
    let handshake = `${req.method} ${appwriteUpstreamPath(req.url, urlPath)} HTTP/1.1\r\n`;
    for (const [k, v] of Object.entries(headers)) {
      (Array.isArray(v) ? v : [v]).forEach(val => { handshake += `${k}: ${val}\r\n`; });
    }
    handshake += '\r\n';
    upstream.write(handshake);
    if (head && head.length) upstream.write(head);
    upstream.pipe(socket);
    socket.pipe(upstream);
  });
  upstream.on('error', () => socket.destroy());
  socket.on('error', () => upstream.destroy());
}

const handleRequest = (req, res) => {
  // Reject any request whose Host header doesn't match our listening origin —
  // closes DNS-rebinding even though we're bound to loopback. server.address()
  // is the source of truth for the actual port (auto-port may have shifted).
  const listenPort = server.address()?.port;
  if (listenPort && !isLocalHostHeader(req.headers.host, listenPort)) {
    res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('403 Forbidden — invalid Host header');
    return;
  }
  let urlPath;
  try { urlPath = decodeURIComponent(req.url.split('?')[0]); }
  catch { res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' }); res.end('400 Bad Request'); return; }

  // Appwrite dev proxy — forward to the configured Appwrite origin so the
  // session cookie is first-party (see APPWRITE_PROXY_TARGET).
  if (APPWRITE_PROXY_TARGET && urlPath.startsWith(APPWRITE_PROXY_PREFIX + '/')) {
    proxyAppwriteHttp(req, res, urlPath);
    return;
  }

  // Identity endpoint: lets `mnfst-run` (and `--list`) confirm that a server
  // on a registered port really is OUR server for the expected root, not
  // some unrelated process that happened to inherit a recycled PID/port.
  if (urlPath === IDENTITY_PATH) {
    res.writeHead(200, {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
    });
    res.end(JSON.stringify({ name: 'mnfst-run', root, pid: process.pid, edit: EDIT_ENABLED, version: RUN_VERSION }));
    return;
  }

  // SSE endpoint for live reload
  if (urlPath === '/__mnfst_sse__') {
    const tabId = new URL(req.url, 'http://localhost').searchParams.get('tabId');
    res.writeHead(200, {
      'Content-Type':  'text/event-stream',
      'Cache-Control': 'no-cache',
      'Connection':    'keep-alive',
    });
    res.write(':\n\n'); // initial keep-alive comment
    // Changes made while no tab was open are already in what this tab loads; a page back from the cache learns of them.
    if (!clients.length) {
      let moved = false;
      for (const rel of served.keys()) if (!fresh.has(rel)) { if (stampOf(rel) !== served.get(rel)) moved = true; seen(rel); }
      fresh.clear();
      if (moved) changeSeq++;
    }
    res.write(`event: seq\ndata: ${changeSeq}\n\n`);
    clients.push({ res, tabId });
    if (tabId) {
      openTabs.add(tabId);
      const pending = staleTimers.get(tabId);
      if (pending) { clearTimeout(pending); staleTimers.delete(tabId); }
    }
    everConnected = true;
    cancelIdleShutdown();
    req.on('close', () => {
      clients = clients.filter(c => c.res !== res);
      // SSE socket is gone, but the tab itself might just be sleeping. Hold
      // its slot in openTabs until either the EventSource auto-reconnects
      // (carrying the same tabId), the tab beacons /__mnfst_close__, or the
      // orphan grace expires.
      if (tabId && openTabs.has(tabId) && !staleTimers.has(tabId)) {
        const t = setTimeout(() => {
          staleTimers.delete(tabId);
          openTabs.delete(tabId);
          if (openTabs.size === 0) armIdleShutdown();
        }, ORPHAN_GRACE_MS);
        staleTimers.set(tabId, t);
      }
    });
    return;
  }

  // Close beacon: fired by the injected script's pagehide handler when a tab
  // is actually being closed/navigated away from. This is the only signal
  // that drops a tab from openTabs in normal operation.
  // Locked to POST + same-origin: the live-reload script already POSTs (both
  // sendBeacon and the fetch fallback), so no DX cost; this closes the
  // CSRF-via-GET surface where a third-party page could fire <img src=...>
  // to nuke tabs (would still need an unguessable tabId, but defence in depth).
  if (urlPath === '/__mnfst_close__') {
    if (req.method !== 'POST') {
      res.writeHead(405, { 'Allow': 'POST' });
      res.end();
      return;
    }
    if (listenPort && !isLocalOrigin(req.headers.origin, listenPort)) {
      res.writeHead(403);
      res.end();
      return;
    }
    const tabId = new URL(req.url, 'http://localhost').searchParams.get('tabId');
    dropTab(tabId);
    res.writeHead(204);
    res.end();
    if (openTabs.size === 0) armIdleShutdown();
    return;
  }

  // Edit-plugin B-side write-back (SPIKE, dev-only). POST + same-origin. Currently
  // handles the `data` regime: reorder the source CSV/JSON for a registered data
  // source. static/component regimes are reported unsupported (need an HTML parser).
  // Turnkey AI relay — same route Manifest hosting serves on published sites;
  // key held server-side. Inert (404) unless manifest.json has an `ai` block.
  // No key → mock stream; add ANTHROPIC_API_KEY to .env for real.
  if (urlPath === '/_ai/chat') {
    if (!aiConfig) return aiJson(res, 404, 'ai_not_enabled', 'AI chat is not enabled: add an `ai` block to manifest.json.');
    if (req.method !== 'POST') { res.setHeader('Allow', 'POST'); return aiJson(res, 405, 'method_not_allowed', 'Use POST.'); }
    if (listenPort && !isLocalOrigin(req.headers.origin, listenPort)) return aiJson(res, 403, 'forbidden_origin', 'AI chat only answers requests from this site.');
    const chunks = []; let size = 0; let over = false;
    req.on('data', c => {
      if (over) return;
      size += c.length;
      if (size > AI_MAX_BODY) { over = true; chunks.length = 0; aiJson(res, 413, 'body_too_large', 'The message and attachments are over 5 MB.'); return; }
      chunks.push(c);
    });
    req.on('end', async () => {
      if (over) return;
      let payload; try { payload = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'); } catch { return aiJson(res, 400, 'invalid_json', 'The request body is not valid JSON.'); }
      if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return aiJson(res, 400, 'invalid_body', 'The request body must be a JSON object.');
      const messages = aiMessages(payload.messages);
      if (!messages) return aiJson(res, 400, 'invalid_messages', 'Messages must include a user turn and contain only text, base64 JPEG, PNG, GIF, or WebP images, or PDFs.');
      try { if (aiKey) await streamRealAi(res, { ...payload, messages }); else streamMockAi(res); }
      catch (e) { if (!res.headersSent) aiJson(res, 502, 'upstream_error', String(e && e.message || e)); else try { res.end(); } catch (_) {} }
    });
    return;
  }

  if (urlPath === '/__edit/base') {
    if (!EDIT_ENABLED) { res.writeHead(404); res.end(); return; }
    if (listenPort && req.headers.origin && !isLocalOrigin(req.headers.origin, listenPort)) { res.writeHead(403); res.end(); return; }
    res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    const files = baseHashes();
    let manifest = {}; try { manifest = JSON.parse(readFileSync(join(root, 'manifest.json'), 'utf8')); } catch {}
    // The page's location.pathname (still percent-encoded): decoded once, as a request path is
    const q = new URL(req.url, 'http://localhost').searchParams, out = { files, ...allSourceIds(Object.keys(files)) };
    if (q.has('page')) { try { out.page = pageOf(decodeURIComponent(q.get('page')), manifest); } catch { out.page = null; } }
    res.end(JSON.stringify(out));
    return;
  }

  if (urlPath === '/__mnfst_preview_edit__.js') {
    if (!PREVIEW_EDIT_ENABLED) { res.writeHead(404); res.end(); return; }
    const fresh = codeStamp() === EDIT_STAMP, etag = `"${EDIT_STAMP}${fresh ? '' : '-stale'}"`;
    if (req.headers['if-none-match'] === etag) { res.writeHead(304, { 'ETag': etag, 'Cache-Control': 'no-cache' }); res.end(); return; }
    res.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8', 'Cache-Control': 'no-cache', 'ETag': etag });
    res.end(fresh ? EDIT_JS : Buffer.concat([Buffer.from('window.__previewEditStale=1;\n'), EDIT_JS]));
    return;
  }

  if (urlPath === '/__edit/upload' || urlPath === '/__edit/folders') {
    if (!PREVIEW_EDIT_ENABLED) { res.writeHead(404); res.end(); return; }
    if (req.method !== 'POST') { res.writeHead(405, { 'Allow': 'POST' }); res.end(); return; }
    if ((listenPort && !isLocalOrigin(req.headers.origin, listenPort)) || req.headers['x-manifest-edit'] !== PREVIEW_EDIT_TOKEN) { res.writeHead(403); res.end(); return; }
    const chunks = []; let size = 0, over = false;
    req.on('data', c => { if (over) return; size += c.length; if (size > 100e6) { over = true; chunks.length = 0; tooLarge(res, { status: 'error', reason: 'That file is over 100 MB.' }); } else chunks.push(c); });
    req.on('end', () => {
      if (over) return;
      let out;
      try {
        let manifest = {}; try { manifest = JSON.parse(readFileSync(join(root, 'manifest.json'), 'utf8')); } catch { }
        if (urlPath === '/__edit/folders') out = { status: 'ok', folders: imageFolders(manifest) };
        else out = saveUpload(decodeURIComponent(req.headers['x-file-name'] || ''), decodeURIComponent(req.headers['x-folder'] || ''), Buffer.concat(chunks), manifest);
      } catch (e) { out = { status: 'error', reason: String(e && e.message || e) }; }
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify(out));
    });
    return;
  }

  if (urlPath === '/__edit/text' || urlPath === '/__edit/usage' || urlPath === '/__edit/feedback' || urlPath === '/__edit/locate' || urlPath === '/__edit/open' || urlPath === '/__edit/project' || urlPath === '/__edit/attr' || urlPath === '/__edit/element' || urlPath === '/__edit/structure' || urlPath === '/__edit/pages' || urlPath === '/__edit/restore' || urlPath === '/__edit/theme' || urlPath === '/__edit/reveal' || urlPath === '/__edit/fonts' || urlPath === '/__edit/font' || urlPath === '/__edit/copy' || urlPath === '/__edit/component' || urlPath === '/__edit/locale') {
    if (!PREVIEW_EDIT_ENABLED) { res.writeHead(404); res.end(); return; }
    if (req.method !== 'POST') { res.writeHead(405, { 'Allow': 'POST' }); res.end(); return; }
    if ((listenPort && !isLocalOrigin(req.headers.origin, listenPort)) || req.headers['x-manifest-edit'] !== PREVIEW_EDIT_TOKEN) { res.writeHead(403); res.end(); return; }
    const chunks = []; let size = 0, over = false;
    req.on('data', c => { if (over) return; size += c.length; if (size > EDIT_MAX_BODY) { over = true; chunks.length = 0; tooLarge(res, { status: 'error', reason: 'That\'s too much to save at once.' }); } else chunks.push(c); });
    req.on('end', () => {
      if (over) return;
      const raw = Buffer.concat(chunks).toString('utf8');
      let out;
      try {
        let manifest = {}; try { manifest = JSON.parse(readFileSync(join(root, 'manifest.json'), 'utf8')); } catch { }
        if (urlPath === '/__edit/project') {
          const info = projectInfo(manifest);
          const hp = hostedPlan(info);
          if (hp.plan) info.plan = hp.plan;
          if (hp.pending) info.planPending = true;
          info.usage = usageShare();
          res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(info)); return;
        }
        if (urlPath === '/__edit/reveal') { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(revealRoot())); return; }
        if (urlPath === '/__edit/fonts' || urlPath === '/__edit/font') {
          const send = (o) => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(o)); };
          const job = urlPath === '/__edit/fonts' ? googleFonts().then(fonts => ({ status: 'ok', fonts })) : installFont(JSON.parse(raw || '{}'), manifest);
          job.then(send, e => send({ status: 'error', reason: String(e && e.message || e) }));
          return;
        }
        const body = JSON.parse(raw);
        if (urlPath === '/__edit/feedback') {
          const reply = (o) => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(o)); };
          return sendFeedback(body, manifest).then(reply, () => reply({ status: 'error', reason: 'Couldn\'t send it.' }));
        }
        if (urlPath === '/__edit/usage') { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(usageEdit(body))); return; }
        if (urlPath === '/__edit/open') {
          const reply = (o) => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(o)); };
          if (!body || typeof body.file !== 'string') return reply({ status: 'error', reason: 'malformed request' });
          return Promise.resolve(openInEditor(body.file, body.line)).then(reply, (e) => reply({ status: 'error', reason: String(e && e.message || e) }));
        }
        // An SVG's drawing, read from a project file or the web, for the bar to clean and place inline.
        if (urlPath === '/__edit/structure' && body && body.op === 'svgsource') {
          const reply = (o) => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(o)); };
          return svgSource(body.from).then(reply, (e) => reply({ status: 'error', reason: String(e && e.message || e) }));
        }
        else if (urlPath === '/__edit/locate') out = locateText(body, manifest);
        else if (urlPath === '/__edit/attr') out = writeAttrEdit(body, manifest);
        else if (urlPath === '/__edit/element') out = locateElement(body, manifest);
        else if (urlPath === '/__edit/structure') out = structureEdit(body, manifest);
        else if (urlPath === '/__edit/restore') out = restoreSnap(body);
        else if (urlPath === '/__edit/pages') out = pagesEdit(body, manifest);
        else if (urlPath === '/__edit/theme') out = body && body.op === 'set' ? themeSet(body) : body && body.op ? themeFonts(body, manifest) : themeList();
        else if (urlPath === '/__edit/copy') out = copyEdit(body, manifest);
        else if (urlPath === '/__edit/locale') out = editLocale(body);
        else if (urlPath === '/__edit/component') out = body && body.op === 'delete' ? deleteComponent(body, manifest) : { status: 'error', reason: 'malformed edit' };
        else out = writeTextEdit(body, manifest);
      } catch (e) { out = { status: 'error', reason: String(e && e.message || e) }; }
      if (out.status === 'written') console.log(`[mnfst-run] edit saved to ${out.file}`);
      if (out.status === 'written') out.hashes = writtenHashes(out);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(out));
    });
    return;
  }

  if (urlPath === '/__edit/save') {
    if (!EDIT_ENABLED) { res.writeHead(404); res.end(); return; }   // opt-in (--edit / MNFST_EDIT=1): source write-back is authoring-only
    if (req.method !== 'POST') { res.writeHead(405, { 'Allow': 'POST' }); res.end(); return; }
    // Origin only: the Edit module holds no token
    if (listenPort && !isLocalOrigin(req.headers.origin, listenPort)) { res.writeHead(403); res.end(); return; }
    const chunks = []; let size = 0, over = false;
    req.on('data', c => { if (over) return; size += c.length; if (size > EDIT_MAX_BODY) { over = true; chunks.length = 0; tooLarge(res, { results: [], error: 'That\'s too much to save at once.' }); } else chunks.push(c); });
    const reply = (code, body) => { if (res.headersSent) { try { res.end(); } catch { } return; } res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(body)); };
    req.on('end', () => { if (over) return; try {
      const raw = Buffer.concat(chunks).toString('utf8');
      let patches; try { patches = JSON.parse(raw); } catch { res.writeHead(400); res.end('bad json'); return; }
      // Body: an array of patches, or { patches, base } where base maps files to the hashes the page loaded with.
      let base = null;
      if (patches && !Array.isArray(patches) && Array.isArray(patches.patches)) { base = patches.base && typeof patches.base === 'object' ? patches.base : null; patches = patches.patches; }
      if (!Array.isArray(patches)) patches = [patches];
      let manifest = {}; try { manifest = JSON.parse(readFileSync(join(root, 'manifest.json'), 'utf8')); } catch {}
      // All or nothing: every patch is prepared against an in-memory overlay; files are
      // written only if none of them failed.
      VFS = new Map(); READS = new Set();
      let results, written = null, wrote = null;
      try {
        // Static areas: the page's file, or the component file a region is authored in.
        const trees = patches.filter(p => p && p.kind === 'static-tree');
        const treeResults = new Map(), byFile = new Map();
        for (const p of trees) {
          let file;
          if (p.component == null) {
            const t = pageTarget(p, manifest, req.headers.referer);
            if (t.error) { treeResults.set(p, { region: p.region, status: 'error', reason: t.error }); continue; }
            file = t.file;
          } else {
            const rel = resolveComponentFile(manifest, p.component);
            if (!rel) { treeResults.set(p, { region: p.region, status: 'error', reason: `component '${p.component}' not registered` }); continue; }
            file = resolveRel(rel);
            if (!file || !isFile(file)) { treeResults.set(p, { region: p.region, status: 'error', reason: `file not found: ${rel}` }); continue; }
          }
          if (!byFile.has(file)) byFile.set(file, []);
          byFile.get(file).push(p);
        }
        if (byFile.size) {
          try { writeStaticTrees([...byFile], manifest).forEach((r, p) => treeResults.set(p, r)); }
          catch (e) { [...byFile.values()].flat().forEach(p => treeResults.set(p, { region: p.region, status: 'error', reason: e.message })); }
        }
        results = patches.map(p => {
          if (p && p.kind === 'static-tree') return treeResults.get(p);
          try {
            if (!p || typeof p !== 'object') return { status: 'error', reason: 'malformed patch' };
            if (p.kind === 'data') {
              const src = (manifest.data || {})[p.source];
              const rel = typeof src === 'string' ? src : null;
              if (!rel) return { region: p.region, status: 'error', reason: dataSourceRefusal(p.source, manifest) };
              const file = resolveRel(rel);
              if (!file || !isFile(file)) return { region: p.region, status: 'error', reason: `file not found: ${rel}` };
              const refused = writeRefusal(file, 'data'); if (refused) return { region: p.region, status: 'error', reason: `refused: ${refused}` };
              return { region: p.region, status: reorderDataFile(file, p.order) ? 'written' : 'noop', file: rel };
            }
            if (p.kind === 'data-val') return writeDataValue(p, manifest);
            if (p.kind === 'component') {
              const t = p.scope === 'main' ? { file: null } : pageTarget(p, manifest, req.headers.referer);
              return t.error ? { region: p.region, status: 'error', reason: t.error } : writeComponentEdits(p, manifest, t.file);
            }
            if (p.kind === 'theme') return writeThemeVar(p);
            return { region: p.region, status: 'error', reason: `unknown kind ${p.kind}` };
          } catch (e) { return { region: p && p.region, status: 'error', reason: e.message }; }
        });
        const abort = (why) => results.map(r => r && r.status === 'error' ? r : Object.assign({}, r, { status: 'skipped', reason: why }));
        // Refuse the whole batch if a file it read changed since the page loaded.
        // Structural rewrites (HTML) need the version the page loaded; CSS declarations and
        // data records are written by key, so changes elsewhere in those files are fine.
        const html = [...new Set([...READS, ...VFS.keys()].map(f => relKey(relative(root, f))))].filter(rel => extname(rel).toLowerCase() === '.html');
        const staleFiles = !base ? [] : html.filter(rel => !(rel in base) || (() => { try { return fileHash(join(root, rel)) !== base[rel]; } catch { return true; } })());
        if (html.length && !base) results = results.map(r => Object.assign({}, r, { status: 'error', reason: 'the publish carries no base (the source hashes the page loaded with); reload the page and publish again' }));
        else if (staleFiles.length) results = results.map(r => Object.assign({}, r, { status: 'error', stale: staleFiles, reason: `source changed since this page loaded (${staleFiles.join(', ')}); reload, or publish again with rebase to write over it` }));
        else if (results.some(r => r && r.status === 'error')) results = abort('batch aborted: another patch failed; nothing was written');
        else {
          // The answer describes the files as written, never as read back (another program may write in between)
          try { commitFiles(VFS); written = {}; wrote = new Map(); for (const [f, c] of VFS) { const rel = relKey(relative(root, f)); written[rel] = createHash('sha1').update(c).digest('hex'); wrote.set(rel, c); } }
          catch (e) { results = results.map(r => Object.assign({}, r, { status: 'error', reason: `nothing written: ${e.message}` })); }
        }
      } finally { VFS = null; READS = null; }
      const stale = results.find(r => r && r.stale);
      reply(200, written ? { results, base: written, ...allSourceIds(Object.keys(baseHashes()), wrote) } : stale ? { results, stale: stale.stale } : { results });
    } catch (e) {
      console.error('[mnfst-run] /__edit/save failed:', e);
      reply(500, { results: [], error: String(e && e.message || e) });
    } });
    return;
  }

  // Dotfiles (.env, .git) are never served
  if (urlPath.split(/[\\/]/).some(seg => seg.startsWith('.') && seg !== '.well-known')) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('404 Not Found');
    return;
  }

  const exact = safeResolve(urlPath);
  if (exact && isFile(exact)) return serveFile(res, exact);

  if (urlPath === '/sw.js') {
    res.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(NOOP_SW);
    return;
  }

  const indexPath = safeResolve(urlPath.replace(/\/$/, '') + '/index.html');
  if (indexPath && isFile(indexPath)) return serveFile(res, indexPath);

  // A missing asset is a 404; only routes fall back to the page
  const ext = extname(urlPath).toLowerCase();
  if (spa && (ext === '.html' || !MIME[ext])) {
    const fallback = join(root, 'index.html');
    if (isFile(fallback)) return serveFile(res, fallback);
  }

  res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
  res.end('404 Not Found');
};
// No single request takes the server down
const server = createServer((req, res) => {
  try { handleRequest(req, res); }
  catch (e) {
    console.error('[mnfst-run] request failed:', e);
    try { if (!res.headersSent) res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' }); res.end('500 Internal Server Error'); } catch { }
  }
});

// --- Auto-port ---
// (`label` is defined earlier, before the reuse/dedup check.)

function openBrowser(url) {
  const cmd = process.platform === 'win32' ? `start ${url}`
    : process.platform === 'darwin'        ? `open ${url}`
    : `xdg-open ${url}`;
  exec(cmd);
}

// Whether THIS process owns the running-server registry entry for `root`.
// Stays false in --attach mode (we never claim the entry), so the exit handler
// can't delete an entry belonging to the user's own server for the same root.
let weOwnServer = false;

// --attach: the requested port is already serving this root. Stay in the
// foreground so the supervising preview panel keeps tracking this process,
// without owning the server — never touch its registry; just re-probe and exit
// once it goes away.
function attachToExisting(p) {
  const url = `http://localhost:${p}`;
  console.log(`\n${label} already running at ${url} — attached.\n`);
  if (openBrowserEnabled) openBrowser(url);
  watchUpstream(p);
}

// Exit once the server we're bridging/attached to goes away — we're only a
// pass-through, so there's nothing to serve without it.
function watchUpstream(upstreamPort) {
  setInterval(async () => {
    const id = await probeIdentity(upstreamPort);
    if (!id || id.root !== root) {
      console.log('\nmnfst-run: the server it was bridging has stopped — exiting.\n');
      process.exit(0);
    }
  }, 5000);
}

// --attach: a real dev server for this root is already running on `upstreamPort`,
// but the preview panel can only use a server on the port it assigned us
// (`listenPort`). Bind that port and transparently reverse-proxy every request
// to the real server — including the live-reload SSE stream — so the existing
// server stays the ONE dev server and the panel still works. We don't own a
// server, so we never touch the registry.
function startProxy(listenPort, upstreamPort) {
  const proxy = createServer((creq, cres) => {
    // Rewrite host/origin to the upstream so its loopback host + same-origin
    // checks pass (the client speaks to us on listenPort, the server on upstream).
    const headers = { ...creq.headers, host: `localhost:${upstreamPort}` };
    if (headers.origin) headers.origin = `http://localhost:${upstreamPort}`;
    if (headers.referer) {
      headers.referer = headers.referer.split(`localhost:${listenPort}`).join(`localhost:${upstreamPort}`);
    }
    const preq = httpRequest(
      { host: '127.0.0.1', port: upstreamPort, method: creq.method, path: creq.url, headers },
      (pres) => {
        cres.writeHead(pres.statusCode || 502, pres.headers);
        pres.pipe(cres);   // stream — keeps SSE (text/event-stream) flowing live
      },
    );
    preq.on('error', () => { try { cres.writeHead(502); cres.end('mnfst-run proxy: upstream unavailable'); } catch { /* client gone */ } });
    creq.pipe(preq);
  });
  proxy.on('error', (err) => {
    console.error(`mnfst-run: could not bind proxy port ${listenPort}: ${err.code || err.message}`);
    process.exit(1);
  });
  proxy.listen(listenPort, '127.0.0.1', () => {
    console.log(
      `\n${label} already running at http://localhost:${upstreamPort} — ` +
      `bridged to http://localhost:${listenPort} for the preview panel.\n`,
    );
  });
  watchUpstream(upstreamPort);
}

// Appwrite Realtime (WebSocket) proxy — same first-party-cookie rationale as the
// HTTP proxy. Without it, switching the endpoint to the proxy would break realtime.
if (APPWRITE_PROXY_TARGET) {
  server.on('upgrade', (req, socket, head) => {
    const p = (req.url || '').split('?')[0];
    if (p.startsWith(APPWRITE_PROXY_PREFIX + '/')) proxyAppwriteWs(req, socket, head, p);
    else socket.destroy();
  });
}

function tryListen(p, attempt = 0) {
  if (attempt > 20) {
    console.error('mnfst-run: could not find a free port after 20 attempts.');
    process.exit(1);
  }
  // Use explicit listeners so we can remove the pending 'listening' handler
  // when retrying — otherwise each failed attempt leaves a once('listening')
  // handler registered, and the eventual successful listen fires ALL of them,
  // opening a browser tab for every port that was tried (including ports
  // already taken by other projects).
  const onListening = () => {
    server.removeListener('error', onError);
    const url = `http://localhost:${p}`;
    // A successful fresh bind means WE are the server for this root — register it
    // (so a later manual `mnfst-run` for the same project reuses it instead of
    // starting another). In --attach we only reach here when nothing was already
    // running, so there's no entry to clobber.
    writeRegistry(root, p);
    weOwnServer = true;
    console.log(`\n${label} running at ${url}\n`);
    if (openBrowserEnabled) openBrowser(url);
  };
  const onError = err => {
    server.removeListener('listening', onListening);
    if (err.code !== 'EADDRINUSE') { throw err; }
    if (process.argv.includes('--strict-port')) { console.error(`\nPort ${p} is already in use, probably by another preview. Stop that one first, or choose another port.\n`); process.exit(1); }
    // Under --attach, if the requested port is already OUR project, attach to it
    // (stay alive) rather than spawn a duplicate on the next port up.
    if (attachMode && attempt === 0) {
      probeIdentity(p).then((id) => {
        if (id && id.root === root) attachToExisting(p);
        else tryListen(p + 1, attempt + 1);
      });
      return;
    }
    tryListen(p + 1, attempt + 1);
  };
  server.once('listening', onListening);
  server.once('error', onError);
  // Bind to loopback only. Without an explicit host Node listens on `::` (all
  // interfaces), which exposes the dev server — and every file under `root` —
  // to anyone sharing the network (café, hotel, conference, coworking).
  server.listen(p, '127.0.0.1');
}

// Clean up the registry entry on graceful exit — but only if we actually own it
// (never in --attach mode, where the entry may belong to the user's server).
// process.exit() (used by idle-shutdown) fires 'exit'; SIGINT/SIGTERM are
// translated into a process.exit so the same path runs for Ctrl+C and `kill`.
process.on('exit', () => { if (weOwnServer) removeRegistry(root); });
process.on('SIGINT',  () => process.exit(0));
process.on('SIGTERM', () => process.exit(0));

tryListen(port);
