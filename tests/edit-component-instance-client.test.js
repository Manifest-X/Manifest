/**
 * @vitest-environment happy-dom
 *
 * A rebase of an instance edit over a page file where another component's instance was
 * added before it in the region is written onto the card's own instance, never the other one;
 * a second card instance makes it ambiguous, and it is refused.
 */
import { it, expect, beforeAll, afterAll } from 'vitest'
import { bootCard, editBody, store, CARD } from './helpers/edit-card.js'

let live
beforeAll(async () => { live = await bootCard() }, 15000)
afterAll(() => live && live.stop())

it('two cards: refused, nothing written; with a hero before the card instead, the card instance is written', async () => {
    editBody('instance', 'Instance body')
    const moved = live.page(`<section x-edit="c"><x-card></x-card><x-card></x-card></section>`)
    live.write('index.html', moved)
    await store().publish()
    const r = await store().publish({ rebase: true })
    expect(r.results[0].status).toBe('error')
    expect(live.src()).toBe(moved)
    expect(live.src('components/card.html')).toBe(CARD)
    live.write('index.html', live.page(`<section x-edit="c"><x-hero></x-hero><x-card></x-card></section>`))
    const ok = await store().publish({ rebase: true })
    expect(ok.results.map(x => x.status)).toEqual(['written'])
    expect(live.src()).toBe(live.page(`<section x-edit="c"><x-hero></x-hero><x-card p_1="Instance body"></x-card></section>`))
})
