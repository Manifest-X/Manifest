/**
 * @vitest-environment happy-dom
 *
 * Loader: releasing the parse-time hide rule also drops its last-resort timer and load fallback.
 */
import { readFileSync } from 'fs'
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import path from 'path'
import { fileURLToPath } from 'url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const CODE = readFileSync(path.join(__dirname, '../src/scripts/manifest.js'), 'utf8')
const LAST_RESORT_MS = 10000
const pendingRules = () => [...document.querySelectorAll('style')].filter(s => s.textContent.includes('x-show')).length

let timers, cleared, loadAdded, loadRemoved

function boot() {
    window.happyDOM.setURL('https://site.example/')
    window.happyDOM.settings.handleDisabledFileLoadingAsSuccess = true
    document.head.innerHTML = '<link rel="manifest" href="/manifest.json">'
    document.body.innerHTML = '<main x-data><p x-show="false">x</p></main>'
    const s = document.createElement('script')
    s.setAttribute('src', '/scripts/manifest.js')
    s.setAttribute('data-modules', 'tooltips')
    s.setAttribute('data-alpine', '/__alpine.js')
    document.head.appendChild(s)
    Object.defineProperty(document, 'readyState', { configurable: true, get: () => 'loading' })
    new Function(CODE)()
    delete document.readyState
}

beforeEach(() => {
    for (const k of ['__manifestLoaderStarted', '__manifestLoaded', '__manifestReady', '__manifestReadyCoordinator', 'Manifest', 'ManifestPending', 'Alpine']) delete window[k]
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } })))
    if (!window.requestIdleCallback) window.requestIdleCallback = (fn) => setTimeout(fn, 0)
    timers = []; cleared = new Set(); loadAdded = []; loadRemoved = []
    const setT = window.setTimeout, clearT = window.clearTimeout
    vi.spyOn(window, 'setTimeout').mockImplementation((fn, ms, ...a) => { const id = setT(fn, ms, ...a); if (ms === LAST_RESORT_MS) timers.push(id); return id })
    vi.spyOn(window, 'clearTimeout').mockImplementation((id) => { cleared.add(id); return clearT(id) })
    const add = window.addEventListener.bind(window), remove = window.removeEventListener.bind(window)
    vi.spyOn(window, 'addEventListener').mockImplementation((type, fn, opts) => { if (type === 'load' && String(fn).includes('pendingStyle')) loadAdded.push(fn); return add(type, fn, opts) })
    vi.spyOn(window, 'removeEventListener').mockImplementation((type, fn, opts) => { if (type === 'load') loadRemoved.push(fn); return remove(type, fn, opts) })
})

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals() })

describe('loader: parse-time hide release', () => {
    it('clears the last-resort timer when Alpine starts after DOMContentLoaded', () => {
        boot()
        expect(pendingRules()).toBe(1)
        document.dispatchEvent(new Event('DOMContentLoaded'))
        expect(timers.length).toBe(1)
        document.dispatchEvent(new Event('alpine:initialized'))
        expect(pendingRules()).toBe(0)
        expect(cleared.has(timers[0])).toBe(true)
    })

    it('arms no last-resort timer when Alpine starts before DOMContentLoaded', () => {
        boot()
        document.dispatchEvent(new Event('alpine:initialized'))
        document.dispatchEvent(new Event('DOMContentLoaded'))
        expect(timers.filter(id => !cleared.has(id)).length).toBe(0)
    })

    it('removes the window load fallback on release', () => {
        boot()
        expect(loadAdded.length).toBe(1)
        document.dispatchEvent(new Event('alpine:initialized'))
        expect(loadRemoved).toContain(loadAdded[0])
    })
})
