/**
 * @vitest-environment happy-dom
 *
 * After a rebase wrote a component edit over a file changed elsewhere, the same element can be
 * edited and rebased again before the page reloads: the fingerprint the write produced is
 * taken for the path it wrote (mnfst-run checked it was the page's element there).
 */
import { it, expect, beforeAll, afterAll } from 'vitest'
import { bootCard, editBody, store, CARD } from './helpers/edit-card.js'

let live
beforeAll(async () => { live = await bootCard() }, 15000)
afterAll(() => live && live.stop())

it('edit, external change elsewhere, rebase; edit the same element again, rebase: both written into the <p>', async () => {
    editBody('main', 'First')
    const wide = CARD.replace('class="card"', 'class="card wide"')
    live.write('components/card.html', wide)
    await store().publish()
    const r1 = await store().publish({ rebase: true })
    expect(r1.results.map(x => x.status)).toEqual(['written'])
    expect(live.src('components/card.html')).toBe(wide.replace('<p>Body</p>', '<p>First</p>'))
    editBody('main', 'Second')
    const r2 = await store().publish({ rebase: true })
    expect(r2.results.map(x => x.status), JSON.stringify(r2.results)).toEqual(['written'])
    expect(live.src('components/card.html')).toBe(wide.replace('<p>Body</p>', '<p>Second</p>'))
})
