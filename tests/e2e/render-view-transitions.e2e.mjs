/**
 * View transitions after mnfst-render in real Chromium: the render pass turns them off for its
 * own snapshots, but published pages keep the project's behaviour (cross-document and SPA).
 *
 * Run: npm run build && node tests/e2e/render-view-transitions.e2e.mjs
 */
import { spawnSync } from 'child_process'
import fs from 'fs'
import http from 'http'
import os from 'os'
import path from 'path'
import { fileURLToPath } from 'url'
import puppeteer from 'puppeteer'

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const wait = (ms) => new Promise(r => setTimeout(r, ms))

const failures = []
const check = (name, ok, detail) => {
    console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail === undefined ? '' : ' :: ' + JSON.stringify(detail)}`)
    if (!ok) failures.push(name)
}

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'render-vt-'))
fs.symlinkSync(path.join(ROOT, 'lib'), path.join(dir, 'lib'))
fs.copyFileSync(path.join(ROOT, 'node_modules/alpinejs/dist/cdn.min.js'), path.join(dir, 'alpine.js'))
fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({ name: 'vt', prerender: { wait: 300 } }))
fs.writeFileSync(path.join(dir, 'index.html'), `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>vt</title>
<link rel="stylesheet" href="/lib/manifest.css">
<style>@view-transition { navigation: auto }</style>
<script src="/lib/manifest.js" data-plugins="router" data-plugin-base="/lib" data-alpine="/alpine.js"></script></head>
<body><main x-data>
<nav><a id="to-home" href="/">Home</a> <a id="to-about" href="/about">About</a></nav>
<h1 x-route="/">Home</h1><h1 x-route="about">About</h1>
</main></body></html>`)

const r = spawnSync('node', [path.join(ROOT, 'packages/render/bin/mnfst-render.js')], { cwd: dir, encoding: 'utf8', timeout: 180_000 })
const out = path.join(dir, 'website')
if (r.status !== 0 || !fs.existsSync(path.join(out, 'index.html'))) {
    console.error('render failed', r.status, ((r.stdout || '') + (r.stderr || '')).split('\n').slice(-20).join('\n'))
    process.exit(1)
}

const NONE_RULE = /@view-transition\s*\{\s*navigation\s*:\s*none\s*\}/
for (const rel of ['index.html', 'about/index.html']) {
    const html = fs.readFileSync(path.join(out, rel), 'utf8')
    check(`${rel}: no render-only navigation:none rule`, !NONE_RULE.test(html))
    check(`${rel}: no data-no-view-transitions on <html>`, !/<html\b[^>]*data-no-view-transitions/i.test(html), html.match(/<html\b[^>]*>/i)?.[0])
    check(`${rel}: project's own navigation:auto kept`, html.includes('<style>@view-transition { navigation: auto }</style>'))
}

// Authored opt-out: a project whose source <html> carries data-no-view-transitions keeps it
const authoredDir = fs.mkdtempSync(path.join(os.tmpdir(), 'render-vt-authored-'))
fs.symlinkSync(path.join(ROOT, 'lib'), path.join(authoredDir, 'lib'))
fs.copyFileSync(path.join(dir, 'alpine.js'), path.join(authoredDir, 'alpine.js'))
fs.writeFileSync(path.join(authoredDir, 'manifest.json'), JSON.stringify({ name: 'vt-authored', prerender: { wait: 300 } }))
fs.writeFileSync(path.join(authoredDir, 'index.html'), `<!doctype html><html lang="en" data-no-view-transitions><head><meta charset="utf-8"><title>vt</title>
<script src="/lib/manifest.js" data-plugins="router" data-plugin-base="/lib" data-alpine="/alpine.js"></script></head>
<body><main x-data><h1 x-route="/">Home</h1><h1 x-route="about">About</h1></main></body></html>`)
const ra = spawnSync('node', [path.join(ROOT, 'packages/render/bin/mnfst-render.js')], { cwd: authoredDir, encoding: 'utf8', timeout: 180_000 })
for (const rel of ['index.html', 'about/index.html']) {
    const file = path.join(authoredDir, 'website', rel)
    const html = ra.status === 0 && fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : ''
    check(`authored ${rel}: <html data-no-view-transitions> kept`, /<html\b[^>]*\sdata-no-view-transitions[\s=>]/i.test(html), html.match(/<html\b[^>]*>/i)?.[0] ?? ra.status)
    check(`authored ${rel}: no render-only navigation:none rule`, html !== '' && !NONE_RULE.test(html))
}
if (!process.env.KEEP) fs.rmSync(authoredDir, { recursive: true, force: true })

const server = http.createServer((req, res) => {
    const rawPath = req.url.split('?')[0]
    const url = decodeURIComponent(rawPath)
    const page = !url.startsWith('/lib/') && (url.endsWith('/') || !path.extname(url))
    let file = url.startsWith('/lib/') ? path.join(ROOT, url) : path.join(out, url)
    if (page) file = path.join(out, url, 'index.html')
    fs.readFile(file, (err, body) => {
        if (err) { res.statusCode = 404; return res.end() }
        const type = file.endsWith('.js') ? 'text/javascript' : file.endsWith('.css') ? 'text/css' : 'text/html'
        res.setHeader('content-type', type)
        res.end(body)
    })
}).listen(0)
const base = `http://localhost:${server.address().port}`
// Live-visitor conditions: navigator.webdriver false, so the router's automation opt-out stays off.
const browser = await puppeteer.launch({ headless: 'shell', args: ['--disable-blink-features=AutomationControlled'] })
try {
    const tab = await browser.newPage()
    const errors = []
    tab.on('pageerror', e => errors.push(e.message))
    await tab.evaluateOnNewDocument(() => {
        window.__vt = { reveal: null, finished: 0 }
        window.addEventListener('pagereveal', (e) => { window.__vt.reveal = !!e.viewTransition })
        const native = document.startViewTransition?.bind(document)
        if (native) document.startViewTransition = (cb) => {
            const t = native(cb)
            t.finished.then(() => { window.__vt.finished++ }, () => {})
            return t
        }
    })

    // Prerendered MPA: a link click is a real cross-document navigation
    await tab.goto(`${base}/`, { waitUntil: 'load' })
    await wait(1500)
    const home = await tab.evaluate(() => {
        const rules = []
        for (const sheet of document.styleSheets) {
            try { for (const rule of sheet.cssRules) if (rule.constructor.name === 'CSSViewTransitionRule') rules.push(rule.navigation) } catch { }
        }
        return { webdriver: navigator.webdriver, noVtAttr: document.documentElement.hasAttribute('data-no-view-transitions'), rules }
    })
    check('live conditions (navigator.webdriver false)', home.webdriver === false, home.webdriver)
    check('booted page has no data-no-view-transitions', !home.noVtAttr)
    check('cascade has no navigation:none @view-transition rule', home.rules.length > 0 && !home.rules.includes('none'), home.rules)
    await Promise.all([tab.waitForNavigation({ waitUntil: 'load' }), tab.click('#to-about')])
    await wait(800)
    const about = await tab.evaluate(() => ({ path: location.pathname, reveal: window.__vt.reveal }))
    check('cross-document navigation ran a view transition', about.reveal === true && /about/.test(about.path), about)

    // Same-document transition on the published page (prerendered links navigate MPA-style, so this is the
    // SPA path's primitive): starts, captures, and finishes rather than being skipped.
    const spa = await tab.evaluate(async () => {
        const t = document.startViewTransition(() => { document.querySelector('h1').textContent = 'Swapped' })
        let ready = false
        await t.ready.then(() => { ready = true }, () => {})
        await t.finished.catch(() => {})
        return { ready, finished: window.__vt.finished, noVtAttr: document.documentElement.hasAttribute('data-no-view-transitions') }
    })
    check('SPA view transition runs to completion on the published page', spa.ready && spa.finished >= 1 && !spa.noVtAttr, spa)
    check('no page errors', errors.length === 0, errors)
} finally {
    await browser.close()
    server.close()
    if (!process.env.KEEP) fs.rmSync(dir, { recursive: true, force: true }); else console.log(dir)
}
if (failures.length) { console.log(`\n${failures.length} failure(s)`); process.exit(1) }
console.log('\nall passed')
