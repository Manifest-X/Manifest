/**
 * @vitest-environment happy-dom
 *
 * P8.1b resume-ahead: a suspended container resumes on its trigger's hover (after a short intent),
 * focus or pointerdown, so the open itself has nothing to flush; it re-suspends after idle if not opened.
 * Popover polyfill as in defer-suspend.test.js; timers are faked.
 */
import { readFileSync } from 'fs'
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest'
import path from 'path'
import { fileURLToPath } from 'url'
import Alpine from 'alpinejs'

const __dirname = path.dirname(fileURLToPath(import.meta.url))

const openPopovers = new WeakSet()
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

const docListeners = []
const origDocAdd = document.addEventListener.bind(document)
document.addEventListener = (type, ...rest) => { docListeners.push(type); return origDocAdd(type, ...rest) }

window.__manifestLoaderStarted = true
window.Alpine = Alpine
window.ManifestDeferConfig = { suspend: true }
const S = globalThis.S = Alpine.reactive({ n: 10, list: ['a', 'b', 'c'] })
const runs = {}
globalThis.count = (k, v) => { runs[k] = (runs[k] || 0) + 1; return v }

await import(/* @vite-ignore */ 'data:text/javascript,' + encodeURIComponent(
    readFileSync(path.join(__dirname, '../src/scripts/manifest.defer.js'), 'utf8')
))

const D = window.ManifestDefer
const INTENT = 60, IDLE = 2100
const step = (ms = 0) => vi.advanceTimersByTimeAsync(ms)
const settle = async () => { for (let i = 0; i < 3; i++) await step(0) }

function mount(html) {
    const host = document.createElement('div')
    host.innerHTML = html
    document.body.appendChild(host)
    Alpine.initTree(host)
    return host
}
const $ = (sel) => document.querySelector(sel)
const over = (el) => el.dispatchEvent(new Event('pointerover', { bubbles: true }))
const out = (el, to = document.body) => el.dispatchEvent(Object.assign(new Event('pointerout', { bubbles: true }), { relatedTarget: to }))
const focus = (el) => el.dispatchEvent(new Event('focusin', { bubbles: true }))
const blur = (el) => el.dispatchEvent(Object.assign(new Event('focusout', { bubbles: true }), { relatedTarget: null }))
const down = (el) => el.dispatchEvent(new Event('pointerdown', { bubbles: true }))

// Open once, close: the menu is rendered and suspended, then state moves on while closed
async function closedMenu(id, html) {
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
const menuHtml = (id) => `<div x-data><button id="${id}-t" popovertarget="${id}"><span id="${id}-ti">open</span></button>
    <menu popover id="${id}"><span id="${id}-s" x-text="count('${id}', S.n)"></span><template x-for="i in S.list" :key="i"><li x-text="i + S.n"></li></template></menu></div>`

beforeAll(() => { Alpine.start() })
beforeEach(() => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] }) })
afterEach(async () => {
    S.n = 10
    S.list = ['a', 'b', 'c']
    await settle()
    vi.useRealTimers()
})

describe('resume ahead of the open', () => {
    it('hover resumes after the intent delay, without opening', async () => {
        const p = await closedMenu('h1', menuHtml('h1'))
        expect($('#h1-s').textContent).toBe('10')
        over($('#h1-ti'))
        await step(INTENT / 2)
        expect(D.isSuspended(p)).toBe(true)
        await step(INTENT)
        await settle()
        expect(D.isSuspended(p)).toBe(false)
        expect(openPopovers.has(p)).toBe(false)
        expect($('#h1-s').textContent).toBe('3')
        expect(p.querySelector('li').textContent).toBe('a3')
        S.n = 4
        await settle()
        expect($('#h1-s').textContent).toBe('4')
    })

    it('a pass over the trigger shorter than the intent never resumes', async () => {
        const p = await closedMenu('h2', menuHtml('h2'))
        over($('#h2-t'))
        await step(INTENT / 3)
        out($('#h2-t'))
        await step(INTENT * 2)
        await settle()
        expect(D.isSuspended(p)).toBe(true)
        expect($('#h2-s').textContent).toBe('10')
    })

    it('focus and pointerdown resume at once', async () => {
        const p = await closedMenu('f1', menuHtml('f1'))
        focus($('#f1-t'))
        await settle()
        expect(D.isSuspended(p)).toBe(false)
        expect($('#f1-s').textContent).toBe('3')
        const q = await closedMenu('f2', menuHtml('f2'))
        down($('#f2-ti'))
        await settle()
        expect(D.isSuspended(q)).toBe(false)
        expect($('#f2-s').textContent).toBe('3')
    })

    it('re-suspends after idle once the pointer leaves, not while it stays', async () => {
        const p = await closedMenu('i1', menuHtml('i1'))
        over($('#i1-t'))
        await step(INTENT)
        await settle()
        expect(D.isSuspended(p)).toBe(false)
        await step(IDLE * 2)
        await settle()
        expect(D.isSuspended(p)).toBe(false)
        out($('#i1-t'))
        await step(IDLE)
        await settle()
        expect(D.isSuspended(p)).toBe(true)
        const before = runs.i1
        S.n = 6
        await settle()
        expect($('#i1-s').textContent).toBe('3')
        expect(runs.i1).toBe(before)
    })

    it('re-suspends after idle when focus leaves', async () => {
        const p = await closedMenu('i2', menuHtml('i2'))
        focus($('#i2-t'))
        await settle()
        blur($('#i2-t'))
        await step(IDLE)
        await settle()
        expect(D.isSuspended(p)).toBe(true)
    })

    it('opening after a pre-resume shows current content with no second flush, and closing suspends', async () => {
        const p = await closedMenu('o1', menuHtml('o1'))
        over($('#o1-t'))
        await step(INTENT)
        await settle()
        const after = runs.o1
        p.showPopover()
        await settle()
        expect(runs.o1).toBe(after)
        expect($('#o1-s').textContent).toBe('3')
        expect(p.querySelectorAll('li').length).toBe(3)
        S.list = ['a', 'b', 'c', 'd']
        await settle()
        expect(p.querySelectorAll('li').length).toBe(4)
        out($('#o1-t'))
        await step(IDLE * 2)
        await settle()
        expect(D.isSuspended(p)).toBe(false)
        p.hidePopover()
        await settle()
        expect(D.isSuspended(p)).toBe(true)
        S.n = 8
        await settle()
        expect($('#o1-s').textContent).toBe('3')
    })

    it('resolves aria-controls triggers and a <details> summary', async () => {
        mount(`<div x-data><button id="ac-t" aria-controls="x ac"></button><div hidden id="ac"><b id="ac-s" x-text="S.n"></b></div>
            <details id="dt"><summary id="dt-s">d</summary><i id="dt-i" x-text="S.n"></i></details></div>`)
        const ac = $('#ac'), dt = $('#dt')
        ac.removeAttribute('hidden'); dt.setAttribute('open', '')
        await settle()
        ac.setAttribute('hidden', ''); dt.removeAttribute('open')
        await settle()
        expect(D.isSuspended(ac)).toBe(true)
        expect(D.isSuspended(dt)).toBe(true)
        S.n = 5
        await settle()
        focus($('#ac-t')); focus($('#dt-s'))
        await settle()
        expect($('#ac-s').textContent).toBe('5')
        expect($('#dt-i').textContent).toBe('5')
    })

    it('a held container stays live after idle; release suspends it', async () => {
        const p = await closedMenu('hd', menuHtml('hd'))
        focus($('#hd-t'))
        await settle()
        D.hold(p)
        blur($('#hd-t'))
        await step(IDLE)
        await settle()
        expect(D.isSuspended(p)).toBe(false)
        D.release(p)
        await settle()
        expect(D.isSuspended(p)).toBe(true)
    })
})

describe('boundaries and teardown', () => {
    it('teleported content stays live through a pre-resume and re-suspend', async () => {
        mount(`<div id="tt"></div>` + `<div x-data><button id="tp-t" popovertarget="tp"></button><div popover id="tp"><span id="tp-s" x-text="S.n"></span><template x-teleport="#tt"><i id="tp-i" x-text="S.n"></i></template></div></div>`)
        const p = $('#tp')
        p.showPopover(); await settle()
        p.hidePopover(); await settle()
        focus($('#tp-t'))
        await settle()
        blur($('#tp-t'))
        await step(IDLE)
        await settle()
        expect(D.isSuspended(p)).toBe(true)
        expect(D.isSuspended($('#tp-i'))).toBe(false)
        S.n = 2
        await settle()
        expect($('#tp-i').textContent).toBe('2')
        expect($('#tp-s').textContent).toBe('10')
    })

    it('leaves no timer behind when the container or its trigger is removed, and listens on the document once', async () => {
        const p = await closedMenu('rm', menuHtml('rm'))
        const host = p.parentElement.parentElement
        over($('#rm-t'))
        expect(vi.getTimerCount()).toBe(1)
        host.remove()
        await settle()
        expect(vi.getTimerCount()).toBe(0)
        const q = await closedMenu('rm2', menuHtml('rm2'))
        focus($('#rm2-t'))
        await settle()
        expect(vi.getTimerCount()).toBe(1)
        $('#rm2-t').remove()
        await step(IDLE)
        await settle()
        expect(D.isSuspended(q)).toBe(true)
        expect(vi.getTimerCount()).toBe(0)
        const t2 = Object.assign(document.createElement('button'), { id: 'rm2-t2' })
        t2.setAttribute('popovertarget', 'rm2')
        q.before(t2)
        focus($('#rm2-t2'))
        await settle()
        expect(vi.getTimerCount()).toBe(1)
        q.parentElement.parentElement.remove()
        await settle()
        expect(vi.getTimerCount()).toBe(0)
        for (const type of ['pointerover', 'pointerout', 'focusin', 'focusout']) expect(docListeners.filter((t) => t === type).length).toBe(1)
    })

    it('an unsuspended (never-closed, stashed) container is left alone', async () => {
        mount(`<div x-data><button id="st-t" popovertarget="st"></button><div popover id="st"><b x-text="S.n"></b></div></div>`)
        focus($('#st-t'))
        over($('#st-t'))
        await step(INTENT)
        await settle()
        expect(D.isPending($('#st'))).toBe(true)
        expect(vi.getTimerCount()).toBe(0)
    })
})
