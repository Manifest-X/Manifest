/* Is this user a true anonymous guest? Anything unproven answers "no", because the answer
 * gates deletion. OAuth and passkey accounts can lack email, phone and password too. */
import { Query } from 'node-appwrite'

// { anonymous } or { anonymous: false, reason }
export async function checkAnonymous({ users, listPasskeys, user }) {
    const keep = reason => ({ anonymous: false, reason })
    if (user.email || user.phone || user.passwordUpdate) return keep('has email, phone or password')
    const userId = user.$id
    let step
    try {
        step = 'identities'
        const identities = await users.listIdentities([Query.equal('userId', userId), Query.limit(1)])
        if (!Array.isArray(identities?.identities)) return keep('identities check inconclusive')
        if (identities.identities.length) return keep('has an OAuth identity')

        // Covers custom-token and other sign-ins; no session left proves nothing
        step = 'sessions'
        const { sessions } = await users.listSessions(userId)
        if (!Array.isArray(sessions) || !sessions.length) return keep('no session to prove it is anonymous')
        if (sessions.some(s => s.provider !== 'anonymous')) return keep('has a non-anonymous session')

        step = 'passkeys'
        let passkeys
        try {
            passkeys = (await listPasskeys(userId))?.passkeys
        } catch (e) {
            // Appwrite older than passkeys has no such route, so none can exist
            if (e?.type !== 'general_route_not_found') throw e
            passkeys = []
        }
        if (!Array.isArray(passkeys)) return keep('passkeys check inconclusive')
        if (passkeys.length) return keep('has a passkey')
    } catch (e) {
        return keep(`${step} check failed: ${e?.message || e}`)
    }
    return { anonymous: true }
}
