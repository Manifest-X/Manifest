/**
 * Language of Auth emails in real Chrome: the built modules and the real Appwrite Web SDK against a
 * stand-in API on another origin, with the CORS headers of Appwrite 2.8.2 (app/config/cors.php).
 * 1. code, link, invite, password reset and verification requests carry the page's language;
 * 2. they follow $locale.set, and <html lang> alone when there is no localization module;
 * 3. a language Appwrite lacks sends no header; the header costs no request of its own.
 *
 * Run: npm run build && node tests/e2e/auth-locale.e2e.mjs
 * LOC_SRC=<dir> serves another src/ (e.g. the old tree, to see it fail). APPWRITE_SDK=<file> serves a local SDK.
 */
import http from 'http'
import path from 'path'
import { readFileSync, existsSync } from 'fs'
import { fileURLToPath } from 'url'
import puppeteer from 'puppeteer'

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const src = process.env.LOC_SRC || path.join(root, 'src')
const SDK = process.env.APPWRITE_SDK
  ? readFileSync(process.env.APPWRITE_SDK)
  : Buffer.from(await (await fetch('https://cdn.jsdelivr.net/npm/appwrite@30.1.0/dist/iife/sdk.js')).arrayBuffer())
const ALPINE = path.join(root, 'node_modules/alpinejs/dist/cdn.min.js')

const listen = (handler) => new Promise(r => { const s = http.createServer(handler); s.listen(0, '127.0.0.1', () => r(s)) })

// API
let log = []
const ALLOWED = 'Accept, Origin, Cookie, Set-Cookie, Content-Type, Content-Range, X-Appwrite-Project, X-Appwrite-Key, X-Appwrite-Locale, X-Appwrite-Mode, X-Appwrite-JWT, X-Appwrite-Response-Format, X-SDK-Version, X-SDK-Name, X-SDK-Language, X-SDK-Platform, X-Fallback-Cookies'
const user = { $id: 'u1', name: 'Ada', email: 'ada@example.com', emailVerification: true, prefs: {}, labels: [] }
let signedIn = false
const api = await listen((req, res) => {
  const p = new URL(req.url, 'http://x').pathname
  log.push({ method: req.method, path: p, locale: req.headers['x-appwrite-locale'] ?? null })
  const cors = { 'access-control-allow-origin': req.headers.origin || '*', 'access-control-allow-credentials': 'true', 'access-control-allow-headers': ALLOWED, 'access-control-allow-methods': 'GET, POST, PUT, PATCH, DELETE', 'access-control-max-age': '86400' }
  const send = (code, body) => { res.writeHead(code, { ...cors, 'content-type': 'application/json' }); res.end(JSON.stringify(body)) }
  if (req.method === 'OPTIONS') { res.writeHead(204, cors); return res.end() }
  if (p === '/v1/account') return signedIn ? send(200, user) : send(401, { message: 'missing scope', code: 401, type: 'general_unauthorized_scope' })
  if (p === '/v1/account/sessions') return send(200, { total: 1, sessions: [{ $id: 's1', userId: 'u1', provider: 'email', current: true }] })
  if (p === '/v1/teams') return send(200, { total: 0, teams: [] })
  if (p.endsWith('/prefs')) return send(200, {})
  send(req.method === 'POST' ? 201 : 200, { $id: 'x', userId: 'u1', secret: '', roles: ['owner'], total: 0, memberships: [], identities: [] })
})

// Site
const MODULES = { full: 'localization,appwrite-auth', bare: 'appwrite-auth' }
const html = (q) => `<!DOCTYPE html><html lang="${q.get('lang')}"><head><meta charset="UTF-8"><title>auth</title>
<link rel="manifest" href="/manifest.json"><script src="/sdk.js"></script>
<script src="/scripts/manifest.js" data-module-base="/scripts" data-alpine="/alpine.js" data-modules="${MODULES[q.get('m')]}"></script>
</head><body x-data><input type="email" value="ada@example.com"></body></html>`
const manifest = JSON.stringify({
  name: 'auth',
  data: { strings: { en: '/en.json', fr: '/fr.json', 'pt-BR': '/pt.json', ar: '/ar.json', tlh: '/tlh.json' } },
  appwrite: { endpoint: `http://127.0.0.1:${api.address().port}/v1`, projectId: 'p1', auth: { methods: ['magic', 'otp'], teams: {} } },
})
const type = (p) => p.endsWith('.json') ? 'application/json' : p.endsWith('.css') ? 'text/css' : 'text/javascript'
const site = await listen((req, res) => {
  const u = new URL(req.url, 'http://x')
  const ok = (t, b) => { res.writeHead(200, { 'content-type': t, 'cache-control': 'no-store' }); res.end(b) }
  if (u.pathname === '/manifest.json') return ok('application/json', manifest)
  if (u.pathname === '/sdk.js') return ok('text/javascript', SDK)
  if (u.pathname === '/alpine.js') return ok('text/javascript', readFileSync(ALPINE))
  if (/^\/(en|fr|pt|ar|tlh)\.json$/.test(u.pathname)) return ok('application/json', '{"a":"b"}')
  if (u.pathname.startsWith('/scripts/')) { const f = path.join(src, u.pathname); if (existsSync(f)) return ok(type(f), readFileSync(f)) }
  if (u.searchParams.get('m')) return ok('text/html', html(u.searchParams))
  res.writeHead(404); res.end()
})

const failures = []
const check = (name, ok, detail) => { console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail === undefined ? '' : ' :: ' + JSON.stringify(detail)}`); if (!ok) failures.push(name) }
const browser = await puppeteer.launch({ headless: 'shell', args: ['--no-sandbox'] })

async function open(lang, m) {
  log = []
  const ctx = await browser.createBrowserContext()
  const page = await ctx.newPage()
  page.errors = []
  page.on('pageerror', e => page.errors.push(e.message))
  page.on('console', c => { if (/CORS/.test(c.text())) page.errors.push(c.text()) })
  await page.goto(`http://127.0.0.1:${site.address().port}/?m=${m}&lang=${lang}`)
  await page.waitForFunction(() => { const s = window.Alpine?.store('auth'); return s?._initialized && s.sendEmailOTP && s.createMagicLink && s.inviteMember }, { timeout: 15000 })
  if (m === 'full') await page.waitForFunction(() => window.Alpine.store('locale')?.available?.length > 1, { timeout: 15000 })
  // Boot has gone quiet
  for (let n = -1; n !== log.length;) { n = log.length; await new Promise(r => setTimeout(r, 700)) }
  return page
}
// Runs in the page, then returns what the API saw of it
async function sent(page, fn, arg) {
  const from = log.length
  await page.evaluate(fn, arg)
  await new Promise(r => setTimeout(r, 150))
  return log.slice(from).filter(r => r.method === 'POST').map(r => `${r.method} ${r.path} ${r.locale}`)
}
const code = () => window.Alpine.store('auth').createEmailOTP('ada@example.com')
const link = () => window.Alpine.store('auth').createMagicLink('ada@example.com')
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)

try {
  let page = await open('en', 'full')
  let r = await sent(page, code)
  check('a code is asked for in the page\'s language', same(r, ['POST /v1/account/tokens/email en']), r)
  r = await sent(page, async () => { const l = window.Alpine.evaluate(document.body, '$locale'); l.set('pt-BR'); await window.Alpine.store('auth').createEmailOTP('ada@example.com') })
  check('$locale.set and a code in the same tick', same(r, ['POST /v1/account/tokens/email pt-br']), r)
  r = await sent(page, link)
  check('a sign-in link after the switch', same(r, ['POST /v1/account/tokens/magic-url pt-br']), r)
  r = await sent(page, async () => { const { account } = await window.ManifestAppwriteAuthConfig.getAppwriteClient(); await account.createRecovery('ada@example.com', location.origin); await account.createVerification(location.origin) })
  check('password reset and verification through the shared client', r.length === 2 && r.every(x => x.endsWith(' pt-br')), r)
  await page.evaluate(() => window.Alpine.evaluate(document.body, '$locale').set('ar'))
  r = await sent(page, code)
  check('Arabic goes out as a code Appwrite has', same(r, ['POST /v1/account/tokens/email ar-eg']), r)
  await page.evaluate(() => window.Alpine.evaluate(document.body, '$locale').set('tlh'))
  r = await sent(page, code)
  check('a language Appwrite lacks sends no header', same(r, ['POST /v1/account/tokens/email null']), r)
  check('no CORS or page errors', page.errors.length === 0, page.errors)

  signedIn = true
  page = await open('fr', 'full')
  r = await sent(page, () => window.Alpine.store('auth').inviteMember('t1', ['owner'], 'bob@example.com'))
  check('an invitation', r.includes( 'POST /v1/teams/t1/memberships fr'), r)
  signedIn = false

  page = await open('de-AT', 'bare')
  const boot = log.filter(x => x.path !== '/v1/realtime').map(x => `${x.method} ${x.path}`).sort()
  r = await sent(page, code)
  check('without the localization module: <html lang>', same(r, ['POST /v1/account/tokens/email de-at']), r)
  await page.evaluate(() => { document.documentElement.lang = 'fr-SN' })
  r = await sent(page, code)
  check('without it, a switch made by the page itself', same(r, ['POST /v1/account/tokens/email fr']), r)
  await page.evaluate(async () => { (await window.ManifestAppwriteAuthConfig.getAppwriteClient()).client.setLocale('fr'); document.documentElement.lang = 'de' })
  r = await sent(page, code)
  check("the site's own setLocale stays", same(r, ['POST /v1/account/tokens/email fr']), r)
  page = await open('', 'bare')
  const silent = log.filter(x => x.path !== '/v1/realtime').map(x => `${x.method} ${x.path}`).sort()
  check('the header adds no request at boot', same(boot, silent), { with: boot, without: silent })
  r = await sent(page, code)
  check('no <html lang>, no header', same(r, ['POST /v1/account/tokens/email null']), r)
} finally {
  await browser.close()
  api.close(); site.close()
}
console.log(failures.length ? `\n${failures.length} failed` : '\nall passed')
process.exit(failures.length ? 1 : 0)
