/**
 * Regression: closing a chat handle while its first load is in flight must not
 * leave a live subscription. open() awaited the load and then subscribed
 * without checking, so a thread switched away from mid-load kept its adapter's
 * socket (and keepalive) for the rest of the session.
 */
import { readFileSync } from 'fs'
import { webcrypto } from 'crypto'
import { describe, it, expect } from 'vitest'
import vm from 'vm'
import path from 'path'
import { fileURLToPath } from 'url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const STORE_SRC = readFileSync(path.join(__dirname, '../src/scripts/chat/manifest.chat.store.js'), 'utf8')

function loadStore(persist) {
    const win = { Alpine: { reactive: (o) => o } }
    if (persist) win.ManifestChatPersist = persist
    const ctx = { window: win, console, Promise, Object, Array, Map, Set, Number, Date, JSON, setTimeout, queueMicrotask, isNaN, performance, crypto: { randomUUID: () => webcrypto.randomUUID(), getRandomValues: (a) => webcrypto.getRandomValues(a) } }
    ctx.globalThis = ctx
    vm.runInNewContext(STORE_SRC, ctx)
    return win.ManifestChatStore
}

const tick = () => new Promise((r) => setTimeout(r, 0))

/** Adapter whose loads resolve (or fail) on demand; counts live subscriptions. */
function adapter() {
    const pending = []
    const a = {
        live: 0, made: 0,
        load: () => new Promise((resolve, reject) => pending.push({ resolve, reject })),
        subscribe: (cid, handlers) => { a.handlers = handlers; a.live++; a.made++; let done = false; return () => { if (!done) { done = true; a.live-- } } },
        identity: () => ({ id: 'me' }),
        land: (i = 0) => pending[i].resolve({ messages: [] }),
        fail: (i = 0) => pending[i].reject(new Error('offline')),
    }
    return a
}

describe('chat handle closed during its first load', () => {
    it('never subscribes once closed', async () => {
        const store = loadStore()
        const a = adapter()
        const h = store.createHandle(a, 'c1')
        h.close()
        a.land()
        await tick()
        expect(a.made).toBe(0)
        expect(a.live).toBe(0)
        expect(h.live).toBe(false)
    })

    it('a handle closed after it loaded unsubscribes', async () => {
        const store = loadStore()
        const a = adapter()
        const h = store.createHandle(a, 'c1')
        a.land()
        await tick()
        expect(a.live).toBe(1)
        expect(h.live).toBe(true)
        h.close()
        expect(a.live).toBe(0)
        expect(h.live).toBe(false)
    })

    it('fast thread switching on slow loads leaves no live subscription but the open one', async () => {
        const store = loadStore()
        const a = adapter()
        let current = null
        for (let i = 0; i < 12; i++) {
            if (current) current.close()
            current = store.createHandle(a, 'c' + i)
        }
        for (let i = 0; i < 12; i++) a.land(i)
        await tick()
        expect(a.live).toBe(1)
        expect(a.made).toBe(1)
        current.close()
        expect(a.live).toBe(0)
    })

    it('a load that fails after close leaves no error state', async () => {
        const store = loadStore()
        const a = adapter()
        const h = store.createHandle(a, 'c1')
        h.close()
        a.fail()
        await tick()
        expect(h.status).not.toBe('error')
        expect(h.error).toBe(null)
    })

    it('a late connection signal does not mark a closed handle live', async () => {
        const store = loadStore()
        const a = adapter()
        const h = store.createHandle(a, 'c1')
        a.land()
        await tick()
        h.close()
        a.handlers.onConnection(true)
        expect(h.live).toBe(false)
    })

    it('a scope reset during the first load never subscribes', async () => {
        let hooks = null
        const persist = { attach: (id, hk) => { hooks = hk; return () => {} }, peek: () => null, hydrate: () => Promise.resolve(null), opened: () => {}, touch: () => {}, anyStale: () => false }
        const store = loadStore(persist)
        const a = adapter()
        const h = store.createHandle(a, 'c1')
        hooks.reset()
        a.land()
        await tick()
        expect(a.made).toBe(0)
        expect(h.status).toBe('idle')
    })
})
