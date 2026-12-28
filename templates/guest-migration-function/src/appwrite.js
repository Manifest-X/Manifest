/* Server-side Appwrite clients (API key). Kept tiny so the rest stays testable. */
import { Client, Users, Teams } from 'node-appwrite'

export function appwrite({ endpoint, projectId, apiKey }) {
    const connect = () => new Client().setEndpoint(endpoint).setProject(projectId)
    const client = connect().setKey(apiKey)
    const users = new Users(client)
    // Raw calls, for what the pinned SDK lacks
    const get = (from, path, params = {}) => from.call('get', new URL(endpoint + path), { 'content-type': 'application/json' }, params)
    const userPath = (userId, list) => `/users/${encodeURIComponent(userId)}/${list}`

    users.listMemberships = (userId, queries) => get(client, userPath(userId, 'memberships'), { queries })
    const listPasskeys = userId => get(client, userPath(userId, 'passkeys'))
    // Public route: API keys lack the scope, so ask without one
    const getVersion = async () => (await get(connect(), '/health/version'))?.version

    return { users, teams: new Teams(client), listPasskeys, getVersion }
}
