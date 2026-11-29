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
    const ready = (root = '.card') => page.waitForFunction((root) => window.Alpine && Alpine.store('edit') && document.querySelector(root + ' p[contenteditable]'), { timeout: 10000 }, root)
    // macOS can deliver file events seconds late, and a stray one would reload a page mid-test:
    // live reloads are taken only once a test allows them (sessionStorage allowLive)
    await page.evaluateOnNewDocument(() => {
        window.addEventListener('manifest:live-reload', (e) => { if (sessionStorage.getItem('allowLive') !== '1') { e.preventDefault(); e.stopImmediatePropagation() } }, true)
    })
    // Real clicks and typing; done once the page has logged the edit
    const typeInto = async (sel, text) => {
        const before = await page.evaluate(() => Alpine.store('edit').export().log.length)
        const b = await page.$eval(sel, el => { const r = el.getBoundingClientRect(); return { x: r.x + 2, y: r.y + r.height / 2 } })
        await page.mouse.click(b.x, b.y)   // focuses the leaf, all selected
        await page.waitForFunction((sel) => { const el = document.querySelector(sel); return document.activeElement === el && String(getSelection()) === el.textContent }, { timeout: 5000 }, sel)
        await page.keyboard.type(text)
        await page.click('#away')
        await page.waitForFunction((n) => Alpine.store('edit').export().log.length > n, { timeout: 5000 }, before)
    }
    // A rebase that writes over a changed file reloads the page afterwards: `fn` keeps its answer
    // in sessionStorage, the reload is awaited, and the answer read back
    const rebaseAndReload = async (fn, root) => {
        await page.evaluate(() => sessionStorage.removeItem('out'))
        const nav = page.waitForNavigation({ waitUntil: 'load', timeout: 15000 }).then(() => true, () => false)
        page.evaluate(fn).catch(() => { })   // the reload may end it once the answer is kept
        const reloaded = await nav
        await ready(root)
        return { out: JSON.parse(await page.evaluate(() => sessionStorage.getItem('out'))), reloaded }
    }

    // Rebase over shifted elements: refused, nothing written; restored file: written at the element
    await page.goto(origin + '/', { waitUntil: 'load' }); await ready()
    await page.evaluate(() => Alpine.store('edit').scope('main', document.querySelector('.card p')))
    await typeInto('.card p', 'Edited body')
    check('rebase: the edit is recorded', await page.evaluate(() => Alpine.store('edit').canUndo))
    setCard(SHIFTED)
    const stale = await page.evaluate(() => Alpine.store('edit').publish().then(r => r.results[0]))
    check('rebase: a plain publish is refused as stale', stale.status === 'error' && /source changed/.test(stale.reason), stale)
    const rb = await page.evaluate(() => Alpine.store('edit').publish({ rebase: true }).then(r => r.results[0]))
    check('rebase: refused, the element moved', rb.status === 'error' && /changed or moved/.test(rb.reason), rb)
    check('rebase: the file is untouched', card() === SHIFTED, card())
    setCard(CARD)
    const ok = await rebaseAndReload(() => Alpine.store('edit').publish({ rebase: true }).then(r => sessionStorage.setItem('out', JSON.stringify(r.results.map(x => x.status)))))
    check('rebase: with the file restored, written', ok.out && ok.out.join() === 'written', ok.out)
    check('rebase: into the <p>', card() === CARD.replace('<p>Body</p>', '<p>Edited body</p>'), card())
    check('rebase: the page then reloads itself', ok.reloaded)

    // Rebase over a change elsewhere, then edit the same element again before the page reloads:
    // the second edit is made as soon as the first publish answers, so the self-reload is held
    await page.evaluate(() => Alpine.store('edit').scope('main', document.querySelector('.card p')))
    await typeInto('.card p', 'Second body')
    const wide = card().replace('class="card"', 'class="card wide"')
    setCard(wide)
    const again1 = await page.evaluate(() => Alpine.store('edit').publish({ rebase: true }).then(r => {
        const p = document.querySelector('.card p')
        p.dispatchEvent(new Event('focus')); p.innerHTML = 'Third body'; p.dispatchEvent(new Event('blur'))
        return { results: r.results.map(x => x.status), pending: Alpine.store('edit').canUndo }
    }))
    check('again: the first rebase is written', again1.results.join() === 'written' && card() === wide.replace('Edited body', 'Second body'), { again1, card: card() })
    check('again: the second edit is pending', again1.pending)
    const again2 = await rebaseAndReload(() => Alpine.store('edit').publish({ rebase: true }).then(r => sessionStorage.setItem('out', JSON.stringify(r.results.map(x => x.status)))))
    check('again: the second rebase is written into the <p>', again2.out && again2.out.join() === 'written' && card() === wide.replace('Edited body', 'Third body'), { again2, card: card() })
    check('again: the page then reloads itself', again2.reloaded)

    // .persist: a reload over a shifted file replays the edit; it is a conflict, never written
    const NOTE_SHIFTED = SHIFTED.replace('card', 'note')
    await page.goto(origin + '/persist.html', { waitUntil: 'load' }); await ready('.note')
    await page.evaluate(() => { localStorage.clear(); Alpine.store('edit').scope('main', document.querySelector('.note p')) })
    await typeInto('.note p', 'Persisted body')
    check('persist: the edit is recorded', await page.evaluate(() => Alpine.store('edit').canUndo))
    const nav = page.waitForNavigation({ waitUntil: 'load', timeout: 20000 }).then(() => true, () => false)
    setCard(NOTE_SHIFTED, 'note')
    await page.evaluate(() => sessionStorage.setItem('allowLive', '1'))   // the file is shifted: any live reload from here loads it
    // macOS file events can arrive late: then the page is reloaded by hand (the same replay)
    const live = await nav
    if (!live) await page.reload({ waitUntil: 'load' })
    console.log(`     (reloaded by ${live ? 'the live reload' : 'hand: the watcher was late'})`)
    await ready('.note')
    await page.evaluate(() => sessionStorage.removeItem('allowLive'))
    check('persist: the page reloaded onto the new file', await page.evaluate(() => !!document.querySelector('.note span')))
    await page.waitForFunction(() => Alpine.store('edit').conflicts.length > 0, { timeout: 10000 }).catch(() => { })   // the replay has run
    const conflicts = await page.evaluate(() => Alpine.store('edit').conflicts.map(c => c.value))
    check('persist: the edit is reported as a conflict with its value', conflicts.includes('Persisted body'), conflicts)
    const pr = await page.evaluate(() => Alpine.store('edit').publish().then(r => r.results))
    check('persist: nothing is written', !pr.some(x => x && x.status === 'written') && card('note') === NOTE_SHIFTED, { pr, note: card('note') })
    check('no page errors', errors.length === 0, errors)
} catch (e) {
    console.error(String(e.stack).split('\n').filter(l => /e2e\.mjs|Error/.test(l)).join('\n')); failures.push('crashed')
} finally {
    if (browser) await browser.close().catch(() => { })
    if (server) server.kill()
    fs.rmSync(dir, { recursive: true, force: true })
}
console.log(failures.length ? `\n${failures.length} failed` : '\nall passed')
process.exit(failures.length ? 1 : 0)
