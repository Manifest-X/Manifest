/**
 * Elements that share their opening tag and own text (component files) or their key
 * (static areas) are told apart by their whole source: a reorder of such twins, or a change
 * inside one, refuses an edit to them rather than landing it on the other.
 */
import { it, expect, beforeAll, afterAll, beforeEach } from 'vitest'
import { startServer } from './helpers/edit-server.js'

const SWAP = '<div>\n<section><h3>A</h3></section>\n<section><h3>B</h3></section>\n</div>\n'
const LONG = 'Same text prefix that is longer than 24'
const TWINS = `<section x-edit="t"><div class="c"><p>${LONG} A</p></div><div class="c"><p>${LONG} B</p></div></section>\n`
let s
beforeAll(async () => { s = await startServer({ 'manifest.json': '{"name":"t"}' }) }, 15000)
afterAll(() => s && s.stop())
beforeEach(() => { s.put('components/swap.html', SWAP); s.put('index.html', `<section x-edit="c"><x-swap></x-swap></section>\n` + TWINS) })

const cls = (b, path, fps) => ({ kind: 'component', scope: 'main', component: 'swap', edits: [{ path, key: path, prop: 'class', value: 'highlight' }], fps: fps || { [path]: b.paths['components/swap.html'][path] } })

it('component: twins reordered in the file refuse an edit to one of them', async () => {
    const loaded = await s.base('/')
    s.put('components/swap.html', '<div>\n<section><h3>B</h3></section>\n<section><h3>A</h3></section>\n</div>\n')
    const now = await s.base('/')
    const { results } = await s.save({ base: now.files, patches: [cls(loaded, '0')] })
    expect(results[0].status).toBe('error')
    expect(s.read('components/swap.html')).not.toContain('highlight')
})

it('component: a change inside a twin refuses an edit to it', async () => {
    const loaded = await s.base('/')
    s.put('components/swap.html', SWAP.replace('<h3>A</h3>', '<h3>A2</h3>'))
    const now = await s.base('/')
    const { results } = await s.save({ base: now.files, patches: [cls(loaded, '0')] })
    expect(results[0].status).toBe('error')
})

it('component: an element unique by its own tag and text keeps its edit when its children change', async () => {
    const loaded = await s.base('/')
    s.put('components/swap.html', SWAP.replace('<h3>A</h3>', '<h3>A2</h3>'))
    const now = await s.base('/')
    const { results } = await s.save({ base: now.files, patches: [cls(loaded, '')] })
    expect(results[0].status).toBe('written')
    expect(s.read('components/swap.html')).toMatch(/^<div class="highlight">/)
})

it('static: twins (same key) reordered in the source refuse an edit to one of them', async () => {
    const loaded = await s.base('/')
    const k = Object.keys(loaded.ids['index.html']).find(x => x.startsWith('@t@DIV:') && !x.includes('#'))
    s.put('index.html', `<section x-edit="c"><x-swap></x-swap></section>\n` + TWINS.replace(/(<div class="c">.*? A<\/p><\/div>)(<div class="c">.*? B<\/p><\/div>)/, '$2$1'))
    const now = await s.base('/')
    const tree = { key: '@t@SECTION:' + (LONG + ' A' + LONG + ' B').slice(0, 24), children: [{ key: k, at: '0', fp: loaded.ids['index.html'][k], edits: { class: 'c highlight' } }], path: true }
    const { results } = await s.save({ base: now.files, patches: [{ kind: 'static-tree', region: 't', file: 'index.html', tree }] })
    expect(results[0].status).toBe('error')
    expect(s.read('index.html')).not.toContain('highlight')
})
