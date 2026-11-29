/**
 * @vitest-environment happy-dom
 *
 * A .persist component edit carries the fingerprint its element had when the edit was made.
 * After a reload over a component file whose elements shifted, the edit no longer fits: it is
 * dropped from the history and reported ($edit.conflicts, edit:conflict) with its value,
 * never written into whatever now sits at its path. One saved without a fingerprint (an
 * older Edit) is reported the same way rather than written blind.
 */
import { it, expect, beforeAll, afterAll } from 'vitest'
import { reloadServer } from './helpers/edit-reload.js'
import { editText } from './helpers/edit-card.js'

const CARD = '<div class="card">\n  <h3>Title</h3>\n  <p>Body</p>\n</div>\n'
const SHIFTED = '<div class="card">\n  <span>New</span>\n  <h3>Title</h3>\n  <p>Body</p>\n</div>\n'
const dom = (inner) => `<section x-edit.persist="c"><div class="card" data-component="card-1">${inner}</div></section>`
let S
beforeAll(async () => { S = await reloadServer({ 'manifest.json': '{"name":"p"}', 'index.html': '<!doctype html><html><body><section x-edit.persist="c"><x-card></x-card></section></body></html>\n', 'components/card.html': CARD }) }, 15000)
afterAll(() => S && S.stop())

it('a persisted edit replayed over a shifted file is reported and never written', async () => {
    await S.load(dom('<h3>Title</h3><p>Body</p>'))
    const p = document.querySelector('.card p')
    S.store().scope('main', p)
    editText(p, 'Edited body')
    expect(S.store().canUndo).toBe(true)
    S.put('components/card.html', SHIFTED)
    const seen = []
    document.addEventListener('edit:conflict', (e) => seen.push(...e.detail.conflicts))
    await S.load(dom('<span>New</span><h3>Title</h3><p>Body</p>'))
    const r = await S.store().publish()
    expect((r.results || []).filter(x => x && x.status === 'written')).toEqual([])
    expect(S.read('components/card.html')).toBe(SHIFTED)
    expect(S.store().conflicts.map(c => c.value)).toContain('Edited body')
    expect(seen.map(c => c.value)).toContain('Edited body')
    S.store().clearConflicts()
})

it('a persisted edit replayed over an unchanged file is written to its element', async () => {
    S.put('components/card.html', CARD)
    await S.load(dom('<h3>Title</h3><p>Body</p>'))
    const p = document.querySelector('.card p')
    S.store().scope('main', p)
    editText(p, 'Kept body')
    await S.load(dom('<h3>Title</h3><p>Body</p>'))
    const r = await S.store().publish()
    expect(r.results.map(x => x.status)).toEqual(['written'])
    expect(S.read('components/card.html')).toBe(CARD.replace('<p>Body</p>', '<p>Kept body</p>'))
    expect(S.store().conflicts).toEqual([])
})

it('a persisted edit saved without a fingerprint (an older Edit) is reported, not written blind', async () => {
    S.put('components/card.html', SHIFTED)
    const key = 'mnfst-edit-log:/'
    localStorage.setItem(key, JSON.stringify({ v: 8, cursor: 1, log: [{ kind: 'cmp-main', component: 'card', path: '1', prop: 'text', value: 'Old body', before: 'Body', sig: 'P', region: 'c' }] }))
    await S.load(dom('<span>New</span><h3>Title</h3><p>Body</p>'))
    const r = await S.store().publish()
    expect((r.results || []).filter(x => x && x.status === 'written')).toEqual([])
    expect(S.read('components/card.html')).toBe(SHIFTED)
    expect(S.store().conflicts.map(c => c.value)).toContain('Old body')
})

it('against an older mnfst-run (no component fingerprints), a kept edit is refused with a message to update', async () => {
    S.store().clearConflicts()
    S.put('components/card.html', CARD)
    localStorage.setItem('mnfst-edit-log:/', JSON.stringify({ v: 8, cursor: 1, log: [{ kind: 'cmp-main', component: 'card', path: '1', prop: 'text', value: 'Kept', before: 'Body', sig: 'P', region: 'c', fp: 'x' }] }))
    const f = window.fetch
    window.fetch = (u, o) => String(u).includes('/__edit/base') ? f(u, o).then(r => r.json()).then(j => { delete j.paths; return { ok: true, status: 200, json: () => Promise.resolve(j) } }) : f(u, o)
    try {
        await S.load(dom('<h3>Title</h3><p>Body</p>'))
        const r = await S.store().publish()
        expect(r.results[0].status).toBe('error')
        expect(r.results[0].reason).toMatch(/update mnfst-run/)
        expect(S.read('components/card.html')).toBe(CARD)
    } finally { window.fetch = f }
})
