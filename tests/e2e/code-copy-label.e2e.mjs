/**
 * Inline copy code names in real Chromium, with Alpine started after DOMContentLoaded:
 * a bound :aria-label wins over the generated one; an unlabelled x-text code is named from its text.
 *
 * Run: npm run build && node tests/e2e/code-copy-label.e2e.mjs
 */
import fs from 'fs'
import http from 'http'
import path from 'path'
import { fileURLToPath } from 'url'
import puppeteer from 'puppeteer'

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const CODE = fs.readFileSync(path.join(ROOT, 'lib/manifest.code.js'))
const ALPINE = fs.readFileSync(path.join(ROOT, 'node_modules/alpinejs/dist/cdn.min.js'))

const failures = []
const check = (name, ok, detail) => {
    console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail === undefined ? '' : ' :: ' + JSON.stringify(detail)}`)
    if (!ok) failures.push(name)
}

const PAGE = `<!doctype html><html><head><script src="/code.js"></script></head><body>
<div x-data="{ l: 'Install command', c: 'npm i mnfst', d: '' }">
<code id="bound" copy :aria-label="l" x-text="c"></code>
<code id="text" copy x-text="c"></code>
<code id="late" copy x-text="d"></code>
<button id="go" @click="c = 'npm i mnfst@next'; d = 'npx mnfst-run'">go</button>
</div>
<script>document.addEventListener('DOMContentLoaded', () => setTimeout(() => { const s = document.createElement('script'); s.src = '/alpine.js'; document.head.appendChild(s) }, 300))</script>
</body></html>`

const server = http.createServer((req, res) => {
    const send = (type, body) => { res.setHeader('content-type', type); res.end(body) }
    if (req.url === '/') return send('text/html', PAGE)
    if (req.url === '/code.js') return send('text/javascript', CODE)
    if (req.url === '/alpine.js') return send('text/javascript', ALPINE)
    res.statusCode = 404; res.end()
}).listen(0)

const browser = await puppeteer.launch({ headless: 'shell', args: ['--no-sandbox'] })
try {
    const tab = await browser.newPage()
    const errors = []
    tab.on('pageerror', e => errors.push(e.message))
    await tab.goto(`http://localhost:${server.address().port}/`, { waitUntil: 'load' })
    await tab.waitForFunction(() => window.Alpine && document.getElementById('text').textContent, { timeout: 10000 })
    await new Promise(r => setTimeout(r, 200))
    const state = () => tab.evaluate(() => Object.fromEntries(['bound', 'text', 'late'].map(id => {
        const el = document.getElementById(id)
        return [id, { label: el.getAttribute('aria-label'), marker: el.hasAttribute('data-copy-label') }]
    })))
    const name = async (id) => (await tab.accessibility.snapshot({ root: await tab.$('#' + id) }))?.name
    const a = await state()
    check('bound :aria-label wins after Alpine starts', a.bound.label === 'Install command' && !a.bound.marker, a.bound)
    check('x-text code named from its text', a.text.label === 'Copy npm i mnfst' && a.text.marker, a.text)
    check('empty x-text code keeps the fallback', a.late.label === 'Copy to clipboard', a.late)
    await tab.click('#go')
    await new Promise(r => setTimeout(r, 200))
    const b = await state()
    check('bound label survives a text change', b.bound.label === 'Install command', b.bound)
    check('generated labels follow the text', b.text.label === 'Copy npm i mnfst@next' && b.late.label === 'Copy npx mnfst-run', [b.text, b.late])
    check('accessible names', await name('bound') === 'Install command' && await name('late') === 'Copy npx mnfst-run', [await name('bound'), await name('late')])
    check('no page errors', errors.length === 0, errors)
} finally {
    await browser.close()
    server.close()
}
console.log(failures.length ? `\n${failures.length} failed` : '\nall passed')
process.exit(failures.length ? 1 : 0)
