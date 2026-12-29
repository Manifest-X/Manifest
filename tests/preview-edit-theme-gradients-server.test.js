/**
 * Preview editing of theme gradients: /__edit/theme adds, edits and removes --background-image-*
 * values in :root and .dark, refusing names a colour or a background style already has, and
 * removal while bg-<name> is still used; each undone by /__edit/restore.
 */
import { it, expect, beforeAll, afterAll, beforeEach } from 'vitest'
import { spawn } from 'node:child_process'
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'path'
import { fileURLToPath } from 'url'

const SERVE = path.join(path.dirname(fileURLToPath(import.meta.url)), '../packages/run/serve.mjs')
const THEME = `:root {
    --color-brand-surface: #ffedd5;
    --color-accent-surface: #e0e7ff;
    --color-brand: #f97316;
}

.dark {
    --color-brand-surface: #431407;
}
`
const PAGE = '<!doctype html>\n<html><head><link rel="stylesheet" href="/manifest.theme.css"></head><body><p>Hi</p></body></html>\n'
let dir, port, token, server
const start = (args) => new Promise((resolve, reject) => {
    const ask = 49000 + Math.floor(Math.random() * 900)
    const proc = spawn(process.execPath, [SERVE, dir, '--no-open', '--no-idle-shutdown', '--port', String(ask), ...args], { stdio: ['ignore', 'pipe', 'pipe'] })
    let out = ''
    const t = setTimeout(() => reject(new Error('server did not start: ' + out)), 10000)
    const scan = c => { out += c; const m = out.match(/running at http:\/\/localhost:(\d+)/); if (m) { clearTimeout(t); resolve({ proc, port: +m[1] }) } }
    proc.stdout.on('data', scan); proc.stderr.on('data', scan)
})
beforeAll(async () => {
    dir = mkdtempSync(path.join(tmpdir(), 'mnfst-preview-gradients-'))
    writeFileSync(path.join(dir, 'manifest.json'), '{"name":"p"}')
    writeFileSync(path.join(dir, 'index.html'), PAGE)
    writeFileSync(path.join(dir, 'manifest.theme.css'), THEME)
    server = await start(['--edit']); port = server.port
    token = (await fetch(`http://localhost:${port}/`).then(r => r.text())).match(/__mnfst_preview_edit__\.js" data-token="([0-9a-f]+)"/)[1]
}, 15000)
afterAll(() => { try { server.proc.kill() } catch { } try { rmSync(dir, { recursive: true, force: true }) } catch { } })
beforeEach(() => { writeFileSync(path.join(dir, 'manifest.theme.css'), THEME); writeFileSync(path.join(dir, 'index.html'), PAGE) })
const css = () => readFileSync(path.join(dir, 'manifest.theme.css'), 'utf8')
const call = (route) => (body) => fetch(`http://localhost:${port}/__edit/${route}`, {
    method: 'POST', body: JSON.stringify({ page: '/', ...body }),
    headers: { 'Content-Type': 'application/json', Origin: `http://localhost:${port}`, 'X-Manifest-Edit': token }
}).then(async r => r.status === 200 ? r.json() : r.status)
const theme = call('theme'), restore = call('restore')
const SEED = 'linear-gradient(90deg, var(--color-brand-surface), var(--color-accent-surface))'

it('adds a gradient to :root seeded from brand and accent, and undoes it', async () => {
    const a = await theme({ op: 'addgradient', label: 'Hero Big' })
    expect(a).toMatchObject({ status: 'written', name: '--background-image-hero-big' })
    expect(css()).toContain(`    --color-brand: #f97316;\n    --background-image-hero-big: ${SEED};\n}`)
    expect((await theme({})).vars.find(v => v.name === '--background-image-hero-big')).toMatchObject({ light: SEED })
    expect((await theme({ op: 'addgradient', label: 'hero big' })).reason).toMatch(/already a gradient/)
    await restore({ id: a.undo, back: true })
    expect(css()).toBe(THEME)
})

it('refuses names a colour or a background style already has', async () => {
    expect((await theme({ op: 'addgradient', label: 'Brand' })).reason).toMatch(/colour is already named brand/)
    expect((await theme({ op: 'addgradient', label: 'Cover' })).reason).toMatch(/bg-cover is already a background style/)
    expect((await theme({ op: 'addgradient', label: 'Top left' })).reason).toMatch(/bg-top-left is already a background style/)
    expect((await theme({ op: 'addgradient', label: 'Linear to r' })).status).toBe('error')
    expect((await theme({ op: 'addgradient', label: '  ' })).status).toBe('error')
    writeFileSync(path.join(dir, 'index.html'), PAGE.replace('<p>', '<p class="bg-sunset">'))
    expect((await theme({ op: 'addgradient', label: 'Sunset' })).reason).toMatch(/The class bg-sunset is used in index\.html/)
    expect(css()).toBe(THEME)
})

it('edits a gradient in both scopes and clears the dark one', async () => {
    await theme({ op: 'addgradient', label: 'Hero' })
    const g = 'linear-gradient(135deg, var(--color-brand-surface) 0%, #e0e7ff80 100%)'
    expect((await theme({ op: 'set', name: '--background-image-hero', scope: 'light', value: g })).status).toBe('written')
    expect(css()).toContain(`--background-image-hero: ${g};`)
    const d = 'radial-gradient(circle at 50% 50%, #000000 0%, var(--color-brand) 100%)'
    const w = await theme({ op: 'set', name: '--background-image-hero', scope: 'dark', value: d })
    expect(w).toMatchObject({ status: 'written', from: null })
    expect(css()).toContain(`.dark {\n    --color-brand-surface: #431407;\n    --background-image-hero: ${d};\n}`)
    expect((await theme({})).vars.find(v => v.name === '--background-image-hero')).toEqual(expect.objectContaining({ light: g, dark: d }))
    expect((await theme({ op: 'set', name: '--background-image-hero', scope: 'dark', value: null })).status).toBe('written')
    expect(css()).not.toContain(d)
    expect(css()).toContain(g)
})

it('removes a gradient from both scopes, refusing while it is used', async () => {
    await theme({ op: 'addgradient', label: 'Hero' })
    await theme({ op: 'set', name: '--background-image-hero', scope: 'dark', value: 'linear-gradient(#000, #111)' })
    writeFileSync(path.join(dir, 'index.html'), PAGE.replace('<p>', '<p class="hover:bg-hero bg-clip-text">'))
    expect((await theme({ op: 'removegradient', name: '--background-image-hero' })).reason).toMatch(/This gradient is used in index\.html/)
    writeFileSync(path.join(dir, 'index.html'), PAGE)
    writeFileSync(path.join(dir, 'extra.css'), '.x { border-image: var(--background-image-hero) 1 }\n')
    try { expect((await theme({ op: 'removegradient', name: '--background-image-hero' })).reason).toMatch(/extra\.css/) }
    finally { rmSync(path.join(dir, 'extra.css')) }
    const rm = await theme({ op: 'removegradient', name: '--background-image-hero' })
    expect(rm.status).toBe('written')
    expect(css()).toBe(THEME)
    await restore({ id: rm.undo, back: true })
    expect(css().match(/--background-image-hero:/g)).toHaveLength(2)
    expect((await theme({ op: 'removegradient', name: '--background-image-nope' })).status).toBe('error')
    expect((await theme({ op: 'removegradient', name: '--color-brand' })).status).toBe('error')
})

it('refuses removal while another theme value uses the gradient', async () => {
    await theme({ op: 'addgradient', label: 'Hero' })
    await theme({ op: 'set', name: '--background-image-card', scope: 'light', value: 'var(--background-image-hero)' })
    expect((await theme({ op: 'removegradient', name: '--background-image-hero' })).reason).toMatch(/Other theme settings use this gradient/)
})
