/**
 * @vitest-environment happy-dom
 *
 * An SPA route the dev server answers with index.html publishes into index.html.
 */
import { it, expect, beforeAll, afterAll } from 'vitest'
import { bootPage, renameAbout, store, ABOUT, INDEX_BODY } from './helpers/edit-pages.js'

let live
beforeAll(async () => { live = await bootPage('/pricing') }, 15000)
afterAll(() => live && live.stop())

it('an edit made on /pricing is written to index.html, and only there', async () => {
    renameAbout()
    const r = await store().publish()
    expect(r.results).toEqual([expect.objectContaining({ status: 'written', file: 'index.html' })])
    const files = { 'index.html': live.page(INDEX_BODY), 'about.html': ABOUT, 'team/index.html': ABOUT }
    for (const [f, before] of Object.entries(files)) expect(live.src(f), f).toBe(f === 'index.html' ? before.replace('About us', 'About the team') : before)
})
