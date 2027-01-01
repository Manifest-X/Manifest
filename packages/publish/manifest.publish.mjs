// mnfst-publish — one-command managed publishing for Manifest projects.
//
// Replaces the old "tool hands you a zip|curl with a scraped token" flow (which
// reads as data-exfiltration to safety tooling and is jargon-heavy for users).
// This is a single named command: it reads the project's API key from .env, does
// the MCP publish handshake, renders if needed, zips gitignore-aware, uploads,
// and prints the live URL. Zero npm deps; cross-platform (pure-Node zip).

import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { deflateRawSync } from 'node:zlib';
import { readFileSync, existsSync, statSync, readdirSync } from 'node:fs';
import { join, dirname, relative, sep } from 'node:path';

const DEFAULT_MCP = 'https://mcp.manifestx.dev/mcp';
// The mnfst-render a publish downloads when the project has none of its own.
export const RENDER_VERSION = '0.5.79';
// An mnfst-render installed in the project or a folder above it (as npx finds it).
export function hasOwnRender(root) {
  const bins = process.platform === 'win32' ? ['mnfst-render.cmd', 'mnfst-render.exe', 'mnfst-render.ps1'] : ['mnfst-render'];
  for (let dir = root, up; ; dir = up) {
    if (bins.some((b) => existsSync(join(dir, 'node_modules', '.bin', b)))) return true;
    up = dirname(dir); if (up === dir) return false;
  }
}

// --json: progress goes to stderr, the final result is one JSON object on stdout.
let jsonMode = false;

function log(msg) {
  (jsonMode ? process.stderr : process.stdout).write(msg + '\n');
}
// Our codes are lowercase snake_case; Node's (ENOENT, ERR_…) are reported as "failed".
function publicCode(code) {
  return typeof code === 'string' && /^[a-z][a-z_]*$/.test(code) ? code : 'failed';
}

function fail(msg, code) {
  if (jsonMode) process.stdout.write(JSON.stringify({ ok: false, error: publicCode(code), message: msg }) + '\n');
  console.error('mnfst-publish: ' + msg);
  process.exit(1);
}

export const LABEL_MAX_LENGTH = 200;
// C0/C1 controls, DEL, line/paragraph separators, zero-width and bidi override/isolate characters.
const NON_PRINTABLE = new RegExp('[\\u0000-\\u001f\\u007f-\\u009f\\u200b-\\u200f\\u2028-\\u202e\\u2066-\\u2069\\ufeff]');

/** An Error with a machine-readable code (the `error` field under --json). */
export function codedError(code, message) {
  const err = new Error(message);
  err.code = code;
  return err;
}

/** Parse argv; throws an Error with a user-facing message on an unknown option or a bad combination. */
export function parseArgs(argv) {
  try {
    return parseArgsInner(argv);
  } catch (e) {
    if (!e.code) e.code = 'usage';
    throw e;
  }
}

function parseArgsInner(argv) {
  const out = { env: 'production', render: undefined, promote: false };
  let envGiven = false;
  const value = (flag, i) => {
    const v = argv[i];
    if (v === undefined || v.startsWith('--')) throw new Error(`${flag} needs a value`);
    return v;
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--staging') { out.env = 'staging'; envGiven = true; }
    else if (a === '--production' || a === '--prod') { out.env = 'production'; envGiven = true; }
    else if (a === '--env') { out.env = value(a, ++i); envGiven = true; }
    else if (a === '--source') out.source = value(a, ++i);
    else if (a === '--output-dir') out.outputDir = value(a, ++i);
    else if (a === '--no-render') out.render = false;
    else if (a === '--render') out.render = true;
    else if (a === '--promote') out.promote = true;
    else if (a === '--no-live') out.live = false;
    else if (a === '--label') out.label = value(a, ++i);
    else if (a === '--deployment') out.deployment = value(a, ++i);
    else if (a === '--expect-live') out.expectLive = value(a, ++i);
    else if (a === '--json') out.json = true;
    else if (a === '--key') out.key = value(a, ++i);
    else if (a === '--mcp') out.mcp = value(a, ++i);
    else if (a === '--root') out.root = value(a, ++i);
    else if (a === '--list') out.list = true;
    else if (a === '-h' || a === '--help') out.help = true;
    else if (a === '-v' || a === '--version') out.version = true;
    // An unknown option must never fall through to a publish, which defaults to production.
    else throw new Error(`unknown option "${a}", so nothing was published. Run \`${ownCommand()} --help\` for the options.`);
  }
  if (out.help || out.version) return out;
  if (out.env !== 'staging' && out.env !== 'production') throw new Error(`--env must be "staging" or "production" (got "${out.env}")`);
  if (out.list) {
    for (const [given, flag] of [[out.promote, '--promote'], [out.live === false, '--no-live'], [out.label !== undefined, '--label'], [out.deployment !== undefined, '--deployment'], [out.expectLive !== undefined, '--expect-live'], [out.source !== undefined, '--source'], [out.outputDir !== undefined, '--output-dir'], [out.render !== undefined, '--render/--no-render']]) {
      if (given) throw new Error(`${flag} does not apply to --list`);
    }
  } else if (out.promote) {
    if (out.live === false) throw new Error('--no-live applies to a publish, not to --promote');
    if (out.label !== undefined) throw new Error('--label is set when publishing; --promote carries the label of the deployment it promotes');
  } else {
    if (out.deployment !== undefined) throw new Error('--deployment only applies with --promote');
    if (out.expectLive !== undefined) throw new Error('--expect-live only applies with --promote');
  }
  if (out.live === false) {
    // A held publish is a staging publish; production has no held form.
    if (envGiven && out.env !== 'staging') throw new Error('--no-live only applies to staging (drop --production, or use --staging)');
    out.env = 'staging';
  }
  if (out.label !== undefined) {
    out.label = out.label.trim();
    if (!out.label) throw new Error('--label must not be empty');
    if (out.label.length > LABEL_MAX_LENGTH) throw new Error(`--label must be at most ${LABEL_MAX_LENGTH} characters`);
    if (NON_PRINTABLE.test(out.label)) throw new Error('--label must be printable (no control, zero-width or bidi characters, no line breaks)');
  }
  return out;
}

// Walk up from cwd to find the project root (where manifest.json or .mcp.json lives).
function findRoot(start) {
  let dir = start;
  for (let i = 0; i < 8; i++) {
    if (existsSync(join(dir, 'manifest.json')) || existsSync(join(dir, '.mcp.json'))) return dir;
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return start;
}

function readApiKey(root, explicit) {
  if (explicit) return explicit;
  if (process.env.MANIFEST_API_KEY) return process.env.MANIFEST_API_KEY;
  for (const name of ['.env.manifest', '.env']) {
    const p = join(root, name);
    if (!existsSync(p)) continue;
    const m = readFileSync(p, 'utf8').match(/^\s*MANIFEST_API_KEY\s*=\s*["']?([^"'\r\n]+)/m);
    if (m) return m[1].trim();
  }
  return null;
}

function readMcpUrl(root, explicit) {
  if (explicit) return explicit;
  const p = join(root, '.mcp.json');
  if (existsSync(p)) {
    try {
      const cfg = JSON.parse(readFileSync(p, 'utf8'));
      const server = cfg.mcpServers && (cfg.mcpServers.manifest || Object.values(cfg.mcpServers)[0]);
      if (server && server.url) return server.url;
    } catch {
      /* fall through to default */
    }
  }
  return DEFAULT_MCP;
}

// "render" when the project prerenders (manifest.json has a prerender block or a
// /website output dir exists); otherwise a root-served SPA.
function detectSource(root, explicit) {
  if (explicit) return explicit;
  try {
    const mf = JSON.parse(readFileSync(join(root, 'manifest.json'), 'utf8'));
    if (mf && (mf.prerender || mf.render)) return 'render';
  } catch {
    /* ignore */
  }
  return existsSync(join(root, 'website')) ? 'render' : 'spa';
}

// The prerender output directory (where mnfst-render writes), honouring
// manifest.prerender.output / manifest.render.output; defaults to "website".
function prerenderOutputDir(root) {
  try {
    const mf = JSON.parse(readFileSync(join(root, 'manifest.json'), 'utf8'));
    const out = mf?.prerender?.output ?? mf?.render?.output;
    if (typeof out === 'string' && out.trim()) return out.trim().replace(/^\/+|\/+$/g, '');
  } catch {
    /* ignore */
  }
  return 'website';
}

// --- MCP JSON-RPC over Streamable HTTP -------------------------------------

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Retry transient failures — a thrown fetch (network blip, worker cold-start /
// redeploy window) or a 5xx — with a short backoff, so a single hiccup doesn't
// surface as a raw "fetch failed". Publish/promote/upload are idempotent enough
// that a repeat is harmless. 4xx are NOT retried (they're real client errors).
async function fetchRetry(url, init, { tries = 4, label = 'the server' } = {}) {
  let lastErr;
  for (let attempt = 1; attempt <= tries; attempt++) {
    try {
      const res = await fetch(url, init);
      if (res.status >= 500 && attempt < tries) {
        log(`  ${label} had a hiccup (HTTP ${res.status}) — retrying (${attempt}/${tries - 1})…`);
        await sleep(500 * attempt);
        continue;
      }
      return res;
    } catch (e) {
      lastErr = e;
      if (attempt < tries) {
        log(`  couldn't reach ${label} — retrying (${attempt}/${tries - 1})…`);
        await sleep(500 * attempt);
        continue;
      }
    }
  }
  throw lastErr;
}

async function mcp(url, key, method, params, sessionId) {
  const headers = {
    'content-type': 'application/json',
    accept: 'application/json, text/event-stream',
    'x-api-key': key,
  };
  if (sessionId) headers['mcp-session-id'] = sessionId;
  const res = await fetchRetry(
    url,
    { method: 'POST', headers, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) },
    { label: 'Manifest' },
  );
  const sid = res.headers.get('mcp-session-id') || sessionId;
  const text = await res.text();
  // Response may be a JSON object or an SSE "data: {...}" line.
  const line = text.split('\n').find((l) => l.startsWith('data:'));
  const body = line ? line.slice(5).trim() : text;
  let json = null;
  try {
    json = body ? JSON.parse(body) : null;
  } catch {
    /* leave null */
  }
  return { json, sessionId: sid, status: res.status, raw: text };
}

async function openSession(url, key) {
  const init = await mcp(url, key, 'initialize', {
    protocolVersion: '2024-11-05',
    capabilities: {},
    clientInfo: { name: 'mnfst-publish', version: '0.1.0' },
  });
  const sid = init.sessionId;
  if (!sid) throw new Error('no MCP session — check your API key and network connection');
  await mcp(url, key, 'notifications/initialized', {}, sid);
  return sid;
}

/** The input-schema property names of `name`, or null when the server does not list it. */
async function toolParams(url, key, name) {
  const sid = await openSession(url, key);
  const res = await mcp(url, key, 'tools/list', {}, sid);
  const tool = ((res.json && res.json.result && res.json.result.tools) || []).find((t) => t.name === name);
  return tool ? Object.keys((tool.inputSchema && tool.inputSchema.properties) || {}) : null;
}

async function callTool(url, key, name, args) {
  const sid = await openSession(url, key);
  const res = await mcp(url, key, 'tools/call', { name, arguments: args }, sid);
  const result = res.json && res.json.result;
  if (!result) throw new Error(`unexpected response from ${name} (HTTP ${res.status})`);
  const textPart = (result.content || []).find((c) => c.type === 'text');
  const payloadText = textPart ? textPart.text : '';
  if (result.isError) {
    const sc = result.structuredContent;
    throw codedError(sc && typeof sc.error === 'string' ? sc.error : 'refused', payloadText || `${name} failed`);
  }
  try {
    return JSON.parse(payloadText);
  } catch {
    return { _text: payloadText };
  }
}

// --- File collection (gitignore-aware) -------------------------------------

// Never ship local config or secrets — matched at ANY depth (by path segment /
// basename), not just the project root. A nested `api/.env` or `sub/.claude/…`
// must be excluded too. Mirrors the server's ingest drop list.
const EXCLUDED_DIRS = new Set(['.git', 'node_modules', '.claude', '.mnfst-cache']);
const SECRET_DIRS = new Set(['.ssh', '.aws', '.wrangler']);
const SECRET_FILES = new Set([
  '.npmrc', '.yarnrc', '.yarnrc.yml', '.pypirc', '.netrc', '_netrc', '.git-credentials', '.htpasswd',
  '.dev.vars', 'id_rsa', 'id_dsa', 'id_ecdsa', 'id_ed25519', '.ds_store',
]);
export function isExcludedPath(rel) {
  const parts = rel.toLowerCase().split('/');
  if (parts.some((p) => EXCLUDED_DIRS.has(p) || SECRET_DIRS.has(p))) return true;
  const base = parts[parts.length - 1];
  if (base === '.env' || base.startsWith('.env.')) return true; // .env, .env.local, .env.prod …
  if (SECRET_FILES.has(base) || base.startsWith('.dev.vars.') || base.startsWith('env.local.')) return true;
  if (/\.(pem|key|p12|pfx|jks|keystore)$/i.test(base)) return true;
  return false;
}

// Publish-time exclusions, declared per-project and DECOUPLED from git — so a file
// can stay versioned yet never ship. Sourced from a `.manifestignore` file
// (gitignore-style) and/or a `publishIgnore: []` array in manifest.json. Supports
// comments (#), directory patterns (`dir/`), path-anchored patterns (`a/b`), and
// `*` / `**` / `?` globs. Returns a matcher; matches nothing when there are no rules.
export function makePublishIgnore(rawPatterns) {
  const rules = [];
  for (let p of rawPatterns || []) {
    if (typeof p !== 'string') continue;
    p = p.trim();
    if (!p || p.startsWith('#')) continue;
    const dirOnly = p.endsWith('/');
    if (dirOnly) p = p.slice(0, -1);
    const anchored = p.startsWith('/');
    if (anchored) p = p.replace(/^\/+/, '');
    if (!p) continue;
    const pathScoped = anchored || p.includes('/');
    const body = p
      .replace(/[.+^${}()|[\]\\]/g, '\\$&')
      .replace(/\*\*/g, '\u0000')
      .replace(/\*/g, '[^/]*')
      .replace(/\u0000/g, '.*')
      .replace(/\?/g, '[^/]');
    rules.push({ dirOnly, pathScoped, exact: new RegExp('^' + body + '$'), prefix: new RegExp('^' + body + '/') });
  }
  if (!rules.length) return () => false;
  return (rel) => {
    for (const r of rules) {
      if (r.pathScoped) {
        if (!r.dirOnly && r.exact.test(rel)) return true; // exact file/path
        if (r.prefix.test(rel)) return true;              // anything under the dir/prefix
      } else {
        // Unanchored, no slash: match any path segment (a dir name, or a basename).
        const segs = rel.split('/');
        for (let i = 0; i < segs.length; i++) {
          if (r.dirOnly && i === segs.length - 1) continue; // a `dir/` rule can't match the file itself
          if (r.exact.test(segs[i])) return true;
        }
      }
    }
    return false;
  };
}

export function loadPublishIgnore(root) {
  const patterns = [];
  const ignoreFile = join(root, '.manifestignore');
  if (existsSync(ignoreFile)) {
    try { patterns.push(...readFileSync(ignoreFile, 'utf8').split(/\r?\n/)); } catch { /* ignore */ }
  }
  try {
    const mf = JSON.parse(readFileSync(join(root, 'manifest.json'), 'utf8'));
    if (Array.isArray(mf.publishIgnore)) patterns.push(...mf.publishIgnore);
  } catch { /* no / invalid manifest.json — nothing to add */ }
  return makePublishIgnore(patterns);
}

export function collectFiles(root, outputDir) {
  const git = spawnSync('git', ['ls-files', '-co', '--exclude-standard'], { cwd: root, encoding: 'utf8' });
  let rels;
  if (git.status === 0) {
    rels = git.stdout.split('\n').map((s) => s.trim()).filter(Boolean);
    // Non-Manifest builds usually write to a GITIGNORED folder (dist/, build/…)
    // — force-include the declared output dir or the publish ships no site.
    if (outputDir && existsSync(join(root, outputDir))) {
      const seen = new Set(rels);
      const walkOut = (dir) => {
        for (const name of readdirSync(dir)) {
          if (EXCLUDED_DIRS.has(name)) continue;
          const abs = join(dir, name);
          const st = statSync(abs);
          if (st.isDirectory()) walkOut(abs);
          else {
            const rel = relative(root, abs).split(sep).join('/');
            if (!seen.has(rel)) { seen.add(rel); rels.push(rel); }
          }
        }
      };
      walkOut(join(root, outputDir));
    }
  } else {
    // Not a git repo — walk, skipping excluded dirs as we go.
    rels = [];
    const walk = (dir) => {
      for (const name of readdirSync(dir)) {
        if (EXCLUDED_DIRS.has(name)) continue;
        const abs = join(dir, name);
        const st = statSync(abs);
        if (st.isDirectory()) walk(abs);
        else rels.push(relative(root, abs).split(sep).join('/'));
      }
    };
    walk(root);
  }
  // Final guards — drop nested secret files, then project-declared publish exclusions.
  // .manifestignore applies ON TOP of gitignore, so a versioned file can still be
  // kept out of the published bundle.
  const publishIgnored = loadPublishIgnore(root);
  return rels
    .filter((r) => !isExcludedPath(r) && !publishIgnored(r))
    // `git ls-files -c` reports paths from the index, not the working tree — a file
    // committed once (e.g. an old build's <locale>/docs/** output) then deleted on
    // disk without `git rm` still shows up here. Ship what's actually there; a
    // stale tracked-but-missing path would otherwise crash buildZip with ENOENT
    // (seen with mnfst-publish --no-render after a re-render dropped locale
    // variants under an excluded route prefix).
    .filter((r) => existsSync(join(root, r)));
}

// --- Upload + publish status ------------------------------------------------

// We ask the upload endpoint (via ASYNC_HEADER) to acknowledge with 202
// `status:"ingesting"` as soon as the bundle lands and finish the writes in the
// background, rather than holding the connection — that hold is what used to
// time out on a distant link. The outcome then arrives on <upload-url>/status.
// A server that predates this ignores the header and answers synchronously with
// {ok:true}; both are handled below.
const POLL_FIRST_MS = 1000;
const POLL_MAX_MS = 2000;
const POLL_TOTAL_MS = 10 * 60 * 1000;
/* Ingest advances a bounded slice per status poll, so polls that observe the
   `written` counter climbing must never give up: the overall cap applies only
   while NO progress is being made. */
const NO_PROGRESS_MS = 10 * 60 * 1000;
// A status read that stays "pending" this long means the bundle never actually
// arrived. The grace matters because the server's token record is eventually
// consistent, so a brief stale "pending" right after an upload is normal.
const PENDING_GRACE_MS = 15_000;
const PROGRESS_EVERY_MS = 15_000;

// Tells the server we know how to poll, so it can hand back a 202 instead of
// holding the connection. A server that doesn't know the header just ignores it
// and answers synchronously — which is exactly the fallback handled below, so
// CLI and server can ship in either order.
const ASYNC_HEADER = 'x-mnfst-async';

// Same origin, same one-time token. Derived from the upload URL we already
// origin-checked — never from a URL the server hands back.
export function statusUrlFor(uploadUrl) {
  return uploadUrl.replace(/\/+$/, '') + '/status';
}

/**
 * Poll <upload-url>/status until the publish settles. Resolves `{state, body}`:
 *   done | error   the publish finished (body is the server's payload)
 *   unknown        server says the token is gone (expired / never existed)
 *   unsupported    no status route at all — server predates it
 *   pending        stayed "pending" past the grace: the bundle never landed
 *   timeout        still running when the overall cap ran out
 */
export async function pollPublishStatus(statusUrl, opts = {}) {
  const {
    fetchImpl = fetch,
    sleepImpl = sleep,
    log: logFn = log,
    now = Date.now,
    totalMs = POLL_TOTAL_MS,
    pendingGraceMs = Infinity,
  } = opts;
  const started = now();
  let delay = POLL_FIRST_MS;
  let lastProgress = started;
  let lastWritten = -1;
  let lastAdvance = started;

  for (;;) {
    let status = 0;
    let json = null;
    try {
      const res = await fetchImpl(statusUrl, { method: 'GET', headers: { accept: 'application/json' } });
      status = res.status;
      const text = await res.text();
      try {
        json = text ? JSON.parse(text) : null;
      } catch {
        /* not JSON — treated as an untagged response below */
      }
    } catch {
      /* blip while polling — fall through and try again */
    }

    if (status === 404) {
      // Tagged → this server knows the route and says the token is gone.
      // Untagged (Hono's plain-text 404) → the server has no status route.
      return json && json.status === 'unknown' ? { state: 'unknown', body: json } : { state: 'unsupported' };
    }
    if (json && json.status === 'done') return { state: 'done', body: json };
    if (json && json.status === 'error') return { state: 'error', body: json };
    if (json && json.status === 'pending' && now() - started >= pendingGraceMs) {
      return { state: 'pending', body: json };
    }
    // An HTTP error body that skips the {status:'error'} tag entirely (a plain
    // {error, message} shape, same as an upload-time rejection) is still a
    // settled failure, not a blip — UNLESS it's 429 (rate limited) or a 5xx,
    // both of which are expected to be transient and worth retrying.
    if (json && json.error && !json.status && status >= 400 && status !== 429 && status < 500) {
      return { state: 'error', body: json };
    }
    // Anything else (ingesting, pending inside the grace, 429, 5xx, a blip) —
    // keep waiting.

    const elapsed = now() - started;
    if (json && typeof json.written === 'number' && json.written > lastWritten) {
      lastWritten = json.written;
      lastAdvance = now();
    }
    if (now() - lastAdvance >= Math.min(totalMs, NO_PROGRESS_MS)) return { state: 'timeout' };
    if (elapsed - (lastProgress - started) >= PROGRESS_EVERY_MS) {
      lastProgress = now();
      logFn(`  still publishing… (${Math.round(elapsed / 1000)}s)`);
    }
    await sleepImpl(delay);
    delay = Math.min(delay * 2, POLL_MAX_MS);
  }
}

// --- Upload link renewal ------------------------------------------------------

// A connector link expires 15 minutes after mint unless renewed, and a website
// render can take an hour. While rendering, renew it on this interval (well
// inside the window, so a missed beat or two is harmless) and once more right
// before uploading. The server caps how long a link can be kept alive.
const RENEW_EVERY_MS = 5 * 60 * 1000;
// A hung renewal must not stall the publish; a timeout counts as a blip.
const RENEW_TIMEOUT_MS = 15_000;

export function renewUrlFor(uploadUrl) {
  return uploadUrl.replace(/\/+$/, '') + '/renew';
}

/**
 * One renewal. Resolves `{state, body}`:
 *   renewed      the link is good for another window
 *   expired      the link is used, expired or unknown (410)
 *   unsupported  the server has no renew route, or will not extend this link
 *   retry        a blip, 429 or 5xx: try again next time
 */
export async function renewUploadLink(uploadUrl, opts = {}) {
  const { fetchImpl = fetch } = opts;
  let status = 0;
  let json = null;
  try {
    const res = await fetchImpl(renewUrlFor(uploadUrl), {
      method: 'POST',
      headers: { accept: 'application/json' },
      signal: AbortSignal.timeout(RENEW_TIMEOUT_MS),
    });
    status = res.status;
    const text = await res.text();
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      /* not JSON */
    }
  } catch {
    return { state: 'retry' };
  }
  if (status === 200 && json && json.status === 'pending') return { state: 'renewed', body: json };
  if (status === 410) return { state: 'expired', body: json };
  if (status === 429 || status >= 500 || status === 0) return { state: 'retry', body: json };
  return { state: 'unsupported', body: json };
}

/**
 * Renew `uploadUrl` every `intervalMs` until finish(). finish() stops the
 * timer, waits for any renewal in flight (so none races the upload), renews
 * once more and resolves the link's state: active | expired | unsupported.
 */
export function keepUploadLinkAlive(uploadUrl, opts = {}) {
  const {
    fetchImpl = fetch,
    intervalMs = RENEW_EVERY_MS,
    setTimer = setTimeout,
    clearTimer = clearTimeout,
    log: logFn = log,
  } = opts;
  let state = 'active';
  let timer = null;
  let inFlight = null;
  let stopped = false;

  const renew = async () => {
    const r = await renewUploadLink(uploadUrl, { fetchImpl });
    if (r.state === 'expired' && state !== 'expired') {
      state = 'expired';
      logFn('  the publish link expired. The render carries on so its output is kept on disk.');
    } else if (r.state === 'unsupported') {
      state = 'unsupported';
    }
  };
  const schedule = () => {
    if (stopped || state !== 'active') return;
    timer = setTimer(() => {
      timer = null;
      inFlight = renew().finally(() => {
        inFlight = null;
        schedule();
      });
    }, intervalMs);
    if (timer && typeof timer.unref === 'function') timer.unref();
  };
  schedule();

  return {
    get state() {
      return state;
    },
    async finish() {
      stopped = true;
      if (timer) clearTimer(timer);
      timer = null;
      if (inFlight) await inFlight;
      if (state === 'active') await renew();
      return state;
    },
  };
}

/** What to do when the link is gone: a new link, and no second render when the output is already on disk. */
export function expiredLinkAdvice({ rendered = false, outputDir = 'website' } = {}) {
  const base = 'this publish link expired before the upload. Run manifest_publish again for a new link and run the command it returns.';
  return rendered ? `${base} ${noRenderHint(outputDir)}` : base;
}

function noRenderHint(outputDir) {
  return `The site is already rendered in "${outputDir}", so add --no-render to the new command to upload it without rendering again.`;
}

/** Turn a settled poll result into the success payload, or throw a plain-language error. */
function settledPayload(res) {
  if (res.state === 'done') return res.body;
  if (res.state === 'error') {
    const b = res.body || {};
    const retrySafe = b.error === 'retry_upload' ? ' Re-running the same command is safe and cheap — nothing was double-charged or double-shipped.' : '';
    throw new Error(`publish failed${b.error ? ` (${b.error})` : ''}: ${b.message || 'the server rejected the upload.'}${retrySafe}`);
  }
  if (res.state === 'unknown') {
    throw new Error('this publish link expired before the upload finished. Run the publish again.');
  }
  if (res.state === 'timeout') {
    throw new Error(
      'the publish is still running after 10 minutes. It may yet finish — check the deployment in Claude ' +
        'with the Manifest connector before publishing again.',
    );
  }
  throw new Error("couldn't determine whether the publish finished. Check the deployment before publishing again.");
}

/**
 * POST the bundle and return the final success payload, whichever protocol the
 * server speaks — synchronous {ok:true} (older servers) or 202 + status polling.
 * Throws on a real failure.
 */
export async function uploadBundle(uploadUrl, zip, opts = {}) {
  const { fetchImpl = fetch, sleepImpl = sleep, log: logFn = log, tries = 4, ...pollOpts } = opts;
  const statusUrl = statusUrlFor(uploadUrl);
  const poll = (extra) =>
    pollPublishStatus(statusUrl, { fetchImpl, sleepImpl, log: logFn, ...pollOpts, ...extra });

  for (let attempt = 1; attempt <= tries; attempt++) {
    let res = null;
    try {
      res = await fetchImpl(uploadUrl, {
        method: 'POST',
        headers: { 'content-type': 'application/zip', [ASYNC_HEADER]: '1' },
        body: zip,
      });
    } catch {
      // The connection died — but the bundle may well have landed and be
      // ingesting right now. Re-uploading blind re-sends the whole archive (and
      // would only 409 anyway), so ask the status endpoint what happened.
      logFn('  lost the connection during upload — checking whether it landed…');
      const s = await poll({ pendingGraceMs: PENDING_GRACE_MS });
      // It never arrived, or this server has no status route — either way,
      // fall back to retrying the upload exactly as before.
      if (s.state === 'pending' || s.state === 'unsupported') {
        if (attempt < tries) {
          logFn(`  couldn't reach the upload server — retrying (${attempt}/${tries - 1})…`);
          await sleepImpl(500 * attempt);
          continue;
        }
        throw new Error('could not reach the upload server.');
      }
      return settledPayload(s);
    }

    const text = await res.text();
    let json = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      /* leave null */
    }

    // Synchronous server: the upload response IS the success payload.
    if (res.ok && json && json.ok === true) return json;

    // Async server: acknowledged, ingest running in the background.
    if (res.status === 202 && json && json.status === 'ingesting') {
      logFn('  upload received — finishing the publish on the server…');
      return settledPayload(await poll({}));
    }

    // A retry met an ingest already in flight (ours, from an attempt whose
    // connection died). Wait it out rather than re-uploading.
    if (res.status === 409 && json && json.error === 'ingest_in_progress') {
      logFn('  an earlier attempt is still publishing — waiting for it to finish…');
      return settledPayload(await poll({}));
    }

    // The link is used, expired or unknown: nothing to retry with it.
    if (res.status === 410) {
      const err = new Error((json && json.message) || 'Publish link expired or already used.');
      err.code = 'link_expired';
      throw err;
    }

    if (res.status >= 500 && attempt < tries) {
      logFn(`  the upload server had a hiccup (HTTP ${res.status}) — retrying (${attempt}/${tries - 1})…`);
      await sleepImpl(500 * attempt);
      continue;
    }

    throw new Error(`upload failed (HTTP ${res.status}): ${text.slice(0, 300)}`);
  }
  throw new Error('could not reach the upload server.');
}

// --- Component version stamp ------------------------------------------------

// Stamp each shipped manifest.json (project root, and the prerender output copy)
// with `deployment`: a content hash of its component HTML files. The components
// plugin appends it as ?v= to component fetches, so browser caches bust exactly
// when component markup changes and persist when it doesn't. Purely publish-time:
// the on-disk manifest.json is never modified.
export function stampManifests(root, rels) {
  const overrides = new Map();
  const relSet = new Set(rels);
  const outDir = prerenderOutputDir(root);
  for (const mfRel of ['manifest.json', outDir + '/manifest.json']) {
    if (!relSet.has(mfRel)) continue;
    let mf;
    try {
      mf = JSON.parse(readFileSync(join(root, mfRel), 'utf8'));
    } catch {
      continue; // invalid JSON — ship as-is
    }
    const dir = mfRel.includes('/') ? mfRel.slice(0, mfRel.lastIndexOf('/') + 1) : '';
    const listed = [...(mf.preloadedComponents || []), ...(mf.components || [])]
      .filter((p) => typeof p === 'string' && !p.startsWith('http'))
      .map((p) => dir + p.replace(/^\/+/, ''))
      .filter((p) => relSet.has(p));
    // Convention components (components/<name>.html, unlisted) load with the
    // same ?v= stamp — hash them too so their edits bust caches.
    const conventionRe = new RegExp('^' + dir.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + 'components/[^/]+\\.html$');
    const convention = [...relSet].filter((p) => conventionRe.test(p));
    const paths = [...new Set([...listed, ...convention])].sort();
    if (!paths.length) continue;
    const hash = createHash('sha256');
    for (const p of paths) {
      hash.update(p + '\0');
      hash.update(readFileSync(join(root, p)));
      hash.update('\0');
    }
    mf.deployment = hash.digest('hex').slice(0, 12);
    overrides.set(mfRel, Buffer.from(JSON.stringify(mf, null, 2) + '\n', 'utf8'));
  }
  return overrides;
}

// --- Minimal ZIP writer (DEFLATE), pure Node, no deps ----------------------

function crc32(buf) {
  let c = ~0;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return (~c) >>> 0;
}

function buildZip(root, rels, overrides = new Map()) {
  // This packer writes classic (non-Zip64) ZIP records: file count is a uint16
  // and offsets are uint32. Fail loudly rather than emit a silently-corrupt
  // archive past those limits.
  if (rels.length > 0xffff) {
    fail(`too many files to package (${rels.length} > 65535). Split the project or contact support.`);
  }
  const chunks = [];
  const central = [];
  let offset = 0;
  for (const rel of rels) {
    if (offset > 0xffffffff) {
      fail('project is too large to package (>4 GB). Contact support.');
    }
    const data = overrides.get(rel) ?? readFileSync(join(root, rel));
    const nameBuf = Buffer.from(rel, 'utf8');
    const crc = crc32(data);
    const deflated = deflateRawSync(data);
    // Store uncompressed if deflate didn't help (e.g. already-compressed assets).
    const useStore = deflated.length >= data.length;
    const method = useStore ? 0 : 8;
    const body = useStore ? data : deflated;

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4); // version needed
    local.writeUInt16LE(0, 6); // flags
    local.writeUInt16LE(method, 8);
    local.writeUInt16LE(0, 10); // mod time
    local.writeUInt16LE(0x21, 12); // mod date (1980-01-01)
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(body.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);
    chunks.push(local, nameBuf, body);

    const cen = Buffer.alloc(46);
    cen.writeUInt32LE(0x02014b50, 0);
    cen.writeUInt16LE(20, 4); // version made by
    cen.writeUInt16LE(20, 6); // version needed
    cen.writeUInt16LE(0, 8); // flags
    cen.writeUInt16LE(method, 10);
    cen.writeUInt16LE(0, 12);
    cen.writeUInt16LE(0x21, 14);
    cen.writeUInt32LE(crc, 16);
    cen.writeUInt32LE(body.length, 20);
    cen.writeUInt32LE(data.length, 24);
    cen.writeUInt16LE(nameBuf.length, 28);
    cen.writeUInt32LE(offset, 42);
    central.push(Buffer.concat([cen, nameBuf]));

    offset += local.length + nameBuf.length + body.length;
  }
  const centralBuf = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(rels.length, 8);
  end.writeUInt16LE(rels.length, 10);
  end.writeUInt32LE(centralBuf.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...chunks, centralBuf, end]);
}

// --- Main ------------------------------------------------------------------

function runCommand(cmd, args, options) {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, options);
    child.on('error', () => resolve(1));
    child.on('exit', (code) => resolve(code ?? 1));
  });
}

// The upload carries the whole project. Only POST it to an HTTPS endpoint on
// the SAME host as the MCP server — never to an arbitrary URL a tampered
// response or misconfigured .mcp.json could inject.
function checkUploadUrl(uploadUrl, mcpUrl) {
  let u;
  let mcpHost;
  try {
    u = new URL(uploadUrl);
    mcpHost = new URL(mcpUrl).host;
  } catch {
    fail('the upload URL returned by the server was malformed.');
  }
  // Same host as the configured MCP, or the canonical first-party host — a
  // project whose .mcp.json still points at the legacy workers.dev URL gets
  // upload links minted on mcp.manifestx.dev during the domain migration.
  const canonical = new URL(DEFAULT_MCP).host;
  if (u.protocol !== 'https:' || (u.host !== mcpHost && u.host !== canonical)) {
    fail(`refusing to upload to an unexpected endpoint (${u.protocol}//${u.host}); expected https://${mcpHost} or https://${canonical}.`);
  }
}

/** Child process stdio: with --json, the child's stdout joins stderr so stdout stays one JSON object. */
export function childStdio(json) {
  return json ? ['inherit', 2, 'inherit'] : 'inherit';
}

/** Whether --json is on (the bin reports uncaught errors as JSON then). */
export function isJsonMode() {
  return jsonMode;
}

/** The --json failure object for an error. */
export function jsonFailure(err) {
  const message = err && err.message ? err.message : String(err);
  return { ok: false, error: publicCode(err && err.code), message };
}

/** manifest_promote arguments for these options. */
export function promoteToolArgs(opts) {
  const args = {};
  if (opts.deployment) args.deployment_id = opts.deployment;
  if (opts.expectLive) args.expect_live = opts.expectLive;
  return args;
}

/** manifest_publish handshake arguments for these options (headless/CI path). */
export function publishToolArgs(opts, source) {
  const args = { env: opts.env, source, via_cli: true };
  if (opts.live === false) args.live = false;
  if (opts.label) args.label = opts.label;
  return args;
}

/**
 * An older server drops arguments it does not know, so a promote by id would
 * promote whatever staging serves instead. Refuse before calling it.
 */
export function unsupportedPromoteArgs(args, params) {
  if (!params) return Object.keys(args);
  return Object.keys(args).filter((k) => !params.includes(k));
}

/** Promote, by id when asked. Resolves the tool result; throws on refusal or an unsupported server. */
export async function runPromote(opts, { url, key, callToolImpl = callTool, toolParamsImpl = toolParams }) {
  const args = promoteToolArgs(opts);
  if (Object.keys(args).length) {
    const missing = unsupportedPromoteArgs(args, await toolParamsImpl(url, key, 'manifest_promote'));
    if (missing.length) {
      throw codedError('unsupported_server', `this Manifest server does not support ${missing.map((k) => (k === 'deployment_id' ? '--deployment' : '--expect-live')).join(' or ')} yet, so nothing was promoted.`);
    }
  }
  const res = await callToolImpl(url, key, 'manifest_promote', args);
  if (opts.deployment && res.from_deployment_id && res.from_deployment_id !== opts.deployment) {
    throw codedError('promoted_other', `the server promoted ${res.from_deployment_id}, not ${opts.deployment}. Check production now.`);
  }
  return res;
}

/** The handshake must confirm a held publish and the label before anything is uploaded; an older server drops both. */
export function checkHeldHandshake(opts, handshake) {
  if (opts.live === false && handshake.live !== false) {
    throw codedError('unsupported_server', 'this Manifest server does not support --no-live yet, so nothing was uploaded.');
  }
  if (opts.label && handshake.label !== opts.label) {
    throw codedError('unsupported_server', 'this Manifest server does not support --label yet, so nothing was uploaded.');
  }
}

/**
 * A connector link carries no flags of its own: with --no-live, confirm from its
 * status that the server minted it held before uploading anything.
 */
export async function checkHeldLink(uploadUrl, { fetchImpl = fetch } = {}) {
  let json = null;
  try {
    const res = await fetchImpl(statusUrlFor(uploadUrl), { method: 'GET', headers: { accept: 'application/json' } });
    json = JSON.parse(await res.text());
  } catch {
    /* unreadable: treated as unconfirmed */
  }
  if (!json || json.live !== false) {
    throw codedError('link_not_held', '--no-live was given, but this upload link was not minted as a held publish, so nothing was uploaded. Call manifest_publish with live=false for a new link.');
  }
}

/** Human lines and the --json object for a finished publish. */
export function publishSummary(opts, up) {
  const held = up.live === false;
  const json = {
    ok: true,
    env: up.env || opts.env,
    deployment_id: up.deployment_id || null,
    live: !held,
    url: up.url || null,
    ...(held ? { preview_url: up.preview_url || up.url || null } : {}),
    label: up.label ?? opts.label ?? null,
  };
  const lines = [''];
  if (held) {
    lines.push(`✓ Stored on staging without going live: ${json.deployment_id}`);
    if (json.preview_url) lines.push(`  Preview: ${json.preview_url}`);
    if (json.label) lines.push(`  Label: ${json.label}`);
    lines.push(`  Ship it with \`${ownCommand()} --promote --deployment ${json.deployment_id}\`.`);
  } else {
    lines.push(`✓ Published to ${json.env}: ${json.url}`);
    if (json.deployment_id) lines.push(`  Deployment: ${json.deployment_id}`);
    if (json.env === 'staging') lines.push(`  Review it, then run \`${ownCommand()} --promote\` to take it live.`);
  }
  return { lines, json };
}

/** The --json object and human lines for a deployment listing. */
export function listSummary(res) {
  const deployments = (res.deployments || []).map((d) => ({
    deployment_id: d.deployment_id,
    status: d.status,
    is_live: !!d.is_live,
    held: !!d.held,
    label: d.label ?? null,
    preview_url: d.preview_url ?? null,
    published_at: d.published_at ?? null,
    source: d.source ?? null,
  }));
  const json = { ok: true, env: res.env, live_deployment_id: res.live_deployment_id ?? null, deployments };
  const lines = [`${res.env}: ${json.live_deployment_id ? `live ${json.live_deployment_id}` : 'nothing live'}`];
  for (const d of deployments) {
    const tags = [d.is_live ? 'live' : null, d.held ? 'held' : null, d.status].filter(Boolean).join(', ');
    lines.push(`  ${d.deployment_id}  ${d.published_at || ''}  [${tags}]${d.label ? `  ${d.label}` : ''}`);
  }
  return { lines, json };
}

/** This package's version. */
let ownVersion;
export function packageVersion() {
  ownVersion ??= JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')).version;
  return ownVersion;
}

/** This command at its own exact version, for every line a reader may run next. */
export function ownCommand() {
  return `npx mnfst-publish@${packageVersion()}`;
}

export const usage = () => [
  `Usage: ${ownCommand()} [--staging|--production] [--source spa|render] [--output-dir <dir>] [--no-render]`,
  `       ${' '.repeat(ownCommand().length)} [--no-live] [--label <text>] [--json]`,
  `       ${ownCommand()} --promote [--deployment <id>] [--expect-live <id>] [--json]`,
  `       ${ownCommand()} --list [--staging|--production] [--json]`,
  'Publishes the current Manifest project to managed hosting and prints the live URL.',
  '  --no-live            staging only: store the build without changing what staging serves; prints its preview URL',
  '  --label <text>       name the deployment (up to 200 characters)',
  '  --promote            promote what staging serves to production',
  '  --deployment <id>    with --promote: promote exactly this staging deployment',
  '  --expect-live <id>   with --promote: refuse unless production is serving this deployment now',
  '  --list               list recent deployments and which is live (production unless --staging); publishes nothing',
  '  --json               print the result as one JSON object on stdout (progress goes to stderr)',
  '  --version            print the version; publishes nothing',
  'Unknown options are refused, so nothing is published.',
];

export async function main() {
  const argv = process.argv.slice(2);
  // Set before parsing, so a bad flag is reported as JSON too.
  jsonMode = argv.includes('--json');
  let opts;
  try {
    opts = parseArgs(argv);
  } catch (e) {
    fail(e.message, e.code);
  }
  if (opts.help) {
    for (const line of usage()) console.log(line);
    return;
  }
  if (opts.version) {
    const version = packageVersion();
    if (jsonMode) process.stdout.write(JSON.stringify({ ok: true, version }) + '\n');
    else console.log(version);
    return;
  }

  const root = opts.root ? opts.root : findRoot(process.cwd());
  const url = readMcpUrl(root, opts.mcp);
  const source = detectSource(root, opts.source);

  // A connector-driven publish passes a pre-authorised, one-time upload URL in
  // the environment (minted by the manifest_publish tool for the signed-in
  // user). When present, no API key is needed — the token IS the authorisation,
  // so an invited teammate publishes without ever handling a project secret.
  const injectedUpload = process.env.MNFST_PUBLISH_UPLOAD_URL || null;
  const key = readApiKey(root, opts.key);

  if (opts.list) {
    if (!key) fail('no API key found for --list. Set MANIFEST_API_KEY in .env for headless use, or list deployments from Claude with the Manifest connector (no key needed).', 'no_api_key');
    let res;
    try {
      res = await callTool(url, key, 'manifest_deployments', { env: opts.env });
    } catch (e) {
      fail(e.message, e.code);
    }
    const { lines, json } = listSummary(res);
    if (jsonMode) process.stdout.write(JSON.stringify(json) + '\n');
    for (const line of lines) log(line);
    return;
  }

  // Promote a previously-staged build straight to production (no upload). Headless
  // convenience; interactive users promote via the connector's manifest_promote
  // tool (no key). Needs a key.
  if (opts.promote) {
    if (!key) fail('no API key found for --promote. Set MANIFEST_API_KEY in .env for headless use, or promote from Claude with the Manifest connector (no key needed).', 'no_api_key');
    log(opts.deployment ? `Promoting ${opts.deployment} to production…` : 'Promoting the staged version to production…');
    let res;
    try {
      res = await runPromote(opts, { url, key });
    } catch (e) {
      fail(e.message, e.code);
    }
    if (jsonMode) {
      process.stdout.write(
        JSON.stringify({
          ok: true,
          env: 'production',
          deployment_id: res.live_deployment_id ?? null,
          from_deployment_id: res.from_deployment_id ?? null,
          label: res.label ?? null,
          url: res.url ?? null,
        }) + '\n',
      );
    }
    log('✓ Live: ' + (res.url || res._text || 'production updated'));
    if (res.live_deployment_id) log(`  Deployment: ${res.live_deployment_id}${res.from_deployment_id ? ` (from ${res.from_deployment_id})` : ''}`);
    return;
  }

  // A normal publish needs either the injected one-time URL (connector) or a
  // stored key (headless/CI). Without either, there's nothing to authorise with.
  if (!injectedUpload && !key) {
    fail('no API key found. Publish from Claude with the Manifest connector (no key needed), or set MANIFEST_API_KEY in .env for headless/CI use.', 'no_api_key');
  }

  // Checked before rendering, since the link is renewed while the render runs.
  if (injectedUpload) checkUploadUrl(injectedUpload, url);
  // Before any render, so a wrong link costs nothing.
  if (injectedUpload && opts.live === false) {
    try {
      await checkHeldLink(injectedUpload);
    } catch (e) {
      fail(e.message, e.code);
    }
  }
  if (injectedUpload && opts.label) log('  note: --label is ignored here; the connector set the label when it minted this upload link.');
  const keepAlive = injectedUpload ? keepUploadLinkAlive(injectedUpload) : null;

  const rendering = source === 'render' && opts.render !== false;
  if (rendering) {
    log('Rendering the site…');
    // Async, so the renewal timer runs during the render.
    const own = hasOwnRender(root);
    const code = await runCommand('npx', [own ? 'mnfst-render' : `mnfst-render@${RENDER_VERSION}`], { cwd: root, stdio: childStdio(jsonMode), shell: process.platform === 'win32' });
    if (code !== 0) fail('render failed — fix the errors above and try again.');
  }

  // For a render project, sanity-check there's actually a built site to ship —
  // an output folder with an index.html. (When we just ran the render above, its
  // exit code was already checked; this also covers --no-render and hand-built
  // output.) Deliberately forgiving: no hard dependency on any marker file, so a
  // good build always publishes regardless of which mnfst-render produced it.
  if (source === 'render') {
    const outDir = prerenderOutputDir(root);
    if (!existsSync(join(root, outDir, 'index.html'))) {
      fail(
        `the "${outDir}" folder doesn't have a built site yet (no index.html). ` +
          (opts.render === false
            ? `Remove --no-render so it builds first, or run \`npx mnfst-render@${RENDER_VERSION}\`, then publish again.`
            : `Run \`npx mnfst-render@${RENDER_VERSION}\` first, then publish again.`),
      );
    }
  }

  let uploadUrl;
  if (injectedUpload) {
    // Connector path: the manifest_publish tool already minted the deployment
    // and a one-time upload URL for the signed-in user. No handshake, no key.
    uploadUrl = injectedUpload;
  } else {
    // Headless/CI: authenticate the handshake with the key to get an upload URL.
    log(`Preparing ${opts.env} deploy…`);
    const handshake = await callTool(url, key, 'manifest_publish', publishToolArgs(opts, source));
    uploadUrl = handshake.upload_url;
    if (!uploadUrl) fail(handshake._text || 'could not start the publish (no upload URL returned).');
    try {
      checkHeldHandshake(opts, handshake);
    } catch (e) {
      fail(e.message, e.code);
    }
    checkUploadUrl(uploadUrl, url);
  }

  const rels = collectFiles(root, opts.outputDir);
  if (!rels.length) fail('nothing to publish (no files found).');
  if (opts.outputDir && !existsSync(join(root, opts.outputDir))) {
    fail(`the output folder "${opts.outputDir}" doesn't exist — run the project's build first, then publish again.`);
  }
  const zip = buildZip(root, rels, stampManifests(root, rels));
  const recovery = { rendered: source === 'render', outputDir: prerenderOutputDir(root) };
  // Last renewal before the upload; an older server without renewal just uploads as before.
  if (keepAlive && (await keepAlive.finish()) === 'expired') fail(expiredLinkAdvice(recovery));
  log(`Uploading ${rels.length} files (${(zip.length / 1048576).toFixed(1)} MB)…`);

  let upJson;
  try {
    upJson = await uploadBundle(uploadUrl, zip);
  } catch (e) {
    if (e.code === 'link_expired') {
      fail(/--no-render/.test(e.message) || !recovery.rendered ? e.message : `${e.message} ${noRenderHint(recovery.outputDir)}`, e.code);
    }
    fail(e.message, e.code);
  }

  const summary = publishSummary(opts, upJson);
  if (jsonMode) process.stdout.write(JSON.stringify(summary.json) + '\n');
  for (const line of summary.lines) log(line);
}
