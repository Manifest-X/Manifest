#!/usr/bin/env node

/* Manifest Render */

import { readFileSync, readSync, mkdirSync, writeFileSync, appendFileSync, existsSync, rmSync, statSync, readdirSync, cpSync, unlinkSync, renameSync, linkSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join, resolve, dirname, relative, basename, sep, delimiter, isAbsolute } from 'node:path';
import { createServer } from 'node:http';
import { cpus, hostname } from 'node:os';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createHash, randomBytes } from 'node:crypto';
import { gzipSync, gunzipSync } from 'node:zlib';
import {
  NOT_FOUND_PATH,
  scriptSrcSet,
  stripInjectedScripts,
  flushAlpineEffects,
  logicalPathToVisibilityNormalizedPath,
  waitForManifestRenderReady,
  normalizeLocaleRouteExclude,
  isLocaleRouteExcluded,
  routeMatchesGlob,
  isLocaleSubstitutionExcludedPath,
  expandLocaleRoutePaths,
  extractXRouteConditions,
  normalizeRouteCondition,
  conditionsToPaths,
  getWildcardBasesFromConditions,
  pathToFileSegments,
  stripDevOnlyContent,
  stripRuntimeTailwindArtifacts,
  stripDataTailwindAttr,
  htmlUsesRuntimeTailwind,
  ensureDoctype,
  debakeThemeClass,
  extractUtilityStyleBlocks,
  injectBeforeHeadClose,
  mergeUtilityCssBlocks,
  buildRootAssetPath,
  stripDuplicatedLoopDirectives,
  isHydrateMarkedAttrs,
  stripPrerenderedXDataDirectives,
  stripPrerenderDynamicBindings,
  stripRedundantImgSrcBindings,
  stripLazyIconSvgs,
  stripResolvedXIconDirectives,
  markPrerenderedManifestComponents,
  stripEmptyInlineMaskStyles,
  isPrerenderBundleAssetPath,
  rewriteHtmlAssetPaths,
  stripPrerenderBakedRadioCheckedForXModel,
  buildCanonicalAndHreflang,
  getAlternateLinksForPath,
  escapeXmlText,
  buildOgLocale,
  stripOgLocaleFromHead,
  hasOtherOgMeta,
  prefixLocaleInternalLinks,
  getXPath,
  resolveHeadXBindings,
  waitForVisualSettle,
  injectMetaInDom,
  htmlToText,
  groupLlmsSections,
  renderRouteDom,
  createSettleState,
  finalizeRouteHtml,
  extractRouteContentFromHtml,
  buildRobotsTxt,
  buildSitemapXml,
  buildLlmsFiles,
  splitCsvLine,
  setNestedKey,
  csvToKeyValue,
  discoverLocalesFrom,
  discoverRoutesFrom,
  loadContentFrom,
  seoConfigFromManifest,
} from './manifest.render.page.mjs';
import { TAILWIND_CUSTOM_VARIANTS, TAILWIND_DARK_VARIANT, AUTHOR_DARK_RE } from './manifest.tailwind.variants.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);

// --- Dependency resolution: project first, then device-wide --------------------

/** Device-wide module roots: `npm root -g`, then NODE_PATH entries. Never throws. */
function readGlobalModuleRoots({ env = process.env, spawn = spawnSync } = {}) {
  const roots = [];
  try {
    const r = spawn('npm', ['root', '-g'], {
      encoding: 'utf8',
      timeout: 3000,
      shell: process.platform === 'win32',
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    const out = r && r.status === 0 && typeof r.stdout === 'string' ? r.stdout.trim() : '';
    if (out) roots.push(out);
  } catch {
    // npm unavailable
  }
  for (const entry of String(env.NODE_PATH || '').split(delimiter)) {
    const dir = entry.trim();
    if (dir && !roots.includes(dir)) roots.push(dir);
  }
  return roots;
}

let cachedGlobalModuleRoots = null;
function globalModuleRoots() {
  if (!cachedGlobalModuleRoots) cachedGlobalModuleRoots = readGlobalModuleRoots();
  return cachedGlobalModuleRoots;
}

/** Resolve `request` from projectDir, else from the global roots (looked up only when needed). */
function resolveDependency(request, projectDir, roots = globalModuleRoots) {
  try {
    return { path: require.resolve(request, { paths: [projectDir] }), scope: 'project' };
  } catch {
    // not in the project
  }
  for (const root of typeof roots === 'function' ? roots() : roots) {
    try {
      return { path: require.resolve(request, { paths: [root] }), scope: 'global' };
    } catch {
      // not in this root
    }
  }
  return null;
}

async function importProjectOnly(moduleName, projectDir = process.cwd()) {
  const found = resolveDependency(moduleName, projectDir, []);
  if (!found) throw new Error(`${moduleName} is not installed in this project`);
  return await import(pathToFileURL(found.path).href);
}

async function importFromProject(moduleName, roots = globalModuleRoots) {
  const found = resolveDependency(moduleName, process.cwd(), roots);
  if (found) return await import(pathToFileURL(found.path).href);
  return await import(moduleName);
}

function missingBrowserMessage() {
  return [
    'prerender: no browser runtime found in this project or globally. Install once for every project on this device:',
    '  npm i -g puppeteer',
    '(or per project: npm i -D puppeteer; serverless: npm i -D puppeteer-core @sparticuz/chromium)',
  ].join('\n');
}

// --- Browser recycle gate ----------------------------------------------------

/** Bound a promise: resolves true if it settles first, false on timeout. */
function withDeadline(promise, ms) {
  if (!(ms > 0)) return Promise.resolve(promise).then(() => true);
  let timer;
  const settled = Promise.resolve(promise).then(
    () => { clearTimeout(timer); return true; },
    (err) => { clearTimeout(timer); throw err; }
  );
  return Promise.race([
    settled,
    new Promise((resolve) => {
      timer = setTimeout(() => resolve(false), ms);
      if (typeof timer.unref === 'function') timer.unref();
    }),
  ]);
}

/**
 * True for a Puppeteer failure message caused by a browser-recycle race
 * (page/frame torn down mid-evaluate) rather than the page's own content —
 * retrying with backoff wastes time on a race; the caller requeues these
 * immediately instead. Exported for unit tests.
 */
export function isTransientFrameError(message) {
  return /detached frame|Execution context (is not available|was destroyed)/i.test(String(message || ''));
}

/**
 * Coordinates render workers around a shared browser swapped every `every`
 * completed paths. A recycle pauses new slots, drains in-flight ones, swaps,
 * resumes. Forced recycles are coalesced per browser generation and rate
 * limited by `forcedCooldown` completed paths, unless `healthy()` reports a
 * dead browser. Exported for unit tests.
 */
export function createRecycleGate({
  every = 40,
  forcedCooldown = Math.max(1, Math.ceil(every / 4)),
  healthy = () => true,
  recycle = async () => {},
  drainTimeoutMs = 60000,
  recycleTimeoutMs = 180000,
  onLog = () => {},
} = {}) {
  let active = 0;
  let pages = 0;
  let sinceForced = Infinity;
  let forced = false;
  let paused = false;
  let generation = 0;
  let recycles = 0;
  let forcedRecycles = 0;
  const zeroWaiters = [];
  const resumeWaiters = [];
  const wake = (list) => { for (const resolve of list.splice(0)) resolve(); };
  const due = () => every > 0 && (pages >= every || (forced && (sinceForced >= forcedCooldown || !healthy())));

  return {
    get active() { return active; },
    get pages() { return pages; },
    get paused() { return paused; },
    get generation() { return generation; },
    get forced() { return forced; },
    get recycles() { return recycles; },
    get forcedRecycles() { return forcedRecycles; },
    /** Claim a browser slot; resolves with the browser generation. */
    async acquire() {
      while (paused) await new Promise((resolve) => { resumeWaiters.push(resolve); });
      active++;
      return generation;
    },
    release() {
      active = Math.max(0, active - 1);
      if (active === 0) wake(zeroWaiters);
    },
    /** Count one completed path. */
    countPage() { pages++; sinceForced++; },
    /** Ask for a fresh browser; ignored if `gen` is already replaced. */
    requestRecycle(gen) {
      if (every <= 0) return false;
      if (gen !== undefined && gen !== generation) return false;
      forced = true;
      return true;
    },
    /** Swap the browser if due.  Never throws. */
    async maybeRecycle() {
      if (paused || !due()) return false;
      paused = true;
      const processed = pages;
      const isForced = pages < every;
      try {
        while (active > 0) {
          const drained = await withDeadline(
            new Promise((resolve) => { zeroWaiters.push(resolve); }),
            drainTimeoutMs
          );
          if (!drained) onLog(`recycle: ${active} page(s) still in flight after ${drainTimeoutMs}ms — waiting (a leaked page never released its slot)`);
        }
        recycles++;
        if (isForced) { forcedRecycles++; sinceForced = 0; }
        const swapped = await withDeadline(recycle(processed, { forced: isForced }), recycleTimeoutMs);
        if (!swapped) onLog(`recycle: browser swap exceeded ${recycleTimeoutMs}ms — continuing`);
        return swapped;
      } catch (err) {
        onLog(`recycle: failed (${err && err.message ? err.message : err}) — continuing`);
        return false;
      } finally {
        pages = 0;
        forced = false;
        generation++;
        paused = false;
        wake(resumeWaiters);
      }
    },
  };
}

/**
 * Render `items` through the gate with per-attempt watchdog and retries.
 * `render(item, index, token)` may set `token.cancel` to tear down a wedged
 * attempt; a timed-out attempt keeps its slot until cancelled/settled
 * (bounded by `abandonGraceMs`) so a swap never lands under it.
 * Exported for unit tests.
 */
export async function runRenderQueue({
  items,
  concurrency = 1,
  gate,
  render,
  pageTimeoutMs = 0,
  maxRetries = 2,
  abandonGraceMs = 15000,
  labelOf = (item) => String(item),
  onRetry = () => {},
  onFail = () => {},
} = {}) {
  let index = 0;
  const failures = [];

  async function worker() {
    while (true) {
      const i = index++;
      if (i >= items.length) return;
      const item = items[i];
      const label = labelOf(item);
      let attempt = 0;
      while (true) {
        const token = { abandoned: false, failure: null, cancel: null };
        const gen = await gate.acquire();
        let timedOut = false;
        try {
          const run = Promise.resolve().then(() => render(item, i, token));
          const finished = await withDeadline(run, pageTimeoutMs);
          if (!finished) {
            timedOut = true;
            token.abandoned = true;
            token.failure = { path: label, message: `page render exceeded ${pageTimeoutMs}ms` };
            // Hold the slot until the orphan is torn down
            await withDeadline(Promise.resolve().then(() => token.cancel?.()).catch(() => {}), abandonGraceMs);
            await withDeadline(run.catch(() => {}), abandonGraceMs);
          }
        } catch (err) {
          token.failure = { path: label, message: err && err.message ? err.message : String(err) };
        } finally {
          gate.release();
        }
        if (!token.failure) { gate.countPage(); break; }
        if (attempt >= maxRetries) {
          failures.push(token.failure);
          onFail(token.failure, failures.length);
          gate.countPage();
          gate.requestRecycle(gen);
          break;
        }
        const immediate = isTransientFrameError(token.failure.message);
        // Suspect browser: fresh one before the retry
        if (timedOut || (!immediate && attempt + 1 >= Math.ceil(maxRetries / 2))) {
          gate.requestRecycle(gen);
          await gate.maybeRecycle();
        }
        attempt++;
        onRetry(token.failure, attempt, immediate);
        if (!immediate) await new Promise((r) => setTimeout(r, 500 * attempt));
      }
      await gate.maybeRecycle();
    }
  }

  await Promise.all(Array.from({ length: Math.min(concurrency, items.length || 1) }, () => worker()));
  return failures;
}

// --- Config ------------------------------------------------------------------

function parseArgs() {
  const args = process.argv.slice(2);
  const out = {};
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--base' && args[i + 1]) { out.baseUrl = args[++i]; continue; }
    if (args[i] === '--local' && args[i + 1]) { out.localUrl = args[++i]; continue; }
    if (args[i] === '--live' && args[i + 1]) { out.liveUrl = args[++i]; continue; }
    if (args[i] === '--out' && args[i + 1]) { out.output = args[++i]; continue; }
    if (args[i] === '--root' && args[i + 1]) { out.root = args[++i]; continue; }
    if (args[i] === '--serve') { out.serve = true; continue; }
    if (args[i] === '--wait' && args[i + 1]) { out.wait = parseInt(args[++i], 10); continue; }
    if (args[i] === '--wait-after-idle' && args[i + 1]) { out.waitAfterIdle = parseInt(args[++i], 10); continue; }
    if (args[i] === '--settle' && args[i + 1]) { out.settle = args[++i]; continue; }
    if (args[i] === '--concurrency' && args[i + 1]) { out.concurrency = parseInt(args[++i], 10); continue; }
    if (args[i] === '--retries' && args[i + 1]) { out.retries = parseInt(args[++i], 10); continue; }
    if (args[i] === '--incremental') { out.incremental = true; continue; }
    if (args[i] === '--no-incremental') { out.noIncremental = true; continue; }
    if (args[i] === '--run-cache') { out.runCache = true; continue; }
    if (args[i] === '--no-run-cache') { out.runCache = false; continue; }
    if (args[i] === '--dry-run') { out.dryRun = true; continue; }
    if (args[i] === '--force-lock') { out.forceLock = true; continue; }
    if (args[i] === '--debug-prerender') { out.debugPrerender = true; continue; }
    if (args[i] === '--locale-substitution') { out.localeSubstitution = true; continue; }
    if (args[i] === '--no-locale-substitution') { out.localeSubstitution = false; continue; }
    if (args[i] === '--locale-substitution-exclude' && args[i + 1]) { out.localeSubstitutionExclude = args[++i]; continue; }
    if (args[i] === '--locale-substitution-exclude-paths' && args[i + 1]) { out.localeSubstitutionExcludePaths = args[++i]; continue; }
  }
  return out;
}

function loadConfig(rootDir) {
  const manifestPath = join(rootDir, 'manifest.json');
  if (!existsSync(manifestPath)) {
    return { prerender: {} };
  }
  const raw = readFileSync(manifestPath, 'utf8');
  let manifest;
  try {
    manifest = JSON.parse(raw);
  } catch {
    return { prerender: {} };
  }
  return manifest;
}

/**
 * Incremental policy: on by default — every run records, and skips routes the
 * ledger proves unchanged.  --no-incremental renders everything but still
 * refreshes the ledger.  Config `incremental: false` is fully off (no capture,
 * no ledger) unless --incremental overrides it.
 */
function resolveIncrementalPolicy({ configValue, flagIncremental, flagNoIncremental }) {
  const participates = flagIncremental === true || configValue !== false;
  return {
    record: participates,
    skip: participates && flagNoIncremental !== true,
    explicit: flagIncremental === true || configValue === true,
  };
}

/** Extra ms after the page settles, before snapshot: CLI, then config. */
function resolveWaitAfterIdle(cliValue, configValue) {
  const v = Number(cliValue ?? configValue ?? 0);
  return Number.isFinite(v) && v > 0 ? v : 0;
}

function resolveConfig() {
  const cli = parseArgs();
  const cwd = process.cwd();
  const root = resolve(cwd, cli.root ?? '.');
  const manifest = loadConfig(root);
  // Render config lives under manifest.render (per schema + docs). Older
  // projects used manifest.prerender — keep reading it as a fallback so they
  // don't silently lose their config.
  const pre = manifest.render ?? manifest.prerender ?? {};

  const localUrl = (cli.localUrl ?? cli.baseUrl ?? process.env.PRERENDER_BASE ?? pre.localUrl ?? pre.baseUrl)?.replace(/\/$/, '');
  const serve = cli.localUrl ? false : (cli.serve !== undefined ? !!cli.serve : true);
  if (!serve && !localUrl) {
    console.error('prerender: localUrl is required when not using built-in server. Set manifest.prerender.localUrl or use --local.');
    process.exit(1);
  }
  const liveUrl = (cli.liveUrl ?? process.env.PRERENDER_LIVE ?? manifest.live_url ?? manifest.liveUrl ?? pre.live_url ?? pre.liveUrl ?? localUrl ?? '')?.replace(/\/$/, '');

  return {
    localUrl: localUrl ?? '',
    liveUrl,
    serve,
    output: resolve(root, cli.output ?? pre.output ?? 'website'),
    root,
    manifest,
    routerBase: pre.routerBase ?? null,
    /** Logical path prefixes (after locale) that skip sticky locale prefix; see manifest:locale-route-exclude */
    localeRouteExclude: normalizeLocaleRouteExclude(
      pre.localeRouteExclude ?? pre.localeStickyExclude
    ),
    locales: pre.locales,
    redirects: Array.isArray(pre.redirects) ? pre.redirects : [],
    wait: cli.wait ?? pre.wait ?? null,
    waitAfterIdle: resolveWaitAfterIdle(cli.waitAfterIdle, pre.waitAfterIdle),
    // 'auto' (opt-in): skip the fixed settle windows when the page is provably quiet
    settle: (cli.settle ?? pre.settle) === 'auto' ? 'auto' : 'fixed',
    // Default concurrency: 2.  Chromium per-page memory overhead is large and
    // our hydration source-attribute map adds more per page.  On big sites
    // (>100 routes) higher concurrency crashes the browser with OOM/target
    // closed errors.  Users can override for small projects with --concurrency.
    concurrency: Math.max(1, cli.concurrency ?? pre.concurrency ?? 2),
    retries: Math.max(0, cli.retries ?? pre.retries ?? 2),
    // Locale substitution on/off + exclusions — read from CLI, then manifest.json
    // prerender.*, like their sibling config values above (was hardcoded before).
    localeSubstitution: cli.localeSubstitution ?? pre.localeSubstitution ?? true,
    localeSubstitutionExclude: normalizeLocaleRouteExclude(
      cli.localeSubstitutionExclude ?? pre.localeSubstitutionExclude
    ),
    /** Route globs (e.g. "articles/*"), matched against the locale-stripped route —
     *  matching routes are Puppeteer-rendered for every locale instead of substituted. */
    localeSubstitutionExcludePaths: normalizeLocaleRouteExclude(
      cli.localeSubstitutionExcludePaths ?? pre.localeSubstitutionExcludePaths
    ),
    /** Explicit locale-neutral paths to render in addition to those discovered automatically.
     *  Each entry is expanded to all locale variants (e.g. "legal/privacy" → "cs/legal/privacy", ...) */
    paths: Array.isArray(pre.paths)
      ? pre.paths.map((p) => String(p).replace(/^\/+|\/+$/g, '')).filter(Boolean)
      : [],
    // Incremental renders: see resolveIncrementalPolicy.  `incremental` gates
    // skipping; `incrementalRecord` gates capture + ledger writes.
    ...(() => {
      const p = resolveIncrementalPolicy({
        configValue: pre.incremental,
        flagIncremental: cli.incremental,
        flagNoIncremental: cli.noIncremental,
      });
      return { incremental: p.skip, incrementalRecord: p.record, incrementalExplicit: p.explicit };
    })(),
    // Requests ABORTED during prerender (substring match, `*` glob within a
    // pattern).  blockTelemetry (default on) adds TELEMETRY_BLOCK_PATTERNS.
    blockRequests: Array.isArray(pre.blockRequests) ? pre.blockRequests.map((p) => String(p)).filter(Boolean) : [],
    blockTelemetry: pre.blockTelemetry !== false,
    // Run-scoped cross-origin response cache (render.runCache / --no-run-cache).
    runCache: cli.runCache ?? pre.runCache !== false,
    dryRun: !!cli.dryRun,
    forceLock: !!cli.forceLock,
    debugPrerender: !!cli.debugPrerender,
    // render.icons: "lazy" strips prerender-inlined x-icon SVGs from the
    // output — the icons plugin re-renders them at boot (decorative content;
    // an icon-heavy nav duplicates kilobytes of identical SVG per link).
    lazyIcons: pre.icons === 'lazy',
    // Cap on the manifest:render-ready wait.  When the data plugin dispatches
    // the event, we resolve immediately; when it doesn't (most projects), we
    // fall back to the timeout.  10s gives slow data plugin pipelines a
    // chance while bounding worst-case per-path overhead.
    pipelineTimeout: 10000,
    // SEO / AEO meta injection — see metaInjection() and the prerender.meta
    // section of manifest.json.  Layered precedence (highest first):
    //   1. <template data-head> per-route (already in DOM at snapshot time)
    //   2. <head> in index.html (already in DOM at snapshot time)
    //   3. prerender.meta.* expressions (Alpine-evaluated per route)
    //   4. prerender.meta.fallback.* (static strings if expression empty)
    //   5. PWA-style manifest.json fields (name, description, author, icons)
    //   6. Smart defaults derived from the rendered DOM (h1, first p, etc.)
    //
    // Each layer only fills slots not yet present.  An empty <title></title>
    // or one matching manifest.json "name" counts as missing (placeholder rule).
    seo: seoConfigFromManifest(manifest),
  };
}

// Project files by root-relative path; null when absent.
function fsReader(rootDir) {
  return (rel) => {
    const p = join(rootDir, String(rel).replace(/^\/+/, ''));
    return existsSync(p) ? readFileSync(p, 'utf8') : null;
  };
}

function discoverLocales(manifest, rootDir) {
  return discoverLocalesFrom(manifest, fsReader(rootDir));
}

function discoverRoutes(manifest, rootDir) {
  return discoverRoutesFrom(manifest, fsReader(rootDir), (m) => process.stderr.write(m));
}

// --- Normalize path to file path (no leading slash, empty = index) -----------

function validatePrerenderedOutput(outputDir, pathList) {
  const invalidPathTokens = pathList.filter((p) => /(^|\/)[*=]/.test(p) || p.includes('/*') || p.includes('*'));
  if (invalidPathTokens.length > 0) {
    throw new Error(`prerender validation failed: invalid discovered route token(s): ${invalidPathTokens.join(', ')}`);
  }

  const badFolders = [];
  function walk(dir, rel = '') {
    const entries = readdirSync(dir, { withFileTypes: true });
    for (const ent of entries) {
      if (!ent.isDirectory()) continue;
      const seg = ent.name;
      const nextRel = rel ? `${rel}/${seg}` : seg;
      if (seg.includes('*') || seg.startsWith('=')) badFolders.push(nextRel);
      walk(join(dir, seg), nextRel);
    }
  }
  if (existsSync(outputDir)) walk(outputDir, '');
  if (badFolders.length > 0) {
    throw new Error(`prerender validation failed: invalid output folder(s): ${badFolders.join(', ')}`);
  }
}

// --- Strip scripts injected at runtime during prerender ---
// The Manifest loader, Alpine, plugins, and third-party libraries inject
// <script> tags into the DOM during the Puppeteer render.  These must be
// removed from the serialized HTML so the loader can re-inject them fresh
// at runtime (otherwise the addScript function finds an existing tag, waits
// for a load event that already fired, and hangs forever).
//
// Approach: diff the prerendered HTML against the ORIGINAL index.html from
// disk.  Any <script src="..."> whose src does NOT appear in the original
// file was injected at runtime and must be stripped.  Inline scripts without
// src are left alone (author-written analytics snippets, etc.).
//
// This is future-proof — new framework plugins, Alpine version bumps, and
// arbitrary third-party scripts (webchat, analytics) are all handled
// automatically without maintaining a hardcoded allowlist.
let _originalScriptSrcs = null;

function buildOriginalScriptSrcSet(rootDir) {
  if (_originalScriptSrcs) return _originalScriptSrcs;
  const indexPath = join(rootDir, 'index.html');
  _originalScriptSrcs = scriptSrcSet(existsSync(indexPath) ? readFileSync(indexPath, 'utf8') : '');
  return _originalScriptSrcs;
}

function stripInjectedPluginScripts(html, rootDir) {
  return stripInjectedScripts(html, buildOriginalScriptSrcSet(rootDir));
}

function indexHtmlUsesTailwind(rootDir) {
  const indexPath = join(rootDir, 'index.html');
  if (!existsSync(indexPath)) return false;
  return htmlUsesRuntimeTailwind(readFileSync(indexPath, 'utf8'));
}

function tailwindMissingMessage() {
  return [
    'prerender: tailwindcss not found in this project or globally. Install once for every project on this device:',
    '  npm i -g tailwindcss @tailwindcss/cli',
    '(or per project: npm i -D tailwindcss @tailwindcss/cli)',
  ].join('\n');
}

/** Strict-hoisting installs (pnpm) nest tailwindcss under the project's @tailwindcss/cli. */
function projectCliDeclaresTailwind(rootDir) {
  try {
    const cliPkg = require.resolve('@tailwindcss/cli/package.json', { paths: [rootDir] });
    createRequire(cliPkg).resolve('tailwindcss');
    return true;
  } catch {
    return false;
  }
}

/** The exact @tailwindcss/cli that npx downloads when no installed CLI is found. */
const TAILWIND_CLI_VERSION = '4.3.5';

/** Bin file of the package at a resolved package.json path. */
function cliBinFrom(pkgPath) {
  try {
    const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'));
    const bin = typeof pkg.bin === 'string' ? pkg.bin : pkg.bin?.tailwindcss || Object.values(pkg.bin || {})[0];
    return bin ? join(dirname(pkgPath), bin) : null;
  } catch {
    return null;
  }
}

/** The project's own Tailwind CLI, or the bare project scope when it has none. */
function projectTailwind(rootDir) {
  const cliPkg = resolveDependency('@tailwindcss/cli/package.json', rootDir, []);
  const cliBin = cliPkg ? cliBinFrom(cliPkg.path) : null;
  return cliBin ? { scope: 'project', cliBin } : { scope: 'project' };
}

/** An installed CLI runs as is; otherwise npx runs the pinned @tailwindcss/cli. A global v4 gets NODE_PATH set. */
function locateTailwind(rootDir, roots = globalModuleRoots) {
  const tw = resolveDependency('tailwindcss', rootDir, roots);
  if (!tw || tw.scope !== 'project') {
    if (projectCliDeclaresTailwind(rootDir)) return projectTailwind(rootDir);
    if (!tw) return null;
  }
  if (tw.scope === 'project') return projectTailwind(rootDir);
  const twPkg = resolveDependency('tailwindcss/package.json', rootDir, roots);
  // The v4 CLI can't compile against a global v3.
  try {
    if (twPkg && Number(JSON.parse(readFileSync(twPkg.path, 'utf8')).version?.split('.')[0]) < 4) return null;
  } catch {
    // unreadable version: try it
  }
  const modulesDir = twPkg ? dirname(dirname(twPkg.path)) : null;
  const cliPkg = resolveDependency('@tailwindcss/cli/package.json', rootDir, roots);
  const cliBin = cliPkg ? cliBinFrom(cliPkg.path) : null;
  return { scope: 'global', modulesDir, cliBin };
}

/** Command, args and env for the Tailwind CLI. */
function tailwindCliCommand(location, cliArgs, env = process.env) {
  const pinned = ['--yes', `@tailwindcss/cli@${TAILWIND_CLI_VERSION}`, ...cliArgs];
  if (location?.scope !== 'global') {
    if (location?.cliBin) return { cmd: process.execPath, args: [location.cliBin, ...cliArgs], env };
    return { cmd: 'npx', args: pinned, env };
  }
  const nodePath = [location.modulesDir, env.NODE_PATH].filter(Boolean).join(delimiter);
  const runEnv = nodePath ? { ...env, NODE_PATH: nodePath } : env;
  if (location.cliBin) return { cmd: process.execPath, args: [location.cliBin, ...cliArgs], env: runEnv };
  return { cmd: 'npx', args: pinned, env: runEnv };
}

/** True when the project's package.json declares tailwindcss or @tailwindcss/cli. */
function projectDeclaresTailwind(rootDir) {
  try {
    const pkg = JSON.parse(readFileSync(join(rootDir, 'package.json'), 'utf8'));
    return ['dependencies', 'devDependencies'].some((k) => pkg?.[k] && ('tailwindcss' in pkg[k] || '@tailwindcss/cli' in pkg[k]));
  } catch {
    return false;
  }
}

function tailwindHardFailMessage(rootDir) {
  return `prerender aborted: this project declares tailwindcss in package.json but the Tailwind CLI was not found in ${rootDir}, and this is a non-interactive run, so continuing would ship runtime Tailwind in every page instead of the shared compiled stylesheet. Run "npm ci" (or "npm install") in the project to install it, or "npm i -g tailwindcss @tailwindcss/cli" to install it device-wide, then render again.`;
}

function tailwindCliFailMessage(rootDir, cause, compileError = false) {
  const fix = compileError
    ? 'Fix the CSS in manifest.prerender.tailwindInput or the text/tailwindcss blocks in index.html'
    : 'Run "npm ci" (or "npm install") in the project so its Tailwind v4 CLI is installed, or "npm i -g tailwindcss @tailwindcss/cli" to install it device-wide';
  return `prerender aborted: the Tailwind CLI failed in ${rootDir} (${cause}), and this is a non-interactive run of a project that declares tailwindcss, so continuing would ship runtime Tailwind in every page instead of the shared compiled stylesheet. ${fix}, then render again.`;
}

function expectedAbort(message) {
  const err = new Error(message);
  err.expected = true;
  return err;
}

/** One-line cause for a failed Tailwind CLI run: the first `*Error` line (a Node stack opens with loader frames), else the first line past colour codes, its banner, the bare Error: header and box rules. */
function tailwindCliFailCause(r) {
  if (r.error) return r.error.message;
  const lines = `${r.stderr || ''}\n${r.stdout || ''}`.split('\n')
    .map((l) => l.replace(/\x1b\[[0-9;]*[A-Za-z]/g, '').replace(/[\u2500-\u257f]/g, '').trim())
    .filter((l) => !/^≈\s*tailwindcss\b/i.test(l) && !/^error:?$/i.test(l) && /[\p{L}\p{N}]/u.test(l));
  const line = lines.find((l) => /^\w*Error\b/.test(l)) ?? lines[0];
  const code = r.status == null ? `signal ${r.signal}` : `exit code ${r.status}`;
  // 300: the native-binding message puts its npm fix after ~190 chars
  return line ? `${code}: ${line.length > 300 ? line.slice(0, 300) + '…' : line}` : code;
}

const TAILWIND_INSTALL_ERROR = /\b(npm (ERR|error)|E(NOTFOUND|AI_AGAIN|TIMEDOUT|CONNREFUSED|CONNRESET|404)|MODULE_NOT_FOUND|ERR_MODULE_NOT_FOUND|Cannot find (module|package|native binding)|Failed to load native binding|ERR_DLOPEN_FAILED|could not determine executable|fetch failed|command not found)\b/i;

/** True when the CLI ran and rejected the CSS, not when it couldn't be fetched or loaded. */
function isTailwindCompileError(r) {
  if (r.error || r.status == null) return false;
  return !TAILWIND_INSTALL_ERROR.test(`${r.stderr || ''}\n${r.stdout || ''}`);
}

function promptContinueWithRuntimeTailwind(rootDir) {
  const installMsg = [
    tailwindMissingMessage(),
    '',
    `Project: ${rootDir}`,
    '',
    'Continue prerender with runtime data-tailwind instead? [P]roceed/[E]nd (default: P): ',
  ].join('\n');
  process.stdout.write(`${installMsg}\n`);

  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    process.stdout.write(
      'prerender: non-interactive terminal detected; continuing with runtime data-tailwind behavior.\n'
    );
    return true;
  }
  const buf = Buffer.alloc(1);
  let answer = '';
  while (true) {
    const n = readSync(0, buf, 0, 1, null);
    if (n <= 0) break;
    const ch = buf.toString('utf8', 0, n);
    if (ch === '\n' || ch === '\r') break;
    answer += ch;
  }
  const normalized = answer.trim().toLowerCase();
  return normalized === '' || normalized === 'p' || normalized === 'proceed' || normalized === 'y' || normalized === 'yes';
}

/**
 * Drop preflight rules that override Manifest's zero-specificity base styles when linked after manifest.css:
 * the universal box reset (Manifest's reset is identical) and `hr`. Runtime Tailwind ships no preflight.
 */
function stripTailwindPreflightConflicts(css) {
  return css
    .replace(/\*\s*,\s*::after\s*,\s*::before\s*,\s*::backdrop\s*,\s*::file-selector-button\s*\{[^}]*\}/g, '')
    .replace(/(\s*)hr\s*\{\s*height:\s*0;\s*color:\s*inherit;\s*border-top-width:\s*1px;?\s*\}/g, '');
}

const stripCssComments = (css) => String(css || '')
  .replace(/("(?:[^"\\\n]|\\[\s\S])*"|'(?:[^'\\\n]|\\[\s\S])*')|\/\*[\s\S]*?(?:\*\/|$)/g, (m, str) => str ?? '');
// Live engine maps these relative imports to Tailwind's own files
const LIVE_VIRTUAL_IMPORT_RE = /(@import\s+)(["'])\.\/(preflight|theme|utilities)\.css\2/g;

/** Author `<style type="text/tailwindcss">` blocks, comments stripped, in document order. */
function authorTailwindCss(html) {
  const styleRe = /<style\b[^>]*(?<![\w-])type\s*=\s*(["']?)text\/tailwindcss\1(?=[\s>])[^>]*>([\s\S]*?)<\/style>/gi;
  const live = String(html || '').replace(/<!--[\s\S]*?(?:-->|$)/g, '').replace(/<template\b[\s\S]*?<\/template>/gi, '');
  return [...live.matchAll(styleRe)]
    .map(m => stripCssComments(m[2]).replace(LIVE_VIRTUAL_IMPORT_RE, '$1$2tailwindcss/$3.css$2').trim())
    .filter(Boolean).join('\n');
}

/**
 * CLI entry CSS, mirroring the live engine: author blocks, then Manifest's variants
 * (live appends them last); an author's dark wins. Author `@import`s replace the default.
 */
function buildTailwindCliInput({ importPath = 'tailwindcss', inputCss = '', indexHtml = '', excludeSources = [] } = {}) {
  let author = authorTailwindCss(indexHtml);
  const custom = importPath !== 'tailwindcss';
  if (custom) author = author.replace(/@import\s(?:"[^"]*"|'[^']*'|[^;"'])*;/g, '').trim();
  const lines = [];
  if (custom || !/@import\s/.test(author)) lines.push(`@import ${JSON.stringify(importPath)};`);
  if (author) lines.push(author);
  // v4 auto-detects sources (gitignore only); never scan render output or caches
  for (const dir of new Set(excludeSources)) lines.push(`@source not ${JSON.stringify('./' + dir)};`);
  lines.push(...TAILWIND_CUSTOM_VARIANTS);
  if (!AUTHOR_DARK_RE.test(author) && !AUTHOR_DARK_RE.test(stripCssComments(inputCss))) lines.push(TAILWIND_DARK_VARIANT);
  return lines.join('\n') + '\n';
}

/**
 * Build a static Tailwind stylesheet via @tailwindcss/cli (v4+), scanning project sources.
 * Only runs when the project uses data-tailwind on the manifest script tag (auto-detected).
 * Set manifest.prerender.tailwindInput to a custom CSS entry file if needed.
 */
function runTailwindCliForPrerender(rootDir, outputDir, pre, roots = globalModuleRoots, interactive = !!(process.stdin.isTTY && process.stdout.isTTY)) {
  if (!indexHtmlUsesTailwind(rootDir)) return false;

  const outCss = join(outputDir, 'prerender.tailwind.css');
  const tailwind = locateTailwind(rootDir, roots);
  if (!tailwind) {
    if (!interactive && projectDeclaresTailwind(rootDir)) throw expectedAbort(tailwindHardFailMessage(rootDir));
    const proceed = promptContinueWithRuntimeTailwind(rootDir);
    if (!proceed) {
      throw new Error('prerender aborted: install tailwindcss/@tailwindcss/cli or remove data-tailwind from your manifest script tag.');
    }
    process.stdout.write('prerender: continuing with runtime data-tailwind behavior.\n');
    return false;
  }
  let userPath = null;
  const userInput = pre?.tailwindInput;
  if (typeof userInput === 'string' && userInput.trim()) {
    userPath = resolve(rootDir, userInput.trim());
    if (!existsSync(userPath)) userPath = null;
  }
  const inputPath = join(rootDir, `.mnfst-prerender-tailwind-input.${process.pid}-${Math.random().toString(36).slice(2, 8)}.css`);
  const excludeSources = ['.mnfst-cache'];
  // Staging and the previous render's output: scanning last render's HTML adds classes from its text
  const outDirs = outputDir.endsWith('.mnfst-staging') ? [outputDir.slice(0, -'.mnfst-staging'.length), outputDir] : [outputDir];
  for (const dir of outDirs.reverse()) {
    const outRel = relative(rootDir, dir).split(sep).join('/');
    if (outRel && !outRel.startsWith('..') && !isAbsolute(outRel) && !excludeSources.includes(outRel)) excludeSources.unshift(outRel);
  }
  writeFileSync(inputPath, buildTailwindCliInput({
    excludeSources,
    importPath: userPath ? './' + relative(rootDir, userPath).split(sep).join('/') : 'tailwindcss',
    inputCss: userPath ? readFileSync(userPath, 'utf8') : '',
    indexHtml: readFileSync(join(rootDir, 'index.html'), 'utf8'),
  }), 'utf8');

  const args = ['-i', inputPath, '-o', outCss];

  process.stdout.write('prerender: compiling Tailwind CSS (this may take a minute)...\n');
  const run = tailwindCliCommand(tailwind, args);
  let r;
  try {
    r = spawnSync(run.cmd, run.args, {
      cwd: rootDir,
      encoding: 'utf8',
      env: run.env,
      shell: process.platform === 'win32' && run.cmd === 'npx',
    });
  } finally {
    try {
      unlinkSync(inputPath);
    } catch {
      // ignore
    }
  }
  const strict = !interactive && projectDeclaresTailwind(rootDir);
  if (r.status !== 0) {
    if (strict) {
      if (r.stderr) process.stderr.write(r.stderr.endsWith('\n') ? r.stderr : `${r.stderr}\n`);
      throw expectedAbort(tailwindCliFailMessage(rootDir, tailwindCliFailCause(r), isTailwindCompileError(r)));
    }
    console.error('prerender: Tailwind CLI failed; install with `npm i -g tailwindcss @tailwindcss/cli` (or per project: `npm i -D tailwindcss @tailwindcss/cli`), or check tailwindInput in manifest.prerender and the text/tailwindcss blocks in index.html.');
    if (r.stderr) console.error(r.stderr);
    if (r.stdout) console.error(r.stdout);
    return false;
  }
  if (!existsSync(outCss)) {
    if (strict) throw expectedAbort(tailwindCliFailMessage(rootDir, 'no prerender.tailwind.css was written'));
    console.error('prerender: Tailwind CLI did not produce prerender.tailwind.css');
    return false;
  }
  try {
    const compiled = readFileSync(outCss, 'utf8');
    const stripped = stripTailwindPreflightConflicts(compiled);
    if (stripped !== compiled) writeFileSync(outCss, stripped, 'utf8');
  } catch (e) {
    console.warn('prerender: failed to strip conflicting Tailwind preflight rules:', e?.message || e);
  }
  process.stdout.write(`prerender: wrote ${relative(rootDir, outCss)}\n`);
  return true;
}

function walkHtmlFiles(dir, out = []) {
  for (const ent of readdirSync(dir, { withFileTypes: true })) {
    if (ent.name.startsWith('.')) continue;
    const p = join(dir, ent.name);
    if (ent.isDirectory()) {
      if (ent.name === 'node_modules') continue;
      walkHtmlFiles(p, out);
    } else if (ent.name.endsWith('.html')) out.push(p);
  }
  return out;
}

function depthFromOutputRoot(outputDir, filePath) {
  const rel = relative(outputDir, dirname(filePath));
  if (!rel || rel === '.') return 0;
  return rel.split(sep).filter(Boolean).length;
}

/** Inject stylesheet link with root-absolute href (avoids ../ resolving under locale segments like /en/page/).
 * `attrs` (e.g. `data-mnfst-utilities`) lets the runtime utilities plugin find and skip classes this sheet covers. */
function postProcessInjectStylesheetLink(outputDir, filename, routerBasePath, attrs = '') {
  const cssPath = join(outputDir, filename);
  if (!existsSync(cssPath)) return;
  const stat = statSync(cssPath);
  if (stat.size === 0) return;

  const href = buildRootAssetPath(routerBasePath, filename);
  const tag = `<link rel="stylesheet" href="${href}"${attrs ? ` ${attrs}` : ''}>`;
  const files = walkHtmlFiles(outputDir);
  for (const file of files) {
    let html = readFileSync(file, 'utf8');
    html = injectBeforeHeadClose(html, tag);
    writeFileSync(file, html, 'utf8');
  }
}

// --- (Removed) We used to strip x-text containing product. / feature. to avoid wrong-scope errors

// --- Strip x-text and x-html that reference $x when static/SEO (content already in snapshot).

// --- Don't bake Alpine-only state into the snapshot; only $x-driven content should be prerendered.

// --- Rewrite asset URLs: depth = segments from this HTML file up to output root (website). ----
// All project assets are copied into output, so root-relative paths become relative within output.
// Do NOT rewrite href on <a> tags (navigation links); only rewrite link/script/img so router gets clean paths.

// --- Canonical and hreflang (per-page injection) ---

// --- Locale text substitution (Node.js post-processing — no Puppeteer for locale variants) ------

/**
 * Load the key→value content data for every locale from every CSV that has locale columns.
 * Returns Map<locale, { key: value }>.
 */
function loadAllLocaleContentData(manifest, rootDir, locales, defaultLocale) {
  const data = manifest?.data;
  if (!data || typeof data !== 'object') return new Map();
  const defaultLoc = defaultLocale || locales[0];

  // Lazy-load js-yaml for parsing per-locale YAML files
  let jsYaml = null;
  try { jsYaml = require('js-yaml'); } catch { /* yaml not available; YAML locale files will be skipped */ }

  // A root-level YAML/JSON LIST (e.g. articles.<locale>.yaml) has no natural
  // key to merge on — key each item by the first present of slug/id/key/path,
  // falling back to its index, so same-item pairing works across locales.
  function arrayItemKey(item, idx) {
    if (item && typeof item === 'object' && !Array.isArray(item)) {
      const k = item.slug ?? item.id ?? item.key ?? item.path;
      if (k != null) return String(k);
    }
    return String(idx);
  }
  function arrayToKeyedObject(arr) {
    const out = {};
    arr.forEach((item, idx) => { out[arrayItemKey(item, idx)] = item; });
    return out;
  }

  // Deep-merge source into target (for combining multiple data sources per locale).
  // A root-level array source is keyed first (see above) then merged as an object.
  function deepMerge(target, source) {
    if (!source || typeof source !== 'object') return;
    const src = Array.isArray(source) ? arrayToKeyedObject(source) : source;
    for (const key of Object.keys(src)) {
      if (src[key] && typeof src[key] === 'object' && !Array.isArray(src[key])) {
        target[key] = (target[key] && typeof target[key] === 'object') ? target[key] : {};
        deepMerge(target[key], src[key]);
      } else {
        // Don't overwrite an existing nested object with a primitive — that creates
        // type asymmetry across locales and causes '[object Object]' in substitution pairs
        if (target[key] && typeof target[key] === 'object') continue;
        target[key] = src[key];
      }
    }
  }

  const result = new Map();
  for (const locale of locales) result.set(locale, {});

  // A configured per-locale source that resolves to 0 substitution pairs against
  // the default locale is silent data loss (e.g. the array-rooted bug above, before
  // the fix) — warn once per (source, locale) so it surfaces instead of shipping quietly.
  const warnedZeroPairs = new Set();
  function warnIfZeroPairs(name, locale, defaultData, localeData) {
    if (locale === defaultLoc || !defaultData || !localeData) return;
    const warnKey = `${name}:${locale}`;
    if (warnedZeroPairs.has(warnKey)) return;
    if (buildSubstitutionPairs(defaultData, localeData).length === 0) {
      warnedZeroPairs.add(warnKey);
      console.warn(`prerender: warning — locale source ${name} (${locale}) produced 0 substitution pairs`);
    }
  }

  // Read just the header row of a CSV to check which locale columns it contains.
  function csvLocaleColumns(csvPath) {
    if (!existsSync(csvPath)) return new Set();
    try {
      const firstLine = readFileSync(csvPath, 'utf8').split(/\r?\n/)[0] || '';
      return new Set(splitCsvLine(firstLine).slice(1)); // skip key column
    } catch { return new Set(); }
  }

  for (const [name, value] of Object.entries(data)) {
    if (typeof value === 'string') {
      // Single CSV with locale columns (all locales in one file)
      if (value.endsWith('.csv')) {
        const csvPath = join(rootDir, value.startsWith('/') ? value.slice(1) : value);
        const cols = csvLocaleColumns(csvPath);
        const defaultData = cols.has(defaultLoc) ? parseCsvToKeyValue(csvPath, defaultLoc) : null;
        for (const locale of locales) {
          // Only include locales the CSV actually declares; falling back to the English
          // column for a missing locale silently poisons substitution pairs with English values.
          if (!cols.has(locale)) continue;
          const localeData = parseCsvToKeyValue(csvPath, locale);
          deepMerge(result.get(locale), localeData);
          warnIfZeroPairs(name, locale, defaultData, localeData);
        }
      }
    } else if (value && typeof value === 'object' && !Array.isArray(value)) {
      if (value.locales) {
        // { locales: "/path/to/multi-locale.csv" } format
        const refs = Array.isArray(value.locales) ? value.locales : [value.locales];
        for (const ref of refs) {
          if (typeof ref !== 'string' || !ref.endsWith('.csv')) continue;
          const csvPath = join(rootDir, ref.startsWith('/') ? ref.slice(1) : ref);
          const cols = csvLocaleColumns(csvPath);
          const defaultData = cols.has(defaultLoc) ? parseCsvToKeyValue(csvPath, defaultLoc) : null;
          for (const locale of locales) {
            if (!cols.has(locale)) continue;
            const localeData = parseCsvToKeyValue(csvPath, locale);
            deepMerge(result.get(locale), localeData);
            warnIfZeroPairs(name, locale, defaultData, localeData);
          }
        }
      } else {
        // Per-locale files: { "en": "/data/content.en.yaml", "fr": "/data/content.fr.yaml", ... }
        // (each file's content may be an object OR a root-level array — see deepMerge).
        const loadedByLocale = new Map();
        for (const [localeKey, filePath] of Object.entries(value)) {
          if (!locales.includes(localeKey) || typeof filePath !== 'string') continue;
          const fullPath = join(rootDir, filePath.startsWith('/') ? filePath.slice(1) : filePath);
          if (!existsSync(fullPath)) continue;
          let localeData = null;
          try {
            const raw = readFileSync(fullPath, 'utf8');
            if ((filePath.endsWith('.yaml') || filePath.endsWith('.yml')) && jsYaml) {
              localeData = jsYaml.load(raw);
            } else if (filePath.endsWith('.json')) {
              localeData = JSON.parse(raw);
            } else if (filePath.endsWith('.csv')) {
              localeData = parseCsvToKeyValue(fullPath, localeKey);
            }
          } catch { /* ignore parse errors for individual locale files */ }
          if (localeData && typeof localeData === 'object') {
            loadedByLocale.set(localeKey, Array.isArray(localeData) ? arrayToKeyedObject(localeData) : localeData);
            deepMerge(result.get(localeKey), localeData);
          }
        }
        const defaultData = loadedByLocale.get(defaultLoc) || null;
        for (const [localeKey, localeData] of loadedByLocale) {
          warnIfZeroPairs(name, localeKey, defaultData, localeData);
        }
      }
    }
  }

  return result;
}

/**
 * Build [[defaultValue, targetValue], ...] replacement pairs sorted longest-first.
 * Skips empty strings and identical pairs to reduce noise.
 */
function buildSubstitutionPairs(defaultLocaleData, targetLocaleData) {
  const pairs = [];
  function collectPairs(defaultObj, targetObj) {
    if (!defaultObj || !targetObj) return;
    for (const key of Object.keys(defaultObj)) {
      const defaultVal = defaultObj[key];
      const targetVal = targetObj[key];
      if (defaultVal && typeof defaultVal === 'object') {
        // Recurse into nested objects (produced by setNestedKey for dotted CSV keys)
        collectPairs(defaultVal, targetVal && typeof targetVal === 'object' ? targetVal : {});
      } else {
        // Skip if target is a non-primitive — String(obj) === '[object Object]' is never useful
        if (targetVal !== null && typeof targetVal === 'object') continue;
        const from = String(defaultVal ?? '').trim();
        const to = String(targetVal ?? '').trim();
        if (!from || from === to) continue;
        pairs.push([from, to]);
      }
    }
  }
  collectPairs(defaultLocaleData, targetLocaleData);
  // Sort longest-first so more specific strings are replaced before shorter substrings
  pairs.sort((a, b) => b[0].length - a[0].length);
  return pairs;
}

/**
 * Apply locale text substitution to rendered HTML.
 * Replaces content in text nodes (between > and <) and in key attributes:
 * content, alt, title, placeholder, aria-label.
 */
function applyLocaleSubstitution(html, pairs) {
  if (!pairs || !pairs.length) return html;

  // 1. Text nodes: walk content between '>' and '<'
  let out = '';
  let pos = 0;
  while (pos < html.length) {
    const gtPos = html.indexOf('>', pos);
    if (gtPos === -1) { out += html.slice(pos); break; }
    const ltPos = html.indexOf('<', gtPos + 1);
    if (ltPos === -1) { out += html.slice(pos); break; }
    out += html.slice(pos, gtPos + 1);
    let text = html.slice(gtPos + 1, ltPos);
    if (text.trim()) {
      for (const [from, to] of pairs) {
        if (text.includes(from)) text = text.split(from).join(to);
      }
    }
    out += text;
    pos = ltPos;
  }

  // 2. Selected attributes that carry visible text
  out = out.replace(
    /(\s(?:content|alt|title|placeholder|aria-label)=["'])([^"']*)(['"])/g,
    (match, prefix, val, suffix) => {
      let v = val;
      for (const [from, to] of pairs) {
        if (v.includes(from)) v = v.split(from).join(to);
      }
      return `${prefix}${v}${suffix}`;
    }
  );

  return out;
}

/**
 * Generate a locale variant's HTML entirely in Node.js from a cached base-path DOM snapshot.
 * Applies text substitution then the full Node.js post-processing pipeline.
 * Returns { html, utilityBlocks }.
 */
function generateLocaleVariantHtml({
  rawHtml, pathSeg, targetLocale, locales, defaultLocale,
  config, manifest, routerBasePath, tailwindBuilt, bundleUtilities,
  substitutionPairs,
}) {
  let html = rawHtml;

  // Update lang attribute before resolveHeadXBindings so it sees the right locale
  html = html.replace(/(<html\b[^>]*)\s+lang=["'][^"']*["']/i, `$1 lang="${targetLocale}"`);
  if (!/<html\b[^>]*\slang=/i.test(html)) {
    html = html.replace(/(<html\b)/i, `$1 lang="${targetLocale}"`);
  }

  // Apply locale text substitution
  html = applyLocaleSubstitution(html, substitutionPairs);

  // Prefix internal <a> links with the locale so MPA navigation stays in-locale
  // without relying on runtime JS interception.
  if (targetLocale && targetLocale !== defaultLocale) {
    html = prefixLocaleInternalLinks(html, targetLocale, locales, config.localeRouteExclude);
  }

  // Standard Node.js post-processing (same sequence as processPath)
  html = stripDevOnlyContent(html);
  html = stripInjectedPluginScripts(html, config.root);
  if (tailwindBuilt) {
    html = stripRuntimeTailwindArtifacts(html);
  } else {
    html = stripDataTailwindAttr(html);
  }
  html = debakeThemeClass(html);

  const pageUtilityBlocks = [];
  if (bundleUtilities) {
    const extracted = extractUtilityStyleBlocks(html);
    html = extracted.html;
    for (const b of extracted.blocks) pageUtilityBlocks.push(b);
  }

  if (tailwindBuilt) {
    html = injectBeforeHeadClose(
      html,
      `<link rel="stylesheet" href="${buildRootAssetPath(routerBasePath, 'prerender.tailwind.css')}">`
    );
  }

  html = stripDuplicatedLoopDirectives(html);
  html = stripPrerenderedXDataDirectives(html);

  const content = loadContentForPrerender(manifest, config.root, targetLocale);
  html = resolveHeadXBindings(html, { manifest, content });

  html = stripPrerenderDynamicBindings(html);
  html = stripPrerenderBakedRadioCheckedForXModel(html);
  html = stripRedundantImgSrcBindings(html);
  html = stripEmptyInlineMaskStyles(html);
  html = stripResolvedXIconDirectives(html);
  if (config.lazyIcons) html = stripLazyIconSvgs(html);
  // markPrerenderedManifestComponents must run BEFORE stripPrerenderHydrateMarkers so it can
  // detect data-hydrate markers and skip components inside hydrate islands.
  html = markPrerenderedManifestComponents(html);

  const fileSegments = pathToFileSegments(pathSeg ? '/' + pathSeg : '/');
  html = rewriteHtmlAssetPaths(html, fileSegments.length);

  const liveBase = config.liveUrl.replace(/\/$/, '');
  const hasSourceCanonical = /<link\b[^>]*\brel=(["'])\s*canonical\s*\1/i.test(html);
  const canonicalHreflang = buildCanonicalAndHreflang(pathSeg, locales, defaultLocale, liveBase, { skipCanonical: hasSourceCanonical });
  const ogLocale = buildOgLocale(pathSeg, locales, defaultLocale);
  const injectOgLocale = ogLocale && hasOtherOgMeta(html);
  if (injectOgLocale) html = stripOgLocaleFromHead(html);

  const routeEx = config.localeRouteExclude || [];
  const routeMeta = routeEx.length > 0
    ? `<meta name="manifest:locale-route-exclude" content="${JSON.stringify(routeEx).replace(/"/g, '&quot;')}">\n`
    : '';
  const baseMeta = routerBasePath !== null
    ? `<meta name="manifest:router-base" content="${String(routerBasePath).replace(/"/g, '&quot;')}">\n`
    : '';
  const routeDepth = fileSegments.length;
  // List of locales that actually have prerendered URL paths, so the runtime
  // localization plugin knows when a locale switch should navigate vs stay on
  // the current page (e.g. example switches in docs that use locale-aware data
  // sources without the host site being multilingual).
  const prerenderLocalesMeta =
    Array.isArray(locales) && locales.length > 0
      ? `<meta name="manifest:prerender-locales" content="${locales.join(',')}">\n`
      : '';

  html = html.replace(
    '</head>',
    `${canonicalHreflang}${injectOgLocale ? ogLocale : ''}${routeMeta}${baseMeta}${prerenderLocalesMeta}<meta name="manifest:prerendered" content="1">\n<meta name="manifest:router-base-depth" content="${routeDepth}">\n</head>`
  );

  return { html, utilityBlocks: pageUtilityBlocks };
}

// --- Resolve $x bindings in <head> (data-head meta/link are injected with :attr="$x.path" but never evaluated) ---

// js-yaml loads only when a YAML content source is read.
let _jsYaml;
function parseYamlContent(raw) {
  if (_jsYaml === undefined) {
    try { _jsYaml = require('js-yaml'); } catch { _jsYaml = null; }
  }
  return _jsYaml ? _jsYaml.load(raw) : {};
}

function loadContentForPrerender(manifest, rootDir, locale) {
  return loadContentFrom(manifest, fsReader(rootDir), locale, parseYamlContent);
}

function parseCsvToKeyValue(filePath, valueLocale) {
  return csvToKeyValue(existsSync(filePath) ? readFileSync(filePath, 'utf8') : null, valueLocale);
}

// --- SEO: per-route OG image auto-snapshot --------------------------------
//
// When prerender.meta.imageSnapshots is true (the default) and no other source
// has provided an og:image (data-head, prerender.meta.image, or prerender.meta
// .fallback.image), capture a 1200×630 PNG of the rendered page and use that as
// the og:image / twitter:image.  Saved to <output>/og/<sanitized-path>.png.
//
// 1200×630 is the OpenGraph / Twitter / LinkedIn recommended dimension.

const sha = (s) => createHash('sha256').update(String(s)).digest('hex').slice(0, 16);

/**
 * Hash of the project-wide assets that affect every page's visual output
 * (theme CSS, manifest config, root HTML shell).  Computed once per prerender
 * run and folded into each route's snapshot-cache key so that touching any of
 * these invalidates every cached OG image — a more correct behaviour than
 * per-route source-mtime caching, which would miss shared-chrome changes.
 *
 * Files included are conventional Manifest project assets that influence
 * layout/theme; missing files are recorded as the literal `missing` so the
 * hash still differs from an installation that has the file present.
 */
function computeGlobalAssetSignature(rootDir) {
  const candidates = [
    'manifest.json',
    'manifest.theme.css',
    'manifest.utilities.css',
    'index.html',
  ];
  const parts = candidates.map((rel) => {
    const p = join(rootDir, rel);
    try {
      return `${rel}:${sha(readFileSync(p, 'utf8'))}`;
    } catch {
      return `${rel}:missing`;
    }
  });
  return sha(parts.join('|'));
}

/**
 * Snapshot the page at 1200×630 and write to <output>/og/<slug>.png.  Cache
 * sidecar lives in <root>/.mnfst-cache/og/ — outside the output dir, which is
 * wiped at the start of every prerender.  On cache hit, the cached PNG is
 * copied into the output dir and the screenshot is skipped — saves ~0.2–0.5s
 * per hit, which adds up across hundreds of routes × locales.  Hash inputs:
 *   - globalAssetSignature (theme CSS / manifest config / root HTML)
 *   - body outerHTML, normalised to strip non-visual volatile attributes
 *   - html.className (theme variant: light/dark/etc.)
 */
/** True when the document is scrolled to the top; with `fix`, re-scrolls and
 *  waits a frame first. Unanswerable pages count as at the top. */
async function ensureScrolledTop(page, { fix = true } = {}) {
  return page.evaluate(async (fix) => {
    const atTop = () => window.scrollY === 0 && (document.scrollingElement?.scrollTop || 0) === 0;
    if (atTop() || !fix) return atTop();
    window.scrollTo(0, 0);
    if (document.scrollingElement) document.scrollingElement.scrollTop = 0;
    await new Promise((r) => {
      const t = setTimeout(r, 250);
      requestAnimationFrame(() => requestAnimationFrame(() => { clearTimeout(t); r(); }));
    });
    return atTop();
  }, fix).catch(() => true);
}

function ogFileSeg(pathSeg) {
  return pathSeg === ''
    ? 'index'
    : pathSeg === '__404__'
      ? '404'
      : pathSeg.replace(/\//g, '-').replace(/[^a-zA-Z0-9_-]/g, '_');
}

/** Drop og cache files no current route maps to (removed/renamed routes). */
function gcOgCache(cacheDir, pathSegs) {
  if (!cacheDir || !existsSync(cacheDir)) return;
  const keep = new Set(pathSegs.map((seg) => ogFileSeg(seg === NOT_FOUND_PATH ? '__404__' : seg)));
  try {
    for (const f of readdirSync(cacheDir)) {
      const m = f.match(/^(.*)\.(png|hash)$/);
      if (m && !keep.has(m[1])) { try { unlinkSync(join(cacheDir, f)); } catch { /* best-effort */ } }
    }
  } catch { /* best-effort */ }
}

async function takeOgSnapshot(page, outputDir, pathSeg, globalAssetSignature, cacheDir) {
  // Settle BEFORE the cache fingerprint: the hash must describe the same
  // steady-state DOM the screenshot captures, or late-arriving content makes
  // the cache key unstable across runs.
  await waitForVisualSettle(page);
  // The 404 page must NOT share the homepage's 'index' slug: both pages render
  // concurrently and would otherwise race on the same og/index.png + cache
  // files. The 404 (route hidden, near-empty body) screenshots blank, and that
  // blank would clobber — or get mis-read as — the homepage's real snapshot.
  const fileSeg = ogFileSeg(pathSeg);
  const ogDir = join(outputDir, 'og');
  try { mkdirSync(ogDir, { recursive: true }); } catch { /* exists */ }
  const filePath = join(ogDir, `${fileSeg}.png`);
  // Cache locations — outside the output dir so they survive the per-run
  // rmSync.  cacheDir is .mnfst-cache/og under the project root.
  const cachePngPath = cacheDir ? join(cacheDir, `${fileSeg}.png`) : null;
  const cacheHashPath = cacheDir ? join(cacheDir, `${fileSeg}.hash`) : null;

  // Restore the last good cached PNG into the output dir. Used whenever a fresh
  // snapshot can't be produced (error or blank result) so a transient failure
  // never leaves the page with no OG image — and never destroys the prior.
  const restoreFromCache = () => {
    if (cachePngPath && existsSync(cachePngPath)) {
      try { cpSync(cachePngPath, filePath); return `/og/${fileSeg}.png`; } catch { /* ignore */ }
    }
    return null;
  };

  // Cache lookup: fingerprint the rendered DOM and check against the stored
  // hash.  The fingerprint normalises away attribute values assigned in
  // iteration order (data-hydrate-id, data-component-N) and randomly-generated
  // CSS anchor-name positioning IDs.  Without normalisation the hash would
  // never match across runs and the cache would always miss.
  let contentHash = null;
  try {
    const fingerprint = await page.evaluate(() => {
      const body = document.body?.outerHTML || '';
      const htmlClass = document.documentElement?.className || '';
      const normalised = body
        .replace(/\sdata-hydrate-id="[^"]*"/g, '')
        .replace(/\sdata-component="[^"]*"/g, '')
        .replace(/\sdata-pre-rendered="[^"]*"/g, '')
        .replace(/\sid="(?:tab-|code-)[^"]*"/g, '')
        .replace(/\saria-controls="(?:code-)[^"]*"/g, '')
        .replace(/\saria-labelledby="(?:tab-)[^"]*"/g, '')
        // CSS anchor-positioning IDs (e.g. `--dropdown-zc7nofh3c`) are
        // regenerated per run by the dropdown/popover system.
        .replace(/--dropdown-[a-z0-9]+/g, '--dropdown-X')
        .replace(/--popover-[a-z0-9]+/g, '--popover-X')
        .replace(/--anchor-[a-z0-9]+/g, '--anchor-X');
      return normalised + '\n@html:' + htmlClass;
    });
    contentHash = sha(`${globalAssetSignature || ''}|${fingerprint}`);
    if (cachePngPath && existsSync(cachePngPath) && existsSync(cacheHashPath)) {
      const stored = readFileSync(cacheHashPath, 'utf8').trim();
      if (stored === contentHash) {
        // Cache hit — copy the cached PNG into the output dir.  We still need
        // a copy in /og/ so the served site has it; the cache just lets us
        // skip the screenshot + PNG-encode work.
        try {
          cpSync(cachePngPath, filePath);
          return `/og/${fileSeg}.png`;
        } catch { /* copy failure — fall through to fresh snapshot */ }
      }
    }
  } catch { /* hash failure is non-fatal — fall through to fresh snapshot */ }

  try {
    // Viewport stays at the page-creation default (1200×800).  Clipping a
    // 1200×630 region from the top gives the OG/Twitter card aspect ratio
    // without forcing a layout reflow that would invalidate Chromium's
    // compositor frame — pages whose hero relies on viewport-height (e.g.
    // body min-h-screen + flex grow) can otherwise screenshot as blank if
    // the compositor doesn't repaint between setViewport and screenshot.
    await page.evaluate(() => window.scrollTo(0, 0));
    // Throwaway shot first: it forces the compositor to produce a fresh frame,
    // so the real capture below reflects the current DOM rather than a stale
    // surface (headless pages can sit frames behind after heavy updates).
    await page.screenshot({ type: 'png', clip: { x: 0, y: 0, width: 8, height: 8 }, captureBeyondViewport: false }).catch(() => { });
    await new Promise((r) => setTimeout(r, 120));
    const capture = () => page.screenshot({
      path: filePath,
      type: 'png',
      clip: { x: 0, y: 0, width: 1200, height: 630 },
      omitBackground: false,
      captureBeyondViewport: false,
    });
    // The card is the top of the document: re-scroll if anything moved it,
    // and reshoot once if it moved during the capture.
    const shoot = async () => {
      await ensureScrolledTop(page);
      await capture();
      if (!(await ensureScrolledTop(page, { fix: false }))) {
        await ensureScrolledTop(page);
        await capture();
      }
    };
    await shoot();
    // Residual-race retry: a text-heavy page yielding a shell-weight card
    // means the main content missed the frame — settle again and reshoot.
    for (let attempt = 0; attempt < 2; attempt++) {
      let size = 0;
      try { size = statSync(filePath).size; } catch { break; }
      if (size >= 34 * 1024) break;
      const textLen = await page.evaluate(() => document.body?.innerText.length || 0).catch(() => 0);
      if (textLen < 2500) break;
      await new Promise((r) => setTimeout(r, 1200));
      await waitForVisualSettle(page, { settleMs: 400, capMs: 5000 });
      await shoot();
    }
    // Sanity check: a blank 1200×630 PNG (header only, white body) is ~8–10KB;
    // a content-rich page is 50KB+.  When the resulting file is suspiciously
    // small the snapshot is treated as failed and the renderer falls through
    // to other og:image sources (manifest icon, first content <img>).  15KB
    // is a safe floor that catches blank/header-only snapshots without false
    // positives for legitimately simple pages.
    try {
      const sz = statSync(filePath).size;
      if (sz < 15 * 1024) {
        // Blank/header-only snapshot — don't trust it, but don't destroy the
        // good cached prior either (a transient blank must not wipe a real
        // image). Drop the blank output and restore the last good cached PNG;
        // if there's no cache, fall through to other og:image sources.
        try { unlinkSync(filePath); } catch { /* missing is fine */ }
        return restoreFromCache();
      }
    } catch { /* stat failure is non-fatal */ }
    // Populate the cache: copy the fresh PNG into the cache dir and write the
    // content hash sidecar.  Hash failure earlier leaves contentHash null —
    // in that case we don't cache (correct fallback: prefer to re-snapshot
    // than to claim a stale cache is valid).
    if (cacheDir && contentHash) {
      try { mkdirSync(cacheDir, { recursive: true }); } catch { /* exists */ }
      try { cpSync(filePath, cachePngPath); } catch { /* ignore */ }
      try { writeFileSync(cacheHashPath, contentHash, 'utf8'); } catch { /* ignore */ }
    }
    return `/og/${fileSeg}.png`;
  } catch (e) {
    // Failures here are non-fatal and must be non-destructive: prefer the last
    // good cached PNG (restored into the output) over leaving the page with no
    // OG image. Only if there's no cache do we fall through to other og:image
    // sources (manifest icon, first content <img>, etc.).
    console.error(`prerender: og snapshot failed for /${pathSeg || ''}: ${e?.message || e}`);
    return restoreFromCache();
  }
}

// --- SEO: per-route meta + structured data injection ----------------------

// --- SEO: robots.txt, sitemap.xml, llms.txt, llms-full.txt ---------------
//
// Written to the prerender output directory.  liveUrl is the canonical public
// host (https://...), used for absolute URLs in sitemap entries and the llms.txt
// page index.  llms.txt and llms-full.txt follow the llmstxt.org convention —
// a plain-markdown index and full-content concatenation specifically for LLM
// crawlers (ChatGPT, Claude, Perplexity, etc.) that prefer structured plaintext
// over scraping rendered HTML.

/**
 * Extract <title>, <meta name="description">, and the route's article content
 * from a prerendered HTML file.  Targets the article body, not the whole page
 * layout, so the resulting llms-full.txt isn't dominated by repeated nav, TOC,
 * footer, and other site chrome.
 *
 * Selection order (first hit wins):
 *   1. `.prose` — Manifest convention for rendered markdown article content.
 *   2. `<article>` — semantic HTML for article bodies.
 *   3. `<main>` minus chrome — strips [data-static] (nav lists, TOCs marked
 *      static-bake), <nav>, <header>, <footer>, <aside>.
 *   4. `<body>` minus same chrome — last resort.
 */
function extractRouteContent(filePath) {
  if (!existsSync(filePath)) return null;
  return extractRouteContentFromHtml(readFileSync(filePath, 'utf8'));
}

/** Resolve the per-route output HTML file (matches the layout writePrerenderOutput uses). */
function routeHtmlPath(outputDir, pathSeg) {
  if (pathSeg === '') return join(outputDir, 'index.html');
  if (pathSeg === '__prerender_404__') return join(outputDir, '404.html');
  return join(outputDir, ...pathSeg.split('/'), 'index.html');
}

/**
 * Collect filesystem paths for all local-file data sources declared in
 * `manifest.json` that are relevant to the given locale. Caller stats them.
 *
 * Skips remote sources (URLs, Appwrite databases / storage) since they have
 * no local mtime. Locale-keyed JSON/YAML sources include only the matching
 * locale's file. Multilingual CSVs (`locales` key) include every listed file
 * because any column edit can affect the routed page.
 */
function collectDataSourceFiles(manifest, rootDir, effectiveLocale) {
  const files = [];
  const data = manifest?.data;
  if (!data || typeof data !== 'object') return files;

  const isLocaleKey = (key) =>
    /^[a-z]{2,3}(?:-[A-Z][a-zA-Z]{1,7})?$/.test(key);

  const localeMatches = (key) => {
    if (!isLocaleKey(key)) return false;
    if (effectiveLocale) return key === effectiveLocale;
    // No locale context: include any locale-shaped key.
    return true;
  };

  const isLocalPath = (s) => typeof s === 'string' && !/^https?:\/\//i.test(s);
  const toAbs = (p) => join(rootDir, p.replace(/^\//, ''));

  for (const value of Object.values(data)) {
    // Plain string path → single locale-agnostic file.
    if (isLocalPath(value)) {
      files.push(toAbs(value));
      continue;
    }
    if (!value || typeof value !== 'object') continue;
    // Skip cloud / remote sources — they have no local file to stat.
    if (value.url || value.appwriteDatabaseId || value.appwriteTableId || value.appwriteBucketId) continue;

    for (const [key, v] of Object.entries(value)) {
      // Multilingual CSV: { locales: "/p.csv" } or { locales: ["/a.csv", "/b.csv"] }
      if (key === 'locales') {
        if (isLocalPath(v)) files.push(toAbs(v));
        else if (Array.isArray(v)) {
          for (const p of v) if (isLocalPath(p)) files.push(toAbs(p));
        }
        continue;
      }
      // Colorpicker palette: { colorpicker: "/p.yaml" } or { colorpicker: { en: ..., fr: ... } }
      if (key === 'colorpicker') {
        if (isLocalPath(v)) files.push(toAbs(v));
        else if (v && typeof v === 'object') {
          for (const [k, p] of Object.entries(v)) {
            if (localeMatches(k) && isLocalPath(p)) files.push(toAbs(p));
          }
        }
        continue;
      }
      // Locale-keyed JSON/YAML: { en: "/p.en.json", fr: "/p.fr.json" }
      if (localeMatches(key) && isLocalPath(v)) {
        files.push(toAbs(v));
      }
    }
  }

  return files;
}

/**
 * Best-effort per-route lastmod date. Takes the most recent mtime across:
 *   1. Backing source-file conventions (markdown under articles/, pages/<path>.html)
 *      so direct content edits are reflected.
 *   2. Data-source files registered in `manifest.json` that are relevant to the
 *      route's locale, so changes to JSON/YAML/CSV content driving the page
 *      bump the date too (important for translated sites).
 *
 * Falls back to the prerendered HTML's own mtime only when nothing else is
 * statable — the HTML mtime reflects rebuild time rather than content change
 * time, so we prefer source/data mtimes when any exist.
 */
function routeLastModDate(rootDir, outputDir, pathSeg, manifest, localeList, defaultLocale) {
  // Detect a locale prefix on the path (e.g. "fr/about" → locale "fr",
  // unlocalized "about"). For unprefixed paths in a multi-locale site we
  // fall back to the default locale when matching data-source locale keys.
  let locale = null;
  let unlocalizedPath = pathSeg;
  if (Array.isArray(localeList) && localeList.length) {
    const first = pathSeg.split('/')[0];
    if (localeList.includes(first)) {
      locale = first;
      unlocalizedPath = pathSeg.slice(first.length + 1);
    }
  }
  const effectiveLocale = locale || defaultLocale || null;

  // Source-file candidates from common conventions, keyed on the unlocalized
  // path (markdown files typically aren't per-locale duplicates).
  const stripPrefix = unlocalizedPath.replace(/^(?:docs|blog|articles|posts|guides)\//, '');
  const candidates = [
    join(rootDir, 'articles', `${stripPrefix}.md`),
    join(rootDir, 'articles', `${unlocalizedPath}.md`),
    join(rootDir, 'pages', `${unlocalizedPath}.html`),
    join(rootDir, `${unlocalizedPath}.md`),
  ];

  // Add data-source files relevant to this locale.
  if (manifest) {
    candidates.push(...collectDataSourceFiles(manifest, rootDir, effectiveLocale));
  }

  // Take the max mtime across all source / data candidates.
  let latest = null;
  for (const c of candidates) {
    try {
      const s = statSync(c);
      if (s.isFile() && (!latest || s.mtime > latest)) latest = s.mtime;
    } catch { /* not found */ }
  }
  if (latest) return latest.toISOString().slice(0, 10);

  // Fallback to the prerendered output mtime (always present).
  try {
    const out = routeHtmlPath(outputDir, pathSeg || '');
    const s = statSync(out);
    return s.mtime.toISOString().slice(0, 10);
  } catch { /* ignore */ }
  return new Date().toISOString().slice(0, 10);
}

function writeSeoFiles(outputDir, pathList, liveUrl, locales, defaultLocale, ctx = {}) {
  const base = liveUrl.replace(/\/$/, '');
  const localeList = Array.isArray(locales) ? locales : [];
  const rootDir = ctx.rootDir || '';
  const manifest = ctx.manifest || null;

  writeFileSync(join(outputDir, 'robots.txt'), buildRobotsTxt(base), 'utf8');
  writeFileSync(
    join(outputDir, 'sitemap.xml'),
    buildSitemapXml(pathList, {
      base, liveUrl, locales: localeList, defaultLocale,
      lastmodOf: (pathSeg) => routeLastModDate(rootDir, outputDir, pathSeg, manifest, localeList, defaultLocale),
    }),
    'utf8'
  );

  writeLlmsFiles(outputDir, pathList, base, ctx);
}

/**
 * Write llms.txt (curated index) and llms-full.txt (concatenated full content)
 * per the llmstxt.org convention.  Read each prerendered HTML file in pathList
 * and extract title / description / body text — these were already filled by
 * injectMetaInDom + smart defaults, so the output reflects the same layered
 * precedence (data-head → prerender.meta → smart defaults) without re-deriving.
 *
 * Sections come from groupLlmsSections.
 */
function writeLlmsFiles(outputDir, pathList, liveBase, ctx = {}) {
  const siteName = ctx.siteName || 'Site';
  const siteDescription = ctx.siteDescription || '';

  // Extract content for every route up front so we can build both files in one pass.
  const entries = [];
  for (const pathSeg of pathList) {
    const filePath = routeHtmlPath(outputDir, pathSeg);
    const extracted = extractRouteContent(filePath);
    if (!extracted) continue;
    entries.push({
      pathSeg,
      url: pathSeg === '' ? `${liveBase}/` : `${liveBase}/${pathSeg}`,
      title: extracted.title || pathSeg || siteName,
      description: extracted.description,
      bodyText: extracted.bodyText,
      bodyMarkdown: extracted.bodyMarkdown,
    });
  }

  const { llms, llmsFull } = buildLlmsFiles(entries, { siteName, siteDescription });
  writeFileSync(join(outputDir, 'llms.txt'), llms, 'utf8');
  writeFileSync(join(outputDir, 'llms-full.txt'), llmsFull, 'utf8');
}

// --- Output protection: keep editors/formatters from rewriting generated HTML ---
//
// Prerendered HTML embeds highlight.js spans inside <pre><code>, where
// whitespace IS significant.  Most HTML formatters (Prettier, VS Code's
// html-language-features, biome) only respect "preserve <pre> content" when
// <pre> sits at the top level — when it's nested inside an unrecognised custom
// element like <x-code>, they recurse in and reformat the spans, breaking the
// indentation in every code block.  These four files tell common tools to
// leave the output alone, so the corruption can't happen in any dev's
// environment regardless of their global editor config.
function writeOutputProtectionFiles(outputDir) {
  // Prettier: hierarchical, walks up the tree from the file being formatted.
  writeFileSync(
    join(outputDir, '.prettierignore'),
    `# Generated by Manifest prerender. Do not edit; re-run \`mnfst-render\`.
*
`,
    'utf8'
  );

  // Git: hide from PR diffs by default and skip text normalisation that could
  // touch <pre> whitespace.
  writeFileSync(
    join(outputDir, '.gitattributes'),
    `# Generated by Manifest prerender. Do not edit; re-run \`mnfst-render\`.
* linguist-generated=true
*.html -text
`,
    'utf8'
  );

  // EditorConfig: hierarchical (editors walk up from the file). \`root = true\`
  // stops the walk at this folder so a parent .editorconfig can't override us.
  // We can't disable formatters via EditorConfig, but pinning indent/charset
  // matches what the renderer emits, so format-on-type doesn't churn the file.
  writeFileSync(
    join(outputDir, '.editorconfig'),
    `# Generated by Manifest prerender. Do not edit; re-run \`mnfst-render\`.
root = true

[*]
charset = utf-8
end_of_line = lf
insert_final_newline = false
trim_trailing_whitespace = false
indent_style = space
indent_size = 2
`,
    'utf8'
  );

  // VS Code: applies when this folder is opened directly as a workspace root.
  // (A nested .vscode/settings.json is NOT picked up automatically by a
  // parent workspace; for that case the dev needs to add a pattern to their
  // own settings.)  \`files.readonlyInclude\` is the cleanest defence: VS Code
  // refuses to save the file, so format-on-save can't fire.
  // VS Code settings.json is JSONC — // comments are allowed.
  const vscodeDir = join(outputDir, '.vscode');
  mkdirSync(vscodeDir, { recursive: true });
  writeFileSync(
    join(vscodeDir, 'settings.json'),
    `// Generated by Manifest prerender. Do not edit; re-run mnfst-render.
{
  "files.readonlyInclude": { "**": true },
  "editor.formatOnSave": false,
  "editor.formatOnPaste": false,
  "editor.formatOnType": false,
  "html.format.enable": false
}
`,
    'utf8'
  );
}

// --- Static server for --serve ------------------------------------------------

const MIME = {
  '.html': 'text/html',
  '.css': 'text/css',
  '.js': 'text/javascript',
  '.mjs': 'text/javascript',
  '.json': 'application/json',
  '.webmanifest': 'application/manifest+json',
  '.map': 'application/json',
  '.wasm': 'application/wasm',
  '.csv': 'text/csv',
  '.md': 'text/markdown',
  '.txt': 'text/plain',
  '.yaml': 'text/yaml',
  '.yml': 'text/yaml',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.ico': 'image/x-icon',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
};

function startStaticServer(rootDir) {
  const rootResolved = resolve(rootDir);
  const server = createServer((req, res) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405);
      res.end();
      return;
    }
    const pathname = (req.url || '/').replace(/\?.*$/, '') || '/';
    const segments = pathname.split('/').filter(Boolean);
    const safeSegments = segments.filter((s) => s !== '..' && s !== '');
    const filePath = join(rootResolved, ...safeSegments);
    let resolvedPath;
    try {
      resolvedPath = resolve(filePath);
      if (!resolvedPath.startsWith(rootResolved)) {
        res.writeHead(403);
        res.end();
        return;
      }
    } catch {
      sendIndex();
      return;
    }
    function sendIndex() {
      const indexFile = join(rootResolved, 'index.html');
      if (!existsSync(indexFile)) {
        res.writeHead(404);
        res.end();
        return;
      }
      const html = readFileSync(indexFile, 'utf8');
      res.writeHead(200, { 'Content-Type': 'text/html' });
      res.end(html);
    }
    if (!existsSync(resolvedPath)) {
      sendIndex();
      return;
    }
    const stat = statSync(resolvedPath);
    if (stat.isDirectory()) {
      const indexInDir = join(resolvedPath, 'index.html');
      if (existsSync(indexInDir)) {
        const html = readFileSync(indexInDir, 'utf8');
        res.writeHead(200, { 'Content-Type': 'text/html' });
        res.end(html);
        return;
      }
      sendIndex();
      return;
    }
    const ext = (resolvedPath.match(/\.[^.]+$/) || [])[0] || '';
    const contentType = MIME[ext] || 'application/octet-stream';
    const body = readFileSync(resolvedPath);
    res.writeHead(200, { 'Content-Type': contentType });
    res.end(body);
  });
  return new Promise((resolvePromise, reject) => {
    server.listen(0, '127.0.0.1', () => {
      const port = server.address().port;
      resolvePromise({ server, url: `http://127.0.0.1:${port}` });
    });
    server.on('error', reject);
  });
}

// --- Incremental rendering (opt-in) -------------------------------------------
// Ledger at <root>/.mnfst-cache/routes.json: per-route input fingerprints from
// the last fully successful run.  Skipping is only ever an optimization — any
// uncertainty (missing file, failed resolution, parse error) falls back to
// rendering, never to skipping.

const LEDGER_SCHEMA_VERSION = 2;
// Skipped routes still re-render at least this often (entry.renderedAt).
const INCREMENTAL_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

const sha256Full = (data) => createHash('sha256').update(data).digest('hex');

/** Deterministic JSON: object keys sorted recursively. */
function stableStringify(value) {
  if (Array.isArray(value)) return '[' + value.map(stableStringify).join(',') + ']';
  if (value && typeof value === 'object') {
    return '{' + Object.keys(value).sort().map((k) => JSON.stringify(k) + ':' + stableStringify(value[k])).join(',') + '}';
  }
  return value === undefined ? 'null' : JSON.stringify(value);
}

/** Nearest package.json identity — part of every signature so a renderer
 *  upgrade invalidates the whole ledger.  A run from the repo tree (not an
 *  installed mnfst-render) also folds in the script's own content hash, since
 *  the repo version doesn't bump per edit.  Unidentifiable → never skip. */
function rendererPackageIdentity() {
  let id = 'dev';
  for (const rel of ['package.json', '../package.json', '../../package.json']) {
    try {
      const pkg = JSON.parse(readFileSync(join(__dirname, rel), 'utf8'));
      if (pkg && pkg.version) { id = `${pkg.name || 'mnfst-render'}@${pkg.version}`; break; }
    } catch { /* keep looking */ }
  }
  if (!id.startsWith('mnfst-render@')) {
    try {
      const own = readFileSync(fileURLToPath(import.meta.url));
      const page = readFileSync(fileURLToPath(new URL('./manifest.render.page.mjs', import.meta.url)));
      id += '+' + sha256Full(Buffer.concat([own, page])).slice(0, 16);
    } catch { id += '+' + Date.now(); }
  }
  return id;
}

/** Same pathname → disk-file resolution as startStaticServer (incl. the SPA
 *  index.html fallback); null when nothing would serve the path. */
function resolveStaticRequestFile(rootDir, pathname) {
  const rootResolved = resolve(rootDir);
  const segments = String(pathname || '/').split('/').filter((s) => s && s !== '..');
  const rel = (p) => relative(rootResolved, p).split(sep).join('/');
  let resolvedPath;
  try { resolvedPath = resolve(join(rootResolved, ...segments)); } catch { resolvedPath = null; }
  if (resolvedPath && resolvedPath.startsWith(rootResolved)) {
    try {
      if (existsSync(resolvedPath)) {
        const st = statSync(resolvedPath);
        if (!st.isDirectory()) return rel(resolvedPath);
        const idx = join(resolvedPath, 'index.html');
        if (existsSync(idx)) return rel(idx);
      }
    } catch { /* fall through to the SPA fallback */ }
  }
  return existsSync(join(rootResolved, 'index.html')) ? 'index.html' : null;
}

const PINNED_VERSION_RE = /@\d+\.\d+\.\d+/;

// Bodies above this are never fingerprinted — the route renders instead.
const EXTERNAL_BODY_HASH_LIMIT = 8 * 1024 * 1024;

// A prerender is not a visitor (Playcom measured 465 fake GA page_views per
// render), and error/RUM reporters phone home from headless too (a widget
// crash in headless spams the site's production error tracker every render).
// Analytics + error/RUM collection endpoints only — never script loads.
const TELEMETRY_BLOCK_PATTERNS = [
  'google-analytics.com/g/collect',
  '*.google-analytics.com/mp/collect',
  'stats.g.doubleclick.net',
  '*.analytics.google.com/g/collect',
  'plausible.io/api/event',
  'api.segment.io/v1',
  'api.mixpanel.com/track',
  '.facebook.com/tr?',
  '.facebook.com/tr/',
  'ingest.sentry.io',
  'notify.bugsnag.com',
  'api.rollbar.com',
  'cloudflareinsights.com/cdn-cgi/rum',
  'bam.nr-data.net',
  'browser-intake-datadoghq.com',
];

/** URL predicate from block patterns: substring match, `*` globs within a
 *  pattern.  null when there is nothing to block. */
function compileBlockMatcher(patterns) {
  const regs = [];
  for (const p of patterns || []) {
    const src = String(p).split('*').map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('.*');
    if (src) regs.push(new RegExp(src));
  }
  if (!regs.length) return null;
  return (url) => regs.some((r) => r.test(String(url)));
}

// --- Run-scoped cross-origin response cache ------------------------------------
// Within one run every cross-origin GET is fetched AT MOST ONCE: the first 2xx
// body+headers are replayed to every later page.  A prerender is a point-in-
// time snapshot, so run-level consistency is a feature — and N pages
// re-fetching identical framework assets manufactures the burst that fails.
const RUN_CACHE_MAX_ENTRY_BYTES = EXTERNAL_BODY_HASH_LIMIT;
const RUN_CACHE_MAX_TOTAL_BYTES = 64 * 1024 * 1024;
const RUN_CACHE_MAX_ENTRIES = 500;

/** Interception verdict: blocked URLs abort FIRST (never cached/served); only
 *  cross-origin http(s) GETs are cache-eligible; everything else passes. */
function classifyRunCacheRequest({ url, method, localOrigin, isBlocked }) {
  if (isBlocked && isBlocked(url)) return 'block';
  let u;
  try { u = new URL(url); } catch { return 'bypass'; }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return 'bypass';
  if (method !== 'GET' || u.origin === localOrigin) return 'bypass';
  return 'cache';
}

/** Headers safe to replay via request.respond: the stored body is the decoded
 *  bytes, so the original transfer's encoding/length no longer apply.  ETag,
 *  Last-Modified and Content-Type pass through verbatim — capture must observe
 *  identical metadata on served and fetched responses. */
function runCacheReplayHeaders(headers) {
  const out = {};
  for (const [k, v] of Object.entries(headers || {})) {
    const key = k.toLowerCase();
    if (key === 'content-encoding' || key === 'content-length'
      || key === 'transfer-encoding' || key === 'set-cookie') continue;
    // Puppeteer joins repeated headers with '\n'; Fetch.fulfillRequest rejects
    // that as an invalid header, so replay each value as its own header.
    out[k] = typeof v === 'string' && v.includes('\n') ? v.split('\n') : v;
  }
  return out;
}

function createRunCache({
  maxEntryBytes = RUN_CACHE_MAX_ENTRY_BYTES,
  maxTotalBytes = RUN_CACHE_MAX_TOTAL_BYTES,
  maxEntries = RUN_CACHE_MAX_ENTRIES,
} = {}) {
  const entries = new Map(); // url → { status, headers, body }; insertion = recency
  const inflight = new Map(); // url → { promise, settle }
  let totalBytes = 0;
  const stats = { served: 0, servedUrls: new Set(), stored: 0 };
  return {
    stats,
    get size() { return entries.size; },
    get totalBytes() { return totalBytes; },
    /** Hit refreshes LRU recency. */
    get(url) {
      const e = entries.get(url);
      if (!e) return null;
      entries.delete(url); entries.set(url, e);
      return e;
    },
    peek: (url) => entries.get(url) || null,
    /** First 2xx wins; failures and over-cap bodies are never cached. */
    set(url, entry) {
      const { status, body } = entry || {};
      if (!(status >= 200 && status < 300)) return false;
      if (!body || typeof body.length !== 'number' || body.length > maxEntryBytes) return false;
      if (entries.has(url)) return true;
      entries.set(url, entry);
      totalBytes += body.length;
      stats.stored++;
      while (entries.size > maxEntries || totalBytes > maxTotalBytes) {
        const oldest = entries.keys().next().value;
        totalBytes -= entries.get(oldest).body.length;
        entries.delete(oldest);
      }
      return true;
    },
    noteServed(url) { stats.served++; stats.servedUrls.add(url); },
    flight: (url) => inflight.get(url) || null,
    /** One network fetch per URL at a time: concurrent pages await the first.
     *  The timer settles null if nothing ever answers (page died mid-flight). */
    beginFlight(url, timeoutMs = 30000) {
      let resolve;
      const promise = new Promise((r) => { resolve = r; });
      const f = {
        promise,
        settle(entry) {
          if (inflight.get(url) === f) inflight.delete(url);
          clearTimeout(timer);
          resolve(entry || null);
        },
      };
      const timer = setTimeout(() => f.settle(null), timeoutMs);
      timer.unref?.();
      inflight.set(url, f);
      return f;
    },
    settleFlight(url, entry) { inflight.get(url)?.settle(entry); },
  };
}

/** Navigation budget: min(pageTimeout, 60s), keeping pageTimeout's 0=disabled. */
const deriveNavTimeoutMs = (pageTimeoutMs) =>
  (pageTimeoutMs > 0 ? Math.min(pageTimeoutMs, 60000) : 0);

/** Cross-origin response → { validator } | { flag } | {} (2xx without
 *  validator: content-address the body).  A 304 is the page's OWN conditional
 *  revalidation answered "unchanged" — a hit, not a failure: the validator
 *  comes from the 304's headers, else the request's conditional values.
 *  A 304 has no body, so it never falls through to buffer(). */
function classifyExternalResponse(status, responseHeaders = {}, requestHeaders = {}) {
  if (status === 304) {
    const etag = responseHeaders['etag'] || requestHeaders['if-none-match'];
    if (etag) return { validator: { etag } };
    const lastModified = responseHeaders['last-modified'] || requestHeaders['if-modified-since'];
    if (lastModified) return { validator: { lastModified } };
    return { flag: 'external 304 without validator' };
  }
  if (status < 200 || status >= 300) return { flag: `external ${status}` };
  const etag = responseHeaders['etag'];
  const lastModified = responseHeaders['last-modified'];
  if (etag || lastModified) return { validator: etag ? { etag } : { lastModified } };
  return {};
}

/**
 * Incremental input-capture hooks over plain request/response shapes
 * (Puppeteer-independent for unit tests).  Same-origin GETs map to disk files
 * via the static server's own resolution; anything un-fingerprintable marks
 * the route non-cacheable.  A blocked request never happened: not an input,
 * not a failure, never awaited.
 */
function createCaptureHooks({ capture, localOrigin, resolveRequest, isBlocked }) {
  const flag = (reason) => flagNonCacheable(capture, reason);
  return {
    request({ url, method }) {
      try {
        const u = new URL(url);
        if (u.protocol !== 'http:' && u.protocol !== 'https:') return;
        if (isBlocked && isBlocked(u.href)) return;
        if (method !== 'GET') { flag(`non-GET ${method} ${u.href}`); return; }
        if (u.origin !== localOrigin) {
          // Pinned-version URL: the URL is its own identity.  Anything else
          // must get a PROCESSED response (validator or content hash) by the
          // end of the route or it stays in `awaiting` → route renders.
          if (PINNED_VERSION_RE.test(u.pathname)) capture.externalPinned.add(u.href);
          else capture.awaiting.add(u.href);
          return;
        }
        const rel = resolveRequest(u.pathname);
        if (rel) { capture.requested.set(u.pathname, rel); capture.files.add(rel); }
        else flag(`unresolvable request ${u.pathname}`);
      } catch { flag('unparseable request URL'); }
    },
    requestFailed({ url }) {
      if (isBlocked && isBlocked(url)) return;
      try { capture.awaiting.delete(new URL(url).href); } catch { /* flagged below */ }
      flag(`request failed: ${url}`);
    },
    response({ url, status, headers, requestHeaders, buffer }) {
      try {
        const u = new URL(url);
        if (u.protocol !== 'http:' && u.protocol !== 'https:') return;
        if (isBlocked && isBlocked(u.href)) return;
        if (u.origin === localOrigin || PINNED_VERSION_RE.test(u.pathname)) {
          if (status >= 400) flag(`${status} ${u.href}`);
          return;
        }
        const verdict = classifyExternalResponse(status, headers || {}, requestHeaders || {});
        if (verdict.flag) { capture.awaiting.delete(u.href); flag(`${verdict.flag} ${u.href}`); return; }
        if (verdict.validator) {
          capture.externalValidated.set(u.href, verdict.validator);
          capture.awaiting.delete(u.href);
          // Bytes beside the validator: revalidation byte-compares when an
          // origin stamps a fresh validator over identical content.  Over-cap
          // or unreadable body → validator-only (today's entry), never a flag.
          // A 304 has no body.
          if (status !== 304) {
            capture.pending.push(
              Promise.resolve().then(buffer)
                .then((body) => {
                  if (body.length > EXTERNAL_BODY_HASH_LIMIT) return;
                  const cur = capture.externalValidated.get(u.href);
                  if (cur && cur.etag === verdict.validator.etag
                    && cur.lastModified === verdict.validator.lastModified) {
                    capture.externalValidated.set(u.href, { ...verdict.validator, contentHash: sha256Full(body) });
                  }
                })
                .catch(() => { /* validator-only entry */ })
            );
          }
          return;
        }
        // No validator (e.g. cdn.manifestx.dev): content-address the bytes;
        // revalidation re-downloads and compares.  Unreadable or oversized
        // body → render.  `awaiting` clears only once the hash is recorded.
        capture.pending.push(
          Promise.resolve().then(buffer)
            .then((body) => {
              if (body.length > EXTERNAL_BODY_HASH_LIMIT) { flag(`external response too large to fingerprint: ${u.href}`); return; }
              capture.externalValidated.set(u.href, { contentHash: sha256Full(body) });
              capture.awaiting.delete(u.href);
            })
            .catch(() => flag(`external response unreadable: ${u.href}`))
        );
      } catch { flag('unparseable response URL'); }
    },
  };
}

// ALL distinct non-cacheable causes, not just the first: one render surfaces
// every third party to block/fix instead of one per 65-minute run.
const NONCACHEABLE_REASONS_CAP = 20;

/** URLs in a cause reduced to host+path (no scheme/query) so per-page query
 *  strings collapse into one actionable line. */
function normalizeNonCacheableCause(reason) {
  return String(reason).replace(/https?:\/\/[^\s]+/g, (m) => {
    try { const u = new URL(m); return u.host + u.pathname; } catch { return m; }
  });
}

/** `.reason` stays the first cause (ledger back-compat); `.reasons` collects
 *  every distinct cause, ordered, deduped on the normalized form, capped. */
function flagNonCacheable(capture, reason) {
  if (!capture.nonCacheable) { capture.nonCacheable = true; capture.reason = reason; }
  const list = capture.reasons || (capture.reasons = []);
  if (list.length >= NONCACHEABLE_REASONS_CAP) return;
  const key = normalizeNonCacheableCause(reason);
  if (!list.some((r) => normalizeNonCacheableCause(r) === key)) list.push(reason);
}

const externalValidatorToken = (url, v) =>
  `${url}#etag:${v?.etag || ''}|lm:${v?.lastModified || ''}|ch:${v?.contentHash || ''}`;

/** Post-drain settlement: an unpinned cross-origin request that never got a
 *  processed response (memory-cache hit, late/unreadable body) is an
 *  UNVERIFIED external dependency — the route must render. */
function settleCaptureAwaiting(capture) {
  if (capture.awaiting && capture.awaiting.size > 0 && !capture.nonCacheable) {
    flagNonCacheable(capture, `unverified external: ${[...capture.awaiting][0]}`);
  }
  return capture;
}

/** Re-check a recorded cross-origin validator.  ETag/Last-Modified go out as
 *  a conditional request: a 304 is unchanged (fast path); a 2xx with a stored
 *  content hash is byte-compared — a changing validator over identical bytes
 *  is unchanged (origins that stamp Last-Modified per request), and the fresh
 *  validator+hash is remembered (`.freshest`) so carried entries self-heal.
 *  A validator-less resource was content-addressed at capture, so it is
 *  re-downloaded and its bytes re-hashed.  Any other status, a redirect, or a
 *  network failure means render.  Memoized per run. */
function createExternalRevalidator({ request, download } = {}) {
  const requestFn = request || (async (url, headers, wantBody) => {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), wantBody ? 20000 : 10000);
    try {
      const res = await fetch(url, { method: 'GET', headers, redirect: 'manual', signal: ctrl.signal });
      const out = {
        status: res.status,
        etag: res.headers.get('etag') || undefined,
        lastModified: res.headers.get('last-modified') || undefined,
        body: null,
      };
      if (wantBody && res.status >= 200 && res.status < 300
        && Number(res.headers.get('content-length') || 0) <= EXTERNAL_BODY_HASH_LIMIT) {
        try { out.body = Buffer.from(await res.arrayBuffer()); } catch { out.body = null; }
      } else {
        try { await res.body?.cancel(); } catch { /* no body on 304 */ }
      }
      return out;
    } finally { clearTimeout(t); }
  });
  const downloadFn = download || (async (url) => {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 20000);
    try {
      const res = await fetch(url, { method: 'GET', redirect: 'manual', signal: ctrl.signal });
      if (res.status < 200 || res.status >= 300) return null;
      if (Number(res.headers.get('content-length') || 0) > EXTERNAL_BODY_HASH_LIMIT) return null;
      return Buffer.from(await res.arrayBuffer());
    } finally { clearTimeout(t); }
  });
  const cache = new Map();
  const observed = new Map(); // url → freshest validator+hash proven unchanged this run
  const revalidate = (url, validator) => {
    const key = externalValidatorToken(url, validator);
    if (!cache.has(key)) {
      let check;
      if (validator?.etag || validator?.lastModified) {
        const headers = validator.etag
          ? { 'If-None-Match': validator.etag }
          : { 'If-Modified-Since': validator.lastModified };
        check = Promise.resolve().then(() => requestFn(url, headers, !!validator.contentHash)).then((res) => {
          const r = (res && typeof res === 'object') ? res : { status: res };
          if (r.status === 304) return true;
          // A changing validator is a hint, not proof: with stored bytes in
          // hand, equal content is unchanged.  No stored hash (old entries,
          // 304-captured, oversized), oversized or unreadable body → changed.
          if (r.status < 200 || r.status >= 300 || !validator.contentHash) return false;
          if (!r.body || r.body.length > EXTERNAL_BODY_HASH_LIMIT) return false;
          if (sha256Full(r.body) !== validator.contentHash) return false;
          observed.set(url, {
            ...(r.etag ? { etag: r.etag } : r.lastModified ? { lastModified: r.lastModified } : {}),
            contentHash: validator.contentHash,
          });
          return true;
        });
      } else if (validator?.contentHash) {
        check = Promise.resolve().then(() => downloadFn(url))
          .then((body) => !!body && body.length <= EXTERNAL_BODY_HASH_LIMIT
            && sha256Full(body) === validator.contentHash);
      } else {
        check = Promise.resolve(false);
      }
      cache.set(key, check.catch(() => false));
    }
    return cache.get(key);
  };
  revalidate.freshest = (url) => observed.get(url) || null;
  return revalidate;
}

/** A carried (skipped) route self-heals: externalValidated values refreshed to
 *  the freshest validator+hash revalidation proved unchanged, so a well-behaved
 *  origin returns to the 304 fast path next run and a misbehaving one costs
 *  exactly one GET+compare per unique URL per run.  Any refresh re-signs the
 *  entry from its own recorded pairs. */
function refreshCarriedEntry(entry, freshest, globalKey) {
  if (!entry || entry.nonCacheable || !entry.externalValidated) return entry;
  let changed = false;
  const externalValidated = {};
  for (const [url, v] of Object.entries(entry.externalValidated)) {
    const f = freshest(url);
    if (f && externalValidatorToken(url, f) !== externalValidatorToken(url, v)) {
      externalValidated[url] = f;
      changed = true;
    } else externalValidated[url] = v;
  }
  if (!changed) return entry;
  return {
    ...entry,
    externalValidated,
    sig: computeRouteSignature({
      globalKey,
      inputPairs: Object.entries(entry.inputs).map(([rel, h]) => `${rel}:${h}`),
      requestedPairs: Object.entries(entry.requested).map(([p, rel]) => `${p}=>${rel}`),
      externalTokens: [
        ...entry.external,
        ...Object.entries(externalValidated).map(([u, v]) => externalValidatorToken(u, v)),
      ],
    }),
  };
}

/** relPath acceptable for joining under a base dir. */
const isSafeRelPath = (rel) =>
  typeof rel === 'string' && rel.length > 0 && !rel.includes('\\') && rel[0] !== '/'
  && !/^[A-Za-z]:/.test(rel) && !rel.split('/').some((s) => s === '..' || s === '');

function computeRouteSignature({ globalKey, inputPairs, requestedPairs = [], externalTokens }) {
  return sha256Full([
    globalKey,
    [...inputPairs].sort().join('\n'),
    [...requestedPairs].sort().join('\n'),
    [...externalTokens].sort().join('\n'),
  ].join('|'));
}

function routesLedgerPath(rootDir) { return join(rootDir, '.mnfst-cache', 'routes.json'); }

/** null on absence, parse failure, or schema mismatch — full render. */
function loadRouteLedger(rootDir) {
  try {
    const parsed = JSON.parse(readFileSync(routesLedgerPath(rootDir), 'utf8'));
    if (!parsed || parsed.schemaVersion !== LEDGER_SCHEMA_VERSION) return null;
    if (!parsed.routes || typeof parsed.routes !== 'object') return null;
    return parsed;
  } catch { return null; }
}

function rawHtmlCachePath(rootDir, routeKey) {
  return join(rootDir, '.mnfst-cache', 'render-html', `${sha256Full(String(routeKey)).slice(0, 24)}.html.gz`);
}

/** Disk files loadContentForPrerender reads for `locale` — Node-side inputs
 *  (head meta / x-binding resolution) that the page itself never fetches. */
function contentFilesForPrerender(manifest, locale) {
  const data = manifest?.data?.content;
  if (!data) return [];
  const loc = locale || 'en';
  const strip = (p) => String(p).replace(/^\/+/, '');
  if (typeof data === 'string' && data.endsWith('.csv')) return [strip(data)];
  if (data && typeof data === 'object' && typeof data.locales === 'string') return [strip(data.locales)];
  if (data && typeof data === 'object' && !Array.isArray(data)) {
    const filePath = data[loc] || data[Object.keys(data)[0]];
    if (typeof filePath === 'string') return [strip(filePath)];
  }
  return [];
}

/**
 * Per-route skip decision.  Skip requires: a well-formed entry, every recorded
 * request pathname still resolving to the same file (a new physical file can
 * shadow a prior SPA-fallback resolution), every recorded input re-hashing to
 * its recorded value NOW, the recomputed signature matching (config/version/
 * manifest/externals), every recorded output byte-identical in the previous
 * final output (closes the edit→render-elsewhere→revert hole), and every
 * cross-origin validator answering 304 to a conditional request NOW (or, with
 * stored bytes, a 2xx whose body hashes identically), and — when maxAgeMs is
 * set — a render younger than maxAgeMs.
 * Dependency-injected for unit tests.
 */
async function evaluateRouteSkip({ entry, hashInput, resolveRequest, revalidateExternal, globalKey, outputHash, now, maxAgeMs }) {
  if (!entry || typeof entry !== 'object') return { skip: false, reason: 'no ledger entry' };
  if (entry.nonCacheable) return { skip: false, reason: 'non-cacheable' };
  // Bounds clock-derived output (dates, "x days ago") that no input captures.
  if (maxAgeMs > 0) {
    const at = Date.parse(entry.renderedAt);
    if (!(at <= now && now - at < maxAgeMs)) return { skip: false, reason: 'expired' };
  }
  if (typeof entry.sig !== 'string' || !entry.inputs || typeof entry.inputs !== 'object'
    || !entry.requested || typeof entry.requested !== 'object'
    || !Array.isArray(entry.external)
    || !entry.externalValidated || typeof entry.externalValidated !== 'object'
    || !entry.outputs || typeof entry.outputs !== 'object'
    || Object.keys(entry.outputs).length === 0) {
    return { skip: false, reason: 'malformed entry' };
  }
  const requestedPairs = [];
  for (const [pathname, relPath] of Object.entries(entry.requested)) {
    if (!isSafeRelPath(relPath)) return { skip: false, reason: `unsafe path in entry: ${relPath}` };
    if (resolveRequest(pathname) !== relPath) return { skip: false, reason: `resolution changed: ${pathname}` };
    requestedPairs.push(`${pathname}=>${relPath}`);
  }
  const inputPairs = [];
  for (const [relPath, recorded] of Object.entries(entry.inputs)) {
    if (!isSafeRelPath(relPath)) return { skip: false, reason: `unsafe path in entry: ${relPath}` };
    const now = hashInput(relPath);
    if (now !== recorded) return { skip: false, reason: `input changed: ${relPath}` };
    inputPairs.push(`${relPath}:${now}`);
  }
  const externalTokens = [
    ...entry.external,
    ...Object.entries(entry.externalValidated).map(([u, v]) => externalValidatorToken(u, v)),
  ];
  if (computeRouteSignature({ globalKey, inputPairs, requestedPairs, externalTokens }) !== entry.sig) {
    return { skip: false, reason: 'signature mismatch' };
  }
  for (const [relPath, recorded] of Object.entries(entry.outputs)) {
    if (!isSafeRelPath(relPath)) return { skip: false, reason: `unsafe path in entry: ${relPath}` };
    if (outputHash(relPath) !== recorded) return { skip: false, reason: `previous output missing or changed: ${relPath}` };
  }
  // Network last: everything local must already agree.
  for (const [url, validator] of Object.entries(entry.externalValidated)) {
    if (!(await revalidateExternal(url, validator))) return { skip: false, reason: `external changed: ${url}` };
  }
  return { skip: true };
}

/**
 * Run-scoped incremental state: ledger, memoized hashing/resolution, the skip
 * pass, per-route capture records, and the end-of-run ledger write.
 */
function createIncrementalRun({ rootResolved, previousOutput, stagingOutput, globalKey, deps, skipEnabled = true, maxAgeMs = INCREMENTAL_MAX_AGE_MS }) {
  const ledger = loadRouteLedger(rootResolved);
  const startedAt = Date.now();
  const revalidate = createExternalRevalidator();
  const hashFileAt = (base, relPath) => {
    try { return sha256Full(readFileSync(join(base, relPath))); } catch { return null; }
  };
  // 'absent' is a value, not a miss: a recorded-absent file that stays absent
  // matches, one that appears mismatches.
  const skipHashes = new Map();
  const hashInput = (relPath) => {
    if (!skipHashes.has(relPath)) skipHashes.set(relPath, hashFileAt(rootResolved, relPath) ?? 'absent');
    return skipHashes.get(relPath);
  };
  const captures = new Map(); // routeKey → capture record of a route rendered this run
  const carried = new Map();  // routeKey → previous entry revalidated and reused this run
  const state = { disabled: false, skipped: 0, reasons: {}, skipEnabled };
  const disable = (reason) => {
    if (state.disabled) return;
    state.disabled = true;
    process.stdout.write(`prerender: incremental disabled for this run (${reason}) — rendering everything\n`);
  };
  // Why-rendered buckets for the run summary.
  const noteRender = (reason, entry) => {
    const r = String(reason || '');
    let bucket;
    if (r === 'non-cacheable') {
      const detail = String(entry?.reason || '').replace(/https?:\/\/\S+/g, '').replace(/\s+/g, ' ').trim().replace(/[:\s]+$/, '');
      bucket = detail ? `non-cacheable: ${detail}` : 'non-cacheable';
    } else if (r.startsWith('no ledger entry')) bucket = 'new';
    else if (r.startsWith('input ')) bucket = 'changed inputs';
    else if (r.startsWith('resolution changed')) bucket = 'changed resolution';
    else if (r.startsWith('external changed')) bucket = 'changed externals';
    else if (r.startsWith('signature mismatch')) bucket = 'changed signature';
    else if (r.startsWith('previous output')) bucket = 'previous output missing/changed';
    else if (r === 'expired') bucket = 'expired';
    else bucket = r.slice(0, 48) || 'unknown';
    state.reasons[bucket] = (state.reasons[bucket] || 0) + 1;
  };

  return {
    state,
    captures,
    recordRoute(routeKey, record) { captures.set(routeKey, record); },

    /** Skip pass: returns the subset of `paths` that must render; copies the
     *  previous outputs of the rest into staging and carries their entries. */
    async partition(paths) {
      if (!skipEnabled) return paths; // recording-only run: render all, refresh the ledger
      if (!ledger) {
        for (let i = 0; i < paths.length; i++) noteRender('no ledger entry');
        return paths;
      }
      const toRender = [];
      for (const seg of paths) {
        if (state.disabled) { noteRender('incremental disabled'); toRender.push(seg); continue; }
        const entry = ledger.routes[seg];
        let verdict;
        try {
          verdict = await evaluateRouteSkip({
            entry, hashInput, globalKey, now: startedAt,
            // Per-route spread over [maxAge/2, maxAge): expiries don't all land on one run.
            maxAgeMs: maxAgeMs * (0.5 + parseInt(sha256Full(String(seg)).slice(0, 8), 16) / 2 ** 33),
            resolveRequest: (pathname) => resolveStaticRequestFile(rootResolved, pathname),
            revalidateExternal: revalidate,
            outputHash: (rel) => hashFileAt(previousOutput, rel),
          });
        } catch (err) {
          disable(`skip evaluation failed: ${err?.message || err}`);
          noteRender('incremental disabled');
          toRender.push(seg);
          continue;
        }
        // A base whose locale variants substitute needs its cached raw DOM
        // snapshot back; absent or unreadable → render the base.
        let rawHtml = null;
        if (verdict.skip && !entry.promoted && deps.hasPendingVariants(seg)) {
          try { rawHtml = gunzipSync(readFileSync(rawHtmlCachePath(rootResolved, seg))).toString('utf8'); }
          catch { rawHtml = null; }
          if (!rawHtml) verdict = { skip: false, reason: 'raw snapshot missing' };
        }
        if (verdict.skip) {
          try {
            for (const rel of Object.keys(entry.outputs)) {
              const dest = join(stagingOutput, rel);
              mkdirSync(dirname(dest), { recursive: true });
              cpSync(join(previousOutput, rel), dest);
            }
          } catch (err) {
            verdict = { skip: false, reason: `copy failed: ${err?.message || err}` };
          }
        }
        if (!verdict.skip) { noteRender(verdict.reason, entry); toRender.push(seg); continue; }
        if (entry.promoted) deps.promoteVariants(seg);
        else if (rawHtml) deps.cacheRawHtml(seg, rawHtml);
        if (Array.isArray(entry.utility)) for (const b of entry.utility) deps.pushUtilityBlock(b);
        carried.set(seg, entry);
        state.skipped++;
        process.stdout.write(`  [skip] ${seg === '' ? '/' : '/' + seg} (unchanged)\n`);
      }
      return toRender;
    },

    /** Written atomically, only after the staged output replaced the previous
     *  one — covers exactly this run's skipped + successfully rendered routes.
     *  Inputs are re-hashed HERE, not from the skip pass's memo, so a mid-run
     *  edit is recorded as it is now and a later revert can't skip-match. */
    async writeLedger(finalOutput) {
      if (state.disabled) return false;
      const writeHashes = new Map();
      const hashNow = (rel) => {
        if (!writeHashes.has(rel)) writeHashes.set(rel, hashFileAt(rootResolved, rel) ?? 'absent');
        return writeHashes.get(rel);
      };
      const routes = {};
      for (const [key, entry] of carried) routes[key] = refreshCarriedEntry(entry, revalidate.freshest, globalKey);
      for (const [key, cap] of captures) {
        if (cap.nonCacheable) {
          routes[key] = { nonCacheable: true, reason: cap.reason };
          // Additive: tolerated by the malformed-entry check (non-cacheable
          // entries short-circuit before the shape test), so no schema bump.
          if (Array.isArray(cap.reasons) && cap.reasons.length) routes[key].reasons = cap.reasons;
          continue;
        }
        const requested = {};
        const requestedPairs = [];
        for (const pathname of [...cap.requested.keys()].sort()) {
          const rel = cap.requested.get(pathname);
          requested[pathname] = rel;
          requestedPairs.push(`${pathname}=>${rel}`);
        }
        const inputs = {};
        const inputPairs = [];
        for (const rel of [...cap.files].sort()) {
          const h = hashNow(rel);
          inputs[rel] = h;
          inputPairs.push(`${rel}:${h}`);
        }
        const outputs = {};
        let missingOut = null;
        for (const rel of cap.outputs) {
          const h = hashFileAt(finalOutput, rel);
          if (!h) { missingOut = rel; break; }
          outputs[rel] = h;
        }
        if (missingOut) { routes[key] = { nonCacheable: true, reason: `output unreadable: ${missingOut}` }; continue; }
        const external = [...cap.externalPinned].sort();
        const externalValidated = {};
        const externalTokens = [...external];
        for (const url of [...cap.externalValidated.keys()].sort()) {
          const v = cap.externalValidated.get(url);
          externalValidated[url] = v;
          externalTokens.push(externalValidatorToken(url, v));
        }
        const entry = {
          sig: computeRouteSignature({ globalKey, inputPairs, requestedPairs, externalTokens }),
          inputs, requested, external, externalValidated, outputs,
          renderedAt: new Date(startedAt).toISOString(),
        };
        if (Array.isArray(cap.utility) && cap.utility.length) entry.utility = cap.utility;
        if (deps.isPromotedBase(key)) {
          entry.promoted = true;
        } else if (deps.hasPendingVariants(key)) {
          const raw = deps.getRawHtml(key);
          if (!raw) { routes[key] = { nonCacheable: true, reason: 'raw snapshot unavailable' }; continue; }
          const p = rawHtmlCachePath(rootResolved, key);
          mkdirSync(dirname(p), { recursive: true });
          writeFileSync(p, gzipSync(Buffer.from(raw, 'utf8')));
        }
        routes[key] = entry;
      }
      const target = routesLedgerPath(rootResolved);
      mkdirSync(dirname(target), { recursive: true });
      const tmp = `${target}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
      writeFileSync(tmp, JSON.stringify({
        schemaVersion: LEDGER_SCHEMA_VERSION,
        createdAt: new Date().toISOString(),
        routes,
      }) + '\n', 'utf8');
      renameSync(tmp, target);
      // GC: snapshots no route references, and orphaned ledger tmp files.
      try {
        const keep = new Set(Object.keys(routes).map((k) => basename(rawHtmlCachePath(rootResolved, k))));
        const snapDir = join(rootResolved, '.mnfst-cache', 'render-html');
        if (existsSync(snapDir)) {
          for (const f of readdirSync(snapDir)) {
            if (!keep.has(f)) { try { unlinkSync(join(snapDir, f)); } catch { /* in use elsewhere */ } }
          }
        }
        for (const f of readdirSync(join(rootResolved, '.mnfst-cache'))) {
          if (f.startsWith('routes.json.') && f.endsWith('.tmp')) {
            try { unlinkSync(join(rootResolved, '.mnfst-cache', f)); } catch { /* best-effort */ }
          }
        }
      } catch { /* GC is best-effort */ }
      return true;
    },
  };
}

// --- Output lock (one render per output dir) ---------------------------------

const LOCK_SUFFIX = '.mnfst-lock';

function outputLockPath(outputDir) {
  return resolve(outputDir) + LOCK_SUFFIX;
}

function pidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; } catch (err) { return err.code === 'EPERM'; }
}

function readLock(lockPath) {
  try { return JSON.parse(readFileSync(lockPath, 'utf8')); } catch { return null; }
}

function describeLock(entry, lockPath) {
  if (!entry) return `unreadable lock file ${lockPath}`;
  const started = entry.startedAt ? ` since ${entry.startedAt}` : '';
  const host = entry.hostname && entry.hostname !== hostname() ? ` on ${entry.hostname}` : '';
  const cmd = entry.argv ? `\n  command: ${entry.argv}` : '';
  return `pid ${entry.pid}${host}${started}${cmd}`;
}

function lockIsStale(entry) {
  if (!entry) return false;
  if (entry.hostname && entry.hostname !== hostname()) return false;
  return !pidAlive(entry.pid);
}

function lockedError(outputDir, lockPath, entry) {
  const err = new Error(
    `prerender: another render is already writing ${outputDir}\n` +
    `  held by ${describeLock(entry, lockPath)}\n` +
    `  lock: ${lockPath}\n` +
    `Wait for it to finish, or rerun with --force-lock if that render is gone.`
  );
  err.code = 'MNFST_RENDER_LOCKED';
  err.lock = entry;
  return err;
}

/** Remove the lock only if it still carries `token` (undefined = unconditionally). */
function removeLockIfToken(lockPath, token) {
  const aside = `${lockPath}.${process.pid}.${randomBytes(4).toString('hex')}`;
  try { renameSync(lockPath, aside); } catch { return false; }
  const moved = readLock(aside);
  if (token === undefined || moved?.token === token) {
    try { unlinkSync(aside); } catch {}
    return true;
  }
  try { linkSync(aside, lockPath); } catch {}
  try { unlinkSync(aside); } catch {}
  return false;
}

function acquireOutputLock(outputDir, { force = false, root = null, onLog = () => {} } = {}) {
  const lockPath = outputLockPath(outputDir);
  const entry = {
    pid: process.pid,
    hostname: hostname(),
    startedAt: new Date().toISOString(),
    root,
    output: resolve(outputDir),
    argv: process.argv.slice(1).join(' '),
    token: randomBytes(12).toString('hex'),
  };
  mkdirSync(dirname(lockPath), { recursive: true });
  const tmp = `${lockPath}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
  writeFileSync(tmp, JSON.stringify(entry, null, 2) + '\n', 'utf8');
  let acquired = false;
  try {
    for (let attempt = 0; attempt < 5 && !acquired; attempt++) {
      try {
        linkSync(tmp, lockPath);
        acquired = true;
        break;
      } catch (err) {
        if (err.code !== 'EEXIST') throw err;
      }
      const held = readLock(lockPath);
      if (force) {
        onLog(`prerender: --force-lock: taking over lock from ${describeLock(held, lockPath)}`);
        removeLockIfToken(lockPath, held ? held.token : undefined);
      } else if (lockIsStale(held)) {
        onLog(`prerender: removing stale lock from ${describeLock(held, lockPath)} (process is gone)`);
        removeLockIfToken(lockPath, held.token);
      } else {
        throw lockedError(outputDir, lockPath, held);
      }
    }
  } finally {
    try { unlinkSync(tmp); } catch {}
  }
  if (!acquired) throw lockedError(outputDir, lockPath, readLock(lockPath));

  let released = false;
  const lock = {
    path: lockPath,
    entry,
    held() {
      return !released && readLock(lockPath)?.token === entry.token;
    },
    release() {
      if (released) return;
      released = true;
      process.off('exit', lock.release);
      removeLockIfToken(lockPath, entry.token);
    },
  };
  process.on('exit', lock.release);
  return lock;
}

// --- Copy project into output so website is self-contained (e.g. for Appwrite). ---
// Internal/tooling files stay out of the published output: agent instructions,
// the schema copy, and OS metadata anywhere in the tree.
const COPY_EXCLUDE = new Set([
  'node_modules', '.git', 'package.json', 'package-lock.json',
  'index.html', 'prerender.mjs', 'prerender.js', '_redirects',
  'CLAUDE.md', 'AGENTS.md', 'manifest.schema.json',
]);

// Capacitor-wrapped projects: native projects and config stay out of the web
// output, else each `cap sync` nests ios/App/App/public/ios/… deeper.
const CAPACITOR_CONFIGS = ['capacitor.config.json', 'capacitor.config.ts', 'capacitor.config.js'];
const CAPACITOR_EXCLUDE = new Set(['ios', 'android', ...CAPACITOR_CONFIGS]);

// The one dot-folder that ships: AASA / assetlinks for universal + app links.
const COPY_DOT_ALLOW = new Set(['.well-known']);

function copyProjectIntoDist(rootResolved, outputResolved) {
  const outputDirName = basename(outputResolved);
  COPY_EXCLUDE.add(outputDirName);
  const wrapped = CAPACITOR_CONFIGS.some((f) => existsSync(join(rootResolved, f)));
  const entries = readdirSync(rootResolved, { withFileTypes: true });
  for (const ent of entries) {
    const name = ent.name;
    if (COPY_EXCLUDE.has(name) || (name.startsWith('.') && !COPY_DOT_ALLOW.has(name))) continue;
    if (wrapped && CAPACITOR_EXCLUDE.has(name)) continue;
    const src = join(rootResolved, name);
    const dest = join(outputResolved, name);
    cpSync(src, dest, {
      recursive: true,
      filter: (p) => { const b = basename(p); return b !== '.DS_Store' && b !== 'Thumbs.db'; },
    });
  }
  COPY_EXCLUDE.delete(outputDirName);
}

/** Remove bare `@import "tailwindcss"` (and `tailwindcss/*` sub-imports) from
 * CSS files copied into the output.
 *
 * Tailwind v4 conventions put `@import "tailwindcss";` at the top of a
 * project's main CSS so the build tool pulls in the framework.  When that same
 * file is also linked directly in the browser (as Manifest's
 * `manifest.theme.css` convention does), the browser's native CSS loader
 * resolves the bare specifier against the page origin and fetches
 * `/tailwindcss` — which 404s to the SPA shell (text/html), tripping
 * "Refused to apply style … is not a supported stylesheet MIME type" (flagged
 * by PageSpeed Best Practices).  Manifest supplies Tailwind its own way
 * (compiled `prerender.tailwind.css` for MPA, the Play-CDN style engine for
 * SPA), so a raw import in a browser-served stylesheet is always redundant and
 * harmful.  Strip it from the emitted copies only; source files are untouched. */
function stripTailwindCssImportsFromOutput(outputDir) {
  const importRx = /@import\s+(?:url\(\s*)?["']tailwindcss(?:\/[^"']*)?["']\s*\)?[^;\n]*;?[ \t]*\r?\n?/gi;
  const walk = (dir) => {
    for (const ent of readdirSync(dir, { withFileTypes: true })) {
      if (ent.name.startsWith('.')) continue;
      const p = join(dir, ent.name);
      if (ent.isDirectory()) {
        if (ent.name === 'node_modules') continue;
        walk(p);
      } else if (ent.name.endsWith('.css') && ent.name !== 'prerender.tailwind.css') {
        try {
          const css = readFileSync(p, 'utf8');
          if (!/tailwindcss/i.test(css)) continue;
          const next = css.replace(importRx, '');
          if (next !== css) writeFileSync(p, next, 'utf8');
        } catch { /* unreadable file — skip */ }
      }
    }
  };
  walk(outputDir);
}

// --- Main --------------------------------------------------------------------

async function main() {
  const config = resolveConfig();
  const startedAt = Date.now();
  let lock = null;
  if (!config.dryRun) {
    try {
      lock = acquireOutputLock(config.output, {
        force: config.forceLock,
        root: config.root,
        onLog: (message) => console.warn(message),
      });
    } catch (err) {
      if (err.code !== 'MNFST_RENDER_LOCKED') throw err;
      console.error(err.message);
      process.exit(1);
    }
    config.lock = lock;
  }
  const onSignal = (signal) => {
    removeStagingOutput(config);
    if (lock) lock.release();
    process.exit(signal === 'SIGINT' ? 130 : 143);
  };
  process.once('SIGINT', onSignal);
  process.once('SIGTERM', onSignal);
  let staticServer = null;
  if (config.serve) {
    const { server, url } = await startStaticServer(config.root);
    staticServer = server;
    config.localUrl = url;
  }
  try {
    await runPrerender(config);
  } catch (err) {
    removeStagingOutput(config);
    throw err;
  } finally {
    if (staticServer) {
      await new Promise((res) => staticServer.close(res));
    }
    if (lock) lock.release();
    process.off('SIGINT', onSignal);
    process.off('SIGTERM', onSignal);
  }
  const elapsedMs = Date.now() - startedAt;
  const totalSeconds = Math.floor(elapsedMs / 1000);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  process.stdout.write(`prerender: total time ${hours}h ${minutes}m ${seconds}s\n`);
}

/** Replace the previous output with staging; if the rename fails the old output is already gone and staging is all that is left. */
function swapIntoPlace(stagingOutput, finalOutput, rename = renameSync) {
  if (existsSync(finalOutput)) rmSync(finalOutput, { recursive: true });
  rename(stagingOutput, finalOutput);
}

/** Drop a failed render's staging dir, unless another render has taken the output over. */
function removeStagingOutput(config) {
  const dir = config.stagingOutput;
  if (!dir || (config.lock && !config.lock.held())) return;
  try {
    rmSync(dir, { recursive: true, force: true });
  } catch (err) {
    process.stderr.write(`prerender: could not remove ${dir} (${err?.message || err})\n`);
  }
}

/** Remove unresolved `${VAR}` env-var placeholders from the output manifest.json.
 *
 * Env interpolation is runtime-only: the loader's interpolateManifestEnv resolves
 * `${VAR}` against window.env, which the mnfst-run dev server fills from .env (or
 * a developer's inline <script>window.env={…}</script>). A prerendered static
 * site has no window.env, so an unresolved placeholder ships literally and any
 * plugin reading it errors. Such placeholders are dev-only by definition (a
 * production value would be hard-coded), so delete object keys and drop array
 * items whose string value still contains a `${VAR}` reference. We never
 * substitute from process.env — that would risk baking a dev secret (e.g. an
 * Appwrite devKey) into the public manifest.json. */
function stripUnresolvedEnvFromOutputManifest(outputDir) {
  const manifestPath = join(outputDir, 'manifest.json');
  if (!existsSync(manifestPath)) return;
  let manifest;
  try { manifest = JSON.parse(readFileSync(manifestPath, 'utf8')); } catch { return; }
  const unresolved = (v) => typeof v === 'string' && /\$\{[^}]+\}/.test(v);
  let changed = false;
  const walk = (node) => {
    if (Array.isArray(node)) {
      for (let i = node.length - 1; i >= 0; i--) {
        if (unresolved(node[i])) { node.splice(i, 1); changed = true; }
        else if (node[i] && typeof node[i] === 'object') walk(node[i]);
      }
    } else if (node && typeof node === 'object') {
      for (const key of Object.keys(node)) {
        if (unresolved(node[key])) { delete node[key]; changed = true; }
        else if (node[key] && typeof node[key] === 'object') walk(node[key]);
      }
    }
  };
  walk(manifest);
  if (changed) writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n', 'utf8');
}

async function runPrerender(config) {
  const manifest = loadConfig(config.root);
  // render.settle 'auto': one reach history for the run (one site)
  const settleState = createSettleState();
  const localesConfig = config.locales;

  let locales = [];
  if (localesConfig !== false) {
    const discovered = discoverLocales(manifest, config.root);
    if (Array.isArray(localesConfig) && localesConfig.length > 0) {
      locales = localesConfig.filter((c) => discovered.includes(c));
    } else {
      locales = discovered;
    }
  }

  const defaultLocale = locales[0] ?? null;
  const routeSegments = discoverRoutes(manifest, config.root);
  // Merge any explicitly configured paths (manifest.prerender.paths) into the discovered segments.
  // These are treated as locale-neutral and get full locale-expansion like all other discovered paths.
  if (config.paths && config.paths.length > 0) {
    const segSet = new Set(routeSegments);
    for (const p of config.paths) {
      if (!segSet.has(p)) { routeSegments.push(p); segSet.add(p); }
    }
  }
  // Expand routeSegments into the full path list: locale-neutral routes as-is,
  // plus a `<locale>/<route>` variant per locale (skipping localeRouteExclude
  // prefixes). Factored into a pure function so it's unit-testable without
  // Puppeteer — see expandLocaleRoutePaths.
  const paths = expandLocaleRoutePaths({ routeSegments, locales, defaultLocale, localeRouteExclude: config.localeRouteExclude });

  const pathList = [...paths, NOT_FOUND_PATH];
  if (config.dryRun) {
    return;
  }

  const finalOutput = resolve(config.output);
  const rootResolved = resolve(config.root);
  // Router base = URL pathname to the app root. When dist is deployed as site root (e.g. Appwrite), use "".
  // Set manifest.prerender.routerBase only when the app is served from a subpath (e.g. /app).
  let routerBasePath = null;
  if (config.routerBase != null && String(config.routerBase).trim() !== '') {
    const trimmed = String(config.routerBase).replace(/^\/+|\/+$/g, '').trim();
    routerBasePath = trimmed ? '/' + trimmed : '';
  } else {
    routerBasePath = '';
  }

  // Atomic output: build into a sibling staging dir, then swap it into place
  // only after every step below succeeds (see the end of this function). A
  // crashed or interrupted render therefore never leaves a half-written or empty
  // output dir for mnfst-publish to ship — the previous good build stays put
  // until the new one is complete.
  const stagingOutput = finalOutput + '.mnfst-staging';
  if (existsSync(stagingOutput)) rmSync(stagingOutput, { recursive: true });
  mkdirSync(stagingOutput, { recursive: true });
  config.stagingOutput = stagingOutput;
  // Redirect ALL downstream writes (both config.output and outputResolved) to
  // the staging dir for the remainder of the build.
  config.output = stagingOutput;
  const outputResolved = stagingOutput;
  // Don't copy the previous build (the final output dir) into staging — only the
  // staging dir's own basename is excluded by copyProjectIntoDist.
  const finalBasename = basename(finalOutput);
  const lockBasename = basename(outputLockPath(finalOutput));
  COPY_EXCLUDE.add(finalBasename);
  COPY_EXCLUDE.add(lockBasename);
  // An --out render (e.g. a Capacitor webDir) also skips the configured web output.
  const renderBlock = config.manifest?.render ?? config.manifest?.prerender ?? {};
  const configuredOutput = resolve(rootResolved, renderBlock.output ?? 'website');
  const configuredBasename = dirname(configuredOutput) === rootResolved && !COPY_EXCLUDE.has(basename(configuredOutput))
    ? basename(configuredOutput)
    : null;
  if (configuredBasename) COPY_EXCLUDE.add(configuredBasename);
  try {
    copyProjectIntoDist(rootResolved, outputResolved);
  } finally {
    COPY_EXCLUDE.delete(finalBasename);
    COPY_EXCLUDE.delete(lockBasename);
    if (configuredBasename) COPY_EXCLUDE.delete(configuredBasename);
  }
  // Env placeholders (${VAR}) only resolve at runtime via window.env (populated
  // by the mnfst-run dev server from .env). A static prod build has no
  // window.env, so any ${VAR} left in the shipped manifest.json stays literal
  // and plugins that read it (e.g. appwrite-auth) log a console error. Strip the
  // unresolved placeholders from the copy.
  stripUnresolvedEnvFromOutputManifest(outputResolved);
  // Projects that use data-tailwind get their Tailwind from Manifest (compiled
  // prerender.tailwind.css below, or the runtime style engine).  A leftover
  // `@import "tailwindcss"` in a browser-linked stylesheet (e.g. the
  // manifest.theme.css convention) would make the browser fetch /tailwindcss
  // and fail; strip those imports from the copied CSS.
  if (indexHtmlUsesTailwind(rootResolved)) {
    stripTailwindCssImportsFromOutput(outputResolved);
  }

  const pre = manifest.render ?? manifest.prerender ?? {};
  const bundleUtilities = pre.utilitiesBundle !== false;
  const tailwindBuilt = runTailwindCliForPrerender(rootResolved, outputResolved, pre);
  const utilityBlocks = [];

  // Launch a fresh browser instance.  Chromium is known to accumulate memory
  // and handle leaks on large prerender runs (we've seen crashes around page
  // ~230 on sites with hundreds of routes).  The launchBrowser function is
  // used both for the initial launch AND for periodic recycling — we close
  // the old browser and start a new one every `browserRecycleEvery` pages to
  // bound memory growth.
  async function launchBrowser() {
    // Project installs first (no global lookup), then device-wide ones.
    for (const load of [importProjectOnly, importFromProject]) {
      const browser = await launchWith(load);
      if (browser) return browser;
    }
    throw expectedAbort(missingBrowserMessage());
  }
  async function launchWith(load) {
    try {
      const chromium = await load('@sparticuz/chromium');
      const pptr = await load('puppeteer-core');
      const executablePath = await chromium.default.executablePath();
      return await pptr.default.launch({
        args: chromium.default.args,
        defaultViewport: chromium.default.defaultViewport ?? null,
        executablePath,
        headless: chromium.default.headless ?? true,
        ignoreHTTPSErrors: true,
      });
    } catch (_serverlessErr) {
      let puppeteer;
      try {
        puppeteer = await load('puppeteer');
      } catch {
        return null;
      }
      // Headless shell: new headless can hang captureScreenshot on macOS
      return await puppeteer.default.launch({
        headless: 'shell',
        args: [
          '--no-sandbox',
          '--disable-setuid-sandbox',
          // Background tabs must keep producing frames and timers
          '--disable-background-timer-throttling',
          '--disable-backgrounding-occluded-windows',
          '--disable-renderer-backgrounding',
        ],
      });
    }
  }
  let browser = await launchBrowser();

  const timeout = config.wait ?? 30000;
  // Lower default concurrency: Chromium's own memory overhead per page is
  // substantial, and we also now maintain a per-page source-attribute Map for
  // the hydration contract.  On large sites (>100 routes) higher concurrency
  // spikes memory and crashes the browser.  Users can still override via
  // --concurrency or manifest.prerender.concurrency.
  const concurrency = config.concurrency;
  const maxRetries = config.retries ?? 2;
  // Recycle the browser every N processed pages to bound resource growth.
  // Configurable via manifest.prerender.browserRecycleEvery.
  const browserRecycleEvery = Math.max(0, pre.browserRecycleEvery ?? 40);
  // Bounds on the recycle handshake and on a single page render.  A stuck
  // page must never pin the whole run: each is capped, logged and stepped
  // over — and a page that hits the ceiling forces a browser recycle, since
  // a wedged page.evaluate() may have poisoned the shared browser process.
  // pageTimeout is configurable via manifest.prerender.pageTimeout; 0 disables.
  const pageTimeoutMs = Math.max(0, pre.pageTimeout ?? Math.max(120000, (config.wait ?? 30000) * 4));
  // Navigation shares the page budget up to 60s (was a hard 30s cap that
  // failed runs while a 120s page budget sat unused); 0 stays disabled.
  const navTimeoutMs = deriveNavTimeoutMs(pageTimeoutMs);
  // The recycle gate must never swap the browser out from under a live page,
  // so its drain wait has to outlast the per-page timeout above (every page
  // is guaranteed to release its slot by then). Configurable via
  // manifest.prerender.recycleDrainTimeout, floored at pageTimeoutMs + 30s.
  const drainTimeoutMs = Math.max(pageTimeoutMs + 30000, pre.recycleDrainTimeout ?? 60000);
  const recycleTimeoutMs = Math.max(0, pre.recycleTimeout ?? 180000);

  // Close the browser without hanging: SIGKILL the process if close stalls.
  async function closeBrowser(target) {
    if (!target) return;
    const proc = typeof target.process === 'function' ? target.process() : null;
    const closed = await withDeadline(Promise.resolve(target.close()).catch(() => {}), 15000);
    if (!closed) {
      process.stderr.write('prerender: browser close timed out — killing the process\n');
      try { proc?.kill('SIGKILL'); } catch (_) {}
    }
  }

  // Launch with a deadline and one retry; a hung launch would otherwise stall
  // every worker behind the recycle gate.
  async function launchBrowserBounded() {
    for (let attempt = 0; attempt < 2; attempt++) {
      let launched = null;
      const ok = await withDeadline(
        launchBrowser().then((b) => { launched = b; }),
        60000
      );
      if (ok && launched) return launched;
      process.stderr.write('prerender: browser launch timed out — retrying\n');
    }
    throw new Error('browser launch timed out');
  }

  const recycleGate = createRecycleGate({
    every: browserRecycleEvery,
    drainTimeoutMs,
    recycleTimeoutMs,
    healthy: () => !!browser && browser.connected !== false,
    onLog: (message) => process.stderr.write(`prerender: ${message}\n`),
    recycle: async (processed, { forced } = {}) => {
      process.stdout.write(`prerender: recycling browser (${forced ? `forced after ${processed}` : `processed ${processed}`} pages)\n`);
      await closeBrowser(browser);
      browser = await launchBrowserBounded();
    },
  });
  const pathTotal = pathList.length;
  const failedPaths = [];
  const debugRows = [];

  // --- Two-phase rendering: Puppeteer for base paths, Node.js substitution for locale variants ---
  // Categorise paths: locale-prefixed paths (en/about, fr/about, ...) are "locale variants"
  // and can be generated from the corresponding base path's DOM snapshot + text substitution.
  // This eliminates Puppeteer for every locale × route combination beyond the base routes.
  const localeSubstEnabled = config.localeSubstitution;
  const localeSubstExclude = new Set(config.localeSubstitutionExclude || []);
  const puppeteerPaths = [];
  const localeVariantPaths = []; // { pathSeg, basePathSeg, targetLocale }

  // Two-pass categorisation: locale substitution only applies when the locale-neutral base path
  // (e.g. 'about' for 'fr/about') is itself in the path list and will be Puppeteer-rendered.
  //
  // Paths whose data is inherently locale-specific (e.g. 'en/articles/slug', 'fr/articles/slug'
  // discovered from per-locale data sources) have no locale-neutral counterpart and must be
  // rendered by Puppeteer directly — their content differs per locale and substitution cannot
  // produce correct output. This mirrors the framework's own data model: locale-neutral paths
  // use a shared structure with CSV text overlay; locale-prefixed paths carry per-locale content.

  // Pass 1: collect all locale-neutral path segments (no locale prefix in the first segment).
  const localeSet = new Set(locales);
  const localeNeutralPathSet = new Set();
  for (const seg of pathList) {
    if (!seg || seg === NOT_FOUND_PATH) continue;
    if (!localeSet.has(seg.split('/')[0])) localeNeutralPathSet.add(seg);
  }

  // Pass 2: categorise.
  for (const seg of pathList) {
    if (!localeSubstEnabled || seg === NOT_FOUND_PATH || !seg) {
      puppeteerPaths.push(seg);
      continue;
    }
    const fp = seg.split('/')[0];
    if (!localeSet.has(fp) || localeSubstExclude.has(fp)) {
      puppeteerPaths.push(seg);
      continue;
    }
    const basePathSeg = seg.slice(fp.length + 1) || '';
    if (isLocaleSubstitutionExcludedPath(basePathSeg, config.localeSubstitutionExcludePaths)) {
      // Route explicitly configured (prerender.localeSubstitutionExcludePaths) to
      // always be Puppeteer-rendered per locale — e.g. it has other per-locale
      // runtime behaviour the client wants verified directly, not substituted.
      puppeteerPaths.push(seg);
      continue;
    }
    if (localeNeutralPathSet.has(basePathSeg)) {
      // Locale-neutral base exists and will be Puppeteer-rendered → safe to substitute.
      localeVariantPaths.push({ pathSeg: seg, basePathSeg, targetLocale: fp });
    } else {
      // No locale-neutral base — this path has per-locale content; Puppeteer required.
      puppeteerPaths.push(seg);
    }
  }

  // variantsByBase: basePathSeg → its pending substitution-variant entries.
  // Populated above; consumed by promoteLocaleVariants() during Phase 1 when a
  // base page turns out to have per-locale runtime content (see below).
  const variantsByBase = new Map();
  for (const v of localeVariantPaths) {
    if (!variantsByBase.has(v.basePathSeg)) variantsByBase.set(v.basePathSeg, []);
    variantsByBase.get(v.basePathSeg).push(v);
  }
  // Collected during Phase 1, rendered in a follow-up Puppeteer pass after it.
  const promotedPaths = [];
  /**
   * Defect: locale substitution ships default-locale bodies for paths whose
   * content is fetched per-locale at runtime (e.g. `x-markdown` resolving
   * `/assets/articles/<locale>/slug.md`). Substitution only rewrites text
   * matched by configured locale data — it can't touch content injected by a
   * runtime fetch, so the baked (default-locale) body shipped for every
   * locale. Detection: instrument `window.fetch` before app scripts run (see
   * evaluateOnNewDocument below) and, after the base page renders, check
   * whether any fetched URL contains the CURRENT locale as a path segment —
   * strong evidence the URL is locale-parameterized (a locale-neutral URL
   * would not coincidentally embed the active locale code as its own
   * segment). When it does, every locale variant of this base is moved from
   * substitution to a real per-locale Puppeteer render.
   */
  // Bases whose locale variants were promoted this run — persisted in the
  // route ledger so a future skipped run re-promotes instead of substituting.
  const promotedBaseSegs = new Set();
  function promoteLocaleVariants(basePathSeg) {
    promotedBaseSegs.add(basePathSeg);
    const variants = variantsByBase.get(basePathSeg);
    if (!variants || !variants.length) return;
    process.stdout.write(
      `prerender: locale-dependent runtime content detected for "${basePathSeg || '/'}" — rendering ${variants.length} locale variant(s) via Puppeteer instead of substitution\n`
    );
    for (const v of variants) {
      promotedPaths.push(v.pathSeg);
      const idx = localeVariantPaths.indexOf(v);
      if (idx !== -1) localeVariantPaths.splice(idx, 1);
    }
    variantsByBase.delete(basePathSeg);
  }

  // Preload locale data for text substitution (all CSV sources with locale columns)
  const allLocaleData = loadAllLocaleContentData(manifest, config.root, locales, defaultLocale);
  const substitutionMaps = new Map(); // locale → [[from, to], ...]
  for (const locale of locales) {
    if (locale === defaultLocale) {
      substitutionMaps.set(locale, []); // default locale: no text substitution needed
    } else {
      substitutionMaps.set(locale, buildSubstitutionPairs(
        allLocaleData.get(defaultLocale) || {},
        allLocaleData.get(locale) || {}
      ));
    }
  }

  // baseHtmlCache: base path segment → raw DOM HTML captured before any Node.js transforms
  const baseHtmlCache = new Map();

  // --- Incremental skip pass (see the incremental-rendering section) ----------
  // Skips reuse files from the PREVIOUS final output, which still exists while
  // this run builds into staging.  Every run records (incrementalRecord) and
  // skips unless --no-incremental; config incremental:false → no capture, no
  // ledger, no new work.
  let inc = null;
  if (config.incrementalRecord && !config.serve) {
    // Input capture maps request pathnames to disk via the built-in server's
    // resolution; an external --local server voids that mapping.
    if (config.incrementalExplicit) {
      process.stdout.write('prerender: incremental needs the built-in static server — ignoring it for this run\n');
    }
  } else if (config.incrementalRecord) {
    let manifestContentHash = 'missing';
    try { manifestContentHash = sha256Full(readFileSync(join(config.root, 'manifest.json'))); } catch { /* missing */ }
    // Output-relevant resolved options (CLI included).  pathList is in here
    // because per-page breadcrumb structured data depends on the full set.
    const optionsSalt = sha256Full(stableStringify({
      wait: config.wait,
      waitAfterIdle: config.waitAfterIdle,
      routerBase: config.routerBase,
      localeRouteExclude: config.localeRouteExclude,
      locales: config.locales ?? null,
      redirects: config.redirects,
      localeSubstitution: config.localeSubstitution,
      localeSubstitutionExclude: config.localeSubstitutionExclude,
      localeSubstitutionExcludePaths: config.localeSubstitutionExcludePaths,
      paths: config.paths,
      lazyIcons: config.lazyIcons,
      seo: config.seo,
      liveUrl: config.liveUrl,
      utilitiesBundle: bundleUtilities,
      tailwindBuilt,
      // Blocking changes what a page loads; entries from another regime must not skip.
      blockRequests: [...(config.blockRequests || [])].sort(),
      blockTelemetry: config.blockTelemetry,
      pathList: [...pathList].sort(),
    }));
    inc = createIncrementalRun({
      rootResolved,
      previousOutput: finalOutput,
      stagingOutput: outputResolved,
      // Browser build too: a Chrome upgrade can change layout-derived output.
      globalKey: `${LEDGER_SCHEMA_VERSION}|${rendererPackageIdentity()}|${await browser.version().catch(() => Date.now())}|${optionsSalt}|${manifestContentHash}`,
      deps: {
        hasPendingVariants: (seg) => variantsByBase.has(seg),
        promoteVariants: promoteLocaleVariants,
        isPromotedBase: (seg) => promotedBaseSegs.has(seg),
        cacheRawHtml: (seg, html) => baseHtmlCache.set(seg, html),
        getRawHtml: (seg) => baseHtmlCache.get(seg),
        pushUtilityBlock: (b) => utilityBlocks.push(b),
      },
      skipEnabled: config.incremental,
    });
  }

  // --- Request blocking during prerender ---------------------------------------
  // Telemetry collection endpoints are blocked by default (blockTelemetry:
  // false opts out); render.blockRequests adds user patterns.  Blocked
  // requests are aborted via CDP and are invisible to incremental capture.
  const blockPatterns = [
    ...(config.blockTelemetry ? TELEMETRY_BLOCK_PATTERNS : []),
    ...(config.blockRequests || []),
  ];
  const blockMatcher = compileBlockMatcher(blockPatterns);
  const telemetryMatcher = config.blockTelemetry ? compileBlockMatcher(TELEMETRY_BLOCK_PATTERNS) : null;
  const cdpBlockedUrls = blockPatterns.map((p) => `*${p}*`);
  let telemetryBlockedCount = 0;

  // Run cache (render.runCache, default on): one cross-origin fetch per URL per
  // run, replayed to every later page.  With it active, blocking folds into the
  // same interception path (Network.setBlockedURLs does not layer under
  // request interception).
  const runCache = config.runCache ? createRunCache() : null;

  const puppeteerRenderPaths = inc ? await inc.partition(puppeteerPaths) : puppeteerPaths;
  let incRendered = puppeteerRenderPaths.length;
  const puppeteerTotal = puppeteerRenderPaths.length;

  process.stdout.write(`Prerendering ${pathTotal} path(s) (${puppeteerTotal} via Puppeteer, ${localeVariantPaths.length} via substitution${inc ? `, ${inc.state.skipped} skipped unchanged` : ''})...\n`);

  // Asset-wide fingerprint used as a cache-invalidator for OG snapshots:
  // changes to theme CSS, manifest config, or the root index.html mean every
  // route's visual chrome has changed, so the snapshot cache must drop.  Per-
  // route content hashes (in takeOgSnapshot) catch route-specific changes.
  // The cache lives at <root>/.mnfst-cache/og/ — survives the output-dir
  // rmSync that fires at the start of every prerender.
  const globalAssetSig = config.seo?.imageSnapshots
    ? computeGlobalAssetSignature(config.root)
    : '';
  const ogCacheDir = config.seo?.imageSnapshots
    ? join(config.root, '.mnfst-cache', 'og')
    : null;

  function pushDebug(row) {
    if (!config.debugPrerender) return;
    debugRows.push(row);
  }

  async function processPath(pathSeg, pathIndex, { onRawHtml, attempt, onLocaleDependentContent } = {}) {
    const is404 = pathSeg === NOT_FOUND_PATH;
    const pathname = is404 ? `/${NOT_FOUND_PATH}` : (pathSeg ? `/${pathSeg}` : '/');
    const displayPath = pathSeg === '' ? '/' : pathname;
    process.stdout.write(`  [ ${pathIndex + 1}/${puppeteerTotal} ] ${displayPath}\n`);
    const url = `${config.localUrl}${pathname}`;
    const fileSegments = is404 ? [] : pathToFileSegments(pathSeg ? `/${pathSeg}` : '/');
    const outDir = is404 ? config.output : join(config.output, ...fileSegments);
    const outFile = is404 ? join(config.output, '404.html') : join(outDir, 'index.html');
    const currentLocale =
      pathSeg && locales.length > 0
        ? locales.includes(pathSeg.split('/')[0])
          ? pathSeg.split('/')[0]
          : defaultLocale || 'en'
        : defaultLocale || 'en';

    // No recycle can run while the caller holds a gate slot, so `browser` is
    // live for the whole call.
    const page = await browser.newPage();
    if (attempt) attempt.cancel = () => page.close();
    // Incremental input capture: same-origin GETs map to disk files via the
    // static server's own resolution; anything un-fingerprintable marks the
    // route non-cacheable (it will always render).
    let capture = null;
    if (inc && !inc.state.disabled) {
      capture = {
        requested: new Map(), files: new Set(),
        externalPinned: new Set(), externalValidated: new Map(),
        awaiting: new Set(), pending: [], nonCacheable: false, reason: null, reasons: [],
      };
      const hooks = createCaptureHooks({
        capture,
        localOrigin: new URL(config.localUrl).origin,
        resolveRequest: (pathname) => resolveStaticRequestFile(rootResolved, pathname),
        isBlocked: blockMatcher,
      });
      page.on('request', (req) => hooks.request({ url: req.url(), method: req.method() }));
      page.on('requestfailed', (req) => hooks.requestFailed({ url: req.url() }));
      page.on('response', (res) => hooks.response({
        url: res.url(), status: res.status(), headers: res.headers(),
        requestHeaders: res.request().headers(),
        buffer: () => res.buffer(),
      }));
    }
    if (telemetryMatcher) {
      page.on('requestfailed', (req) => { if (telemetryMatcher(req.url())) telemetryBlockedCount++; });
    }
    try {
      if (runCache) {
        // Run cache via request interception.  Blocked URLs abort FIRST and are
        // never cached or served; same-origin and non-GET traffic passes
        // through untouched.  A served response is a real fulfilled response:
        // the page.on capture listeners above observe it like a network one.
        const pageLocalOrigin = new URL(config.localUrl).origin;
        const done = (p) => p.catch(() => { /* page/request gone */ });
        await page.setRequestInterception(true);
        // Returns nothing: Puppeteer runs request handlers one after another, so a returned promise (a request
        // waiting on another page's in-flight fetch) would hold back every later listener for that request.
        const handleRunCache = (req) => {
          try {
            const verdict = classifyRunCacheRequest({
              url: req.url(), method: req.method(),
              localOrigin: pageLocalOrigin, isBlocked: blockMatcher,
            });
            if (verdict === 'block') return done(req.abort('blockedbyclient'));
            if (verdict === 'bypass') return done(req.continue());
            const href = new URL(req.url()).href;
            const hit = runCache.get(href);
            // A refused fulfill leaves the request paused: fall back to the network.
            const serve = (entry) => { runCache.noteServed(href); return done(req.respond(entry).catch(() => req.continue())); };
            if (hit) return serve(hit);
            const flight = runCache.flight(href);
            if (flight) {
              return flight.promise.then((entry) => {
                if (entry) return serve(entry);
                return done(req.continue()); // first fetch failed: retry the network
              });
            }
            runCache.beginFlight(href);
            return done(req.continue());
          } catch { return done(req.continue()); }
        };
        page.on('request', (req) => { handleRunCache(req); });
        page.on('response', (res) => {
          try {
            if (res.request().method() !== 'GET') return;
            const u = new URL(res.url());
            if ((u.protocol !== 'http:' && u.protocol !== 'https:') || u.origin === pageLocalOrigin) return;
            const prior = runCache.peek(u.href);
            if (prior) return runCache.settleFlight(u.href, prior);
            const status = res.status();
            if (status < 200 || status >= 300) return runCache.settleFlight(u.href, null);
            const headers = runCacheReplayHeaders(res.headers());
            res.buffer()
              .then((body) => {
                const entry = { status, headers, body };
                runCache.settleFlight(u.href, runCache.set(u.href, entry) ? entry : null);
              })
              .catch(() => runCache.settleFlight(u.href, null));
          } catch { /* not a cacheable response */ }
        });
        page.on('requestfailed', (req) => {
          try { runCache.settleFlight(new URL(req.url()).href, null); } catch { /* unparseable */ }
        });
      } else if (cdpBlockedUrls.length > 0) {
        // CDP URL blocking (telemetry + render.blockRequests): requests abort at
        // the network layer; coexists with the page.on capture listeners above.
        const cdp = await page.createCDPSession();
        await cdp.send('Network.enable');
        await cdp.send('Network.setBlockedURLs', { urls: cdpBlockedUrls });
      }
      const { html: rawHtml, earlySnapshotUrl } = await renderRouteDom(page, {
        url, pathSeg, is404, currentLocale, locales, timeout, navTimeoutMs, displayPath,
        baseUrl: config.localUrl,
        liveUrl: config.liveUrl,
        pipelineTimeout: config.pipelineTimeout,
        waitAfterIdle: config.waitAfterIdle,
        settle: config.settle,
        settleState,
        seo: config.seo,
        renderedPaths: pathList.filter((p) => p !== NOT_FOUND_PATH),
        localeSubstitution: config.localeSubstitution,
        onLocaleDependentContent,
        ogSnapshot: (p, key) => takeOgSnapshot(p, config.output, key, globalAssetSig, ogCacheDir),
        onDebug: config.debugPrerender ? pushDebug : null,
        // Diagnostics: per-page stage timings (JSON lines) to this file.
        onTiming: process.env.MNFST_RENDER_TIMING
          ? (row) => appendFileSync(process.env.MNFST_RENDER_TIMING, JSON.stringify(row) + '\n')
          : null,
      });
      // Cache raw DOM snapshot for locale variant generation (before any Node.js transforms).
      if (typeof onRawHtml === 'function') onRawHtml(pathSeg, rawHtml);
      const { html, utilityBlocks: routeUtilityBlocks } = finalizeRouteHtml(rawHtml, {
        pathSeg, is404, currentLocale, locales, defaultLocale, routerBasePath, tailwindBuilt, bundleUtilities,
        originalScriptSrcs: buildOriginalScriptSrcSet(config.root),
        xData: { manifest, content: loadContentForPrerender(manifest, config.root, currentLocale) },
        lazyIcons: config.lazyIcons,
        localeRouteExclude: config.localeRouteExclude,
        liveUrl: config.liveUrl,
      });
      for (const b of routeUtilityBlocks) utilityBlocks.push(b);
      if (attempt?.abandoned) return; // a retry owns the output now
      mkdirSync(outDir, { recursive: true });
      writeFileSync(outFile, html, 'utf8');
      if (capture) {
        await Promise.allSettled(capture.pending); // drain in-flight body hashes
        settleCaptureAwaiting(capture);            // anything still pending → render
        const outputs = [relative(config.output, outFile).split(sep).join('/')];
        if (earlySnapshotUrl) outputs.push(String(earlySnapshotUrl).replace(/^\//, ''));
        // Node-side head/meta inputs the page never fetches.
        for (const rel of contentFilesForPrerender(manifest, currentLocale)) capture.files.add(rel);
        inc.recordRoute(pathSeg, {
          requested: capture.requested,
          files: capture.files,
          externalPinned: capture.externalPinned,
          externalValidated: capture.externalValidated,
          nonCacheable: capture.nonCacheable,
          reason: capture.reason,
          reasons: capture.reasons,
          outputs,
          utility: routeUtilityBlocks,
        });
      }
      pushDebug({
        path: displayPath,
        stage: 'wrote',
        outFile,
        htmlBytes: Buffer.byteLength(html, 'utf8'),
        hasXForTemplate: html.includes('template x-for') || html.includes('template[x-for]'),
      });
    } catch (err) {
      if (attempt?.abandoned) return;
      const message = err && err.message ? err.message : String(err);
      // The worker owns retries and reporting; a shared array can't be popped
      // safely while other workers push to it.
      if (attempt) { attempt.failure = { path: displayPath, message }; return; }
      failedPaths.push({ path: displayPath, message });
      process.stderr.write(`prerender: failed ${displayPath}: ${message}\n`);
    } finally {
      try { await page.close(); } catch (_) { /* page may be gone if browser died */ }
    }
  }

  // Phase 1: Puppeteer — render base paths, cache raw DOM for substitution
  async function renderPuppeteerPaths(paths) {
    const failures = await runRenderQueue({
      items: paths,
      concurrency,
      gate: recycleGate,
      pageTimeoutMs,
      maxRetries,
      labelOf: (seg) => (seg === '' ? '/' : (seg === NOT_FOUND_PATH ? '/__prerender_404__' : '/' + seg)),
      render: (pathSeg, i, attempt) => processPath(pathSeg, i, {
        attempt,
        onRawHtml: (seg, html) => {
          if (seg !== NOT_FOUND_PATH) baseHtmlCache.set(seg || '', html);
        },
        onLocaleDependentContent: promoteLocaleVariants,
      }),
      onRetry: (failure, attempt, immediate) => {
        process.stderr.write(
          `prerender: retrying ${failure.path} (${failure.message}) (attempt ${attempt + 1}/${maxRetries + 1})${immediate ? ' — immediate requeue' : ''}\n`
        );
      },
      onFail: (failure, count) => {
        if (count <= 10) process.stderr.write(`prerender: failed ${failure.path}: ${failure.message}\n`);
      },
    });
    failedPaths.push(...failures);
  }

  try {
    await renderPuppeteerPaths(puppeteerRenderPaths);
    // Any base page found to have per-locale runtime content during the pass
    // above gets its locale variants rendered here — real Puppeteer render
    // per locale instead of the (incorrect) text substitution.
    if (promotedPaths.length > 0) {
      const promotedToRender = inc ? await inc.partition(promotedPaths) : promotedPaths;
      incRendered += promotedToRender.length;
      if (promotedToRender.length > 0) {
        process.stdout.write(`prerender: rendering ${promotedToRender.length} promoted locale variant(s) via Puppeteer...\n`);
        await renderPuppeteerPaths(promotedToRender);
      }
    }
  } finally {
    await closeBrowser(browser);
  }

  // Phase 2: Node.js — generate locale variants via text substitution
  if (localeVariantPaths.length > 0) {
    process.stdout.write(`  Generating ${localeVariantPaths.length} locale variant(s) via text substitution...\n`);
    let substIndex = 0;
    for (const { pathSeg, basePathSeg, targetLocale } of localeVariantPaths) {
      substIndex++;
      const rawHtml = baseHtmlCache.get(basePathSeg);
      if (!rawHtml) {
        // Base path was expected to be Puppeteer-rendered but is absent — its render likely failed.
        failedPaths.push({ path: '/' + pathSeg, message: `base path "${basePathSeg || '/'}" missing from cache (did its Puppeteer render fail?)` });
        process.stderr.write(`prerender: skipped /${pathSeg} — base "${basePathSeg || '/'}" not in cache\n`);
        continue;
      }

      const displayPath = '/' + pathSeg;
      process.stdout.write(`  [subst ${substIndex}/${localeVariantPaths.length}] ${displayPath}\n`);

      try {
        const pairs = substitutionMaps.get(targetLocale) || [];
        const { html, utilityBlocks: pageBlocks } = generateLocaleVariantHtml({
          rawHtml, pathSeg, targetLocale, locales, defaultLocale,
          config, manifest, routerBasePath, tailwindBuilt, bundleUtilities,
          substitutionPairs: pairs,
        });
        for (const b of pageBlocks) utilityBlocks.push(b);

        const fileSegments = pathToFileSegments(pathSeg ? '/' + pathSeg : '/');
        const outDir = join(config.output, ...fileSegments);
        mkdirSync(outDir, { recursive: true });
        writeFileSync(join(outDir, 'index.html'), ensureDoctype(html), 'utf8');
      } catch (err) {
        failedPaths.push({ path: displayPath, message: err?.message ?? String(err) });
        process.stderr.write(`prerender: substitution failed ${displayPath}: ${failedPaths[failedPaths.length - 1].message}\n`);
      }
    }
  }

  if (failedPaths.length > 0) {
    const sample = failedPaths.slice(0, 5).map((f) => `${f.path}: ${f.message}`).join(' | ');
    throw new Error(`prerender failed for ${failedPaths.length}/${pathTotal} paths. Sample: ${sample}`);
  }

  if (inc) {
    if (!inc.state.skipEnabled) {
      process.stdout.write(`prerender: rendered ${incRendered} (ledger refreshed, skipping off)\n`);
    } else {
      const why = Object.entries(inc.state.reasons).sort((a, b) => b[1] - a[1]).map(([r, c]) => `${c} ${r}`);
      process.stdout.write(`prerender: skipped ${inc.state.skipped} unchanged, rendered ${incRendered}${why.length ? ` (${why.join(', ')})` : ''}\n`);
    }
    // Every distinct non-cacheable cause across the run, host+path visible:
    // what to block or fix, found in ONE render instead of serially.
    const causes = new Map();
    for (const cap of inc.captures.values()) {
      if (!cap.nonCacheable) continue;
      const list = Array.isArray(cap.reasons) && cap.reasons.length ? cap.reasons : [cap.reason];
      for (const r of list) {
        if (!r) continue;
        const key = normalizeNonCacheableCause(r);
        causes.set(key, (causes.get(key) || 0) + 1);
      }
    }
    if (causes.size > 0) {
      const rows = [...causes.entries()].sort((a, b) => b[1] - a[1]);
      process.stdout.write('prerender: non-cacheable causes —\n');
      for (const [cause, n] of rows.slice(0, 10)) process.stdout.write(`  ${n}× ${cause}\n`);
      if (rows.length > 10) process.stdout.write(`  … +${rows.length - 10} more cause(s)\n`);
    }
  }
  if (runCache && runCache.stats.served > 0) {
    process.stdout.write(`prerender: run cache served ${runCache.stats.served} cross-origin requests (${runCache.stats.servedUrls.size} unique)\n`);
  }
  if (telemetryBlockedCount > 0) {
    process.stdout.write(`prerender: blocked ${telemetryBlockedCount} telemetry requests (render.blockTelemetry: false to allow)\n`);
  }

  if (config.debugPrerender) {
    const reportPath = join(outputResolved, 'prerender.debug.json');
    writeFileSync(reportPath, JSON.stringify({
      generatedAt: new Date().toISOString(),
      totalPaths: pathTotal,
      failedPaths,
      rows: debugRows,
    }, null, 2), 'utf8');
    process.stdout.write(`prerender: debug report ${reportPath}\n`);
  }

  if (bundleUtilities) {
    const mergeStats = {};
    const utilMerged = mergeUtilityCssBlocks(utilityBlocks, mergeStats);
    if (mergeStats.conflicts) {
      process.stderr.write(`prerender: ${mergeStats.conflicts} utility rule pair${mergeStats.conflicts === 1 ? '' : 's'} could not keep every page's order; kept the order most pages use\n`);
    }
    if (mergeStats.truncated) {
      process.stderr.write(`prerender: dropped ${mergeStats.truncated} unclosed utility rule${mergeStats.truncated === 1 ? '' : 's'}\n`);
    }
    if (utilMerged.trim()) {
      // Append to prerender.tailwind.css when it exists — one render-blocking
      // stylesheet instead of two, same cascade order (utilities last). The
      // separate file remains only for projects without a Tailwind build.
      const twPath = join(outputResolved, 'prerender.tailwind.css');
      if (existsSync(twPath)) {
        appendFileSync(twPath, `\n/* Manifest custom utilities */\n${utilMerged}\n`, 'utf8');
        process.stdout.write('prerender: merged custom utilities into prerender.tailwind.css\n');
      } else {
        writeFileSync(join(outputResolved, 'prerender.utilities.css'), `${utilMerged}\n`, 'utf8');
        process.stdout.write('prerender: wrote prerender.utilities.css (Manifest custom utilities)\n');
        postProcessInjectStylesheetLink(outputResolved, 'prerender.utilities.css', routerBasePath || '', 'data-mnfst-utilities');
      }
    }
  }

  writeSeoFiles(
    config.output,
    pathList.filter((p) => p !== NOT_FOUND_PATH),
    config.liveUrl,
    locales,
    defaultLocale,
    {
      rootDir: config.root,
      manifest: config.manifest,
      siteName: config.seo?.siteName,
      siteDescription: config.seo?.siteDescription,
    }
  );
  writeOutputProtectionFiles(config.output);
  validatePrerenderedOutput(config.output, pathList.filter((p) => p !== NOT_FOUND_PATH));

  if (config.redirects.length > 0) {
    const lines = config.redirects.map((r) => {
      if (typeof r === 'string') return r;
      const from = r.from ?? r.fromPath ?? '';
      const to = r.to ?? r.toPath ?? r.redirect ?? '';
      const status = r.status ?? r.force ?? 301;
      return `${from} ${to} ${status}`;
    });
    writeFileSync(join(config.output, '_redirects'), lines.join('\n'), 'utf8');
  }

  // Atomic swap: replace the previous output with the freshly built staging dir.
  // rename() is atomic on the same filesystem (staging is a sibling of output),
  // so a consumer never sees a partially written output directory.
  if (config.lock && !config.lock.held()) {
    throw new Error(`output lock ${config.lock.path} was taken over by another render; not replacing ${finalOutput}`);
  }
  // Past this point staging may be the only build left, so a failure keeps it.
  config.stagingOutput = null;
  swapIntoPlace(stagingOutput, finalOutput);
  config.output = finalOutput;

  gcOgCache(ogCacheDir, pathList);

  // Ledger only after the swap — a run that failed anywhere above never
  // records anything, so the next run re-renders whatever is uncertain.
  if (inc) {
    try {
      await inc.writeLedger(finalOutput);
    } catch (err) {
      process.stderr.write(`prerender: incremental ledger not written (${err?.message || err})\n`);
    }
  }
}

// Auto-run main() when this file is the direct entry point (node manifest.render.mjs)
// but NOT when imported by the bin wrapper or test harness.  The bin wrapper
// calls main() explicitly; test harnesses only need the exported helpers.
const _isDirectEntry = (() => {
  try {
    const arg1 = process.argv[1];
    if (!arg1) return false;
    const invoked = String(new URL('file://' + resolve(arg1)));
    return invoked === import.meta.url;
  } catch { return false; }
})();

if (_isDirectEntry) {
  main().catch((err) => {
    if (err?.expected) console.error(err.message);
    else console.error('prerender:', err);
    process.exit(1);
  });
}

// Exports for the CLI bin script and for unit testing.
export {
  indexHtmlUsesTailwind,
  stripTailwindPreflightConflicts,
  TAILWIND_CUSTOM_VARIANTS,
  TAILWIND_DARK_VARIANT,
  authorTailwindCss,
  buildTailwindCliInput,
  runTailwindCliForPrerender,
  readGlobalModuleRoots,
  resolveDependency,
  importProjectOnly,
  importFromProject,
  missingBrowserMessage,
  tailwindMissingMessage,
  projectDeclaresTailwind,
  tailwindHardFailMessage,
  tailwindCliFailMessage,
  tailwindCliFailCause,
  isTailwindCompileError,
  removeStagingOutput,
  swapIntoPlace,
  locateTailwind,
  tailwindCliCommand,
  TAILWIND_CLI_VERSION,
  main,
  discoverRoutes,
  groupLlmsSections,
  acquireOutputLock,
  outputLockPath,
  copyProjectIntoDist,
  markPrerenderedManifestComponents,
  normalizeLocaleRouteExclude,
  isLocaleRouteExcluded,
  expandLocaleRoutePaths,
  prefixLocaleInternalLinks,
  routeMatchesGlob,
  isLocaleSubstitutionExcludedPath,
  loadAllLocaleContentData,
  buildSubstitutionPairs,
  LEDGER_SCHEMA_VERSION,
  INCREMENTAL_MAX_AGE_MS,
  gcOgCache,
  ogFileSeg,
  resolveWaitAfterIdle,
  takeOgSnapshot,
  stableStringify,
  computeRouteSignature,
  evaluateRouteSkip,
  loadRouteLedger,
  resolveStaticRequestFile,
  createExternalRevalidator,
  refreshCarriedEntry,
  contentFilesForPrerender,
  isSafeRelPath,
  settleCaptureAwaiting,
  EXTERNAL_BODY_HASH_LIMIT,
  resolveIncrementalPolicy,
  classifyExternalResponse,
  createCaptureHooks,
  compileBlockMatcher,
  TELEMETRY_BLOCK_PATTERNS,
  createRunCache,
  classifyRunCacheRequest,
  runCacheReplayHeaders,
  deriveNavTimeoutMs,
  flagNonCacheable,
  normalizeNonCacheableCause,
  NONCACHEABLE_REASONS_CAP,
};
