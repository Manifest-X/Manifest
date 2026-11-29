/**
 * An instance-scope edit is written onto its own instance: the region's <x-name> for the
 * component it edits, carrying the fingerprint that instance had when the page loaded
 * (`instance`, from the base's `instances`). Another component's instance, an instance
 * that changed, or more than one candidate is refused.
 */
import { it, expect, beforeAll, afterAll, beforeEach } from 'vitest'
import { startServer } from './helpers/edit-server.js'

const CARD = '<div class="card">\n  <h3>Title</h3>\n  <p>Body</p>\n</div>\n'
const INDEX = '<section x-edit="c"><x-card></x-card></section>\n'
let s
beforeAll(async () => { s = await startServer({ 'manifest.json': '{"name":"c"}', 'components/hero.html': '<div class="hero"><h1>Hero</h1></div>\n' }) }, 15000)
afterAll(() => s && s.stop())
beforeEach(() => { s.put('components/card.html', CARD); s.put('index.html', INDEX) })

const edit = (loaded) => ({ kind: 'component', scope: 'instance', component: 'card', region: 'c', file: 'index.html', edits: [{ path: '1', key: '1', prop: 'text', value: 'Instance body' }], reverts: [],
    fps: { 1: loaded.paths['components/card.html']['1'] }, instance: ((loaded.instances || {})['index.html'] || {}).c?.['x-card'] })

it('the base serves each region\'s instance fingerprints by tag', async () => {
    const b = await s.base('/')
    expect(typeof b.instances['index.html'].c['x-card']).toBe('string')
})

it('an unchanged instance is written', async () => {
    const b = await s.base('/')
    const { results } = await s.save({ base: b.files, patches: [edit(b)] })
    expect(results[0].status).toBe('written')
    expect(s.read('index.html')).toBe('<section x-edit="c"><x-card p_1="Instance body"></x-card></section>\n')
})

it('a rebase over another component\'s instance added before it writes the card\'s own instance', async () => {
    const loaded = await s.base('/')
    s.put('index.html', '<section x-edit="c"><x-hero></x-hero><x-card></x-card></section>\n')
    const now = await s.base('/')
    const { results } = await s.save({ base: now.files, patches: [edit(loaded)] })
    expect(results[0].status).toBe('written')
    expect(s.read('index.html')).toBe('<section x-edit="c"><x-hero></x-hero><x-card p_1="Instance body"></x-card></section>\n')
})

it('a second instance of the same component in the region is refused', async () => {
    const loaded = await s.base('/')
    s.put('index.html', '<section x-edit="c"><x-card></x-card><x-card></x-card></section>\n')
    const now = await s.base('/')
    const { results } = await s.save({ base: now.files, patches: [edit(loaded)] })
    expect(results[0].status).toBe('error')
    expect(s.read('index.html')).toBe('<section x-edit="c"><x-card></x-card><x-card></x-card></section>\n')
})

it('an instance whose attributes changed since load is refused', async () => {
    const loaded = await s.base('/')
    s.put('index.html', '<section x-edit="c"><x-card p_1="Other"></x-card></section>\n')
    const now = await s.base('/')
    const { results } = await s.save({ base: now.files, patches: [edit(loaded)] })
    expect(results[0].status).toBe('error')
    expect(results[0].reason).toMatch(/changed since this page loaded/)
})

it('an instance patch without its instance fingerprint is refused', async () => {
    const b = await s.base('/')
    const { results } = await s.save({ base: b.files, patches: [{ ...edit(b), instance: undefined }] })
    expect(results[0].status).toBe('error')
    expect(s.read('index.html')).toBe(INDEX)
})
