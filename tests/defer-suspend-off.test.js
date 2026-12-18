/**
 * @vitest-environment happy-dom
 *
 * Suspension flag off (no data-defer-suspend, no config): wiring matches the pre-P8 module,
 * so no extra listener or observer lands on any container.
 */
import { readFileSync } from 'fs'
import { describe, it, expect, beforeAll } from 'vitest'
import path from 'path'
import { fileURLToPath } from 'url'
import Alpine from 'alpinejs'

const __dirname = path.dirname(fileURLToPath(import.meta.url))

const listeners = new Map()
const origAdd = HTMLElement.prototype.addEventListener
HTMLElement.prototype.addEventListener = function (type, ...rest) {
    if (this.nodeType === 1) { if (!listeners.has(this)) listeners.set(this, []); listeners.get(this).push(type) }
    return origAdd.call(this, type, ...rest)
}
const docListeners = []
const origDocAdd = document.addEventListener.bind(document)
document.addEventListener = (type, ...rest) => { docListeners.push(type); return origDocAdd(type, ...rest) }
const observed = new Map()
const origObserve = MutationObserver.prototype.observe
MutationObserver.prototype.observe = function (target, opts) {
    if (!observed.has(target)) observed.set(target, [])
    observed.get(target).push((opts && opts.attributeFilter || []).join(','))
    return origObserve.call(this, target, opts)
}

window.__manifestLoaderStarted = true
window.Alpine = Alpine
await import(/* @vite-ignore */ 'data:text/javascript,' + encodeURIComponent(
    readFileSync(path.join(__dirname, '../src/scripts/manifest.defer.js'), 'utf8')
))

beforeAll(() => { Alpine.start() })

describe('data-defer-suspend off', () => {
    it('adds no listener or observer beyond the pre-P8 wiring', () => {
        const host = document.createElement('div')
        host.innerHTML = `<div x-data>
            <div popover id="a"><span>a</span></div>
            <div popover x-defer.discard id="ad"><span>ad</span></div>
            <div hidden id="b"><span>b</span></div>
            <div hidden x-defer.discard id="bd"><span>bd</span></div>
            <details id="c"><summary>c</summary><span>c</span></details>
        </div>`
        document.body.appendChild(host)
        Alpine.initTree(host)
        const D = window.ManifestDefer
        expect(D.stats().suspend).not.toBe(true)
        const of = (id) => document.getElementById(id)
        for (const id of ['a', 'ad', 'b', 'bd', 'c']) expect(D.isPending(of(id))).toBe(true)
        expect(listeners.get(of('a'))).toEqual(['beforetoggle'])
        expect(listeners.get(of('ad'))).toEqual(['beforetoggle', 'toggle'])
        expect(listeners.get(of('b'))).toBeUndefined()
        expect(observed.get(of('b'))).toBeUndefined()
        expect(observed.get(of('bd'))).toEqual(['hidden'])
        expect(listeners.get(of('c'))).toEqual(['beforetoggle', 'toggle'])
        expect(observed.get(of('c'))).toEqual(['open'])
        for (const id of ['a', 'c']) { of(id).__mnfstDefer && window.ManifestDefer.render(of(id)) }
        of('c').removeAttribute('open')
        for (const type of ['pointerover', 'pointerout', 'focusin', 'focusout', 'click', 'pointercancel']) expect(docListeners).not.toContain(type)
        expect(docListeners.filter((t) => t === 'pointerdown').length).toBe(1) // the gesture listener only
    })
})
