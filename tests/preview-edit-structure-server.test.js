/**
 * Preview editing of structure: /__edit/structure duplicates, deletes, moves, copies, cuts and
 * pastes elements, makes and detaches components; /__edit/restore undoes and redoes them.
 * /__edit/attr also adds and removes classes.
 */
import { it, expect, beforeAll, afterAll, beforeEach } from 'vitest'
import { spawn } from 'node:child_process'
import { mkdtempSync, writeFileSync, readFileSync, rmSync, mkdirSync, existsSync, unlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'path'
import { fileURLToPath } from 'url'

const SERVE = path.join(path.dirname(fileURLToPath(import.meta.url)), '../packages/run/serve.mjs')
const PAGE = `<!doctype html>
<html>
<body>
  <section class="hero p-4">
    <h1>Title</h1>
    <p class="lead">One</p>
    <p class="lead">Two</p>
  </section>
  <ul>
    <template x-for="i in items"><li class="item" x-text="i"></li></template>
  </ul>
  <x-card></x-card>
  <x-card></x-card>
  <x-badge tone="brand"></x-badge>
</body>
</html>
`
const FILES = {
    'index.html': PAGE,
    'components/card.html': '<article class="card">\n  <h2>Card</h2>\n</article>\n',
    'components/badge.html': '<span x-text="$modify(\'tone\')"></span>\n'
}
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
    dir = mkdtempSync(path.join(tmpdir(), 'mnfst-preview-structure-'))
    writeFileSync(path.join(dir, 'manifest.json'), '{"name":"p","components":["components/card.html","components/badge.html"]}')
    for (const [f, t] of Object.entries(FILES)) { mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); writeFileSync(path.join(dir, f), t) }
    server = await start(['--edit']); port = server.port
    token = (await fetch(`http://localhost:${port}/`).then(r => r.text())).match(/__mnfst_preview_edit__\.js" data-token="([0-9a-f]+)"/)[1]
}, 15000)
afterAll(() => { try { server.proc.kill() } catch { } try { rmSync(dir, { recursive: true, force: true }) } catch { } })
beforeEach(() => {
    for (const [f, t] of Object.entries(FILES)) { mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); writeFileSync(path.join(dir, f), t) }
    for (const f of ['components/hero-block.html']) if (existsSync(path.join(dir, f))) unlinkSync(path.join(dir, f))
})

const src = (f) => readFileSync(path.join(dir, f), 'utf8')
const call = (route) => (body, headers = {}) => fetch(`http://localhost:${port}/__edit/${route}`, {
    method: 'POST', body: JSON.stringify({ page: '/', ...body }),
    headers: { 'Content-Type': 'application/json', Origin: `http://localhost:${port}`, 'X-Manifest-Edit': token, ...headers }
}).then(async r => r.status === 200 ? r.json() : r.status)
const structure = call('structure'), restore = call('restore'), attr = call('attr')
const second = { tag: 'p', match: { class: 'lead' }, before: ['Two'], nth: 1, count: 2 }
const hero = { tag: 'section', match: { class: 'hero p-4' }, before: ['Title', 'One', 'Two'] }

it('duplicates, deletes and moves, and undoes and redoes each', async () => {
    let r = await structure({ op: 'duplicate', ...second })
    expect(r.status).toBe('written')
    expect(src('index.html')).toContain('<p class="lead">Two</p>\n    <p class="lead">Two</p>\n  </section>')
    expect((await restore({ id: r.undo, back: true })).status).toBe('written')
    expect(src('index.html')).toBe(PAGE)
    expect((await restore({ id: r.undo, back: false })).status).toBe('written')
    expect(src('index.html')).toContain('<p class="lead">Two</p>\n    <p class="lead">Two</p>')
    writeFileSync(path.join(dir, 'index.html'), PAGE)

    r = await structure({ op: 'delete', ...second })
    expect(r.status).toBe('written')
    expect(src('index.html')).toContain('<p class="lead">One</p>\n  </section>')

    writeFileSync(path.join(dir, 'index.html'), PAGE)
    r = await structure({ op: 'up', ...second })
    expect(src('index.html')).toContain('<p class="lead">Two</p>\n    <p class="lead">One</p>')
    expect((await structure({ op: 'up', tag: 'h1', match: {}, before: ['Title'] })).reason).toMatch(/already first/)
})

it('refuses undo once the file changed since', async () => {
    const r = await structure({ op: 'delete', ...second })
    writeFileSync(path.join(dir, 'index.html'), PAGE.replace('Title', 'Changed'))
    expect((await restore({ id: r.undo, back: true })).reason).toMatch(/changed since/)
    expect((await restore({ id: 'nope', back: true })).reason).toMatch(/can't be undone/)
})

it('copies, cuts and pastes after the selected element', async () => {
    const c = await structure({ op: 'copy', tag: 'h1', match: {}, before: ['Title'] })
    expect(c.status).toBe('ok'); expect(c.markup).toBe('<h1>Title</h1>')
    expect(src('index.html')).toBe(PAGE)
    let r = await structure({ op: 'paste', clip: c.clip, ...second })
    expect(src('index.html')).toContain('<p class="lead">Two</p>\n    <h1>Title</h1>\n  </section>')
    writeFileSync(path.join(dir, 'index.html'), PAGE)
    r = await structure({ op: 'cut', tag: 'h1', match: {}, before: ['Title'] })
    expect(r.status).toBe('written'); expect(src('index.html')).not.toContain('<h1>')
    expect((await structure({ op: 'paste', clip: 'missing', ...second })).reason).toMatch(/Nothing to paste/)
})

it('refuses repeated, root and ambiguous elements', async () => {
    expect((await structure({ op: 'delete', tag: 'li', match: { class: 'item', 'x-text': 'i' }, before: [] })).reason).toMatch(/repeats for each item/)
    expect((await structure({ op: 'delete', tag: 'article', match: { class: 'card' }, before: ['Card'] })).reason).toMatch(/whole component/)
    expect((await structure({ op: 'delete', tag: 'p', match: { class: 'lead' }, before: ['Two'], nth: 1, count: 3 })).status).toBe('written')
    expect((await structure({ op: 'explode', tag: 'p', match: { class: 'lead' }, before: ['One'] })).reason).toBe('malformed edit')
})

it('duplicates, deletes and detaches component copies by position', async () => {
    const card = { tag: 'article', match: { class: 'card', 'data-component': 'card-2' }, before: ['Card'] }
    let r = await structure({ op: 'delete', ...card, instance: { name: 'card', nth: 1, count: 2 } })
    expect(r.status).toBe('written')
    expect(src('index.html').match(/<x-card><\/x-card>/g).length).toBe(1)
    writeFileSync(path.join(dir, 'index.html'), PAGE)
    r = await structure({ op: 'detach', ...card, instance: { name: 'card', nth: 0, count: 2 } })
    expect(src('index.html')).toContain('  <article class="card">\n    <h2>Card</h2>\n  </article>\n  <x-card></x-card>')
    writeFileSync(path.join(dir, 'index.html'), PAGE)
    expect((await structure({ op: 'detach', tag: 'span', match: {}, before: ['brand'], instance: { name: 'badge', nth: 0, count: 1 } })).reason).toMatch(/own settings/)
    expect((await structure({ op: 'delete', ...card, instance: { name: 'card', nth: 0, count: 5 } })).reason).toMatch(/appears 2 times/)
})

it('makes a component and undoes it, removing the new file', async () => {
    const r = await structure({ op: 'component', name: 'hero-block', ...hero })
    expect(r.status).toBe('written'); expect(r.created).toBe('components/hero-block.html')
    expect(src('index.html')).toContain('  <x-hero-block></x-hero-block>\n  <ul>')
    expect(src('components/hero-block.html')).toBe('<section class="hero p-4">\n  <h1>Title</h1>\n  <p class="lead">One</p>\n  <p class="lead">Two</p>\n</section>\n')
    expect((await structure({ op: 'component', name: 'card', ...second })).reason).toMatch(/already a component called card/)
    expect((await structure({ op: 'component', name: 'Bad Name', ...second })).reason).toMatch(/lowercase/)
    await restore({ id: r.undo, back: true })
    expect(src('index.html')).toBe(PAGE); expect(existsSync(path.join(dir, 'components/hero-block.html'))).toBe(false)
})

it('adds and removes classes', async () => {
    let r = await attr({ ...hero, classes: { add: ['bg-brand-surface', 'p-8'], remove: ['p-4'] } })
    expect(r.status).toBe('written')
    expect(src('index.html')).toContain('<section class="hero p-8 bg-brand-surface">')
    r = await attr({ ...hero, match: { class: 'hero p-8 bg-brand-surface runtime' }, classes: { add: [], remove: ['missing'] } })
    expect(r.reason).toMatch(/added by the page's logic/)
    r = await attr({ ...hero, match: { class: 'hero p-8 bg-brand-surface' }, classes: { add: [], remove: ['hero', 'bg-brand-surface', 'p-8'] } })
    expect(src('index.html')).toContain('  <section>\n')
    expect((await attr({ ...second, classes: { add: ['a"b'] } })).reason).toBe('malformed edit')
})

it('rejects requests without the token', async () => {
    expect(await structure({ op: 'delete', ...second }, { 'X-Manifest-Edit': 'bad' })).toBe(403)
    expect(await restore({ id: 'x', back: true }, { 'X-Manifest-Edit': 'bad' })).toBe(403)
})

it('locks and unlocks an element, and a component copy on its own tag', async () => {
    let r = await structure({ op: 'lock', locked: true, ...second })
    expect(r.status).toBe('written')
    expect(src('index.html')).toContain('<p class="lead" data-locked>Two</p>')
    r = await structure({ op: 'lock', locked: false, ...second, match: { class: 'lead', 'data-locked': '' } })
    expect(r.status).toBe('written')
    expect(src('index.html')).toBe(PAGE)
    r = await structure({ op: 'lock', locked: true, tag: 'article', match: { class: 'card' }, before: ['Card'], nth: 1, count: 2, instance: { name: 'card', nth: 1, count: 2 } })
    expect(r.status).toBe('written')
    expect(src('index.html')).toContain('<x-card></x-card>\n  <x-card data-locked></x-card>')
    expect(src('components/card.html')).toBe(FILES['components/card.html'])
    expect((await restore({ id: r.undo, back: true })).status).toBe('written')
    expect(src('index.html')).toBe(PAGE)
})

it('reads and writes theme values, light and dark', async () => {
    const theme = '/* Theme */\n@layer base, utilities;\n\n:root,\n::selection {\n    /* Colors */\n    --color-page: white;\n    --radius: 0.5rem;\n    --icon-x: url("data:image/svg+xml,%3Csvg a=\'b;c\'%3E");\n}\n\n.dark {\n    --color-page: black;\n}\n\n@layer base { :where(html) { color: red } }\n'
    writeFileSync(path.join(dir, 'manifest.theme.css'), theme)
    writeFileSync(path.join(dir, 'index.html'), PAGE.replace('<body>', '<head><link rel="stylesheet" href="/manifest.theme.css"></head>\n<body>'))
    const th = call('theme')
    let r = await th({})
    expect(r.status).toBe('ok')
    expect(r.file).toBe('manifest.theme.css')
    const page = r.vars.find(v => v.name === '--color-page')
    expect(page).toEqual({ name: '--color-page', light: 'white', dark: 'black' })
    expect(r.vars.find(v => v.name === '--icon-x').light).toContain("b;c")
    r = await th({ op: 'set', name: '--color-page', scope: 'dark', value: 'var(--color-neutral-950)' })
    expect(r).toMatchObject({ status: 'written', from: 'black' })
    expect(src('manifest.theme.css')).toContain('.dark {\n    --color-page: var(--color-neutral-950);\n}')
    expect(src('manifest.theme.css')).toContain('--color-page: white;')
    r = await th({ op: 'set', name: '--radius', scope: 'light', value: '1rem' })
    expect(src('manifest.theme.css')).toContain('--radius: 1rem;')
    r = await th({ op: 'set', name: '--radius', scope: 'dark', value: '0' })
    expect(r).toMatchObject({ status: 'written', from: null })
    expect(src('manifest.theme.css')).toContain('--color-page: var(--color-neutral-950);\n    --radius: 0;\n}')
    expect((await th({ op: 'set', name: '--radius', scope: 'light', value: 'red; } body { x: 1' })).status).toBe('error')
    expect((await th({ op: 'set', name: 'radius', scope: 'light', value: '1px' })).status).toBe('error')
    expect(await th({ op: 'set', name: '--radius', scope: 'dark', value: null })).toMatchObject({ status: 'written', from: '0' })
    expect(src('manifest.theme.css')).toContain('.dark {\n    --color-page: var(--color-neutral-950);\n}')
    // A theme without dark mode gets a .dark block after its light one.
    writeFileSync(path.join(dir, 'manifest.theme.css'), ':root {\n    --color-page: white;\n}\n\nbody { margin: 0 }\n')
    expect(await th({ op: 'set', name: '--color-page', scope: 'dark', value: 'black' })).toMatchObject({ status: 'written', from: null })
    expect(src('manifest.theme.css')).toBe(':root {\n    --color-page: white;\n}\n\n.dark {\n    --color-page: black;\n}\n\nbody { margin: 0 }\n')
    expect(await th({ op: 'set', name: '--color-page', scope: 'dark', value: null })).toMatchObject({ status: 'written', from: 'black' })
    expect(src('manifest.theme.css')).toBe(':root {\n    --color-page: white;\n}\n\n.dark {\n}\n\nbody { margin: 0 }\n')
    unlinkSync(path.join(dir, 'manifest.theme.css'))
})

it('saves text formatting as the element\'s inner markup, and refuses anything but inline formatting', async () => {
    const first = { tag: 'p', match: { class: 'lead' }, before: ['One'], nth: 0, count: 2 }
    let r = await structure({ op: 'inner', ...first, inner: '<strong>One</strong> and <a href="/docs" target="_blank" rel="noopener">more</a>' })
    expect(r.status).toBe('written')
    expect(src('index.html')).toContain('<p class="lead"><strong>One</strong> and <a href="/docs" target="_blank" rel="noopener">more</a></p>')
    expect((await restore({ id: r.undo, back: true })).status).toBe('written')
    expect(src('index.html')).toBe(PAGE)
    expect((await structure({ op: 'inner', ...first, inner: '<div>One</div>' })).reason).toMatch(/formatting/)
    expect((await structure({ op: 'inner', ...first, inner: '<a href="javascript:alert(1)">One</a>' })).reason).toMatch(/can't be used/)
    expect((await structure({ op: 'inner', ...first, inner: '<b onclick="x()">One</b>' })).reason).toMatch(/onclick/)
    expect((await structure({ op: 'inner', ...first, inner: 'One<script>x()</script>' })).reason).toMatch(/formatting/)
    expect(src('index.html')).toBe(PAGE)
})

it('moves an element before, after or inside another, and refuses moving it into itself', async () => {
    const h1 = { tag: 'h1', match: {}, before: ['Title'] }
    let r = await structure({ op: 'move', ...h1, where: 'after', target: { page: '/', ...second } })
    expect(r.status).toBe('written')
    expect(src('index.html')).toContain('<p class="lead">One</p>\n    <p class="lead">Two</p>\n    <h1>Title</h1>\n  </section>')
    expect((await restore({ id: r.undo, back: true })).status).toBe('written')
    expect(src('index.html')).toBe(PAGE)
    r = await structure({ op: 'move', ...second, where: 'before', target: { page: '/', ...h1 } })
    expect(src('index.html')).toContain('<section class="hero p-4">\n    <p class="lead">Two</p>\n    <h1>Title</h1>\n    <p class="lead">One</p>\n  </section>')
    writeFileSync(path.join(dir, 'index.html'), PAGE)
    r = await structure({ op: 'move', tag: 'x-card', match: {}, instance: { name: 'card', nth: 1, count: 2 }, where: 'inside', target: { page: '/', ...hero } })
    expect(r.status).toBe('written')
    expect(src('index.html')).toContain('<p class="lead">Two</p>\n    <x-card></x-card>\n  </section>\n  <ul>')
    expect(src('index.html').match(/<x-card><\/x-card>/g).length).toBe(2)
    writeFileSync(path.join(dir, 'index.html'), PAGE)
    expect((await structure({ op: 'move', ...hero, where: 'inside', target: { page: '/', ...second } })).reason).toMatch(/inside itself|can't hold/)
    expect((await structure({ op: 'move', ...hero, where: 'after', target: { page: '/', tag: 'h2', match: {}, before: ['Card'] } })).reason).toMatch(/component and the page/)
    expect(src('index.html')).toBe(PAGE)
})

it('adds plain elements and component copies, and only into elements that hold others', async () => {
    let r = await structure({ op: 'insert', ...second, where: 'after', element: 'h2' })
    expect(r.status).toBe('written')
    expect(r.markup).toBe('<h2>Heading 2</h2>')
    expect(src('index.html')).toContain('<p class="lead">Two</p>\n    <h2>Heading 2</h2>\n  </section>')
    expect((await restore({ id: r.undo, back: true })).status).toBe('written')
    r = await structure({ op: 'insert', ...hero, where: 'inside', element: 'ul' })
    expect(src('index.html')).toContain('<p class="lead">Two</p>\n    <ul>\n      <li>List item</li>\n    </ul>\n  </section>')
    writeFileSync(path.join(dir, 'index.html'), PAGE)
    r = await structure({ op: 'insert', ...second, where: 'after', element: 'dropdowns' })
    const id = r.markup.match(/x-dropdown="(dropdown-[0-9a-f]{4})"/)[1]
    expect(r.markup).toBe(`<div>\n  <button x-dropdown="${id}">Open Menu</button>\n  <menu popover id="${id}">\n    <li>Item 1</li>\n    <li>Item 2</li>\n    <li>Item 3</li>\n  </menu>\n</div>`)
    writeFileSync(path.join(dir, 'index.html'), PAGE)
    r = await structure({ op: 'insert', ...hero, where: 'before', component: 'card' })
    expect(src('index.html')).toContain('<body>\n  <x-card></x-card>\n  <section class="hero p-4">')
    writeFileSync(path.join(dir, 'index.html'), PAGE)
    r = await structure({ op: 'insert', ...second, where: 'after', kind: 'image', src: '/assets/images/new photo.png' })
    expect(src('index.html')).toContain('<img src="/assets/images/new photo.png" alt="">')
    writeFileSync(path.join(dir, 'index.html'), PAGE)
    expect((await structure({ op: 'insert', ...second, where: 'inside', element: 'h2' })).reason).toMatch(/can't hold/)
    expect((await structure({ op: 'insert', ...second, where: 'after', element: 'script' })).reason).toBe('malformed edit')
    expect((await structure({ op: 'insert', ...second, where: 'after', element: 'nope' })).reason).toBe('malformed edit')
    expect((await structure({ op: 'insert', ...second, where: 'after', component: 'nope' })).reason).toMatch(/wasn't found/)
    expect((await structure({ op: 'insert', ...second, where: 'after', kind: 'image', src: '../secret.png' })).reason).toBe('malformed edit')
    expect(src('index.html')).toBe(PAGE)
})

it('changes an element into another, keeping its words and attributes', async () => {
    let r = await structure({ op: 'retag', ...second, element: 'h3' })
    expect(r.markup).toBe('<h3 class="lead">Two</h3>')
    expect(src('index.html')).toContain('<h3 class="lead">Two</h3>')
    expect((await restore({ id: r.undo, back: true })).status).toBe('written')
    expect(src('index.html')).toBe(PAGE)
    r = await structure({ op: 'retag', ...second, element: 'buttons' })
    expect(r.markup).toBe('<button class="lead">Two</button>')
    writeFileSync(path.join(dir, 'index.html'), PAGE)
    r = await structure({ op: 'retag', ...second, element: 'accordions' })
    expect(r.markup).toBe('<details class="lead"><summary>Two</summary><p>Accordion content</p></details>')
    writeFileSync(path.join(dir, 'index.html'), PAGE)
    expect((await structure({ op: 'retag', ...hero, element: 'p' })).reason).toMatch(/only text/)
    r = await structure({ op: 'retag', ...hero, element: 'grid' })
    expect(r.markup.startsWith('<div class="grid grid-cols-2 gap-4 hero p-4">\n    <h1>Title</h1>')).toBe(true)
    writeFileSync(path.join(dir, 'index.html'), PAGE)
    r = await structure({ op: 'retag', ...second, element: 'tables' })
    expect(r.reason).toMatch(/would be lost/)
    writeFileSync(path.join(dir, 'index.html'), PAGE)
    expect((await structure({ op: 'retag', tag: 'article', match: { class: 'card' }, instance: { name: 'card', nth: 0, count: 2 }, element: 'box' })).status).toBe('error')
    expect((await structure({ op: 'retag', ...second, element: 'script' })).reason).toBe('malformed edit')
    expect(src('index.html')).toBe(PAGE)
})

it('gives back the markup it pasted or duplicated, for the page to show it without reloading', async () => {
    const r = await structure({ op: 'duplicate', ...second })
    expect(r.markup).toBe('<p class="lead">Two</p>')
})

it('moves up and down, reporting the sibling it passed, and gives the source code for Copy code', async () => {
    const r = await structure({ op: 'up', ...second })
    expect(r.sib).toBe('p')
    writeFileSync(path.join(dir, 'index.html'), PAGE)
    const el = await call('element')({ ...hero })
    expect(el.markup).toBe('<section class="hero p-4">\n  <h1>Title</h1>\n  <p class="lead">One</p>\n  <p class="lead">Two</p>\n</section>')
    expect((await call('element')({ tag: 'article', match: { class: 'card' }, instance: { name: 'card', nth: 0, count: 2 } })).markup).toBe('<x-card></x-card>')
    const info = await call('project')({})
    expect(info.components).toEqual(['badge', 'card'])
})

it('writes only markup it rebuilt itself, so tricks the browser reads differently are refused', async () => {
    const first = { tag: 'p', match: { class: 'lead' }, before: ['One'], nth: 0, count: 2 }
    for (const inner of [
        '<b>One</b><img src=x onerror=alert(1)//', '<b \' onclick=alert(1)>One</b>', '<b =x onclick=alert(1)>One</b>', '<b " onmouseover=alert(1)>One</b>',
        '<a href="java&#9;script:alert(1)">One</a>', '<a href="&#1;javascript:alert(1)">One</a>', '<a href="java\nscript:alert(1)">One</a>',
        '<a href="JaVaScRiPt:alert(1)">One</a>', '<q cite="javascript:x">One</q>', '<b>One', 'One</b>', '<b>One</i>', '<b class="a" class="b">One</b>',
        '<b>One</b ><x-card></x-card>', 'One & two <', '<B>One</B>'
    ]) {
        expect((await structure({ op: 'inner', ...first, inner })).status, inner).toBe('error')
    }
    expect(src('index.html')).toBe(PAGE)
    const r = await structure({ op: 'inner', ...first, inner: 'One &amp; <a href="mailto:a@b.c">two</a> > <a href="#x">three</a><br>' })
    expect(r.status).toBe('written')
    expect(src('index.html')).toContain('<p class="lead">One &amp; <a href="mailto:a@b.c">two</a> &gt; <a href="#x">three</a><br></p>')
})

it('refuses formatting text whose source has notes, and placing anything in a template, the head or around the html element', async () => {
    const page = PAGE.replace('<p class="lead">Two</p>', '<p class="lead">Two <!-- note --></p>\n    <template x-if="open"><p class="cond">Shown</p></template>')
    writeFileSync(path.join(dir, 'index.html'), page)
    expect((await structure({ op: 'inner', ...second, before: ['Two '], inner: '<b>Two</b>' })).reason).toMatch(/notes/)
    const h1 = { tag: 'h1', match: {}, before: ['Title'] }, cond = { page: '/', tag: 'p', match: { class: 'cond' }, before: ['Shown'] }
    expect((await structure({ op: 'move', ...h1, where: 'after', target: cond })).status).toBe('error')
    expect((await structure({ op: 'insert', ...h1, where: 'after', target: cond, kind: 'text' })).status).toBe('error')
    expect((await structure({ op: 'move', ...cond, where: 'before', target: { page: '/', ...h1 } })).status).toBe('error')
    expect((await structure({ op: 'move', ...h1, where: 'inside', target: { page: '/', tag: 'html', match: {}, before: [] } })).status).toBe('error')
    expect((await structure({ op: 'move', ...h1, where: 'inside', target: { page: '/', tag: 'head', match: {}, before: [] } })).status).toBe('error')
    expect(src('index.html')).toBe(page)
})

it('refuses moving a component file\'s own top-level element', async () => {
    writeFileSync(path.join(dir, 'components/card.html'), '<article class="card">\n  <h2>Card</h2>\n</article>\n<aside class="note">\n  <p>Aside</p>\n</aside>\n')
    const r = await structure({ op: 'move', tag: 'aside', match: { class: 'note' }, before: ['Aside'], where: 'inside', target: { page: '/', tag: 'article', match: { class: 'card' }, before: ['Card'] } })
    expect(r.reason).toMatch(/whole component/)
})

it('refuses changing the text of scripts, styles and other code', async () => {
    const page = PAGE.replace('<body>', '<body>\n  <script>var a = 1</script>\n  <style>p { color: red }</style>')
    writeFileSync(path.join(dir, 'index.html'), page)
    expect((await structure({ op: 'inner', tag: 'script', match: {}, before: ['var a = 1'], inner: 'alert(1)' })).status).toBe('error')
    expect((await structure({ op: 'inner', tag: 'style', match: {}, before: ['p { color: red }'], inner: 'p{}' })).status).toBe('error')
    expect((await call('text')({ tag: 'script', before: ['var a = 1'], after: ['alert(1)'] })).status).toBe('error')
    expect(src('index.html')).toBe(page)
})

it('refuses replacements and additions the browser would read differently', async () => {
    const page = PAGE.replace('<x-badge tone="brand"></x-badge>', '<svg><g class="grp"><path d="M0 0"/></g></svg>\n  <a href="/pricing" class="lnk">Pricing</a>\n  <ol>\n    <li class="pt">Point</li>\n  </ol>\n  <template x-if="on"><div class="iffy">Shown</div></template>')
    writeFileSync(path.join(dir, 'index.html'), page)
    expect((await structure({ op: 'retag', tag: 'g', match: { class: 'grp' }, before: [], element: 'box' })).status).toBe('error')
    expect((await structure({ op: 'insert', tag: 'li', match: { class: 'pt' }, before: ['Point'], where: 'after', element: 'p' })).reason).toMatch(/can't go there/)
    expect((await structure({ op: 'retag', tag: 'li', match: { class: 'pt' }, before: ['Point'], element: 'p' })).reason).toMatch(/can't go there/)
    expect((await structure({ op: 'duplicate', tag: 'div', match: { class: 'iffy' }, before: ['Shown'] })).reason).toMatch(/wouldn't show/)
    expect(src('index.html')).toBe(page)
    const r = await structure({ op: 'retag', tag: 'a', match: { href: '/pricing', class: 'lnk' }, before: ['Pricing'], element: 'a' })
    expect(r.status).toBe('noop')
    expect((await structure({ op: 'retag', tag: 'a', match: { href: '/pricing', class: 'lnk' }, before: ['Pricing'], element: 'buttons' })).markup).toBe('<button href="/pricing" class="lnk">Pricing</button>')
    writeFileSync(path.join(dir, 'index.html'), page)
    const del = await structure({ op: 'delete', tag: 'div', match: { class: 'iffy' }, before: ['Shown'] })
    expect(del.templated).toBe(true)
})

it('keeps elements that link up by id out of component files, where every copy would share the id', async () => {
    const r = await structure({ op: 'insert', tag: 'h2', match: {}, before: ['Card'], where: 'after', element: 'dialogs' })
    expect(r.reason).toMatch(/every copy/)
    expect(src('components/card.html')).toBe(FILES['components/card.html'])
})

it('keeps table parts in tables, blocks out of text, and page-filled content where it works', async () => {
    const page = PAGE.replace('<x-badge tone="brand"></x-badge>', '<h2 class="h">Head</h2>\n  <table class="tb"><tr><td class="cell">C</td></tr></table>\n  <p class="pp">Read <strong>this</strong> <a href="/x">now</a></p>\n  <span class="sp" x-text="label"></span>\n  <div class="dup"><button popovertarget="m-1a2b">Open</button><menu popover id="m-1a2b"><li>One</li></menu></div>')
    writeFileSync(path.join(dir, 'index.html'), page)
    const td = { tag: 'td', match: { class: 'cell' }, before: ['C'] }, h = { tag: 'h2', match: { class: 'h' }, before: ['Head'] }
    expect((await structure({ op: 'move', ...td, where: 'after', target: { page: '/', ...h } })).reason).toMatch(/can't go there/)
    expect((await structure({ op: 'retag', tag: 'table', match: { class: 'tb' }, before: ['C'], element: 'box' })).reason).toMatch(/would break/)
    expect((await structure({ op: 'insert', tag: 'a', match: { href: '/x' }, before: ['now'], where: 'after', element: 'p' })).reason).toMatch(/only text/)
    expect((await structure({ op: 'retag', tag: 'strong', match: {}, before: ['this'], element: 'h2' })).reason).toMatch(/only text/)
    expect((await structure({ op: 'retag', tag: 'span', match: { class: 'sp', 'x-text': 'label' }, before: [], element: 'ul' })).reason).toMatch(/filled in/)
    expect(src('index.html')).toBe(page)
    const r = await structure({ op: 'duplicate', tag: 'div', match: { class: 'dup' }, before: ['Open', 'One'] })
    const id = r.markup.match(/id="(m-[0-9a-f]{4})"/)[1]
    expect(id).not.toBe('m-1a2b')
    expect(r.markup).toContain(`popovertarget="${id}"`)
})

it('lets the bar point an SVG element at one file, never an expression', async () => {
    writeFileSync(path.join(dir, 'index.html'), PAGE.replace('<h1>Title</h1>', `<h1>Title</h1><div class="size-10" x-svg="'/assets/a.svg'"></div>`))
    const svg = { tag: 'div', match: { class: 'size-10', 'x-svg': "'/assets/a.svg'" }, before: ['Title'] }
    for (const v of ["'https://x.com/a.svg'", "'//evil.com/a.svg'", "'javascript:alert(1)'", '$x.icons.a', "'/a.svg'+x", "''", null]) expect((await attr({ ...svg, set: { 'x-svg': v } })).reason, String(v)).toMatch(/one file in this project/)
    expect((await attr({ ...svg, set: { 'x-svg': "'images/b.svg'" } })).status).toBe('written')
    expect(src('index.html')).toContain(`x-svg="'images/b.svg'"`)
})

it('sets, changes and removes a tooltip as one quoted string, never code', async () => {
    const h1 = { tag: 'h1', match: {}, before: ['Title'] }
    expect((await attr({ ...h1, set: { 'x-tooltip': "'The page title (it\\'s $5; [new])'" } })).status).toBe('written')
    expect(src('index.html')).toContain(`<h1 x-tooltip="'The page title (it\\'s $5; [new])'">Title</h1>`)
    const tipped = { tag: 'h1', match: { 'x-tooltip': "'The page title (it\\'s $5; [new])'" }, before: ['Title'] }
    const bad = ['alert(1)', '(alert)(1)', 'alert?.(1)', 'alert/**/(1)', '\\u0024x.secret', 'document.cookie', 'count++', 'new Worker', "'a'+alert(1)+'b'", "'a'+'b'", "'a\\'", "'a'\n'b'", 'Plain text', "&#39;a&#39;+alert(1)+&#39;&#39;", "'x&#92;'+alert(1)//'", "'&#92;'+(globalThis.hit=1)//'"]
    for (const v of bad) expect((await attr({ ...tipped, set: { 'x-tooltip': v } })).reason, v).toMatch(/plain text/)
    expect((await attr({ ...tipped, set: { 'x-tooltip.html': "'<b>x</b>'" } })).reason).toMatch(/refused/)
    expect((await attr({ ...tipped, set: { 'x-tooltip': null } })).status).toBe('written')
    expect(src('index.html')).toContain('<h1>Title</h1>')
    expect((await attr({ ...h1, set: { 'x-text': 'msg' } })).reason).toMatch(/refused/)
})

it('adds inside the page ahead of its closing scripts, and changes the page in no other way', async () => {
    const page = { tag: 'body', match: {}, before: [] }
    let r = await structure({ op: 'insert', ...page, where: 'inside', element: 'h2' })
    expect(r.status).toBe('written')
    expect(src('index.html')).toContain('<x-badge tone="brand"></x-badge>\n  <h2>Heading 2</h2>\n</body>')
    writeFileSync(path.join(dir, 'index.html'), PAGE.replace('</body>', '  <script src="app.js"></script>\n  <script>start()</script>\n</body>'))
    r = await structure({ op: 'insert', ...page, where: 'inside', element: 'h2' })
    expect(src('index.html')).toContain('<x-badge tone="brand"></x-badge>\n  <h2>Heading 2</h2>\n  <script src="app.js"></script>')
    writeFileSync(path.join(dir, 'index.html'), PAGE)
    for (const op of [{ op: 'delete' }, { op: 'duplicate' }, { op: 'insert', where: 'after', element: 'h2' }, { op: 'lock', locked: true }])
        expect((await structure({ ...op, ...page })).reason).toMatch(/can't be changed here/)
    expect(src('index.html')).toBe(PAGE)
    // As the page sends it: its live attributes (a class added while it runs), no text.
    writeFileSync(path.join(dir, 'index.html'), PAGE.replace('<body>', '<body class="col">'))
    r = await structure({ op: 'insert', page: '/', tag: 'body', match: { class: 'col dark' }, before: [], nth: 0, count: 1, scope: '', snth: 0, scount: 1, where: 'inside', element: 'h2' })
    expect(r.status).toBe('written')
    expect(src('index.html')).toContain('<x-badge tone="brand"></x-badge>\n  <h2>Heading 2</h2>\n</body>')
    writeFileSync(path.join(dir, 'index.html'), '<!doctype html>\n<html>\n<body>\n  <script src="a.js"></script>\n</body>\n</html>\n')
    r = await structure({ op: 'insert', page: '/', tag: 'body', match: {}, before: [], where: 'inside', element: 'h2' })
    expect(src('index.html')).toContain('<body>\n  <h2>Heading 2</h2>\n  <script src="a.js"></script>')
})

it('turns text into list items, splits items and leaves a list', async () => {
    let r = await structure({ op: 'blocks', ...second, blocks: [{ tag: 'ul', items: ['Two <b>bold</b>'] }] })
    expect(r.status).toBe('written')
    expect(src('index.html')).toContain('    <ul>\n      <li class="lead">Two <b>bold</b></li>\n    </ul>\n  </section>')
    const item = { tag: 'li', match: { class: 'lead' }, before: ['Two ', 'bold'] }
    r = await structure({ op: 'blocks', ...item, blocks: [{ tag: 'li', inner: 'Two' }, { tag: 'li', inner: '<b>bold</b>' }] })
    expect(src('index.html')).toContain('<li class="lead">Two</li>\n      <li><b>bold</b></li>\n    </ul>')
    expect((await structure({ op: 'blocks', tag: 'li', match: {}, before: ['bold'], nth: 0, count: 1, blocks: [], after: '' })).status).toBe('error')
    r = await structure({ op: 'blocks', tag: 'li', match: {}, before: ['bold'], nth: 0, count: 1, blocks: [{ tag: 'li', inner: '<b>bold</b>' }, { tag: 'li', inner: '' }] })
    r = await structure({ op: 'blocks', tag: 'li', match: {}, before: [], nth: 0, count: 1, blocks: [], after: '' })
    expect(r.after).toBe('<p></p>')
    expect(src('index.html')).toContain('<li><b>bold</b></li>\n    </ul>\n    <p></p>\n  </section>')
    expect((await structure({ op: 'blocks', ...second, blocks: [{ tag: 'ul', items: ['<script>x</script>'] }] })).status).toBe('error')
    expect((await structure({ op: 'blocks', ...hero, blocks: [{ tag: 'ul', items: ['x'] }] })).status).toBe('error')
    writeFileSync(path.join(dir, 'index.html'), PAGE)
    r = await structure({ op: 'blocks', ...second, blocks: [{ tag: 'p', inner: 'Before' }, { tag: 'ol', items: ['Item'] }, { tag: 'p', inner: 'After' }] })
    expect(src('index.html')).toContain('<p class="lead">Before</p>\n    <ol>\n      <li>Item</li>\n    </ol>\n    <p>After</p>')
    expect((await restore({ id: r.undo, back: true })).status).toBe('written')
    expect(src('index.html')).toBe(PAGE)
    r = await structure({ op: 'blocks', ...second, blocks: [{ tag: 'ol', start: 3, items: ['Three'] }] })
    expect(src('index.html')).toContain('<ol start="3">\n      <li class="lead">Three</li>')
    writeFileSync(path.join(dir, 'index.html'), PAGE)
    expect((await structure({ op: 'blocks', ...second, blocks: [{ tag: 'ul', start: 3, items: ['x'] }] })).status).toBe('error')
})

it('nests list items with indent, moves them out with outdent, and starts lettered lists', async () => {
    const LIST = PAGE.replace('  <x-card></x-card>\n  <x-card></x-card>\n', '  <ol>\n    <li>A</li>\n    <li>B</li>\n    <li>C</li>\n  </ol>\n')
    writeFileSync(path.join(dir, 'index.html'), LIST)
    const li = (t) => ({ tag: 'li', match: {}, before: [t], nth: 0, count: 1 })
    let r = await structure({ op: 'indent', ...li('B') })
    expect(r.status).toBe('written')
    expect(src('index.html')).toContain('<li>A\n      <ol>\n        <li>B</li>\n      </ol>\n    </li>\n    <li>C</li>')
    r = await structure({ op: 'indent', ...li('C') })
    expect(src('index.html')).toContain('<li>A\n      <ol>\n        <li>B</li>\n        <li>C</li>\n      </ol>\n    </li>')
    expect((await structure({ op: 'indent', ...li('A') })).status).toBe('error')
    r = await structure({ op: 'outdent', ...li('C') })
    expect(src('index.html')).toContain('        <li>B</li>\n      </ol>\n    </li>\n    <li>C</li>\n  </ol>')
    r = await structure({ op: 'outdent', ...li('B') })
    expect(src('index.html')).toContain('  <ol>\n    <li>A</li>\n    <li>B</li>\n    <li>C</li>\n  </ol>')
    expect(r.region).toBe('<ol>\n    <li>A</li>\n    <li>B</li>\n    <li>C</li>\n  </ol>')
    r = await structure({ op: 'outdent', ...li('B'), inner: 'B <b>bold</b>' })
    expect(r.region).toBe('<ol>\n    <li>A</li>\n  </ol>\n  <p>B <b>bold</b></p>\n  <ol start="2">\n    <li>C</li>\n  </ol>')
    expect(src('index.html')).toContain('  </ol>\n  <p>B <b>bold</b></p>\n  <ol start="2">\n    <li>C</li>\n  </ol>\n  <x-badge')
    expect((await structure({ op: 'outdent', ...li('A') })).status).toBe('written')
    expect(src('index.html')).toContain('<body>\n  <section class="hero p-4">')
    expect(src('index.html')).toContain('  </section>\n  <ul>')
    expect(src('index.html')).toContain('<p>A</p>\n  <p>B <b>bold</b></p>')
    writeFileSync(path.join(dir, 'index.html'), LIST.replace('<li>B</li>\n    <li>C</li>', '<li>B\n      <ul>\n        <li>X</li>\n        <li>Y</li>\n        <li>Z</li>\n      </ul>\n    </li>\n    <li>C</li>'))
    r = await structure({ op: 'outdent', ...li('Y') })
    expect(src('index.html')).toContain('<li>B\n      <ul>\n        <li>X</li>\n      </ul>\n    </li>\n    <li>Y\n      <ul>\n        <li>Z</li>\n      </ul>\n    </li>\n    <li>C</li>')
    r = await structure({ op: 'outdent', ...li('X') })
    expect(src('index.html')).toContain('<li>B</li>\n    <li>X</li>\n    <li>Y\n')
    const parent = { tag: 'li', match: {}, before: ['Y\n      ', '\n        ', 'Z', '\n      ', '\n    '], nth: 0, count: 1 }
    r = await structure({ op: 'inner', ...parent, inner: '<b>Y</b>' })
    expect(r.status).toBe('written')
    expect(src('index.html')).toContain('<li><b>Y</b>\n      <ul>\n        <li>Z</li>\n      </ul>\n    </li>')
    r = await structure({ op: 'blocks', ...parent, before: ['Y', '\n      ', '\n        ', 'Z', '\n      ', '\n    '], blocks: [{ tag: 'li', inner: '<b>Y</b>' }, { tag: 'li', inner: 'New' }] })
    expect(r.status).toBe('written')
    expect(src('index.html')).toContain('<li><b>Y</b></li>\n    <li>New\n      <ul>\n        <li>Z</li>\n      </ul>\n    </li>\n    <li>C</li>')
    r = await structure({ op: 'indent', tag: 'li', match: {}, before: ['New\n      ', '\n        ', 'Z', '\n      ', '\n    '], nth: 0, count: 1, inner: 'Newer' })
    expect(r.status).toBe('written')
    expect(src('index.html')).toContain('<li><b>Y</b>\n      <ol>\n        <li>Newer\n          <ul>\n            <li>Z</li>\n          </ul>\n        </li>\n      </ol>\n    </li>')
    expect((await structure({ op: 'outdent', tag: 'li', match: {}, before: ['Y', ' ', ' ', 'Newer ', ' ', 'Z', ' ', ' ', ' ', ' '], nth: 0, count: 1 })).reason).toMatch(/sub-items/)
    expect((await restore({ id: r.undo, back: true })).status).toBe('written')
    writeFileSync(path.join(dir, 'index.html'), PAGE)
    r = await structure({ op: 'blocks', ...second, blocks: [{ tag: 'ol', type: 'a', items: ['First'] }] })
    expect(src('index.html')).toContain('<ol type="a">\n      <li class="lead">First</li>')
    writeFileSync(path.join(dir, 'index.html'), PAGE)
    expect((await structure({ op: 'blocks', ...second, blocks: [{ tag: 'ul', type: 'a', items: ['x'] }] })).status).toBe('error')
})

it('keeps list ids single, continues numbering, and leaves behaviour and parent words alone', async () => {
    const put = (body) => writeFileSync(path.join(dir, 'index.html'), PAGE.replace('  <x-card></x-card>\n  <x-card></x-card>\n', body))
    const li = (t, before) => ({ tag: 'li', match: {}, before: before || [t], nth: 0, count: 1 })
    put('  <ol id="steps" start="5">\n    <li>A</li>\n    <li>B</li>\n    <li>C</li>\n  </ol>\n')
    let r = await structure({ op: 'outdent', ...li('B') })
    expect(src('index.html')).toContain('<ol id="steps" start="5">\n    <li>A</li>\n  </ol>\n  <p>B</p>\n  <ol start="6">\n    <li>C</li>\n  </ol>')
    put('  <ul>\n    <li>P\n      <ul id="sub">\n        <li>X</li>\n        <li>Y</li>\n        <li>Z</li>\n      </ul>\n    </li>\n  </ul>\n')
    r = await structure({ op: 'outdent', ...li('Y') })
    expect(src('index.html')).toContain('<li>Y\n      <ul>\n        <li>Z</li>\n      </ul>\n    </li>')
    expect(src('index.html').match(/id="sub"/g).length).toBe(1)
    put('  <ol>\n    <li>P\n      <ol>\n        <li>X</li>\n        <li>Y\n          <ol>\n            <li>Y1</li>\n          </ol>\n        </li>\n        <li>Z</li>\n      </ol>\n    </li>\n  </ol>\n')
    r = await structure({ op: 'outdent', ...li('Y', ['Y ', ' ', 'Y1', ' ', ' ']) })
    expect(r.status).toBe('written')
    expect(src('index.html')).toContain('<li>Y\n      <ol>\n        <li>Y1</li>\n        <li>Z</li>\n      </ol>\n    </li>')
    put('  <ul>\n    <li>B <ul><li>X</li></ul> tail</li>\n  </ul>\n')
    expect((await structure({ op: 'outdent', ...li('X') })).status).toBe('error')
    expect(src('index.html')).toContain('<li>B <ul><li>X</li></ul> tail</li>')
    put('  <ul>\n    <li x-show="open">A\n      <ul>\n        <li>X</li>\n      </ul>\n    </li>\n  </ul>\n')
    expect((await structure({ op: 'outdent', ...li('X') })).status).toBe('error')
    put('  <ul>\n    <li>A\n      <ul x-show="open">\n        <li>X</li>\n      </ul>\n    </li>\n    <li>B</li>\n  </ul>\n')
    expect((await structure({ op: 'indent', ...li('B') })).status).toBe('error')
    writeFileSync(path.join(dir, 'index.html'), PAGE)
})

it('keeps an Iconify icon in saved text', async () => {
    let r = await structure({ op: 'inner', ...second, inner: 'Two <span x-icon="lucide:star"></span>' })
    expect(r.status).toBe('written')
    expect(src('index.html')).toContain('<p class="lead">Two <span x-icon="lucide:star"></span></p>')
    r = await structure({ op: 'inner', ...second, before: ['Two '], inner: 'Three <span x-icon="lucide:star"></span>' })
    expect(r.status).toBe('written')
    expect((await structure({ op: 'inner', ...second, before: ['Three '], inner: '<span x-icon="bad name"></span>' })).status).toBe('error')
})

it('starts a list in other text blocks: inside a caption, splitting a heading', async () => {
    writeFileSync(path.join(dir, 'index.html'), '<!doctype html>\n<html>\n<body>\n  <figure>\n    <img src="a.png" alt="">\n    <figcaption class="cap">Credits<br>Alice</figcaption>\n  </figure>\n  <h2 class="big">Intro<br>One</h2>\n</body>\n</html>\n')
    let r = await structure({ op: 'blocks', tag: 'figcaption', match: { class: 'cap' }, before: ['Credits', 'Alice'], inside: true, blocks: [{ tag: 'p', inner: 'Credits' }, { tag: 'ul', items: ['Alice'] }] })
    expect(r.status).toBe('written')
    expect(src('index.html')).toContain('    <figcaption class="cap">\n      <p>Credits</p>\n      <ul>\n        <li>Alice</li>\n      </ul>\n    </figcaption>\n  </figure>')
    r = await structure({ op: 'blocks', tag: 'h2', match: { class: 'big' }, before: ['Intro', 'One'], blocks: [{ tag: 'h2', inner: 'Intro' }, { tag: 'ol', items: ['One'] }] })
    expect(r.status).toBe('written')
    expect(src('index.html')).toContain('  <h2 class="big">Intro</h2>\n  <ol>\n    <li>One</li>\n  </ol>\n</body>')
    // A heading can't hold a list, so it never goes inside one.
    writeFileSync(path.join(dir, 'index.html'), '<!doctype html>\n<html>\n<body>\n  <h2>One</h2>\n</body>\n</html>\n')
    expect((await structure({ op: 'blocks', tag: 'h2', match: {}, before: ['One'], inside: true, blocks: [{ tag: 'ul', items: ['One'] }] })).status).toBe('error')
})

it('joins a list item into the line above on Backspace, and removes empty ones', async () => {
    const list = (items) => PAGE.replace('  <x-card></x-card>\n  <x-card></x-card>\n', '  <ul>\n' + items.map(x => '    ' + x + '\n').join('') + '  </ul>\n')
    const li = (t, inner = t) => ({ tag: 'li', match: {}, before: t ? [t] : [], nth: 0, count: 1, inner })
    writeFileSync(path.join(dir, 'index.html'), list(['<li>One</li>', '<li>Two <b>bold</b></li>']))
    let r = await structure({ op: 'join', ...li('Two '), before: ['Two ', 'bold'], inner: 'Two <b>bold</b>' })
    expect(r.status).toBe('written')
    expect(src('index.html')).toContain('  <ul>\n    <li>OneTwo <b>bold</b></li>\n  </ul>')
    expect(r.region).toContain('<li>OneTwo <b>bold</b></li>')
    writeFileSync(path.join(dir, 'index.html'), list(['<li>One\n      <ul>\n        <li>Deep</li>\n      </ul>\n    </li>', '<li>Two</li>']))
    expect((await structure({ op: 'join', ...li('Two') })).status).toBe('written')
    expect(src('index.html')).toContain('<li>DeepTwo</li>')
    writeFileSync(path.join(dir, 'index.html'), list(['<li><br></li>', '<li>Two</li>']))
    expect((await structure({ op: 'join', ...li('', '') })).status).toBe('written')
    expect(src('index.html')).toContain('  <ul>\n    <li>Two</li>\n  </ul>')
    writeFileSync(path.join(dir, 'index.html'), list(['<li>One</li>', '<li>Two</li>']))
    expect((await structure({ op: 'join', ...li('One') })).status).toBe('error')
    writeFileSync(path.join(dir, 'index.html'), list(['<li>One\n      <ul>\n        <template x-for="x in xs"><li x-text="x"></li></template>\n      </ul>\n    </li>', '<li>Two</li>']))
    expect((await structure({ op: 'join', ...li('Two') })).status).toBe('error')
})

it('tells identical elements apart by their neighbours, and refuses when the neighbours prove nothing', async () => {
    const page = (body) => writeFileSync(path.join(dir, 'index.html'), PAGE.replace('  <x-card></x-card>\n  <x-card></x-card>\n', body))
    page('  <h2>Top</h2>\n  <p><br></p>\n  <p><br></p>\n  <p>End</p>\n')
    const empty = { tag: 'p', match: {}, before: [], nth: 3, count: 5 }
    let r = await structure({ op: 'delete', ...empty, near: { prev: 'p:', next: 'p:End', parent: 'body' } })
    expect(r.status).toBe('written')
    expect(src('index.html')).toContain('<h2>Top</h2>\n  <p><br></p>\n  <p>End</p>')
    page('  <div>\n    <hr>\n  </div>\n  <section>\n    <hr>\n  </section>\n  <article x-markdown="post"></article>\n')
    r = await structure({ op: 'delete', tag: 'hr', match: {}, before: [], nth: 2, count: 3, near: { prev: 'p:Hello', next: 'p:World', parent: 'div' } })
    expect(r.status).toBe('error')
    r = await structure({ op: 'delete', tag: 'hr', match: {}, before: [], nth: 2, count: 3, near: { prev: '', next: '', parent: 'div' } })
    expect(r.status).toBe('error')
})

it('puts new utility classes in order of kind, leaving other classes where they are', async () => {
    const r = await attr({ ...hero, classes: { add: ['shadow', 'text-sm', 'bg-red-500', 'md:flex', 'border', 'sr-only'], remove: [] } })
    expect(r.status).toBe('written')
    expect(src('index.html')).toContain('<section class="hero p-4 md:flex text-sm bg-red-500 border shadow sr-only">')
})

it('adds every element in the Add menu', async () => {
    const items = JSON.parse(readFileSync(path.join(path.dirname(SERVE), 'preview-edit-elements.json'), 'utf8')).items
    for (const it of items) {
        if (/^(img|figure|video|audio)$/.test(it.key) || it.key === 'li' || it.key === 'caption') continue
        writeFileSync(path.join(dir, 'index.html'), PAGE)
        const r = await structure({ op: 'insert', ...hero, where: 'after', element: it.key })
        expect(r.status, it.key + ': ' + (r.reason || r)).toBe('written')
    }
    writeFileSync(path.join(dir, 'index.html'), PAGE)
    await structure({ op: 'insert', ...hero, where: 'after', element: 'tabs' })
    expect(src('index.html')).toMatch(/<button x-tab="(tab-[0-9a-f]+)-1">Tab 1<\/button>[\s\S]*x-tabpanel="\1"/)
    writeFileSync(path.join(dir, 'index.html'), PAGE)
    await structure({ op: 'insert', ...hero, where: 'after', element: 'forms' })
    expect(src('index.html')).toContain('<form x-submit action="/_forms/contact" method="post" class="group">')
})

it('sends a form to a page after sending, or keeps the visitor on it', async () => {
    const form = { tag: 'form', match: { action: '/_forms/contact', method: 'post', 'x-submit': '' }, before: [] }
    writeFileSync(path.join(dir, 'index.html'), `<!doctype html>\n<html>\n<body>\n  <form x-submit action="/_forms/contact" method="post"><input name="email"><button>Send</button></form>\n</body>\n</html>\n`)
    let r = await structure({ op: 'redirect', ...form, to: '/thanks' })
    expect(r.status).toBe('written')
    expect(src('index.html')).toContain('<form action="/_forms/contact" method="post"><input type="hidden" name="_redirect" value="/thanks"><input name="email">')
    expect(r.region).toContain('_redirect')
    const gone = { tag: 'form', match: { action: '/_forms/contact', method: 'post' }, before: ['Send'] }
    r = await structure({ op: 'redirect', ...gone, to: '/about?sent=1' })
    expect(r.status, r.reason).toBe('written')
    expect(src('index.html').match(/_redirect/g)).toHaveLength(1)
    expect(src('index.html')).toContain('value="/about?sent=1"')
    for (const bad of ['https://evil.example', '//evil.example', 'javascript:x', '/a"><script>'])
        expect((await structure({ op: 'redirect', ...gone, to: bad })).status).toBe('error')
    r = await structure({ op: 'redirect', ...gone, to: null, submit: false })
    expect(src('index.html')).toContain('<form action="/_forms/contact" method="post"><input name="email">')
    r = await structure({ op: 'redirect', ...gone, to: null })
    expect(src('index.html')).toContain('<form action="/_forms/contact" method="post" x-submit><input name="email">')
    writeFileSync(path.join(dir, 'index.html'), `<!doctype html>\n<html>\n<body>\n  <form action="/_forms/contact" method="post"><fieldset><input type="hidden" name="_redirect" value="/old"><input name="email"></fieldset><button>Send</button></form>\n</body>\n</html>\n`)
    r = await structure({ op: 'redirect', ...gone, to: '/new' })
    expect(r.status, r.reason).toBe('written')
    expect(src('index.html').match(/_redirect/g)).toHaveLength(1)
    expect(src('index.html')).toContain('<input type="hidden" name="_redirect" value="/new"><fieldset><input name="email"></fieldset>')
})

it('adds the code stylesheet beside the main one when a code block goes in', async () => {
    const withCss = PAGE.replace('<html>', '<html>\n<head>\n  <link rel="stylesheet" href="https://cdn.example/lib/manifest.min.css">\n</head>')
    writeFileSync(path.join(dir, 'index.html'), withCss)
    const r = await structure({ op: 'insert', ...hero, where: 'after', element: 'code' })
    expect(r.stylesheet).toBe('https://cdn.example/lib/manifest.code.min.css')
    expect(src('index.html')).toContain('<link rel="stylesheet" href="https://cdn.example/lib/manifest.min.css">\n  <link rel="stylesheet" href="https://cdn.example/lib/manifest.code.min.css">')
    const again = await structure({ op: 'insert', ...hero, where: 'after', element: 'code' })
    expect(again.stylesheet).toBeUndefined()
    expect(src('index.html').match(/manifest\.code/g)).toHaveLength(1)
    writeFileSync(path.join(dir, 'index.html'), PAGE.replace('<html>', '<html>\n<head>\n  <link rel="stylesheet" href="lib/manifest.css">\n</head>'))
    const rel = await structure({ op: 'insert', ...hero, where: 'after', element: 'code' })
    expect(rel.stylesheet).toBe('/lib/manifest.code.css')
    expect(rel.also).toBe('index.html')
    expect(src('index.html')).toContain('<link rel="stylesheet" href="lib/manifest.code.css">')
})

it('moves, rewords and hides a field\'s label', async () => {
    const page = (body) => `<!doctype html>\n<html>\n<body>\n  ${body}\n</body>\n</html>\n`
    const field = { tag: 'input', match: { placeholder: 'Type' }, before: [] }
    writeFileSync(path.join(dir, 'index.html'), page('<input placeholder="Type">'))
    let r = await structure({ op: 'label', ...field, position: 'above', text: 'Email' })
    expect(r.status).toBe('written')
    expect(src('index.html')).toContain('<label><span>Email</span><input placeholder="Type"></label>')
    r = await structure({ op: 'label', ...field, position: 'beside', text: 'Email' })
    expect(src('index.html')).toContain('<label><data>Email</data><input placeholder="Type"></label>')
    r = await structure({ op: 'label', ...field, position: 'hidden', text: 'Your <email>' })
    expect(src('index.html')).toContain('<input placeholder="Type" aria-label="Your &lt;email>">')
    expect(src('index.html')).not.toContain('<label')
    expect((await restore({ id: r.undo, back: true })).status).toBe('written')
    expect(src('index.html')).toContain('<label><data>Email</data>')
    writeFileSync(path.join(dir, 'index.html'), page('<label class="row"><input type="checkbox"><span>Agree</span></label>'))
    r = await structure({ op: 'label', tag: 'input', match: { type: 'checkbox' }, before: [], position: 'before', text: 'Agree' })
    expect(src('index.html')).toContain('<label class="row"><data>Agree</data><input type="checkbox"></label>')
    writeFileSync(path.join(dir, 'index.html'), page('<label><span>Name</span><input name="n"><small>Help</small></label>'))
    r = await structure({ op: 'label', tag: 'input', match: { name: 'n' }, before: [], position: 'beside', text: 'Name' })
    expect(r.reason).toMatch(/holds more than its field/)
    r = await structure({ op: 'label', tag: 'input', match: { name: 'n' }, before: [], position: 'sideways', text: 'Name' })
    expect(r.status).toBe('error')
})

it('swaps an SVG for cleaned drawing code, and loads SVG files', async () => {
    const page = (body) => `<!doctype html>\n<html>\n<body>\n  ${body}\n</body>\n</html>\n`
    writeFileSync(path.join(dir, 'index.html'), page('<div class="size-10" x-svg="\'/a.svg\'"></div>'))
    writeFileSync(path.join(dir, 'a.svg'), '<svg viewBox="0 0 4 4"><rect width="4" height="4"/></svg>')
    let r = await structure({ op: 'svgsource', from: '/a.svg' })
    expect(r).toEqual({ status: 'ok', svg: '<svg viewBox="0 0 4 4"><rect width="4" height="4"/></svg>' })
    expect((await structure({ op: 'svgsource', from: '/../etc/x.svg' })).status).toBe('error')
    expect((await structure({ op: 'svgsource', from: '/nope.svg' })).reason).toMatch(/no SVG file/)
    const host = { tag: 'div', match: { class: 'size-10', 'x-svg': "'/a.svg'" }, before: [] }
    r = await structure({ op: 'outer', ...host, markup: '<svg viewBox="0 0 4 4" class="size-10"><rect width="4" height="4"></rect></svg>' })
    expect(r.status).toBe('written')
    expect(src('index.html')).toContain('<svg viewBox="0 0 4 4" class="size-10"><rect width="4" height="4"></rect></svg>')
    const drawn = { tag: 'svg', match: { viewBox: '0 0 4 4', class: 'size-10' }, before: [] }
    expect((await structure({ op: 'outer', ...drawn, markup: '<svg viewBox="0 0 4 4" onload="x()"></svg>' })).status).toBe('error')
    expect((await structure({ op: 'outer', ...drawn, markup: '<svg><script>x()</script></svg>' })).status).toBe('error')
    expect((await structure({ op: 'outer', ...drawn, markup: '<svg><use href="https://x.test/a#b"></use></svg>' })).status).toBe('error')
    expect((await structure({ op: 'outer', ...drawn, markup: '<div>no</div>' })).status).toBe('error')
    r = await structure({ op: 'outer', ...drawn, markup: '<svg viewBox="0 0 8 8" class="size-10"><circle cx="4" cy="4" r="3"></circle></svg>' })
    expect(r.status, r.reason).toBe('written')
    expect(src('index.html')).toContain('<circle cx="4" cy="4" r="3"></circle>')
})

it('rewrites an avatar or divider with the icon settings the bar writes', async () => {
    let r
    writeFileSync(path.join(dir, 'index.html'), `<!doctype html>\n<html>\n<body>\n  <div class="avatar" x-icon="lucide:user"></div>\n  <div class="divider">Or</div>\n</body>\n</html>\n`)
    r = await structure({ op: 'outer', tag: 'div', match: { class: 'avatar', 'x-icon': 'lucide:user' }, before: [], markup: '<div class="avatar"><span>AB</span></div>' })
    expect(r.status, r.reason).toBe('written')
    r = await structure({ op: 'outer', tag: 'div', match: { class: 'divider' }, before: ['Or'], markup: '<div class="divider"><span x-icon="lucide:star"></span> Or</div>' })
    expect(r.status, r.reason).toBe('written')
    expect(src('index.html')).toContain('<div class="avatar"><span>AB</span></div>\n  <div class="divider"><span x-icon="lucide:star"></span> Or</div>')
    expect((await structure({ op: 'outer', tag: 'div', match: { class: 'divider' }, before: ['Or'], markup: '<div class="divider"><span x-icon="alert(1)"></span></div>' })).status).toBe('error')
    expect((await structure({ op: 'outer', tag: 'div', match: { class: 'avatar' }, before: ['AB'], markup: '<div class="avatar" x-text="x"></div>' })).status).toBe('error')
    writeFileSync(path.join(dir, 'index.html'), `<!doctype html>\n<html>\n<body>\n  <div class="avatar" x-icon="lucide:user" x-tooltip="'Ann'"></div>\n</body>\n</html>\n`)
    r = await structure({ op: 'outer', tag: 'div', match: { class: 'avatar', 'x-icon': 'lucide:user', 'x-tooltip': "'Ann'" }, before: [], markup: `<div class="avatar" x-tooltip="'Ann'"><span>AN</span></div>` })
    expect(r.status, r.reason).toBe('written')
})

it('keeps SVG loading to public addresses, and swaps only what the source writes plainly', async () => {
    for (const from of ['https://127.0.0.1/a.svg', 'https://localhost/a.svg', 'https://[::1]/a.svg', 'https://10.0.0.1/a.svg', 'https://169.254.169.254/a.svg', 'http://example.com/a.svg'])
        expect((await structure({ op: 'svgsource', from })).status, from).toBe('error')
    const page = (body) => `<!doctype html>\n<html>\n<body>\n  ${body}\n</body>\n</html>\n`
    writeFileSync(path.join(dir, 'index.html'), page('<div class="avatar"><span x-text="me.initials"></span></div>'))
    let r = await structure({ op: 'outer', tag: 'div', match: { class: 'avatar' }, before: [], markup: '<div class="avatar"><span>AB</span></div>' })
    expect(r.reason).toMatch(/comes from data/)
    writeFileSync(path.join(dir, 'index.html'), page('<div class="avatar"><span>AB</span></div>'))
    r = await structure({ op: 'outer', tag: 'div', match: { class: 'avatar' }, before: ['AB'], markup: '<div class="avatar"><p><div>x</div></p></div>' })
    expect(r.status).toBe('error')
    r = await structure({ op: 'outer', tag: 'div', match: { class: 'avatar' }, before: ['AB'], markup: '<div class="avatar" style="background:url(https://x.test/t.png)"><span>AB</span></div>' })
    expect(r.status).toBe('error')
    writeFileSync(path.join(dir, 'index.html'), page('<div id="logo" class="size-10" x-svg="\'/a.svg\'" x-tooltip="\'Logo\'"></div>'))
    r = await structure({ op: 'outer', tag: 'div', match: { id: 'logo', class: 'size-10', 'x-svg': "'/a.svg'", 'x-tooltip': "'Logo'" }, before: [], markup: '<svg viewBox="0 0 4 4" class="size-10"><rect width="4" height="4"></rect></svg>' })
    expect(r.status).toBe('written')
    expect(src('index.html')).toContain(`<svg viewBox="0 0 4 4" class="size-10" id="logo" x-tooltip="'Logo'"><rect`)
    writeFileSync(path.join(dir, 'index.html'), page('<label for="e"><span>Email</span><input id="e"></label>'))
    r = await structure({ op: 'label', tag: 'input', match: { id: 'e' }, before: [], position: 'beside', text: 'Email' })
    expect(src('index.html')).toContain('<label for="e"><data>Email</data><input id="e"></label>')
})

it('turns a button into a link styled as a button, and back', async () => {
    writeFileSync(path.join(dir, 'index.html'), `<!doctype html>\n<html>\n<body>\n  <button class="brand" type="button" popovertarget="menu-1" x-toast="'Hi'">Go</button>\n</body>\n</html>\n`)
    const btn = { tag: 'button', match: { class: 'brand', type: 'button', popovertarget: 'menu-1', 'x-toast': "'Hi'" }, before: ['Go'] }
    let r = await structure({ op: 'linkbutton', ...btn, to: 'a', href: '/about' })
    expect(r.status, r.reason).toBe('written')
    expect(src('index.html')).toContain('<a class="brand" href="/about" role="button">Go</a>')
    expect(r.region).toBe('<a class="brand" href="/about" role="button">Go</a>')
    const link = { tag: 'a', match: { class: 'brand', href: '/about', role: 'button' }, before: ['Go'] }
    expect((await structure({ op: 'linkbutton', ...link, to: 'a', href: '/x' })).status).toBe('error')
    r = await structure({ op: 'linkbutton', ...link, to: 'button' })
    expect(r.status, r.reason).toBe('written')
    expect(src('index.html')).toContain('<button class="brand">Go</button>')
    expect((await restore({ id: r.undo, back: true })).status).toBe('written')
    expect(src('index.html')).toContain('<a class="brand" href="/about" role="button">Go</a>')
    writeFileSync(path.join(dir, 'index.html'), `<!doctype html>\n<html>\n<body>\n  <button class="brand">Go</button>\n</body>\n</html>\n`)
    writeFileSync(path.join(dir, 'index.html'), `<!doctype html>\n<html>\n<body>\n  <button class="brand" role="menuitem" :href="u">Go</button>\n</body>\n</html>\n`)
    r = await structure({ op: 'linkbutton', tag: 'button', match: { class: 'brand', role: 'menuitem', ':href': 'u' }, before: ['Go'], to: 'a', href: '/x' })
    expect(src('index.html')).toContain('<a class="brand" href="/x" role="button">Go</a>')
    writeFileSync(path.join(dir, 'index.html'), `<!doctype html>\n<html>\n<body>\n  <button class="brand">Go</button>\n</body>\n</html>\n`)
    for (const href of ['javascript:alert(1)', '"><script>x</script>'])
        expect((await structure({ op: 'linkbutton', tag: 'button', match: { class: 'brand' }, before: ['Go'], to: 'a', href })).status).toBe('error')
})

const first = { tag: 'p', match: { class: 'lead' }, before: ['One'], nth: 0, count: 2 }
const title = { tag: 'h1', match: {}, before: ['Title'] }
const group = (op, items, extra = {}) => structure({ op, group: true, items: items.map(i => ({ page: '/', ...i })), ...extra })

it('changes several selected elements as one, with one undo', async () => {
    let r = await group('delete', [first, second])
    expect(r.status).toBe('written')
    expect(src('index.html')).toContain('<h1>Title</h1>\n  </section>')
    expect((await restore({ id: r.undo, back: true })).status).toBe('written')
    expect(src('index.html')).toBe(PAGE)

    r = await group('duplicate', [first, second])
    expect(src('index.html')).toContain('<p class="lead">One</p>\n    <p class="lead">One</p>\n    <p class="lead">Two</p>\n    <p class="lead">Two</p>\n  </section>')
    await restore({ id: r.undo, back: true })

    r = await group('lock', [title, second], { locked: true })
    expect(src('index.html')).toContain('<h1 data-locked>Title</h1>')
    expect(src('index.html')).toContain('<p class="lead" data-locked>Two</p>')
    await restore({ id: r.undo, back: true })

    r = await group('classes', [title, first, second], { classes: { add: ['text-brand'], remove: [] } })
    expect(src('index.html')).toContain('<h1 class="text-brand">Title</h1>')
    expect(src('index.html')).toContain('<p class="lead text-brand">Two</p>')
    r = await group('classes', [first, second], { classes: { add: [], remove: ['lead'] } })
    expect(src('index.html')).toContain('<p class="text-brand">One</p>')
    r = await group('classes', [title, { tag: 'p', match: { class: 'text-brand' }, before: ['Two'] }], { classes: { add: ['text-muted'], remove: ['text-brand', 'lead'] } })
    expect(src('index.html')).toContain('<h1 class="text-muted">Title</h1>')
    expect(src('index.html')).toContain('<p class="text-muted">Two</p>')
    expect(src('index.html')).not.toMatch(/data-pe-/)
})

it('moves, copies and cuts several elements together', async () => {
    let r = await group('move', [first, second], { target: { page: '/', ...title }, where: 'before' })
    expect(r.status).toBe('written')
    expect(src('index.html')).toContain('<section class="hero p-4">\n    <p class="lead">One</p>\n    <p class="lead">Two</p>\n    <h1>Title</h1>\n  </section>')
    await restore({ id: r.undo, back: true })
    expect(src('index.html')).toBe(PAGE)

    const c = await group('copy', [title, second])
    expect(c.status).toBe('ok'); expect(c.markup).toBe('<h1>Title</h1>\n    <p class="lead">Two</p>')
    r = await structure({ op: 'paste', clip: c.clip, tag: 'ul', match: {}, before: [] })
    expect(src('index.html')).toContain('</ul>\n  <h1>Title</h1>\n  <p class="lead">Two</p>\n  <x-card>')
    writeFileSync(path.join(dir, 'index.html'), PAGE)

    r = await group('cut', [title, first])
    expect(r.clip).toBeTruthy()
    expect(src('index.html')).toContain('<section class="hero p-4">\n    <p class="lead">Two</p>\n  </section>')
    expect(src('index.html')).not.toMatch(/data-pe-/)
})

it('styles and locks an element and one inside it together', async () => {
    let r = await group('classes', [hero, title], { classes: { add: ['text-brand'], remove: [] } })
    expect(r.status).toBe('written')
    expect(src('index.html')).toContain('<section class="hero p-4 text-brand">')
    expect(src('index.html')).toContain('<h1 class="text-brand">Title</h1>')
    await restore({ id: r.undo, back: true })
    r = await group('lock', [hero, title], { locked: true })
    expect(src('index.html')).toMatch(/<section class="hero p-4" data-locked>[\s\S]*<h1 data-locked>Title<\/h1>/)
    await restore({ id: r.undo, back: true })
    expect(src('index.html')).toBe(PAGE)
    expect((await group('lock', [title, title], { locked: true })).reason).toMatch(/picked twice/)
})

it('refuses group changes it can\'t make safely', async () => {
    expect((await group('delete', [hero, title])).reason).toMatch(/inside one another/)
    expect((await group('move', [first, second], { target: { page: '/', ...first }, where: 'inside' })).reason).toMatch(/inside themselves/)
    expect((await group('delete', [title, { tag: 'li', match: { class: 'item' }, before: [] }])).status).toBe('error')
    expect((await group('delete', [title])).reason).toBe('malformed edit')
    expect((await group('retag', [title, first])).reason).toBe('malformed edit')
    expect(src('index.html')).toBe(PAGE)
})

it('keeps group styles a member already had, and checks group drops and pastes like single ones', async () => {
    writeFileSync(path.join(dir, 'index.html'), PAGE.replace('<h1>Title</h1>', '<h1 class="text-brand">Title</h1>'))
    await group('classes', [{ tag: 'h1', match: { class: 'text-brand' }, before: ['Title'] }, first], { classes: { add: ['text-brand'], remove: ['text-brand'] } })
    expect(src('index.html')).toContain('<h1 class="text-brand">Title</h1>')
    expect(src('index.html')).toContain('<p class="lead text-brand">One</p>')
    writeFileSync(path.join(dir, 'index.html'), PAGE)

    expect((await group('move', [first, second], { target: { page: '/', tag: 'x-card', match: {}, before: [], instance: { name: 'card', nth: 0 } }, where: 'inside' })).status).toBe('error')
    expect((await group('move', [first, second], { target: { page: '/', ...title }, where: 'inside' })).reason).toMatch(/can't hold/)
    expect(src('index.html')).toBe(PAGE)

    const c = await group('copy', [title, first])
    writeFileSync(path.join(dir, 'index.html'), PAGE.replace('<ul>', '<ul>\n    <li class="x">A</li>'))
    expect((await structure({ op: 'paste', clip: c.clip, tag: 'li', match: { class: 'x' }, before: ['A'] })).status).toBe('error')
})

it('gives a copy new ids without touching other attributes that hold the same word', async () => {
    const page = (body) => `<!doctype html>\n<html>\n<body>\n${body}\n</body>\n</html>\n`
    writeFileSync(path.join(dir, 'index.html'), page('  <label class="f" for="email">Email <input id="email" type="email" name="email" placeholder="email" aria-describedby="hint email"></label>'))
    let r = await structure({ op: 'duplicate', tag: 'label', match: { class: 'f', for: 'email' }, before: ['Email'] })
    expect(r).toMatchObject({ status: 'written' })
    expect(src('index.html')).toMatch(/\n  <label class="f" for="(email-[0-9a-f]{4})">Email <input id="\1" type="email" name="email" placeholder="email" aria-describedby="hint \1"><\/label>\n<\/body>/)
    writeFileSync(path.join(dir, 'index.html'), page('  <section id="hero" class="hero dark" @click="hero = true"><a href="#hero">Top</a><div id=\'m1\'>M</div><button x-dropdown.hover="m1">Go</button></section>'))
    r = await structure({ op: 'duplicate', tag: 'section', match: { id: 'hero', class: 'hero dark', '@click': 'hero = true' }, before: ['Top', 'M', 'Go'] })
    expect(r.status).toBe('written')
    expect(src('index.html')).toMatch(/\n  <section id="(hero-[0-9a-f]{4})" class="hero dark" @click="hero = true"><a href="#\1">Top<\/a><div id='(m1-[0-9a-f]{4})'>M<\/div><button x-dropdown.hover="\2">Go<\/button><\/section>\n<\/body>/)
})
