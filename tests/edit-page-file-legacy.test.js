/**
 * An older Edit module (static patches without `file`) on a single-page project, one with no
 * other HTML pages, keeps writing index.html even with no Referer.
 */
import { it, expect, beforeAll, afterAll } from 'vitest'
import { startServer } from './helpers/edit-server.js'

const NAV = `<nav x-edit="nav"><a href="/">Home</a> <a href="/about.html">About us</a></nav>`
const PAGE = `<!doctype html>\n<html>\n<body>\n${NAV}\n</body>\n</html>\n`
const K = '@nav@A:About us'
let s
beforeAll(async () => { s = await startServer({ 'manifest.json': '{"name":"l"}', 'index.html': PAGE, 'components/card.html': '<div><p>Card</p></div>\n', 'website/about/index.html': PAGE }) }, 15000)
afterAll(() => s && s.stop())

it('no Referer, no other pages: index.html is written', async () => {
    const b = await s.base()
    const { results } = await s.save({ base: b.files, patches: [{ kind: 'static-tree', region: 'nav', tree: { key: '@nav@NAV:Home About us', children: [{ key: K, at: '1', fp: b.ids['index.html'][K], edits: { text: 'About the team' } }], path: true } }] })
    expect(results[0]).toMatchObject({ status: 'written', file: 'index.html' })
})
