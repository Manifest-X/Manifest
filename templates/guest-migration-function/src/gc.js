/* Garbage collection for abandoned guests. Runs on a schedule (server-only).
 * Deletes verified anonymous users (see anonymous.js) idle past the cooldown, and
 * any team that was left with that guest as its sole member. Teams that gained
 * a real member (or were migrated) are left alone. Each run is time-boxed and
 * starts at a random point in the user list, wrapping around. */
import { Query } from 'node-appwrite'
import { checkAnonymous, describe, hasContact } from './anonymous.js'
import { allMemberships } from './memberships.js'

const COUNT_CAP = 5000 // Appwrite's `total` stops here

export async function gc({ users, teams: teamsSvc, listPasskeys, getVersion, cooldownDays = 30, max = 500, budgetMs = 10000, random = Math.random, log = () => {} }) {
    // accessedAt moves at most daily
    const days = Number.isFinite(cooldownDays) ? Math.max(cooldownDays, 2) : 30
    if (days !== cooldownDays) log(`gc: cooldown ${cooldownDays} not usable, using ${days}d`)
    const cutoff = new Date(Date.now() - days * 86400000).toISOString()
    const deadline = Date.now() + (budgetMs > 0 ? budgetMs : 10000)
    const expired = () => Date.now() >= deadline
    const idle = u => {
        const lastSeen = u.accessedAt || u.$updatedAt || u.$createdAt
        return Boolean(lastSeen) && lastSeen < cutoff
    }

    let scanned = 0, deletedUsers = 0, deletedTeams = 0, stopped = null
    const kept = {}
    const keep = reason => { kept[reason] = (kept[reason] || 0) + 1; return false }

    // Returns true once the user is gone
    async function reap(user) {
        const check = await checkAnonymous({ users, listPasskeys, getVersion, user })
        if (!check.anonymous) return keep(check.reason)
        const userId = user.$id
        const solo = []
        try {
            for (const m of await allMemberships(q => users.listMemberships(userId, q))) {
                const members = (await teamsSvc.listMemberships(m.teamId)).memberships || []
                if (members.length === 1 && members[0].userId === userId) solo.push(m.teamId)
            }
            // Last read before deleting: they may have signed up or come back meanwhile
            const fresh = await users.get(userId)
            if (hasContact(fresh) || !idle(fresh)) return keep('became active during the run')
        } catch (e) {
            return keep(`pre-delete check failed: ${describe(e)}`)
        }
        scanned++
        for (const teamId of solo) {
            try { await teamsSvc.delete(teamId); deletedTeams++ } catch (e) {
                if (e?.type !== 'team_not_found') return keep(`team delete failed: ${describe(e)}`)
            }
        }
        try { await users.delete(userId); deletedUsers++ } catch (e) {
            if (e?.type !== 'user_not_found') return keep(`delete failed: ${describe(e)}`)
        }
        return true
    }

    const list = async (offset, limit) => users.list([Query.limit(limit), Query.offset(offset)])

    try {
        // Random start, so accounts kept every run can't starve the ones behind them
        let { total: size = COUNT_CAP } = await list(0, 1)
        if (size >= COUNT_CAP) while (!expired() && (await list(size, 1)).users.length) size *= 2
        let start = Math.floor(random() * size)
        while (start > 0 && !expired() && !(await list(start, 1)).users.length) {
            size = start
            start = Math.floor(random() * size)
        }

        let offset = start, end = Infinity
        while (!stopped) {
            if (expired()) { stopped = 'time budget'; break }
            const limit = Math.min(100, end - offset)
            const page = limit > 0 ? (await list(offset, limit)).users.slice(0, limit) : []
            if (!page.length) {
                if (end !== Infinity || !start) break
                offset = 0
                end = start
                continue
            }
            let removed = 0
            for (const user of page) {
                if (expired()) stopped = 'time budget'
                else if (scanned >= max) stopped = 'batch limit'
                if (stopped) break
                if (!hasContact(user) && idle(user) && await reap(user)) removed++
            }
            // Deletions shift what follows
            offset += page.length - removed
            end -= removed
        }
    } finally {
        for (const [reason, count] of Object.entries(kept)) log(`gc: kept ${count} user(s): ${reason}`)
        log(`gc: deleted ${deletedUsers} user(s), ${deletedTeams} team(s)${stopped ? `; stopped early (${stopped})` : ''}`)
    }

    return { scanned, deletedUsers, deletedTeams }
}
