/**
 * Preview editing: /__edit/text finds the clicked element in the page or a component
 * file by its text runs and rewrites only the runs that changed.
 */
import { it, expect, beforeAll, afterAll, beforeEach } from 'vitest'
import { spawn } from 'node:child_process'
import { mkdtempSync, writeFileSync, readFileSync, rmSync, mkdirSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'path'
import { fileURLToPath } from 'url'

const SERVE = path.join(path.dirname(fileURLToPath(import.meta.url)), '../packages/run/serve.mjs')
const PAGE = `<!doctype html>
<html>
<body>
  <h1>
    Publish &amp; share
  </h1>
  <p>Read the <a href="/docs">docs</a> first.<!-- note --> Then build.</p>
  <button>Learn more</button>
  <button>Learn more</button>
  <p x-text="title">Fallback</p>
  <p>Price&nbsp;list</p>
  <x-card></x-card>
</body>
</html>
`
const MD = '# Setup\n\nOpen Manifest X and select **Finish setup**, then\nconnect Manifest.\n\nRepeat me. Repeat me.\n'
const FILES = {
    'index.html': PAGE, 'components/card.html': '<div>\n  <h2>Card title</h2>\n</div>\n', 'articles/setup.md': MD,
    'data/team.json': '[{"id":1,"bio":"Builds \\"things\\" daily"}]\n', 'data/products.csv': 'id,name\n1,"Blue mug"\n2,Red cup\n',
    'locales/en.yaml': 'hero:\n  title: Build faster\n'
}
let dir, port, token

const start = (args, at = dir) => new Promise((resolve, reject) => {
    const ask = 49000 + Math.floor(Math.random() * 900)
    const proc = spawn(process.execPath, [SERVE, at, '--no-open', '--no-idle-shutdown', '--port', String(ask), ...args], { stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, XDG_CONFIG_HOME: path.join(at, '.cfg-none'), MANIFEST_API_URL: 'http://127.0.0.1:9' } })
    let out = ''
    const t = setTimeout(() => reject(new Error('server did not start: ' + out)), 10000)
    const scan = c => { out += c; const m = out.match(/running at http:\/\/localhost:(\d+)/); if (m) { clearTimeout(t); resolve({ proc, port: +m[1] }) } }
    proc.stdout.on('data', scan); proc.stderr.on('data', scan)
})
let server
beforeAll(async () => {
    process.env.MNFST_EDITOR = 'true'
    process.env.MNFST_PLAN_CHECK = '0'
    dir = mkdtempSync(path.join(tmpdir(), 'mnfst-preview-edit-'))
    writeFileSync(path.join(dir, 'manifest.json'), '{"name":"p"}')
    for (const [f, t] of Object.entries(FILES)) { mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); writeFileSync(path.join(dir, f), t) }
    server = await start(['--edit']); port = server.port
    const html = await fetch(`http://localhost:${port}/`).then(r => r.text())
    token = html.match(/__mnfst_preview_edit__\.js" data-token="([0-9a-f]+)"/)[1]
}, 15000)
afterAll(() => { try { server.proc.kill() } catch { } try { rmSync(dir, { recursive: true, force: true }) } catch { } })
beforeEach(() => { for (const [f, t] of Object.entries(FILES)) writeFileSync(path.join(dir, f), t) })

const src = (f) => readFileSync(path.join(dir, f), 'utf8')
const call = (route) => (body, headers = {}) => fetch(`http://localhost:${port}/__edit/${route}`, {
    method: 'POST', body: JSON.stringify({ page: '/', ...body }),
    headers: { 'Content-Type': 'application/json', Origin: `http://localhost:${port}`, 'X-Manifest-Edit': token, ...headers }
}).then(async r => r.status === 200 ? r.json() : r.status)
const edit = call('text'), locate = call('locate'), open = call('open')

it('injects the editor script with a per-run token, and serves it', async () => {
    expect(token).toMatch(/^[0-9a-f]{32}$/)
    const js = await fetch(`http://localhost:${port}/__mnfst_preview_edit__.js`)
    expect(js.status).toBe(200)
    expect(await js.text()).toContain('X-Manifest-Edit')
})

it('rewrites a heading, keeping its whitespace and re-escaping the text', async () => {
    const r = await edit({ tag: 'h1', before: ['\n    Publish & share\n  '], after: ['\n    Publish & ship\n  '] })
    expect(r).toMatchObject({ status: 'written', file: 'index.html' })
    expect(src('index.html')).toBe(PAGE.replace('Publish &amp; share', 'Publish &amp; ship'))
})

it('rewrites only the changed run around inline children and comments', async () => {
    const before = ['Read the ', 'docs', ' first.', ' Then build.']
    const r = await edit({ tag: 'p', before, after: ['Read the ', 'guide', ' first.', ' Then build.'] })
    expect(r.status).toBe('written')
    expect(src('index.html')).toBe(PAGE.replace('>docs</a>', '>guide</a>'))
})

it('keeps &nbsp; where the source had it', async () => {
    const r = await edit({ tag: 'p', before: ['Price list'], after: ['Price sheet'] })
    expect(r.status).toBe('written')
    expect(src('index.html')).toContain('<p>Price&nbsp;sheet</p>')
})

it('writes text that lives in a component file', async () => {
    const r = await edit({ tag: 'h2', before: ['Card title'], after: ['Card heading'] })
    expect(r).toMatchObject({ status: 'written', file: 'components/card.html' })
    expect(src('components/card.html')).toContain('<h2>Card heading</h2>')
})

it('tells duplicates apart by their order on the page', async () => {
    const r = await edit({ tag: 'button', before: ['Learn more'], after: ['Read on'], nth: 1, count: 2 })
    expect(r.status).toBe('written')
    expect(src('index.html')).toContain('<button>Learn more</button>\n  <button>Read on</button>')
    writeFileSync(path.join(dir, 'index.html'), PAGE)
    expect((await edit({ tag: 'button', before: ['Learn more'], after: ['Read on'], nth: 0, count: 3 })).status).toBe('error')
    expect(src('index.html')).toBe(PAGE)
})

it('refuses text bound to data, text not in the source, and formatting changes', async () => {
    expect((await edit({ tag: 'p', before: ['Fallback'], after: ['New'] })).status).toBe('error')
    expect((await edit({ tag: 'p', before: ['Not here'], after: ['New'] })).reason).toMatch(/wasn't found/)
    expect((await edit({ tag: 'p', before: ['a', 'b'], after: ['ab'] })).reason).toMatch(/not formatting/)
    expect(src('index.html')).toBe(PAGE)
})

it('refuses requests without the token or from another origin', async () => {
    const body = { tag: 'h2', before: ['Card title'], after: ['Owned'] }
    expect(await edit(body, { 'X-Manifest-Edit': 'nope' })).toBe(403)
    expect(await edit(body, { Origin: 'https://evil.example' })).toBe(403)
    expect(src('components/card.html')).toBe(FILES['components/card.html'])
})

it('is off without --edit', async () => {
    const other = mkdtempSync(path.join(tmpdir(), 'mnfst-preview-edit-off-'))
    writeFileSync(path.join(other, 'index.html'), PAGE)
    const off = await start([], other)
    try {
        const html = await fetch(`http://localhost:${off.port}/`).then(r => r.text())
        expect(html).not.toContain('__mnfst_preview_edit__')
        expect((await fetch(`http://localhost:${off.port}/__edit/text`, { method: 'POST' })).status).toBe(404)
    } finally { off.proc.kill(); rmSync(other, { recursive: true, force: true }) }
}, 15000)

it('writes markdown text, across a wrapped line, escaping new markdown characters', async () => {
    const r = await edit({ tag: 'li', before: ['Open Manifest X and select ', 'Finish setup', ', then connect Manifest.'], after: ['Open Manifest X and select ', 'Finish setup', ', then sign in to Manifest_now.'] })
    expect(r).toMatchObject({ status: 'written', file: 'articles/setup.md' })
    expect(src('articles/setup.md')).toBe(MD.replace(', then\nconnect Manifest.', ', then sign in to Manifest\\_now.'))
})

it('writes JSON, CSV and YAML values in their own escaping', async () => {
    expect((await edit({ tag: 'p', before: ['Builds "things" daily'], after: ['Ships "things" daily'] })).file).toBe('data/team.json')
    expect(JSON.parse(src('data/team.json'))[0].bio).toBe('Ships "things" daily')
    expect((await edit({ tag: 'td', before: ['Red cup'], after: ['Green cup'] })).file).toBe('data/products.csv')
    expect(src('data/products.csv')).toContain('2,Green cup')
    expect((await edit({ tag: 'td', before: ['Blue mug'], after: ['Mug, blue'] })).status).toBe('error')
    expect((await edit({ tag: 'h1', before: ['Build faster'], after: ['Build sooner'] })).file).toBe('locales/en.yaml')
    expect(src('locales/en.yaml')).toContain('title: Build sooner')
})

it('refuses text that appears more than once across files', async () => {
    const r = await edit({ tag: 'p', before: ['Repeat me.'], after: ['Once.'] })
    expect(r.reason).toMatch(/appears 2 times/)
    expect(src('articles/setup.md')).toBe(MD)
})

it('reports the line saved and, for component files, the component name', async () => {
    const h = await edit({ tag: 'h1', before: ['\n    Publish & share\n  '], after: ['\n    Publish & ship\n  '] })
    expect(h).toMatchObject({ file: 'index.html', line: 4, component: null })
    const c = await edit({ tag: 'h2', before: ['Card title'], after: ['Card name'] })
    expect(c).toMatchObject({ file: 'components/card.html', line: 2, component: 'card' })
    const m = await edit({ tag: 'p', before: ['connect Manifest.'], after: ['link Manifest.'] })
    expect(m).toMatchObject({ file: 'articles/setup.md', line: 4 })
})

it('locates text before it is edited, without writing', async () => {
    expect(await locate({ tag: 'h2', before: ['Card title'] })).toMatchObject({ status: 'ok', files: ['components/card.html'], line: 2 })
    expect(await locate({ tag: 'td', before: ['Red cup'] })).toMatchObject({ status: 'ok', files: ['data/products.csv'], line: 3 })
    expect(await locate({ tag: 'p', before: ['Fallback'] })).toMatchObject({ status: 'error', reason: expect.stringMatching(/wasn't found/) })
    expect(await locate({ tag: 'span', before: ['Repeat me.'] })).toMatchObject({ status: 'error', reason: expect.stringMatching(/appears 2 times/) })
    expect(src('components/card.html')).toBe(FILES['components/card.html'])
})

it('opens project files in the editor, and nothing outside the project', async () => {
    expect(await open({ file: 'components/card.html', line: 2 })).toMatchObject({ status: 'ok', editor: 'true' })
    expect(await open({ file: '../../etc/passwd' })).toMatchObject({ status: 'error' })
    expect(await open({ file: 'missing.html' })).toMatchObject({ status: 'error' })
    expect(await open({ file: 'index.html' }, { 'X-Manifest-Edit': 'nope' })).toBe(403)
})

it('reports where the project is hosted, from the project record or .mcp.json, and nothing unsafe', async () => {
    const info = async (files) => {
        const at = mkdtempSync(path.join(tmpdir(), 'mnfst-preview-edit-project-'))
        writeFileSync(path.join(at, 'index.html'), '<html><body><p>Hi</p></body></html>')
        for (const [f, body] of Object.entries(files)) writeFileSync(path.join(at, f), body)
        const s = await start(['--edit'], at)
        try {
            const tag = (await fetch(`http://localhost:${s.port}/`).then(r => r.text())).match(/<script src="\/__mnfst_preview_edit__\.js"[^>]*>/)[0]
            const token = tag.match(/data-token="(\w+)"/)[1]
            const origin = `http://localhost:${s.port}`
            expect((await fetch(`${origin}/__edit/project`, { method: 'POST', headers: { Origin: origin }, body: '{}' })).status).toBe(403)
            const r = await fetch(`${origin}/__edit/project`, { method: 'POST', headers: { Origin: origin, 'X-Manifest-Edit': token }, body: '{}' }).then(r => r.json())
            expect(r.elements.groups).toEqual(['Containers', 'Text', 'Media', 'Forms', 'Menus'])
            expect(r.elements.items.some(m => m.key === 'accordions' && m.group === 'Menus')).toBe(true)
            delete r.elements
            expect([null, true, false, 'off']).toContain(r.usage)
            delete r.usage
            expect(typeof r.name).toBe('string')
            if (r.name === path.basename(at)) delete r.name
            return r
        }
        finally { s.proc.kill(); rmSync(at, { recursive: true, force: true }) }
    }
    const mcp = (id) => JSON.stringify({ mcpServers: { manifest: { type: 'http', url: 'https://mcp.manifestx.dev/mcp', headers: { 'X-Manifest-Project': id } } } })
    expect(await info({ 'CLAUDE.md': '<!-- manifest:project -->\n- **Name:** Kiln and Tide\n<!-- /manifest:project -->\n' })).toEqual({ name: 'Kiln and Tide' })
    expect(await info({ 'manifest.json': '{"name":"From manifest"}' })).toEqual({ name: 'From manifest' })
    expect(await info({ 'CLAUDE.md': '# Notes\n\n<!-- manifest:project -->\n## Manifest project\n\n- **Hosting:** Manifest managed\n- **Project id:** proj_abc-1\n- **Staging URL:** https://abc-staging.manifestx.ai\n- **Production URL:** <https://abc.example.com>\n<!-- /manifest:project -->\n' }))
        .toEqual({ hosting: 'Manifest managed', project: 'proj_abc-1', staging: 'https://abc-staging.manifestx.ai/', live: 'https://abc.example.com/' })
    expect(await info({ 'AGENTS.md': '# Project\n\n- **Hosting:** Own host via GitHub\n- **Staging URL:** javascript:alert(1)\n', '.mcp.json': mcp('proj_x') }))
        .toEqual({ hosting: 'Own host via GitHub', project: 'proj_x' })
    expect(await info({ '.mcp.json': mcp('"><script>alert(1)</script>') })).toEqual({})
    expect(await info({})).toEqual({})
}, 60000)

it('saves text that also appears in another file to the file the element came from', async () => {
    const at = mkdtempSync(path.join(tmpdir(), 'mnfst-preview-edit-scope-'))
    mkdirSync(path.join(at, 'components'))
    writeFileSync(path.join(at, 'manifest.json'), '{"components":["components/card.html"]}')
    writeFileSync(path.join(at, 'index.html'), '<html><body><h3>Same</h3><x-card></x-card><x-card></x-card></body></html>')
    writeFileSync(path.join(at, 'components/card.html'), '<article><h3>Same</h3></article>')
    const s = await start(['--edit'], at)
    try {
        const origin = `http://localhost:${s.port}`
        const token = (await fetch(`${origin}/`).then(r => r.text())).match(/data-token="(\w+)"/)[1]
        const send = (b) => fetch(`${origin}/__edit/text`, { method: 'POST', headers: { Origin: origin, 'X-Manifest-Edit': token, 'Content-Type': 'application/json' }, body: JSON.stringify({ page: '/', tag: 'h3', before: ['Same'], ...b }) }).then(r => r.json())
        expect((await send({ after: ['X'], nth: 1, count: 3 })).status).toBe('error')
        expect(await send({ after: ['Card'], nth: 1, count: 3, scope: 'card', snth: 0, scount: 1 })).toMatchObject({ status: 'written', file: 'components/card.html' })
        expect(readFileSync(path.join(at, 'components/card.html'), 'utf8')).toBe('<article><h3>Card</h3></article>')
        expect(await send({ after: ['Page'], nth: 0, count: 1, scope: '', snth: 0, scount: 1 })).toMatchObject({ status: 'written', file: 'index.html' })
        expect(readFileSync(path.join(at, 'index.html'), 'utf8')).toContain('<h3>Page</h3><x-card>')
        expect((await send({ before: ['Page'], after: ['Y'], nth: 0, count: 1, scope: 'card', snth: 0, scount: 2 })).status).toBe('written')
    }
    finally { s.proc.kill(); rmSync(at, { recursive: true, force: true }) }
}, 30000)

it('saves a component copy\'s words, links and styles on that copy, with apply and reset', async () => {
    const at = mkdtempSync(path.join(tmpdir(), 'mnfst-preview-edit-copy-'))
    mkdirSync(path.join(at, 'components'))
    writeFileSync(path.join(at, 'manifest.json'), '{"components":["components/card.html"]}')
    writeFileSync(path.join(at, 'index.html'), '<html><body><x-card></x-card><x-card></x-card></body></html>')
    const CARD = '<article class="p-4"><h3>Title</h3><a href="/a">More</a></article>'
    writeFileSync(path.join(at, 'components/card.html'), CARD)
    const s = await start(['--edit'], at)
    try {
        const origin = `http://localhost:${s.port}`
        const token = (await fetch(`${origin}/`).then(r => r.text())).match(/data-token="(\w+)"/)[1]
        const post = (route, b) => fetch(`${origin}/__edit/${route}`, { method: 'POST', headers: { Origin: origin, 'X-Manifest-Edit': token, 'Content-Type': 'application/json' }, body: JSON.stringify({ page: '/', ...b }) }).then(r => r.json())
        const card = () => readFileSync(path.join(at, 'components/card.html'), 'utf8'), page = () => readFileSync(path.join(at, 'index.html'), 'utf8')
        const second = { instance: { name: 'card', nth: 1, count: 2 } }
        expect(await post('copy', { ...second, op: 'set', kind: 'text', tag: 'h3', tnth: 0, tcount: 1, value: 'Second' })).toMatchObject({ status: 'written', prop: 'heading', from: null })
        expect(card()).toContain(`<h3 x-text="$modify('heading')">Title</h3>`)
        expect(page()).toBe('<html><body><x-card></x-card><x-card heading="Second"></x-card></body></html>')
        expect((await post('copy', { ...second, op: 'set', kind: 'text', tag: 'h3', tnth: 0, tcount: 1, value: '<strong>Bold</strong> $5' })).prop).toBe('heading')
        expect(card()).toContain(`<h3 x-html="$modify('heading')">`)
        expect((await post('copy', { ...second, op: 'set', kind: 'text', tag: 'h3', tnth: 0, tcount: 1, value: '$5 off' })).from).toBe('<strong>Bold</strong> $5')
        expect(page()).toContain(`:heading="'$5 off'"`)
        expect((await post('copy', { ...second, op: 'set', kind: 'href', tag: 'a', tnth: 0, tcount: 1, value: 'javascript:alert(1)' })).status).toBe('error')
        expect((await post('copy', { ...second, op: 'set', kind: 'href', tag: 'a', tnth: 0, tcount: 1, value: '/b' })).prop).toBe('link')
        expect((await post('copy', { ...second, op: 'set', kind: 'text', tag: 'h3', tnth: 0, tcount: 2, value: 'X' })).status).toBe('error')
        expect((await post('attr', { ...second, tag: 'article', match: { class: 'p-4' }, set: {}, classes: { add: ['shadow'], remove: [] } })).status).toBe('written')
        expect((await post('attr', { ...second, tag: 'article', match: { class: 'p-4 shadow' }, set: {}, classes: { add: [], remove: ['p-4'] } })).status).toBe('error')
        expect(page()).toContain('class="shadow"')
        expect(await post('copy', { ...second, op: 'prop', prop: 'link', value: null })).toMatchObject({ status: 'written' })
        expect(page()).not.toContain('link=')
        expect(await post('copy', { ...second, op: 'apply' })).toMatchObject({ status: 'written', props: { heading: '$5 off' } })
        expect(card()).toContain('>$5 off</h3>')
        expect(page()).toBe('<html><body><x-card></x-card><x-card class="shadow"></x-card></body></html>')
        expect((await post('copy', { ...second, op: 'reset' })).status).toBe('noop')
        await post('copy', { ...second, op: 'set', kind: 'text', tag: 'h3', tnth: 0, tcount: 1, value: 'Again' })
        expect(await post('copy', { ...second, op: 'reset' })).toMatchObject({ status: 'written', props: { heading: 'Again' } })
        expect(page()).toBe('<html><body><x-card></x-card><x-card class="shadow"></x-card></body></html>')
    }
    finally { s.proc.kill(); rmSync(at, { recursive: true, force: true }) }
}, 30000)

it('keeps per-copy edits safe: apply, undo values, shared sinks and names', async () => {
    const at = mkdtempSync(path.join(tmpdir(), 'mnfst-preview-edit-copy2-'))
    mkdirSync(path.join(at, 'components'))
    writeFileSync(path.join(at, 'manifest.json'), '{"components":["components/card.html"]}')
    const PAGE = '<html><body><x-card></x-card><x-card label="x"></x-card></body></html>'
    const CARD = '<article><img src="/a.png" alt="A"><p>Hi <a href="/a">more</a> now</p><h3>T</h3></article>'
    writeFileSync(path.join(at, 'index.html'), PAGE); writeFileSync(path.join(at, 'components/card.html'), CARD)
    const s = await start(['--edit'], at)
    try {
        const origin = `http://localhost:${s.port}`
        const token = (await fetch(`${origin}/`).then(r => r.text())).match(/data-token="(\w+)"/)[1]
        const post = (b) => fetch(`${origin}/__edit/copy`, { method: 'POST', headers: { Origin: origin, 'X-Manifest-Edit': token, 'Content-Type': 'application/json' }, body: JSON.stringify({ page: '/', ...b }) }).then(r => r.json())
        const reset = () => { writeFileSync(path.join(at, 'index.html'), PAGE); writeFileSync(path.join(at, 'components/card.html'), CARD) }
        const card = () => readFileSync(path.join(at, 'components/card.html'), 'utf8'), page = () => readFileSync(path.join(at, 'index.html'), 'utf8')
        const first = { instance: { name: 'card', nth: 0, count: 2 } }, second = { instance: { name: 'card', nth: 1, count: 2 } }
        reset()
        // Apply: two attributes on one element, and an element inside rich text
        await post({ ...first, op: 'set', kind: 'src', tag: 'img', tnth: 0, tcount: 1, value: '/a-very-long-name.png' })
        await post({ ...first, op: 'set', kind: 'alt', tag: 'img', tnth: 0, tcount: 1, value: 'Desc' })
        await post({ ...first, op: 'set', kind: 'href', tag: 'a', tnth: 0, tcount: 1, value: '/b' })
        await post({ ...first, op: 'set', kind: 'text', tag: 'p', tnth: 0, tcount: 1, value: 'Bye <em>there</em> now' })
        expect((await post({ ...first, op: 'apply' })).status).toBe('written')
        expect(card()).toMatch(/^<article><img src="\/a-very-long-name\.png" alt="Desc" :src="\$modify\('image'\)" :alt="\$modify\('image-description'\)"><p x-html="\$modify\('text'\)">Bye <em>there<\/em> now<\/p><h3>T<\/h3><\/article>$/)
        // Undo/redo values are checked like edits
        reset()
        await post({ ...first, op: 'set', kind: 'href', tag: 'a', tnth: 0, tcount: 1, value: '/b' })
        expect((await post({ ...first, op: 'prop', prop: 'link', value: 'javascript:alert(1)' })).status).toBe('error')
        await post({ ...first, op: 'set', kind: 'text', tag: 'h3', tnth: 0, tcount: 1, value: '<b>B</b>' })
        expect((await post({ ...first, op: 'prop', prop: 'heading', value: '<img src=x onerror=alert(1)>' })).status).toBe('error')
        expect((await post({ ...first, op: 'prop', prop: 'heading', value: '<i onclick="x()">I</i>' })).status).toBe('error')
        expect(await post({ ...first, op: 'prop', prop: 'heading', value: '<i>I</i>' })).toMatchObject({ status: 'written' })
        expect(page()).not.toContain('onerror')
        // Entities: stored decoded, returned for redo
        expect((await post({ ...second, op: 'set', kind: 'text', tag: 'h3', tnth: 0, tcount: 1, value: 'Tom &amp; Jerry' })).value).toBe('Tom &amp; Jerry')
        // Elements inside replaced content can't be targeted
        await post({ ...first, op: 'set', kind: 'text', tag: 'p', tnth: 0, tcount: 1, value: '<em>New</em>' })
        expect((await post({ ...second, op: 'set', kind: 'href', tag: 'a', tnth: 0, tcount: 1, value: '/c' })).status).toBe('error')
        // Plain text in another copy blocks turning a text sink into rich text; a rich sink is never turned back
        reset()
        await post({ ...first, op: 'set', kind: 'text', tag: 'h3', tnth: 0, tcount: 1, value: 'a &lt;b&gt; c' })
        expect((await post({ ...second, op: 'set', kind: 'text', tag: 'h3', tnth: 0, tcount: 1, value: '<b>Rich</b>' })).status).toBe('error')
        expect(card()).toContain(`x-text="$modify('heading')"`)
        // Copies on other pages count too
        writeFileSync(path.join(at, 'about.html'), '<html><body><x-card heading="a &lt;b&gt; c"></x-card></body></html>')
        await post({ ...first, op: 'prop', prop: 'heading', value: null })
        expect((await post({ ...first, op: 'set', kind: 'text', tag: 'h3', tnth: 0, tcount: 1, value: '<b>Rich</b>' })).status).toBe('error')
        rmSync(path.join(at, 'about.html'))
        // New names avoid attributes on any copy's tag
        expect((await post({ ...first, op: 'set', kind: 'text', tag: 'p', tnth: 0, tcount: 1, value: 'Plain' })).prop).toBe('text')
        reset()
        writeFileSync(path.join(at, 'components/card.html'), '<article><button>Go</button></article>')
        expect((await post({ ...first, op: 'set', kind: 'text', tag: 'button', tnth: 0, tcount: 1, value: 'Stop' })).prop).toBe('label-2')
        // Data-bound props aren't overwritten
        writeFileSync(path.join(at, 'index.html'), `<html><body><x-card :label-2="item.name"></x-card><x-card label="x"></x-card></body></html>`)
        expect((await post({ ...first, op: 'set', kind: 'text', tag: 'button', tnth: 0, tcount: 1, value: 'Stop' })).status).toBe('error')
        expect((await post({ ...first, op: 'set', kind: 'text', tag: 'button', tnth: 0, tcount: 1, value: '  ' })).status).toBe('error')
    }
    finally { s.proc.kill(); rmSync(at, { recursive: true, force: true }) }
}, 30000)

it('deletes a component: copies become plain markup with their own content, the file and listing go, and undo restores', async () => {
    const at = mkdtempSync(path.join(tmpdir(), 'mnfst-preview-edit-delcomp-'))
    mkdirSync(path.join(at, 'components'))
    const MAN = '{\n  "name": "p",\n  "components": [\n    "components/other.html",\n    "components/card.html"\n  ]\n}\n'
    const PAGE = '<html><body>\n  <x-card></x-card>\n  <x-card heading="Mine" class="shadow"></x-card>\n</body></html>'
    const CARD = '<article class="p-4">\n  <h3 x-text="$modify(\'heading\')">Title</h3>\n</article>'
    writeFileSync(path.join(at, 'manifest.json'), MAN)
    writeFileSync(path.join(at, 'index.html'), PAGE)
    writeFileSync(path.join(at, 'about.html'), '<html><body><x-card></x-card></body></html>')
    writeFileSync(path.join(at, 'components/card.html'), CARD)
    writeFileSync(path.join(at, 'components/other.html'), '<p>Other</p>')
    const s = await start(['--edit'], at)
    try {
        const origin = `http://localhost:${s.port}`
        const token = (await fetch(`${origin}/`).then(r => r.text())).match(/data-token="(\w+)"/)[1]
        const post = (route, b) => fetch(`${origin}/__edit/${route}`, { method: 'POST', headers: { Origin: origin, 'X-Manifest-Edit': token, 'Content-Type': 'application/json' }, body: JSON.stringify({ page: '/', ...b }) }).then(r => r.json())
        const read = (f) => readFileSync(path.join(at, f), 'utf8')
        const r = await post('component', { op: 'delete', name: 'card' })
        expect(r).toMatchObject({ status: 'written', copies: 3 })
        expect(read('index.html')).toBe('<html><body>\n  <article class="p-4">\n    <h3>Title</h3>\n  </article>\n  <article class="p-4 shadow">\n    <h3>Mine</h3>\n  </article>\n</body></html>')
        expect(read('about.html')).toContain('<article class="p-4">')
        expect(existsSync(path.join(at, 'components/card.html'))).toBe(false)
        expect(JSON.parse(read('manifest.json')).components).toEqual(['components/other.html'])
        expect(await post('restore', { id: r.undo, back: true })).toMatchObject({ status: 'written' })
        expect(read('index.html')).toBe(PAGE)
        expect(read('components/card.html')).toBe(CARD)
        expect(read('manifest.json')).toBe(MAN)
        writeFileSync(path.join(at, 'index.html'), '<html><body><x-card :heading="item.name"></x-card></body></html>')
        expect((await post('component', { op: 'delete', name: 'card' })).status).toBe('error')
        expect(existsSync(path.join(at, 'components/card.html'))).toBe(true)
        writeFileSync(path.join(at, 'index.html'), '<html><body><x-card heading="$x.content.title"></x-card></body></html>')
        expect((await post('component', { op: 'delete', name: 'card' })).status).toBe('error')
        writeFileSync(path.join(at, 'index.html'), '<html><body><x-card></x-card></body></html>')
        writeFileSync(path.join(at, 'notes.md'), 'Use <x-card></x-card> here.')
        expect((await post('component', { op: 'delete', name: 'card' })).reason).toMatch(/notes\.md/)
        rmSync(path.join(at, 'notes.md'))
        writeFileSync(path.join(at, 'index.html'), '<html><body><x-card heading=""></x-card></body></html>')
        writeFileSync(path.join(at, 'manifest.json'), '{"components":["./components/card.html","components/other.html"]}')
        expect((await post('component', { op: 'delete', name: 'card' })).status).toBe('written')
        expect(read('index.html')).toContain('<h3>Title</h3>')
        expect(JSON.parse(read('manifest.json')).components).toEqual(['components/other.html'])
    }
    finally { s.proc.kill(); rmSync(at, { recursive: true, force: true }) }
}, 30000)

it('changes words an attribute shows from a declared data file, and nowhere else', async () => {
    writeFileSync(path.join(dir, 'manifest.json'), '{"name":"p","data":{"strings":{"locales":"/data/strings.csv"},"team":"/data/team.json"}}')
    writeFileSync(path.join(dir, 'data/strings.csv'), 'key,en,fr\nsave,Save it,Enregistrer\n')
    const data = (before, after) => edit({ tag: 'button', before: [before], after: [after], data: true })
    expect(await data('Enregistrer', 'Sauvegarder')).toMatchObject({ status: 'written', file: 'data/strings.csv' })
    expect(src('data/strings.csv')).toBe('key,en,fr\nsave,Save it,Sauvegarder\n')
    expect((await data('Sauvegarder', 'Sauvegarder')).status).toBe('noop')
    expect((await data('Card title', 'Nope')).status).toBe('error')
    expect(src('components/card.html')).toContain('Card title')
    expect((await data('Sauvegarder', '')).status).toBe('error')
    expect((await edit({ tag: 'button', before: ['a', 'b'], after: ['c', 'd'], data: true })).reason).toBe('malformed edit')
    writeFileSync(path.join(dir, 'manifest.json'), '{"name":"p"}')
})

it('undoes a text edit by its snapshot, on the element it changed among look-alikes', async () => {
    const page = '<!doctype html>\n<html>\n<body>\n  <button>Read more</button>\n  <button>Learn more</button>\n  <button>Learn more</button>\n</body>\n</html>\n'
    writeFileSync(path.join(dir, 'index.html'), page)
    const r = await edit({ tag: 'button', before: ['Learn more'], after: ['Read more'], nth: 0, count: 2 })
    expect(r).toMatchObject({ status: 'written', file: 'index.html' })
    expect(r.snap).toMatch(/^s/)
    const sha = (await import('node:crypto')).createHash('sha1').update(readFileSync(path.join(dir, 'index.html'))).digest('hex')
    expect(r.hashes).toEqual({ 'index.html': sha })
    const restore = call('restore')
    const back = await restore({ id: r.snap, back: true })
    expect(back.status).toBe('written')
    expect(back.hashes['index.html']).toMatch(/^[0-9a-f]{40}$/)
    expect(src('index.html')).toBe(page)
    expect((await restore({ id: r.snap })).status).toBe('written')
    expect(src('index.html')).toBe(page.replace('Learn more', 'Read more'))
    // A file changed since, or an unknown snapshot, can never be restored: the answer says so.
    writeFileSync(path.join(dir, 'index.html'), page)
    expect(await restore({ id: r.snap, back: true })).toMatchObject({ status: 'error', gone: true })
    expect(await restore({ id: 'nope', back: true })).toMatchObject({ status: 'error', gone: true })
    // Text found by search (markdown) is snapshotted too.
    const md = await edit({ tag: 'p', before: ['Open Manifest X and select ', 'Finish setup', ', then\nconnect Manifest.'], after: ['Open Manifest X and choose ', 'Finish setup', ', then\nconnect Manifest.'] })
    expect(md.snap).toMatch(/^s/)
    expect((await restore({ id: md.snap, back: true })).status).toBe('written')
    expect(src('articles/setup.md')).toBe(MD)
})
