// @vitest-environment happy-dom
/**
 * Persisted `$x` (PERF-PRIMITIVES-DESIGN.md §12.2).
 *
 * Same loader pattern as data-stale-first.test.js (real subscripts on real
 * Alpine in a vm context) plus `core/manifest.data.persist.js` and an
 * in-memory IndexedDB double (tests/helpers/indexeddb-double.js) that
 * survives across "page loads" so warm reloads can be replayed.
 */
import { readFileSync } from 'fs'
import { describe, it, expect, afterEach, beforeEach } from 'vitest'
import vm from 'vm'
import path from 'path'
import { fileURLToPath } from 'url'
import Alpine from 'alpinejs'
import { createIndexedDB } from './helpers/indexeddb-double.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const DATA = path.join(__dirname, '../src/scripts/data')
const read = f => [f, readFileSync(path.join(DATA, f), 'utf8')]
const SUBSCRIPTS = [
    'core/manifest.data.store.js',
    'core/manifest.data.persist.js',
    'shared/manifest.data.mutations.js',
    'shared/manifest.data.proxies.core.js',
    'shared/manifest.data.proxies.cache.js',
    'shared/proxies/creation/manifest.data.proxies.helpers.js',
    'shared/proxies/creation/manifest.data.proxies.array.js',
    'shared/proxies/creation/manifest.data.proxies.route.js',
    'shared/manifest.data.proxies.appwrite.js',
    'shared/manifest.data.proxies.magic.state.js',
    'shared/manifest.data.proxies.magic.core.js',
    'shared/manifest.data.main.js',
].map(read)
const API_SUBSCRIPT = read('core/manifest.data.api.js')

const VERSION = '0.5.195'
const DAY = 86400000
const idb = createIndexedDB()
const DB = () => `manifest:${window.location.origin}`
const released = []
const tick = () => Alpine.nextTick()
const sleep = (ms) => new Promise(r => setTimeout(r, ms))
const settle = async (ms = 80) => { await sleep(ms); await idb.idle() }
const rows = (prefix, n, from = 0) => Array.from({ length: n }, (_, i) => ({ $id: `${prefix}${from + i}`, name: `${prefix} ${from + i}`, n: from + i }))
const ids = (list) => (Array.isArray(list) ? list.map(r => r.$id) : [])
const record = (scope, source, rowsOrObject, extra = {}) => ({
    key: `${scope}|${source}`, scope, source, rows: rowsOrObject, savedAt: Date.now(),
    frameworkVersion: VERSION, deployment: null, locale: 'en', ...extra
})

function defaultManifest() {
    return {
        data: {
            chats: { url: 'https://api.test/chats', persist: { tier: 'boot', maxRows: 3, recent: 'lastMessageAt', strip: ['lastInboundPreview'] } },
            contacts: { url: 'https://api.test/contacts', persist: { tier: 'lazy', strip: ['email', 'custom*'] } },
            settings: { url: 'https://api.test/settings', persist: true },
            plain: { url: 'https://api.test/plain' },
        },
        persistence: { scope: '$auth.currentTeam?.$id' }
    }
}

async function load(opts = {}) {
    window.Alpine = Alpine
    // Silence the previous page-load's instance (shared happy-dom window)
    const prev = window.ManifestDataPersist
    if (prev) { prev.state.enabled = false; prev.state.scopeExpr = null; prev.state.pending.clear(); clearTimeout(prev.state.writeTimer) }
    Alpine.store('auth', opts.auth || { currentTeam: opts.team ? { $id: opts.team } : null })
    const manifest = opts.manifest || defaultManifest()
    const net = {
        calls: 0, byName: {}, fail: null, gate: null,
        rows: { chats: rows('c', 2), contacts: rows('k', 2), settings: { theme: 'dark', apiToken: 'x' }, plain: rows('p', 1) },
        rowsFor: null,
        fetchOk: true,
    }
    window.ManifestDataConfig = {
        ensureManifest: async () => manifest,
        isAppwriteCollection: ds => !!(ds && typeof ds === 'object' && ds.appwriteTableId),
        getAppwriteConfig: async () => ({ databaseId: 'db' }),
        getAppwriteTableId: ds => ds?.appwriteTableId || null,
        getAppwriteBucketId: () => null,
        getScope: () => null,
        getScopeColumns: () => ({ team: 'teamId', user: 'userId' }),
        getQueries: () => null,
        getDefaultLocale: () => null,
        getNestedValue: (obj, p) => p.split('.').reduce((c, k) => (c && c[k] !== undefined ? c[k] : undefined), obj),
        interpolateEnvVars: v => v,
    }
    if (!opts.realApi) {
        window.ManifestDataAPI = {
            loadFromAPI: async (ds) => {
                const name = ds.url.split('/').pop()
                const team = Alpine.store('auth')?.currentTeam?.$id || null
                net.calls++
                net.byName[name] = (net.byName[name] || 0) + 1
                if (net.gate) await net.gate
                if (net.fail) throw net.fail
                const data = net.rowsFor ? net.rowsFor(name, team) : net.rows[name]
                return Array.isArray(data) ? data.map(r => ({ ...r })) : { ...data }
            }
        }
    }
    window.ManifestComponentsRegistry = { manifest }
    delete window.ManifestDataRealtime
    delete window.ManifestDataPersist

    const ctx = {
        window, document, Alpine, console, setTimeout, clearTimeout, setInterval, clearInterval, queueMicrotask,
        requestAnimationFrame: cb => window.requestAnimationFrame(cb),
        cancelAnimationFrame: id => window.cancelAnimationFrame(id),
        CustomEvent: window.CustomEvent, Event: window.Event, location: window.location, history: window.history,
        indexedDB: opts.noIndexedDB ? undefined : idb.indexedDB,
        MANIFEST_BUILD_VERSION: VERSION,
        URL,
        fetch: async (url) => {
            net.calls++
            const name = String(url).split('/').pop()
            net.byName[name] = (net.byName[name] || 0) + 1
            if (net.gate) await net.gate
            if (!net.fetchOk) return { ok: false, status: 500, statusText: 'down', json: async () => null }
            return { ok: true, status: 200, json: async () => (net.rows[name] || []).map(r => ({ ...r })) }
        },
    }
    vm.createContext(ctx)
    const scripts = opts.realApi ? [SUBSCRIPTS[0], SUBSCRIPTS[1], API_SUBSCRIPT, ...SUBSCRIPTS.slice(2)] : SUBSCRIPTS
    for (const [name, src] of scripts) vm.runInContext(src, ctx, { filename: name })
    // A stall can pass the real boot cap; realCap keeps it
    if (!opts.realCap) window.ManifestDataPersist.BOOT_HYDRATE_MAX_WAIT_MS = 20000
    for (let i = 0; i < 600 && !Alpine.store('data')?._ready; i++) await sleep(5)
    const store = window.ManifestDataStore
    const main = window.ManifestDataMain
    const persist = window.ManifestDataPersist
    const $x = () => window._$xProxyFactory()
    const effect = (fn) => { const e = Alpine.effect(fn); released.push(e); return e }
    const gate = () => { let open; net.gate = new Promise(r => { open = r }); return () => { net.gate = null; open() } }
    const auth = () => Alpine.store('auth')
    const dispatch = (type) => window.dispatchEvent(new window.CustomEvent(type))
    return { store, main, persist, net, gate, $x, effect, auth, dispatch, data: () => Alpine.store('data'), records: () => idb.records(DB()) }
}

beforeEach(() => { idb.reset() })
afterEach(() => { released.splice(0).forEach(e => Alpine.release(e)); document.body.innerHTML = '' })

describe('off by default', () => {
    it('a manifest without `persist` never touches IndexedDB', async () => {
        const { main, persist, $x } = await load({ manifest: { data: { chats: { url: 'https://api.test/chats' } } } })
        await main.loadDataSource('chats')
        await persist.flushPending()
        await settle(20)
        expect(idb.opens).toBe(0)
        expect($x().chats.length).toBe(2)
        expect(window.ManifestData.persistence()).toEqual({ enabled: false, scope: '', sources: [] })
    })

    it('no IndexedDB at all → disabled, loads unaffected', async () => {
        const { main, persist, $x } = await load({ noIndexedDB: true })
        await main.loadDataSource('chats')
        await persist.flushPending()
        expect($x().chats.length).toBe(2)
        expect(persist.persistence().enabled).toBe(false)
    })
})

describe('boot tier', () => {
    it('hydrates before the network with $stale true, then the fresh landing reconciles by replacement', async () => {
        idb.seed(DB(), record('', 'chats', [...rows('c', 2), { $id: 'gone', name: 'stale only' }]))
        const { $x, net, gate, data, effect } = await load()
        expect(net.calls).toBe(0)
        expect(ids(data().chats)).toEqual(['c0', 'c1', 'gone'])
        const open = gate()
        let seen = null
        effect(() => { seen = { stale: $x().chats.$stale, n: $x().chats.length } })
        expect(seen).toEqual({ stale: true, n: 3 })
        await settle(10)
        expect(net.byName.chats).toBe(1) // the first read kicked the network load once
        const c0 = data().chats[0]
        const arr = data().chats
        expect($x().chats.$loading).toBe(true)
        net.rows.chats = [{ $id: 'c0', name: 'renamed', n: 0 }, { $id: 'c1', name: 'c 1', n: 1 }, { $id: 'c2', name: 'c 2', n: 2 }]
        open()
        await settle(60)
        await tick()
        expect(ids(data().chats)).toEqual(['c0', 'c1', 'c2'])
        expect(data().chats[0]).toBe(c0)
        expect(c0.name).toBe('renamed')
        expect(seen).toEqual({ stale: false, n: 3 })
        expect($x().chats.$stale).toBe(false)
        expect($x().chats.$loading).toBe(false)
        expect(net.byName.chats).toBe(1)
        void arr
    })

    it('all boot-tier keys are read in one transaction; a miss costs no network and no rows', async () => {
        const { data, net, persist } = await load()
        expect(data().chats).toBeUndefined()
        expect(data().settings).toBeUndefined()
        expect(net.calls).toBe(0)
        expect(persist.state.hydrated.has('chats')).toBe(true)
        expect(persist.state.hydrated.has('settings')).toBe(true)
        expect(persist.state.hydrated.has('contacts')).toBe(false) // lazy
        expect(idb.opens).toBe(1)
    })

    it('object sources hydrate whole', async () => {
        idb.seed(DB(), record('', 'settings', { theme: 'light', contentType: 'settings' }))
        const { data, persist } = await load()
        expect(data().settings.theme).toBe('light')
        expect(persist.persistence().sources.find(s => s.source === 'settings')).toMatchObject({ rows: 1, stale: true })
    })

    it('a late hydration is discarded once a fresh landing has happened', async () => {
        idb.seed(DB(), record('', 'chats', [...rows('c', 2), { $id: 'gone', name: 'late' }]))
        const release = idb.hold() // IndexedDB slower than the network and the boot cap
        const { main, data, $x } = await load({ realCap: true })
        expect(data()._ready).toBe(true) // the cap let boot go on
        expect(data().chats).toBeUndefined()
        await main.loadDataSource('chats')
        expect($x().chats.$stale).toBe(false)
        release()
        await settle(60)
        expect(ids(data().chats)).toEqual(['c0', 'c1'])
        expect($x().chats.$stale).toBe(false)
    })

    // Both orders inside one frame: `fresh` is queued before or after the snapshot, applied with it
    for (const first of ['fresh', 'snapshot']) {
        for (const [source, saved, live, seen] of [
            ['chats', [...rows('c', 2), { $id: 'gone' }], rows('c', 2), d => ids(d)],
            ['settings', { theme: 'light' }, { theme: 'dark' }, d => d.theme],
        ]) {
            it(`a snapshot queued in the same frame as a fresh landing never replaces it (${source}, ${first} first)`, async () => {
                const { store, persist, data } = await load()
                idb.seed(DB(), record('', source, saved))
                persist.state.hydrated.delete(source)
                const land = store.landRows
                const landFresh = () => land(source, live, { loading: false, ready: true, fresh: true })
                let landing
                store.landRows = (name, r, o) => {
                    if (!o.persistHydration) return land(name, r, o)
                    if (first === 'fresh') landing = landFresh()
                    const queued = land(name, r, o)
                    if (first === 'snapshot') landing = landFresh()
                    return queued
                }
                await persist.hydrate([source])
                await landing
                expect(landing).toBeDefined()
                expect(seen(data()[source])).toEqual(seen(live))
                expect(data()[`_${source}_state`].stale).toBe(false)
            })
        }
    }
})

describe('lazy tier', () => {
    it('hydrates on the first $x.<source> read and races the network', async () => {
        idb.seed(DB(), record('', 'contacts', rows('k', 3)))
        const { $x, data, net, gate } = await load()
        expect(data().contacts).toBeUndefined()
        const open = gate()
        void $x().contacts
        await settle(30)
        expect(ids(data().contacts)).toEqual(['k0', 'k1', 'k2'])
        expect($x().contacts.$stale).toBe(true)
        expect(net.byName.contacts).toBe(1)
        open()
        await settle(60)
        expect(ids(data().contacts)).toEqual(['k0', 'k1'])
        expect($x().contacts.$stale).toBe(false)
    })
})

describe('write path', () => {
    it('writes are debounced 500ms after the last landing of that source; due sources share one transaction', async () => {
        const { main, records } = await load()
        await main.loadDataSource('chats')
        await sleep(300)
        expect(records()).toEqual([])
        await main.loadDataSource('settings')
        await settle(250)
        expect(records().map(r => r.key)).toEqual(['|chats']) // only its own landings restart a source's debounce
        await settle(300)
        expect(records().map(r => r.key).sort()).toEqual(['|chats', '|settings'])
    })

    it('a source landing more often than the debounce still snapshots within the maximum wait', async () => {
        const { main, persist, records } = await load()
        await main.loadDataSource('chats')
        const store = window.ManifestDataStore
        let n = 0
        const busy = setInterval(() => { store.landRows('chats', [{ $id: 'c0', name: 'tick ' + (++n) }], { mode: 'append' }) }, 200)
        try {
            await sleep(persist.WRITE_MAX_WAIT_MS - 1200)
            expect(records()).toEqual([]) // every landing restarts the debounce
            await settle(1700)
            const rec = records().find(r => r.source === 'chats')
            expect(rec).toBeTruthy()
            expect(rec.rows[0].name).toMatch(/^tick /)
        } finally { clearInterval(busy) }
    }, 15000)

    it('strips configured names, globs and the built-in secret patterns', async () => {
        const { main, persist, records, net } = await load()
        net.rows.contacts = [{ $id: 'k0', name: 'Ann', email: 'a@x', customFields: { a: 1 }, customNote: 'n', apiToken: 't', clientSecret: 's', PASSWORD: 'p', credentialsBlob: 'c', ok: true }]
        await main.loadDataSource('contacts')
        await persist.flushPending()
        const rec = records().find(r => r.source === 'contacts')
        expect(rec.scope).toBe('')
        expect(rec.frameworkVersion).toBe(VERSION)
        expect(typeof rec.savedAt).toBe('number')
        expect(Object.keys(rec.rows[0]).sort()).toEqual(['$id', '_loadedFrom', '_locale', '_sourceType', 'contentType', 'name', 'ok'])
    })

    it('an object source persists whole after strip', async () => {
        const { main, persist, records } = await load()
        await main.loadDataSource('settings')
        await persist.flushPending()
        const rec = records().find(r => r.source === 'settings')
        expect(rec.rows.theme).toBe('dark')
        expect('apiToken' in rec.rows).toBe(false)
    })

    it('maxRows keeps the most recent by `recent`, in their original order', async () => {
        const { main, persist, records, net } = await load()
        net.rows.chats = [
            { $id: 'c0', lastMessageAt: '2026-09-01T00:00:00Z' },
            { $id: 'c1', lastMessageAt: '2026-09-05T00:00:00Z' },
            { $id: 'c2', lastMessageAt: '2026-08-01T00:00:00Z' },
            { $id: 'c3', lastMessageAt: '2026-09-03T00:00:00Z' },
            { $id: 'c4', lastMessageAt: '2026-09-02T00:00:00Z' },
        ]
        await main.loadDataSource('chats')
        await persist.flushPending()
        expect(ids(records().find(r => r.source === 'chats').rows)).toEqual(['c1', 'c3', 'c4'])
    })

    it('persistFilter returning null skips a row', async () => {
        const { main, persist, records } = await load()
        window.ManifestData.persistFilter('chats', row => (row.$id === 'c0' ? null : row))
        await main.loadDataSource('chats')
        await persist.flushPending()
        expect(ids(records().find(r => r.source === 'chats').rows)).toEqual(['c1'])
    })

    it('a quota error disables persistence for the session silently; loads are unaffected', async () => {
        const { main, persist, records, $x, net } = await load()
        idb.failPut = () => Object.assign(new Error('quota'), { name: 'QuotaExceededError' })
        await main.loadDataSource('chats')
        await persist.flushPending()
        expect(records()).toEqual([])
        const diag = persist.persistence()
        expect(diag.enabled).toBe(false)
        expect(diag.disabledReason).toBe('QuotaExceededError')
        net.rows.contacts = rows('k', 4)
        await main.loadDataSource('contacts')
        expect($x().contacts.length).toBe(4)
        await main.reloadDataSource('chats')
        expect($x().chats.length).toBe(2)
    })

    it('realtime-shaped landings re-snapshot; local optimistic writes alone do not', async () => {
        const { main, store, persist, records, data } = await load()
        await main.loadDataSource('chats')
        await persist.flushPending()
        window.ManifestDataMutations.updateEntryInStore('chats', 'c0', { name: 'local' })
        await settle(20)
        expect(persist.state.pending.size).toBe(0)
        await store.landRows('chats', [{ $id: 'c9', name: 'rt' }], { mode: 'append' })
        expect(persist.state.pending.size).toBe(1)
        await persist.flushPending()
        const rec = records().find(r => r.source === 'chats')
        expect(ids(rec.rows)).toEqual(['c0', 'c1', 'c9'])
        expect(rec.rows[0].name).toBe('local') // the next landing carries local writes
        void data
    })
})

describe('validity', () => {
    it('expired entries are ignored and deleted', async () => {
        idb.seed(DB(), record('', 'chats', rows('c', 2), { savedAt: Date.now() - 8 * DAY }))
        const { data, records } = await load()
        await settle(30)
        expect(data().chats).toBeUndefined()
        expect(records()).toEqual([])
    })

    it('a frameworkVersion major/minor mismatch is ignored and deleted', async () => {
        idb.seed(DB(), record('', 'chats', rows('c', 2), { frameworkVersion: '0.4.9' }))
        idb.seed(DB(), record('', 'settings', { theme: 'x' }, { frameworkVersion: '0.5.1' }))
        const { data, records } = await load()
        await settle(30)
        expect(data().chats).toBeUndefined()
        expect(data().settings.theme).toBe('x')
        expect(records().map(r => r.source)).toEqual(['settings'])
    })

    it('ttl is per source and parsed from duration strings', async () => {
        const manifest = defaultManifest()
        manifest.data.chats.persist.ttl = '1h'
        idb.seed(DB(), record('', 'chats', rows('c', 2), { savedAt: Date.now() - 2 * 3600000 }))
        const { data, persist } = await load({ manifest })
        expect(persist.state.sources.get('chats').ttl).toBe(3600000)
        expect(persist.state.sources.get('settings').ttl).toBe(7 * DAY)
        expect(data().chats).toBeUndefined()
    })
})

describe('scope', () => {
    it('boot with an unresolved scope: rows loaded meanwhile are kept, nothing is wiped or reloaded when the scope resolves', async () => {
        idb.seed(DB(), record('A', 'settings', { theme: 'from-disk' }))
        const { data, net, auth, dispatch, records, persist, main } = await load({ team: null, manifest: { ...defaultManifest(), appwrite: { auth: { teams: {} } } } })
        expect(persist.persistence().scope).toBe('')
        // The app reads sources before auth resolves (its own ordering); one network load each
        await main.loadDataSource('chats')
        expect(ids(data().chats)).toEqual(['c0', 'c1'])
        expect(net.byName.chats).toBe(1)
        await persist.flushPending()
        expect(records().filter(r => r.scope === '').length).toBe(0)   // nothing keyed under an unknown scope

        auth().currentTeam = { $id: 'A' }
        dispatch('manifest:auth:teams-loaded')
        expect(persist.persistence().scope).toBe('A')
        expect(ids(data().chats)).toEqual(['c0', 'c1'])   // not reset: boot, not a switch
        await settle(30)
        expect(net.byName.chats).toBe(1)                  // and not reloaded
        // A source that has not landed yet hydrates from A's record; a landed one is left alone
        for (let i = 0; i < 30 && !data().settings; i++) await settle(5)
        expect(data().settings.theme).toBe('from-disk')
        await persist.flushPending()
        expect(records().map(r => r.key).sort()).toEqual(['A|chats', 'A|settings'])
        expect(records().find(r => r.key === 'A|chats').rows.map(r => r.$id)).toEqual(['c0', 'c1'])
    })

    it('is the expression value, "" while null/undefined, keyed into the record', async () => {
        const { persist, main, records } = await load({ team: 'A' })
        expect(persist.persistence().scope).toBe('A')
        await main.loadDataSource('chats')
        await persist.flushPending()
        expect(records()[0].key).toBe('A|chats')
        expect(records()[0].scope).toBe('A')
    })

    it('a scope change wipes the previous scope, clears memory rows, and rehydrates — no cross-scope row at any step', async () => {
        idb.seed(DB(), record('A', 'chats', rows('a', 2)))
        idb.seed(DB(), record('B', 'chats', rows('b', 1)))
        idb.seed(DB(), record('B', 'settings', { theme: 'b' }))
        const { $x, data, net, gate, auth, dispatch, records, effect, persist } = await load({ team: 'A' })
        // the response is shaped by the team the REQUEST was made for (a real server ignores later switches)
        net.rowsFor = (name, team) => (team === 'B' ? { chats: rows('b', 2) }[name] : { chats: rows('a', 3) }[name]) || []
        expect(ids(data().chats)).toEqual(['a0', 'a1'])
        const open = gate() // the A request stays in flight across the switch
        void $x().chats
        await settle(10)
        expect(net.byName.chats).toBe(1)

        // Observe every version of the source from the switch on
        const seen = []
        effect(() => { seen.push(ids(data().chats)) })
        expect(seen).toEqual([['a0', 'a1']])
        seen.length = 0

        auth().currentTeam = { $id: 'B' }
        dispatch('manifest:auth:teams-loaded')
        // synchronously after the event: memory cleared, nothing from A
        expect(data().chats).toBe(null)
        expect(persist.persistence().scope).toBe('B')
        for (let i = 0; i < 30 && !(data().chats && data().chats.length); i++) await settle(5)
        expect(ids(data().chats)).toEqual(['b0'])
        expect($x().chats.$stale).toBe(true)
        expect(data().settings.theme).toBe('b')
        expect(records().map(r => r.key).sort()).toEqual(['B|chats', 'B|settings'])
        await settle(10)
        expect(net.byName.chats).toBe(2) // B's own request, kicked by the read of hydrated rows

        open() // A's response (superseded) lands nowhere; B's reconciles
        await settle(60)
        expect(ids(data().chats)).toEqual(['b0', 'b1'])
        expect($x().chats.$loading).toBe(false)
        expect($x().chats.$stale).toBe(false)
        for (const snapshot of seen) expect(snapshot.some(id => id.startsWith('a'))).toBe(false)
        expect(seen.length).toBeGreaterThan(2)
    })

    it('re-evaluates reactively when the auth store changes without an event', async () => {
        idb.seed(DB(), record('B', 'chats', rows('b', 1)))
        const { data, auth, persist } = await load({ team: 'A' })
        auth().currentTeam = { $id: 'B' }
        await settle(30)
        expect(persist.persistence().scope).toBe('B')
        expect(ids(data().chats)).toEqual(['b0'])
    })

    it('evaluation errors fall back to "" without throwing', async () => {
        const manifest = defaultManifest()
        manifest.persistence.scope = '$nothing.here.$id'
        const { persist } = await load({ manifest })
        expect(persist.persistence().scope).toBe('')
    })
})

describe('$wipe', () => {
    async function seeded() {
        const ctx = await load({ team: 'A' })
        idb.seed(DB(), record('A', 'chats', rows('a', 2)))
        idb.seed(DB(), record('A', 'settings', { theme: 'a' }))
        idb.seed(DB(), record('B', 'chats', rows('b', 2)))
        return ctx
    }
    it('$wipe(source) deletes that source in the current scope only', async () => {
        const { $x, records } = await seeded()
        await $x().$wipe('chats')
        expect(records().map(r => r.key).sort()).toEqual(['A|settings', 'B|chats'])
    })
    it('$wipe() deletes every persisted source of the current scope', async () => {
        const { $x, records } = await seeded()
        await $x().$wipe()
        expect(records().map(r => r.key)).toEqual(['B|chats'])
    })
    it('$wipe({ all: true }) clears every scope', async () => {
        const { $x, records } = await seeded()
        await $x().$wipe({ all: true })
        expect(records()).toEqual([])
    })
    it('a pending debounced write does not resurrect a wiped source', async () => {
        const { $x, main, persist, records } = await seeded()
        await main.loadDataSource('chats')
        expect(persist.state.pending.has('chats')).toBe(true)
        await $x().$wipe('chats')
        await settle(600)
        expect(records().map(r => r.key).sort()).toEqual(['A|settings', 'B|chats'])
    })
})

describe('auth events', () => {
    it('logout wipes the scope and clears memory rows', async () => {
        const { main, persist, records, auth, dispatch, data } = await load({ team: 'A' })
        idb.seed(DB(), record('B', 'chats', rows('b', 2)))
        await main.loadDataSource('chats')
        await persist.flushPending()
        expect(records().map(r => r.key).sort()).toEqual(['A|chats', 'B|chats'])
        auth().currentTeam = null
        dispatch('manifest:auth:logout')
        await settle(40)
        expect(records().map(r => r.key)).toEqual(['B|chats'])
        expect(data().chats).toBe(null)
        expect(persist.persistence().scope).toBe('')
    })

    it('session-cleared wipes the single-tenant scope too', async () => {
        const manifest = defaultManifest()
        delete manifest.persistence
        const { main, persist, records, dispatch } = await load({ manifest })
        await main.loadDataSource('chats')
        await persist.flushPending()
        expect(records().map(r => r.key)).toEqual(['|chats'])
        dispatch('manifest:auth:session-cleared')
        await settle(40)
        expect(records()).toEqual([])
    })
})

describe('auth-dependent sources without persistence.scope', () => {
    const mineManifest = () => ({ data: { mine: { url: 'https://api.test/mine', scope: 'user', persist: true } } })
    const signedIn = id => ({ _initialized: true, isAuthenticated: true, user: { $id: id } })
    const signedOut = () => ({ _initialized: true, isAuthenticated: false, user: null })
    const offline = () => ({ ...signedOut(), _sessionUnverified: true })

    it("a signed-out boot (genuine no-session) never hydrates the previous user's snapshot, and drops it", async () => {
        idb.seed(DB(), record('', 'mine', rows('a', 2), { identity: 'u1' }))
        const { data, records } = await load({ manifest: mineManifest(), auth: signedOut() })
        await settle(40)
        expect(data().mine).toBeUndefined()
        expect(records()).toEqual([])
    })

    it("an offline boot never hydrates the previous user's snapshot, but keeps it", async () => {
        idb.seed(DB(), record('', 'mine', rows('a', 2), { identity: 'u1' }))
        const { data, records } = await load({ manifest: mineManifest(), auth: offline() })
        await settle(40)
        expect(data().mine).toBeUndefined()
        expect(records().map(r => [r.key, r.identity])).toEqual([['|mine', 'u1']])
    })

    it('the kept snapshot hydrates once the session check recovers as the same user', async () => {
        idb.seed(DB(), record('', 'mine', rows('a', 2), { identity: 'u1' }))
        const { data, auth, dispatch, gate } = await load({ manifest: mineManifest(), auth: offline() })
        await settle(40)
        expect(data().mine).toBeUndefined()
        const open = gate()
        Object.assign(auth(), signedIn('u1'), { _sessionUnverified: false })
        dispatch('manifest:auth:login')
        await settle(40)
        expect(ids(data().mine)).toEqual(['a0', 'a1'])
        open()
    })

    it("a different signed-in identity drops the previous user's snapshot", async () => {
        idb.seed(DB(), record('', 'mine', rows('a', 2), { identity: 'u1' }))
        const { data, records } = await load({ manifest: mineManifest(), auth: signedIn('u2') })
        await settle(40)
        expect(ids(data().mine)).not.toEqual(['a0', 'a1'])
        expect(records().filter(r => r.identity === 'u1')).toEqual([])
    })

    it('an unstamped (pre-identity) snapshot is not trusted either', async () => {
        idb.seed(DB(), record('', 'mine', rows('a', 2)))
        const { data } = await load({ manifest: mineManifest(), auth: signedIn('u1') })
        await settle(40)
        expect(data().mine).toBeUndefined()
    })

    it('the same user hydrates their own snapshot', async () => {
        idb.seed(DB(), record('', 'mine', rows('a', 2), { identity: 'u1' }))
        const { data } = await load({ manifest: mineManifest(), auth: signedIn('u1') })
        await settle(40)
        expect(ids(data().mine)).toEqual(['a0', 'a1'])
    })

    it('waits for auth to settle, then hydrates only for the matching identity', async () => {
        idb.seed(DB(), record('', 'mine', rows('a', 2), { identity: 'u1' }))
        const { data, auth, dispatch } = await load({ manifest: mineManifest(), auth: { _initialized: false } })
        await settle(40)
        expect(data().mine).toBeUndefined()
        Object.assign(auth(), signedIn('u1'))
        dispatch('manifest:auth:initialized')
        await settle(40)
        expect(ids(data().mine)).toEqual(['a0', 'a1'])
    })

    it('snapshots are stamped with the identity they were read under', async () => {
        const { main, persist, records } = await load({ manifest: mineManifest(), auth: signedIn('u7') })
        await main.loadDataSource('mine')
        await persist.flushPending()
        expect(records().map(r => [r.key, r.identity])).toEqual([['|mine', 'u7']])
    })
})

describe('permission-scoped Appwrite sources (no scope, no $auth. query)', () => {
    const permManifest = () => ({ data: { projects: { appwriteTableId: 'projects', persist: true } } })
    const signedIn = id => ({ _initialized: true, isAuthenticated: true, user: { $id: id } })
    const signedOut = () => ({ _initialized: true, isAuthenticated: false, user: null })
    const offline = () => ({ ...signedOut(), _sessionUnverified: true })
    beforeEach(() => {
        window.ManifestDataQueries = { buildAppwriteQueries: async () => [] }
        window.ManifestDataAppwrite = { loadTableRows: async () => { const who = Alpine.store('auth')?.user?.$id || 'anon'; return rows(`${who}-`, 1) } }
    })
    afterEach(() => { delete window.ManifestDataQueries; delete window.ManifestDataAppwrite })

    it('snapshots are stamped with the identity they were read under', async () => {
        const { main, persist, records } = await load({ manifest: permManifest(), auth: signedIn('u7') })
        await main.loadDataSource('projects')
        await persist.flushPending()
        expect(records().map(r => [r.key, r.identity])).toEqual([['|projects', 'u7']])
    })

    it("a guest boot never hydrates the previous user's snapshot, and drops it", async () => {
        idb.seed(DB(), record('', 'projects', rows('a', 2), { identity: 'u1' }))
        const { data, records } = await load({ manifest: permManifest(), auth: signedOut() })
        await settle(40)
        expect(ids(data().projects)).not.toContain('a0')
        expect(records().filter(r => r.identity === 'u1')).toEqual([])
    })

    it("another user's boot never hydrates it either", async () => {
        idb.seed(DB(), record('', 'projects', rows('a', 2), { identity: 'u1' }))
        const { data } = await load({ manifest: permManifest(), auth: signedIn('u2') })
        await settle(40)
        expect(ids(data().projects)).not.toContain('a0')
    })

    it('an offline boot keeps the snapshot and shows it once the session confirms the same user', async () => {
        idb.seed(DB(), record('', 'projects', rows('a', 2), { identity: 'u1' }))
        const { data, auth, dispatch, gate, records } = await load({ manifest: permManifest(), auth: offline() })
        await settle(40)
        expect(ids(data().projects)).not.toContain('a0')
        expect(records().map(r => r.identity)).toEqual(['u1'])
        const open = gate()
        Object.assign(auth(), signedIn('u1'), { _sessionUnverified: false })
        dispatch('manifest:auth:login')
        await settle(40)
        expect(ids(data().projects)).toEqual(['a0', 'a1'])
        open()
    })
})

describe('permission-scoped Appwrite sources before the session is confirmed', () => {
    const pub = (tier = 'boot') => ({ data: { posts: { appwriteTableId: 'posts', persist: { tier } } } })
    const signedIn = id => ({ _initialized: true, isAuthenticated: true, user: { $id: id } })
    const offline = () => ({ _initialized: true, isAuthenticated: false, user: null, _sessionUnverified: true })
    const lastKnown = (id) => window.localStorage.setItem('manifest:auth:state', JSON.stringify(id ? { isAuthenticated: true, user: { $id: id } } : { isAuthenticated: false, user: null }))
    let hang
    beforeEach(() => {
        hang = true
        window.ManifestDataQueries = { buildAppwriteQueries: async () => [] }
        window.ManifestDataAppwrite = {
            loadTableRows: async () => {
                if (hang) return new Promise(() => {})
                const who = Alpine.store('auth')?.user?.$id || 'anon'
                return rows(`${who}-`, 1)
            }
        }
    })
    afterEach(() => { delete window.ManifestDataQueries; delete window.ManifestDataAppwrite; window.localStorage.removeItem('manifest:auth:state') })

    it("auth still booting: the last-known user's snapshot paints before the network", async () => {
        lastKnown('u1')
        idb.seed(DB(), record('', 'posts', rows('p', 2), { identity: 'u1' }))
        const { data, main } = await load({ manifest: pub(), auth: { _initialized: false } })
        main.loadDataSource('posts')
        await settle(60)
        expect(ids(data().posts)).toEqual(['p0', 'p1'])
    })

    it('auth still booting, signed out last time: the signed-out snapshot paints', async () => {
        lastKnown(null)
        idb.seed(DB(), record('', 'posts', rows('p', 2), { identity: '' }))
        const { data, main } = await load({ manifest: pub(), auth: { _initialized: false } })
        main.loadDataSource('posts')
        await settle(60)
        expect(ids(data().posts)).toEqual(['p0', 'p1'])
    })

    it("auth still booting: another user's snapshot never paints, and is kept", async () => {
        lastKnown('u2')
        idb.seed(DB(), record('', 'posts', rows('p', 2), { identity: 'u1' }))
        const { data, main, records } = await load({ manifest: pub(), auth: { _initialized: false } })
        main.loadDataSource('posts')
        await settle(60)
        expect(ids(data().posts)).not.toContain('p0')
        expect(records().map(r => r.identity)).toEqual(['u1'])
    })

    it("offline boot: the last-known user's snapshot is shown", async () => {
        lastKnown('u1')
        idb.seed(DB(), record('', 'posts', rows('p', 2), { identity: 'u1' }))
        const { data, main } = await load({ manifest: pub(), auth: offline() })
        main.loadDataSource('posts')
        await settle(60)
        expect(ids(data().posts)).toEqual(['p0', 'p1'])
    })

    it("the session resolving to a different user drops the shown snapshot and reloads as them", async () => {
        lastKnown('u1')
        idb.seed(DB(), record('', 'posts', rows('p', 2), { identity: 'u1' }))
        const { data, main, auth, dispatch, records } = await load({ manifest: pub(), auth: { _initialized: false } })
        main.loadDataSource('posts')
        await settle(60)
        expect(ids(data().posts)).toEqual(['p0', 'p1'])
        hang = false
        Object.assign(auth(), signedIn('u2'))
        dispatch('manifest:auth:initialized')
        await settle(80)
        expect(ids(data().posts)).toEqual(['u2-0'])
        expect(records().filter(r => r.identity === 'u1')).toEqual([])
    })

    it('rows read as one user are never saved under the next identity', async () => {
        hang = false
        const { main, persist, auth, records } = await load({ manifest: pub('lazy'), auth: signedIn('u1') })
        await main.loadDataSource('posts')
        await settle(20)
        Object.assign(auth(), { isAuthenticated: true, isAnonymous: true, user: { $id: 'g1' } })
        await persist.flushPending()
        expect(records().filter(r => ids(r.rows).includes('u1-0') && r.identity !== 'u1')).toEqual([])
    })

    it('an identity event cancels a pending save of the previous identity', async () => {
        hang = false
        const { main, persist, auth, dispatch, records } = await load({ manifest: pub('lazy'), auth: signedIn('u1') })
        await main.loadDataSource('posts')
        await settle(20)
        expect(persist.state.pending.has('posts')).toBe(true)
        window.ManifestDataAppwrite.loadTableRows = () => new Promise(() => {})
        Object.assign(auth(), signedIn('u2'))
        dispatch('manifest:auth:login')
        expect(persist.state.pending.has('posts')).toBe(false)
        await persist.flushPending()
        expect(records()).toEqual([])
    })

    it("offline boot, then the session check finds no session: the last-known user's rows and snapshot go", async () => {
        lastKnown('u1')
        idb.seed(DB(), record('', 'posts', rows('p', 2), { identity: 'u1' }))
        const { data, main, auth, records } = await load({ manifest: pub(), auth: offline() })
        main.loadDataSource('posts')
        await settle(60)
        expect(ids(data().posts)).toEqual(['p0', 'p1'])
        // auth's recheck no-session branch: cleared, verified, mirrored signed out, session-cleared
        hang = false
        Object.assign(auth(), { _sessionUnverified: false, isAuthenticated: false, user: null })
        lastKnown(null)
        window.dispatchEvent(new window.CustomEvent('manifest:auth:session-cleared'))
        await settle(80)
        expect(ids(data().posts)).not.toContain('p0')
        expect(records().filter(r => r.identity === 'u1')).toEqual([])
    })

    it('a sign-out reaching an unverified tab before auth marks it verified still drops the rows', async () => {
        lastKnown('u1')
        idb.seed(DB(), record('', 'posts', rows('p', 2), { identity: 'u1' }))
        const { data, main, records } = await load({ manifest: pub(), auth: offline() })
        main.loadDataSource('posts')
        await settle(60)
        expect(ids(data().posts)).toEqual(['p0', 'p1'])
        lastKnown(null)
        window.dispatchEvent(new window.CustomEvent('manifest:auth:session-cleared'))
        await settle(80)
        expect(ids(data().posts)).not.toContain('p0')
        expect(records().filter(r => r.identity === 'u1')).toEqual([])
    })

    for (const last of ['u1', '', undefined]) {
        it(`rows read while auth boots (last known ${JSON.stringify(last)}) are never saved under a different confirmed identity`, async () => {
            if (last !== undefined) lastKnown(last || null)
            hang = false
            let who = 'u1'
            window.ManifestDataAppwrite.loadTableRows = async () => rows(`${who}-`, 1)
            const { main, persist, auth, dispatch, records } = await load({ manifest: pub(), auth: { _initialized: false } })
            await main.loadDataSource('posts')
            await settle(10)
            who = 'u2'
            window.ManifestDataAppwrite.loadTableRows = () => new Promise(() => {})
            Object.assign(auth(), signedIn('u2'))
            dispatch('manifest:auth:initialized')
            await settle(30)
            await persist.flushPending()
            expect(records().filter(r => ids(r.rows).includes('u1-0'))).toEqual([])
        })
    }

    it('rows read while auth boots are saved once the session confirms the last-known user', async () => {
        lastKnown('u1')
        hang = false
        const { main, persist, auth, dispatch, records } = await load({ manifest: pub(), auth: { _initialized: false } })
        Object.assign(auth(), { user: { $id: 'u1' } })
        await main.loadDataSource('posts')
        await settle(10)
        Object.assign(auth(), signedIn('u1'))
        dispatch('manifest:auth:initialized')
        await settle(30)
        await persist.flushPending()
        expect(records().map(r => [r.identity, ids(r.rows)])).toEqual([['u1', ['u1-0']]])
    })
})

describe('offline boot: guest-auto deadline and same-user recovery', () => {
    // Own table id: reads of other sources (stale retry listeners from earlier page-loads) are not counted
    const pub = () => ({ data: { items: { appwriteTableId: 'items', persist: { tier: 'boot' } } } })
    const scoped = () => ({ data: { items: { appwriteTableId: 'items', scope: 'user', persist: { tier: 'boot' } } } })
    const signedIn = id => ({ _initialized: true, isAuthenticated: true, user: { $id: id } })
    const offline = () => ({ _initialized: true, isAuthenticated: false, user: null, _sessionUnverified: true })
    const lastKnown = (id) => window.localStorage.setItem('manifest:auth:state', JSON.stringify(id ? { isAuthenticated: true, user: { $id: id } } : { isAuthenticated: false, user: null }))
    const netDown = () => Object.assign(new Error('Failed to fetch'), { code: 0, type: '' })
    let down, calls
    beforeEach(() => {
        down = true
        calls = []
        window.ManifestDataQueries = { buildAppwriteQueries: async () => [] }
        window.ManifestDataAppwrite = {
            loadTableRows: async (db, tableId) => {
                const who = Alpine.store('auth')?.user?.$id || 'anon'
                if (tableId === 'items') calls.push(who)
                if (down) throw netDown()
                return rows(`${who}-`, 1)
            }
        }
    })
    afterEach(() => { delete window.ManifestDataQueries; delete window.ManifestDataAppwrite; window.localStorage.removeItem('manifest:auth:state') })

    it("offline with a guest-auto deadline: a scoped source keeps the last-known user's rows, settled, past it", async () => {
        lastKnown('u1')
        idb.seed(DB(), record('', 'items', rows('m', 2), { identity: 'u1' }))
        window.ManifestDataQueries = { buildAppwriteQueries: async () => (Alpine.store('auth')?.isAuthenticated ? [] : null) }
        const { data, main, records } = await load({ manifest: scoped(), auth: { ...offline(), _guestAuto: true, _signInPendingUntil: Date.now() + 300 } })
        main.loadDataSource('items')
        await settle(600)
        expect(ids(data().items)).toEqual(['m0', 'm1'])
        expect(data()._items_state.ready).toBe(true)
        expect(data()._items_state.loading).toBe(false)
        expect(calls).toEqual([])
        expect(records().map(r => r.identity)).toEqual(['u1'])
    })

    it('offline boot, then the session check recovers as the same user: a permission-only source reloads', async () => {
        // Own source name: leaked reload listeners from earlier tests target 'items' only
        lastKnown('u1')
        const recCalls = []
        const load0 = window.ManifestDataAppwrite.loadTableRows
        window.ManifestDataAppwrite.loadTableRows = async (db, tableId) => {
            if (tableId === 'recovered') recCalls.push(Alpine.store('auth')?.user?.$id || 'anon')
            return load0(db, tableId)
        }
        idb.seed(DB(), record('', 'recovered', rows('p', 2), { identity: 'u1' }))
        const { data, main, auth, dispatch } = await load({ manifest: { data: { recovered: { appwriteTableId: 'recovered', persist: { tier: 'boot' } } } }, auth: offline() })
        await main.loadDataSource('recovered').catch(() => {})
        await settle(60)
        expect(ids(data().recovered)).toEqual(['p0', 'p1'])
        expect(data()._recovered_state.error).toBeTruthy()
        expect(recCalls).toEqual(['anon'])
        // auth's recheck: verified as u1, login dispatched
        down = false
        Object.assign(auth(), signedIn('u1'), { _sessionUnverified: false })
        dispatch('manifest:auth:login')
        await settle(80)
        expect(recCalls).toEqual(['anon', 'u1'])
        expect(ids(data().recovered)).toEqual(['u1-0'])
        expect(data()._recovered_state.error).toBeNull()
    })

    it('the same with no mirrored identity (storage cleared)', async () => {
        const { data, main, auth, dispatch } = await load({ manifest: pub(), auth: offline() })
        await main.loadDataSource('items').catch(() => {})
        await settle(60)
        expect(calls).toEqual(['anon'])
        down = false
        Object.assign(auth(), signedIn('u1'), { _sessionUnverified: false })
        dispatch('manifest:auth:login')
        await settle(80)
        expect(calls).toEqual(['anon', 'u1'])
        expect(ids(data().items)).toEqual(['u1-0'])
    })

    it('a normal boot confirming the last-known user does not reload (rows were read under that session)', async () => {
        lastKnown('u1')
        down = false
        const { data, main, auth, dispatch } = await load({ manifest: pub(), auth: { _initialized: false } })
        Object.assign(auth(), { user: { $id: 'u1' } })
        await main.loadDataSource('items')
        await settle(20)
        expect(calls).toEqual(['u1'])
        Object.assign(auth(), signedIn('u1'))
        dispatch('manifest:auth:initialized')
        await settle(80)
        expect(calls).toEqual(['u1'])
        expect(ids(data().items)).toEqual(['u1-0'])
    })

    it('recovery as a different user still drops the shown snapshot and loads as them', async () => {
        lastKnown('u1')
        idb.seed(DB(), record('', 'items', rows('p', 2), { identity: 'u1' }))
        const { data, main, auth, dispatch, records } = await load({ manifest: pub(), auth: offline() })
        await main.loadDataSource('items').catch(() => {})
        await settle(60)
        expect(ids(data().items)).toEqual(['p0', 'p1'])
        down = false
        Object.assign(auth(), signedIn('u2'), { _sessionUnverified: false })
        dispatch('manifest:auth:login')
        await settle(80)
        expect(ids(data().items)).toEqual(['u2-0'])
        expect(records().filter(r => r.identity === 'u1')).toEqual([])
    })
})

describe('offline/unverified: last-known identity rows stay for every source kind', () => {
    // Own table ids: stale reset/retry listeners from earlier page-loads only reload sources by name
    const pub = () => ({ data: { kept: { appwriteTableId: 'kept', persist: { tier: 'boot' } } } })
    const scoped = () => ({ data: { kept: { appwriteTableId: 'kept', scope: 'user', persist: { tier: 'boot' } } } })
    const signedIn = id => ({ _initialized: true, isAuthenticated: true, user: { $id: id } })
    const offline = () => ({ _initialized: true, isAuthenticated: false, user: null, _sessionUnverified: true })
    const lastKnown = (id) => window.localStorage.setItem('manifest:auth:state', JSON.stringify(id ? { isAuthenticated: true, user: { $id: id } } : { isAuthenticated: false, user: null }))
    const netDown = () => Object.assign(new Error('Failed to fetch'), { code: 0, type: '' })
    let down, calls
    beforeEach(() => {
        down = true
        calls = []
        window.ManifestDataQueries = { buildAppwriteQueries: async () => [] }
        window.ManifestDataAppwrite = {
            loadTableRows: async (db, tableId) => {
                const who = Alpine.store('auth')?.user?.$id || 'anon'
                if (tableId === 'kept' || tableId === 'keptq') calls.push(who)
                if (down) throw netDown()
                return rows(`${who}-`, 1)
            }
        }
    })
    afterEach(() => { delete window.ManifestDataQueries; delete window.ManifestDataAppwrite; window.localStorage.removeItem('manifest:auth:state') })

    it("offline boot: a scoped source shows the last-known user's snapshot and never empties it", async () => {
        lastKnown('u1')
        idb.seed(DB(), record('', 'kept', rows('m', 2), { identity: 'u1' }))
        window.ManifestDataQueries = { buildAppwriteQueries: async () => (Alpine.store('auth')?.isAuthenticated ? [] : null) }
        const { data, main } = await load({ manifest: scoped(), auth: offline() })
        const seen = []
        const stop = Alpine.effect(() => { seen.push(ids(data().kept).join(',')) })
        await main.loadDataSource('kept')
        await settle(80)
        Alpine.release(stop)
        expect(ids(data().kept)).toEqual(['m0', 'm1'])
        expect(data()._kept_state.ready).toBe(true)
        expect(seen.filter(s => s === '').length).toBeLessThanOrEqual(1)
        expect(seen.slice(seen.indexOf('m0,m1'))).not.toContain('')
        expect(calls).toEqual([])
    })

    it("offline boot: an $auth.-query source shows the last-known user's snapshot and keeps it", async () => {
        lastKnown('u1')
        idb.seed(DB(), record('', 'keptMine', rows('q', 2), { identity: 'u1' }))
        window.ManifestDataQueries = { buildAppwriteQueries: async () => (Alpine.store('auth')?.isAuthenticated ? [] : null) }
        const manifest = { data: { keptMine: { appwriteTableId: 'keptq', queries: [{ equal: ['ownerId', '$auth.$id'] }], persist: { tier: 'boot' } } } }
        const { data, main } = await load({ manifest, auth: offline() })
        await main.loadDataSource('keptMine')
        await settle(80)
        expect(ids(data().keptMine)).toEqual(['q0', 'q1'])
        expect(data()._keptMine_state.ready).toBe(true)
        expect(calls).toEqual([])
    })

    it('offline boot: a permission-only source keeps the snapshot after its read fails', async () => {
        lastKnown('u1')
        idb.seed(DB(), record('', 'kept', rows('p', 2), { identity: 'u1' }))
        const { data, main } = await load({ manifest: pub(), auth: offline() })
        await main.loadDataSource('kept').catch(() => {})
        await settle(80)
        expect(ids(data().kept)).toEqual(['p0', 'p1'])
    })

    it("offline scoped source: the session check finding no session drops the rows and the snapshot", async () => {
        lastKnown('u1')
        idb.seed(DB(), record('', 'kept', rows('m', 2), { identity: 'u1' }))
        window.ManifestDataQueries = { buildAppwriteQueries: async () => (Alpine.store('auth')?.isAuthenticated ? [] : null) }
        const { data, main, auth, dispatch, records } = await load({ manifest: scoped(), auth: offline() })
        await main.loadDataSource('kept')
        await settle(80)
        expect(ids(data().kept)).toEqual(['m0', 'm1'])
        Object.assign(auth(), { _sessionUnverified: false, isAuthenticated: false, user: null })
        lastKnown(null)
        dispatch('manifest:auth:session-cleared')
        await settle(80)
        expect(ids(data().kept)).not.toContain('m0')
        expect(records().filter(r => r.identity === 'u1')).toEqual([])
    })

    it('offline scoped source: an explicit logout drops the rows and the snapshot', async () => {
        lastKnown('u1')
        idb.seed(DB(), record('', 'kept', rows('m', 2), { identity: 'u1' }))
        window.ManifestDataQueries = { buildAppwriteQueries: async () => (Alpine.store('auth')?.isAuthenticated ? [] : null) }
        const { data, main, auth, dispatch, records } = await load({ manifest: scoped(), auth: offline() })
        await main.loadDataSource('kept')
        await settle(80)
        expect(ids(data().kept)).toEqual(['m0', 'm1'])
        Object.assign(auth(), { _sessionUnverified: false, isAuthenticated: false, user: null })
        lastKnown(null)
        dispatch('manifest:auth:logout')
        await settle(80)
        expect(ids(data().kept)).not.toContain('m0')
        expect(records().filter(r => r.identity === 'u1')).toEqual([])
    })

    it('offline scoped source: recovery as a different user drops the rows and loads as them', async () => {
        lastKnown('u1')
        idb.seed(DB(), record('', 'kept', rows('m', 2), { identity: 'u1' }))
        window.ManifestDataQueries = { buildAppwriteQueries: async () => (Alpine.store('auth')?.isAuthenticated ? [] : null) }
        const { data, main, auth, dispatch, records } = await load({ manifest: scoped(), auth: offline() })
        await main.loadDataSource('kept')
        await settle(80)
        expect(ids(data().kept)).toEqual(['m0', 'm1'])
        down = false
        Object.assign(auth(), signedIn('u2'), { _sessionUnverified: false })
        dispatch('manifest:auth:login')
        await settle(80)
        expect(ids(data().kept)).toEqual(['u2-0'])
        expect(records().filter(r => r.identity === 'u1')).toEqual([])
    })
})

describe('diagnostics', () => {
    it('ManifestData.persistence() reports scope, tiers, row counts and staleness', async () => {
        const savedAt = Date.now() - 1000
        idb.seed(DB(), record('A', 'chats', rows('a', 2), { savedAt }))
        const { main, persist } = await load({ team: 'A' })
        const before = window.ManifestData.persistence()
        expect(before.enabled).toBe(true)
        expect(before.scope).toBe('A')
        expect(before.sources.find(s => s.source === 'chats')).toEqual({ source: 'chats', tier: 'boot', rows: 2, savedAt, stale: true })
        expect(before.sources.find(s => s.source === 'contacts')).toEqual({ source: 'contacts', tier: 'lazy', rows: null, savedAt: null, stale: true })
        await main.loadDataSource('chats')
        await persist.flushPending()
        const after = window.ManifestData.persistence().sources.find(s => s.source === 'chats')
        expect(after.stale).toBe(false)
        expect(after.savedAt).toBeGreaterThan(savedAt)
    })
})

describe('shared record store (primitive 3 surface)', () => {
    it('reads/writes stamped records under the scope prefix; scope wipes cover them', async () => {
        const { persist, records, auth, dispatch } = await load({ team: 'A' })
        const r = persist.records
        expect(r.enabled()).toBe(true)
        expect(r.key('chat', 'conv1')).toBe('A|chat|conv1')
        await r.put([{ key: r.key('chat', 'conv1'), rows: [{ id: 'm1' }] }, { key: r.key('chat', 'conv2'), rows: [] }])
        const stored = records().find(x => x.key === 'A|chat|conv1')
        expect(stored).toMatchObject({ scope: 'A', frameworkVersion: VERSION, locale: 'en', rows: [{ id: 'm1' }] })
        expect(typeof stored.savedAt).toBe('number')
        const [hit, miss] = await r.get(['A|chat|conv1', 'A|chat|nope'])
        expect(hit.rows).toEqual([{ id: 'm1' }])
        expect(miss).toBeUndefined()
        expect(r.valid(hit)).toBe(true)
        expect(r.valid({ ...hit, savedAt: Date.now() - 2 * DAY }, DAY)).toBe(false)
        expect(await r.keys('A|chat|')).toEqual(['A|chat|conv1', 'A|chat|conv2'])
        await r.delete(['A|chat|conv2'])
        expect(await r.keys('A|chat|')).toEqual(['A|chat|conv1'])
        auth().currentTeam = { $id: 'B' }
        dispatch('manifest:auth:teams-loaded')
        await settle(40)
        expect(records().map(x => x.key)).toEqual([])
        expect(r.key('chat', 'conv1')).toBe('B|chat|conv1')
    })

    it('enable() turns the store on when no $x source opted in', async () => {
        const { persist } = await load({ manifest: { data: { chats: { url: 'https://api.test/chats' } } } })
        expect(persist.records.enabled()).toBe(false)
        expect(persist.records.enable()).toBe(true)
        await persist.records.put([{ key: persist.records.key('chat', 'c'), rows: [] }])
        expect(await persist.records.keys('|chat|')).toEqual(['|chat|c'])
    })
})

describe('API-URL sources (P5 follow-up)', () => {
    it('a failed reload keeps live rows and sets $error — never the default value', async () => {
        const manifest = defaultManifest()
        manifest.data.chats.defaultValue = []
        const { main, net, $x, data } = await load({ manifest, realApi: true })
        await main.loadDataSource('chats')
        const c0 = data().chats[0]
        expect($x().chats.length).toBe(2)
        net.fetchOk = false
        const result = await main.reloadDataSource('chats')
        expect(result).toBe(null)
        expect($x().chats.length).toBe(2)
        expect(data().chats[0]).toBe(c0)
        expect($x().chats.$error).toMatch(/500/)
        expect($x().chats.$loading).toBe(false)
        expect($x().chats.$stale).toBe(false)
    })

    it('a failed first load lands the default value with $error set and stays stale', async () => {
        const manifest = defaultManifest()
        manifest.data.plain.defaultValue = [{ $id: 'fallback' }]
        const { main, net, $x } = await load({ manifest, realApi: true })
        net.fetchOk = false
        await main.loadDataSource('plain')
        expect(ids(Alpine.store('data').plain)).toEqual(['fallback'])
        expect($x().plain.$error).toMatch(/500/)
        expect($x().plain.$stale).toBe(true)
        expect($x().plain.$ready).toBe(true)
    })
})
