/**
 * Preview editing of font roles: /__edit/theme adds, renames and removes --font-* roles, and sets
 * which role body text, headings and code use, each undone by /__edit/restore.
 */
import { it, expect, beforeAll, afterAll, beforeEach } from 'vitest'
import { spawn } from 'node:child_process'
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'path'
import { fileURLToPath } from 'url'

const SERVE = path.join(path.dirname(fileURLToPath(import.meta.url)), '../packages/run/serve.mjs')
const THEME = `:root {
    --font-sans: Inter, sans-serif;
    --font-mono: Menlo, monospace;
    --font-serif: Georgia, serif;
    --color-page: white;
}

@layer base {

    :where(html),
    :host {
        line-height: 1.5;
        font-family: var(--font-sans);
    }
}
`
const PAGE = '<!doctype html>\n<html><head><link rel="stylesheet" href="/manifest.theme.css"></head><body><p class="font-serif">Hi</p></body></html>\n'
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
    dir = mkdtempSync(path.join(tmpdir(), 'mnfst-preview-fonts-'))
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

it('reports which role each kind of text uses', async () => {
    expect((await theme({})).tags).toEqual({ body: '--font-sans', headings: null, code: null })
})

it('sets headings and code to roles in the base layer, clears one, and undoes', async () => {
    const r = await theme({ op: 'tag', tag: 'headings', role: '--font-serif' })
    expect(r.status).toBe('written')
    expect(css()).toContain('        font-family: var(--font-sans);\n    }\n\n    :where(h1, h2, h3, h4, h5, h6) {\n        font-family: var(--font-serif)\n    }\n}\n')
    await theme({ op: 'tag', tag: 'code', role: '--font-mono' })
    expect((await theme({})).tags).toEqual({ body: '--font-sans', headings: '--font-serif', code: '--font-mono' })
    await theme({ op: 'tag', tag: 'headings', role: '--font-mono' })
    expect(css().match(/:where\(h1/g)).toHaveLength(1)
    await theme({ op: 'tag', tag: 'headings', role: null })
    expect(css()).toContain('        font-family: var(--font-sans);\n    }\n\n    :where(code, kbd, samp, pre) {\n        font-family: var(--font-mono)\n    }\n}\n')
    const c = await theme({ op: 'tag', tag: 'code', role: null })
    expect(css()).toBe(THEME)
    expect((await restore({ id: c.undo, back: true })).status).toBe('written')
    expect((await theme({})).tags.code).toBe('--font-mono')
})

it('changes the body font in its existing rule and never clears it', async () => {
    await theme({ op: 'tag', tag: 'body', role: '--font-serif' })
    expect(css()).toContain('line-height: 1.5;\n        font-family: var(--font-serif);\n')
    expect((await theme({ op: 'tag', tag: 'body', role: null })).status).toBe('error')
    expect((await theme({ op: 'tag', tag: 'body', role: '--font-nope' })).reason).toMatch(/no font named/)
})

it('adds, renames and removes a role, refusing names in use', async () => {
    const a = await theme({ op: 'addfont', label: 'Display Big' })
    expect(a).toMatchObject({ status: 'written', name: '--font-display-big' })
    expect(css()).toContain('    --font-display-big: var(--font-sans);\n}')
    expect((await theme({ op: 'addfont', label: 'display big' })).status).toBe('error')
    await theme({ op: 'tag', tag: 'headings', role: '--font-display-big' })
    expect((await theme({ op: 'renamefont', name: '--font-display-big', label: 'Hero' })).name).toBe('--font-hero')
    expect(css()).toContain('--font-hero: var(--font-sans);')
    expect(css()).toContain('font-family: var(--font-hero)')
    expect((await theme({ op: 'removefont', name: '--font-hero' })).status).toBe('error')
    await theme({ op: 'tag', tag: 'headings', role: null })
    const rm = await theme({ op: 'removefont', name: '--font-hero' })
    expect(rm.status).toBe('written')
    expect(css()).toBe(THEME)
    await restore({ id: rm.undo, back: true })
    expect(css()).toContain('--font-hero')
    expect((await theme({ op: 'renamefont', name: '--font-serif', label: 'x' })).reason).toMatch(/This font is used in index\.html/)
    expect((await theme({ op: 'removefont', name: '--font-sans' })).status).toBe('error')
})

it('keeps the file tidy over repeated changes, and keeps !important and quoted values intact', async () => {
    await theme({ op: 'tag', tag: 'headings', role: '--font-serif' })
    await theme({ op: 'tag', tag: 'headings', role: '--font-mono' })
    expect(css()).toContain('    :where(h1, h2, h3, h4, h5, h6) {\n        font-family: var(--font-mono)\n    }\n}\n')
    writeFileSync(path.join(dir, 'manifest.theme.css'), THEME.replace('font-family: var(--font-sans);', 'font-family: "A;B", serif !important;'))
    await theme({ op: 'tag', tag: 'body', role: '--font-mono' })
    expect(css()).toContain('font-family: var(--font-mono) !important;\n    }')
})

it('ignores rules under @media and reads heading rules it did not write as custom', async () => {
    writeFileSync(path.join(dir, 'manifest.theme.css'), THEME + '\n@media print {\n    body { font-family: serif }\n}\n\nh1, .title { font-family: var(--font-serif) }\n')
    expect((await theme({})).tags).toEqual({ body: '--font-sans', headings: 'custom', code: null })
})

it('refuses weight names, renaming the main font, and fonts used outside the theme', async () => {
    expect((await theme({ op: 'addfont', label: 'Bold' })).reason).toMatch(/font weight/)
    expect((await theme({ op: 'renamefont', name: '--font-sans', label: 'Body' })).reason).toMatch(/main font/)
    writeFileSync(path.join(dir, 'extra.css'), '.x { font-family: var(--font-mono) }\n')
    try {
        expect((await theme({ op: 'removefont', name: '--font-mono' })).reason).toMatch(/extra\.css/)
        expect((await theme({ op: 'renamefont', name: '--font-mono', label: 'Code' })).reason).toMatch(/extra\.css/)
    } finally { rmSync(path.join(dir, 'extra.css')) }
})

it('gives one kind of text its own font with a plain selector, and reads it back', async () => {
    await theme({ op: 'tag', tag: 'headings', role: '--font-serif' })
    const r = await theme({ op: 'tag', tag: 'h1', role: '--font-mono' })
    expect(r.status).toBe('written')
    expect(css()).toContain('    h1 {\n        font-family: var(--font-mono)\n    }\n}\n')
    expect((await theme({})).tags).toEqual({ body: '--font-sans', headings: '--font-serif', code: null, h1: '--font-mono' })
    await theme({ op: 'tag', tag: 'h1', role: null })
    expect(css()).not.toContain('    h1 {')
    expect((await theme({})).tags.headings).toBe('--font-serif')
})

it('allows a font named Display even when @font-face uses font-display', async () => {
    writeFileSync(path.join(dir, 'fonts.css'), '@font-face { font-family: X; src: url(x.woff2); font-display: swap; }\n')
    expect((await theme({ op: 'addfont', label: 'Display' })).status).toBe('written')
    writeFileSync(path.join(dir, 'other.css'), '.font-serif-x { } .font-headline { color: red }\n')
    expect((await theme({ op: 'addfont', label: 'Headline' })).status).toBe('error')
})
