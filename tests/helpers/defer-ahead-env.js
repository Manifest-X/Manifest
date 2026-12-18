// Shared env for the P8.1b resume-ahead tests: popover polyfill, real Alpine, defer module with suspend on, fake timers
import { readFileSync } from 'fs'
import { expect, beforeAll, beforeEach, afterEach, vi } from 'vitest'
import path from 'path'
import { fileURLToPath } from 'url'
import Alpine from 'alpinejs'

const __dirname = path.dirname(fileURLToPath(import.meta.url))

export const openPopovers = new WeakSet()
const origMatches = Element.prototype.matches
const fire = (el, type, oldState, newState) => el.dispatchEvent(Object.assign(new Event(type), { oldState, newState }))
HTMLElement.prototype.showPopover = function () {
    if (openPopovers.has(this)) return
    fire(this, 'beforetoggle', 'closed', 'open')
    openPopovers.add(this)
    setTimeout(() => fire(this, 'toggle', 'closed', 'open'))
}
HTMLElement.prototype.hidePopover = function () {
    if (!openPopovers.has(this)) return
    fire(this, 'beforetoggle', 'open', 'closed')
    openPopovers.delete(this)
    setTimeout(() => fire(this, 'toggle', 'open', 'closed'))
}
Element.prototype.matches = function (sel) {
    if (sel === ':popover-open') return openPopovers.has(this)
    return origMatches.call(this, sel)
}

export const docListeners = []
const origDocAdd = document.addEventListener.bind(document)
document.addEventListener = (type, ...rest) => { docListeners.push(type); return origDocAdd(type, ...rest) }

window.__manifestLoaderStarted = true
window.Alpine = Alpine
window.ManifestDeferConfig = { suspend: true, ...globalThis.__deferAheadConfig }
export const S = globalThis.S = Alpine.reactive({ n: 10, list: ['a', 'b', 'c'] })
export const runs = {}
globalThis.count = (k, v) => { runs[k] = (runs[k] || 0) + 1; return v }

await import(/* @vite-ignore */ 'data:text/javascript,' + encodeURIComponent(
    readFileSync(path.join(__dirname, '../../src/scripts/manifest.defer.js'), 'utf8')
))

export const D = window.ManifestDefer
export const INTENT = 60, IDLE = 2100
export const step = (ms = 0) => vi.advanceTimersByTimeAsync(ms)
export const settle = async () => { for (let i = 0; i < 3; i++) await step(0) }

export function mount(html) {
    const host = document.createElement('div')
    host.innerHTML = html
    document.body.appendChild(host)
    Alpine.initTree(host)
    return host
}
export const $ = (sel) => document.querySelector(sel)
export const over = (el) => el.dispatchEvent(new Event('pointerover', { bubbles: true }))
export const out = (el, to = document.body) => el.dispatchEvent(Object.assign(new Event('pointerout', { bubbles: true }), { relatedTarget: to }))
export const focus = (el) => el.dispatchEvent(new Event('focusin', { bubbles: true }))
export const blur = (el) => el.dispatchEvent(Object.assign(new Event('focusout', { bubbles: true }), { relatedTarget: null }))
export const down = (el) => el.dispatchEvent(new Event('pointerdown', { bubbles: true }))

// Open once, close: the menu is rendered and suspended, then state moves on while closed
export async function closedMenu(id, html) {
    mount(html)
    const p = $('#' + id)
    p.showPopover()
    await settle()
    p.hidePopover()
    await settle()
    expect(D.isSuspended(p)).toBe(true)
    S.n = 3
    await settle()
    return p
}
export const menuHtml = (id) => `<div x-data><button id="${id}-t" popovertarget="${id}"><span id="${id}-ti">open</span></button>
    <menu popover id="${id}"><span id="${id}-s" x-text="count('${id}', S.n)"></span><template x-for="i in S.list" :key="i"><li x-text="i + S.n"></li></template></menu></div>`

export function useAheadEnv() {
    beforeAll(() => { Alpine.start() })
    beforeEach(() => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] }) })
    afterEach(async () => {
        S.n = 10
        S.list = ['a', 'b', 'c']
        await settle()
        vi.useRealTimers()
    })
}
