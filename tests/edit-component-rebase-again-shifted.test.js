/**
 * @vitest-environment happy-dom
 *
 * A rebase that wrote one element over a file whose other elements shifted takes the new
 * fingerprint only for the path it wrote: the next edit of a shifted element is still refused,
 * never written into what now sits at its old path.
 */
import { it, expect, beforeAll, afterAll } from 'vitest'
import { bootCard, editText, store, CARD } from './helpers/edit-card.js'

let live
beforeAll(async () => { live = await bootCard() }, 15000)
afterAll(() => live && live.stop())

it('the <h3> is written; the shifted <p> is then refused', async () => {
    const h3 = document.querySelector('.card h3')
    store().scope('main', h3)
    editText(h3, 'New title')
    const shifted = CARD.replace('<h3>Title</h3>', '<h3>Title</h3>\n  <span>New</span>')
    live.write('components/card.html', shifted)
    await store().publish()
    const r1 = await store().publish({ rebase: true })
    expect(r1.results.map(x => x.status)).toEqual(['written'])
    const after = shifted.replace('<h3>Title</h3>', '<h3>New title</h3>')
    expect(live.src('components/card.html')).toBe(after)
    const p = document.querySelector('.card p')
    store().scope('main', p)
    editText(p, 'Edited body')
    const r2 = await store().publish({ rebase: true })
    expect(r2.results[0].status).toBe('error')
    expect(r2.results[0].reason).toMatch(/changed or moved since this page loaded/)
    expect(live.src('components/card.html')).toBe(after)
})
