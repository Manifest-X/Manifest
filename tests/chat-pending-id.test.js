/**
 * Regression: pending-row client ids must be globally unique, and an old
 * message must never claim a pending bubble.
 *
 * `send()` used to mint `'tmp_' + (++seq)` from a per-store counter, so ids
 * repeated across tabs, reloads and days. Servers keep the clientId on the
 * message (`meta.clientId`), and `claimPending` matched any same-author
 * incoming message by it, load pages included. An older page (or another
 * conversation in an aggregate store) carrying the same `tmp_N` hijacked the
 * pending bubble: it showed the old text, and the old message vanished when
 * the ack re-keyed the row.
 */
import { readFileSync } from 'fs'
import { webcrypto } from 'crypto'
import { describe, it, expect } from 'vitest'
import vm from 'vm'
import path from 'path'
import { fileURLToPath } from 'url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const STORE_SRC = readFileSync(path.join(__dirname, '../src/scripts/chat/manifest.chat.store.js'), 'utf8')

const NATIVE = { randomUUID: () => webcrypto.randomUUID(), getRandomValues: (a) => webcrypto.getRandomValues(a) }

function loadStore(crypto = NATIVE) {
    const win = { Alpine: { reactive: (o) => o } }
    const ctx = { window: win, console, Promise, Object, Array, Map, Number, Date, JSON, setTimeout, queueMicrotask, isNaN, performance }
    if (crypto) ctx.crypto = crypto
    ctx.globalThis = ctx
    vm.runInNewContext(STORE_SRC, ctx)
    return win.ManifestChatStore
}

const tick = () => new Promise((r) => setTimeout(r, 0))
const me = { id: 'me' }

/** Held-ack adapter: seed page, one older page, manual live emits. */
function adapter({ seed = [], older = [], ackConversationId } = {}) {
    let onMessage = null, handlers = null, resolveAck = null, draft = null, sentTo = null
    const a = {
        drafts: [],
        identity: () => me,
        async load(_cid, win) {
            if (win && win.before != null) return { messages: older, cursorOlder: null, atStart: true }
            return { messages: seed, participants: [], cursorOlder: seed.length ? seed[0].id : null, atStart: !seed.length, atEnd: true }
        },
        subscribe(_cid, h) { handlers = h; onMessage = h.onMessage; return () => {} },
        gap: (hint) => handlers.onGap(hint),
        send(cid, d) { sentTo = cid; draft = d; a.drafts.push(d); return new Promise((r) => { resolveAck = r }) },
        emit: (m) => onMessage(m),
        lastDraft: () => draft,
        ack: (id) => resolveAck({ id, ts: 5000, conversationId: ackConversationId || sentTo }),
    }
    return a
}

/** Adapter that acks immediately — for id-minting tests. */
function quickAdapter() {
    const drafts = []
    return {
        drafts,
        identity: () => me,
        async load() { return { messages: [], participants: [], atStart: true, atEnd: true } },
        async send(_cid, d) { drafts.push(d); return { id: 'srv_' + drafts.length, ts: drafts.length } },
    }
}

const seedMsg = (id, cid = 'conv1', ts = 100) => ({ id, conversationId: cid, author: { id: 'ana' }, body: { text: 'seed ' + id }, ts, status: 'delivered' })
const oldMine = (clientId, cid = 'conv1') => ({ id: 'm_old', conversationId: cid, author: me, body: { text: 'old text' }, ts: 10, status: 'delivered', meta: { clientId } })

async function open(a, cid = 'conv1', opts = {}, crypto) {
    const h = loadStore(crypto).createHandle(a, cid, opts)
    await tick()
    return h
}

const LEGACY = /^tmp_\d+$/

describe('$chat pending client ids are globally unique', () => {
    it('two fresh stores each sending once mint different client ids', async () => {
        const a1 = quickAdapter(), a2 = quickAdapter()
        const h1 = await open(a1), h2 = await open(a2)
        await h1.send({ text: 'x' }); await h2.send({ text: 'x' })
        expect(a1.drafts[0].clientId).not.toBe(a2.drafts[0].clientId)
    })

    it('1,000 sends mint unique ids, none of the legacy tmp_<int> shape', async () => {
        const a = quickAdapter()
        const h = await open(a)
        for (let i = 0; i < 1000; i++) await h.send({ text: 'n' + i })
        const ids = a.drafts.map((d) => d.clientId)
        expect(new Set(ids).size).toBe(1000)
        expect(ids.every((id) => id.startsWith('tmp_') && !LEGACY.test(id))).toBe(true)
    })

    it('uses crypto.randomUUID when available', async () => {
        const a = quickAdapter()
        const h = await open(a)
        await h.send({ text: 'x' })
        expect(a.drafts[0].clientId).toMatch(/^tmp_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/)
    })

    it('falls back to crypto.getRandomValues when randomUUID is undefined', async () => {
        const a = quickAdapter()
        const h = await open(a, 'conv1', {}, { getRandomValues: NATIVE.getRandomValues })
        for (let i = 0; i < 200; i++) await h.send({ text: 'n' + i })
        const ids = a.drafts.map((d) => d.clientId)
        expect(new Set(ids).size).toBe(200)
        expect(ids.every((id) => /^tmp_[0-9a-f]{32}$/.test(id))).toBe(true)
    })

    it('falls back to time + Math.random with no crypto at all', async () => {
        const a = quickAdapter()
        const h = await open(a, 'conv1', {}, null)
        for (let i = 0; i < 200; i++) await h.send({ text: 'n' + i })
        const ids = a.drafts.map((d) => d.clientId)
        expect(new Set(ids).size).toBe(200)
        expect(ids.every((id) => id.startsWith('tmp_') && !LEGACY.test(id) && id.length > 16)).toBe(true)
    })
})

describe('$chat old messages never claim a pending bubble', () => {
    async function scenario({ seed, clientId, cid = 'conv1', opts = {}, oldCid }) {
        const a = adapter({ seed, older: [oldMine(clientId, oldCid || cid)] })
        const h = await open(a, cid, opts)
        const sending = h.send({ body: { text: 'hello' } })
        await h.loadOlder()
        const pending = h.messages.find((m) => m._optimistic)
        expect(pending).toBeTruthy()
        expect(pending.body.text).toBe('hello')
        expect(pending.id).toBe(a.lastDraft().clientId)
        expect(h.messages.find((m) => m.id === 'm_old').body.text).toBe('old text')
        a.ack('m_new')
        await sending
        expect(h.messages).toHaveLength(seed.length + 2)
        expect(h.messages.find((m) => m.id === 'm_new').body.text).toBe('hello')
        expect(h.messages.find((m) => m.id === 'm_old').body.text).toBe('old text')
        expect(h.messages.filter((m) => m._optimistic)).toHaveLength(0)
    }

    it('legacy tmp_3 on an older page stays its own row', async () => {
        // one seed message: the old scheme would have minted tmp_3 for this send
        await scenario({ seed: [seedMsg('s1')], clientId: 'tmp_3' })
    })

    it('the exact id the old scheme would mint for this send stays its own row', async () => {
        // two seed messages: handle id ++, two upserts ++, send ++ → tmp_4
        await scenario({ seed: [seedMsg('s1', 'conv1', 100), seedMsg('s2', 'conv1', 101)], clientId: 'tmp_4' })
    })

    it('aggregate store: an old message from another conversation stays its own row', async () => {
        await scenario({ seed: [seedMsg('s1', 'c1')], clientId: 'tmp_3', cid: 'agg:p1', opts: { aggregate: true }, oldCid: 'c2' })
    })

    it('aggregate store: a live old message from another conversation stays its own row', async () => {
        const a = adapter({ seed: [seedMsg('s1', 'c1')] })
        const h = await open(a, 'agg:p1', { aggregate: true })
        const sending = h.send({ body: { text: 'hello' } })
        a.emit(oldMine('tmp_3', 'c2'))
        expect(h.messages.find((m) => m._optimistic).body.text).toBe('hello')
        a.ack('m_new')
        await sending
        expect(h.messages.map((m) => m.id).sort()).toEqual(['m_new', 'm_old', 's1'])
    })

    it('a late echo heals a failed row (send threw, server stored it)', async () => {
        const a = adapter()
        const h = await open(a)
        a.send = async (_cid, d) => { a.drafts.push(d); throw new Error('offline') }
        await h.send({ body: { text: 'hello' } }).catch(() => {})
        expect(h.messages[0].status).toBe('failed')
        const cid = a.drafts[a.drafts.length - 1].clientId
        a.emit({ id: 'm_srv', conversationId: 'conv1', author: me, body: { text: 'hello' }, ts: 9, meta: { clientId: cid } })
        expect(h.messages).toHaveLength(1)
        expect(h.messages[0].id).toBe('m_srv')
        expect(h.messages[0].status).not.toBe('failed')
        expect(h.messages[0].statusReason).toBeUndefined()
        expect(h.messages[0]._optimistic).toBeFalsy()
    })

    it('an echo that reports its own failure keeps its reason', async () => {
        const a = adapter()
        const h = await open(a)
        a.send = async (_cid, d) => { a.drafts.push(d); throw new Error('offline') }
        await h.send({ body: { text: 'hello' } }).catch(() => {})
        const cid = a.drafts[a.drafts.length - 1].clientId
        a.emit({ id: 'm_srv', conversationId: 'conv1', author: me, body: { text: 'hello' }, ts: 9, status: 'failed', statusReason: 'window', meta: { clientId: cid } })
        expect(h.messages).toHaveLength(1)
        expect(h.messages[0].status).toBe('failed')
        expect(h.messages[0].statusReason).toBe('window')
    })
})

describe('$chat own echo still claims its pending bubble', () => {
    const echo = (a, cid, id = 'm_new') => ({ id, conversationId: cid, author: me, body: a.lastDraft().body, ts: 5000, status: 'delivered', meta: { clientId: a.lastDraft().clientId } })

    it('live echo before the ack merges into the pending row, no duplicate', async () => {
        const a = adapter({ seed: [seedMsg('s1')] })
        const h = await open(a)
        const sending = h.send({ body: { text: 'hello' } })
        a.emit(echo(a, 'conv1'))
        expect(h.messages).toHaveLength(2)
        expect(h.messages.find((m) => m.id === 'm_new')._optimistic).toBeFalsy()
        a.ack('m_new')
        await sending
        expect(h.messages.map((m) => m.id).sort()).toEqual(['m_new', 's1'])
    })

    it('rehome: echo and ack carry a new conversationId — still one row, lastRehome set', async () => {
        const a = adapter({ ackConversationId: 'conv2' })
        const h = await open(a)
        const sending = h.send({ body: { text: 'hello' } })
        a.emit(echo(a, 'conv2'))
        expect(h.messages).toHaveLength(1)
        expect(h.messages[0].id).toBe('m_new')
        a.ack('m_new')
        await sending
        expect(h.messages).toHaveLength(1)
        expect(h.messages[0].conversationId).toBe('conv2')
        expect(h.lastRehome).toEqual({ from: 'conv1', to: 'conv2' })
    })

    it('aggregate: live echo routed to a member conversation claims the row', async () => {
        const a = adapter({ seed: [seedMsg('s1', 'c1')], ackConversationId: 'c1' })
        const h = await open(a, 'agg:p1', { aggregate: true })
        const sending = h.send({ body: { text: 'hello' } })
        a.emit(echo(a, 'c1'))
        expect(h.messages).toHaveLength(2)
        a.ack('m_new')
        await sending
        expect(h.messages.map((m) => m.id).sort()).toEqual(['m_new', 's1'])
        expect(h.messages.find((m) => m.id === 'm_new').conversationId).toBe('c1')
    })

    it('same-conversation backfill page carrying our clientId claims the row', async () => {
        const a = adapter({ seed: [seedMsg('s1')] })
        const h = await open(a)
        const sending = h.send({ body: { text: 'hello' } })
        a.load = async () => ({ messages: [echo(a, 'conv1')] })
        a.gap({ since: 's1' })
        await tick()
        expect(h.messages).toHaveLength(2)
        expect(h.messages.find((m) => m.id === 'm_new').body.text).toBe('hello')
        a.ack('m_new')
        await sending
        expect(h.messages.map((m) => m.id).sort()).toEqual(['m_new', 's1'])
    })

    it('aggregate: backfill page with our clientId before the ack claims the row', async () => {
        const a = adapter({ seed: [seedMsg('s1', 'c1')], ackConversationId: 'c1' })
        const h = await open(a, 'agg:p1', { aggregate: true })
        const sending = h.send({ body: { text: 'hello' } })
        a.load = async () => ({ messages: [echo(a, 'c1')] })
        a.gap({ since: 's1' })
        await tick()
        expect(h.messages).toHaveLength(2)
        expect(h.messages.find((m) => m.id === 'm_new')._optimistic).toBeFalsy()
        a.ack('m_new')
        await sending
        expect(h.messages.map((m) => m.id).sort()).toEqual(['m_new', 's1'])
    })
})
