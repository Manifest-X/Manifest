/**
 * @vitest-environment happy-dom
 *
 * On a multi-page project, a page publishes into its own source file, not index.html.
 */
import { it, expect, beforeAll, afterAll } from 'vitest'
import { bootPage, renameAbout, store, ABOUT, INDEX_BODY } from './helpers/edit-pages.js'

let live
beforeAll(async () => { live = await bootPage('/about.html') }, 15000)
afterAll(() => live && live.stop())

it('an edit made on /about.html is written to about.html, and only there', async () => {
    renameAbout()
    const r = await store().publish()
    expect(r.results).toEqual([expect.objectContaining({ status: 'written', file: 'about.html' })])
    const files = { 'index.html': live.page(INDEX_BODY), 'about.html': ABOUT, 'team/index.html': ABOUT }
    for (const [f, before] of Object.entries(files)) expect(live.src(f), f).toBe(f === 'about.html' ? before.replace('About us', 'About the team') : before)
})
