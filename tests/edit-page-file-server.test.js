/**
 * /__edit/save static-tree patches name their page's source file (`file`), which the base
 * resolves from the page's URL path (`page`) as the dev server serves it. The file must be
 * an existing HTML file in the project, outside prerendered output. A patch without one
 * (an older Edit module) is written to index.html only when its page is index.html.
 */
import { it, expect, beforeAll, afterAll, beforeEach } from 'vitest'
import { spawn } from 'node:child_process'
import { mkdtempSync, writeFileSync, readFileSync, rmSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'path'
import { fileURLToPath } from 'url'

const SERVE = path.join(path.dirname(fileURLToPath(import.meta.url)), '../packages/run/serve.mjs')
const NAV = `<nav x-edit="nav"><a href="/">Home</a> <a href="/about.html">About us</a></nav>`
const PAGE = `<!doctype html>\n<html>\n<body>\n${NAV}\n</body>\n</html>\n`
const PRE = PAGE.replace('<html>', '<html><head><meta name="manifest:prerendered" content="1"></head>')
const FILES = {
    'index.html': PAGE, 'about.html': PAGE, 'team/index.html': PAGE, 'website/index.html': PAGE, 'website/about/index.html': PAGE,
    'baked.html': PRE, 'components/card.html': '<div><p>Card</p></div>\n', 'notes.md': '# x\n'
}
let dir, proc, port

beforeAll(async () => {
    dir = mkdtempSync(path.join(tmpdir(), 'mnfst-edit-pages-'))
    writeFileSync(path.join(dir, 'manifest.json'), '{"name":"p"}')
    const ask = 48000 + Math.floor(Math.random() * 1000)
    proc = spawn(process.execPath, [SERVE, dir, '--edit', '--no-open', '--no-idle-shutdown', '--port', String(ask)], { stdio: ['ignore', 'pipe', 'pipe'] })
    port = await new Promise((resolve, reject) => {
        let out = ''
        const t = setTimeout(() => reject(new Error('server did not start: ' + out)), 10000)
        const scan = c => { out += c; const m = out.match(/running at http:\/\/localhost:(\d+)/); if (m) { clearTimeout(t); resolve(+m[1]) } }
        proc.stdout.on('data', scan); proc.stderr.on('data', scan)
    })
}, 15000)
afterAll(() => { try { proc.kill() } catch { } try { rmSync(dir, { recursive: true, force: true }) } catch { } })
beforeEach(() => { for (const [f, t] of Object.entries(FILES)) { mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); writeFileSync(path.join(dir, f), t) } })

const src = (f) => readFileSync(path.join(dir, f), 'utf8')
const unchanged = () => { for (const [f, t] of Object.entries(FILES)) expect(src(f), f).toBe(t) }
const base = (page) => fetch(`http://localhost:${port}/__edit/base${page != null ? '?page=' + encodeURIComponent(page) : ''}`).then(r => r.json())
const save = (body, referer) => fetch(`http://localhost:${port}/__edit/save`, {
    method: 'POST', body: JSON.stringify(body),
    headers: { 'Content-Type': 'application/json', Origin: `http://localhost:${port}`, ...(referer ? { Referer: `http://localhost:${port}${referer}` } : {}) }
}).then(r => r.json())
const K = '@nav@A:About us'
const patch = (b, file, rel = file) => ({ kind: 'static-tree', region: 'nav', ...(file !== undefined ? { file } : {}), tree: { key: '@nav@NAV:Home About us', children: [{ key: K, at: '1', fp: ((b.ids || {})[rel || 'index.html'] || {})[K], edits: { text: 'About the team' } }], path: true } })

it('the base resolves the page\'s URL path to the file the dev server serves for it', async () => {
    const cases = { '/': 'index.html', '/index.html': 'index.html', '/about.html': 'about.html', '/team/': 'team/index.html', '/team': 'team/index.html', '/pricing': 'index.html', '/website/about/': null, '/baked.html': null, '/notes.md': null }
    for (const [p, want] of Object.entries(cases)) expect((await base(p)).page, p).toBe(want)
})

it('the base serves the fingerprints of every page, not only index.html', async () => {
    const b = await base('/about.html')
    expect(b.ids['about.html'][K]).toBeTruthy()
    expect(b.ids['team/index.html'][K]).toBeTruthy()
    expect(b.ids['website/index.html']).toBeUndefined()
})

it('a patch naming its page is written into that file only', async () => {
    const b = await base('/about.html')
    const { results } = await save({ base: b.files, patches: [patch(b, 'about.html')] })
    expect(results[0]).toMatchObject({ status: 'written', file: 'about.html' })
    expect(src('about.html')).toContain('About the team')
    expect(src('index.html')).toBe(PAGE)
})

it('a file that is not a writable source page is refused, nothing written', async () => {
    const b = await base('/')
    for (const f of ['../outside.html', '/etc/passwd.html', 'missing.html', 'notes.md', 'website/index.html', 'website/about/index.html', 'baked.html', 'team/../../x.html', '.git/x.html', null, 5]) {
        const { results } = await save({ base: b.files, patches: [patch(b, f, 'index.html')] })
        expect(results[0].status, String(f)).toBe('error')
    }
    unchanged()
})

it('a page whose file changed since load is refused as stale', async () => {
    const b = await base('/about.html')
    writeFileSync(path.join(dir, 'about.html'), PAGE.replace('<body>', '<body class="x">'))
    const { results } = await save({ base: b.files, patches: [patch(b, 'about.html')] })
    expect(results[0].status).toBe('error')
    expect(results[0].stale).toEqual(['about.html'])
    expect(src('about.html')).not.toContain('About the team')
})

it('all or nothing: a refused page writes nothing from the batch', async () => {
    const b = await base('/about.html')
    const { results } = await save({ base: b.files, patches: [patch(b, 'about.html'), { ...patch(b, 'baked.html', 'about.html'), region: 'nav' }] })
    expect(results.every(r => r.status !== 'written')).toBe(true)
    unchanged()
})

it('an older Edit module (no file) on another page is refused with a message to update', async () => {
    const b = await base()
    const { results } = await save({ base: b.files, patches: [patch(b, undefined, 'index.html')] }, '/about.html')
    expect(results[0].status).toBe('error')
    expect(results[0].reason).toMatch(/update mnfst/)
    unchanged()
})

it('an older Edit module (no file) on index.html or an SPA route still writes index.html', async () => {
    for (const ref of ['/', '/pricing']) {
        writeFileSync(path.join(dir, 'index.html'), PAGE)
        const b = await base()
        const { results } = await save({ base: b.files, patches: [patch(b, undefined, 'index.html')] }, ref)
        expect(results[0], String(ref)).toMatchObject({ status: 'written', file: 'index.html' })
        expect(src('about.html')).toBe(PAGE)
    }
})

it('an older Edit module (no file) with no Referer, on a project with other pages, is refused', async () => {
    const b = await base()
    const { results } = await save({ base: b.files, patches: [patch(b, undefined, 'index.html')] })
    expect(results[0].status).toBe('error')
    expect(results[0].reason).toMatch(/update mnfst/)
    unchanged()
})

it('prerendered output reached through a symlink or another letter case is refused', async () => {
    const { symlinkSync } = await import('node:fs')
    symlinkSync(path.join(dir, 'website'), path.join(dir, 'outlink'))
    try {
        const b = await base('/')
        for (const f of ['outlink/index.html', 'Website/index.html', 'WEBSITE/about/index.html']) {
            const { results } = await save({ base: b.files, patches: [patch(b, f, 'index.html')] })
            expect(results[0].status, f).toBe('error')
        }
        unchanged()
        expect((await base('/outlink/')).page).toBe(null)
    } finally { rmSync(path.join(dir, 'outlink')) }
})

it('a component instance on another page is written into that page', async () => {
    writeFileSync(path.join(dir, 'promo.html'), '<section x-edit="c"><x-card></x-card></section>\n')
    writeFileSync(path.join(dir, 'index.html'), '<section x-edit="c"><x-card></x-card></section>\n')
    const b = await base('/promo.html')
    const fps = { 0: b.paths['components/card.html']['0'] }, instance = b.instances['promo.html'].c['x-card']
    const { results } = await save({ base: b.files, patches: [{ kind: 'component', scope: 'instance', component: 'card', region: 'c', file: 'promo.html', edits: [{ path: '0', key: '0', prop: 'text', value: 'Promo' }], reverts: [], fps, instance }] })
    expect(results[0].status).toBe('written')
    expect(src('promo.html')).toContain('p_0="Promo"')
    expect(src('index.html')).toBe('<section x-edit="c"><x-card></x-card></section>\n')
    rmSync(path.join(dir, 'promo.html'))
})

it('a page reached by another letter case or a link resolves to its file as the project names it', async () => {
    const { symlinkSync } = await import('node:fs')
    symlinkSync('about.html', path.join(dir, 'alias.html'))
    try {
        expect((await base('/alias.html')).page).toBe('about.html')
        const upper = await fetch(`http://localhost:${port}/ABOUT.HTML`).then(r => r.status)
        if (upper === 200) expect((await base('/ABOUT.HTML')).page).toBe('about.html')   // a case-insensitive file system
        const b = await base('/alias.html')
        const { results } = await save({ base: b.files, patches: [patch(b, 'alias.html', 'about.html')] })
        expect(results[0]).toMatchObject({ status: 'written', file: 'about.html' })
    } finally { rmSync(path.join(dir, 'alias.html')) }
})
