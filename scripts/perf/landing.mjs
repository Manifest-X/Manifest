#!/usr/bin/env node
// P6 landing harness (PERF-PRIMITIVES-DESIGN.md §5): mutation volume and
// blocked time while N pages land into a `$x` source, then while realtime-
// shaped upserts hit it, then across a cache-miss reload of that source
// (P5, §11.1: identity kept, one request for N concurrent loads). Drives
// /perf?source=x (see perf-demo.html) and prints one JSON line per scenario.
// Companion to probe.mjs; same §2 metrics. `--params '...&reload=legacy'`
// measures the pre-P5 reload shape for a before/after.
// --closed-menus: prewarmed, closed menus list the newest rows of the landing
// source (P8, §16); --suspend off|on|both flips ManifestDeferConfig.suspend
// and adds a menu-open scenario. --hover-ms N rests the pointer on the trigger
// N ms before the click (the realistic mouse path; P8.1b resumes on hover).
// --menu-first opens the menu before the reload scenario (its relayout slows the next open in either mode).
// --open mouse|touch|script picks the open input (touch tap, or el.click() from script; P8.1c).
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, resolve as resolvePath } from 'node:path';

const REPO_ROOT = resolvePath(dirname(fileURLToPath(import.meta.url)), '../..');

function parseArgs(argv) {
  const out = { samples: 3, upsertWindowMs: 2000, params: 'pages=10&pageSize=100&cadenceMs=80&upsertEveryMs=200' };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--url') out.url = argv[++i];
    else if (a === '--closed-menus') out.closedMenus = true;
    else if (a === '--rows') out.rows = parseInt(argv[++i], 10) || 100;
    else if (a === '--menus') out.menus = parseInt(argv[++i], 10) || 48;
    else if (a === '--suspend') out.suspend = argv[++i];
    else if (a === '--prewarm-cap') out.prewarmCap = parseInt(argv[++i], 10) || undefined;
    else if (a === '--params') out.params = argv[++i];
    else if (a === '--samples') out.samples = parseInt(argv[++i], 10) || 3;
    else if (a === '--upsert-window') out.upsertWindowMs = parseInt(argv[++i], 10) || 2000;
    else if (a === '--headed') out.headed = true;
    else if (a === '--verbose') out.verbose = true;
    else if (a === '--menu-first') out.menuFirst = true;
    else if (a === '--hover-ms') out.hoverMs = parseInt(argv[++i], 10) || 0;
    else if (a === '--open') out.open = argv[++i];
  }
  if (out.closedMenus) out.params += `&menus=${out.menus || 48}&rows=${out.rows || 100}&menuSource=x&landAfter=warm`;
  if (!out.suspend && out.closedMenus) out.suspend = 'both';
  return out;
}

function median(nums) {
  const s = nums.filter((n) => n != null).slice().sort((a, b) => a - b);
  if (!s.length) return null;
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

function ensureDevServer() {
  return new Promise((resolve, reject) => {
    const child = spawn('node', ['packages/run/serve.mjs', 'src', '--no-open', '--no-idle-shutdown'], {
      cwd: REPO_ROOT, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, CI: 'true' }
    });
    let settled = false;
    const onData = (buf) => {
      const text = buf.toString();
      const m = text.match(/https?:\/\/localhost:(\d+)/);
      if (m && !settled) {
        settled = true;
        resolve({ url: `http://localhost:${m[1]}`, child, ownedByUs: !/already running/i.test(text) });
      }
    };
    child.stdout.on('data', onData);
    child.stderr.on('data', onData);
    child.on('error', reject);
    setTimeout(() => { if (!settled) reject(new Error('Timed out waiting for dev server to start (15s)')); }, 15000);
  });
}

// Body-wide MutationObserver + longtask observer from navigation; snapshots
// taken when #perf-status reports the first page, every page, and ready.
function installProbeSource() {
  return `(() => {
    const s = { mutations: 0, lastMutationTime: 0, longtasks: [], marks: {} };
    window.__landingProbe = s;
    // quietMs of MutationObserver quiescence = settle (§2); resolves the window end
    s.waitSettle = (quietMs, hardTimeoutMs) => new Promise((resolve) => {
      const startedAt = performance.now();
      const check = () => {
        const now = performance.now();
        if (s.lastMutationTime && now - s.lastMutationTime >= quietMs) return resolve(s.lastMutationTime);
        if (now - startedAt >= hardTimeoutMs) return resolve(s.lastMutationTime || now);
        setTimeout(check, 30);
      };
      setTimeout(check, 30);
    });
    try {
      new PerformanceObserver((list) => {
        for (const e of list.getEntries()) s.longtasks.push({ start: e.startTime, dur: e.duration });
      }).observe({ type: 'longtask', buffered: true });
    } catch (e) {}
    const snap = () => ({ t: performance.now(), mutations: s.mutations });
    s.snap = snap;
    // menu-open: input timestamp → first rAF after the popover opens (resume runs before it); toggle = main-thread part
    s.armMenuOpen = (sel) => {
      const menu = document.querySelector(sel);
      s.menuOpen = new Promise((resolve) => {
        let t0 = null;
        document.addEventListener('pointerdown', (e) => { t0 = e.timeStamp; }, { capture: true, once: true });
        s.scriptOpen = (trigger) => { t0 = performance.now(); document.querySelector(trigger).click(); };
        menu.addEventListener('toggle', (e) => {
          if (e.newState !== 'open') return;
          const toggled = performance.now();
          requestAnimationFrame(() => {
            const lis = menu.querySelectorAll('li');
            let shownAtPaint = 0;
            for (const li of lis) if (li.getClientRects().length && li.textContent.trim()) shownAtPaint++;
            resolve({ t0, toggled, paint: performance.now(), rowsAtPaint: lis.length, shownAtPaint });
          });
        }, { once: true });
      });
      return snap();
    };
    const attach = () => {
      if (!document.body) { setTimeout(attach, 0); return; }
      new MutationObserver((records) => { s.mutations += records.length; s.lastMutationTime = performance.now(); })
        .observe(document.body, { childList: true, subtree: true, attributes: true });
      const watchStatus = () => {
        const el = document.getElementById('perf-status');
        if (!el) { setTimeout(watchStatus, 10); return; }
        new MutationObserver(() => {
          const landed = el.getAttribute('data-landed-pages');
          if (landed === '1' && !s.marks.firstPage) s.marks.firstPage = snap();
          if (el.getAttribute('data-ready') === 'true' && !s.marks.ready) s.marks.ready = snap();
        }).observe(el, { attributes: true });
      };
      watchStatus();
    };
    attach();
  })();`;
}

function blockedBetween(longtasks, from, to) {
  const inWin = longtasks.filter((t) => t.start >= from && t.start <= to);
  return {
    blockedMs: inWin.reduce((a, t) => a + t.dur, 0),
    longestTaskMs: inWin.reduce((a, t) => Math.max(a, t.dur), 0)
  };
}

async function sample(page, url, upsertWindowMs, menuOpen, hoverMs, menuFirst, openWith) {
  await page.goto(url, { waitUntil: 'load', timeout: 30000 });
  await page.waitForFunction(
    () => window.__landingProbe?.marks?.ready != null, { timeout: 60000 }
  );
  const defer = await page.evaluate(() => window.ManifestDefer?.stats?.() || null);
  await new Promise((r) => setTimeout(r, upsertWindowMs));
  const raw = await page.evaluate(() => {
    const s = window.__landingProbe;
    const end = s.snap();
    const status = document.getElementById('perf-status');
    return { marks: s.marks, end, longtasks: s.longtasks, upserts: Number(status?.getAttribute('data-upserts') || 0), source: status?.getAttribute('data-source') || 'local' };
  });
  const { firstPage, ready } = raw.marks;
  const landing = blockedBetween(raw.longtasks, firstPage.t, ready.t);
  const upserts = blockedBetween(raw.longtasks, ready.t, raw.end.t);
  const out = {
    source: raw.source,
    landing: { mutations: ready.mutations - firstPage.mutations, ...landing, wallMs: ready.t - firstPage.t },
    upserts: { mutations: raw.end.mutations - ready.mutations, ...upserts, count: raw.upserts }
  };
  if (menuOpen && menuFirst) out.menuOpen = await sampleMenuOpen(page, hoverMs, openWith);
  if (await page.$('#perf-reload')) out.reload = await sampleReload(page);
  out.defer = defer;
  if (menuOpen && !menuFirst) out.menuOpen = await sampleMenuOpen(page, hoverMs, openWith);
  out.perLanding = Number(await page.evaluate(() => document.getElementById('perf-status')?.getAttribute('data-pages') || 1)) - 1;
  return out;
}

// Opens #perf-open-menu (menu 0) with upserts paused; window = pointerdown → settle.
// With hoverMs the pointer rests on the trigger first; hover = longtasks in that rest.
async function sampleMenuOpen(page, hoverMs, openWith) {
  await page.evaluate(() => { window.__perfPause.upserts = true; });
  await page.mouse.move(0, 0);
  await page.evaluate(() => window.__landingProbe.waitSettle(300, 5000));
  const start = await page.evaluate(() => window.__landingProbe.armMenuOpen('#perf-menu-0'));
  let hover = null;
  if (hoverMs) {
    await page.hover('#perf-open-menu');
    await new Promise((r) => setTimeout(r, hoverMs));
    const mid = await page.evaluate(() => ({ t: performance.now(), longtasks: window.__landingProbe.longtasks }));
    hover = blockedBetween(mid.longtasks, start.t, mid.t);
    hover.suspendedAtClick = await page.evaluate(() => !!window.ManifestDefer?.isSuspended?.(document.querySelector('#perf-menu-0')));
  }
  if (openWith === 'touch') {
    const box = await (await page.$('#perf-open-menu')).boundingBox();
    await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
  } else if (openWith === 'script') await page.evaluate(() => window.__landingProbe.scriptOpen('#perf-open-menu'));
  else await page.click('#perf-open-menu');
  const open = await page.evaluate(() => window.__landingProbe.menuOpen);
  const settleEnd = await page.evaluate(() => window.__landingProbe.waitSettle(300, 5000));
  const raw = await page.evaluate(() => ({ end: window.__landingProbe.snap(), longtasks: window.__landingProbe.longtasks, rows: document.querySelectorAll('#perf-menu-0 li').length }));
  return {
    openMs: open.paint - open.t0, toggleMs: open.toggled - open.t0, rowsAtPaint: open.rowsAtPaint, shownAtPaint: open.shownAtPaint, rows: raw.rows, settleMs: settleEnd - open.t0,
    mutations: raw.end.mutations - start.mutations, ...blockedBetween(raw.longtasks, open.t0, settleEnd),
    hoverBlockedMs: hover ? hover.blockedMs : null, suspendedAtClick: hover ? hover.suspendedAtClick : null
  };
}

// Cache-miss reload of the `feed` source (3 concurrent loadDataSource calls):
// window = click → settle; identity/requests read back from #perf-status
async function sampleReload(page) {
  const seq = await page.evaluate(() => Number(document.getElementById('perf-status')?.getAttribute('data-reload-seq') || 0));
  const start = await page.evaluate(() => window.__landingProbe.snap());
  await page.click('#perf-reload');
  await page.waitForFunction((prev) => {
    const el = document.getElementById('perf-status');
    return Number(el?.getAttribute('data-reload-seq')) > prev && el?.getAttribute('data-reload-done') === 'true';
  }, { timeout: 30000 }, seq);
  const settleEnd = await page.evaluate(() => window.__landingProbe.waitSettle(500, 10000));
  const raw = await page.evaluate(() => {
    const s = window.__landingProbe;
    const el = document.getElementById('perf-status');
    return {
      end: s.snap(), longtasks: s.longtasks,
      shape: el?.getAttribute('data-reload-shape'), identity: el?.getAttribute('data-reload-identity'),
      array: el?.getAttribute('data-reload-array'), requests: Number(el?.getAttribute('data-reload-requests') || 0)
    };
  });
  const win = blockedBetween(raw.longtasks, start.t, settleEnd);
  return {
    shape: raw.shape, identity: raw.identity, array: raw.array, requests: raw.requests,
    mutations: raw.end.mutations - start.mutations, ...win, wallMs: settleEnd - start.t
  };
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  let puppeteer;
  try { ({ default: puppeteer } = await import('puppeteer')); }
  catch (e) { console.error('[perf] puppeteer is not installed/resolvable:', e.message); process.exit(1); }

  let serverHandle = null;
  let baseUrl;
  if (args.url) baseUrl = args.url;
  else {
    serverHandle = await ensureDevServer();
    baseUrl = `${serverHandle.url}/perf`;
  }
  const url = `${baseUrl}${baseUrl.includes('?') ? '&' : '?'}source=x&${args.params}`;

  const modes = args.suspend === 'both' ? ['off', 'on'] : args.suspend ? [args.suspend] : [null];
  // headless shell: new-headless Chrome can stop rAF (and raf polling) when no display is awake
  const browser = await puppeteer.launch({ headless: args.headed ? false : 'shell' });
  try {
    for (const mode of modes) await runMode(browser, url, args, mode);
  } finally {
    await browser.close();
    if (serverHandle?.ownedByUs) serverHandle.child.kill();
  }
}

// One page per suspend mode: the flag is read when each container opens or closes
async function runMode(browser, url, args, mode) {
  const page = await browser.newPage();
  const cfg = {};
  if (mode) cfg.suspend = mode === 'on';
  if (args.prewarmCap) cfg.prewarmCap = args.prewarmCap;
  await page.evaluateOnNewDocument(`window.ManifestDeferConfig = Object.assign(window.ManifestDeferConfig || {}, ${JSON.stringify(cfg)});`);
  await page.evaluateOnNewDocument(installProbeSource());
  const samples = [];
  for (let i = 0; i < args.samples; i++) samples.push(await sample(page, url, args.upsertWindowMs, args.closedMenus, args.hoverMs, args.menuFirst, args.open));
  const tag = mode ? { suspend: mode } : {};
  for (const scenario of ['landing', 'upserts', 'reload', 'menuOpen']) {
    if (!samples.every((s) => s[scenario])) continue;
    const pick = (k) => median(samples.map((s) => s[scenario][k]));
    const name = scenario === 'menuOpen' ? 'menu-open' : `x-${scenario}`;
    const out = { scenario: name, ...tag, mutations: pick('mutations'), blockedMs: pick('blockedMs'), longestTaskMs: pick('longestTaskMs') };
    if (scenario === 'landing') {
      const n = samples[0].perLanding || 1;
      Object.assign(out, { wallMs: pick('wallMs'), landings: n, perLanding: { mutations: out.mutations / n, blockedMs: out.blockedMs / n } });
      if (args.closedMenus) {
        const d = samples[samples.length - 1].defer;
        out.defer = d && { warm: d.warm, suspended: d.suspended, pending: d.pending, cap: d.cap };
      }
    } else if (scenario === 'upserts') out.upserts = pick('count');
    else if (scenario === 'reload') {
      const last = samples[samples.length - 1].reload;
      Object.assign(out, { shape: last.shape, identity: last.identity, array: last.array, requests: pick('requests'), wallMs: pick('wallMs') });
    } else {
      const all = samples.map((s) => s[scenario]);
      const open = all.map((m) => m.openMs).sort((a, b) => a - b);
      const long = all.map((m) => m.longestTaskMs);
      const tog = all.map((m) => m.toggleMs).sort((a, b) => a - b);
      Object.assign(out, { toggleMs: pick('toggleMs'), toggleP90Ms: tog[Math.min(tog.length - 1, Math.ceil(tog.length * 0.9) - 1)], openMs: pick('openMs'), openP90Ms: open[Math.min(open.length - 1, Math.ceil(open.length * 0.9) - 1)], openAllMs: open.map((n) => Math.round(n)), longTasksMs: long, rowsAtPaint: pick('rowsAtPaint'), shownAtPaint: pick('shownAtPaint'), rows: pick('rows'), open: args.open || 'mouse' });
      if (args.hoverMs) Object.assign(out, { hoverMs: args.hoverMs, hoverBlockedMs: pick('hoverBlockedMs'), suspendedAtClick: all.filter((m) => m.suspendedAtClick).length });
      if (args.verbose) out.samples = all;
    }
    console.log(JSON.stringify(out));
  }
  await page.close();
}

main().catch((e) => { console.error('[perf] fatal:', e); process.exit(1); });
