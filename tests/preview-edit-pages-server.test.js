/**
 * Preview editing of pages: /__edit/pages lists the routes x-route names and renames, duplicates,
 * deletes and swaps the home page, each undone by /__edit/restore.
 */
import { it, expect, beforeAll, afterAll, beforeEach } from 'vitest'
import { spawn } from 'node:child_process'
import { mkdtempSync, writeFileSync, readFileSync, rmSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'path'
import { fileURLToPath } from 'url'

const SERVE = path.join(path.dirname(fileURLToPath(import.meta.url)), '../packages/run/serve.mjs')
const PAGE = `<!doctype html>
<html>
<body>
  <nav><a href="/about">About</a> <a href="/about#team">Team</a></nav>
  <section x-route="/"><h1>Home</h1></section>
  <section x-route="about"><h1>About us</h1></section>
  <section x-route="pricing, plans"><h2>Pricing</h2></section>
  <section x-route="blog/*"><h1>Post</h1></section>
  <section x-route="!*"><h1>Not found</h1></section>
  <x-footer></x-footer>
</body>
</html>
`
const FILES = { 'index.html': PAGE, 'components/footer.html': '<footer><a href="/about">About</a></footer>\n' }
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
    dir = mkdtempSync(path.join(tmpdir(), 'mnfst-preview-pages-'))
    writeFileSync(path.join(dir, 'manifest.json'), '{"name":"p","components":["components/footer.html"]}')
    for (const [f, t] of Object.entries(FILES)) { mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); writeFileSync(path.join(dir, f), t) }
    server = await start(['--edit']); port = server.port
    token = (await fetch(`http://localhost:${port}/`).then(r => r.text())).match(/__mnfst_preview_edit__\.js" data-token="([0-9a-f]+)"/)[1]
}, 15000)
afterAll(() => { try { server.proc.kill() } catch { } try { rmSync(dir, { recursive: true, force: true }) } catch { } })
beforeEach(() => { for (const [f, t] of Object.entries(FILES)) writeFileSync(path.join(dir, f), t) })
const src = (f) => readFileSync(path.join(dir, f), 'utf8')
const call = (route) => (body) => fetch(`http://localhost:${port}/__edit/${route}`, {
    method: 'POST', body: JSON.stringify({ page: '/', ...body }),
    headers: { 'Content-Type': 'application/json', Origin: `http://localhost:${port}`, 'X-Manifest-Edit': token }
}).then(async r => r.status === 200 ? r.json() : r.status)
const pages = call('pages'), restore = call('restore')
const list = async () => (await pages({ op: 'list' })).pages
const find = async (route) => (await list()).find(p => p.route === route)
const ref = (p) => ({ route: p.route, refs: p.refs })

it('lists pages alphabetically, home first, with their titles and whether anything links to them', async () => {
    const all = await list()
    expect(all.map(p => p.route)).toEqual(['/', '/about', '/blog/*', '/plans', '/pricing'])
    expect(all.find(p => p.route === '/about')).toMatchObject({ title: 'About us', linked: true })
    expect(all.find(p => p.route === '/about').refs[0].line).toBe(6)
    expect(all.find(p => p.route === '/pricing')).toMatchObject({ title: 'Pricing', linked: false })
    expect(all.find(p => p.route === '/blog/*').pattern).toBe(true)
})

it('renames a page and its links, and undoes it', async () => {
    const r = await pages({ op: 'rename', ...ref(await find('/about')), to: '/company/', links: true })
    expect(r).toMatchObject({ status: 'written', route: '/company', links: 3 })
    expect(src('index.html')).toContain('<section x-route="company">')
    expect(src('index.html')).toContain('<a href="/company">About</a> <a href="/company#team">Team</a>')
    expect(src('components/footer.html')).toContain('href="/company"')
    expect((await restore({ id: r.undo, back: true })).status).toBe('written')
    expect(src('index.html')).toBe(PAGE)
    expect(src('components/footer.html')).toBe(FILES['components/footer.html'])
})

it('refuses addresses that are taken or malformed, and stale lists', async () => {
    const about = ref(await find('/about'))
    expect((await pages({ op: 'rename', ...about, to: 'pricing' })).reason).toMatch(/already uses \/pricing/)
    expect((await pages({ op: 'rename', ...about, to: 'a b"<' })).reason).toMatch(/letters, numbers/)
    expect((await pages({ op: 'rename', route: '/about', refs: [{ ...about.refs[0], value: 'nope' }], to: 'x' })).reason).toMatch(/changed in its file/)
    expect((await pages({ op: 'rename', route: '/about', refs: [{ ...about.refs[0], file: '../etc/passwd' }], to: 'x' })).status).toBe('error')
    expect(src('index.html')).toBe(PAGE)
})

it('renames one of several routes on an element, duplicates and deletes pages', async () => {
    let r = await pages({ op: 'rename', ...ref(await find('/plans')), to: 'plans-2026' })
    expect(src('index.html')).toContain('x-route="pricing, plans-2026"')
    writeFileSync(path.join(dir, 'index.html'), PAGE)
    r = await pages({ op: 'duplicate', ...ref(await find('/about')), to: 'about-copy' })
    expect(r.route).toBe('/about-copy')
    expect(src('index.html')).toContain('<section x-route="about"><h1>About us</h1></section>\n  <section x-route="about-copy"><h1>About us</h1></section>')
    writeFileSync(path.join(dir, 'index.html'), PAGE)
    await pages({ op: 'delete', ...ref(await find('/plans')) })
    expect(src('index.html')).toContain('<section x-route="pricing"><h2>Pricing</h2></section>')
    await pages({ op: 'delete', ...ref(await find('/about')) })
    expect(src('index.html')).not.toContain('About us')
})

it('makes a page the home page, giving the old one a new address', async () => {
    expect((await pages({ op: 'home', ...ref(await find('/about')) })).reason).toMatch(/new address/)
    const r = await pages({ op: 'home', ...ref(await find('/about')), away: 'welcome' })
    expect(r.status).toBe('written')
    expect(src('index.html')).toContain('<section x-route="/welcome"><h1>Home</h1></section>\n  <section x-route="/"><h1>About us</h1></section>')
    expect((await restore({ id: r.undo, back: true })).status).toBe('written')
    expect(src('index.html')).toBe(PAGE)
})

it('swaps home with a page written before it in the same file', async () => {
    writeFileSync(path.join(dir, 'index.html'), PAGE.replace('  <section x-route="/"><h1>Home</h1></section>\n', '').replace('<x-footer>', '<section x-route="/"><h1>Home</h1></section>\n  <x-footer>'))
    await pages({ op: 'home', ...ref(await find('/about')), away: 'start' })
    expect(src('index.html')).toContain('<section x-route="/"><h1>About us</h1></section>')
    expect(src('index.html')).toContain('<section x-route="/start"><h1>Home</h1></section>')
})

it('keeps address prefixes, leaves other pages\' links alone and never leaves a page on every route', async () => {
    writeFileSync(path.join(dir, 'index.html'), PAGE.replace('x-route="about"', 'x-route="/about, !about/x"').replace('<a href="/about#team">', '<a href="/about/team">').replace('x-route="pricing, plans"', 'x-route="=pricing, plans"'))
    let r = await pages({ op: 'rename', ...ref(await find('/about')), to: 'company', links: true })
    expect(r.links).toBe(2)
    expect(src('index.html')).toContain('x-route="/company, !about/x"')
    expect(src('index.html')).toContain('<a href="/company">About</a> <a href="/about/team">')
    expect((await pages({ op: 'rename', ...ref(await find('/pricing')), to: 'COMPANY' })).reason).toMatch(/already uses/)
    r = await pages({ op: 'duplicate', ...ref(await find('/pricing')), to: 'cost' })
    expect(src('index.html')).toContain('<section x-route="=cost">')
    await pages({ op: 'delete', ...ref(await find('/company')) })
    expect(src('index.html')).not.toContain('About us')
    expect(src('index.html')).not.toContain('!about/x')
})

it('changes an element that lists a page twice in one edit', async () => {
    writeFileSync(path.join(dir, 'index.html'), PAGE.replace('<section x-route="about">', '<section x-route="about,=about">'))
    let r = await pages({ op: 'rename', ...ref(await find('/about')), to: 'info' })
    expect(r.status).toBe('written')
    expect(src('index.html')).toContain('<section x-route="info,=info">')
    expect((await restore({ id: r.undo, back: true })).status).toBe('written')
    r = await pages({ op: 'delete', ...ref(await find('/about')) })
    expect(src('index.html')).not.toContain('About us')
})

it('treats every element on a route as one page, including a component that holds it', async () => {
    writeFileSync(path.join(dir, 'components/about.html'), '<div>About body</div>\n')
    writeFileSync(path.join(dir, 'manifest.json'), '{"name":"p","components":["components/footer.html","components/about.html"]}')
    writeFileSync(path.join(dir, 'index.html'), PAGE.replace('<section x-route="about"><h1>About us</h1></section>', '<h1 x-route="about">About us</h1>\n  <x-about x-route="/about"></x-about>'))
    const about = await find('/about')
    expect(about.refs.length).toBe(2)
    expect(about.refs[1].component).toBe('components/about.html')
    let r = await pages({ op: 'rename', ...ref(about), to: 'team' })
    expect(src('index.html')).toContain('<h1 x-route="team">About us</h1>\n  <x-about x-route="/team"></x-about>')
    expect((await restore({ id: r.undo, back: true })).status).toBe('written')
    r = await pages({ op: 'home', ...ref(await find('/about')), away: 'start' })
    expect(src('index.html')).toContain('<section x-route="/start"><h1>Home</h1></section>')
    expect(src('index.html')).toContain('<h1 x-route="/">About us</h1>\n  <x-about x-route="/"></x-about>')
    expect((await restore({ id: r.undo, back: true })).status).toBe('written')
    await pages({ op: 'delete', ...ref(await find('/about')) })
    expect(src('index.html')).not.toContain('About us')
    expect(src('index.html')).not.toContain('x-about')
    writeFileSync(path.join(dir, 'manifest.json'), '{"name":"p","components":["components/footer.html"]}')
})

it('renames bound, scripted, trailing-slash, and data-file links with the page', async () => {
    writeFileSync(path.join(dir, 'index.html'), PAGE.replace('</nav>', '<a href="/about/">A</a> <a :href="\'/about\'">B</a> <button @click="$router.push(\'/about\')">C</button> <a href="/about/team">D</a></nav>'))
    mkdirSync(path.join(dir, 'data'), { recursive: true })
    writeFileSync(path.join(dir, 'data/nav.json'), '[{"url":"/about"},{"url":"/about-us"}]\n')
    writeFileSync(path.join(dir, 'data/nav.yaml'), 'links:\n  - url: /about\n  - /about\n  - url: /about/team\n')
    const r = await pages({ op: 'rename', ...ref(await find('/about')), to: 'company', links: true })
    expect(r).toMatchObject({ status: 'written', links: 9 })
    expect(src('index.html')).toContain('<a href="/company/">A</a> <a :href="\'/company\'">B</a> <button @click="$router.push(\'/company\')">C</button> <a href="/about/team">D</a>')
    expect(src('data/nav.json')).toBe('[{"url":"/company"},{"url":"/about-us"}]\n')
    expect(src('data/nav.yaml')).toBe('links:\n  - url: /company\n  - /company\n  - url: /about/team\n')
    expect((await restore({ id: r.undo, back: true })).status).toBe('written')
    expect(src('data/nav.json')).toContain('"/about"')
    rmSync(path.join(dir, 'data'), { recursive: true, force: true })
})

it('tidies spaces in a typed address into dashes', async () => {
    const r = await pages({ op: 'rename', ...ref(await find('/about')), to: 'Team  page' })
    expect(r).toMatchObject({ status: 'written', route: '/team-page' })
    expect(src('index.html')).toContain('x-route="team-page"')
})

it('gives a duplicated page its own ids', async () => {
    writeFileSync(path.join(dir, 'index.html'), PAGE.replace('<h1>About us</h1>', '<button popovertarget="menu-1">Open</button><div popover id="menu-1">Menu</div>'))
    const r = await pages({ op: 'duplicate', ...ref(await find('/about')), to: 'about-copy' })
    expect(r.status).toBe('written')
    const m = src('index.html').match(/x-route="about-copy"><button popovertarget="(menu-1-[0-9a-f]{4})">Open<\/button><div popover id="(menu-1-[0-9a-f]{4})">/)
    expect(m && m[1]).toBe(m && m[2])
    expect(src('index.html').match(/id="menu-1"/g)).toHaveLength(1)
})
