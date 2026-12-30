/**
 * Preview editing of attributes: /__edit/attr finds the element by its tag and written
 * attributes and rewrites them; values filled in from markdown or data are found by value.
 * /__edit/upload adds images to a project folder; /__edit/folders lists where images live.
 */
import { it, expect, beforeAll, afterAll, beforeEach } from 'vitest'
import { spawn } from 'node:child_process'
import { mkdtempSync, writeFileSync, readFileSync, rmSync, mkdirSync, existsSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'path'
import { fileURLToPath } from 'url'

const SERVE = path.join(path.dirname(fileURLToPath(import.meta.url)), '../packages/run/serve.mjs')
const PAGE = `<!doctype html>
<html>
<body>
  <a href="/docs" class="btn">Read the docs</a>
  <img src="/assets/images/hero.png" alt="A hero">
  <img src="/assets/icon.svg" alt="">
  <img src="/assets/icon.svg" alt="">
  <template x-for="p in $x.team"><img :src="p.photo" :alt="p.name"></template>
  <a :href="link">Bound</a>
  <x-card></x-card>
</body>
</html>
`
const FILES = {
    'index.html': PAGE,
    'components/card.html': '<article>\n  <img src="assets/card.png" alt="Card">\n</article>\n',
    'content/about.md': 'Intro ![Team photo](/assets/images/team.png) and [more](https://example.com/more).\n',
    'data/team.json': '[{"id":1,"name":"Ada","photo":"/assets/images/ada.png"}]\n',
    'assets/images/hero.png': 'x', 'assets/images/team.png': 'x', 'assets/icon.svg': '<svg/>'
}
let dir, port, token, server

const start = (args, at = dir) => new Promise((resolve, reject) => {
    const ask = 49000 + Math.floor(Math.random() * 900)
    const proc = spawn(process.execPath, [SERVE, at, '--no-open', '--no-idle-shutdown', '--port', String(ask), ...args], { stdio: ['ignore', 'pipe', 'pipe'] })
    let out = ''
    const t = setTimeout(() => reject(new Error('server did not start: ' + out)), 10000)
    const scan = c => { out += c; const m = out.match(/running at http:\/\/localhost:(\d+)/); if (m) { clearTimeout(t); resolve({ proc, port: +m[1] }) } }
    proc.stdout.on('data', scan); proc.stderr.on('data', scan)
})
beforeAll(async () => {
    dir = mkdtempSync(path.join(tmpdir(), 'mnfst-preview-attrs-'))
    writeFileSync(path.join(dir, 'manifest.json'), '{"name":"p","components":["components/card.html"]}')
    for (const [f, t] of Object.entries(FILES)) { mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); writeFileSync(path.join(dir, f), t) }
    server = await start(['--edit']); port = server.port
    token = (await fetch(`http://localhost:${port}/`).then(r => r.text())).match(/__mnfst_preview_edit__\.js" data-token="([0-9a-f]+)"/)[1]
}, 15000)
afterAll(() => { try { server.proc.kill() } catch { } try { rmSync(dir, { recursive: true, force: true }) } catch { } })
beforeEach(() => { for (const [f, t] of Object.entries(FILES)) writeFileSync(path.join(dir, f), t) })

const src = (f) => readFileSync(path.join(dir, f), 'utf8')
const call = (route) => (body, headers = {}) => fetch(`http://localhost:${port}/__edit/${route}`, {
    method: 'POST', body: JSON.stringify({ page: '/', ...body }),
    headers: { 'Content-Type': 'application/json', Origin: `http://localhost:${port}`, 'X-Manifest-Edit': token, ...headers }
}).then(async r => r.status === 200 ? r.json() : r.status)
const attr = call('attr'), element = call('element')
const upload = (name, folder, body, headers = {}) => fetch(`http://localhost:${port}/__edit/upload`, {
    method: 'POST', body, headers: { Origin: `http://localhost:${port}`, 'X-Manifest-Edit': token, 'X-File-Name': encodeURIComponent(name), 'X-Folder': encodeURIComponent(folder), ...headers }
}).then(async r => r.status === 200 ? r.json() : r.status)

it('changes a link and opens it in a new tab, even with classes the page added', async () => {
    const r = await attr({ tag: 'a', match: { href: '/docs', class: 'btn active' }, before: ['Read the docs'], set: { href: '/guide', target: '_blank' } })
    expect(r).toMatchObject({ status: 'written', file: 'index.html', line: 4 })
    expect(src('index.html')).toBe(PAGE.replace('<a href="/docs" class="btn">', '<a href="/guide" class="btn" target="_blank">'))
    await attr({ tag: 'a', match: { href: '/guide', class: 'btn', target: '_blank' }, set: { target: null } })
    expect(src('index.html')).toContain('<a href="/guide" class="btn">')
})

it('changes an image in a component, and says which component', async () => {
    const r = await attr({ tag: 'img', match: { src: 'assets/card.png', alt: 'Card' }, set: { src: 'assets/new card.png', alt: 'A "new" card' } })
    expect(r).toMatchObject({ status: 'written', file: 'components/card.html', component: 'card' })
    expect(src('components/card.html')).toContain('<img src="assets/new card.png" alt="A &quot;new&quot; card">')
})

it('tells identical elements apart by position, and refuses when it can\'t', async () => {
    const bad = await attr({ tag: 'img', match: { src: '/assets/icon.svg', alt: '' }, nth: 0, count: 3, set: { alt: 'x' } })
    expect(bad.status).toBe('error')
    const r = await attr({ tag: 'img', match: { src: '/assets/icon.svg', alt: '' }, nth: 1, count: 2, set: { alt: 'Second' } })
    expect(r.status).toBe('written')
    expect(src('index.html')).toContain('<img src="/assets/icon.svg" alt="">\n  <img src="/assets/icon.svg" alt="Second">')
})

it('writes values filled in from data or markdown to that file', async () => {
    expect(await attr({ tag: 'img', match: { ':src': 'p.photo', ':alt': 'p.name', src: '/assets/images/ada.png', alt: 'Ada' }, set: { src: '/assets/images/ada-2.png' } })).toMatchObject({ status: 'written', file: 'data/team.json' })
    expect(src('data/team.json')).toContain('"photo":"/assets/images/ada-2.png"')
    expect(await attr({ tag: 'img', match: { src: '/assets/images/team.png', alt: 'Team photo' }, set: { alt: 'The whole team' } })).toMatchObject({ status: 'written', file: 'content/about.md' })
    expect(src('content/about.md')).toContain('![The whole team](/assets/images/team.png)')
    expect((await attr({ tag: 'a', match: { href: 'https://example.com/more' }, set: { href: 'https://example.com/a)b' } })).status).toBe('error')
    expect((await attr({ tag: 'a', match: { href: 'https://example.com/more' }, set: { target: '_blank' } })).status).toBe('error')
    expect(src('index.html')).toBe(PAGE)
    expect(src('content/about.md')).toContain('[more](https://example.com/more)')
})

it('refuses script attributes and URLs', async () => {
    expect((await attr({ tag: 'a', match: { href: '/docs', class: 'btn' }, set: { onclick: 'alert(1)' } })).status).toBe('error')
    expect((await attr({ tag: 'a', match: { href: '/docs', class: 'btn' }, set: { href: 'javascript:alert(1)' } })).status).toBe('error')
    expect((await attr({ tag: 'a', match: { href: '/docs', class: 'btn' }, set: { 'x-on:click': 'go()' } })).status).toBe('error')
    expect(src('index.html')).toBe(PAGE)
    expect(await attr({ tag: 'a', match: { href: '/docs' }, set: { href: '/x' } }, { 'X-Manifest-Edit': 'nope' })).toBe(403)
})

it('locates an element for opening its file', async () => {
    expect(await element({ tag: 'img', match: { src: '/assets/images/hero.png', alt: 'A hero' } })).toEqual({ status: 'ok', file: 'index.html', line: 5, component: null, markup: '<img src="/assets/images/hero.png" alt="A hero">' })
    expect((await element({ tag: 'img', match: { src: '/nowhere.png' } })).status).toBe('error')
})

it('adds uploaded images to a folder, reusing identical files and renaming clashes', async () => {
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3])
    expect(await upload('My Photo.PNG', 'media/new', png)).toEqual({ status: 'ok', path: 'media/new/my-photo.png' })
    expect(readFileSync(path.join(dir, 'media/new/my-photo.png')).equals(png)).toBe(true)
    expect(await upload('My Photo.PNG', 'media/new', png)).toEqual({ status: 'ok', path: 'media/new/my-photo.png' })
    expect(await upload('my-photo.png', 'media/new', Buffer.from([9]))).toEqual({ status: 'ok', path: 'media/new/my-photo-2.png' })
    expect((await upload('run.exe', 'media', png)).status).toBe('error')
    for (const bad of ['../out', '.hidden', 'node_modules/x', 'a/../../b']) expect((await upload('a.png', bad, png)).status).toBe('error')
    expect(existsSync(path.join(dir, '..', 'out'))).toBe(false)
    expect(await upload('a.png', 'media', png, { 'X-Manifest-Edit': 'nope' })).toBe(403)
})

it('lists the folders that hold images, most first', async () => {
    const r = await fetch(`http://localhost:${port}/__edit/folders`, { method: 'POST', headers: { Origin: `http://localhost:${port}`, 'X-Manifest-Edit': token } }).then(r => r.json())
    expect(r.folders[0]).toEqual({ path: 'assets/images', images: 2 })
    expect(r.folders.map(f => f.path)).toContain('assets')
})

it('changes every copy through the component, and one copy on its own tag', async () => {
    const card = { tag: 'article', match: { class: 'col' }, instance: { name: 'card', nth: 0, count: 1 } }
    writeFileSync(path.join(dir, 'components/card.html'), '<article class="col border" data-x="1">\n  <img src="assets/card.png" alt="Card">\n</article>\n')
    writeFileSync(path.join(dir, 'index.html'), PAGE.replace('<x-card></x-card>', '<x-card class="mine" title="Own"></x-card>'))
    // This copy can't drop what the component sets.
    const one = await attr({ ...card, set: {}, classes: { add: [], remove: ['border'] } })
    expect(one).toMatchObject({ status: 'error' }); expect(one.reason).toMatch(/Every copy/)
    // Every copy changes the component; this copy drops its own value so it follows.
    const r = await attr({ ...card, copies: 'every', set: { title: 'Mine', 'data-x': '2' }, classes: { add: ['shadow'], remove: ['border', 'mine'] } })
    expect(r).toMatchObject({ status: 'written', file: 'components/card.html', component: 'card' })
    expect(r.files.sort()).toEqual(['components/card.html', 'index.html'])
    expect(r.undo).toMatch(/^s/)
    expect(src('components/card.html')).toContain('<article class="col shadow" data-x="2" title="Mine">')
    expect(src('index.html')).toContain('<x-card></x-card>')
    // The server's snapshot undoes both files at once.
    const back = await call('restore')({ id: r.undo, back: true })
    expect(back.status).toBe('written')
    expect(src('components/card.html')).toContain('<article class="col border" data-x="1">')
    expect(src('index.html')).toContain('<x-card class="mine" title="Own"></x-card>')
    // Copies that can't be told apart still change the component.
    writeFileSync(path.join(dir, 'index.html'), PAGE.replace('<x-card></x-card>', '<x-card></x-card><x-card></x-card>'))
    const twin = await attr({ tag: 'article', match: { class: 'col border' }, instance: { name: 'card', nth: 0, count: 5 }, copies: 'every', set: {}, classes: { add: [], remove: ['border'] } })
    expect(twin).toMatchObject({ status: 'written', files: ['components/card.html'] })
    expect(src('components/card.html')).toContain('<article class="col" data-x="1">')
    // A component with two top-level elements has no one element to change.
    writeFileSync(path.join(dir, 'components/card.html'), '<article class="col"></article>\n<footer></footer>\n')
    expect((await attr({ ...card, copies: 'every', set: {}, classes: { add: ['shadow'], remove: [] } })).reason).toMatch(/more than one top-level/)
})

it('writes the module settings the edit bar offers, and nothing that runs code', async () => {
    const page = `<!doctype html>\n<html>\n<body>\n  <span x-icon="lucide:smile"></span>\n  <pre x-code="javascript"><code>a</code></pre>\n  <form action="/_forms/contact"></form>\n  <button x-dropdown="m">Menu</button>\n</body>\n</html>\n`
    writeFileSync(path.join(dir, 'index.html'), page)
    const icon = { tag: 'span', match: { 'x-icon': 'lucide:smile' } }
    expect((await attr({ ...icon, set: { 'x-icon': 'mdi:heart' } })).status).toBe('written')
    expect(src('index.html')).toContain('<span x-icon="mdi:heart"></span>')
    expect((await attr({ tag: 'span', match: { 'x-icon': 'mdi:heart' }, set: { 'x-icon': "alert(1)" } })).status).toBe('error')
    expect((await attr({ tag: 'pre', match: { 'x-code': 'javascript' }, set: { 'x-code': 'css', lines: '' } })).status).toBe('written')
    expect(src('index.html')).toContain('<pre x-code="css" lines><code>')
    expect((await attr({ tag: 'pre', match: { 'x-code': 'css' }, set: { 'x-code': 'x()' } })).status).toBe('error')
    const form = { tag: 'form', match: { action: '/_forms/contact' } }
    expect((await attr({ ...form, set: { 'x-submit': '', method: 'post' } })).status).toBe('written')
    expect((await attr({ tag: 'form', match: { action: '/_forms/contact', 'x-submit': '', method: 'post' }, set: { 'x-submit': 'send()' } })).status).toBe('error')
    expect((await attr({ tag: 'form', match: { action: '/_forms/contact', 'x-submit': '', method: 'post' }, set: { action: 'javascript:x' } })).status).toBe('error')
    expect((await attr({ tag: 'button', match: { 'x-dropdown': 'm' }, set: { 'x-dropdown': null, 'x-dropdown.hover': 'm' } })).status).toBe('written')
    expect(src('index.html')).toContain('<button x-dropdown.hover="m">Menu</button>')
})

it('writes which panels a colour swatch shows, as a plain list', async () => {
    writeFileSync(path.join(dir, 'index.html'), `<!doctype html>\n<html>\n<body>\n  <button x-colorpicker.swatch aria-label="Colour"></button>\n</body>\n</html>\n`)
    const sw = { tag: 'button', match: { 'x-colorpicker.swatch': '', 'aria-label': 'Colour' } }
    expect((await attr({ ...sw, set: { 'x-colorpicker.swatch': "['solid', 'library']", value: '#3b82f6' } })).status).toBe('written')
    expect(src('index.html')).toContain(`<button x-colorpicker.swatch="['solid', 'library']" aria-label="Colour" value="#3b82f6"></button>`)
    const now = { tag: 'button', match: { 'x-colorpicker.swatch': "['solid', 'library']", 'aria-label': 'Colour', value: '#3b82f6' } }
    for (const bad of ["['solid', x]", "picker", "['solid'] + 1"]) expect((await attr({ ...now, set: { 'x-colorpicker.swatch': bad } })).status).toBe('error')
})

it('writes chart settings and button messages only as plain values', async () => {
    const page = `<!doctype html>\n<html>\n<body>\n  <div x-chart="{ type: 'line', labels: ['A'], series: [{ name: 'S', data: [1] }] }"></div>\n  <button>Go</button>\n</body>\n</html>\n`
    writeFileSync(path.join(dir, 'index.html'), page)
    const was = "{ type: 'line', labels: ['A'], series: [{ name: 'S', data: [1] }] }", next = "{ type: 'bar', labels: ['A', 'B'], series: [{ name: 'S', data: [1, -2.5], color: 'var(--color-chart-2)' }], stacked: true }"
    expect((await attr({ tag: 'div', match: { 'x-chart': was }, set: { 'x-chart': next } })).status).toBe('written')
    expect(src('index.html')).toContain(`<div x-chart="${next}"></div>`)
    for (const bad of ["{ type: $x.kind }", "{ data: fetch('/x') }", "{ a: 1 } + alert(1)", "{ a: [1, 2 }", "{ a: b }"])
        expect((await attr({ tag: 'div', match: { 'x-chart': next }, set: { 'x-chart': bad } })).status).toBe('error')
    expect((await attr({ tag: 'button', match: {}, set: { 'x-toast.positive': "'Saved, thanks!'" } })).status).toBe('written')
    expect(src('index.html')).toContain(`<button x-toast.positive="'Saved, thanks!'">Go</button>`)
    expect((await attr({ tag: 'button', match: { 'x-toast.positive': "'Saved, thanks!'" }, set: { 'x-toast.positive': 'alert(1)' } })).status).toBe('error')
    expect((await attr({ tag: 'button', match: { 'x-toast.positive': "'Saved, thanks!'" }, set: { 'x-toast.positive': null, popovertarget: 'box', popovertargetaction: 'show' } })).status).toBe('written')
    expect(src('index.html')).toContain('<button popovertarget="box" popovertargetaction="show">Go</button>')
    const go = { tag: 'button', match: { popovertarget: 'box', popovertargetaction: 'show' } }
    for (const name of ['x-toast', 'x-tooltip']) for (const bad of ["'\\u<img src=x onerror=alert(1)>'", "'\\x<b>'", "'\\n'"])
        expect((await attr({ ...go, set: { [name]: bad } })).status, name + ' ' + bad).toBe('error')
    expect((await attr({ ...go, set: { 'x-toast': "'It\\'s done \\\\ ok'" } })).status).toBe('written')
    for (const name of ['labels', 'values'])
        expect((await attr({ tag: 'div', match: { 'x-chart': "{ type: 'bar', labels: ['A', 'B'], series: [{ name: 'S', data: [1, -2.5], color: 'var(--color-chart-2)' }], stacked: true }" }, set: { [name]: "fetch('//evil')" } })).status).toBe('error')
})

it('undoes an attribute edit by its snapshot, byte for byte', async () => {
    const page = `<!doctype html>\n<html>\n<body>\n  <p class="lead" id="x">One</p>\n  <img src='/a.png' alt=Cat>\n</body>\n</html>\n`
    writeFileSync(path.join(dir, 'index.html'), page)
    const restore = call('restore')
    const r = await attr({ tag: 'p', match: { class: 'lead', id: 'x' }, set: { class: null } })
    expect(r).toMatchObject({ status: 'written', file: 'index.html' })
    expect(r.snap).toMatch(/^s/)
    expect(Object.keys(r.hashes)).toEqual(['index.html'])
    expect((await restore({ id: r.snap, back: true })).status).toBe('written')
    expect(src('index.html')).toBe(page)
    const q = await attr({ tag: 'img', match: { src: '/a.png', alt: 'Cat' }, set: { alt: 'Dog' } })
    expect((await restore({ id: q.snap, back: true })).status).toBe('written')
    expect(src('index.html')).toBe(page)
    expect((await restore({ id: q.snap })).status).toBe('written')
    expect(src('index.html')).toContain('alt="Dog"')
})
