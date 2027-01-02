/**
 * OAuth return urls and a click before the first session check, in real Chromium with real navigations.
 * The built auth module runs against a local stand-in for Appwrite and the provider.
 *
 * Run: node tests/e2e/auth-oauth-return.e2e.mjs
 */
import http from 'http'
import { readFileSync } from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'
import puppeteer from 'puppeteer'
import { phpReturn } from '../helpers/php-query.mjs'

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const FILES = {
    '/auth.js': process.env.AUTH_LIB || path.join(ROOT, 'lib/manifest.appwrite.auth.js'),
    '/alpine.js': path.join(ROOT, 'node_modules/alpinejs/dist/cdn.min.js'),
}
const SDK = `
const read = () => JSON.parse(localStorage.getItem('server') || 'null')
const refuse = (message, type) => { throw Object.assign(new Error(message), { code: 401, type }) }
class Client { setEndpoint() { return this } setProject() { return this } }
class Teams { async list() { return { total: 0, teams: [] } } }
class Account {
  async get() {
    const wait = Number(sessionStorage.getItem('slow') || 0)
    sessionStorage.removeItem('slow')
    if (wait) await new Promise(r => setTimeout(r, wait))
    return read() ? { $id: read().userId } : refuse('missing scope', 'general_unauthorized_scope')
  }
  async listSessions() { return { sessions: read() ? [{ ...read(), current: true }] : [] } }
  async deleteSession() { localStorage.removeItem('server'); return {} }
  async createSession(userId, secret) {
    if (read()) refuse('prohibited when a session is active', 'user_session_already_exists')
    if (secret !== 'S') refuse('Invalid token', 'user_invalid_token')
    const session = { $id: 's1', provider: 'google', userId }
    localStorage.setItem('server', JSON.stringify(session))
    return session
  }
  createOAuth2Token(provider, success, failure) {
    return location.origin + '/provider?' + new URLSearchParams({ success, failure, refuse: provider === 'refusing' ? '1' : '' })
  }
}
window.Appwrite = { Client, Account, Teams, ID: { unique: () => 'id' }, Query: {} }
`
const PAGE = `<!DOCTYPE html><html><head><meta charset="UTF-8"><link rel="manifest" href="/manifest.json">
<script>${SDK}</script><script src="/auth.js"></script><script defer src="/alpine.js"></script></head><body x-data></body></html>`
const MANIFEST = JSON.stringify({ appwrite: { endpoint: 'http://localhost/v1', projectId: 'p', auth: { methods: ['oauth', 'magic', 'guest-manual'], guestUpgrade: true } } })

const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://localhost')
    const send = (type, body) => { res.writeHead(200, { 'content-type': type, 'cache-control': 'no-store' }); res.end(body) }
    if (url.pathname === '/favicon.ico') { res.writeHead(404); return res.end() }
    if (url.pathname === '/manifest.json') return send('application/json', MANIFEST)
    if (FILES[url.pathname]) return send('text/javascript', readFileSync(FILES[url.pathname]))
    if (url.pathname === '/provider') {
        const refused = !!url.searchParams.get('refuse')
        const params = refused ? { error: JSON.stringify({ message: 'Already exists', type: 'user_already_exists', code: 409 }) } : { userId: 'acct', secret: 'S' }
        res.writeHead(302, { location: phpReturn(url.searchParams.get(refused ? 'failure' : 'success'), params) })
        return res.end()
    }
    send('text/html', PAGE)
})
await new Promise(r => server.listen(0, 'localhost', r))
const BASE = `http://localhost:${server.address().port}`

const failures = []
const check = (name, ok, detail) => {
    console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${ok || detail === undefined ? '' : ' :: ' + JSON.stringify(detail)}`)
    if (!ok) failures.push(name)
}

const browser = await puppeteer.launch({ headless: 'shell' })
// One sign-in in a fresh profile: where it lands and what the visitor sees
async function signIn({ slow = 0, provider = 'google', urls = [], at = '/shop?tab=2#x', guest = false }) {
    const context = await browser.createBrowserContext()
    const page = await context.newPage()
    await page.goto(`${BASE}/alpine.js`)
    await page.evaluate((ms, guest) => {
        if (ms) sessionStorage.setItem('slow', ms)
        if (guest) localStorage.setItem('server', JSON.stringify({ $id: 'sG', provider: 'anonymous', userId: 'guest1' }))
    }, slow, guest)
    await page.goto(`${BASE}${at}`, { waitUntil: 'load' })
    await page.waitForFunction(early => { const s = window.Alpine?.store('auth'); return s?.loginOAuth && (early || s._initialized) }, { polling: 10 }, !!slow)
    const initialized = await page.evaluate(() => Alpine.store('auth')._initialized)
    if (slow) {
        // The provider's page is slower than the session check, which settles on the page being left
        await page.evaluate((provider, urls) => {
            window.requestAnimationFrame = go => setTimeout(go, 800)
            Alpine.store('auth').loginOAuth(provider, ...urls)
        }, provider, urls)
    } else {
        await page.evaluate((provider, urls) => { Alpine.store('auth').loginOAuth(provider, ...urls) }, provider, urls)
    }
    await page.waitForFunction(() => { const s = window.Alpine?.store('auth'); return performance.getEntriesByType('navigation')[0].redirectCount && s?._initialized && (s.error || s.signInPending || (s.user && !s.isAnonymous)) }, { timeout: 10000 })
    const seen = await page.evaluate(() => { const s = Alpine.store('auth'); return { url: location.href, user: s.user?.$id || null, error: s.error, asked: s.signInPending, flag: sessionStorage.getItem('manifest:oauth:redirect') } })
    await context.close()
    return { ...seen, url: seen.url.replace(BASE, ''), initialized }
}
const same = (got, want) => Object.keys(want).every(k => got[k] === want[k])
try {
    const ok = { user: 'acct', error: null, asked: false, flag: null }
    const cases = [
        ['no urls: back on the page, signed in', {}, { ...ok, url: '/shop' }],
        ['successUrl: lands there, query and hash kept', { urls: ['/team?teamId=t#plans'] }, { ...ok, url: '/team?teamId=t#plans' }],
        ['off-site successUrl: back on the page', { urls: ['https://evil.test/x'] }, { ...ok, url: '/shop' }],
        ['failureUrl: lands there with the reason', { provider: 'refusing', urls: ['/team', '/login?keep=1'] }, { user: null, error: 'Already exists', asked: false, flag: null, url: '/login?keep=1' }],
        ['a click before the session check settles: signed in, not asked', { slow: 500 }, { ...ok, url: '/shop', initialized: false }],
        ...['%20userId=atk&%20secret=S', '+userId=atk&+secret=S', 'userId%00x=atk&secret%00x=S'].map(query => [
            `a token planted as ${query}, refused: still the guest`,
            { at: `/shop?${query}`, guest: true, provider: 'refusing', urls: [`/shop?${query}`, `/shop?${query}`] },
            { user: 'guest1', error: 'Already exists', asked: false, flag: null, url: '/shop' },
        ]),
    ]
    for (const [name, options, want] of cases) {
        const got = await signIn(options)
        check(name, same(got, want), got)
    }
} finally {
    await browser.close()
    server.close()
}
console.log(failures.length ? `\n${failures.length} failed` : '\nAll passed')
process.exit(failures.length ? 1 : 0)
