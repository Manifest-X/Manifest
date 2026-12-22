#!/usr/bin/env node
/**
 * Flip check: which roster sites float on the framework, and does a candidate build change how they render?
 *
 *   node scripts/flip-sweep.mjs classify <roster.json> [--json]
 *   node scripts/flip-sweep.mjs sweep [<roster.json>] --base <version|libDir> --candidate <version|libDir>
 *       [--only name,name] [--url <url>]... [--pages 6] [--widths 1280,768,390] [--no-dark]
 *       [--no-static] [--control] [--no-noise] [--detail 12] [--out <dir>]
 *
 * Roster: JSON array of { name, url, stagingUrl? } (keep real rosters out of this repo).
 * sweep loads each floating page in Chromium with every floating mnfst@<tag>/lib/* request
 * served from the base or candidate build, animations/transitions/scroll timelines frozen,
 * and compares computed styles (elements, ::before/::after, and every class set seen on the
 * page rendered off-screen). Base loads twice and diffs are confirmed by a second candidate load;
 * anything that does not repeat is counted as noise.
 * --control injects a known change into the candidate, so each site must report diffs.
 * --no-static blocks prebuilt utility sheets so the runtime compiler does the work.
 * Results stream to <out>/<site>.ndjson, one line per page and viewport.
 */
import { execFileSync } from 'node:child_process';
import { createWriteStream, existsSync, mkdirSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// Classify

const CDN_HOSTS = ['cdn.manifestx.dev', 'cdn.jsdelivr.net', 'unpkg.com'];
const EXACT = /^\d+\.\d+\.\d+(?:-[\w.]+)?$/;
export const isFloating = v => !EXACT.test(v);

const attrsOf = tag => {
  const out = {};
  for (const m of tag.matchAll(/([\w:-]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g)) out[m[1].toLowerCase()] = m[2] ?? m[3] ?? m[4] ?? '';
  return out;
};

// mnfst@<tag>/<path> on any host
const REF = /(?:https?:)?\/\/([\w.-]+)\/(?:npm\/)?mnfst@([^/"'\s]+)\/([^"'\s?#)]+)/g;
export const refsOf = html => [...html.matchAll(REF)].map(m => ({ host: m[1], version: m[2], path: m[3] }));

const shortHost = h => (h === 'cdn.jsdelivr.net' ? 'jsdelivr' : h === 'unpkg.com' ? 'unpkg' : h === 'cdn.manifestx.dev' ? 'manifestx' : h);

function classifyLoader(tag) {
  const src = tag.src.startsWith('//') ? 'https:' + tag.src : tag.src;
  const [ref] = refsOf(`"${src}"`);
  const loader = ref ? { host: ref.host, version: ref.version, dist: ref.path.startsWith('dist/') }
    : /^https?:/i.test(src) ? { ext: src, version: 'unversioned' } : { self: src };
  const base = tag['data-module-base'] ?? tag['data-plugin-base'];
  const di = 'data-integrity' in tag ? tag['data-integrity'].trim().toLowerCase() : null;
  const integrityOn = di != null ? !/^(off|false)$/.test(di) : !!tag.integrity;
  let modules;
  if (base) modules = { self: base };
  else if (tag['data-version']) modules = { version: tag['data-version'] };
  else if (integrityOn) modules = { version: loader.self ? 'loader' : loader.version };
  else modules = { version: 'latest', implicit: true };
  const notes = [];
  if (loader.ext) notes.push(`external unversioned loader ${loader.ext}`);
  if (loader.self && modules.version && isFloating(modules.version) && modules.version !== 'loader') notes.push('self-hosted loader, modules from CDN');
  if (modules.implicit && loader.version && !isFloating(loader.version)) notes.push('pinned loader without data-version: modules float');
  if ('data-cdn' in tag) notes.push(`custom data-cdn ${tag['data-cdn']}`);
  const floats = [loader.version, modules.version].filter(v => v && v !== 'loader' && isFloating(v));
  return { loader, modules, notes, floats: loader.dist ? [] : floats };
}

export function classifyHtml(html) {
  html = html.replace(/<!--[\s\S]*?-->/g, '');
  const tags = [...html.matchAll(/<script\b[^>]*>/gi)].map(m => attrsOf(m[0].slice(7, -1)));
  const loaders = tags.filter(a => /(^|\/)manifest(\.min)?\.js(\?|$)/.test(a.src || '')).map(classifyLoader);
  const refs = refsOf(html);
  const notes = loaders.flatMap(l => l.notes);
  if (loaders.length > 1) notes.push(`${loaders.length} loader tags`);

  const libRefs = refs.filter(r => r.path.startsWith('lib/'));
  const distRefs = refs.filter(r => r.path.startsWith('dist/'));
  const floating = [...new Set([...libRefs.filter(r => isFloating(r.version)).map(r => r.version), ...loaders.flatMap(l => l.floats)])];
  const pins = [...new Set(refs.filter(r => !isFloating(r.version)).map(r => r.version))];

  let status;
  if (!loaders.length && !refs.length) status = 'none';
  else if (floating.length) status = 'latest';
  else if (loaders.some(l => l.loader.dist)) status = 'frozen';
  else if (loaders.length && loaders.every(l => l.loader.self) && !refs.length) status = 'self-hosted';
  else status = 'pinned';

  if (distRefs.length) notes.push(`removed path ${[...new Set(distRefs.map(r => `mnfst@${r.version}/dist/`))].join(', ')}`);
  if (pins.length > 1) notes.push(`mixed pins ${pins.join(', ')}`);

  const ls = ({ loader: l }) => l.self || l.ext || `${shortHost(l.host)}@${l.version}${l.dist ? '/dist' : ''}`;
  const ms = ({ modules: m }) => m.self ? `base ${m.self}` : `@${m.version}${m.implicit ? ' (default)' : ''}`;
  const css = [...new Set(refs.filter(r => /\.css$/.test(r.path)).map(r => `@${r.version}`))].join(',') || '-';
  return { status, loader: loaders.map(ls).join(', ') || '-', modules: loaders.map(ms).join(', ') || '-', css, floating, notes };
}

const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131 Safari/537.36 mnfst-flip-sweep';

export async function classifyUrl(url) {
  try {
    const res = await fetch(url, { headers: { 'user-agent': UA }, redirect: 'follow', signal: AbortSignal.timeout(20000) });
    const html = await res.text();
    if (!res.ok) return { url, status: 'error', http: res.status, notes: [`HTTP ${res.status}`] };
    return { url, final: res.url, http: res.status, ...classifyHtml(html) };
  } catch (e) {
    return { url, status: 'error', notes: [String(e.cause?.code || e.message)] };
  }
}

export const rosterTargets = roster => roster.flatMap(p => [
  { name: p.name, env: 'prod', url: p.url },
  ...(p.stagingUrl ? [{ name: p.name, env: 'staging', url: p.stagingUrl }] : []),
]).filter(t => t.url);

async function classifyRoster(roster) {
  const targets = rosterTargets(roster);
  const results = [];
  for (let i = 0; i < targets.length; i += 6) results.push(...await Promise.all(targets.slice(i, i + 6).map(async t => ({ ...t, ...await classifyUrl(t.url) }))));
  return results;
}

export function table(rows) {
  const cols = ['name', 'env', 'status', 'loader', 'modules', 'css', 'url', 'notes'];
  const cells = rows.map(r => cols.map(c => (c === 'notes' ? (r.notes || []).join('; ') : String(r[c] ?? '-'))));
  const w = cols.map((c, i) => Math.max(c.length, ...cells.map(r => r[i].length)));
  const line = r => r.map((v, i) => (i === r.length - 1 ? v : v.padEnd(w[i]))).join('  ').trimEnd();
  return [line(cols), line(w.map(n => '-'.repeat(n))), ...cells.map(line)].join('\n');
}

// Sweep

const TYPES = { '.js': 'application/javascript', '.mjs': 'application/javascript', '.css': 'text/css', '.json': 'application/json', '.map': 'application/json' };
// Control markers: CSS injection sets body outline-offset, loader JS injection sets body scroll-margin-top
const CONTROL_CSS = '\nbody{outline-offset:1.25px!important}\n';
const CONTROL_JS = `\n;(()=>{const s=document.createElement('style');s.textContent='body{scroll-margin-top:1.25px!important}';(document.head||document.documentElement).append(s)})();\n`;
const LOADER_FILE = /(^|\/)manifest(\.min)?\.js$/;

export function routeMatch(url) {
  let u;
  try { u = new URL(url); } catch { return null; }
  if (!CDN_HOSTS.includes(u.hostname)) return null;
  const m = u.pathname.match(/^\/(?:npm\/)?mnfst@([^/]+)\/lib\/(.+)$/);
  if (!m) return null;
  try { return isFloating(decodeURIComponent(m[1])) ? decodeURIComponent(m[2]) : null; } catch { return null; }
}

function resolveBuild(spec) {
  const p = resolve(spec);
  if (existsSync(p) && statSync(p).isDirectory()) return existsSync(join(p, 'lib')) ? join(p, 'lib') : p;
  if (!EXACT.test(spec)) throw new Error(`--base/--candidate: "${spec}" is neither a directory nor an exact version`);
  const dir = join(tmpdir(), 'mnfst-flip-sweep', spec);
  const lib = join(dir, 'package', 'lib');
  if (!existsSync(lib)) {
    mkdirSync(dir, { recursive: true });
    execFileSync('npm', ['pack', `mnfst@${spec}`, '--pack-destination', dir, '--silent'], { stdio: ['ignore', 'ignore', 'inherit'] });
    const tgz = readdirSync(dir).find(f => f.endsWith('.tgz'));
    execFileSync('tar', ['xzf', join(dir, tgz), '-C', dir]);
  }
  return lib;
}

// Runs in the page
function COLLECT(detailKeys) {
  const SKIP = /^(transition|animation|will-change|caret|view-transition|scroll-timeline|view-timeline|timeline-scope)/;
  const freeze = document.getElementById('__flip_freeze') || document.head.appendChild(Object.assign(document.createElement('style'), {
    id: '__flip_freeze',
    textContent: '*,*::before,*::after{animation:none!important;transition:none!important;scroll-behavior:auto!important;caret-color:transparent!important}',
  }));
  void freeze;
  for (const a of document.getAnimations()) { try { a.cancel(); } catch {} }
  window.scrollTo(0, 0);
  const box = document.getElementById('__flip');
  const styleStr = (el, pseudo) => {
    const cs = getComputedStyle(el, pseudo);
    if (pseudo && (cs.content === 'none' || cs.content === 'normal')) return '';
    const out = [];
    for (let i = 0; i < cs.length; i++) { const p = cs[i]; if (!p.startsWith('--') && !SKIP.test(p)) out.push(p + '\u0002' + cs.getPropertyValue(p)); }
    return out.sort().join('\u0001');
  };
  const keyOf = el => {
    const parts = [];
    for (; el && el !== document.documentElement; el = el.parentElement) {
      let i = 1;
      for (let s = el; (s = s.previousElementSibling);) i++;
      parts.unshift(el.tagName.toLowerCase() + ':' + i);
    }
    return parts.join('>') || 'html';
  };
  const entries = [];
  for (const el of [document.documentElement, document.body, ...document.body.querySelectorAll('*')]) {
    if (/^(SCRIPT|STYLE|TEMPLATE|LINK|META|NOSCRIPT)$/.test(el.tagName)) continue;
    const inBox = box && box.contains(el);
    if (el === box) continue;
    const k = inBox ? 'set:' + el.getAttribute('class') : keyOf(el);
    entries.push([k, el, null], [k + '::before', el, '::before'], [k + '::after', el, '::after']);
  }
  if (detailKeys) {
    const want = new Set(detailKeys);
    const out = {};
    for (const [k, el, ps] of entries) if (want.has(k)) out[k] = Object.fromEntries(styleStr(el, ps).split('\u0001').filter(Boolean).map(x => x.split('\u0002')));
    return out;
  }
  const hash = t => { let h = 2166136261; for (let i = 0; i < t.length; i++) { h ^= t.charCodeAt(i); h = Math.imul(h, 16777619); } return (h >>> 0).toString(36); };
  const map = {};
  for (const [k, el, ps] of entries) { const s = styleStr(el, ps); if (s) map[k] = hash(s); }
  const cls = {};
  for (const el of document.body.querySelectorAll('[class]')) if (!(box && box.contains(el))) cls[keyOf(el)] = el.getAttribute('class');
  const links = [...document.querySelectorAll('a[href]')].map(a => a.href.split('#')[0])
    .filter(h => h.startsWith(location.origin + '/') && !/\.(pdf|png|jpe?g|gif|webp|svg|zip|xml|txt|md|json)$/i.test(h));
  return { map, cls, links: [...new Set(links)] };
}

// Runs in the page: render every class set (static + :class literals, templates included) off-screen
async function MOUNT_SETS() {
  const sets = new Set();
  const lit = s => (s.match(/(['"`])([^'"`]*?)\1/g) || []).flatMap(q => q.slice(1, -1).split(/\s+/)).filter(t => t && !/[{}$()]/.test(t));
  const walk = root => {
    for (const el of root.querySelectorAll('*')) {
      let toks = [...el.classList];
      for (const a of el.attributes) if (a.name === ':class' || a.name === 'x-bind:class') toks = toks.concat(lit(a.value));
      toks = [...new Set(toks)].sort();
      if (toks.length > 1) sets.add(toks.join(' '));
      if (el.tagName === 'TEMPLATE') walk(el.content);
    }
  };
  walk(document);
  const box = document.createElement('div');
  box.id = '__flip';
  box.style.cssText = 'position:absolute;left:-20000px;top:0;width:1200px';
  for (const s of [...sets].sort()) { const d = document.createElement('div'); d.setAttribute('class', s); d.textContent = 'x'; box.appendChild(d); }
  document.body.appendChild(box);
  await new Promise(r => setTimeout(r, 1500));
  return sets.size;
}

async function sweep(argv) {
  const opt = { pages: 6, widths: [1280, 768, 390], dark: true, noise: true, detail: 12, urls: [] };
  let rosterPath;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i], v = () => argv[++i];
    if (a === '--base') opt.base = v();
    else if (a === '--candidate') opt.candidate = v();
    else if (a === '--only') opt.only = v().split(',');
    else if (a === '--url') opt.urls.push(v());
    else if (a === '--pages') opt.pages = Number(v());
    else if (a === '--widths') opt.widths = v().split(',').map(Number);
    else if (a === '--detail') opt.detail = Number(v());
    else if (a === '--out') opt.out = v();
    else if (a === '--no-dark') opt.dark = false;
    else if (a === '--no-static') opt.noStatic = true;
    else if (a === '--no-noise') opt.noise = false;
    else if (a === '--control') opt.control = true;
    else if (!a.startsWith('--')) rosterPath = a;
    else throw new Error(`unknown option ${a}`);
  }
  if (!opt.base || !opt.candidate) throw new Error('--base and --candidate are required');
  const builds = { base: resolveBuild(opt.base), cand: resolveBuild(opt.candidate) };
  const out = opt.out || join(tmpdir(), `flip-sweep-${Date.now()}`);
  mkdirSync(out, { recursive: true });

  let sites = opt.urls.map(u => ({ name: new URL(u).hostname, url: u }));
  if (rosterPath) {
    const rows = await classifyRoster(JSON.parse(readFileSync(rosterPath, 'utf8')));
    console.log(table(rows) + '\n');
    const seen = new Set();
    for (const r of rows) {
      if (r.status !== 'latest' || (opt.only && !opt.only.includes(r.name))) continue;
      const u = r.final || r.url;
      if (seen.has(u)) continue;
      seen.add(u);
      sites.push({ name: `${r.name}${r.env === 'staging' ? '-staging' : ''}`, url: u });
    }
  }
  if (!sites.length) { console.log('No floating sites to sweep.'); return; }
  console.log(`base ${builds.base}\ncandidate ${builds.cand}${opt.control ? ' (+control)' : ''}\nout ${out}\n`);

  const { default: puppeteer } = await import('puppeteer');
  const browser = await puppeteer.launch({ headless: 'shell', args: ['--no-sandbox'] });
  const variants = [...opt.widths.map(w => [w, 'light']), ...(opt.dark ? [[opt.widths[0], 'dark']] : [])];
  const summary = [];
  let loaderRouted = new Set();

  async function open(url, width, scheme, which, served, unrouted) {
    const ctx = await browser.createBrowserContext();
    const page = await ctx.newPage();
    await page.setBypassServiceWorker(true);
    await page.setViewport({ width, height: 900 });
    await page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: scheme }, { name: 'prefers-reduced-motion', value: 'reduce' }]);
    await page.setRequestInterception(true);
    page.on('request', req => {
      const u = req.url();
      if (/\/__mnfst\/beacon|cloudflareinsights\.com/.test(u)) return req.abort();
      if (opt.noStatic && /\/(manifest|prerender)\.utilities\.css(\?|$)/.test(u)) return req.respond({ status: 200, contentType: 'text/css', body: '' });
      const file = routeMatch(u);
      if (!file) {
        if (/mnfst@|\/mnfst\//.test(u) || LOADER_FILE.test(u.split(/[?#]/)[0])) unrouted.add(u.split('?')[0]);
        return req.continue();
      }
      const f = join(builds[which], file);
      if (!existsSync(f)) { served.add('MISSING ' + file); return req.respond({ status: 404, headers: { 'Access-Control-Allow-Origin': '*' }, body: '' }); }
      served.add(file);
      if (LOADER_FILE.test(file)) loaderRouted.add(which);
      let body = readFileSync(f);
      if (opt.control && which === 'cand') {
        if (file.endsWith('.css')) body = Buffer.concat([body, Buffer.from(CONTROL_CSS)]);
        else if (/^manifest(\.min)?\.js$/.test(file)) body = Buffer.concat([body, Buffer.from(CONTROL_JS)]);
      }
      req.respond({ status: 200, headers: { 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-store' }, contentType: TYPES[extname(f)] || 'application/octet-stream', body });
    });
    await page.evaluateOnNewDocument(noStatic => {
      Math.random = (() => { let s = 42; return () => (s = (s * 16807) % 2147483647) / 2147483647; })();
      if (noStatic) new MutationObserver(ms => { for (const m of ms) for (const n of m.addedNodes) if (n.nodeType === 1 && n.matches('link[data-mnfst-utilities],style[data-mnfst-page-utilities]')) n.remove(); }).observe(document, { childList: true, subtree: true });
    }, !!opt.noStatic);
    try { await page.goto(url, { waitUntil: 'networkidle2', timeout: 45000 }); } catch {}
    await new Promise(r => setTimeout(r, 2000));
    await page.evaluate(() => Promise.race([document.fonts.ready, new Promise(r => setTimeout(r, 10000))])).catch(() => {});
    const sets = await page.evaluate(MOUNT_SETS).catch(() => 0);
    const data = await page.evaluate(COLLECT, null);
    return { ctx, page, sets, ...data };
  }

  for (const site of sites) {
    const file = join(out, `${site.name.replace(/[^\w.-]+/g, '_')}.ndjson`);
    const stream = createWriteStream(file);
    const origin = new URL(site.url).origin;
    const queue = [site.url], seen = new Set();
    const served = { base: new Set(), cand: new Set() };
    const unrouted = new Set();
    loaderRouted = new Set();
    const ctl = { css: 0, js: 0, views: 0 };
    const tot = { pages: 0, compared: 0, diffs: 0, noisy: 0, domOnly: 0, errors: 0 };
    while (queue.length && tot.pages < opt.pages) {
      const url = queue.shift();
      if (seen.has(url)) continue;
      seen.add(url);
      tot.pages++;
      for (const [w, scheme] of variants) {
        const v = `${w}-${scheme}`;
        let loads = [];
        try {
          loads = await Promise.all([
            open(url, w, scheme, 'base', served.base, unrouted),
            open(url, w, scheme, 'cand', served.cand, unrouted),
            ...(opt.noise ? [open(url, w, scheme, 'base', served.base, unrouted)] : []),
          ]);
          const [a, b, a2] = loads;
          if (v === `${variants[0][0]}-light`) for (const l of a.links) if (!seen.has(l) && l.startsWith(origin + '/')) queue.push(l);
          const noisy = new Set(a2 ? Object.keys(a.map).filter(k => a.map[k] !== a2.map[k]) : []);
          const keys = Object.keys(a.map).filter(k => k in b.map && !noisy.has(k));
          let diffKeys = keys.filter(k => a.map[k] !== b.map[k]);
          if (diffKeys.length && opt.noise) {
            // Confirm: a diff counts only if a second candidate load reproduces it
            const b2 = await open(url, w, scheme, 'cand', served.cand, unrouted);
            loads.push(b2);
            for (const k of diffKeys) if (b2.map[k] !== b.map[k]) noisy.add(k);
            diffKeys = diffKeys.filter(k => !noisy.has(k));
          }
          const domOnly = Object.keys(a.map).filter(k => !(k in b.map)).length + Object.keys(b.map).filter(k => !(k in a.map)).length;
          let detail = [];
          if (diffKeys.length) {
            const few = diffKeys.slice(0, opt.detail);
            const [da, db] = await Promise.all([a.page.evaluate(COLLECT, few), b.page.evaluate(COLLECT, few)]);
            detail = few.map(k => {
              const pa = da[k] || {}, pb = db[k] || {};
              const props = Object.keys({ ...pa, ...pb }).filter(p => pa[p] !== pb[p]);
              return { key: k, cls: a.cls[k.replace(/::(before|after)$/, '')] || '', props: Object.fromEntries(props.slice(0, 8).map(p => [p, [pa[p] ?? null, pb[p] ?? null]])) };
            });
          }
          if (opt.control) {
            const probe = () => { const cs = getComputedStyle(document.body); return [cs.outlineOffset, cs.scrollMarginTop]; };
            const [[ca, ja], [cb, jb]] = await Promise.all([a.page.evaluate(probe), b.page.evaluate(probe)]);
            ctl.views++;
            if (ca !== cb) ctl.css++;
            if (ja !== jb) ctl.js++;
          }
          tot.compared += keys.length; tot.diffs += diffKeys.length; tot.noisy += noisy.size; tot.domOnly += domOnly;
          stream.write(JSON.stringify({ url, variant: v, compared: keys.length, sets: a.sets, noisy: noisy.size, domOnly, diffs: diffKeys.length, detail }) + '\n');
          console.log(`${diffKeys.length ? 'DIFF' : 'ok  '} ${url} ${v}: ${keys.length} compared, ${diffKeys.length} diffs, ${noisy.size} noisy, ${domOnly} dom-only`);
          for (const d of detail) console.log(`     ${d.key} [${d.cls}] ${Object.entries(d.props).slice(0, 4).map(([p, [x, y]]) => `${p}: ${x} -> ${y}`).join('; ')}`);
        } catch (e) {
          tot.errors++;
          stream.write(JSON.stringify({ url, variant: v, error: String(e).slice(0, 300) }) + '\n');
          console.log(`ERR  ${url} ${v}: ${String(e).slice(0, 200)}`);
        } finally {
          await Promise.all(loads.map(l => l.ctx.close().catch(() => {})));
        }
      }
    }
    stream.write(JSON.stringify({ summary: true, site: site.name, ...tot, ...(opt.control ? { control: ctl } : {}), unrouted: [...unrouted].sort(), served: { base: [...served.base].sort(), cand: [...served.cand].sort() } }) + '\n');
    await new Promise(r => stream.end(r));
    const routed = served.cand.size;
    summary.push({ site: site.name, ...tot, routed, ctl });
    if (!routed) console.log(`WARN ${site.name}: no framework file was routed, so this sweep compared nothing real`);
    if (!loaderRouted.has('cand')) console.log(`WARN ${site.name}: the loader itself was not routed`);
    if (unrouted.size) console.log(`WARN ${site.name}: framework requests not routed (still on the live network):\n  ${[...unrouted].sort().join('\n  ')}`);
    const missing = [...served.cand].filter(f => f.startsWith('MISSING'));
    if (missing.length) console.log(`WARN ${site.name}: ${missing.join(', ')}`);
    console.log('');
  }
  await browser.close();

  console.log('site'.padEnd(28) + 'pages  compared  diffs  noisy  dom-only  routed  errors');
  for (const s of summary) console.log(`${s.site.padEnd(28)}${String(s.pages).padEnd(7)}${String(s.compared).padEnd(10)}${String(s.diffs).padEnd(7)}${String(s.noisy).padEnd(7)}${String(s.domOnly).padEnd(10)}${String(s.routed).padEnd(8)}${s.errors}`);
  if (opt.control) {
    for (const s of summary) {
      const { css, js, views } = s.ctl;
      const ok = n => (views && n === views ? 'detected' : `NOT DETECTED (${n}/${views} views)`);
      console.log(`control ${s.site}: CSS ${ok(css)}, loader JS ${ok(js)}`);
    }
  }
}

async function main(argv) {
  const [cmd, ...rest] = argv;
  if (cmd === 'classify') {
    if (!rest[0]) throw new Error('classify needs a roster file');
    const rows = await classifyRoster(JSON.parse(readFileSync(rest[0], 'utf8')));
    console.log(rest.includes('--json') ? JSON.stringify(rows, null, 2) : table(rows));
  } else if (cmd === 'sweep') await sweep(rest);
  else throw new Error('usage: flip-sweep.mjs classify|sweep … (see file header)');
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  main(process.argv.slice(2)).catch(e => { console.error(`flip-sweep: ${e.message}`); process.exit(1); });
}
