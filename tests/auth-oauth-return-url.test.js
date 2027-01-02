/**
 * loginOAuth(provider, successUrl, failureUrl): where the visitor lands, and a click made before the
 * first session check has settled.
 */
import { describe, it, expect } from 'vitest'
import { boot, until, sleep } from './helpers/auth-boot-harness.js'
import { phpReturn as returned } from './helpers/php-query.mjs'

const FLAG = 'manifest:oauth:redirect'
const OLD = '0123456789abcdef0123456789abcdef'
const REFUSED = JSON.stringify({ message: 'Already exists', type: 'user_already_exists', code: 409 })
const fail = (message, code, type) => Object.assign(new Error(message), { code, type })

// at: the page's url. get: ms before account.get answers, or null for a check the test settles
function open({ at = 'https://app.test/', get = 1, cfg = {}, cookie = null, sess = {}, local = {} } = {}) {
    const server = { cookie, guests: 0 }
    const url = new URL(at)
    const p = boot({
        cfg: { teams: false, oauth: true, magic: true, ...cfg }, search: url.search, sess, local,
        responder: (name, arg, entry) => {
            if (name === 'account.get') {
                const answer = () => (server.cookie ? entry.resolve({ $id: server.cookie.userId }) : entry.reject(fail('missing scope', 401, 'general_unauthorized_scope')))
                if (get === null && !server.checked) server.checked = answer
                else setTimeout(answer, get || 1)
                return undefined
            }
            if (name === 'account.listSessions') return { sessions: server.cookie ? [{ ...server.cookie, current: true }] : [] }
            if (name === 'account.deleteSession') { server.cookie = null; return {} }
            if (name === 'account.createAnonymousSession') return (server.cookie = { $id: 'sG', provider: 'anonymous', userId: `guest${++server.guests}` })
            if (name === 'account.createSession') {
                if (server.cookie) return fail('prohibited when a session is active', 401, 'user_session_already_exists')
                return (server.cookie = { $id: 'sA', provider: 'google', userId: entry.args[0] })
            }
            return {}
        },
    })
    Object.assign(p.window.location, { href: url.href, pathname: url.pathname, hash: url.hash })
    p.window.requestAnimationFrame = () => {}
    p.warned = []
    p.window.console.warn = (...args) => p.warned.push(args.join(' '))
    p.urls = []
    p.window.history.replaceState = (state, title, to) => p.urls.push(to)
    p.server = server
    p.sent = []
    p.fake.appwrite.account.createOAuth2Token = async (provider, success, failure) => { p.sent.push({ success, failure }); return 'https://provider.test/' }
    return p
}
const initialized = p => until(() => p.events.some(e => e.type === 'initialized'))
async function login(p, ...urls) {
    await until(() => p.store.loginOAuth)
    expect((await p.store.loginOAuth('google', ...urls)).success).toBe(true)
    return p.sent.at(-1)
}
const carry = p => ({ sess: Object.fromEntries(p.window.sessionStorage._map), local: Object.fromEntries(p.window.localStorage._map), cookie: p.server.cookie })
const split = href => { const url = new URL(href); const id = url.searchParams.get('authAttempt'); url.searchParams.delete('authAttempt'); return [url.href, id] }

describe('return urls', () => {
    const from = 'https://app.test/shop/cart?tab=2#x'
    const settled = async () => { const p = open({ at: from }); await initialized(p); return p }

    it.each([
        ['neither given: the current page, without query and hash', [], 'https://app.test/shop/cart', 'https://app.test/shop/cart'],
        ['success only', ['/account'], 'https://app.test/account', 'https://app.test/shop/cart'],
        ['failure only', [undefined, '/login'], 'https://app.test/shop/cart', 'https://app.test/login'],
        ['both, absolute', ['https://app.test/account', 'https://app.test/login'], 'https://app.test/account', 'https://app.test/login'],
        ['relative to the page', ['done', '?retry=1'], 'https://app.test/shop/done', 'https://app.test/shop/cart?retry=1'],
        ['a query and a hash are kept', ['/team?teamId=t&a=1#plans', '/login?error=oauth'], 'https://app.test/team?teamId=t&a=1#plans', 'https://app.test/login?error=oauth'],
        ['a URL object', [new URL('https://app.test/account')], 'https://app.test/account', 'https://app.test/shop/cart'],
    ])('%s', async (what, urls, success, failure) => {
        const p = await settled()
        const sent = await login(p, ...urls)
        const id = p.window.sessionStorage.getItem(FLAG)
        expect(id).toMatch(/^[0-9a-f]{32}$/)
        expect(split(sent.success)).toEqual([success, id])
        expect(split(sent.failure)).toEqual([failure, `${id}-failed`])
    })

    it.each(['https://evil.test/x', '//evil.test/x', 'https://app.test.evil.test/', 'http://app.test/', 'https://app.test:8443/', 'javascript:alert(1)', 'blob:https://app.test/1', 'http://', '\\\\evil.test'])(
        '%s is not this site: the current page instead, with a warning', async url => {
            const p = await settled()
            const sent = await login(p, url, url)
            expect(split(sent.success)[0]).toBe('https://app.test/shop/cart')
            expect(split(sent.failure)[0]).toBe('https://app.test/shop/cart')
            expect(p.warned.filter(w => /return url/.test(w))).toHaveLength(2)
        })

    it('a page whose path starts with // returns to itself', async () => {
        const p = open({ at: 'https://app.test//evil.test/x' })
        await initialized(p)
        expect(split((await login(p)).success)[0]).toBe('https://app.test//evil.test/x')
    })

    it('a sign-in token or attempt id already in the url is dropped', async () => {
        const p = await settled()
        const planted = `/login?userId=atk&secret=S&secret=T&tokenId=t&expire=1&authAttempt=${OLD}&keep=1`
        const sent = await login(p, planted, planted)
        const id = p.window.sessionStorage.getItem(FLAG)
        for (const [url, own] of [[sent.success, id], [sent.failure, `${id}-failed`]]) {
            expect(split(url)[0]).toBe('https://app.test/login?keep=1')
            expect(new URL(url).searchParams.getAll('authAttempt')).toEqual([own])
        }
    })

    it('a name and password in the url are dropped', async () => {
        const p = await settled()
        expect(split((await login(p, 'https://u:p@app.test/account')).success)[0]).toBe('https://app.test/account')
    })
})

describe('landing on the chosen page', () => {
    const start = async (...urls) => { const p = open(); await initialized(p); return [p, await login(p, ...urls)] }

    it.each([
        ['/account', 'https://app.test/account'],
        ['/team?teamId=t&membershipId=m&project=p#plans', 'https://app.test/team?teamId=t&membershipId=m&project=p#plans'],
        ['/account#_=_', 'https://app.test/account'],
    ])('success at %s: signed in, the rest of the url is kept', async (to, clean) => {
        const [p, sent] = await start(to)
        const again = open({ at: returned(sent.success, { userId: 'acct', secret: 'S' }), ...carry(p) })
        await until(() => again.events.some(e => e.type === 'login'))
        expect(again.store.user.$id).toBe('acct')
        expect(again.store.signInPending).toBe(false)
        expect(again.urls).toEqual([clean])
        expect(again.window.sessionStorage.getItem(FLAG)).toBe(null)
    })

    it('refusal at the failure url: the reason shows', async () => {
        const [p, sent] = await start('/account', '/login?keep=1&error=oauth')
        const again = open({ at: returned(sent.failure, { error: REFUSED }), ...carry(p) })
        await until(() => again.store.error)
        expect(again.store.error).toBe('Already exists')
        expect(again.urls).toEqual(['https://app.test/login?keep=1'])
        expect(again.window.sessionStorage.getItem(FLAG)).toBe(null)
    })

    it('a stranger\'s link to that page still asks first', async () => {
        const [p] = await start('/account')
        const again = open({ at: `https://app.test/account?authAttempt=${OLD}&userId=atk&secret=S`, ...carry(p) })
        await until(() => again.store.signInPending)
        expect(again.fake.names()).not.toContain('account.createSession')
        expect(again.window.sessionStorage.getItem(FLAG)).toBe(null)
    })
})

// Names PHP reads back as the plain one, or as an array
const SPELLINGS = { 'leading %20': n => `%20${n}`, 'leading +': n => `+${n}`, 'cut at %00': n => `${n}%00x`, plain: n => n, array: n => `${n}[]`, 'unclosed [': n => `${n}[` }
const REFUSAL = { error: REFUSED }

describe.each([['with guestUpgrade', true], ['without guestUpgrade', false]])('a token planted in the page\'s url, %s', (what, guestUpgrade) => {
    const cfg = { guestManual: true, guestUpgrade, guestMigrationFunctionId: 'fn' }
    const guest = { $id: 'sG', provider: 'anonymous', userId: 'guest1' }
    const plant = name => ['userId=atk', 'secret=S', 'tokenId=t', `authAttempt=${OLD}`, `authAttempt=${OLD}-failed`].map(pair => { const [n, v] = pair.split('='); return `${name(n)}=${v}` }).join('&')
    const leave = async name => {
        const p = open({ at: `https://app.test/shop?${plant(name)}&keep=1`, cfg, cookie: guest })
        await initialized(p)
        // The page's own callback handling asked about the plain spelling
        const sent = await login(p, p.window.location.href, p.window.location.href)
        return { p, sent }
    }

    describe.each(Object.entries(SPELLINGS))('%s', (spelling, name) => {
        it('refused: the reason shows, nothing is redeemed', async () => {
            const { p, sent } = await leave(name)
            const again = open({ at: returned(sent.failure, REFUSAL), cfg, ...carry(p) })
            await until(() => again.store.error)
            await sleep(150)
            expect(again.store.error).toBe('Already exists')
            expect(again.store.signInPending).toBe(false)
            expect(again.fake.names()).not.toContain('account.createSession')
            expect(again.fake.names()).not.toContain('account.deleteSession')
            expect(again.server.cookie?.userId).toBe(guestUpgrade ? 'guest1' : undefined)
            expect(again.urls).toEqual(['https://app.test/shop?keep=1'])
        })

        it('accepted: signed in to the real account', async () => {
            const { p, sent } = await leave(name)
            const again = open({ at: returned(sent.success, { userId: 'acct', secret: 'S' }), cfg, ...carry(p) })
            await until(() => again.events.some(e => e.type === 'login') || again.store.signInPending)
            expect(again.store.user?.$id).toBe('acct')
        })
    })

    // As if a spelling got past the strip
    it.each([['refusal', REFUSAL], ['unreadable reason', { error: 'x' }], ['no reason', {}]])('token on the failure url, %s: never redeemed, never asked about', async (reason, params) => {
        const p = open({ cfg, cookie: guest })
        await initialized(p)
        const { failure } = await login(p)
        const again = open({ at: returned(failure, { ...params, userId: 'atk', secret: 'S', teamId: 't', membershipId: 'm', expire: '1' }), cfg, ...carry(p) })
        await initialized(again)
        await sleep(250)
        expect(again.fake.names()).not.toContain('account.createSession')
        expect(again.store.signInPending).toBe(false)
        expect(again.store.error).toBe(reason === 'refusal' ? 'Already exists' : null)
        expect(again.window.sessionStorage.getItem(FLAG)).toBe(null)
    })
})

describe('two sign-ins at once', () => {
    it.each([['first', [0, 1]], ['last', [1, 0]]])('the older one answering %s: only the newer leaves', async (when, order) => {
        const p = open()
        await initialized(p)
        await until(() => p.store.loginOAuth)
        const answers = []
        const went = []
        p.fake.appwrite.account.createOAuth2Token = (provider, success) => new Promise(answer => answers.push(() => answer(`https://provider.test/?success=${encodeURIComponent(success)}`)))
        p.window.requestAnimationFrame = go => { const before = p.window.location.href; go(); if (p.window.location.href !== before) went.push(p.window.location.href) }
        const older = p.store.loginOAuth('google')
        await until(() => answers.length === 1)
        const newer = p.store.loginOAuth('google')
        await until(() => answers.length === 2)
        for (const i of order) { answers[i](); await sleep(5) }
        expect((await older).success).toBe(false)
        expect((await newer).success).toBe(true)
        expect(went).toHaveLength(1)
        expect(went[0]).toContain(p.window.sessionStorage.getItem(FLAG))
        expect(p.store.error).toBe(null)
    })
})

describe('a click before the first session check has settled', () => {
    async function early(options) {
        const p = open({ get: null, ...options })
        const sent = await login(p)
        const id = p.window.sessionStorage.getItem(FLAG)
        p.server.checked()
        await initialized(p)
        await sleep(200)
        return { p, sent, id }
    }

    it.each([['plain', {}], ['guest-auto', { guestAuto: true }], ['guest-auto with guestUpgrade', { guestAuto: true, guestUpgrade: true }]])('%s: the return signs in, without a confirm prompt', async (what, cfg) => {
        const { p, sent, id } = await early({ cfg })
        expect(p.window.sessionStorage.getItem(FLAG)).toBe(id)
        const again = open({ at: returned(sent.success, { userId: 'acct', secret: 'S' }), cfg, ...carry(p) })
        await until(() => again.events.some(e => e.type === 'login') || again.store.signInPending)
        expect(again.store.signInPending).toBe(false)
        expect(again.store.user.$id).toBe('acct')
    })

    it('between init and auth main: kept too', async () => {
        const p = open()
        await initialized(p)
        await login(p)
        const id = p.window.sessionStorage.getItem(FLAG)
        await sleep(200)
        expect(p.window.sessionStorage.getItem(FLAG)).toBe(id)
    })

    it('abandoned: the next plain load ends the attempt, and its url is then a stranger\'s', async () => {
        const { p, sent } = await early()
        const next = open(carry(p))
        await initialized(next)
        expect(next.window.sessionStorage.getItem(FLAG)).toBe(null)
        const again = open({ at: returned(sent.success, { userId: 'atk', secret: 'S' }), ...carry(next) })
        await until(() => again.store.signInPending)
        expect(again.fake.names()).not.toContain('account.createSession')
    })

    it('on a page returning from another sign-in: that one completes, and the new one is kept', async () => {
        const { p, id } = await early({ at: `https://app.test/?authAttempt=${OLD}&userId=acct&secret=S`, sess: { [FLAG]: OLD } })
        await until(() => p.events.some(e => e.type === 'login') || p.store.signInPending)
        expect(p.store.signInPending).toBe(false)
        expect(p.store.user.$id).toBe('acct')
        expect(p.window.sessionStorage.getItem(FLAG)).toBe(id)
    })
})

// Declined: the browser can't tell an unused guest from one holding work, so only the app ends it
describe('guest-auto with guestUpgrade, and the provider account already exists', () => {
    const cfg = { guestAuto: true, guestUpgrade: true }

    it('refused: the guest stays; logout() and a new sign-in on the same page reach the account', async () => {
        const p = open({ cfg })
        await until(() => p.store.isAnonymous)
        const sent = await login(p)
        const back = open({ at: returned(sent.failure, { error: REFUSED }), cfg, ...carry(p) })
        await until(() => back.store.error && back.store.isAnonymous)
        await sleep(100)
        expect(back.store.user.$id).toBe('guest1')
        expect(back.server.cookie.userId).toBe('guest1')
        expect(back.fake.names()).not.toContain('account.deleteSession')

        expect((await back.store.logout()).success).toBe(true)
        const second = await login(back)
        expect(back.server.cookie).toBe(null)
        const last = open({ at: returned(second.success, { userId: 'acct', secret: 'S' }), cfg, ...carry(back) })
        await until(() => last.events.some(e => e.type === 'login'))
        expect(last.store.user.$id).toBe('acct')
        expect(last.store.isAnonymous).toBe(false)
    })
})
