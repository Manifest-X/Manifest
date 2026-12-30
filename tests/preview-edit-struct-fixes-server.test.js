/**
 * Preview editing, structure and value writes: ids on copies, page links on rename, data reorder,
 * whole-value search, and telling look-alike sections apart.
 */
import { it, expect, beforeAll, afterAll, beforeEach } from 'vitest'
import { spawn } from 'node:child_process'
import { mkdtempSync, writeFileSync, readFileSync, rmSync, mkdirSync, cpSync, existsSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'path'
import { fileURLToPath } from 'url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const SERVE = path.join(HERE, '../packages/run/serve.mjs'), PLAYGROUND = path.join(HERE, 'fixtures/preview-edit-playground')
const page = (body) => `<!doctype html>\n<html>\n<body>\n${body}\n</body>\n</html>\n`
let dir, port, token, server

const start = (args) => new Promise((resolve, reject) => {
    const ask = 49000 + Math.floor(Math.random() * 900)
    const proc = spawn(process.execPath, [SERVE, dir, '--no-open', '--no-idle-shutdown', '--port', String(ask), ...args], { stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, MANIFEST_TELEMETRY: '0', DO_NOT_TRACK: '1' } })
    let out = ''
    const t = setTimeout(() => reject(new Error('server did not start: ' + out)), 10000)
    const scan = c => { out += c; const m = out.match(/running at http:\/\/localhost:(\d+)/); if (m) { clearTimeout(t); resolve({ proc, port: +m[1] }) } }
    proc.stdout.on('data', scan); proc.stderr.on('data', scan)
})
const put = (files) => { for (const [f, t] of Object.entries(files)) { mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); writeFileSync(path.join(dir, f), t) } }
beforeAll(async () => {
    dir = mkdtempSync(path.join(tmpdir(), 'mnfst-preview-struct-fixes-'))
    put({ 'manifest.json': '{"name":"p"}', 'index.html': page('  <p>Hi</p>') })
    server = await start(['--edit']); port = server.port
    token = (await fetch(`http://localhost:${port}/`).then(r => r.text())).match(/__mnfst_preview_edit__\.js" data-token="([0-9a-f]+)"/)[1]
}, 15000)
afterAll(() => { try { server.proc.kill() } catch { } try { rmSync(dir, { recursive: true, force: true }) } catch { } })
beforeEach(() => {
    for (const f of ['data', 'components', 'content', 'assets', 'manifest.theme.css']) rmSync(path.join(dir, f), { recursive: true, force: true })
    put({ 'manifest.json': '{"name":"p"}' })
})

const src = (f) => readFileSync(path.join(dir, f), 'utf8')
const call = (route) => (body, headers = {}) => fetch(`http://localhost:${port}/__edit/${route}`, {
    method: 'POST', body: JSON.stringify({ page: '/', ...body }),
    headers: { 'Content-Type': 'application/json', Origin: `http://localhost:${port}`, 'X-Manifest-Edit': token, ...headers }
}).then(async r => r.status === 200 ? r.json() : r.status)
const structure = call('structure'), restore = call('restore'), attr = call('attr'), pages = call('pages')
const find = async (route) => (await pages({ op: 'list' })).pages.find(p => p.route === route)
const ref = (p) => ({ route: p.route, refs: p.refs })

it('gives a copy new ids without touching other attributes that hold the same word', async () => {
    put({ 'index.html': page('  <label class="f" for="email">Email <input id="email" type="email" name="email" placeholder="email" aria-describedby="hint email"></label>') })
    let r = await structure({ op: 'duplicate', tag: 'label', match: { class: 'f', for: 'email' }, before: ['Email'] })
    expect(r.status).toBe('written')
    expect(src('index.html')).toMatch(/\n  <label class="f" for="(email-[0-9a-f]{4})">Email <input id="\1" type="email" name="email" placeholder="email" aria-describedby="hint \1"><\/label>\n<\/body>/)
    put({ 'index.html': page('  <section id="hero" class="hero dark" @click="hero = true"><a href="#hero">Top</a><div id=\'m1\'>M</div><button x-dropdown.hover="m1">Go</button></section>') })
    r = await structure({ op: 'duplicate', tag: 'section', match: { id: 'hero', class: 'hero dark', '@click': 'hero = true' }, before: ['Top', 'M', 'Go'] })
    expect(r.status).toBe('written')
    expect(src('index.html')).toMatch(/\n  <section id="(hero-[0-9a-f]{4})" class="hero dark" @click="hero = true"><a href="#\1">Top<\/a><div id='(m1-[0-9a-f]{4})'>M<\/div><button x-dropdown.hover="\2">Go<\/button><\/section>\n<\/body>/)
})

const SITE = page('  <nav><a href="/about">About</a> <a href="/about/">A</a> <a :href="\'/about\'">B</a> <button @click="$router.push(\'/about\')">C</button> <a href="/about/team">D</a></nav>\n  <section x-route="/"><h1>Home</h1></section>\n  <section x-route="about"><button popovertarget="menu-1">Open</button><div popover id="menu-1">Menu</div></section>')

it('renames bound, scripted, trailing-slash, and data-file links with the page', async () => {
    put({ 'index.html': SITE, 'data/nav.json': '[{"url":"/about"},{"url":"/about-us"}]\n', 'data/nav.yaml': 'links:\n  - url: /about\n  - /about\n  - url: /about/team\n' })
    const r = await pages({ op: 'rename', ...ref(await find('/about')), to: 'company', links: true })
    expect(r).toMatchObject({ status: 'written', links: 7 })
    expect(src('index.html')).toContain('<a href="/company">About</a> <a href="/company/">A</a> <a :href="\'/company\'">B</a> <button @click="$router.push(\'/company\')">C</button> <a href="/about/team">D</a>')
    expect(src('data/nav.json')).toBe('[{"url":"/company"},{"url":"/about-us"}]\n')
    expect(src('data/nav.yaml')).toBe('links:\n  - url: /company\n  - /company\n  - url: /about/team\n')
    expect((await restore({ id: r.undo, back: true })).status).toBe('written')
    expect(src('index.html')).toBe(SITE)
    expect(src('data/nav.json')).toContain('"/about"')
})

it('tidies spaces in a typed address into dashes', async () => {
    put({ 'index.html': SITE })
    expect(await pages({ op: 'rename', ...ref(await find('/about')), to: 'Team  page' })).toMatchObject({ status: 'written', route: '/team-page' })
    expect(src('index.html')).toContain('x-route="team-page"')
})

it('gives a duplicated page its own ids', async () => {
    put({ 'index.html': SITE })
    expect((await pages({ op: 'duplicate', ...ref(await find('/about')), to: 'about-copy' })).status).toBe('written')
    const m = src('index.html').match(/x-route="about-copy"><button popovertarget="(menu-1-[0-9a-f]{4})">Open<\/button><div popover id="(menu-1-[0-9a-f]{4})">/)
    expect(m && m[1]).toBe(m && m[2])
    expect(src('index.html').match(/id="menu-1"/g)).toHaveLength(1)
})

const reorder = (source, order) => fetch(`http://localhost:${port}/__edit/save`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Origin: `http://localhost:${port}` }, body: JSON.stringify([{ kind: 'data', source, order }])
}).then(r => r.json()).then(r => (r.results || r)[0])

it('reorders data by whole records, and refuses when ids are missing or shared', async () => {
    const dup = 'id,name\n1,Mug\n1,Mug copy\n2,Cup\n', json = '[{"id":1,"n":"a"},{"id":1,"n":"dup"},{"n":"noid"}]\n'
    put({ 'manifest.json': '{"name":"p","data":{"dup":"/data/dup.csv","items":"/data/items.json","notes":"/data/notes.csv"}}', 'data/dup.csv': dup, 'data/items.json': json,
        'data/notes.csv': 'id,note,tag\r\n1,"two\nlines, here",a\r\n2,plain,b\r\n3,"say ""hi""",c\r\n' })
    let r = await reorder('dup', ['2', '1'])
    expect(r.status).toBe('error'); expect(r.reason).toMatch(/its own id/)
    expect(src('data/dup.csv')).toBe(dup)
    r = await reorder('items', ['1', 'undefined'])
    expect(r.status).toBe('error')
    expect(src('data/items.json')).toBe(json)
    expect((await reorder('notes', ['3', '1'])).status).toBe('written')
    expect(src('data/notes.csv')).toBe('id,note,tag\r\n3,"say ""hi""",c\r\n1,"two\nlines, here",a\r\n2,plain,b\r\n')
})

it('changes a value from data only where it is a whole value', async () => {
    const html = page('  <span :title="badge">Tag</span>\n  <p>Annual renewal applies.</p>')
    put({ 'index.html': html, 'data/site.yaml': 'note: renewed yearly\n' })
    const badge = { tag: 'span', match: { ':title': 'badge', title: 'new' }, before: ['Tag'], set: { title: 'fresh' } }
    expect((await attr(badge)).status).toBe('error')
    expect(src('index.html')).toBe(html)
    put({ 'data/site.yaml': 'note: renewed yearly\nbadge: new\n' })
    expect(await attr(badge)).toMatchObject({ status: 'written', file: 'data/site.yaml' })
    expect(src('data/site.yaml')).toBe('note: renewed yearly\nbadge: fresh\n')
    expect(src('index.html')).toBe(html)
})

it('tells sections with the same classes apart by the words they write, even when logic fills the rest', async () => {
    cpSync(PLAYGROUND, dir, { recursive: true })
    const home = { tag: 'section', match: { 'x-route': '/', class: 'col gap-3' }, nth: 0, count: 1 }, before = src('index.html')
    const yaml = { ...home, before: ['\n    ', 'Source: data/site.yaml', '\n    ', 'Edit anything, publish anywhere', '\n  '] }
    let r = await structure({ op: 'delete', ...yaml })
    expect(r.status).toBe('written')
    expect(src('index.html')).not.toContain('Source: data/site.yaml')
    expect(src('index.html')).toContain('Source: data/strings.csv')
    expect((await restore({ id: r.undo, back: true })).status).toBe('written')
    r = await structure({ op: 'down', ...home, before: ['Source: content/about.md', 'About', 'Words from markdown.'] })
    expect(r.status).toBe('written')
    expect(src('index.html').indexOf('Source: content/about.md')).toBeGreaterThan(src('index.html').indexOf('Source: data/team.json'))
    expect((await restore({ id: r.undo, back: true })).status).toBe('written')
    r = await structure({ op: 'delete', ...home, before: ['Source: data/strings.csv (switch language, then edit)', 'English', 'Français', 'Bienvenue', 'Intro'] })
    expect(r.status).toBe('written')
    expect(src('index.html')).not.toContain('Source: data/strings.csv')
    expect((await restore({ id: r.undo, back: true })).status).toBe('written')
    expect(src('index.html')).toBe(before)
    // Words that fit none or several still can't be told apart.
    expect((await structure({ op: 'delete', ...home, before: ['Something else entirely'] })).status).toBe('error')
    expect(src('index.html')).toBe(before)
})
