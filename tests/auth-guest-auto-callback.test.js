/**
 * guest-auto waits for a returning sign-in. The mock checks the session when a request leaves and
 * sets the cookie when its answer lands, as Appwrite and the browser do: two overlapping session
 * requests both succeed and the last answer wins.
 */
import { describe, it, expect } from 'vitest'
import { boot, until, sleep } from './helpers/auth-boot-harness.js'

const ATTEMPT = '0123456789abcdef0123456789abcdef'
const FLAG = 'manifest:oauth:redirect'
const REQUESTED = 'manifest:magic-link:requested'
const REFUSED = encodeURIComponent(JSON.stringify({ message: 'Refused by the provider', type: 'user_already_exists', code: 409 }))
const fail = (message, code, type) => Object.assign(new Error(message), { code, type })
const noSession = () => fail('User (role: guests) missing scope (account)', 401, 'general_unauthorized_scope')

// signIn / guest / get: ms before the answer lands
function visit({ search = '', secret = 'S', cfg = {}, sess = {}, local = {}, cookie = null, signIn = 20, guest = 60, get = 1, getError = null, persisted = null, guestError = null, hang = false } = {}) {
    const server = { cookie, guests: 0, overlapped: false }
    let open = 0
    const later = (entry, ms, land) => {
        if (open++) server.overlapped = true
        setTimeout(() => { open--; const answer = land(); answer instanceof Error ? entry.reject(answer) : entry.resolve(answer) }, ms)
    }
    const p = boot({
        cfg: { teams: false, oauth: true, magic: true, guestAuto: true, ...cfg }, search, sess, persisted,
        local: { 'manifest:oauth:provider': 'google', ...local },
        responder: (name, arg, entry) => {
            const active = server.cookie
            if (name === 'account.get') {
                const answer = getError?.() || (active ? { $id: active.userId } : noSession())
                setTimeout(() => (answer instanceof Error ? entry.reject(answer) : entry.resolve(answer)), get)
                return undefined
            }
            if (name === 'account.listSessions') return { sessions: active ? [{ ...active, current: true }] : [] }
            if (name === 'account.deleteSession') { server.cookie = null; return {} }
            if (/create(Anonymous)?Session$/.test(name)) {
                if (active) return fail('Creation of a session is prohibited when a session is active.', 401, 'user_session_already_exists')
                if (name === 'account.createAnonymousSession') {
                    if (guestError) return guestError
                    later(entry, guest, () => (server.cookie = { $id: `sG${++server.guests}`, provider: 'anonymous', userId: `guest${server.guests}` }))
                    return undefined
                }
                if (hang) return undefined
                later(entry, signIn, () => entry.args[1] !== secret ? fail('Invalid token passed in the request.', 401, 'user_invalid_token') : (server.cookie = { $id: 'sA', provider: 'google', userId: entry.args[0] }))
                return undefined
            }
            if (name === 'teams.list') return { total: 1, teams: active ? [{ $id: `team-${active.userId}`, name: 'T' }] : [] }
            return {}
        },
    })
    p.server = server
    p.count = name => p.fake.calls.filter(c => c.name === `account.${name}`).length
    return p
}
const oauth = (options = {}) => visit({ search: `?authAttempt=${ATTEMPT}&userId=acct&secret=S`, sess: { [FLAG]: ATTEMPT }, ...options })
const magic = (options = {}) => visit({ search: '?userId=acct&secret=S', local: { [REQUESTED]: JSON.stringify([{ u: 'acct', t: Date.now() }]) }, ...options })
const event = (p, type) => until(() => p.events.some(e => e.type === type))
const kinds = [['OAuth', oauth], ['magic link', magic]]

async function expectOneGuest(p) {
    await event(p, 'anonymous')
    await sleep(100)
    expect(p.server.guests).toBe(1)
    expect(p.server.overlapped).toBe(false)
    expect(p.server.cookie.userId).toBe('guest1')
    expect(p.store).toMatchObject({ isAuthenticated: true, isAnonymous: true })
    expect(p.store.user.$id).toBe('guest1')
}

describe.each(kinds)('%s return on a guest-auto site', (kind, open) => {
    it.each([['guest', 20, 60], ['sign-in', 60, 20]])('the account is kept, even were the %s answer last', async (last, signIn, guest) => {
        const p = open({ signIn, guest })
        await event(p, 'login')
        await sleep(100)
        expect(p.server.cookie.userId).toBe('acct')
        expect(p.count('createAnonymousSession')).toBe(0)
        expect(p.store).toMatchObject({ isAuthenticated: true, isAnonymous: false })
        expect(p.store.user.$id).toBe('acct')
    })

    it('sign-in fails: the guest is created after it, and the reason stays', async () => {
        const p = open({ secret: 'other' })
        await expectOneGuest(p)
        expect(p.count('createSession')).toBe(1)
        if (kind === 'OAuth') expect(p.store.error).toMatch(/Invalid token/)
        else expect(p.store.magicLinkExpired).toBe(true)
    })

    it('sign-in fails after ending an earlier guest session: a new guest follows', async () => {
        const p = open({ secret: 'other', cookie: { $id: 'sOld', provider: 'anonymous', userId: 'guest0' } })
        await expectOneGuest(p)
        expect(p.count('deleteSession')).toBe(1)
    })

    it('without guest-auto, a failure creates nothing', async () => {
        const p = open({ secret: 'other', cfg: { guestAuto: false, guestManual: true } })
        await until(() => p.count('createSession') === 1 && !p.store.inProgress)
        await sleep(100)
        expect(p.count('createAnonymousSession')).toBe(0)
    })

    it('the offline recheck finds no session while the sign-in is underway: no guest', async () => {
        let first = true
        const p = open({ signIn: 150, getError: () => { if (first) { first = false; return new TypeError('Failed to fetch') } } })
        await until(() => p.count('createSession') === 1)
        expect(p.store._sessionUnverified).toBe(true)
        await p.store._recheckSession()
        expect(p.store._sessionUnverified).toBe(false)
        await event(p, 'login')
        await sleep(100)
        expect(p.count('createAnonymousSession')).toBe(0)
        expect(p.server.cookie.userId).toBe('acct')
    })
})

describe('refused, expired and stray returns', () => {
    it('OAuth refused: the guest is created, and the reason stays', async () => {
        const p = visit({ search: `?authAttempt=${ATTEMPT}&error=${REFUSED}`, sess: { [FLAG]: ATTEMPT } })
        await expectOneGuest(p)
        expect(p.store.error).toBe('Refused by the provider')
    })

    it('expired link: its late session check does not drop the new guest', async () => {
        const p = visit({ search: '?expire=2026-01-01', get: 50, guest: 1 })
        await expectOneGuest(p)
        expect(p.store.magicLinkExpired).toBe(true)
    })

    it('stray link, unanswered: no guest on this page, one on the next', async () => {
        const p = visit({ search: '?userId=stranger&secret=S' })
        await until(() => p.store.signInPending)
        await sleep(100)
        expect(p.count('createAnonymousSession') + p.count('createSession')).toBe(0)
        await expectOneGuest(visit())
    })

    it('stray link carrying a wrong attempt id: asked about; declined, the guest is created', async () => {
        const p = visit({ search: `?authAttempt=${'f'.repeat(32)}&userId=stranger&secret=S`, sess: { [FLAG]: ATTEMPT } })
        await until(() => p.store.signInPending)
        p.store.cancelSignIn()
        await expectOneGuest(p)
        expect(p.count('createSession')).toBe(0)
    })

    it('declined at once by the page\'s own handler: one guest, not two', async () => {
        const p = visit({ search: '?userId=stranger&secret=S' })
        p.window.addEventListener('manifest:auth:signin-confirm', e => { e.preventDefault(); p.store.cancelSignIn() })
        await expectOneGuest(p)
        expect(p.count('createAnonymousSession')).toBe(1)
    })

    it('confirmed, then the link fails: the guest is created after it', async () => {
        const p = visit({ search: '?userId=stranger&secret=bad' })
        await until(() => p.store.signInPending)
        expect((await p.store.confirmSignIn()).success).toBe(false)
        await expectOneGuest(p)
    })

    it('a handler that throws does not block the guest', async () => {
        const p = oauth()
        p.window.ManifestAppwriteAuthCallbacks.process = async () => { throw new Error('boom') }
        await expectOneGuest(p)
    })

    it('team invite while signed out: refused, and the guest is created', async () => {
        const p = visit({ search: '?teamId=t&membershipId=m&userId=acct&secret=S', cfg: { teams: true } })
        await expectOneGuest(p)
    })
})

it('no callback: the guest request leaves as soon as init is done', async () => {
    // Slow enough that every auth module is attached by then
    const p = visit({ get: 400 })
    let sent = null
    p.window.addEventListener('manifest:auth:initialized', () => setTimeout(() => { sent = p.count('createAnonymousSession') }, 0))
    await until(() => sent !== null)
    expect(sent).toBe(1)
    await expectOneGuest(p)
})

it('no callback, Appwrite unreachable at init: no guest until the recheck finds no session', async () => {
    let first = true
    const p = visit({ getError: () => { if (first) { first = false; return new TypeError('Failed to fetch') } } })
    await event(p, 'initialized')
    await sleep(400)
    expect(p.store._sessionUnverified).toBe(true)
    expect(p.count('createAnonymousSession')).toBe(0)
    await p.store._recheckSession()
    await expectOneGuest(p)
})

describe('a page that answers the confirmation itself', () => {
    const answers = {
        'at once': (store, e) => { e.preventDefault(); store.confirmSignIn() },
        'with an inline confirm()': (store, e) => { e.preventDefault(); (() => true)() ? store.confirmSignIn() : store.cancelSignIn() },
        'in a microtask': async (store, e) => { e.preventDefault(); await null; store.confirmSignIn() },
    }
    describe.each(Object.keys(answers))('%s', how => {
        const open = options => {
            const p = visit({ search: '?userId=acct&secret=S', ...options })
            p.window.addEventListener('manifest:auth:signin-confirm', e => { answers[how](p.store, e) })
            return p
        }

        it('the account is kept', async () => {
            const p = open()
            await event(p, 'login')
            await sleep(100)
            expect(p.server.cookie.userId).toBe('acct')
            expect(p.count('createAnonymousSession')).toBe(0)
            expect(p.store.user.$id).toBe('acct')
        })

        it('a link that fails is followed by one guest', async () => {
            await expectOneGuest(open({ secret: 'other' }))
        })
    })
})

describe('the offline recheck answers before auth main starts', () => {
    // Init fails at once; auth main starts at 150 ms, the guest method is attached at 100 ms
    const early = async open => {
        let first = true
        const p = open({ guest: 120, getError: () => { if (first) { first = false; return new TypeError('Failed to fetch') } } })
        await until(() => p.store._sessionUnverified && p.store._createAnonymousSession)
        await Promise.race([p.store._recheckSession(), sleep(20)])
        return p
    }

    it.each(kinds)('%s callback in the url: no guest, handled once', async (kind, open) => {
        const p = await early(open)
        await event(p, 'login')
        await sleep(150)
        expect(p.count('createAnonymousSession')).toBe(0)
        expect(p.count('createSession')).toBe(1)
        expect(p.server.cookie.userId).toBe('acct')
    })

    it('no callback: its guest and auth main\'s are one request', async () => {
        const p = await early(visit)
        await expectOneGuest(p)
        expect(p.count('createAnonymousSession')).toBe(1)
    })
})

describe('what a failed sign-in leaves behind', () => {
    const busy = fail('Guest refused', 429, 'general_rate_limit_exceeded')
    const tried = async p => { await until(() => p.count('createAnonymousSession') === 1); await sleep(50) }

    it('its error outlives a guest that fails too', async () => {
        const p = oauth({ secret: 'other', guestError: busy })
        await tried(p)
        expect(p.store.error).toMatch(/Invalid token/)
    })

    it('an expired link stays the only reason', async () => {
        const p = magic({ secret: 'other', guestError: busy })
        await tried(p)
        expect(p.store).toMatchObject({ magicLinkExpired: true, error: null })
    })

    it('with no sign-in, the guest\'s own error shows', async () => {
        const p = visit({ guestError: busy })
        await tried(p)
        expect(p.store.error).toBe('Guest refused')
    })

    it('the next guest does not keep the ended guest\'s team', async () => {
        const p = magic({ secret: 'other', cfg: { teams: true, guestTeams: true }, signIn: 200, cookie: { $id: 'sOld', provider: 'anonymous', userId: 'guest0' } })
        await until(() => p.store.currentTeam?.$id === 'team-guest0')
        await expectOneGuest(p)
        expect(p.store.currentTeam.$id).toBe('team-guest1')
    })

    it.each(kinds)('%s that never answers: no guest on this page, one after a reload', async (kind, open) => {
        const p = open({ hang: true })
        const urls = []
        p.window.history.replaceState = (state, title, url) => urls.push(url)
        await until(() => p.count('createSession') === 1)
        await sleep(150)
        expect(p.count('createAnonymousSession')).toBe(0)
        expect(urls).toEqual(['https://app.test/'])
        await expectOneGuest(visit({ local: Object.fromEntries(p.window.localStorage._map), sess: Object.fromEntries(p.window.sessionStorage._map) }))
    })
})

describe('guestUpgrade: signing in again after an OAuth sign-in failed', () => {
    const cfg = { guestUpgrade: true }
    const guest0 = { $id: 'sOld', provider: 'anonymous', userId: 'guest0' }
    const failed = async () => {
        const p = oauth({ secret: 'other', cfg, cookie: guest0 })
        await expectOneGuest(p)
        return p
    }
    const reload = (p, options) => visit({ cfg, cookie: p.server.cookie, local: Object.fromEntries(p.window.localStorage._map), ...options })
    // The session Appwrite sees as the browser leaves for the provider
    async function login(p) {
        await until(() => p.store.loginOAuth && p.store.session)
        p.window.requestAnimationFrame = () => {}
        let seen
        p.fake.appwrite.account.createOAuth2Token = async () => { seen = p.server.cookie; return 'https://provider.test/' }
        expect((await p.store.loginOAuth('google')).success).toBe(true)
        return seen
    }

    it('the guest made after the failure is ended first', async () => {
        expect(await login(await failed())).toBe(null)
    })

    it('also after a reload', async () => {
        expect(await login(reload(await failed()))).toBe(null)
    })

    it('also when that second try was abandoned', async () => {
        const p = await failed()
        await login(p)
        const again = reload(p)
        await event(again, 'anonymous')
        expect(await login(again)).toBe(null)
    })

    it('an ordinary guest is still upgraded', async () => {
        expect(await login(visit({ cfg, cookie: guest0 }))).toMatchObject({ userId: 'guest0' })
    })

    it('a guest after a refusal, which ended nothing, is still upgraded', async () => {
        const p = visit({ cfg, cookie: guest0, search: `?authAttempt=${ATTEMPT}&error=${REFUSED}`, sess: { [FLAG]: ATTEMPT } })
        await until(() => p.store.error)
        expect(await login(p)).toMatchObject({ userId: 'guest0' })
    })

    it.each(['login', 'logout'])('%s ends it: later guests are upgraded', async type => {
        const p = await failed()
        p.window.dispatchEvent(new CustomEvent(`manifest:auth:${type}`))
        expect(await login(p)).toMatchObject({ userId: 'guest1' })
    })
})

it('a callback event without waitUntil is still handled', async () => {
    const p = visit({ cfg: { guestAuto: false } })
    await until(() => p.store.handleMagicLinkCallback && p.events.some(e => e.type === 'initialized'))
    p.window.dispatchEvent(new CustomEvent('manifest:auth:callback:magic', { detail: { userId: 'x', secret: 'S' } }))
    expect(p.store.signInPending).toBe(true)
})
