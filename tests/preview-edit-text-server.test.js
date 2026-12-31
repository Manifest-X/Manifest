/**
 * Preview editing: /__edit/text writes each kind of file in that file's own escaping,
 * and only where the text is copy.
 */
import { it, expect, beforeAll, afterAll } from 'vitest'
import { spawn } from 'node:child_process'
import { mkdtempSync, writeFileSync, readFileSync, rmSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'path'
import { fileURLToPath } from 'url'
import yaml from 'js-yaml'

const SERVE = path.join(path.dirname(fileURLToPath(import.meta.url)), '../packages/run/serve.mjs')
let dir, port, token, server

const start = (at) => new Promise((resolve, reject) => {
    const ask = 50000 + Math.floor(Math.random() * 900)
    const proc = spawn(process.execPath, [SERVE, at, '--no-open', '--no-idle-shutdown', '--port', String(ask), '--edit'], { stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, MANIFEST_TELEMETRY: '0', DO_NOT_TRACK: '1', XDG_CONFIG_HOME: path.join(at, '.cfg-none'), MANIFEST_API_URL: 'http://127.0.0.1:9' } })
    let out = ''
    const t = setTimeout(() => reject(new Error('server did not start: ' + out)), 10000)
    const scan = c => { out += c; const m = out.match(/running at http:\/\/localhost:(\d+)/); if (m) { clearTimeout(t); resolve({ proc, port: +m[1] }) } }
    proc.stdout.on('data', scan); proc.stderr.on('data', scan)
})
const put = (f, t) => { mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); writeFileSync(path.join(dir, f), t) }
const src = (f) => readFileSync(path.join(dir, f), 'utf8')
const call = (route) => (body) => fetch(`http://localhost:${port}/__edit/${route}`, {
    method: 'POST', body: JSON.stringify({ page: '/', ...body }),
    headers: { 'Content-Type': 'application/json', Origin: `http://localhost:${port}`, 'X-Manifest-Edit': token }
}).then(r => r.json())
const edit = call('text'), locate = call('locate')
const change = (before, after, tag = 'span') => edit({ tag, before: [before], after: [after] })

beforeAll(async () => {
    process.env.MNFST_EDITOR = 'true'
    process.env.MNFST_PLAN_CHECK = '0'
    dir = mkdtempSync(path.join(tmpdir(), 'mnfst-preview-text-'))
    put('manifest.json', '{"name":"p"}')
    put('index.html', '<!doctype html>\n<html>\n<body>\n  <h1>Home</h1>\n</body>\n</html>\n')
    server = await start(dir); port = server.port
    token = (await fetch(`http://localhost:${port}/`).then(r => r.text())).match(/__mnfst_preview_edit__\.js" data-token="([0-9a-f]+)"/)[1]
}, 15000)
afterAll(() => { try { server.proc.kill() } catch { } try { rmSync(dir, { recursive: true, force: true }) } catch { } })

it('never writes into attributes, scripts or comments of an HTML file', async () => {
    const page = '<div x-data="{ label: \'Save draft\' }"><button x-text="label"></button></div>\n<img alt="Team photo">\n<script>const greeting = \'Hello there\'</script>\n<!-- Old banner -->\n<template><p>Stamped words</p></template>\n<ul><li>Plain &amp; simple words</li></ul>\n'
    put('about.html', page)
    for (const [before, after] of [['Save draft', "Don't save"], ['Team photo', 'The "A" team'], ['Hello there', "It's me"], ['Old banner', 'New banner'], ['Stamped words', 'Other words']]) {
        expect(await change(before, after)).toMatchObject({ status: 'error', reason: expect.stringMatching(/set in code/) })
        expect(await locate({ tag: 'span', before: [before] })).toMatchObject({ status: 'error', reason: expect.stringMatching(/set in code/) })
    }
    expect(src('about.html')).toBe(page)
    expect(await change('Plain & simple words', 'Plain <b> & "simple" words')).toMatchObject({ status: 'written', file: 'about.html' })
    expect(src('about.html')).toBe(page.replace('Plain &amp; simple words', 'Plain &lt;b&gt; &amp; "simple" words'))
    rmSync(path.join(dir, 'about.html'))
})

it('changes whole data values only: no keys, headers, or parts of words', async () => {
    const csv = 'id,name,blurb\n1,Smartphone,"Line one\nwith **bold** words"\n2,Red cup,plain\n', json = '[{"id":1,"role":"Founder","bio":"Builds **things** daily"}]\n'
    put('data/products.csv', csv); put('data/team.json', json)
    expect((await change('name', 'title')).status).toBe('error')
    expect((await change('art', 'design')).status).toBe('error')
    expect((await change('Red', 'Green')).status).toBe('error')
    expect((await change('role', 'job title')).status).toBe('error')
    expect((await change('Found', 'Lost')).status).toBe('error')
    expect(src('data/products.csv')).toBe(csv)
    expect(src('data/team.json')).toBe(json)
    expect(await change('things', 'apps')).toMatchObject({ status: 'written', file: 'data/team.json' })
    expect(JSON.parse(src('data/team.json'))[0]).toEqual({ id: 1, role: 'Founder', bio: 'Builds **apps** daily' })
    expect(await change('bold', 'strong')).toMatchObject({ status: 'written', file: 'data/products.csv' })
    expect(await change('Red cup', 'Green cup')).toMatchObject({ status: 'written' })
    expect(src('data/products.csv')).toBe(csv.replace('bold', 'strong').replace('Red cup', 'Green cup'))
    rmSync(path.join(dir, 'data'), { recursive: true })
})

it('writes YAML in the scalar\'s own quoting, and it still parses', async () => {
    const file = 'locales/en.yaml'
    const base = '# Build faster notes\nhero:\n  title: "Build faster"\n  sub: \'Ship today\'\n  cta: Start now\n  note: Read more # Trailing words\n  count: Three items\n  long: |\n    Block: text "here"\n  tags: [Fast one, Slow one]\n  Key words: yes\nlist:\n  - First point\n  - label: Second point\n    more: Third point\n'
    put(file, base)
    const get = () => yaml.load(src(file))
    expect((await change('Build faster', 'Build "faster" \\now')).file).toBe(file)
    expect(get().hero.title).toBe('Build "faster" \\now')
    expect((await change('Ship today', "Don't wait")).status).toBe('written')
    expect(src(file)).toContain("sub: 'Don''t wait'")
    expect((await change('Start now', 'Start now:')).status).toBe('written')
    expect(get().hero.cta).toBe('Start now:')
    expect((await change('Read more', 'Read: more #1')).status).toBe('written')
    expect(get().hero.note).toBe('Read: more #1')
    expect(src(file)).toContain(' # Trailing words')
    expect((await change('Three items', '3')).status).toBe('written')
    expect(get().hero.count).toBe('3')
    expect((await change('Block: text "here"', "Block: 'new' # text")).status).toBe('written')
    expect(get().hero.long).toBe("Block: 'new' # text\n")
    expect((await change('Fast one', 'Fast, one')).status).toBe('error')
    expect((await change('Fast one', 'Quick one')).status).toBe('written')
    expect(get().hero.tags).toEqual(['Quick one', 'Slow one'])
    expect((await change('First point', "It's - first")).status).toBe('written')
    expect((await change('Second point', '2nd: point')).status).toBe('written')
    expect((await change('Third point', "Third 'point'")).status).toBe('written')
    expect(get().list).toEqual(["It's - first", { label: '2nd: point', more: "Third 'point'" }])
    for (const [before, after] of [['Key words', 'Other words'], ['Trailing words', 'Other words'], ['Build faster notes', 'Other notes'], ['Start', 'Begin']]) expect((await change(before, after)).status).toBe('error')
    expect(get().hero['Key words']).toBe('yes')
    rmSync(path.join(dir, 'locales'), { recursive: true })
})

it('writes markdown front matter as YAML, table cells with their pipes escaped, and code as typed', async () => {
    const file = 'articles/setup.md'
    const md = '---\ntitle: Setup guide\nsummary: "Quick start"\n---\n\n# Welcome aboard\n\n| Plan | Price |\n| --- | --- |\n| Basic | Ten dollars |\n\n```sh\nnpm run build\n```\n\nRun `make site` first, then relax.\n\nClosing words here.\n'
    put(file, md)
    const front = () => yaml.load(src(file).split('---')[1])
    expect((await change('Setup guide', 'Setup: the guide')).file).toBe(file)
    expect(front().title).toBe('Setup: the guide')
    expect((await change('Setup: the guide', 'my_setup')).status).toBe('written')
    expect(front().title).toBe('my_setup')
    expect((await change('Quick start', 'Quick "start"')).status).toBe('written')
    expect(front().summary).toBe('Quick "start"')
    expect((await change('Ten dollars', '10 | 12')).status).toBe('written')
    expect(src(file)).toContain('| Basic | 10 \\| 12 |')
    expect((await change('npm run build', 'npm run build_all')).status).toBe('written')
    expect(src(file)).toContain('```sh\nnpm run build_all\n```')
    expect((await change('make site', 'make my_site')).status).toBe('written')
    expect(src(file)).toContain('Run `make my_site` first')
    expect((await change('Welcome aboard', 'Welcome_aboard')).status).toBe('written')
    expect(src(file)).toContain('# Welcome\\_aboard')
    expect((await change('rela', 'chil')).status).toBe('error')
    expect((await change('Closing words here.', '# 1 pick')).status).toBe('written')
    expect(src(file)).toContain('\n\\# 1 pick\n')
    rmSync(path.join(dir, 'articles'), { recursive: true })
})

it('refuses to save a file that isn\'t UTF-8', async () => {
    const page = Buffer.from('<html><body><h2>Old heading</h2><p>Caf\xE9 cr\xE8me</p></body></html>', 'latin1')
    const data = Buffer.from('[{"name":"Cr\xE8me br\xFBl\xE9e","kind":"Sweet dessert"}]', 'latin1')
    writeFileSync(path.join(dir, 'index.html'), page); put('data/menu.json', data)
    expect(await change('Old heading', 'New heading', 'h2')).toMatchObject({ status: 'error', reason: expect.stringMatching(/UTF-8/) })
    expect(await change('Sweet dessert', 'Dessert')).toMatchObject({ status: 'error', reason: expect.stringMatching(/UTF-8/) })
    expect(readFileSync(path.join(dir, 'index.html')).equals(page)).toBe(true)
    expect(readFileSync(path.join(dir, 'data/menu.json')).equals(data)).toBe(true)
    rmSync(path.join(dir, 'data'), { recursive: true })
})

it('keeps a file\'s CRLF line endings and the entities of text that didn\'t change', async () => {
    const page = '\uFEFF<html>\r\n<body>\r\n  <h1>\r\n    Hello\r\n  </h1>\r\n  <p>&copy; 2026 Acme &mdash; caf&eacute; &lt;b&gt; &#8220;ok&#8221;</p>\r\n</body>\r\n</html>\r\n'
    writeFileSync(path.join(dir, 'index.html'), page)
    expect((await edit({ tag: 'h1', before: ['\n    Hello\n  '], after: ['\n    Hello\n    there\n  '] })).status).toBe('written')
    expect((await change('© 2026 Acme — café <b> “ok”', '© 2027 Acme & co — café <b> “ok”', 'p')).status).toBe('written')
    expect(src('index.html')).toBe(page.replace('Hello', 'Hello\r\n    there').replace('2026 Acme', '2027 Acme &amp; co'))
})

it('keeps a YAML number or boolean unquoted when the new value is the same kind', async () => {
    const file = 'data/site.yaml'
    put(file, 'year: 2024\nlive: true\nprice: 9.5\nname: Brightwater\n')
    expect((await change('2024', '2025')).status).toBe('written')
    expect((await change('true', 'false')).status).toBe('written')
    expect((await change('9.5', '10')).status).toBe('written')
    expect(src(file)).toBe('year: 2025\nlive: false\nprice: 10\nname: Brightwater\n')
    expect(await change('Brightwater', '2030')).toMatchObject({ status: 'written' })
    expect((await change('2025', 'Soon')).status).toBe('written')
    expect(src(file)).toBe('year: Soon\nlive: false\nprice: 10\nname: "2030"\n')
    rmSync(path.join(dir, 'data'), { recursive: true })
})

it('refuses attribute and structure edits to a file that isn\'t UTF-8', async () => {
    const page = Buffer.from('<html>\n<body>\n  <h2 id="t">Old heading</h2>\n  <p>Caf\xE9 menu</p>\n</body>\n</html>\n', 'latin1')
    writeFileSync(path.join(dir, 'index.html'), page)
    const el = { tag: 'h2', match: { id: 't' }, before: ['Old heading'] }
    expect(await call('attr')({ ...el, set: { title: 'Tip' } })).toMatchObject({ status: 'error', reason: expect.stringMatching(/UTF-8/) })
    expect(await call('structure')({ ...el, op: 'duplicate' })).toMatchObject({ status: 'error', reason: expect.stringMatching(/UTF-8/) })
    expect(readFileSync(path.join(dir, 'index.html')).equals(page)).toBe(true)
})

it('escapes a bare & left in the source, so typing after it can\'t make an entity', async () => {
    put('index.html', '<html><body><p>AT&T rocks</p><h3>Fish &</h3></body></html>')
    expect((await change('AT&T rocks', 'AT&lt; rocks', 'p')).status).toBe('written')
    expect((await change('Fish &', 'Fish &copy;', 'h3')).status).toBe('written')
    expect(src('index.html')).toBe('<html><body><p>AT&amp;lt; rocks</p><h3>Fish &amp;copy;</h3></body></html>')
})

it('changes text that follows a \\n escape in JSON and double-quoted YAML', async () => {
    put('data/t.json', '[{"id":1,"bio":"First line\\nSecond line"}]\n'); put('data/y.yaml', 'bio: "Opening words\\nClosing words"\n')
    expect(await change('Second line', 'Another line')).toMatchObject({ status: 'written', file: 'data/t.json' })
    expect(JSON.parse(src('data/t.json'))[0].bio).toBe('First line\nAnother line')
    expect(await change('Closing words', 'Final words')).toMatchObject({ status: 'written', file: 'data/y.yaml' })
    expect(yaml.load(src('data/y.yaml')).bio).toBe('Opening words\nFinal words')
    expect((await change('econd', 'ixth')).status).toBe('error')
    rmSync(path.join(dir, 'data'), { recursive: true })
})

it('quotes a YAML number or flag that would not read back as typed', async () => {
    const file = 'data/site.yaml'
    put(file, 'zip: 90210\nprice: 9.5\nphone: 5551234\nref: 123\nlive: true\nrate: 10.50\n')
    for (const [was, now] of [['90210', '02134'], ['9.5', '10.50'], ['5551234', '+5551234'], ['123', '99999999999999999999'], ['true', 'no']]) expect((await change(was, now)).status).toBe('written')
    expect(src(file)).toBe('zip: "02134"\nprice: "10.50"\nphone: "+5551234"\nref: "99999999999999999999"\nlive: "no"\nrate: 10.50\n')
    expect(yaml.load(src(file))).toMatchObject({ zip: '02134', price: '10.50', phone: '+5551234', ref: '99999999999999999999', live: 'no' })
    put(file, 'rate: 10.50\nhex: 16\n')
    expect((await change('16', '0x10')).status).toBe('written')
    expect((await change('10.50', '12')).status).toBe('written')
    expect(src(file)).toBe('rate: 12\nhex: "0x10"\n')
    rmSync(path.join(dir, 'data'), { recursive: true })
})

it('keeps the entities of unchanged text around a bare &', async () => {
    put('index.html', '<html><body><p>a & b &copy; c</p></body></html>')
    expect((await change('a & b © c', 'a & b © d', 'p')).status).toBe('written')
    expect(src('index.html')).toBe('<html><body><p>a &amp; b &copy; d</p></body></html>')
})
