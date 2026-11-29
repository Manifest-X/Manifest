/**
 * A page whose file name needs encoding in its URL (a space, non-ASCII, a literal %, a +)
 * resolves to the file the dev server serves for that URL, never to index.html.
 */
import { it, expect, beforeAll, afterAll } from 'vitest'
import { startServer } from './helpers/edit-server.js'

const NAV = `<nav x-edit="nav"><a href="/">Home</a> <a href="/about.html">About us</a></nav>`
const PAGE = (h) => `<!doctype html>\n<html>\n<body>\n${NAV}\n<h1>${h}</h1>\n</body>\n</html>\n`
const NAMES = ['about us.html', 'café.html', '50%.html', 'a+b.html', 'deep dir/ünï code.html']
const K = '@nav@A:About us'
let s
beforeAll(async () => { s = await startServer(Object.fromEntries([['manifest.json', '{"name":"e"}'], ['index.html', PAGE('Home')], ...NAMES.map(n => [n, PAGE(n)])])) }, 15000)
afterAll(() => s && s.stop())

for (const name of NAMES) {
    it(`"${name}": the base names it, as the request handler serves it, and a publish writes it`, async () => {
        const pathname = new URL(s.origin + '/' + name.replace(/%/g, '%25')).pathname   // as a browser's location.pathname
        const served = await fetch(s.origin + pathname).then(r => r.text())
        expect(served).toContain(`<h1>${name}</h1>`)
        const b = await s.base(pathname)
        expect(b.page).toBe(name)
        const fp = b.ids[name][K]
        const { results } = await s.save({ base: b.files, patches: [{ kind: 'static-tree', region: 'nav', file: b.page, tree: { key: '@nav@NAV:Home About us', children: [{ key: K, at: '1', fp, edits: { text: 'About the team' } }], path: true } }] })
        expect(results[0]).toMatchObject({ status: 'written', file: name })
        expect(s.read(name)).toContain('About the team')
        expect(s.read('index.html')).toBe(PAGE('Home'))
    })
}

it('a path the server cannot decode is not mapped to index.html', async () => {
    const r = await fetch(`${s.origin}/__edit/base?page=${encodeURIComponent('/%E0%A4%A.html')}`).then(r => r.json())
    expect(r.page).toBe(null)
})
