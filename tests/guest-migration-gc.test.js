/**
 * Guest-migration function: only proven anonymous users may be collected (or issued a
 * migration ticket, which ends in deletion). OAuth and passkey accounts can have no email.
 */
import { describe, it, expect, vi } from 'vitest'

const calls = []
vi.mock('node-appwrite', () => ({
    Client: class {
        setEndpoint() { return this }
        setProject() { return this }
        setKey(key) { this.key = key; return this }
        async call(method, url, headers, params) { calls.push({ key: this.key, path: url.pathname, params }); return { version: '2.3.0' } }
    },
    Users: class {},
    Teams: class {},
    Query: {
        limit: n => ({ limit: n }),
        offset: n => ({ offset: n }),
        equal: (attribute, value) => ({ attribute, value }),
    },
}))

const { gc } = await import('../templates/guest-migration-function/src/gc.js')
const { prepare, commit } = await import('../templates/guest-migration-function/src/migrate.js')
const { appwrite } = await import('../templates/guest-migration-function/src/appwrite.js')

const old = '2000-01-01T00:00:00.000+00:00'
const user = (id, extra = {}) => ({ $id: id, email: '', phone: '', passwordUpdate: '', accessedAt: old, ...extra })
const anon = [{ provider: 'anonymous' }]
const fail = (type, message = type) => Object.assign(new Error(message), { type })

function project({ list = [user('u1')], identities = {}, sessions = {}, passkeys = {}, errors = {}, members = {}, teamsOf = {}, version = '2.8.2', total, onTeams } = {}) {
    const db = [...list]
    const deleted = { users: [], teams: [] }
    const logs = []
    const joined = [], left = []
    const maybe = name => { if (errors[name]) throw errors[name] }
    const page = (all, queries = []) => {
        const limit = queries.find(q => q.limit)?.limit ?? 25
        const offset = queries.find(q => q.offset !== undefined)?.offset ?? 0
        return all.slice(offset, offset + limit)
    }
    const users = {
        list: async queries => ({ total: total ?? Math.min(db.length, 5000), users: page(db, queries).map(u => ({ ...u })) }),
        get: async id => {
            maybe('get')
            const found = db.find(u => u.$id === id)
            if (!found) throw fail('user_not_found')
            return { ...found }
        },
        listIdentities: async queries => {
            maybe('identities')
            const id = queries.find(q => q.attribute === 'userId').value
            return { total: (identities[id] || []).length, identities: identities[id] || [] }
        },
        listSessions: async id => { maybe('sessions'); return { sessions: sessions[id] ?? anon } },
        listMemberships: async (id, queries) => {
            maybe('memberships')
            return { memberships: page(teamsOf[id] ?? [{ $id: `m-${id}`, teamId: `team-${id}`, roles: ['owner'] }], queries) }
        },
        delete: async id => {
            maybe('delete')
            deleted.users.push(id)
            db.splice(db.findIndex(u => u.$id === id), 1)
        },
    }
    const teams = {
        listMemberships: async (teamId, queries) => {
            maybe('members')
            onTeams?.(db)
            return { memberships: page(members[teamId] ?? [{ $id: `m-${teamId}`, userId: teamId.slice(5) }], queries) }
        },
        createMembership: async (teamId, roles, email, userId) => { joined.push([teamId, userId]) },
        deleteMembership: async teamId => { left.push(teamId) },
        delete: async id => { maybe('teamDelete'); deleted.teams.push(id) },
    }
    const listPasskeys = async id => { maybe('passkeys'); return { passkeys: passkeys[id] || [] } }
    const getVersion = async () => { maybe('version'); return version }
    const deps = { users, teams, listPasskeys, getVersion, log: m => logs.push(m) }
    const run = extra => gc({ ...deps, random: () => 0, ...extra })
    const ticket = () => prepare({ ...deps, callerId: 'u1', secret: 's', ttl: 60 })
    const redeem = t => commit({ ...deps, callerId: 'new', ticket: t, secret: 's' })
    return { run, ticket, redeem, db, deleted, joined, left, logs }
}

const keeps = {
    'an OAuth identity': { identities: { u1: [{ provider: 'github' }] } },
    'a passkey': { passkeys: { u1: [{ $id: 'k1' }] } },
    'an OAuth session': { sessions: { u1: [{ provider: 'anonymous' }, { provider: 'github' }] } },
    'a server-token session': { sessions: { u1: [{ provider: 'server' }] } },
    'no session at all': { sessions: { u1: [] } },
    'identities unreadable': { errors: { identities: fail('general_unauthorized_scope', 'missing scope (users.read)') } },
    'sessions unreadable': { errors: { sessions: fail('general_unauthorized_scope') } },
    'passkeys unreadable': { errors: { passkeys: fail('general_server_error') } },
}

describe('guest gc', () => {
    it('collects a true anonymous user and its solo team', async () => {
        const p = project()
        expect(await p.run()).toEqual({ scanned: 1, deletedUsers: 1, deletedTeams: 1 })
        expect(p.deleted).toEqual({ users: ['u1'], teams: ['team-u1'] })
    })

    it.each(Object.entries(keeps))('keeps a user with %s', async (_, state) => {
        const p = project(state)
        expect(await p.run()).toEqual({ scanned: 0, deletedUsers: 0, deletedTeams: 0 })
        expect(p.deleted).toEqual({ users: [], teams: [] })
        expect(p.logs.some(m => m.startsWith('gc: kept 1 user(s): '))).toBe(true)
    })

    it('says which scope is missing', async () => {
        const p = project(keeps['identities unreadable'])
        await p.run()
        expect(p.logs.join('\n')).toContain('identities check failed: missing scope (users.read) (general_unauthorized_scope)')
    })

    it('kept users do not use up the batch', async () => {
        const list = [user('a'), user('b'), user('c')]
        const p = project({ list, identities: { a: [{}], b: [{}] } })
        await p.run({ max: 1 })
        expect(p.deleted.users).toEqual(['c'])
    })
})

describe('guest prepare', () => {
    it('tickets a true anonymous user', async () => {
        expect((await project().ticket()).ticket).toBeTruthy()
    })

    it.each(Object.entries(keeps))('refuses a user with %s', async (_, state) => {
        const result = await project(state).ticket()
        expect(result.ok).toBe(false)
        expect(result.ticket).toBeUndefined()
    })
})

// What node-appwrite 14 throws for a non-JSON 404: no type, the page as message
const page404 = Object.assign(new Error('<!DOCTYPE html><h1>Error</h1>'), { code: 404, type: '' })
const typed404 = type => Object.assign(fail(type), { code: 404 })

describe('servers without passkeys', () => {
    it.each([['untyped page', page404], ['typed route 404', typed404('general_route_not_found')]])('%s before 2.4: collects and tickets', async (_, error) => {
        const state = { errors: { passkeys: error }, version: '2.3.0' }
        expect((await project(state).ticket()).ticket).toBeTruthy()
        const p = project(state)
        await p.run()
        expect(p.deleted.users).toEqual(['u1'])
    })

    it.each([
        ['page from a server with passkeys', { errors: { passkeys: page404 }, version: '2.4.0' }],
        ['page and no readable version', { errors: { passkeys: page404, version: fail('x') } }],
        ['page and an odd version', { errors: { passkeys: page404 }, version: 'dev' }],
        ['another typed 404', { errors: { passkeys: typed404('user_not_found') }, version: '2.3.0' }],
        ['an outage page', { errors: { passkeys: Object.assign(new Error('<html>'), { code: 502 }) }, version: '2.3.0' }],
    ])('keeps on %s, without logging the page', async (_, state) => {
        const p = project(state)
        await p.run()
        expect(p.deleted.users).toEqual([])
        expect(p.logs.join()).toContain('passkeys check failed')
        expect(p.logs.join()).not.toContain('<')
    })
})

describe('gc re-reads before deleting', () => {
    it.each([['signs up', { email: 'a@b.c' }], ['comes back', { accessedAt: new Date().toISOString() }]])('keeps a guest who %s mid-run', async (_, change) => {
        const p = project({ onTeams: db => Object.assign(db[0], change) })
        await p.run()
        expect(p.deleted).toEqual({ users: [], teams: [] })
    })

    it.each(['get', 'memberships', 'members', 'teamDelete'])('keeps the user when %s fails', async name => {
        const p = project({ errors: { [name]: fail('general_server_error') } })
        await p.run()
        expect(p.deleted.users).toEqual([])
    })
})

describe('gc bounds', () => {
    const many = n => Array.from({ length: n }, (_, i) => user(`k${i}`))
    const oauth = list => Object.fromEntries(list.map(u => [u.$id, [{}]]))

    it('stops on the time budget and still logs a summary', async () => {
        const list = many(300)
        const p = project({ list, identities: oauth(list) })
        let now = Date.now()
        const clock = vi.spyOn(Date, 'now').mockImplementation(() => (now += 100))
        await p.run({ budgetMs: 1000 })
        clock.mockRestore()
        expect(p.logs.at(-1)).toContain('stopped early (time budget)')
    })

    it.each([[300, 250 / 301], [6000, 5900 / 8000]])('reaches a guest behind %i kept accounts, past a capped total', async (n, roll) => {
        const list = many(n)
        const p = project({ list: [...list, user('guest')], identities: oauth(list) })
        const rolls = [n === 300 ? roll : 0.99, roll]
        await p.run({ random: () => rolls.shift() ?? roll, max: 1 })
        expect(p.deleted.users).toEqual(['guest'])
    })

    it('wraps around, deleting every guest once', async () => {
        const p = project({ list: many(250) })
        expect((await p.run({ random: () => 0.5 })).deletedUsers).toBe(250)
    })

    it('floors the cooldown at 2 days', async () => {
        const p = project({ list: [user('u1', { accessedAt: new Date(Date.now() - 86400000).toISOString() })] })
        await p.run({ cooldownDays: 0 })
        expect(p.deleted.users).toEqual([])
    })

    it('falls back to 30 days on an unreadable cooldown', async () => {
        const p = project({ list: [user('u1', { accessedAt: new Date(Date.now() - 10 * 86400000).toISOString() })] })
        await p.run({ cooldownDays: NaN })
        expect(p.deleted.users).toEqual([])
    })

    it('logs a failed delete, but not an already deleted user', async () => {
        const failed = project({ errors: { delete: fail('general_server_error') } })
        await failed.run()
        expect(failed.logs.join()).toContain('delete failed: general_server_error')
        const gone = project({ errors: { delete: fail('user_not_found') } })
        await gone.run()
        expect(gone.logs.join()).not.toContain('failed')
    })
})

describe('commit rechecks the guest', () => {
    async function ticketed(change, state = {}) {
        const p = project(state)
        const { ticket } = await p.ticket()
        change(state, p)
        return { p, result: await p.redeem(ticket) }
    }

    it('moves teams and deletes a guest whose sessions have ended', async () => {
        const state = { sessions: {} }
        const { p, result } = await ticketed(s => { s.sessions.u1 = [] }, state)
        expect(result).toMatchObject({ ok: true, guestDeleted: true })
        expect(p.left).toEqual(['team-u1'])
    })

    it.each([
        ['an email', (s, p) => { p.db[0].email = 'a@b.c' }],
        ['an identity', s => { s.identities.u1 = [{}] }],
        ['a passkey', s => { s.passkeys.u1 = [{}] }],
    ])('touches nothing once the guest has %s', async (_, change) => {
        const { p, result } = await ticketed(change, { identities: {}, passkeys: {} })
        expect(result).toMatchObject({ ok: false, status: 409 })
        expect([p.joined, p.left, p.deleted.users]).toEqual([[], [], []])
    })

    it('keeps the guest when a team cannot be read, unless the team is gone', async () => {
        const errors = {}
        const p = project({ errors })
        const { ticket } = await p.ticket()
        errors.members = fail('general_unknown')
        expect(await p.redeem(ticket)).toMatchObject({ ok: true, migrated: [], guestDeleted: false })
        expect(p.deleted.users).toEqual([])
        errors.members = fail('team_not_found')
        expect(await p.redeem(ticket)).toMatchObject({ ok: true, guestDeleted: true })
    })

    it('when the recheck fails, joins the teams and leaves the guest', async () => {
        const { p, result } = await ticketed(s => { s.errors.identities = fail('general_server_error') }, { errors: {} })
        expect(result).toMatchObject({ ok: true, guestDeleted: false })
        expect([p.joined, p.left, p.deleted.users]).toEqual([[['team-u1', 'new']], [], []])
    })
})

describe('memberships are paged', () => {
    const teamsOf = { u1: Array.from({ length: 130 }, (_, i) => ({ $id: `m${i}`, teamId: `t${i}`, roles: [] })) }

    it('tickets and collects every team', async () => {
        const solo = Object.fromEntries(teamsOf.u1.map(m => [m.teamId, [{ $id: m.$id, userId: 'u1' }]]))
        expect((await project({ teamsOf }).ticket()).teams).toHaveLength(130)
        expect((await project({ teamsOf, members: solo }).run()).deletedTeams).toBe(130)
    })

    it('finds the guest beyond the first page of a team', async () => {
        const members = { 'team-u1': [...Array.from({ length: 120 }, (_, i) => ({ $id: `o${i}`, userId: `o${i}` })), { $id: 'g', userId: 'u1' }] }
        const p = project({ members })
        const { ticket } = await p.ticket()
        await p.redeem(ticket)
        expect(p.left).toEqual(['team-u1'])
    })
})

describe('raw calls', () => {
    it('asks the version without the key, and pages user memberships', async () => {
        const api = appwrite({ endpoint: 'http://h/v1', projectId: 'p', apiKey: 'k' })
        expect(await api.getVersion()).toBe('2.3.0')
        await api.users.listMemberships('u1', ['q'])
        expect(calls).toEqual([
            { key: undefined, path: '/v1/health/version', params: {} },
            { key: 'k', path: '/v1/users/u1/memberships', params: { queries: ['q'] } },
        ])
    })
})
