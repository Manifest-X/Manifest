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
function visit({ search = '', secret = 'S', cfg = {}, sess = {}, local = {}, cookie = null, signIn = 20, guest = 60, get = 1, getError = null, persisted = null } = {}) {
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
                    later(entry, guest, () => (server.cookie = { $id: `sG${++server.guests}`, provider: 'anonymous', userId: `guest${server.guests}` }))
                    return undefined
                }
                later(entry, signIn, () => entry.args[1] !== secret ? fail('Invalid token passed in the request.', 401, 'user_invalid_token') : (server.cookie = { $id: 'sA', provider: 'google', userId: entry.args[0] }))
                return undefined
            }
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
