/**
 * A guest returning from OAuth with guestUpgrade, against a mock of Appwrite's token flow
 * (sessions/oauth2/redirect, sessions/token). 2.7.5 and 2.8.2 keep the guest session, so
 * createSession is refused until it ends; 1.8.0 deletes the guest session itself.
 */
import { describe, it, expect } from 'vitest'
import { boot, until, sleep } from './helpers/auth-boot-harness.js'

const asGuest = { isAuthenticated: true, isAnonymous: true, user: { $id: 'guest1' } }
const fail = (message, code, type) => Object.assign(new Error(message), { code, type })
const ATTEMPT = '0123456789abcdef0123456789abcdef'
const FLAG = 'manifest:oauth:redirect'
const REFUSED = { message: 'A user with the same id, email, or phone already exists in this project.', type: 'user_already_exists', code: 409 }

function server(version, { failing = {} } = {}) {
    const users = { guest1: { $id: 'guest1' }, other1: { $id: 'other1', email: 'o@x.test' } }
    const teams = { t1: 'guest1' }
    const log = []
    let session = { $id: 'sG', provider: 'anonymous', userId: 'guest1' }
    let token = null
    let n = 0

    // The provider's redirect. seesGuest: whether Appwrite received the guest's session with it
    const redirect = ({ seesGuest = true } = {}) => {
        const userId = seesGuest ? 'guest1' : 'other1'
        if (seesGuest) Object.assign(users.guest1, { email: 'g@x.test', name: 'G' })
        if (seesGuest && version === '1.8.0') session = null
        token = { userId, secret: `S${++n}` }
        return `?authAttempt=${ATTEMPT}&userId=${userId}&secret=${token.secret}${version === '2.8.2' ? '&tokenId=tok1' : ''}`
    }
    const respond = (name, args) => {
        const queued = failing[name]?.shift()
        if (/createSession|deleteSession/.test(name)) log.push(name.slice(8))
        if (queued) return queued
        if (name === 'account.get') return session ? users[session.userId] : fail('User (role: guests) missing scope (account)', 401, 'general_unauthorized_scope')
        if (name === 'account.listSessions') return { sessions: session ? [{ ...session, current: true }] : [] }
        if (name === 'account.getSession') return session
        if (name === 'account.deleteSession') { session = null; return {} }
        if (name === 'account.createSession') {
            if (session) return fail('Creation of a session is prohibited when a session is active.', 401, 'user_session_already_exists')
            if (!token || token.userId !== args[0] || token.secret !== args[1]) return fail('Invalid token passed in the request.', 401, 'user_invalid_token')
            token = null
            session = { $id: 'sO', provider: version === '1.8.0' ? 'oauth2' : 'google', userId: args[0] }
            return session
        }
        return {}
    }
    // templates/guest-migration-function
    const migrate = async (id, body, async_, path) => {
        log.push(path)
        let out = { ok: false }
        if (path === '/prepare' && session?.provider === 'anonymous') out = { ok: true, ticket: `T:${session.userId}` }
        if (path === '/commit' && session) {
            const from = JSON.parse(body).ticket.slice(2)
            for (const t in teams) if (teams[t] === from) teams[t] = session.userId
            out = { ok: true }
        }
        return { responseBody: JSON.stringify(out) }
    }
    return { redirect, respond, migrate, teams, log, current: () => session, signIn: s => { session = s } }
}

function page(srv, { search = '', cfg = {}, persisted = asGuest, flag = ATTEMPT } = {}) {
    const p = boot({
        cfg: { teams: false, oauth: true, guestManual: true, guestUpgrade: true, ...cfg },
        persisted, search,
        local: { 'manifest:oauth:provider': 'google' },
        sess: flag ? { [FLAG]: flag } : {},
        responder: (name, arg, entry) => srv.respond(name, entry.args),
    })
    p.fake.appwrite.functions = { createExecution: srv.migrate }
    p.urls = []
    p.window.history.replaceState = (state, title, url) => p.urls.push(url)
    p.cleared = []
    p.window.addEventListener('manifest:auth:session-cleared', e => p.cleared.push(e.detail?.reason))
    return p
}
const saved = p => JSON.parse(p.window.localStorage.getItem('manifest:auth:state'))
const loggedIn = p => until(() => p.events.some(e => e.type === 'login'))
async function reload(srv, p) {
    const again = page(srv, { persisted: saved(p), flag: false })
    await until(() => again.events.some(e => e.type === 'initialized'))
    return again
}

describe.each(['1.8.0', '2.7.5', '2.8.2'])('guest returns from OAuth, Appwrite %s', version => {
    it('upgraded in place: signed in as the same account, and still after a reload', async () => {
        const srv = server(version)
        const p = page(srv, { search: srv.redirect(), cfg: { guestMigrationFunctionId: 'fn' } })
        await loggedIn(p)
        expect(p.store).toMatchObject({ isAuthenticated: true, isAnonymous: false, error: null })
        expect(p.store.user).toMatchObject({ $id: 'guest1', email: 'g@x.test' })
        expect(p.store.getMethod()).toBe('oauth')
        expect(srv.log).toEqual(version === '1.8.0' ? ['createSession'] : ['deleteSession', 'createSession'])
        expect(p.urls).toEqual(['https://app.test/'])

        const again = await reload(srv, p)
        expect(again.store).toMatchObject({ isAuthenticated: true, isAnonymous: false })
        expect(again.store.user.$id).toBe('guest1')
    })

    it.each([[true, 'other1'], [false, 'guest1']])('another account returned, guestMigration %s: really signed in as it', async (migration, owner) => {
        const srv = server(version)
        const p = page(srv, { search: srv.redirect({ seesGuest: false }), cfg: { guestMigrationFunctionId: migration ? 'fn' : null } })
        await loggedIn(p)
        expect(p.store).toMatchObject({ isAuthenticated: true, isAnonymous: false, error: null })
        expect(p.store.user.$id).toBe('other1')
        expect(srv.current().userId).toBe('other1')
        expect(srv.teams.t1).toBe(owner)
        expect(srv.log).toEqual(migration ? ['/prepare', 'deleteSession', 'createSession', '/commit'] : ['deleteSession', 'createSession'])
        expect((await reload(srv, p)).store.user.$id).toBe('other1')
    })

    it('refused: the error shows, the url is clean and the guest stays', async () => {
        const srv = server(version)
        const p = page(srv, { search: `?keep=1&authAttempt=${ATTEMPT}-failed&error=${encodeURIComponent(JSON.stringify(REFUSED))}` })
        await until(() => p.store.error)
        await sleep(30)
        expect(p.store.error).toBe(REFUSED.message)
        expect(p.store).toMatchObject({ isAuthenticated: true, isAnonymous: true, inProgress: false })
        expect(p.store.user.$id).toBe('guest1')
        expect(p.urls).toEqual(['https://app.test/?keep=1'])
        expect(p.window.sessionStorage.getItem(FLAG)).toBe(null)
        expect(srv.log).toEqual([])
        expect(p.events.some(e => e.type === 'login')).toBe(false)
    })
})

describe('OAuth sign-in that fails after the redirect', () => {
    const unreachable = () => new TypeError('Failed to fetch')

    it('a passing outage is retried', async () => {
        const srv = server('2.8.2', { failing: { 'account.createSession': [unreachable()] } })
        const p = page(srv, { search: srv.redirect() })
        await loggedIn(p)
        expect(p.store.user.$id).toBe('guest1')
        expect(p.store.isAnonymous).toBe(false)
        expect(srv.log).toEqual(['deleteSession', 'createSession', 'createSession'])
    })

    it('guest session ended, token spent: signed out with an error, not half signed in', async () => {
        const srv = server('2.8.2')
        const p = page(srv, { search: srv.redirect().replace(/secret=\w+/, 'secret=bad') })
        await until(() => p.cleared.length)
        expect(p.cleared).toEqual(['oauth-failed'])
        expect(p.store).toMatchObject({ isAuthenticated: false, isAnonymous: false, user: null, session: null })
        expect(p.store.error).toMatch(/Invalid token/)
        expect(saved(p).isAuthenticated).toBe(false)
        expect(p.events.some(e => e.type === 'login')).toBe(false)
    })

    it('guest session could not be ended: still a guest, with an error', async () => {
        const srv = server('2.8.2', { failing: { 'account.deleteSession': [1, 2, 3].map(() => fail('Server Error', 500, 'general_unknown')) } })
        const p = page(srv, { search: srv.redirect({ seesGuest: false }) })
        await until(() => p.store.error, 5000)
        expect(p.store).toMatchObject({ isAuthenticated: true, isAnonymous: true })
        expect(p.store.user.$id).toBe('guest1')
        expect(p.cleared).toEqual([])
        expect(p.events.some(e => e.type === 'login')).toBe(false)
    })
})

describe('OAuth return while signed in to an account', () => {
    const signedIn = { isAuthenticated: true, isAnonymous: false, user: { $id: 'guest1' } }
    const start = (options) => {
        const srv = server('2.8.2')
        const search = srv.redirect(options)
        srv.signIn({ $id: 'sE', provider: 'email', userId: 'guest1' })
        return { srv, p: page(srv, { search, persisted: signedIn }) }
    }

    it('provider linked to it: stays signed in', async () => {
        const { p, srv } = start()
        await loggedIn(p)
        expect(p.store.user.$id).toBe('guest1')
        expect(p.store.error).toBe(null)
        expect(srv.log).toEqual(['createSession'])
    })

    it('another account returned: an error, and the session is kept', async () => {
        const { p, srv } = start({ seesGuest: false })
        await until(() => p.store.error)
        expect(p.store).toMatchObject({ isAuthenticated: true, isAnonymous: false })
        expect(p.store.user.$id).toBe('guest1')
        expect(srv.current().$id).toBe('sE')
        expect(p.events.some(e => e.type === 'login')).toBe(false)
    })
})

describe('answers lost after the redirect', () => {
    const lost = () => new TypeError('Failed to fetch')

    it('the guest session ended but its answer was lost, then the token is refused: signed out, not still a guest', async () => {
        const srv = server('2.8.2')
        const search = srv.redirect({ seesGuest: false }).replace(/secret=\w+/, 'secret=bad')
        const respond = srv.respond
        let dropped = false
        srv.respond = (name, args) => {
            // Appwrite answers 401 to a delete without a session
            if (name === 'account.deleteSession' && !srv.current()) return fail('User (role: guests) missing scope (account)', 401, 'general_unauthorized_scope')
            const answer = respond(name, args)
            if (name === 'account.deleteSession' && !dropped) { dropped = true; return lost() }
            return answer
        }
        const p = page(srv, { search })
        await until(() => p.cleared.length)
        expect(p.store).toMatchObject({ isAuthenticated: false, isAnonymous: false, user: null })
        expect(p.store.error).toMatch(/Invalid token/)
    })

    it.each([['unreachable', lost], ['rate limited', () => fail('Rate limit', 429, 'general_rate_limit_exceeded')]])('session created, account.get %s: signed in, and the teams still move', async (what, error) => {
        const srv = server('2.8.2')
        const search = srv.redirect({ seesGuest: false })
        const respond = srv.respond
        srv.respond = (name, args) => (name === 'account.get' && srv.current()?.provider === 'google' ? error() : respond(name, args))
        const p = page(srv, { search, cfg: { guestMigrationFunctionId: 'fn' } })
        await until(() => p.events.some(e => e.type === 'login'), 5000)
        expect(p.store).toMatchObject({ isAuthenticated: true, isAnonymous: false, error: null })
        expect(p.store.user.$id).toBe('other1')
        expect(srv.teams.t1).toBe('other1')
        expect(p.cleared).toEqual([])
    })

    it('the rest of the account follows once Appwrite answers again', async () => {
        const srv = server('2.8.2')
        const search = srv.redirect({ seesGuest: false })
        const respond = srv.respond
        let misses = 4 // the refetch asks once at once
        srv.respond = (name, args) => (name === 'account.get' && srv.current()?.provider === 'google' && misses-- > 0 ? lost() : respond(name, args))
        const p = page(srv, { search })
        await until(() => p.events.some(e => e.type === 'login'), 5000)
        expect(p.store.user).toEqual({ $id: 'other1' })
        await until(() => p.store.user.email === 'o@x.test', 7000)
        expect(saved(p).user.email).toBe('o@x.test')
    }, 15000)
})

describe('loginOAuth names each attempt', () => {
    async function begin() {
        const p = page(server('2.8.2'), { flag: null })
        await until(() => p.store.isAnonymous && p.store.loginOAuth && p.store._appwrite)
        p.window.location.href = 'https://app.test/account?tab=2#x'
        const sent = []
        p.fake.appwrite.account.createOAuth2Token = async (...args) => { sent.push(args) }
        await p.store.loginOAuth('google')
        await p.store.loginOAuth('google')
        return { p, sent }
    }

    it('a random id, held by the tab and sent in both return urls', async () => {
        const { p, sent } = await begin()
        const ids = sent.map(([, success, failure]) => {
            expect(failure).toBe(`${success}-failed`)
            const url = new URL(success)
            expect(url.origin + url.pathname).toBe('https://app.test/account')
            return url.searchParams.get('authAttempt')
        })
        expect(ids[0]).toMatch(/^[0-9a-f]{32}$/)
        expect(ids[1]).not.toBe(ids[0])
        expect(p.window.sessionStorage.getItem(FLAG)).toBe(ids[1])
    })
})

describe('a stranger\'s sign-in link opened while a sign-in is pending', () => {
    const cfg = { guestMigrationFunctionId: 'fn' }
    const link = (srv, attempt) => srv.redirect({ seesGuest: false }).replace(`authAttempt=${ATTEMPT}&`, attempt == null ? '' : `authAttempt=${attempt}&`)

    it.each([
        ['no id', null, ATTEMPT],
        ['a wrong id', 'f'.repeat(32), ATTEMPT],
        ['an attempt started by an older version', null, 'true'],
        ['an older version\'s value sent as the id', 'true', 'true'],
    ])('%s: it asks first, and the guest is untouched', async (what, attempt, flag) => {
        const srv = server('2.8.2')
        const p = page(srv, { search: link(srv, attempt), cfg, flag })
        await until(() => p.store.signInPending === true)
        await sleep(50)
        expect(srv.log).toEqual([])
        expect(p.store).toMatchObject({ isAuthenticated: true, isAnonymous: true })
        expect(p.store.user.$id).toBe('guest1')
        expect(srv.current().userId).toBe('guest1')
        expect(srv.teams.t1).toBe('guest1')
        expect(p.urls).toEqual(['https://app.test/'])
        expect(p.window.sessionStorage.getItem(FLAG)).toBe(null)
    })

    it('confirmed by the visitor: signs in as with a magic link, and the teams do not move', async () => {
        const srv = server('2.8.2')
        const p = page(srv, { search: link(srv, null), cfg })
        await until(() => p.store.signInPending === true)
        expect((await p.store.confirmSignIn()).success).toBe(true)
        expect(srv.log).toEqual(['deleteSession', 'createSession'])
        expect(srv.teams.t1).toBe('guest1')
    })

    it('an id is used once', async () => {
        const srv = server('2.8.2')
        const search = srv.redirect()
        const p = page(srv, { search })
        await loggedIn(p)
        expect(p.window.sessionStorage.getItem(FLAG)).toBe(null)
    })
})

describe('an `error` param that is not this sign-in\'s refusal', () => {
    it.each([
        ['no sign-in was started here', `error=${encodeURIComponent(JSON.stringify(REFUSED))}`, null],
        ['a stranger\'s text while a sign-in is pending', `error=${encodeURIComponent(JSON.stringify(REFUSED))}`, ATTEMPT],
        ['an attempt started by an older version', `error=${encodeURIComponent(JSON.stringify(REFUSED))}`, 'true'],
        ['the param is the app\'s own', `authAttempt=${ATTEMPT}-failed&error=not_found`, ATTEMPT],
        ['it came with the success url', `authAttempt=${ATTEMPT}&error=${encodeURIComponent(JSON.stringify(REFUSED))}`, ATTEMPT],
    ])('%s: left alone', async (what, search, flag) => {
        const p = page(server('2.8.2'), { search: `?${search}`, flag })
        await until(() => p.events.some(e => e.type === 'initialized'))
        await sleep(250)
        expect(p.store.error).toBe(null)
        expect(p.store.isAnonymous).toBe(true)
        expect(p.urls).toEqual([])
        expect(p.window.sessionStorage.getItem(FLAG)).toBe(null)
    })
})
