/* Guest-team migration core. The privileged membership reassignment here is the
 * exact sequence validated against a live Appwrite project: add the new user to
 * each of the guest's teams with the guest's roles (server-side createMembership
 * is auto-confirmed — no invite email / accept step), drop the guest's membership,
 * then delete the guest. Team documents, prefs, and roles are untouched, so any
 * team-scoped data carries over intact. */
import { checkAnonymous, describe } from './anonymous.js'
import { allMemberships } from './memberships.js'
import { signTicket, verifyTicket } from './ticket.js'

// prepare: called WHILE the guest session is active. Returns a signed ticket
// binding this guest + the teams it owns, for redemption after sign-in.
export async function prepare({ users, listPasskeys, getVersion, callerId, secret, ttl, log = () => {} }) {
    const user = await users.get(callerId)
    const check = await checkAnonymous({ users, listPasskeys, getVersion, user })
    if (!check.anonymous) {
        log(`prepare: refused: ${check.reason}`)
        return { ok: false, status: 400, error: 'caller is not a guest account' }
    }
    const memberships = await allMemberships(q => users.listMemberships(callerId, q))
    const teams = memberships.map(m => ({ teamId: m.teamId, roles: m.roles }))
    if (!teams.length) return { ok: true, ticket: null, teams: [] }
    return { ok: true, ticket: signTicket({ guestId: callerId, teams }, secret, ttl), teams: teams.map(t => t.teamId) }
}

// commit: called AFTER sign-in as the new account. Redeems the ticket and moves
// each team from the guest to the caller. Idempotent — teams already migrated
// (guest no longer a member) are skipped, so a retry is safe.
// The guest is rechecked first: if it has since gained a sign-in of its own, nothing
// is touched; if that can't be told, the caller joins the teams and the guest stays.
// A team that can't be read also keeps the guest, which may be its only member.
export async function commit({ users, listPasskeys, getVersion, teams: teamsSvc, callerId, ticket, secret, deleteGuest = true, log = () => {} }) {
    const payload = verifyTicket(ticket, secret)
    if (!payload) return { ok: false, status: 401, error: 'invalid or expired ticket' }
    if (payload.guestId === callerId) return { ok: false, status: 400, error: 'caller is the guest itself' }

    let check
    try {
        const user = await users.get(payload.guestId)
        check = await checkAnonymous({ users, listPasskeys, getVersion, user, sessions: false })
    } catch (e) {
        // Already gone (a retry): nothing left to protect
        check = e?.type === 'user_not_found' ? { anonymous: true } : { anonymous: false, failed: true, reason: describe(e) }
    }
    if (!check.anonymous) log(`commit: keeping guest: ${check.reason}`)
    if (!check.anonymous && !check.failed) return { ok: false, status: 409, error: 'guest account is no longer anonymous' }

    const migrated = []
    let incomplete = false
    for (const { teamId, roles } of payload.teams) {
        let members
        try { members = await allMemberships(q => teamsSvc.listMemberships(teamId, q)) }
        catch (e) {
            if (e?.type !== 'team_not_found') { incomplete = true; log(`commit: keeping guest: team ${teamId}: ${describe(e)}`) }
            continue
        }
        const guestMembership = members.find(m => m.userId === payload.guestId)
        if (!guestMembership) continue // already migrated / removed — idempotent
        if (!members.some(m => m.userId === callerId)) {
            await teamsSvc.createMembership(teamId, (roles && roles.length) ? roles : guestMembership.roles, undefined, callerId)
        }
        if (check.anonymous) await teamsSvc.deleteMembership(teamId, guestMembership.$id)
        migrated.push(teamId)
    }

    let guestDeleted = false
    if (deleteGuest && check.anonymous && !incomplete) {
        try { await users.delete(payload.guestId); guestDeleted = true } catch (e) {
            if (e?.type !== 'user_not_found') log(`commit: guest delete failed: ${describe(e)}`)
        }
    }
    return { ok: true, migrated, guestDeleted }
}
