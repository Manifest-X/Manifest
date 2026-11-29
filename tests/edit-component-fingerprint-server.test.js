/**
 * /__edit/save component patches: each edited or reverted path carries, in `fps`, the
 * fingerprint the base served for it (`paths`) when the page loaded. A path whose element
 * no longer matches, or that comes without one, is refused, and the batch writes nothing.
 * A patch with no `fps` at all comes from an Edit module older than the server.
 */
import { it, expect, beforeAll, afterAll, beforeEach } from 'vitest'
import { spawn } from 'node:child_process'
import { mkdtempSync, writeFileSync, readFileSync, rmSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'path'
import { fileURLToPath } from 'url'

const SERVE = path.join(path.dirname(fileURLToPath(import.meta.url)), '../packages/run/serve.mjs')
const CARD = '<div class="card">\n  <h3>Title</h3>\n  <p>Body</p>\n</div>\n'
const SHIFTED = '<div class="card">\n  <span>New</span>\n  <h3>Title</h3>\n  <p>Body</p>\n</div>\n'
const INDEX = '<section x-edit="c"><x-card></x-card></section>\n<section x-edit="s"><p>One</p></section>\n'
let dir, proc, port

beforeAll(async () => {
    dir = mkdtempSync(path.join(tmpdir(), 'mnfst-edit-cfp-'))
    mkdirSync(path.join(dir, 'components'))
    writeFileSync(path.join(dir, 'manifest.json'), '{"name":"c"}')
    const ask = 46000 + Math.floor(Math.random() * 2000)
    proc = spawn(process.execPath, [SERVE, dir, '--edit', '--no-open', '--no-idle-shutdown', '--port', String(ask)], { stdio: ['ignore', 'pipe', 'pipe'] })
    port = await new Promise((resolve, reject) => {
        let out = ''
        const t = setTimeout(() => reject(new Error('server did not start: ' + out)), 10000)
        const scan = c => { out += c; const m = out.match(/running at http:\/\/localhost:(\d+)/); if (m) { clearTimeout(t); resolve(+m[1]) } }
        proc.stdout.on('data', scan); proc.stderr.on('data', scan)
    })
}, 15000)
afterAll(() => { try { proc.kill() } catch { } try { rmSync(dir, { recursive: true, force: true }) } catch { } })
beforeEach(() => { writeFileSync(path.join(dir, 'components/card.html'), CARD); writeFileSync(path.join(dir, 'index.html'), INDEX) })

const card = () => readFileSync(path.join(dir, 'components/card.html'), 'utf8')
const index = () => readFileSync(path.join(dir, 'index.html'), 'utf8')
const base = () => fetch(`http://localhost:${port}/__edit/base`).then(r => r.json())
const save = (body) => fetch(`http://localhost:${port}/__edit/save`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: `http://localhost:${port}` }, body: JSON.stringify(body) }).then(r => r.json())
const fpsOf = (b, ...ps) => Object.fromEntries(ps.map(p => [p, ((b.paths || {})['components/card.html'] || {})[p]]))
const main = (fps) => ({ kind: 'component', scope: 'main', component: 'card', edits: [{ path: '1', key: '1', prop: 'text', value: 'Edited body' }], ...(fps ? { fps } : {}) })

it('the base serves a fingerprint per path of each component file', async () => {
    const b = await base()
    expect(Object.keys(b.paths['components/card.html']).sort()).toEqual(['', '0', '1'])
})

it('matching fingerprints are written', async () => {
    const b = await base()
    const { results } = await save({ base: b.files, patches: [main(fpsOf(b, '1'))] })
    expect(results[0].status).toBe('written')
    expect(card()).toContain('<p>Edited body</p>')
})

it('a rebase over shifted elements is refused, with the fingerprints the page loaded', async () => {
    const loaded = await base()
    writeFileSync(path.join(dir, 'components/card.html'), SHIFTED)
    const now = await base()
    const { results } = await save({ base: now.files, patches: [main(fpsOf(loaded, '1'))] })
    expect(results[0].status).toBe('error')
    expect(results[0].reason).toMatch(/changed or moved since this page loaded; reload to continue/)
    expect(card()).toBe(SHIFTED)
})

it('an instance revert is checked too', async () => {
    const loaded = await base()
    writeFileSync(path.join(dir, 'components/card.html'), CARD.replace('<p>', `<p x-text="$modify('p_1') ?? 'Body'">`).replace('<h3>', `<span>New</span>\n  <h3 x-text="$modify('p_0') ?? 'Title'">`))
    writeFileSync(path.join(dir, 'index.html'), INDEX.replace('<x-card>', '<x-card p_0="T" p_1="B">'))
    const before = index(), now = await base()
    const { results } = await save({ base: now.files, patches: [{ kind: 'component', scope: 'instance', component: 'card', region: 'c', edits: [], reverts: ['1'], fps: fpsOf(loaded, '1') }] })
    expect(results[0].status).toBe('error')
    expect(index()).toBe(before)
})

it('a path without its fingerprint is refused', async () => {
    const b = await base()
    const { results } = await save({ base: b.files, patches: [main({ 0: fpsOf(b, '0')['0'] })] })
    expect(results[0].status).toBe('error')
    expect(results[0].reason).toMatch(/without the fingerprint it loaded with/)
    expect(card()).toBe(CARD)
})

it('an older Edit module (no fingerprints) is refused with a message to update, even on an unchanged file', async () => {
    const b = await base()
    const { results } = await save({ base: b.files, patches: [main(null)] })
    expect(results[0].status).toBe('error')
    expect(results[0].reason).toMatch(/update mnfst/)
    expect(card()).toBe(CARD)
})

it('all or nothing: a refused component edit writes nothing else from the batch', async () => {
    const loaded = await base()
    writeFileSync(path.join(dir, 'components/card.html'), SHIFTED)
    const now = await base()
    const ids = now.ids['index.html']
    const tree = { kind: 'static-tree', region: 's', tree: { key: '@s@SECTION:One', children: [{ key: '@s@P:One', at: '0', fp: ids['@s@P:One'], edits: { text: 'Two' } }], path: true } }
    const { results } = await save({ base: now.files, patches: [tree, main(fpsOf(loaded, '1'))] })
    expect(results.map(r => r.status)).toEqual(['skipped', 'error'])
    expect(index()).toBe(INDEX)
    expect(card()).toBe(SHIFTED)
})
