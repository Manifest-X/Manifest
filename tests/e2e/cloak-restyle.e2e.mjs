/**
 * The boot cloak leaves no lasting style cost (real Chrome, framework CSS loaded): after Alpine starts, DOM
 * insertions restyle no more elements than on the same page booted by Alpine alone, without the loader.
 * A :has() on :root in the rule left Chrome's invalidation flags behind, and every later change restyled
 * the page (0.5.357: about 57x the elements).
 *
 * Run: npm run build && node tests/e2e/cloak-restyle.e2e.mjs
 */
import http from 'http'
import path from 'path'
import { readFileSync } from 'fs'
import { fileURLToPath } from 'url'
import puppeteer from 'puppeteer'

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const ALPINE = readFileSync(path.join(root, 'node_modules/alpinejs/dist/cdn.min.js'))
const rows = Array.from({ length: 4000 }, (_, i) => `<div class="r"><span x-show="open">s${i}</span><b>b${i}</b></div>`).join('')
const html = (boot) => `<!DOCTYPE html><html><head><meta charset="UTF-8"><link rel="stylesheet" href="/lib/manifest.css"><link rel="manifest" href="/manifest.json">${boot}</head><body><main x-data="{ open: false }"><section><div><div><div><ul id="list"></ul></div></div></div></section>${rows}</main></body></html>`
const PAGES = {
  cloaked: html('<script src="/scripts/manifest.js" data-module-base="/scripts" data-alpine="/__alpine.js"></script>'),
  baseline: html('<script defer src="/__alpine.js"></script>'),
}

const server = http.createServer((req, res) => {
  const url = req.url.split('?')[0]
  if (url === '/__alpine.js') return res.end(ALPINE)
  if (url === '/manifest.json') return res.end('{}')
  if (url === '/lib/manifest.css') { res.setHeader('content-type', 'text/css'); return res.end(readFileSync(path.join(root, 'lib/manifest.css'))) }
  if (url.startsWith('/scripts/')) {
    try { res.setHeader('content-type', 'text/javascript'); return res.end(readFileSync(path.join(root, 'src', url))) } catch { res.statusCode = 404; return res.end() }
  }
  const kind = url.slice(1)
  if (PAGES[kind]) { res.setHeader('content-type', 'text/html'); return res.end(PAGES[kind]) }
  res.statusCode = 404; res.end()
}).listen(0)
const port = server.address().port
const browser = await puppeteer.launch({ headless: 'shell' })

async function restyled(kind) {
  const page = await browser.newPage()
  await page.goto(`http://127.0.0.1:${port}/${kind}`, { waitUntil: 'load' })
  await page.waitForFunction(() => window.Alpine && document.querySelector('[x-data]')?._x_dataStack)
  await new Promise((r) => setTimeout(r, 300))
  const cdp = await page.createCDPSession()
  const events = []
  cdp.on('Tracing.dataCollected', (e) => events.push(...e.value))
  const done = new Promise((r) => cdp.once('Tracing.tracingComplete', r))
  await cdp.send('Tracing.start', { categories: 'devtools.timeline,disabled-by-default-devtools.timeline', transferMode: 'ReportEvents' })
  await page.evaluate(async () => {
    const list = document.getElementById('list')
    for (let i = 0; i < 60; i++) { const li = document.createElement('li'); li.textContent = 'x' + i; list.appendChild(li); await new Promise((r) => requestAnimationFrame(r)) }
  })
  await cdp.send('Tracing.end')
  await done
  await page.close()
  return events.filter((e) => e.name === 'UpdateLayoutTree').reduce((n, e) => n + (e.args?.elementCount || 0), 0)
}

let failed = 0
const baseline = await restyled('baseline')
const cloaked = await restyled('cloaked')
const ok = cloaked <= baseline * 1.5 + 100
console.log(`${ok ? 'PASS' : 'FAIL'}  after boot, DOM insertions restyle as many elements as a page without the cloak  — ${JSON.stringify({ baseline, cloaked })}`)
if (!ok) failed++
await browser.close()
server.close()
console.log(failed ? `\n${failed} failed` : '\nall passed')
process.exit(failed ? 1 : 0)
