/**
 * @vitest-environment happy-dom
 *
 * A directory URL publishes into that directory's index.html, as the dev server serves it.
 */
import { it, expect, beforeAll, afterAll } from 'vitest'
import { bootPage, renameAbout, store, ABOUT, INDEX_BODY } from './helpers/edit-pages.js'

let live
beforeAll(async () => { live = await bootPage('/team/') }, 15000)
afterAll(() => live && live.stop())

it('an edit made on /team/ is written to team/index.html, and only there', async () => {
    renameAbout()
    const r = await store().publish()
    expect(r.results).toEqual([expect.objectContaining({ status: 'written', file: 'team/index.html' })])
    const files = { 'index.html': live.page(INDEX_BODY), 'about.html': ABOUT, 'team/index.html': ABOUT }
    for (const [f, before] of Object.entries(files)) expect(live.src(f), f).toBe(f === 'team/index.html' ? before.replace('About us', 'About the team') : before)
})
