/**
 * @vitest-environment happy-dom
 *
 * P8.1c chunked first paint: a suspended container resumed at open (script) or on pointerdown (touch)
 * inits its first 40 x-for rows in the resume flush; the rest stay held (uninitialized, hidden) and
 * init in later tasks once the container is open. Hover and focus resumes stay whole.
 */
import { describe, it, expect } from 'vitest'
import Alpine from 'alpinejs'
import { S, D, INTENT, step, settle, mount, $, over, down, useAheadEnv } from './helpers/defer-ahead-env.js'

useAheadEnv()

const ids = (n, from = 0) => Array.from({ length: n }, (_, i) => 'r' + (from + i))
const html = (id) => `<div x-data><button id="${id}-t" popovertarget="${id}">open</button>
    <menu popover id="${id}"><template x-for="r in S.rows" :key="r"><li :data-k="r"><b x-text="r + ':' + S.n"></b></li></template></menu></div>`

// Rendered while the list was empty, closed (suspended), then the list grows to n
async function grownMenu(id, n) {
    S.rows = []
    mount(html(id))
    const p = $('#' + id)
    p.showPopover()
    await settle()
    p.hidePopover()
    await settle()
    expect(D.isSuspended(p)).toBe(true)
    S.rows = ids(n)
    S.n = 1
    await settle()
    expect(p.querySelectorAll('li').length).toBe(0)
    return p
}

const lis = (p) => Array.from(p.querySelectorAll('li'))
const painted = (li) => li.querySelector('b').textContent !== ''
const hidden = (li) => li.style.display === 'none'
const microtasks = async () => { for (let i = 0; i < 5; i++) await Promise.resolve() }

// Every row initialized, visible, in source order with current text
function complete(p, rows, n) {
    const all = lis(p)
    expect(all.map((li) => li.dataset.k)).toEqual(rows)
    expect(all.every((li) => !hidden(li) && !li.hasAttribute('style'))).toBe(true)
    expect(all.map((li) => li.querySelector('b').textContent)).toEqual(rows.map((r) => r + ':' + n))
    expect(D.stats().held).toBe(0)
}

describe('chunked first paint', () => {
    it('an open by script paints the first 40 rows, then the rest after the open paints', async () => {
        const p = await grownMenu('c1', 100)
        p.showPopover()
        await microtasks()
        const all = lis(p)
        expect(all.length).toBe(100)
        expect(all.slice(0, 40).every((li) => painted(li) && !hidden(li))).toBe(true)
        expect(all.slice(40).every((li) => !painted(li) && hidden(li))).toBe(true)
        expect(D.stats().held).toBe(60)
        await step(200)
        await settle()
        complete(p, ids(100), 1)
    })

    it('a touch press resumes ahead with the first rows only; the rest wait for the open', async () => {
        const p = await grownMenu('c2', 90)
        down($('#c2-t'))
        await settle()
        expect(D.isSuspended(p)).toBe(false)
        expect(lis(p).filter(painted).length).toBe(40)
        await step(500)
        expect(D.stats().held).toBe(50)
        p.showPopover()
        await step(200)
        await settle()
        complete(p, ids(90), 1)
    })

    it('hover resume ahead stays whole', async () => {
        const p = await grownMenu('c3', 90)
        over($('#c3-t'))
        await step(INTENT)
        await settle()
        expect(D.isSuspended(p)).toBe(false)
        expect(D.stats().held).toBe(0)
        expect(lis(p).every(painted)).toBe(true)
    })

    it('a key press paints every held row at once, so arrow keys reach past the first chunk', async () => {
        const p = await grownMenu('c4', 120)
        p.showPopover()
        await microtasks()
        expect(D.stats().held).toBe(80)
        const last = lis(p)[119]
        last.setAttribute('tabindex', '-1')
        p.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }))
        complete(p, ids(120), 1)
        last.focus()
        expect(document.activeElement).toBe(last)
    })

    it('source changes while rows are held land in order with keyed identity kept', async () => {
        const p = await grownMenu('c5', 100)
        p.showPopover()
        await microtasks()
        const held = lis(p)[70]
        const kept = lis(p)[10]
        const next = ids(100).filter((r, i) => i % 3 !== 0).reverse().concat(['x1', 'x2'])
        S.rows = next
        S.n = 7
        await settle()
        await step(300)
        await settle()
        complete(p, next, 7)
        expect(p.querySelector('[data-k="r70"]')).toBe(held)
        expect(p.querySelector('[data-k="r10"]')).toBe(kept)
        expect(p.querySelector('[data-k="r69"]')).toBe(null)
    })

    it('a close before the drain keeps rows held while closed; the reopen finishes them with current state', async () => {
        const p = await grownMenu('c6', 100)
        p.showPopover()
        await microtasks()
        p.hidePopover()
        await step(300)
        await settle()
        expect(D.isSuspended(p)).toBe(true)
        expect(D.stats().held).toBe(60)
        S.n = 9
        S.rows = ids(100).concat(ids(10, 100))
        await settle()
        p.showPopover()
        await step(300)
        await settle()
        complete(p, ids(110), 9)
    })

    it('rows of a container removed while held go back to plain markup', async () => {
        const p = await grownMenu('c7', 60)
        p.showPopover()
        await microtasks()
        const held = lis(p)[50]
        expect(held._x_ignore).toBe(true)
        p.closest('[x-data]').remove()
        await step(300)
        await settle()
        expect(held._x_ignore).toBeUndefined()
        expect(held.hasAttribute('style')).toBe(false)
        expect(D.stats().held).toBe(0)
    })

    it('a row with its own inline display keeps it once painted', async () => {
        S.rows = ids(3)
        mount(`<div x-data><menu popover id="c8"><template x-for="r in S.rows" :key="r"><li style="display: flex; color: red" :data-k="r"><b x-text="r"></b></li></template></menu></div>`)
        const p = $('#c8')
        p.showPopover(); await settle(); p.hidePopover(); await settle()
        S.rows = ids(50)
        await settle()
        p.showPopover()
        await microtasks()
        expect(hidden(lis(p)[45])).toBe(true)
        await step(300)
        await settle()
        expect(lis(p).every((li) => li.style.display === 'flex' && li.style.color === 'red')).toBe(true)
    })

    it('nested x-for rows inside a painted row do not count against the first chunk', async () => {
        S.rows = ids(2)
        mount(`<div x-data><menu popover id="c9"><template x-for="r in S.rows" :key="r"><li :data-k="r"><template x-for="c in [1,2,3,4,5]" :key="c"><i x-text="c"></i></template></li></template></menu></div>`)
        const p = $('#c9')
        p.showPopover(); await settle(); p.hidePopover(); await settle()
        S.rows = ids(60)
        await settle()
        p.showPopover()
        await microtasks()
        expect(lis(p).filter((li) => li.querySelectorAll('i').length === 5).length).toBe(42) // 2 kept + 40 new
        await step(300)
        await settle()
        expect(lis(p).every((li) => li.querySelectorAll('i').length === 5)).toBe(true)
    })
})
