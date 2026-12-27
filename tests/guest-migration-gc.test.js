/**
 * Guest-migration function: only proven anonymous users may be collected (or issued a
 * migration ticket, which ends in deletion). OAuth and passkey accounts can have no email.
 */
import { describe, it, expect, vi } from 'vitest'

vi.mock('node-appwrite', () => ({
    Query: {
        limit: n => ({ limit: n }),
        offset: n => ({ offset: n }),
        equal: (attribute, value) => ({ attribute, value }),
    },
}))

const { gc } = await import('../templates/guest-migration-function/src/gc.js')
const { prepare } = await import('../templates/guest-migration-function/src/migrate.js')

const old = '2000-01-01T00:00:00.000+00:00'
const user = (id, extra = {}) => ({ $id: id, email: '', phone: '', passwordUpdate: '', accessedAt: old, ...extra })
const anon = [{ provider: 'anonymous' }]
const fail = (type, message = type) => Object.assign(new Error(message), { type })

function project({ list = [user('u1')], identities = {}, sessions = {}, passkeys = {}, errors = {} } = {}) {
    const deleted = { users: [], teams: [] }
    const logs = []
    const maybe = name => { if (errors[name]) throw errors[name] }
    const users = {
        list: async queries => ({ users: list.slice(queries[1].offset, queries[1].offset + 100) }),
        get: async id => list.find(u => u.$id === id),
        listIdentities: async queries => {
            maybe('identities')
            const id = queries.find(q => q.attribute === 'userId').value
            return { total: (identities[id] || []).length, identities: identities[id] || [] }
        },
        listSessions: async id => { maybe('sessions'); return { sessions: sessions[id] ?? anon } },
        listMemberships: async id => ({ memberships: [{ teamId: `team-${id}`, roles: ['owner'] }] }),
        delete: async id => { deleted.users.push(id) },
    }
    const teams = {
        listMemberships: async teamId => ({ memberships: [{ userId: teamId.slice(5) }] }),
        delete: async id => { deleted.teams.push(id) },
    }
    const listPasskeys = async id => { maybe('passkeys'); return { passkeys: passkeys[id] || [] } }
    const run = extra => gc({ users, teams, listPasskeys, log: m => logs.push(m), ...extra })
    const ticket = () => prepare({ users, listPasskeys, callerId: 'u1', secret: 's', ttl: 60 })
    return { run, ticket, deleted, logs }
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
        expect(p.logs.join('\n')).toContain('identities check failed: missing scope (users.read)')
    })

    it('a server without the passkey route has no passkeys', async () => {
        const p = project({ errors: { passkeys: fail('general_route_not_found') } })
        await p.run()
        expect(p.deleted.users).toEqual(['u1'])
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
