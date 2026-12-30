/**
 * Preview editing of particular elements: code blocks, select options, tabs, embedded pages,
 * media from files, uploads, and removing a font the bar added.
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
<head>
  <link rel="stylesheet" href="/manifest.theme.css">
</head>
<body>
  <pre x-code="javascript"><code>let a = 1;</code></pre>
  <pre class="plain">not code</pre>
  <select name="size">
    <option value="s">Small</option>
    <option value="m" selected>Medium</option>
    <option value="l">Large</option>
  </select>
  <select name="loop"><template x-for="o in opts"><option x-text="o"></option></template></select>
  <div class="row-wrap gap-2">
    <button x-tab="tab-a">First</button>
    <button x-tab="tab-b">Second</button>
  </div>
  <div id="tab-a" x-tabpanel>First content</div>
  <div id="pane-x" x-tabpanel="settings-panel">Grouped content</div>
  <div class="pane-y wide" x-tabpanel>Class content</div>
  <select name="noted">
    <!-- sizes -->
    <option>One</option>
  </select>
  <iframe title="Embedded page"></iframe>
  <span x-icon="lucide:star"></span>
  <span></span>
  <p class="lead">Words</p>
</body>
</html>
`
const THEME = `:root {
  --font-sans: system-ui;
}
`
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
    dir = mkdtempSync(path.join(tmpdir(), 'mnfst-preview-blocks-'))
    writeFileSync(path.join(dir, 'manifest.json'), '{"name":"p"}')
    writeFileSync(path.join(dir, 'index.html'), PAGE)
    writeFileSync(path.join(dir, 'manifest.theme.css'), THEME)
    server = await start(['--edit']); port = server.port
    token = (await fetch(`http://localhost:${port}/`).then(r => r.text())).match(/__mnfst_preview_edit__\.js" data-token="([0-9a-f]+)"/)[1]
}, 15000)
afterAll(() => { try { server.proc.kill() } catch { } try { rmSync(dir, { recursive: true, force: true }) } catch { } })
beforeEach(() => { writeFileSync(path.join(dir, 'index.html'), PAGE); writeFileSync(path.join(dir, 'manifest.theme.css'), THEME) })

const src = (f) => readFileSync(path.join(dir, f), 'utf8')
const headers = () => ({ 'Content-Type': 'application/json', Origin: `http://localhost:${port}`, 'X-Manifest-Edit': token })
const call = (route) => (body) => fetch(`http://localhost:${port}/__edit/${route}`, { method: 'POST', body: JSON.stringify({ page: '/', ...body }), headers: headers() })
    .then(async r => r.status === 200 ? r.json() : r.status)
const structure = call('structure'), attr = call('attr'), restore = call('restore'), font = call('font')
const upload = (name, bytes, folder = '') => fetch(`http://localhost:${port}/__edit/upload`, {
    method: 'POST', body: bytes,
    headers: { Origin: `http://localhost:${port}`, 'X-Manifest-Edit': token, 'X-File-Name': encodeURIComponent(name), 'X-Folder': encodeURIComponent(folder) }
}).then(r => r.json())
const lead = { tag: 'p', match: { class: 'lead' }, before: ['Words'] }

it('saves a code block\'s words as plain text, escaped, inside its <code>', async () => {
    const pre = { tag: 'pre', match: { 'x-code': 'javascript' }, before: ['let a = 1;'] }
    const r = await structure({ op: 'code', ...pre, text: 'if (a < b && c) {\r\n  go();\n}' })
    expect(r.region).toMatch(/^<pre[^>]*>[\s\S]*go\(\);[\s\S]*<\/pre>$/)
    expect(r.was).toBe('<pre x-code="javascript"><code>let a = 1;</code></pre>')
    expect(r.status).toBe('written')
    expect(src('index.html')).toContain('<pre x-code="javascript"><code>if (a &lt; b &amp;&amp; c) {\n  go();\n}</code></pre>')
    expect((await restore({ id: r.undo, back: true })).status).toBe('written')
    expect(src('index.html')).toBe(PAGE)
    expect((await structure({ op: 'code', ...pre, text: 'let a = 1;' })).status).toBe('noop')
    expect((await structure({ op: 'code', tag: 'pre', match: { class: 'plain' }, before: ['not code'], text: 'x' })).reason).toMatch(/isn't a code block/)
    expect((await structure({ op: 'code', ...pre, text: 5 })).reason).toBe('malformed edit')
})

it('rewrites a select\'s options, keeping each option with its words', async () => {
    const size = { tag: 'select', match: { name: 'size' }, before: ['Small', 'Medium', 'Large'] }
    let r = await structure({ op: 'options', ...size, options: ['Small', 'Large', 'Huge'] })
    expect(r.status).toBe('written')
    expect(src('index.html')).toContain('<select name="size">\n    <option value="s">Small</option>\n    <option value="l">Large</option>\n    <option value="Huge">Huge</option>\n  </select>')
    writeFileSync(path.join(dir, 'index.html'), PAGE)
    r = await structure({ op: 'options', ...size, options: ['Tiny', 'Medium', 'Big & <bold>'] })
    expect(src('index.html')).toContain('<option value="s">Tiny</option>\n    <option value="m" selected>Medium</option>\n    <option value="l">Big &amp; &lt;bold&gt;</option>')
    writeFileSync(path.join(dir, 'index.html'), PAGE)
    expect((await structure({ op: 'options', ...size, options: ['Small', 'Medium', 'Large'] })).status).toBe('noop')
    expect((await structure({ op: 'options', ...size, options: [] })).reason).toBe('malformed edit')
    expect((await structure({ op: 'options', tag: 'select', match: { name: 'noted' }, before: ['One'], options: ['Two'] })).reason).toMatch(/notes in its source/)
    expect((await structure({ op: 'options', tag: 'select', match: { name: 'loop' }, before: [], options: ['A'] })).reason).toMatch(/filled in by the page/)
    expect(src('index.html')).toBe(PAGE)
})

it('finds tab buttons and panels after the tabs module has rewritten them', async () => {
    const r = await attr({ tag: 'button', match: { 'x-on:click': "tab = 'tab-b'", ':aria-selected': "String(tab === 'tab-b')" }, before: ['Second'], set: {}, classes: { add: ['ghost'], remove: [] } })
    expect(r.status).toBe('written')
    expect(src('index.html')).toContain('<button x-tab="tab-b" class="ghost">Second</button>')
    const p = await attr({ tag: 'div', match: { id: 'tab-a', 'x-show': "tab === 'tab-a'", role: 'tabpanel' }, before: ['First content'], set: {}, classes: { add: ['p-4'], remove: [] } })
    expect(p.status).toBe('written')
    expect(src('index.html')).toContain('<div id="tab-a" x-tabpanel class="p-4">First content</div>')
    const g = await attr({ tag: 'div', match: { id: 'pane-x', 'x-show': "tab_settings_panel === 'pane-x'" }, before: ['Grouped content'], set: {}, classes: { add: ['p-2'], remove: [] } })
    expect(g.status).toBe('written')
    const c = await attr({ tag: 'div', match: { class: 'pane-y wide', 'x-show': "tab === 'pane-y'" }, before: ['Class content'], set: {}, classes: { add: ['p-2'], remove: [] } })
    expect(c.status).toBe('written')
    expect(src('index.html')).toContain('<div class="pane-y wide p-2" x-tabpanel>Class content</div>')
    expect((await attr({ tag: 'button', match: { 'x-on:click': "tab = 'tab-z'" }, before: ['Second'], set: {}, classes: { add: ['ghost'], remove: [] } })).status).not.toBe('written')
})

it('sets an embedded page\'s address to a web address or a site page, never script', async () => {
    const frame = { tag: 'iframe', match: { title: 'Embedded page' }, before: [] }
    expect((await attr({ ...frame, set: { src: 'https://example.com/' } })).status).toBe('written')
    expect(src('index.html')).toContain('<iframe title="Embedded page" src="https://example.com/"></iframe>')
    writeFileSync(path.join(dir, 'index.html'), PAGE)
    expect((await attr({ ...frame, set: { src: '/about' } })).status).toBe('written')
    writeFileSync(path.join(dir, 'index.html'), PAGE)
    for (const bad of ['javascript:alert(1)', 'data:text/html,<b>', '//evil.example/x', '/\\evil.example/x', 'https://a\\b'])
        expect((await attr({ ...frame, set: { src: bad } })).status).toBe('error')
    expect((await attr({ ...frame, set: { srcdoc: '<b>' } })).status).toBe('error')
    expect(src('index.html')).toBe(PAGE)
})

it('prefers the element whose directives match over a plain look-alike', async () => {
    const r = await attr({ tag: 'span', match: { 'x-icon': 'lucide:star' }, before: [], set: {}, classes: { add: ['size-6'], remove: [] } })
    expect(r.status).toBe('written')
    expect(src('index.html')).toContain('<span x-icon="lucide:star" class="size-6"></span>\n  <span></span>')
})

it('adds media from files with the right markup, and lays out new selects', async () => {
    const cases = [
        ['video', '/assets/videos/clip.mp4', '<video controls src="/assets/videos/clip.mp4"></video>'],
        ['audio', '/assets/audio/song.mp3', '<audio controls src="/assets/audio/song.mp3"></audio>'],
        ['figure', '/assets/images/a.png', '<figure>\n    <img src="/assets/images/a.png" alt="" class="w-full">\n    <figcaption>Caption</figcaption>\n  </figure>'],
        ['svgs', '/assets/icons/star.svg', `<div class="size-10" x-svg="'/assets/icons/star.svg'"></div>`]
    ]
    for (const [element, file, markup] of cases) {
        writeFileSync(path.join(dir, 'index.html'), PAGE)
        const r = await structure({ op: 'insert', ...lead, where: 'after', kind: 'media', element, src: file })
        expect(r.status, element).toBe('written')
        expect(src('index.html')).toContain('<p class="lead">Words</p>\n  ' + markup)
    }
    writeFileSync(path.join(dir, 'index.html'), PAGE)
    expect((await structure({ op: 'insert', ...lead, where: 'after', kind: 'media', element: 'video', src: '/assets/a.png' })).status).toBe('error')
    expect((await structure({ op: 'insert', ...lead, where: 'after', kind: 'media', element: 'svgs', src: '/assets/a.png' })).status).toBe('error')
    expect(src('index.html')).toBe(PAGE)
    const r = await structure({ op: 'insert', ...lead, where: 'after', element: 'selects' })
    expect(r.markup).toBe('<label>\n  <span>Label</span>\n  <select>\n    <option>Option 1</option>\n    <option>Option 2</option>\n    <option>Option 3</option>\n  </select>\n</label>')
    expect(src('index.html')).toContain('<p class="lead">Words</p>\n  <label>\n    <span>Label</span>\n    <select>\n      <option>Option 1</option>')
})

it('takes images, videos and audio as uploads, and nothing else', async () => {
    const mp4 = await upload('Clip One.mp4', Buffer.from('fake video'), 'assets/videos')
    expect(mp4.status).toBe('ok')
    expect(existsSync(path.join(dir, 'assets/videos'))).toBe(true)
    expect((await upload('song.mp3', Buffer.from('fake audio'), 'assets/audio')).status).toBe('ok')
    expect((await upload('tool.exe', Buffer.from('MZ'), 'assets')).reason).toMatch(/Only images, videos, and audio/)
    expect((await upload('page.html', Buffer.from('<b>'), 'assets')).reason).toMatch(/Only images, videos, and audio/)
})

it('removes a font the bar added once nothing in the theme uses it', async () => {
    mkdirSync(path.join(dir, 'assets/fonts/lora'), { recursive: true })
    writeFileSync(path.join(dir, 'assets/fonts/lora/lora-400.woff2'), 'x')
    const face = `\n@font-face {\n  font-family: 'Lora';\n  src: url('/assets/fonts/lora/lora-400.woff2') format('woff2');\n}\n`
    writeFileSync(path.join(dir, 'manifest.theme.css'), THEME.replace('system-ui', "'Lora', serif") + face)
    expect((await font({ op: 'remove', family: 'Lora' })).status).toBe('noop')
    expect(existsSync(path.join(dir, 'assets/fonts/lora/lora-400.woff2'))).toBe(true)
    writeFileSync(path.join(dir, 'manifest.theme.css'), THEME + face)
    const r = await font({ op: 'remove', family: 'Lora' })
    expect(r.status).toBe('written')
    expect(src('manifest.theme.css')).toBe(THEME)
    expect(existsSync(path.join(dir, 'assets/fonts/lora'))).toBe(false)
    expect((await font({ op: 'remove', family: 'Lora' })).status).toBe('noop')
    expect((await font({ op: 'remove', family: '../x' })).status).toBe('error')
})
