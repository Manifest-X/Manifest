/**
 * @vitest-environment happy-dom
 *
 * P8.1 suspended subtrees (PERF-PRIMITIVES-DESIGN.md §16) on real Alpine:
 * closed defer containers pause their element-bound effects and resume once on open.
 * Popover polyfill: beforetoggle fires synchronously, toggle in a later task (as in browsers).
 */
import { readFileSync } from 'fs'
import { describe, it, expect, beforeAll } from 'vitest'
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

window.__manifestLoaderStarted = true
window.Alpine = Alpine
window.ManifestDeferConfig = { suspend: true }
// Expression globals resolve on globalThis; n never 0 (happy-dom renders textContent = 0 as empty)
const S = globalThis.S = Alpine.reactive({ n: 10, list: ['a', 'b', 'c'], go: false })
const runs = {}
globalThis.count = (k, v) => { runs[k] = (runs[k] || 0) + 1; return v }

await import(/* @vite-ignore */ 'data:text/javascript,' + encodeURIComponent(
    readFileSync(path.join(__dirname, '../src/scripts/manifest.defer.js'), 'utf8')
))

const D = window.ManifestDefer
const tick = () => new Promise((r) => setTimeout(r, 0))
const settle = async (n = 3) => { for (let i = 0; i < n; i++) await tick() }

function mount(html) {
    const host = document.createElement('div')
    host.innerHTML = html
    document.body.appendChild(host)
    Alpine.initTree(host)
    return host
}
const $ = (sel) => document.querySelector(sel)

beforeAll(() => { Alpine.start() })

describe('suspension: closed containers pause their subtree', () => {
    it('leaves paused bindings untouched across N changes, then flushes once with the final state on open', async () => {
        mount(`<div x-data><menu popover id="p1"><span id="p1s" x-text="count('p1s', S.n)"></span><template x-for="i in S.list" :key="i"><li x-text="count('p1row', i + S.n)"></li></template></menu></div>`)
        const p = $('#p1')
        p.showPopover()
        await settle()
        expect($('#p1s').textContent).toBe('10')
        p.hidePopover()
        await settle()
        expect(D.isSuspended(p)).toBe(true)
        expect(D.isSuspended($('#p1s'))).toBe(true)
        const spanRuns = runs.p1s, rowRuns = runs.p1row
        for (let i = 1; i <= 5; i++) { S.n = i; S.list = [...S.list, 'x' + i]; await settle(1) }
        expect($('#p1s').textContent).toBe('10')
        expect(p.querySelectorAll('li').length).toBe(3)
        expect(runs.p1s).toBe(spanRuns)
        expect(runs.p1row).toBe(rowRuns)
        p.showPopover()
        await settle()
        expect(D.isSuspended(p)).toBe(false)
        expect($('#p1s').textContent).toBe('5')
        expect(runs.p1s).toBe(spanRuns + 1)
        expect(p.querySelectorAll('li').length).toBe(8)
        expect(p.querySelector('li').textContent).toBe('a5')
        S.list = ['a', 'b', 'c']
        S.n = 10
        p.hidePopover()
        await settle()
    })

    it('keeps the container itself and a closed <details> summary live', async () => {
        mount(`<div x-data><details id="d1" :data-n="S.n"><summary id="d1s" x-text="'S' + S.n"></summary><p id="d1p" x-text="S.n"></p></details></div>`)
        const d = $('#d1')
        d.setAttribute('open', '')
        await settle()
        expect($('#d1p').textContent).toBe('10')
        d.removeAttribute('open')
        await settle()
        expect(D.isSuspended(d)).toBe(true)
        expect(D.isSuspended($('#d1s'))).toBe(false)
        S.n = 7
        await settle()
        expect($('#d1s').textContent).toBe('S7')
        expect(d.getAttribute('data-n')).toBe('7')
        expect($('#d1p').textContent).toBe('10')
        d.setAttribute('open', '')
        await settle()
        expect($('#d1p').textContent).toBe('7')
        S.n = 10
        await settle()
    })

    it('nested: reopening the outer container leaves a still-closed inner one paused', async () => {
        mount(`<div x-data><details id="o"><summary>o</summary><span id="os" x-text="S.n"></span><div popover id="in"><b id="ib" x-text="S.n"></b></div></details></div>`)
        const o = $('#o')
        o.setAttribute('open', '')
        await settle()
        const inner = $('#in')
        inner.showPopover()
        await settle()
        expect($('#ib').textContent).toBe('10')
        inner.hidePopover()
        o.removeAttribute('open')
        await settle()
        S.n = 3
        await settle()
        expect($('#os').textContent).toBe('10')
        expect($('#ib').textContent).toBe('10')
        o.setAttribute('open', '')
        await settle()
        expect($('#os').textContent).toBe('3')
        expect($('#ib').textContent).toBe('10')
        expect(D.isSuspended(inner)).toBe(true)
        inner.showPopover()
        await settle()
        expect($('#ib').textContent).toBe('3')
        inner.hidePopover()
        S.n = 10
        await settle()
    })

    it('teleported content is a boundary: it stays live while its container is closed', async () => {
        mount(`<div id="tgt"></div><div x-data><div popover id="tp"><template x-teleport="#tgt"><i id="ti" x-text="S.n"></i></template></div></div>`)
        const p = $('#tp')
        p.showPopover()
        await settle()
        expect($('#ti').textContent).toBe('10')
        p.hidePopover()
        await settle()
        expect(D.isSuspended(p)).toBe(true)
        expect(D.isSuspended($('#ti'))).toBe(false)
        S.n = 4
        await settle()
        expect($('#ti').textContent).toBe('4')
        p.showPopover()
        await settle()
        expect($('#ti').textContent).toBe('4')
        p.hidePopover()
        S.n = 10
        await settle()
    })

    it('re-pauses late inserts, including the inserted element itself; a teleported late insert stays live', async () => {
        mount(`<div id="tgt2"></div><div x-data><div popover id="lp"><div id="lphost"><em>x</em></div></div></div>`)
        const p = $('#lp')
        p.showPopover()
        await settle()
        p.hidePopover()
        await settle()
        const host = $('#lphost')
        const add = document.createElement('div')
        add.innerHTML = `<b id="lb" x-text="S.n"><u></u></b><template x-teleport="#tgt2"><s id="ls" x-text="S.n"></s></template>`
        const b = add.firstElementChild, t = add.lastElementChild
        host.appendChild(b); host.appendChild(t)
        Alpine.initTree(b); Alpine.initTree(t)
        await settle()
        expect($('#lb').textContent).toBe('10')
        expect($('#ls').textContent).toBe('10')
        S.n = 9
        await settle()
        expect($('#lb').textContent).toBe('10')
        expect($('#ls').textContent).toBe('9')
        p.showPopover()
        await settle()
        expect($('#lb').textContent).toBe('9')
        expect($('#ls').textContent).toBe('9')
        p.hidePopover()
        S.n = 10
        await settle()
    })

    it('never runs a clone destroyed while paused, nor a stopped runner', async () => {
        mount(`<div x-data><div popover id="dp"><template x-for="i in S.list" :key="i"><p :id="'dp-' + i" x-text="count('dp-' + i, i + S.n)"></p></template><span id="dps" x-text="count('dps', S.n)"></span></div></div>`)
        const p = $('#dp')
        p.showPopover()
        await settle()
        p.hidePopover()
        await settle()
        const bRuns = runs['dp-b'], sRuns = runs.dps
        const runner = Array.from($('#dps')._x_effects)[0]
        S.n = 2
        S.list = ['a', 'c']
        await settle()
        Alpine.release(runner)
        p.showPopover()
        await settle()
        expect($('#dp-b')).toBeNull()
        expect($('#dp-a').textContent).toBe('a2')
        expect(runs['dp-b']).toBe(bRuns)
        expect(runs.dps).toBe(sRuns)
        p.hidePopover()
        S.list = ['a', 'b', 'c']
        S.n = 10
        await settle()
    })

    it('swallow regression: a resume requested by beforetoggle from showPopover() inside an effect keeps its update', async () => {
        globalThis.flip = () => {
            if (!S.go) return
            const p = document.getElementById('sw')
            p.hidePopover()
            S.n = 2
            p.showPopover()
        }
        mount(`<div x-data><div popover id="sw"><span id="sws" x-text="S.n"></span></div><div x-effect="flip()"></div></div>`)
        const p = $('#sw')
        p.showPopover()
        await settle()
        S.n = 1
        S.go = true
        await settle()
        expect(openPopovers.has(p)).toBe(true)
        expect($('#sws').textContent).toBe('2')
        S.go = false
        p.hidePopover()
        S.n = 10
        await settle()
    })
})

describe('an open container whose home is suspended', () => {
    const homeHtml = (id) => `<div x-data><div hidden id="${id}"><p>home</p><template x-teleport="body"><div popover id="${id}-pop" :data-n="S.n"><span id="${id}-s" x-text="S.n"></span></div></template></div></div>`

    it('(a) already rendered: its own bindings stay live (teleported clone); content resumes on reopen', async () => {
        mount(homeHtml('ha'))
        const home = $('#ha')
        home.removeAttribute('hidden')
        await settle()
        const pop = $('#ha-pop')
        pop.showPopover()
        await settle()
        pop.hidePopover()
        home.setAttribute('hidden', '')
        await settle()
        expect(D.isSuspended(home)).toBe(true)
        expect(D.isSuspended(pop)).toBe(true)
        S.n = 42
        await settle()
        expect(pop.getAttribute('data-n')).toBe('42')
        expect($('#ha-s').textContent).toBe('10')
        pop.showPopover()
        await settle()
        expect($('#ha-s').textContent).toBe('42')
        expect(pop.getAttribute('data-n')).toBe('42')
        S.n = 43
        await settle()
        expect(pop.getAttribute('data-n')).toBe('43')
        // Closed again with its home still closed: content pauses, its own bindings stay live
        pop.hidePopover()
        await settle()
        S.n = 44
        await settle()
        expect(pop.getAttribute('data-n')).toBe('44')
        expect($('#ha-s').textContent).toBe('43')
        home.removeAttribute('hidden')
        await settle()
        expect(pop.getAttribute('data-n')).toBe('44')
        expect($('#ha-s').textContent).toBe('43')
        S.n = 10
        await settle()
    })

    it('(b) first render while its home is closed: fresh content stays live', async () => {
        mount(homeHtml('hb'))
        const home = $('#hb')
        home.removeAttribute('hidden')
        await settle()
        home.setAttribute('hidden', '')
        await settle()
        expect(D.isSuspended(home)).toBe(true)
        const pop = $('#hb-pop')
        expect(D.isPending(pop)).toBe(true)
        pop.showPopover()
        await settle()
        S.n = 6
        await settle()
        expect($('#hb-s').textContent).toBe('6')
        expect(pop.getAttribute('data-n')).toBe('6')
        pop.hidePopover()
        S.n = 10
        await settle()
    })

    it('(d) closing its home while it is open leaves it live', async () => {
        mount(homeHtml('hd'))
        const home = $('#hd')
        home.removeAttribute('hidden')
        await settle()
        const pop = $('#hd-pop')
        pop.showPopover()
        await settle()
        home.setAttribute('hidden', '')
        await settle()
        expect(D.isSuspended(home)).toBe(true)
        S.n = 12
        await settle()
        expect(pop.getAttribute('data-n')).toBe('12')
        expect($('#hd-s').textContent).toBe('12')
        pop.hidePopover()
        S.n = 10
        await settle()
    })

    it('(e) hold on it while it and its home are closed resumes its content', async () => {
        mount(homeHtml('he'))
        const home = $('#he')
        home.removeAttribute('hidden')
        await settle()
        const pop = $('#he-pop')
        pop.showPopover()
        await settle()
        pop.hidePopover()
        home.setAttribute('hidden', '')
        await settle()
        S.n = 60
        await settle()
        expect(pop.getAttribute('data-n')).toBe('60')
        expect($('#he-s').textContent).toBe('10')
        D.hold(pop)
        await settle()
        expect(pop.getAttribute('data-n')).toBe('60')
        expect($('#he-s').textContent).toBe('60')
        D.release(pop)
        S.n = 10
        await settle()
    })

    it('(f) unmanaged teleported popovers (plain x-text, x-defer.off) are never paused by their home', async () => {
        mount(`<div x-data><div hidden id="hf"><p>home</p>
            <template x-teleport="body"><div popover id="hf-text" x-text="S.n"></div></template>
            <template x-teleport="body"><div popover x-defer.off id="hf-off"><span id="hf-off-s" x-text="S.n"></span></div></template>
        </div></div>`)
        const home = $('#hf')
        home.removeAttribute('hidden')
        await settle()
        home.setAttribute('hidden', '')
        await settle()
        expect(D.isSuspended(home)).toBe(true)
        const text = $('#hf-text'), off = $('#hf-off')
        expect(text.__mnfstDefer).toBeFalsy()
        expect(off.__mnfstDefer).toBeFalsy()
        text.showPopover(); off.showPopover()
        S.n = 61
        await settle()
        expect(text.textContent).toBe('61')
        expect($('#hf-off-s').textContent).toBe('61')
        expect(D.isSuspended(text)).toBe(false)
        expect(D.isSuspended($('#hf-off-s'))).toBe(false)
        // Late insert inside an unmanaged popover stays live too
        const b = document.createElement('b')
        b.setAttribute('x-text', 'S.n')
        off.appendChild(b)
        Alpine.initTree(b)
        S.n = 62
        await settle()
        expect(b.textContent).toBe('62')
        text.hidePopover(); off.hidePopover()
        S.n = 10
        await settle()
    })

    it('(g) an element paused while plain that later gains popover resumes with its container', async () => {
        mount(`<div x-data><div hidden id="hg"><p>home</p><menu id="hg-m" :data-n="S.n"><li id="hg-li" x-text="S.n"></li></menu></div></div>`)
        const home = $('#hg')
        home.removeAttribute('hidden')
        await settle()
        home.setAttribute('hidden', '')
        await settle()
        S.n = 70
        await settle()
        const m = $('#hg-m')
        expect(m.getAttribute('data-n')).toBe('10')
        m.setAttribute('popover', '')
        home.removeAttribute('hidden')
        await settle()
        expect(m.getAttribute('data-n')).toBe('70')
        expect($('#hg-li').textContent).toBe('70')
        S.n = 10
        await settle()
    })

    it('(c) isSuspended is false for an open container and its content', async () => {
        mount(homeHtml('hc'))
        const home = $('#hc')
        home.removeAttribute('hidden')
        await settle()
        home.setAttribute('hidden', '')
        await settle()
        const pop = $('#hc-pop')
        pop.showPopover()
        await settle()
        expect(D.isSuspended(home)).toBe(true)
        expect(D.isSuspended(pop)).toBe(false)
        expect(D.isSuspended($('#hc-s'))).toBe(false)
        pop.hidePopover()
        await settle()
        expect(D.isSuspended($('#hc-s'))).toBe(true)
    })
})

describe('suspension API and switches', () => {
    it('hold keeps a closed container live; release suspends it; stats counts it', async () => {
        mount(`<div x-data><div popover id="hp"><span id="hs" x-text="S.n"></span></div></div>`)
        const p = $('#hp')
        D.hold(p)
        p.showPopover()
        await settle()
        p.hidePopover()
        await settle()
        expect(D.isSuspended(p)).toBe(false)
        S.n = 1
        await settle()
        expect($('#hs').textContent).toBe('1')
        const before = D.stats().suspended
        D.release(p)
        expect(D.isSuspended(p)).toBe(true)
        expect(D.stats().suspended).toBe(before + 1)
        S.n = 2
        await settle()
        expect($('#hs').textContent).toBe('1')
        D.hold(p)
        await settle()
        expect($('#hs').textContent).toBe('2')
        D.release(p)
        S.n = 10
        await settle()
    })

    it('x-defer.live opts a container out', async () => {
        mount(`<div x-data><div popover x-defer.live id="lv"><span id="lvs" x-text="S.n"></span></div></div>`)
        const p = $('#lv')
        p.showPopover()
        await settle()
        p.hidePopover()
        await settle()
        S.n = 5
        await settle()
        expect(D.isSuspended(p)).toBe(false)
        expect($('#lvs').textContent).toBe('5')
        S.n = 10
        await settle()
    })

    it('flag off: closing does not pause', async () => {
        window.ManifestDeferConfig.suspend = false
        mount(`<div x-data><div popover id="off"><span id="offs" x-text="S.n"></span></div></div>`)
        const p = $('#off')
        p.showPopover()
        await settle()
        p.hidePopover()
        await settle()
        S.n = 6
        await settle()
        expect($('#offs').textContent).toBe('6')
        expect(D.stats().suspend).toBe(false)
        window.ManifestDeferConfig.suspend = true
        S.n = 10
        await settle()
    })

    it('late-init cost: a 100-row landing with ~48 suspended roots', async () => {
        const base = D.stats().suspended
        const menus = Array.from({ length: 48 }, (_, i) => `<div popover id="c${i}"><span x-text="S.n"></span></div>`).join('')
        mount(`<div x-data>${menus}</div>`)
        for (let i = 0; i < 48; i++) { const m = $('#c' + i); m.showPopover(); m.hidePopover() }
        await settle()
        expect(D.stats().suspended).toBe(base + 48)
        const L = Alpine.reactive({ rows: [] })
        globalThis.L = L
        mount(`<div x-data><template x-for="r in L.rows" :key="r"><div><b x-text="r"></b><i :class="'r' + r"></i></div></template></div>`)
        // CPU time, best of interleaved rounds: wall time also counts whatever else the machine runs
        const cpu = () => { const { user, system } = process.cpuUsage(); return (user + system) / 1000 }
        const land = async (base) => {
            const t0 = cpu()
            L.rows = Array.from({ length: 100 }, (_, i) => base + i)
            await settle(1)
            const ms = cpu() - t0
            L.rows = []
            await settle(1)
            return ms
        }
        const withSuspended = [], without = []
        for (let k = 0; k < 5; k++) {
            window.ManifestDeferConfig.suspend = true
            for (let i = 0; i < 48; i++) D.release($('#c' + i))
            await settle()
            expect(D.stats().suspended).toBe(base + 48)
            withSuspended.push(await land(k * 1000))
            window.ManifestDeferConfig.suspend = false
            for (let i = 0; i < 48; i++) D.hold($('#c' + i))
            await settle()
            expect(D.stats().suspended).toBe(base)
            without.push(await land(100000 + k * 1000))
        }
        window.ManifestDeferConfig.suspend = true
        for (let i = 0; i < 48; i++) D.release($('#c' + i))
        await settle()
        console.log(`[P8.1] 100-row landing CPU: ${Math.min(...withSuspended).toFixed(1)} ms with 48 suspended roots, ${Math.min(...without).toFixed(1)} ms with none`)
        expect(Math.min(...withSuspended)).toBeLessThan(Math.min(...without) * 2 + 20)
    })

    it('suspends right after a prewarm render', async () => {
        mount(`<div x-data><div popover id="pw"><span id="pws" x-text="S.n"></span></div></div>`)
        const p = $('#pw')
        expect(D.isPending(p)).toBe(true)
        window.dispatchEvent(new Event('manifest:ready'))
        for (let i = 0; i < 100 && D.isPending(p); i++) await new Promise((r) => setTimeout(r, 25))
        expect(D.isPending(p)).toBe(false)
        const r = p.__mnfstDefer
        expect({ open: r.open, rendered: r.rendered, paused: r.paused }).toEqual({ open: false, rendered: true, paused: true })
        expect(D.isSuspended(p)).toBe(true)
        S.n = 8
        await settle()
        expect($('#pws').textContent).toBe('10')
        p.showPopover()
        await settle()
        expect($('#pws').textContent).toBe('8')
    })
})

describe('F1: teleported content whose home is closed stays live', () => {
    const visible = (el) => !!el && el.style.display !== 'none'

    it('a menu item opens a teleported modal, then hides its popover: the modal updates and closes', async () => {
        mount(`<div x-data="{ confirm: false }"><div popover id="f1m">
            <button id="f1mi" @click="confirm = true; $el.closest('[popover]').hidePopover()">Delete</button>
            <template x-teleport="body"><div id="f1c" x-show="confirm"><span id="f1cs" x-text="S.n"></span><button id="f1cx" @click="confirm = false">Close</button></div></template>
        </div></div>`)
        const m = $('#f1m')
        m.showPopover()
        await settle()
        $('#f1mi').click()
        await settle()
        expect(D.isSuspended(m)).toBe(true)
        expect(visible($('#f1c'))).toBe(true)
        S.n = 5
        await settle()
        expect($('#f1cs').textContent).toBe('5')
        $('#f1cx').click()
        await settle()
        expect(visible($('#f1c'))).toBe(false)
        S.n = 10
        await settle()
    })

    it('a never-opened popover suspended by prewarm leaves its teleported banner live', async () => {
        const B = globalThis.B = Alpine.reactive({ on: false })
        mount(`<div x-data><div popover id="f1w"><span>never opened</span>
            <template x-teleport="body"><div id="f1b" x-show="B.on"><b id="f1bn" x-text="S.n"></b></div></template>
        </div></div>`)
        const w = $('#f1w')
        window.dispatchEvent(new Event('manifest:ready'))
        for (let i = 0; i < 100 && D.isPending(w); i++) await new Promise((r) => setTimeout(r, 25))
        expect(D.isPending(w)).toBe(false)
        expect(D.isSuspended(w)).toBe(true)
        expect(visible($('#f1b'))).toBe(false)
        B.on = true
        S.n = 7
        await settle()
        expect(visible($('#f1b'))).toBe(true)
        expect($('#f1bn').textContent).toBe('7')
        B.on = false
        S.n = 10
        await settle()
    })

    it('N1: a clone whose target sits in a closed container is suspended with it, late inserts included', async () => {
        mount(`<div x-data><div popover id="n1box"><div id="n1tgt"></div></div></div>`)
        const box = $('#n1box')
        box.showPopover()
        await settle()
        mount(`<div x-data><template x-teleport="#n1tgt"><div id="n1c"><span id="n1cs" x-text="S.n"></span><div id="n1late"></div></div></template></div>`)
        await settle()
        box.hidePopover()
        await settle()
        expect(D.isSuspended(box)).toBe(true)
        expect(D.isSuspended($('#n1cs'))).toBe(true)
        const late = document.createElement('b')
        late.id = 'n1lb'
        late.setAttribute('x-text', 'S.n')
        $('#n1late').appendChild(late)
        Alpine.initTree(late)
        await settle()
        expect(D.isSuspended(late)).toBe(true)
        S.n = 6
        await settle()
        expect($('#n1cs').textContent).toBe('10')
        expect(late.textContent).toBe('10')
        box.showPopover()
        await settle()
        expect($('#n1cs').textContent).toBe('6')
        expect(late.textContent).toBe('6')
        box.hidePopover()
        S.n = 10
        await settle()
    })
})
