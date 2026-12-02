/**
 * x-pay click guard: the element stays busy once a redirect has started.
 */
import { readFileSync } from 'fs'
import { describe, it, expect } from 'vitest'
import vm from 'vm'
import { fileURLToPath } from 'url'
import path from 'path'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const SRC = readFileSync(path.join(__dirname, '..', 'src', 'scripts', 'payments', 'manifest.payments.directive.js'), 'utf8')

function mount({ initiate, modifiers = [] }) {
    const listeners = {}
    const timers = []
    let directive
    const win = {
        ManifestPayments: { initiate, portal: initiate },
        addEventListener: (t, fn) => { (listeners[t] ||= []).push(fn) },
        removeEventListener: (t, fn) => { listeners[t] = (listeners[t] || []).filter((f) => f !== fn) }
    }
    const ctx = {
        window: win,
        Alpine: { directive: (_n, fn) => { directive = fn }, evaluate: () => null },
        document: { addEventListener() {} },
        console,
        setTimeout: (fn, ms) => { timers.push({ fn, ms }); return timers.length },
        clearTimeout: (id) => { if (timers[id - 1]) timers[id - 1].fn = () => {} }
    }
    vm.createContext(ctx)
    vm.runInContext(SRC, ctx)
    win.ManifestPaymentsDirective.initialize()

    const attrs = {}
    let click
    const el = {
        disabled: false,
        getAttribute: (k) => attrs[k] ?? null,
        setAttribute: (k, v) => { attrs[k] = v },
        removeAttribute: (k) => { delete attrs[k] },
        addEventListener: (_t, fn) => { click = fn },
        removeEventListener() {}
    }
    let cleared = 0
    ctx.clearTimeout = (id) => { cleared++; if (timers[id - 1]) timers[id - 1].fn = () => {} }
    const cleanups = []
    directive(el, { expression: "'ref'", modifiers }, { evaluateLater: () => (cb) => cb('ref'), cleanup: (fn) => cleanups.push(fn) })
    const press = async () => { click({ preventDefault() {} }); await new Promise((r) => setImmediate(r)) }
    const fire = (type, e) => (listeners[type] || []).slice().forEach((fn) => fn(e))
    return { el, press, fire, timers, listeners, cleanups, cleared: () => cleared, busy: () => attrs['aria-busy'] === 'true' }
}

describe('x-pay busy guard', () => {
    it('stays busy after a redirect, so a second press starts nothing', async () => {
        let calls = 0
        const m = mount({ initiate: async () => { calls++; return { status: 'redirected' } } })
        await m.press()
        expect(m.busy()).toBe(true)
        expect(m.el.disabled).toBe(true)
        await m.press()
        expect(calls).toBe(1)
    })

    it('releases when the page comes back from the back/forward cache', async () => {
        const m = mount({ initiate: async () => ({ status: 'redirected' }) })
        await m.press()
        m.fire('pageshow', { persisted: false })
        expect(m.busy()).toBe(true)
        m.fire('pageshow', { persisted: true })
        expect(m.busy()).toBe(false)
        expect(m.el.disabled).toBe(false)
        expect(m.listeners.pageshow).toEqual([])
    })

    it('releases after a timeout when the page never left', async () => {
        const m = mount({ initiate: async () => ({ status: 'redirected' }) })
        await m.press()
        expect(m.timers).toHaveLength(1)
        expect(m.timers[0].ms).toBeGreaterThanOrEqual(5000)
        m.timers[0].fn()
        expect(m.busy()).toBe(false)
        expect(m.el.disabled).toBe(false)
        expect(m.listeners.pageshow).toEqual([])
    })

    it('releases at once for an overlay result and for a failure', async () => {
        const done = mount({ initiate: async () => ({ status: 'complete' }) })
        await done.press()
        expect(done.busy()).toBe(false)
        expect(done.el.disabled).toBe(false)

        const failed = mount({ initiate: async () => { throw new Error('nope') } })
        await failed.press()
        expect(failed.busy()).toBe(false)
        expect(failed.el.disabled).toBe(false)
    })

    it('leaves an element that was already disabled as it was', async () => {
        const m = mount({ initiate: async () => ({ status: 'redirected' }) })
        m.el.disabled = true
        await m.press()
        m.fire('pageshow', { persisted: true })
        expect(m.el.disabled).toBe(true)
    })

    it('drops its pageshow listener and timer when the element is removed', async () => {
        const m = mount({ initiate: async () => ({ status: 'redirected' }) })
        await m.press()
        m.cleanups.forEach((fn) => fn())
        expect(m.listeners.pageshow).toEqual([])
        expect(m.cleared()).toBe(1)
        expect(m.busy()).toBe(false)
        expect(m.el.disabled).toBe(false)
    })

    it('arms nothing when the element is removed before the redirect result arrives', async () => {
        let settle
        const m = mount({ initiate: () => new Promise((r) => { settle = r }) })
        await m.press()
        m.cleanups.forEach((fn) => fn())
        settle({ status: 'redirected' })
        await new Promise((r) => setImmediate(r))
        expect(m.timers).toHaveLength(0)
        expect(m.busy()).toBe(false)
    })

    it('can be pressed again after a release, and holds again', async () => {
        let calls = 0
        const m = mount({ initiate: async () => { calls++; return { status: 'redirected' } } })
        await m.press()
        m.fire('pageshow', { persisted: true })
        await m.press()
        expect(calls).toBe(2)
        expect(m.busy()).toBe(true)
        expect(m.listeners.pageshow).toHaveLength(1)
    })

    it('holds a portal redirect the same way', async () => {
        const m = mount({ initiate: async () => ({ status: 'redirected' }), modifiers: ['portal'] })
        await m.press()
        expect(m.busy()).toBe(true)
    })

    it('disarms the earlier hold when a second run overlaps it', async () => {
        const m = mount({ initiate: async () => ({ status: 'redirected' }) })
        await m.press()
        m.el.removeAttribute('aria-busy')
        await m.press()
        expect(m.listeners.pageshow).toHaveLength(1)
        m.timers[0].fn()
        expect(m.busy()).toBe(true)
        m.timers[1].fn()
        expect(m.busy()).toBe(false)
        expect(m.el.disabled).toBe(false)
    })

    it('an earlier hold cannot release the element while a later request is pending', async () => {
        let settle
        let n = 0
        const m = mount({ initiate: () => (++n === 1 ? Promise.resolve({ status: 'redirected' }) : new Promise((r) => { settle = r })) })
        await m.press()
        m.el.removeAttribute('aria-busy')
        await m.press()
        m.timers[0].fn()
        m.fire('pageshow', { persisted: true })
        expect(m.busy()).toBe(true)
        expect(m.el.disabled).toBe(true)
        settle({ status: 'complete' })
        await new Promise((r) => setImmediate(r))
        expect(m.busy()).toBe(false)
        expect(m.el.disabled).toBe(false)
    })
})
