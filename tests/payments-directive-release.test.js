// @vitest-environment happy-dom
/**
 * x-pay redirect hold: the paths that release it (timeout, bfcache restore, teardown), under real Alpine.
 */
import { readFileSync } from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest'
import Alpine from 'alpinejs'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const SRC = readFileSync(path.join(__dirname, '../src/scripts/payments/manifest.payments.directive.js'), 'utf8')

const HOLD = 10000
const pageshow = new Set()
let initiate

const flush = async () => { for (let i = 0; i < 20; i++) await Promise.resolve() }

function show(persisted) {
    const e = new Event('pageshow')
    Object.defineProperty(e, 'persisted', { value: persisted })
    window.dispatchEvent(e)
}

async function mount() {
    const root = document.createElement('div')
    root.setAttribute('x-data', '')
    root.innerHTML = `<button type="button" x-pay="'pro'">Buy</button>`
    document.body.appendChild(root)
    await flush()
    const btn = root.querySelector('button')
    const press = async () => { btn.click(); await flush() }
    return { root, btn, press, busy: () => btn.getAttribute('aria-busy') === 'true' }
}

beforeAll(() => {
    const add = window.addEventListener.bind(window)
    const remove = window.removeEventListener.bind(window)
    window.addEventListener = (t, fn, o) => { if (t === 'pageshow') pageshow.add(fn); return add(t, fn, o) }
    window.removeEventListener = (t, fn, o) => { if (t === 'pageshow') pageshow.delete(fn); return remove(t, fn, o) }
    window.Alpine = globalThis.Alpine = Alpine
    window.ManifestPayments = { initiate: (...a) => initiate(...a), portal: (...a) => initiate(...a) }
    new Function(SRC)()
    window.ManifestPaymentsDirective.initialize()
    Alpine.start()
})

beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    initiate = vi.fn(async () => ({ status: 'redirected' }))
})

afterEach(async () => {
    document.body.innerHTML = ''
    await flush()
    vi.useRealTimers()
    pageshow.clear()
})

describe('x-pay hold: timeout', () => {
    it('stays busy until the full hold elapses, then releases and disarms', async () => {
        const m = await mount()
        await m.press()
        expect(m.busy()).toBe(true)
        expect(m.btn.disabled).toBe(true)
        expect(pageshow.size).toBe(1)

        vi.advanceTimersByTime(HOLD - 1)
        expect(m.busy()).toBe(true)
        vi.advanceTimersByTime(1)
        expect(m.busy()).toBe(false)
        expect(m.btn.disabled).toBe(false)
        expect(pageshow.size).toBe(0)
        expect(vi.getTimerCount()).toBe(0)

        await m.press()
        expect(initiate).toHaveBeenCalledTimes(2)
        expect(m.busy()).toBe(true)
    })
})

describe('x-pay hold: bfcache restore', () => {
    it('releases on a persisted pageshow only, and clears the hold timer', async () => {
        const m = await mount()
        await m.press()
        show(false)
        expect(m.busy()).toBe(true)
        show(true)
        expect(m.busy()).toBe(false)
        expect(m.btn.disabled).toBe(false)
        expect(pageshow.size).toBe(0)
        expect(vi.getTimerCount()).toBe(0)
    })

    it('a restored hold\'s old timer cannot release a later hold', async () => {
        const m = await mount()
        await m.press()
        vi.advanceTimersByTime(HOLD / 2)
        show(true)
        await m.press()
        expect(m.busy()).toBe(true)
        vi.advanceTimersByTime(HOLD / 2)
        expect(m.busy()).toBe(true)
        vi.advanceTimersByTime(HOLD / 2)
        expect(m.busy()).toBe(false)
    })
})

describe('x-pay hold: teardown', () => {
    it('removing the element mid-hold clears the timer, the pageshow listener and the click handler', async () => {
        const m = await mount()
        await m.press()
        expect(pageshow.size).toBe(1)
        m.root.remove()
        await flush()
        expect(vi.getTimerCount()).toBe(0)
        expect(pageshow.size).toBe(0)
        expect(m.busy()).toBe(false)
        expect(m.btn.disabled).toBe(false)

        await m.press()
        expect(initiate).toHaveBeenCalledTimes(1)
        expect(vi.getTimerCount()).toBe(0)
    })

    it('removing the element before the redirect result arrives arms nothing', async () => {
        let settle
        initiate = vi.fn(() => new Promise((r) => { settle = r }))
        const m = await mount()
        await m.press()
        expect(m.busy()).toBe(true)
        m.root.remove()
        await flush()
        settle({ status: 'redirected' })
        await flush()
        expect(vi.getTimerCount()).toBe(0)
        expect(pageshow.size).toBe(0)
        expect(m.busy()).toBe(false)
    })
})
