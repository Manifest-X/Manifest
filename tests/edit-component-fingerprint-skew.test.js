/**
 * @vitest-environment happy-dom
 *
 * Against an older mnfst-run, whose base has no component fingerprints, a rebase with
 * component edits is refused by the page (that server would write them by path alone).
 * A plain publish still goes: the base hashes guard an unchanged file.
 */
import { it, expect, beforeAll, afterAll } from 'vitest'
import { bootCard, editBody, store, CARD, SHIFTED } from './helpers/edit-card.js'

let live
beforeAll(async () => { live = await bootCard({ baseMap: (j) => { delete j.paths; return j } }) }, 15000)
afterAll(() => live && live.stop())

it('a rebase is refused by the page; a plain publish of an unchanged file is sent', async () => {
    editBody('main')
    live.write('components/card.html', SHIFTED)
    await store().publish()
    const r = await store().publish({ rebase: true })
    expect(r.results[0].status).toBe('error')
    expect(r.results[0].reason).toMatch(/update mnfst-run/)
    expect(live.src('components/card.html')).toBe(SHIFTED)
    live.write('components/card.html', CARD)
    const ok = await store().publish()
    expect(ok.results[0].reason || '').not.toMatch(/update mnfst-run/)
})
