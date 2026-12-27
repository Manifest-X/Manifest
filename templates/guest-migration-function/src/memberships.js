/* Membership lists are paged (25 by default) */
import { Query } from 'node-appwrite'

export async function allMemberships(fetch) {
    const all = new Map()
    for (;;) {
        const page = (await fetch([Query.limit(100), Query.offset(all.size)])).memberships || []
        const before = all.size
        for (const m of page) all.set(m.$id ?? m, m)
        if (page.length < 100 || all.size === before) return [...all.values()]
    }
}
