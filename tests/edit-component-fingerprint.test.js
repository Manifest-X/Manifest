/**
 * @vitest-environment happy-dom
 *
 * A main-scope component edit carries the fingerprint its element had when the page
 * loaded: a rebase over a component file whose elements shifted is refused, not written
 * into whatever now sits at the element's path.
 */
import { it, expect, beforeAll, afterAll } from 'vitest'
import { bootCard, editBody, store, CARD, SHIFTED, SRC } from './helpers/edit-card.js'

let live
beforeAll(async () => { live = await bootCard() }, 15000)
afterAll(() => live && live.stop())

it('a rebase over shifted elements is refused; with the file restored, the element is written', async () => {
    editBody('main')
    live.write('components/card.html', SHIFTED)
    const stale = await store().publish()
    expect(stale.results[0].status).toBe('error')
    const r = await store().publish({ rebase: true })
    expect(r.results[0].status).toBe('error')
    expect(r.results[0].reason).toMatch(/changed or moved since this page loaded/)
    expect(live.src('components/card.html')).toBe(SHIFTED)
    expect(live.src()).toBe(live.page(SRC))
    expect(store().canUndo).toBe(true)
    live.write('components/card.html', CARD)
    const ok = await store().publish({ rebase: true })
    expect(ok.results.map(x => x.status)).toEqual(['written'])
    expect(live.src('components/card.html')).toBe('<div class="card">\n  <h3>Title</h3>\n  <p>Edited body</p>\n</div>\n')
})
