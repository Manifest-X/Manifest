/**
 * @vitest-environment happy-dom
 *
 * Against an older mnfst-run, a page reached by another letter case of its file name
 * (served by a case-insensitive file system) is still known not to be index.html, and refused.
 */
import { it, expect, beforeAll, afterAll } from 'vitest'
import { bootPage, renameAbout, store, ABOUT, INDEX_BODY } from './helpers/edit-pages.js'

let live, served
beforeAll(async () => { live = await bootPage('/ABOUT.HTML', { baseMap: (j) => { delete j.page; return j } }) }, 15000)
afterAll(() => live && live.stop())

it('refused with a message to update; nothing written', async () => {
    served = await fetch(`http://localhost:${live.port}/ABOUT.HTML`).then(r => r.status)
    if (served !== 200) return   // a case-sensitive file system serves no page here
    renameAbout()
    const r = await store().publish()
    expect(r.results[0].status).toBe('error')
    expect(r.results[0].reason).toMatch(/update mnfst-run/)
    expect(live.src()).toBe(live.page(INDEX_BODY))
    expect(live.src('about.html')).toBe(ABOUT)
})
