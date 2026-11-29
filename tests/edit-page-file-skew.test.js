/**
 * @vitest-environment happy-dom
 *
 * Against an older mnfst-run, which writes every page's edits into index.html, a page
 * served from another file is refused by the page rather than written there.
 */
import { it, expect, beforeAll, afterAll } from 'vitest'
import { bootPage, renameAbout, store, ABOUT, INDEX_BODY } from './helpers/edit-pages.js'

let live
beforeAll(async () => { live = await bootPage('/about.html', { baseMap: (j) => { delete j.page; return j } }) }, 15000)
afterAll(() => live && live.stop())

it('a publish from about.html is refused with a message to update; nothing written', async () => {
    renameAbout()
    const r = await store().publish()
    expect(r.results[0].status).toBe('error')
    expect(r.results[0].reason).toMatch(/update mnfst-run/)
    expect(live.src()).toBe(live.page(INDEX_BODY))
    expect(live.src('about.html')).toBe(ABOUT)
    expect(store().canUndo).toBe(true)
})
