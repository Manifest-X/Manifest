/**
 * @vitest-environment happy-dom
 *
 * The same for an instance edit: after a rebase wrote it over a page changed elsewhere, the
 * instance (whose attributes the write changed) can be edited and rebased again.
 */
import { it, expect, beforeAll, afterAll } from 'vitest'
import { bootCard, editBody, store } from './helpers/edit-card.js'

let live
beforeAll(async () => { live = await bootCard() }, 15000)
afterAll(() => live && live.stop())

it('both instance edits are written onto the card', async () => {
    editBody('instance', 'First')
    const page = (card) => live.page(`<section x-edit="c"><x-hero></x-hero>${card}</section>`)
    live.write('index.html', page('<x-card></x-card>'))
    await store().publish()
    const r1 = await store().publish({ rebase: true })
    expect(r1.results.map(x => x.status)).toEqual(['written'])
    expect(live.src()).toBe(page('<x-card p_1="First"></x-card>'))
    editBody('instance', 'Second')
    const r2 = await store().publish({ rebase: true })
    expect(r2.results.map(x => x.status), JSON.stringify(r2.results)).toEqual(['written'])
    expect(live.src()).toBe(page('<x-card p_1="Second"></x-card>'))
})
