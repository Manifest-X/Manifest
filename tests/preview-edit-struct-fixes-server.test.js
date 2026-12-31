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

it('moves and deletes an element with the title comment above it, and leaves a group\'s comment', async () => {
    const html = page('  <!-- Hero -->\n  <section id="hero"><h1>Hero</h1></section>\n\n  <!-- Pricing -->\n  <section id="pricing"><h2>Pricing</h2></section>\n\n  <!-- Links -->\n  <a href="/a">A</a>\n  <a href="/b">B</a>')
    put({ 'index.html': html })
    const pricing = { tag: 'section', match: { id: 'pricing' }, before: ['Pricing'] }, hero = { tag: 'section', match: { id: 'hero' }, before: ['Hero'] }
    let r = await structure({ op: 'up', ...pricing })
    expect(r.status).toBe('written')
    expect(src('index.html')).toContain('  <!-- Pricing -->\n  <section id="pricing"><h2>Pricing</h2></section>\n\n  <!-- Hero -->\n  <section id="hero"><h1>Hero</h1></section>\n\n  <!-- Links -->')
    await restore({ id: r.undo, back: true })
    r = await structure({ op: 'move', ...hero, where: 'after', target: { page: '/', ...pricing } })
    expect(r.status).toBe('written')
    expect(src('index.html')).toContain('<body>\n\n  <!-- Pricing -->\n  <section id="pricing"><h2>Pricing</h2></section>\n  <!-- Hero -->\n  <section id="hero"><h1>Hero</h1></section>\n\n  <!-- Links -->')
    await restore({ id: r.undo, back: true })
    r = await structure({ op: 'delete', ...pricing })
    expect(src('index.html')).toBe(html.replace('  <!-- Pricing -->\n  <section id="pricing"><h2>Pricing</h2></section>\n', ''))
    await restore({ id: r.undo, back: true })
    r = await structure({ op: 'down', tag: 'a', match: { href: '/a' }, before: ['A'] })
    expect(src('index.html')).toContain('  <!-- Links -->\n  <a href="/b">B</a>\n  <a href="/a">A</a>')
})


it('moves an element above its target\'s title comment, and deletes only the one comment line above', async () => {
    const html = page('  <!-- Pricing -->\n  <section id="pricing"><h2>Pricing</h2></section>\n\n  <!-- prettier-ignore -->\n  <!-- Footer -->\n  <footer id="f"><p>Foot</p></footer>')
    put({ 'index.html': html })
    const pricing = { tag: 'section', match: { id: 'pricing' }, before: ['Pricing'] }, footer = { tag: 'footer', match: { id: 'f' }, before: ['Foot'] }
    let r = await structure({ op: 'move', ...footer, where: 'before', target: { page: '/', ...pricing } })
    expect(r.status).toBe('written')
    expect(src('index.html')).toContain('<body>\n  <!-- Footer -->\n  <footer id="f"><p>Foot</p></footer>\n  <!-- Pricing -->\n  <section id="pricing"><h2>Pricing</h2></section>\n\n  <!-- prettier-ignore -->\n')
    await restore({ id: r.undo, back: true })
    expect(src('index.html')).toBe(html)
    r = await structure({ op: 'delete', ...footer })
    expect(src('index.html')).toBe(html.replace('  <!-- Footer -->\n  <footer id="f"><p>Foot</p></footer>\n', ''))
})
it('keeps the title of the element above when another lands under it', async () => {
    const html = page('  <!-- Hero -->\n  <section id="hero"><h1>Hero</h1></section>\n  <!-- Pricing -->\n  <section id="pricing"><h2>Pricing</h2></section>\n\n  <aside id="cta"><p>Call</p></aside>')
    put({ 'index.html': html })
    const hero = { tag: 'section', match: { id: 'hero' }, before: ['Hero'] }, pricing = { tag: 'section', match: { id: 'pricing' }, before: ['Pricing'] }, cta = { tag: 'aside', match: { id: 'cta' }, before: ['Call'] }
    expect((await structure({ op: 'move', ...hero, where: 'before', target: { page: '/', ...pricing } })).status).toBe('noop')
    expect((await structure({ op: 'move', ...cta, where: 'before', target: { page: '/', ...pricing } })).status).toBe('written')
    expect(src('index.html')).toContain('  <!-- Hero -->\n  <section id="hero"><h1>Hero</h1></section>\n\n  <aside id="cta"><p>Call</p></aside>\n  <!-- Pricing -->\n  <section id="pricing">')
    expect((await structure({ op: 'delete', ...hero })).status).toBe('written')
    expect(src('index.html')).not.toContain('Hero')
})
it('keeps a file\'s CRLF line endings in what it adds', async () => {
    put({ 'index.html': page('  <section>\n    <p class="lead">One</p>\n  </section>').replace(/\n/g, '\r\n') })
    expect((await structure({ op: 'duplicate', tag: 'p', match: { class: 'lead' }, before: ['One'] })).status).toBe('written')
    expect(src('index.html')).toContain('<p class="lead">One</p>\r\n    <p class="lead">One</p>\r\n  </section>')
    expect((await structure({ op: 'insert', where: 'inside', element: 'h2', tag: 'section', match: {}, before: ['One', 'One'] })).status).toBe('written')
    expect(src('index.html')).not.toMatch(/[^\r]\n/)
})

it('refuses an upload folder behind a link out of the project before making anything there', async () => {
    const out = mkdtempSync(path.join(tmpdir(), 'mnfst-preview-outside-'))
    try {
        symlinkSync(out, path.join(dir, 'link'))
        const r = await fetch(`http://localhost:${port}/__edit/upload`, { method: 'POST', body: Buffer.from([1, 2]), headers: { Origin: `http://localhost:${port}`, 'X-Manifest-Edit': token, 'X-File-Name': 'a.png', 'X-Folder': encodeURIComponent('link/made/deep') } }).then(r => r.json())
        expect(r.status).toBe('error')
        expect(existsSync(path.join(out, 'made'))).toBe(false)
    } finally { rmSync(path.join(dir, 'link'), { force: true }); rmSync(out, { recursive: true, force: true }) }
})

const LINKED = '<!doctype html>\n<html><head><link rel="stylesheet" href="/manifest.theme.css"></head><body><p>Hi</p></body></html>\n'

it('refuses a theme value with a stray backslash, and writes a dark value to every dark block', async () => {
    const css = ':root {\n    --color-brand: blue;\n    --color-accent: red;\n}\n\n@media (min-width: 900px) {\n    :root {\n        --color-brand: green;\n    }\n}\n\n@media (prefers-color-scheme: dark) {\n    :root {\n        --color-brand: #111;\n    }\n}\n\n.dark {\n    --color-brand: #eee;\n}\n'
    put({ 'index.html': LINKED, 'manifest.theme.css': css })
    const theme = call('theme')
    expect((await theme({ op: 'set', name: '--color-brand', scope: 'light', value: 'blue\\' })).status).toBe('error')
    expect(src('manifest.theme.css')).toBe(css)
    expect((await theme({})).vars.find(v => v.name === '--color-brand')).toMatchObject({ light: 'blue' })
    expect(await theme({ op: 'set', name: '--color-brand', scope: 'dark', value: '#abc' })).toMatchObject({ status: 'written', from: '#111' })
    expect(src('manifest.theme.css')).toBe(css.replace('#111', '#abc').replace('#eee', '#abc'))
    expect((await theme({ op: 'set', name: '--color-brand', scope: 'light', value: 'navy' })).status).toBe('written')
    expect(src('manifest.theme.css')).toContain(':root {\n    --color-brand: navy;')
    expect(src('manifest.theme.css')).toContain('--color-brand: green;')
})

it('takes back the hookup a copy\'s edit added to the component when that edit is undone, and redoes it', async () => {
    const CARD = '<article class="p-4">\n  <h3>Title</h3>\n</article>\n', PAGE = page('  <x-card></x-card>\n  <x-card></x-card>')
    put({ 'manifest.json': '{"name":"p","components":["components/card.html"]}', 'index.html': PAGE, 'components/card.html': CARD })
    const copy = call('copy'), second = { instance: { name: 'card', nth: 1, count: 2 } }
    const r = await copy({ ...second, op: 'set', kind: 'text', tag: 'h3', tnth: 0, tcount: 1, value: 'Second' })
    expect(r).toMatchObject({ status: 'written', prop: 'heading', from: null })
    expect(src('components/card.html')).toContain(`<h3 x-text="$modify('heading')">Title</h3>`)
    expect((await copy({ ...second, op: 'prop', prop: 'heading', value: null })).status).toBe('written')
    expect(src('components/card.html')).toBe(CARD)
    expect(src('index.html')).toBe(PAGE)
    expect((await copy({ ...second, op: 'prop', prop: 'heading', value: 'Second' })).status).toBe('written')
    expect(src('components/card.html')).toContain(`<h3 x-text="$modify('heading')">Title</h3>`)
    expect(src('index.html')).toContain('<x-card heading="Second"></x-card>')
    // Another copy still using it keeps the hookup.
    await copy({ instance: { name: 'card', nth: 0, count: 2 }, op: 'set', kind: 'text', tag: 'h3', tnth: 0, tcount: 1, value: 'First' })
    expect((await copy({ ...second, op: 'prop', prop: 'heading', value: null })).status).toBe('written')
    expect(src('components/card.html')).toContain(`x-text="$modify('heading')"`)
})

it('keeps a theme\'s own italic faces when the same font is added from Google Fonts', async () => {
    const at = mkdtempSync(path.join(tmpdir(), 'mnfst-preview-fonts-')), mock = path.join(at, 'mock.mjs'), proj = path.join(at, 'p')
    const italic = '@font-face {\n    font-family: \'Inter\';\n    src: url(\'/assets/fonts/inter-italic.woff2\') format(\'woff2\');\n    font-style: italic;\n}'
    const upright = '@font-face {\n    font-family: \'Inter\';\n    src: url(\'/assets/fonts/old.woff2\') format(\'woff2\');\n    font-weight: 400;\n}'
    mkdirSync(path.join(proj, 'assets/fonts'), { recursive: true }); mkdirSync(path.join(at, 'tmp'))
    writeFileSync(mock, `globalThis.fetch = async (u) => { u = String(u); const ok = (b) => new Response(b, { status: 200 });
  if (u.includes('/metadata/fonts')) return ok(")]}'\\n" + JSON.stringify({ familyMetadataList: [{ family: 'Inter', category: 'Sans Serif', popularity: 1, fonts: { 400: {} } }] }));
  if (u.includes('googleapis.com/css2')) return ok("/* latin */\\n@font-face {\\n  font-family: 'Inter';\\n  font-style: normal;\\n  font-weight: 400;\\n  src: url(https://fonts.gstatic.com/s/inter/v1/a.woff2) format('woff2');\\n}\\n");
  if (u.includes('fonts.gstatic.com')) return ok(new Uint8Array([1, 2, 3]));
  return new Response('', { status: 404 }); };\n`)
    writeFileSync(path.join(proj, 'manifest.json'), '{"name":"p"}'); writeFileSync(path.join(proj, 'index.html'), LINKED)
    writeFileSync(path.join(proj, 'manifest.theme.css'), ':root {\n    --font-sans: Inter, sans-serif;\n}\n\n' + upright + '\n\n' + italic + '\n')
    const proc = spawn(process.execPath, ['--import', mock, SERVE, proj, '--no-open', '--no-idle-shutdown', '--port', String(49000 + Math.floor(Math.random() * 900)), '--edit'], { stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, TMPDIR: path.join(at, 'tmp'), MANIFEST_TELEMETRY: '0', DO_NOT_TRACK: '1' } })
    try {
        const at2 = await new Promise((resolve, reject) => { let out = ''; const t = setTimeout(() => reject(new Error(out)), 10000); const scan = c => { out += c; const m = out.match(/running at http:\/\/localhost:(\d+)/); if (m) { clearTimeout(t); resolve(+m[1]) } }; proc.stdout.on('data', scan); proc.stderr.on('data', scan) })
        const origin = `http://localhost:${at2}`, tok = (await fetch(`${origin}/`).then(r => r.text())).match(/data-token="([0-9a-f]+)"/)[1]
        const r = await fetch(`${origin}/__edit/font`, { method: 'POST', headers: { Origin: origin, 'X-Manifest-Edit': tok, 'Content-Type': 'application/json' }, body: JSON.stringify({ family: 'Inter' }) }).then(r => r.json())
        expect(r).toMatchObject({ status: 'written', family: 'Inter' })
        const css = readFileSync(path.join(proj, 'manifest.theme.css'), 'utf8')
        expect(css).toContain(italic)
        expect(css).not.toContain('old.woff2')
        expect(css).toContain('inter.woff2')
    } finally { proc.kill(); rmSync(at, { recursive: true, force: true }) }
}, 20000)

it('says why an element with an event handler can\'t be swapped, in plain words', async () => {
    const html = page('  <hr class="my-4" @click="open = true">')
    put({ 'index.html': html })
    const r = await structure({ op: 'outer', tag: 'hr', match: { class: 'my-4', '@click': 'open = true' }, before: [], markup: '<hr class="my-4" @click="open = true">' })
    expect(r.status).toBe('error')
    expect(r.reason).toMatch(/comes from data or a script/)
    expect(src('index.html')).toBe(html)
})
