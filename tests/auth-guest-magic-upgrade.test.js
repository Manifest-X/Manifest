/**
 * A guest signing in by magic link, against a mock of Appwrite 2.7.5 / 2.8.2 (tokens/magic-url,
 * sessions/token). Appwrite creates an account with the requested id for a new email, so the
 * guest's own id is refused; the guest's teams move by migration ticket instead.
 */
import { describe, it, expect } from 'vitest'
import { boot, until } from './helpers/auth-boot-harness.js'

const KEY = 'manifest:magic-link:requested'
const asGuest = { isAuthenticated: true, isAnonymous: true, user: { $id: 'guest1' } }
const fail = (message, code, type) => Object.assign(new Error(message), { code, type })

function server(version, { prepare, commit } = {}) {
    const users = { guest1: { $id: 'guest1' }, old1: { $id: 'old1', email: 'old@x.test' } }
    const teams = { t1: 'guest1' }
    const tokens = {}
    const log = []
    let session = { $id: 'sG', provider: 'anonymous', userId: 'guest1' }
    let n = 0

    const requestLink = (userId, email) => {
        log.push(['request', userId])
        const id = userId === 'unique()' ? `u${++n}` : userId
        let owner = Object.values(users).find(u => u.email === email)
        if (!owner) {
            if (users[id]) throw fail('A user with the same id, email, or phone already exists in this project.', 409, 'user_already_exists')
            owner = users[id] = { $id: id, email }
        }
        const token = { $id: `tok${++n}`, owner: owner.$id, secret: `S${n}` }
        tokens[token.$id] = token
        const search = version === '2.8.2'
            ? `?userId=${owner.$id}&tokenId=${token.$id}&secret=${token.secret}&project=p`
            : `?userId=${owner.$id}&secret=${token.secret}&project=p`
        // 2.8 echoes the requested id, never the existing account's
        return { search, answer: { $id: token.$id, userId: version === '2.8.2' ? id : owner.$id, secret: '' } }
    }
    const respond = (name, args) => {
        if (name === 'account.get') return session ? users[session.userId] : fail('User (role: guests) missing scope (account)', 401, 'general_unauthorized_scope')
        if (name === 'account.listSessions') return { sessions: session ? [{ ...session, current: true }] : [] }
        if (name === 'account.getSession') return session
        if (name === 'account.deleteSession') { log.push(['deleteSession']); session = null; return {} }
        if (name === 'account.createSession') {
            const [id, secret] = args
            log.push(['createSession'])
            if (session) return fail('Creation of a session is prohibited when a session is active.', 401, 'user_session_already_exists')
            const token = Object.values(tokens).find(t => t.secret === secret && (t.owner === id || (version === '2.8.2' && t.$id === id)))
            if (!token) return fail('Invalid token passed in the request.', 401, 'user_invalid_token')
            delete tokens[token.$id]
            session = { $id: 'sM', provider: 'magic-url', userId: token.owner }
            return session
        }
        return {}
    }
    // templates/guest-migration-function
    const migrate = async (id, body, async_, path) => {
        log.push([path])
        const me = session?.userId
        const broken = path === '/prepare' ? prepare : commit
        if (broken instanceof Error) throw broken
        if (broken) return { responseBody: JSON.stringify(broken) }
        let out = { ok: false }
        if (path === '/prepare' && me && !users[me].email) out = { ok: true, ticket: `T:${me}` }
        if (path === '/commit' && me) {
            const from = JSON.parse(body).ticket.slice(2)
            for (const t in teams) if (teams[t] === from) teams[t] = me
            delete users[from]
            out = { ok: true }
        }
        return { responseBody: JSON.stringify(out) }
    }
    return { requestLink, respond, migrate, teams, log, steps: () => log.map(l => l[0]).filter(s => s !== 'request') }
}

function page(srv, { search = '', cfg = {}, local = {}, persisted = asGuest } = {}) {
    const p = boot({
        cfg: { teams: false, magic: true, guestManual: true, guestUpgrade: true, guestMigrationFunctionId: 'fn', ...cfg },
        persisted, search, local,
        responder: (name, arg, entry) => srv.respond(name, entry.args),
    })
    p.warnings = []
    p.window.console.warn = m => p.warnings.push(String(m))
    p.fake.appwrite.functions = { createExecution: srv.migrate }
    p.fake.appwrite.account.createMagicURLToken = async (id, email) => {
        const { search, answer } = srv.requestLink(id, email)
        p.link = search
        return answer
    }
    return p
}
const ready = p => until(() => p.store.isAnonymous && p.store.session && typeof p.store.createMagicLink === 'function' && p.store._appwrite)

async function request(srv, email, opts) {
    const p = page(srv, opts)
    await ready(p)
    const result = await p.store.createMagicLink(email)
    return { p, result, local: { [KEY]: p.window.localStorage.getItem(KEY) } }
}

describe.each(['2.7.5', '2.8.2'])('guest signs in by magic link, Appwrite %s', version => {
    it.each([['new', 'new@x.test'], ['existing', 'old@x.test']])('%s email: the link is sent, signs in and carries the guest teams', async (kind, email) => {
        const srv = server(version)
        const { p, result, local } = await request(srv, email)
        expect(result.error).toBeUndefined()
        expect(result.success).toBe(true)
        expect(srv.log[0]).toEqual(['request', 'unique()'])
        expect(p.warnings).toEqual([])

        const back = page(srv, { search: p.link, local })
        await until(() => back.events.some(e => e.type === 'login'))
        expect(back.store.signInPending).toBe(false)
        expect(back.store.isAnonymous).toBe(false)
        expect(back.store.user.email).toBe(email)
        expect(srv.steps()).toEqual(['/prepare', 'deleteSession', 'createSession', '/commit'])
        expect(srv.teams.t1).toBe(back.store.user.$id)
    })

    it('without guestMigration: warns when the link is requested, and still signs in', async () => {
        const srv = server(version)
        const cfg = { guestMigrationFunctionId: null }
        const { p, result, local } = await request(srv, 'new@x.test', { cfg })
        expect(result.success).toBe(true)
        expect(p.warnings.some(w => /guestMigration/.test(w))).toBe(true)

        const back = page(srv, { search: p.link, local, cfg })
        await until(() => back.events.some(e => e.type === 'login'))
        expect(back.store.user.email).toBe('new@x.test')
        expect(srv.steps()).toEqual(['deleteSession', 'createSession'])
    })

    it('guestMigration alone (guestUpgrade off) carries the teams too', async () => {
        const srv = server(version)
        const cfg = { guestUpgrade: false }
        const { p, local } = await request(srv, 'new@x.test', { cfg })
        const back = page(srv, { search: p.link, local, cfg })
        await until(() => back.events.some(e => e.type === 'login'))
        expect(srv.steps()).toEqual(['/prepare', 'deleteSession', 'createSession', '/commit'])
        expect(srv.teams.t1).toBe(back.store.user.$id)
    })

    it.each([
        ['throws', new Error('function timed out')],
        ['is refused', { ok: false, error: 'caller is not a guest account' }],
        ['has no ticket (guest without teams)', { ok: true, ticket: null, teams: [] }],
    ])('/prepare %s: signs in, commits nothing', async (what, prepare) => {
        const srv = server(version, { prepare })
        const { p, local } = await request(srv, 'new@x.test')
        const back = page(srv, { search: p.link, local })
        await until(() => back.events.some(e => e.type === 'login'))
        expect(back.store.user.email).toBe('new@x.test')
        expect(srv.steps()).toEqual(['/prepare', 'deleteSession', 'createSession'])
        expect(srv.teams.t1).toBe('guest1')
    })

    it.each([
        ['throws', new Error('function timed out')],
        ['is refused', { ok: false, error: 'invalid or expired ticket' }],
    ])('/commit %s: still signed in, no error shown', async (what, commit) => {
        const srv = server(version, { commit })
        const { p, local } = await request(srv, 'new@x.test')
        const back = page(srv, { search: p.link, local })
        await until(() => back.events.some(e => e.type === 'login'))
        expect(back.store.isAuthenticated).toBe(true)
        expect(back.store.isAnonymous).toBe(false)
        expect(back.store.user.email).toBe('new@x.test')
        expect(back.store.error).toBe(null)
        expect(srv.steps()).toEqual(['/prepare', 'deleteSession', 'createSession', '/commit'])
    })

    it('a link not requested here never collects the guest teams, even when confirmed', async () => {
        const srv = server(version)
        const { search } = srv.requestLink('unique()', 'stranger@x.test')
        const p = page(srv, { search })
        await until(() => p.store.signInPending === true)
        expect((await p.store.confirmSignIn()).success).toBe(true)
        expect(srv.steps()).toEqual(['deleteSession', 'createSession'])
        expect(srv.teams.t1).toBe('guest1')
    })

    it('a spent link commits nothing', async () => {
        const srv = server(version)
        const { p, local } = await request(srv, 'new@x.test')
        const back = page(srv, { search: p.link.replace(/secret=\w+/, 'secret=bad'), local })
        await until(() => back.store.magicLinkExpired === true)
        expect(srv.steps()).toEqual(['/prepare', 'deleteSession', 'createSession'])
        expect(srv.teams.t1).toBe('guest1')
    })
})

describe('OTP requested by a guest', () => {
    const send = {
        email: async s => { s._appwrite.account.createEmailToken = async () => ({ $id: 't', userId: 'u' }); return s.createEmailOTP('a@x.test') },
        phone: async s => { s._appwrite.account.createPhoneToken = async () => ({ $id: 't', userId: 'u' }); return s.createPhoneOTP('+14155550123') },
    }
    it.each([['email', null, 1], ['email', 'fn', 0], ['phone', null, 1], ['phone', 'fn', 0]])('%s, guestMigration %s: %i warning(s)', async (kind, guestMigrationFunctionId, count) => {
        const p = page(server('2.8.2'), { cfg: { otp: true, phone: true, guestMigrationFunctionId } })
        await ready(p)
        await until(() => p.store.createEmailOTP && p.store.createPhoneOTP)
        expect((await send[kind](p.store)).success).toBe(true)
        expect(p.warnings.filter(w => /Set auth\.guestMigration/.test(w)).length).toBe(count)
    })
})
