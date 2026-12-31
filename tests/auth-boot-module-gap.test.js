/**
 * The auth modules attach their store methods in separate timer turns. A boot team load that
 * lands between two of them still ends with memberships and permissions.
 */
import { describe, it, expect } from 'vitest'
import { boot, snapshot, until, sleep, noSession } from './helpers/auth-boot-harness.js'

const userA = { $id: 'uA', email: 'a@x' }
const userB = { $id: 'uB', email: 'b@x' }
const persisted = { isAuthenticated: true, isAnonymous: false, user: userA }
const cfg = { teams: true, guestTeams: false, memberRoles: { Admin: ['inviteMembers', 'manageRoles'], Viewer: [] } }
const ANSWERS = {
    'account.get': userA,
    'account.listSessions': { sessions: [{ $id: 's1', current: true, provider: 'email' }] },
    'account.deleteSession': {},
    'teams.list': { teams: [{ $id: 't1', name: 'One' }], total: 1 },
    'teams.listMemberships': { memberships: [{ $id: 'm1', userId: 'uA', roles: ['Admin', 'owner'], confirm: true }], total: 1 },
    'teams.getPrefs': { roles: { Custom: ['renameTeam'] } },
}
const responder = name => ANSWERS[name]
const loaded = page => page.events.some(e => e.type === 'teams-loaded')
const count = (page, name) => page.fake.names().filter(n => n === name).length
const settledState = s => { const { memberships, permissions, userRole, allRoles, currentTeam } = snapshot(s); return { memberships, permissions, userRole, allRoles, currentTeam, status: s.currentTeamMembershipStatus } }
const EXPECTED = {
    memberships: [['m1', ['Admin']]],
    permissions: { inviteMembers: true, updateMembers: false, removeMembers: false, renameTeam: false, deleteTeam: false, manageRoles: true },
    userRole: 'Admin',
    allRoles: { Admin: ['inviteMembers', 'manageRoles'], Viewer: [], Custom: ['renameTeam'] },
    currentTeam: 't1',
    status: 'ready',
}

// 1 core, 2 team defaults, 3 role defaults, 4 roles, 5 user roles, 6 members, 7 convenience, 8+ the alpine:init repeats and sign-in methods
describe('a gap between auth module registrations at boot', () => {
    for (const saved of [persisted, null]) {
        it.each([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12])(`after registration %i, ${saved ? 'returning browser' : 'nothing mirrored'}: memberships and permissions, one team list`, async after => {
            const page = boot({ cfg, persisted: saved, responder, wiringGap: { after, ms: 120 } })
            await until(() => loaded(page))
            expect(settledState(page.store)).toEqual(EXPECTED)
            await sleep(100)
            expect(count(page, 'teams.list')).toBe(1)
            expect(count(page, 'teams.listMemberships')).toBe(1)
        })
    }

    it('user-generated roles are marked as such', async () => {
        const page = boot({ cfg, persisted, responder, wiringGap: { after: 4, ms: 120 } })
        await until(() => loaded(page))
        expect(page.store._userGeneratedRolesCache).toEqual({ Admin: false, Viewer: false, Custom: true })
    })

    it('OAuth return: a team load before the core module attaches still happens', async () => {
        let signedIn = false
        const attempt = 'a'.repeat(32)
        const page = boot({
            cfg, alpineInitAfter: 140, wiringGap: { after: 0, ms: 250 },
            search: `?userId=uA&secret=s&authAttempt=${attempt}`, sess: { 'manifest:oauth:redirect': attempt },
            responder: name => {
                if (name === 'account.createSession') { signedIn = true; return { $id: 's1', provider: 'google', userId: 'uA' } }
                return name === 'account.get' && !signedIn ? noSession() : ANSWERS[name]
            },
        })
        await until(() => page.events.some(e => e.type === 'login'))
        expect(settledState(page.getStore())).toEqual(EXPECTED)
        expect(count(page, 'teams.list')).toBe(1)
    })
})

describe('OAuth return refused because a session is active', () => {
    const attempt = 'a'.repeat(32)
    const refused = (seed, active, gap, latency = 1) => {
        const teams = seed ? [] : [{ $id: 't1', name: 'One' }]
        let returned = false
        const answer = name => {
            if (name === 'account.createSession') { returned = true; return Object.assign(new Error('Creation of a session is prohibited when a session is active.'), { code: 401, type: 'user_session_already_exists' }) }
            if (name === 'account.get') return returned ? active : userA
            if (name === 'account.listSessions') return { sessions: [{ $id: 's1', current: true, provider: 'google' }] }
            if (name === 'teams.list') return { teams: teams.map(t => ({ ...t })), total: teams.length }
            if (name === 'teams.create') { const t = { $id: `n${teams.length + 1}`, name: 'Acme' }; teams.push(t); return t }
            return ANSWERS[name] ?? {}
        }
        return boot({
            cfg: seed ? { ...cfg, permanentTeams: ['Acme'] } : cfg, persisted, wiringGap: gap,
            search: `?userId=uA&secret=s&authAttempt=${attempt}`, sess: { 'manifest:oauth:redirect': attempt },
            responder: (name, arg, entry) => {
                const value = answer(name)
                setTimeout(() => value instanceof Error ? entry.reject(value) : entry.resolve(value), latency)
            },
        })
    }

    for (const latency of [1, 40, 80, 150]) {
        it.concurrent.each([[0, 100], [0, 400], [1, 400], [2, 400], [6, 800]])(`same account, gap after %i for %i ms, ${latency} ms answers: the default team is created once`, async (after, ms) => {
            const page = refused(true, userA, { after, ms }, latency)
            await until(() => count(page, 'teams.create') > 0, 5000)
            await sleep(latency * 8 + 200)
            expect(count(page, 'teams.create')).toBe(1)
            expect(page.store.teams).toHaveLength(1)
        }, 10000)
    }

    it('the session is another account: its teams still load', async () => {
        const page = refused(false, userB, { after: 1, ms: 600 })
        await until(() => page.store.teams.length, 5000)
        expect(page.store.user.$id).toBe('uB')
        expect(page.store.teams.map(t => t.$id)).toEqual(['t1'])
    })
})

describe('loads that follow or overlap another', () => {
    it('a finished load is not reused: the next one lists again', async () => {
        const page = boot({ cfg, persisted, responder })
        await until(() => loaded(page))
        await page.store._loadTeamsAndSeed(cfg)
        await page.store._loadTeamsAndSeed(cfg)
        expect(count(page, 'teams.list')).toBe(3)
    })

    it('a first list that never answers does not hold back a second load', async () => {
        let hang = true
        const page = boot({ cfg, persisted, responder: name => (name === 'teams.list' && hang ? undefined : ANSWERS[name]) })
        await until(() => count(page, 'teams.list') > 0)
        hang = false
        await page.store._loadTeamsAndSeed(cfg)
        expect(page.store.teams.map(t => t.$id)).toEqual(['t1'])
    })

    // The late list left before the team existed and answers empty after it was created
    it('a list answered after another load seeded: one team, still shown', async () => {
        const teams = []
        const live = { ...cfg }
        let slow = false
        const page = boot({
            cfg: live, persisted, responder: (name, arg, entry) => {
                if (name === 'teams.create') { const t = { $id: `n${teams.length + 1}`, name: 'Acme' }; teams.push(t); return t }
                if (name !== 'teams.list') return ANSWERS[name] ?? {}
                const answer = { teams: teams.map(t => ({ ...t })), total: teams.length }
                if (!slow) return answer
                slow = false
                setTimeout(() => entry.resolve(answer), 150)
            },
        })
        await until(() => loaded(page))
        live.permanentTeams = ['Acme']
        slow = true
        const late = page.store._loadTeamsAndSeed(live)
        await sleep(5)
        await Promise.all([late, page.store._loadTeamsAndSeed(live)])
        expect(count(page, 'teams.create')).toBe(1)
        expect(page.store.teams.map(t => t.$id)).toEqual(['n1'])
    })

    it("another tab switches user while a load waits on a seeding: nothing is created for the new user here", async () => {
        const live = { ...cfg }
        let create
        const page = boot({
            cfg: live, persisted, responder: (name, arg, entry) => {
                if (name === 'teams.create') { create = create || entry; return undefined }
                return name === 'teams.list' ? { teams: [], total: 0 } : ANSWERS[name] ?? {}
            },
        })
        await until(() => loaded(page))
        live.permanentTeams = ['Acme']
        const loads = [page.store._loadTeamsAndSeed(live), page.store._loadTeamsAndSeed(live)]
        await until(() => create)
        page.store._resetTeamsState()
        page.store.user = userB
        page.store._adoptCrossTabTeams('uB')
        create.resolve({ $id: 'n1', name: 'Acme' })
        await Promise.all(loads)
        await sleep(50)
        expect(count(page, 'teams.create')).toBe(1)
    })

    it('teams of a user adopted from another tab load', async () => {
        const page = boot({ cfg, persisted, responder })
        await until(() => loaded(page))
        page.store._resetTeamsState()
        page.store.user = userB
        page.store._adoptCrossTabTeams('uB')
        await until(() => page.events.filter(e => e.type === 'teams-loaded').length === 2)
        expect(page.store.teams.map(t => t.$id)).toEqual(['t1'])
    })
})

describe('waiting for the teams modules', () => {
    it('a module that never attaches: teams load without it after a bounded wait, with a warning', async () => {
        const page = boot({ cfg, persisted, responder, wiringGap: { after: 6, ms: Infinity } })
        const warnings = []
        page.window.console.warn = (...args) => warnings.push(args.join(' '))
        await until(() => loaded(page), 6000)
        expect(page.store.teams.map(t => t.$id)).toEqual(['t1'])
        expect(page.store.currentTeamMemberships).toHaveLength(1)
        expect(warnings.filter(w => w.includes('refreshPermissionCache'))).toHaveLength(1)
    }, 10000)

    it('no teams in the project: nothing waits, nothing is requested', async () => {
        const page = boot({ cfg: { teams: false }, persisted, responder, wiringGap: { after: 0, ms: Infinity } })
        await until(() => page.events.some(e => e.type === 'initialized'))
        const started = Date.now()
        await page.store._loadTeamsAndSeed({ teams: false })
        expect(Date.now() - started).toBeLessThan(40)
        expect(page.fake.names().filter(n => n.startsWith('teams.'))).toEqual([])
    })

    it('everything attached: the list goes out without a timer', async () => {
        const page = boot({ cfg, responder })
        await until(() => loaded(page))
        const before = count(page, 'teams.list')
        const load = page.store._loadTeamsAndSeed(cfg)
        await Promise.resolve()
        expect(count(page, 'teams.list')).toBe(before + 1)
        await load
    })

    it('signed out during the wait: nothing is listed or written', async () => {
        const page = boot({ cfg, responder, wiringGap: { after: 1, ms: 400 } })
        await until(() => page.events.some(e => e.type === 'initialized'))
        await sleep(150)
        await page.store.logout()
        await sleep(500)
        expect(count(page, 'teams.list')).toBe(0)
        expect(page.store.teams).toEqual([])
        expect(page.store.currentTeam).toBe(null)
        expect(loaded(page)).toBe(false)
    })

    it("switched user during the wait: only the new user's own load runs, no seeding for either by the old one", async () => {
        const page = boot({ cfg: { ...cfg, templateTeams: ['Acme'] }, responder, wiringGap: { after: 1, ms: 400 } })
        await until(() => page.events.some(e => e.type === 'initialized'))
        await sleep(150)
        page.store._resetTeamsState()
        page.store.user = userB
        await sleep(600)
        expect(page.fake.names().filter(n => n.startsWith('teams.'))).toEqual([])
        expect(page.store.teams).toEqual([])
        expect(loaded(page)).toBe(false)
    })
})
