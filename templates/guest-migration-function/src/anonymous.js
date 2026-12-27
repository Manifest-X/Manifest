/* Is this user a true anonymous guest? Anything unproven answers "no", because the answer
 * gates deletion. OAuth and passkey accounts can lack email, phone and password too. */
import { Query } from 'node-appwrite'

// Never log a response body: a route-level 404 is an HTML page
export function describe(e) {
    const text = e?.type ? `${e.message} (${e.type})` : e?.code ? `HTTP ${e.code}` : String(e?.message || e)
    return text.slice(0, 200)
}

export const hasContact = user => Boolean(user.email || user.phone || user.passwordUpdate)

// Passkeys arrived in Appwrite 2.4.0
function predatesPasskeys(version) {
    const [, major, minor] = /^(\d+)\.(\d+)\./.exec(version) || []
    return Number(major) < 2 || (Number(major) === 2 && Number(minor) < 4)
}

async function passkeysOf(userId, listPasskeys, getVersion) {
    try {
        return (await listPasskeys(userId))?.passkeys
    } catch (e) {
        // An older server has no such route (some answer with an untyped page): confirm by version
        const noRoute = e?.code === 404 && (!e.type || e.type === 'general_route_not_found')
        if (noRoute && predatesPasskeys(await getVersion())) return []
        throw e
    }
}

// { anonymous } or { anonymous: false, reason, failed? }. `sessions: false` once they are ended.
export async function checkAnonymous({ users, listPasskeys, getVersion, user, sessions: checkSessions = true }) {
    const keep = reason => ({ anonymous: false, reason })
    const unsure = reason => ({ anonymous: false, reason, failed: true })
    if (hasContact(user)) return keep('has email, phone or password')
    const userId = user.$id
    let step
    try {
        step = 'identities'
        const identities = await users.listIdentities([Query.equal('userId', userId), Query.limit(1)])
        if (!Array.isArray(identities?.identities)) return unsure('identities check inconclusive')
        if (identities.identities.length) return keep('has an OAuth identity')

        // Covers custom-token and other sign-ins; no session left proves nothing
        if (checkSessions) {
            step = 'sessions'
            const { sessions } = await users.listSessions(userId)
            if (!Array.isArray(sessions)) return unsure('sessions check inconclusive')
            if (!sessions.length) return keep('no session to prove it is anonymous')
            if (sessions.some(s => s.provider !== 'anonymous')) return keep('has a non-anonymous session')
        }

        step = 'passkeys'
        const passkeys = await passkeysOf(userId, listPasskeys, getVersion)
        if (!Array.isArray(passkeys)) return unsure('passkeys check inconclusive')
        if (passkeys.length) return keep('has a passkey')
    } catch (e) {
        return unsure(`${step} check failed: ${describe(e)}`)
    }
    return { anonymous: true }
}
