/**
 * @vitest-environment happy-dom
 *
 * The page asks for its file by its document's URL path as the browser encodes it: a page
 * at "about us.html" publishes into that file.
 */
import { it, expect, beforeAll, afterAll } from 'vitest'
import { renameAbout, store, ABOUT, INDEX_BODY, NAV } from './helpers/edit-pages.js'
import { bootLivePage } from './helpers/edit-live-page.js'

let live
beforeAll(async () => { live = await bootLivePage(INDEX_BODY, {}, { path: '/about%20us.html', files: { 'about us.html': ABOUT }, dom: `${NAV}\n<main><h1>About</h1></main>` }) }, 15000)
afterAll(() => live && live.stop())

it('an edit made on /about%20us.html is written to "about us.html"', async () => {
    renameAbout()
    const r = await store().publish()
    expect(r.results).toEqual([expect.objectContaining({ status: 'written', file: 'about us.html' })])
    expect(live.src('about us.html')).toContain('About the team')
    expect(live.src()).toBe(live.page(INDEX_BODY))
})
