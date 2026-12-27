/* Garbage collection for abandoned guests. Runs on a schedule (server-only).
 * Deletes verified anonymous users (see anonymous.js) idle past the cooldown, and
 * any team that was left with that guest as its sole member. Teams that gained
 * a real member (or were migrated) are left alone. Read-then-delete: candidates
 * are collected first so deletions don't disturb pagination. */
import { Query } from 'node-appwrite'
import { checkAnonymous } from './anonymous.js'

export async function gc({ users, teams: teamsSvc, listPasskeys, cooldownDays = 30, max = 500, log = () => {} }) {
    const cutoff = new Date(Date.now() - cooldownDays * 86400000).toISOString()

    // 1. Collect stale users with no email, phone or password (read-only paginate).
    const stale = []
    let offset = 0
    for (;;) {
        const page = await users.list([Query.limit(100), Query.offset(offset)])
        if (!page.users.length) break
        for (const u of page.users) {
            if (u.email || u.phone || u.passwordUpdate) continue
            const lastSeen = u.accessedAt || u.$updatedAt || u.$createdAt
            if (lastSeen && lastSeen < cutoff) stale.push(u)
        }
        offset += page.users.length
        if (page.users.length < 100) break
    }

    log(`gc: ${stale.length} stale candidate(s) past ${cooldownDays}d cooldown`)

    // 2. Reap each: delete sole-member teams, then the user.
    // Each is verified just before deletion; max counts verified guests only
    let scanned = 0, deletedUsers = 0, deletedTeams = 0
    const kept = {}
    for (const user of stale) {
        if (scanned >= max) break
        const check = await checkAnonymous({ users, listPasskeys, user })
        if (!check.anonymous) { kept[check.reason] = (kept[check.reason] || 0) + 1; continue }
        scanned++
        const userId = user.$id
        let memberships = []
        try { memberships = (await users.listMemberships(userId)).memberships || [] } catch { /* user vanished */ }
        for (const m of memberships) {
            let teamMembers
            try { teamMembers = (await teamsSvc.listMemberships(m.teamId)).memberships || [] } catch { continue }
            if (teamMembers.length === 1 && teamMembers[0].userId === userId) {
                try { await teamsSvc.delete(m.teamId); deletedTeams++ } catch { /* already gone */ }
            }
        }
        try { await users.delete(userId); deletedUsers++ } catch { /* already gone */ }
    }

    for (const [reason, count] of Object.entries(kept)) log(`gc: kept ${count} user(s): ${reason}`)

    return { scanned, deletedUsers, deletedTeams }
}
