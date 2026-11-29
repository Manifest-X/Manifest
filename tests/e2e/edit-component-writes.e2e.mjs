/**
 * Component edits in real Chromium through mnfst-run --edit, with real clicks and typing:
 * a rebase over a component file whose elements shifted is refused (nothing written), and a
 * .persist edit replayed after the live reload over such a file is reported as a conflict,
 * never written into the element now at its path. A stand-in for the components loader
 * renders <x-card> from the file as it is when the page loads.
 *
 * Run: node tests/e2e/edit-component-writes.e2e.mjs
 */
import { spawn } from 'child_process'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { fileURLToPath } from 'url'
import puppeteer from 'puppeteer'

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const failures = []
const check = (name, ok, detail) => {
    console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail === undefined ? '' : ' :: ' + JSON.stringify(detail)}`)
    if (!ok) failures.push(name)
}
const CARD = '<div class="card">\n  <h3>Title</h3>\n  <p>Body</p>\n</div>\n'
const SHIFTED = '<div class="card">\n  <span>New</span>\n  <h3>Title</h3>\n  <p>Body</p>\n</div>\n'
// Renders each <x-card> from the file, as the components loader would
const LOADER = `<script>
document.addEventListener('DOMContentLoaded', function () {
    document.querySelectorAll('x-card, x-note').forEach(function (el, i) {
        var name = el.localName.slice(2), x = new XMLHttpRequest(); x.open('GET', '/components/' + name + '.html?t=' + Date.now(), false); x.send();
        var t = document.createElement('template'); t.innerHTML = x.responseText.trim();
        var r = t.content.firstElementChild; r.setAttribute('data-component', name + '-' + (i + 1)); el.replaceWith(r);
    });
});
\x3c/script>`
const PAGE = (mods, name = 'card') => `<!doctype html>
<html>
<head>
    <link rel="stylesheet" href="/edit.css">
    <script src="/rich.js"></script>
    <script src="/edit.js"></script>
    ${LOADER}
    <script src="/alpine.js" defer></script>
</head>
<body>
<section x-edit${mods}="c"><x-${name}></x-${name}></section>
<button id="away">away</button>
</body>
</html>
`
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mnfst-edit-cmp-'))
const copy = (from, to) => fs.copyFileSync(path.join(ROOT, from), path.join(dir, to))
fs.mkdirSync(path.join(dir, 'components'))
fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({ name: 'edit-cmp' }))
copy('node_modules/alpinejs/dist/cdn.min.js', 'alpine.js')
copy('src/scripts/manifest.rich.text.js', 'rich.js')
copy('src/scripts/manifest.edit.js', 'edit.js')
copy('src/styles/elements/manifest.edit.css', 'edit.css')
const card = (name = 'card') => fs.readFileSync(path.join(dir, `components/${name}.html`), 'utf8')
const setCard = (t, name = 'card') => fs.writeFileSync(path.join(dir, `components/${name}.html`), t)
// Every file is written before the server starts: no late file event reloads a page mid-test
fs.writeFileSync(path.join(dir, 'index.html'), PAGE('')); setCard(CARD)
fs.writeFileSync(path.join(dir, 'persist.html'), PAGE('.persist', 'note')); setCard(CARD.replace('card', 'note'), 'note')

let server = null, browser = null
try {
    const port = 44000 + Math.floor(Math.random() * 2000)
    server = spawn(process.execPath, [path.join(ROOT, 'packages/run/serve.mjs'), dir, '--edit', '--no-open', '--no-idle-shutdown', '--port', String(port)], { stdio: ['ignore', 'pipe', 'pipe'] })
    const origin = await new Promise((resolve, reject) => {
        let out = ''
        const t = setTimeout(() => reject(new Error('server did not start: ' + out)), 15000)
        const scan = (c) => { out += c; const m = out.match(/running at (http:\/\/localhost:\d+)/); if (m) { clearTimeout(t); resolve(m[1]) } }
        server.stdout.on('data', scan); server.stderr.on('data', scan)
    })
    browser = await puppeteer.launch({ headless: 'shell' })
    const page = await browser.newPage()
    const errors = []
    page.on('pageerror', (e) => errors.push(String(e)))
    const ready = async (root = '.card') => {
        await page.waitForFunction((root) => window.Alpine && Alpine.store('edit') && document.querySelector(root + ' p[contenteditable]'), { timeout: 10000 }, root)
        await new Promise(r => setTimeout(r, 700))
    }
    // macOS delivers file events late, sometimes seconds after a write: a page is used once no
    // live reload has come for a while
    const settle = async (root) => { while (await page.waitForNavigation({ waitUntil: 'load', timeout: 2500 }).then(() => true, () => false)) await ready(root) }
    const typeInto = async (sel, text) => {
        const b = await page.$eval(sel, el => { const r = el.getBoundingClientRect(); return { x: r.x + 2, y: r.y + r.height / 2 } })
        await page.mouse.click(b.x, b.y); await new Promise(r => setTimeout(r, 150))   // focuses the leaf, all selected
        await page.keyboard.type(text)
        await page.click('#away'); await new Promise(r => setTimeout(r, 200))
    }

    // Rebase over shifted elements: refused, nothing written; restored file: written at the element
    await page.goto(origin + '/', { waitUntil: 'load' }); await ready(); await settle()
    await page.evaluate(() => Alpine.store('edit').scope('main', document.querySelector('.card p')))
    await typeInto('.card p', 'Edited body')
    check('rebase: the edit is recorded', await page.evaluate(() => Alpine.store('edit').canUndo))
    setCard(SHIFTED); await new Promise(r => setTimeout(r, 600))   // the live reload is held: edits are unpublished
    const stale = await page.evaluate(() => Alpine.store('edit').publish().then(r => r.results[0]))
    check('rebase: a plain publish is refused as stale', stale.status === 'error' && /source changed/.test(stale.reason), stale)
    const rb = await page.evaluate(() => Alpine.store('edit').publish({ rebase: true }).then(r => r.results[0]))
    check('rebase: refused, the element moved', rb.status === 'error' && /changed or moved/.test(rb.reason), rb)
    check('rebase: the file is untouched', card() === SHIFTED, card())
    setCard(CARD); await new Promise(r => setTimeout(r, 300))
    const ok = await page.evaluate(() => Alpine.store('edit').publish({ rebase: true }).then(r => r.results.map(x => x.status)))
    check('rebase: with the file restored, written', ok.join() === 'written', ok)
    check('rebase: into the <p>', card() === CARD.replace('<p>Body</p>', '<p>Edited body</p>'), card())

    // Rebase over a change elsewhere, then edit the same element again before the page reloads
    await page.goto(origin + '/', { waitUntil: 'load' }); await ready(); await settle()
    await page.evaluate(() => Alpine.store('edit').scope('main', document.querySelector('.card p')))
    await typeInto('.card p', 'Second body')
    const wide = card().replace('class="card"', 'class="card wide"')
    setCard(wide); await new Promise(r => setTimeout(r, 600))
    const again1 = await page.evaluate(() => Alpine.store('edit').publish({ rebase: true }).then(r => r.results.map(x => x.status)))
    check('again: the first rebase is written', again1.join() === 'written' && card() === wide.replace('Edited body', 'Second body'), { again1, card: card() })
    await typeInto('.card p', 'Third body')   // within the self-reload's delay: held, an edit is pending
    const again2 = await page.evaluate(() => Alpine.store('edit').publish({ rebase: true }).then(r => r.results))
    check('again: the second rebase is written into the <p>', again2.map(x => x.status).join() === 'written' && card() === wide.replace('Edited body', 'Third body'), { again2, card: card() })

    // .persist: the live reload replays over a shifted file; the edit is a conflict, never written
    const NOTE = CARD.replace('card', 'note'), NOTE_SHIFTED = SHIFTED.replace('card', 'note')
    await page.goto(origin + '/persist.html', { waitUntil: 'load' }); await ready('.note'); await settle('.note')
    await page.evaluate(() => { localStorage.clear(); Alpine.store('edit').scope('main', document.querySelector('.note p')) })
    await typeInto('.note p', 'Persisted body')
    check('persist: the edit is recorded', await page.evaluate(() => Alpine.store('edit').canUndo))
    const nav = page.waitForNavigation({ waitUntil: 'load', timeout: 15000 }).then(() => true, () => false)
    setCard(NOTE_SHIFTED, 'note')
    // macOS file events can arrive late: then the page is reloaded by hand (the same replay)
    const live = await nav
    if (!live) await page.reload({ waitUntil: 'load' })
    console.log(`     (reloaded by ${live ? 'the live reload' : 'hand: the watcher was late'})`)
    await ready('.note')
    check('persist: the page reloaded onto the new file', await page.evaluate(() => !!document.querySelector('.note span')))
    const conflicts = await page.evaluate(() => Alpine.store('edit').conflicts.map(c => c.value))
    check('persist: the edit is reported as a conflict with its value', conflicts.includes('Persisted body'), conflicts)
    const pr = await page.evaluate(() => Alpine.store('edit').publish().then(r => r.results))
    check('persist: nothing is written', !pr.some(x => x && x.status === 'written') && card('note') === NOTE_SHIFTED, { pr, note: card('note') })
    check('no page errors', errors.length === 0, errors)
} catch (e) {
    console.error(e); failures.push('crashed')
} finally {
    if (browser) await browser.close().catch(() => { })
    if (server) server.kill()
    fs.rmSync(dir, { recursive: true, force: true })
}
console.log(failures.length ? `\n${failures.length} failed` : '\nall passed')
process.exit(failures.length ? 1 : 0)
