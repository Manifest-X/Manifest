/**
 * Preview editing: the dev server's request plumbing. Bad URLs, body decoding and size
 * limits, dotfiles, missing assets, the live-reload stream, and reuse of a running server.
 */
import { it, expect, beforeAll, afterAll } from 'vitest'
import { spawn } from 'node:child_process'
import { connect } from 'node:net'
import { get } from 'node:http'
import { mkdtempSync, writeFileSync, readFileSync, rmSync, mkdirSync, symlinkSync, appendFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'path'
import { fileURLToPath } from 'url'

const SERVE = path.join(path.dirname(fileURLToPath(import.meta.url)), '../packages/run/serve.mjs')
const PAGE = '<!doctype html>\n<html>\n<body>\n  <h1>Title</h1>\n</body>\n</html>\n'
const FILES = {
    'index.html': PAGE, 'manifest.json': '{"name":"p"}', '.env': 'SECRET_KEY=topsecret\n', '.git/config': '[core]\n',
    '.hidden/index.html': PAGE, '.well-known/security.txt': 'Contact: mailto:a@b.c\n', 'assets/app.css': 'h1 { color: red }\n'
}
const made = [], procs = []
const project = () => {
    const d = mkdtempSync(path.join(tmpdir(), 'mnfst-preview-infra-')); made.push(d)
    for (const [f, t] of Object.entries(FILES)) { mkdirSync(path.dirname(path.join(d, f)), { recursive: true }); writeFileSync(path.join(d, f), t) }
    return d
}
const env = (at) => ({ ...process.env, XDG_CONFIG_HOME: path.join(at, '.cfg-none'), MANIFEST_API_URL: 'http://127.0.0.1:9', MANIFEST_TELEMETRY: '0', MNFST_PLAN_CHECK: '0', MNFST_EDIT: '' })
// Resolves once the server prints its URL, or with the exit code and output if it ends first.
const run = (at, args) => new Promise((resolve, reject) => {
    const ask = 47000 + Math.floor(Math.random() * 1900)
    const proc = spawn(process.execPath, [SERVE, at, '--no-open', '--no-idle-shutdown', '--port', String(ask), ...args], { stdio: ['ignore', 'pipe', 'pipe'], env: env(at) })
    procs.push(proc)
    let out = ''
    const t = setTimeout(() => reject(new Error('server did not start: ' + out)), 10000)
    const scan = c => { out += c; const m = out.match(/(?<!already) running at http:\/\/localhost:(\d+)/); if (m) { clearTimeout(t); resolve({ proc, port: +m[1], out: () => out }) } }
    proc.stdout.on('data', scan); proc.stderr.on('data', scan)
    proc.on('exit', (code) => { clearTimeout(t); resolve({ code, out: () => out }) })
})
let dir, port, token, server
const url = (p) => `http://localhost:${port}${p}`
const headers = () => ({ 'Content-Type': 'application/json', Origin: `http://localhost:${port}`, 'X-Manifest-Edit': token })

beforeAll(async () => {
    dir = project()
    server = await run(dir, ['--edit']); port = server.port
    token = (await fetch(url('/')).then(r => r.text())).match(/__mnfst_preview_edit__\.js" data-token="([0-9a-f]+)"/)[1]
}, 15000)
afterAll(() => { for (const p of procs) { try { p.kill() } catch { } } for (const d of made) { try { rmSync(d, { recursive: true, force: true }) } catch { } } })

// A request written to the socket in pieces, so the split point is ours to choose
const rawPost = (route, body, cut) => new Promise((resolve, reject) => {
    const sock = connect(port, '127.0.0.1')
    let got = ''
    sock.on('data', c => { got += c; if (/\r\n\r\n[\s\S]*\}\s*$/.test(got)) sock.end() })
    sock.on('close', () => resolve(got)); sock.on('error', reject)
    sock.write(`POST ${route} HTTP/1.1\r\nHost: localhost:${port}\r\nOrigin: http://localhost:${port}\r\nX-Manifest-Edit: ${token}\r\nContent-Type: application/json\r\nContent-Length: ${body.length}\r\nConnection: close\r\n\r\n`)
    sock.write(body.subarray(0, cut))
    setTimeout(() => sock.write(body.subarray(cut)), 80)
})

it('answers 400 to a malformed URL and keeps running', async () => {
    const r = await fetch(url('/%'))
    expect(r.status).toBe(400)
    expect((await fetch(url('/'))).status).toBe(200)
})

it('decodes a body once, so a character split across chunks is saved whole', async () => {
    const text = 'é'.repeat(40000)
    const body = Buffer.from(JSON.stringify({ page: '/', tag: 'h1', before: ['Title'], after: [text] }))
    const cut = body.indexOf(Buffer.from('é')) + 1001
    expect(body[cut] & 0xc0).toBe(0x80)
    const reply = await rawPost('/__edit/text', body, cut)
    expect(reply).toContain('"status":"written"')
    const saved = readFileSync(path.join(dir, 'index.html'), 'utf8')
    expect(saved).not.toContain('\ufffd')
    expect(saved).toContain(`<h1>${text}</h1>`)
    writeFileSync(path.join(dir, 'index.html'), PAGE)
})

it('answers 413 with a reason when an edit is too large', async () => {
    const big = JSON.stringify({ page: '/', tag: 'h1', before: ['Title'], after: ['x'.repeat(1.2e6)] })
    const r = await fetch(url('/__edit/text'), { method: 'POST', body: big, headers: headers() })
    expect(r.status).toBe(413)
    expect(await r.json()).toEqual({ status: 'error', reason: 'That\'s too much to save at once.' })
    const s = await fetch(url('/__edit/save'), { method: 'POST', body: big, headers: headers() })
    expect(s.status).toBe(413)
    expect((await s.json()).error).toBe('That\'s too much to save at once.')
    expect(readFileSync(path.join(dir, 'index.html'), 'utf8')).toBe(PAGE)
})

it('answers 413 with a reason when an upload is over 100 MB', async () => {
    const r = await fetch(url('/__edit/upload'), { method: 'POST', body: Buffer.alloc(100e6 + 1), headers: { ...headers(), 'X-File-Name': 'big.png', 'X-Folder': 'assets' } })
    expect(r.status).toBe(413)
    expect(await r.json()).toEqual({ status: 'error', reason: 'That file is over 100 MB.' })
}, 30000)

it('never serves dotfiles, except .well-known', async () => {
    for (const p of ['/.env', '/.git/config', '/.hidden/', '/.hidden/index.html', '/assets/../.env', '/assets/%2e%2e/.env']) {
        const r = await fetch(url(p))
        expect([p, r.status]).toEqual([p, 404])
        expect(await r.text()).not.toContain('topsecret')
    }
    const ok = await fetch(url('/.well-known/security.txt'))
    expect(ok.status).toBe(200)
    expect(await ok.text()).toContain('Contact')
})

it('answers 404 for a missing asset, and the page for a route', async () => {
    for (const p of ['/assets/fonts/Inter.woff2', '/assets/missing.css', '/data/none.json']) expect([p, (await fetch(url(p))).status]).toEqual([p, 404])
    for (const p of ['/about', '/docs/v1.2', '/missing.html']) {
        const r = await fetch(url(p))
        expect([p, r.status]).toEqual([p, 200])
        expect(await r.text()).toContain('<h1>Title</h1>')
    }
    expect((await fetch(url('/assets/app.css'))).status).toBe(200)
})

it('revalidates the edit script instead of sending it again', async () => {
    const first = await fetch(url('/__mnfst_preview_edit__.js'))
    const etag = first.headers.get('etag')
    expect(first.status).toBe(200)
    expect(etag).toBeTruthy()
    expect(first.headers.get('cache-control')).toBe('no-cache')
    const again = await fetch(url('/__mnfst_preview_edit__.js'), { headers: { 'If-None-Match': etag } })
    expect(again.status).toBe(304)
    expect(await again.text()).toBe('')
})

// The first events of the live-reload stream
const stream = (n) => new Promise((resolve, reject) => {
    const req = get(url('/__mnfst_sse__?tabId=t' + Math.random()), (res) => {
        let got = ''
        res.on('data', c => { got += c; const ev = got.split('\n\n').filter(b => b && b !== ':'); if (ev.length >= n) { req.destroy(); resolve(ev) } })
    })
    req.on('error', (e) => { if (e.code !== 'ECONNRESET') reject(e) })
})

it('tells each live-reload connection how many changes have gone out', async () => {
    const [start] = await stream(1)
    const from = +start.match(/^event: seq\ndata: (\d+)$/)[1]
    const two = stream(2)
    // The watcher can take a moment to start reporting; the write repeats until it does.
    let n = 0
    const again = setInterval(() => writeFileSync(path.join(dir, 'assets/app.css'), `h1 { color: blue; order: ${++n} }\n`), 400)
    const ev = await two.finally(() => clearInterval(again))
    expect(ev[1]).toMatch(/^data: \{"type"/)
    const [after] = await stream(1)
    expect(+after.match(/data: (\d+)$/)[1]).toBeGreaterThan(from)
}, 15000)

it('closes the stream for a page in the back/forward cache and reopens it on return', async () => {
    const html = await fetch(url('/')).then(r => r.text())
    const js = html.match(/<script>\s*(\(function \(\) \{\s*window\.__mnfstRun[\s\S]*?)<\/script>/)[1]
    const made = [], on = {}
    class ES { constructor(u) { this.url = u; this.closed = false; this.on = {}; made.push(this) } addEventListener(t, f) { this.on[t] = f } close() { this.closed = true } }
    let reloads = 0
    const win = { crypto: { randomUUID: () => 'tab-1' }, addEventListener: (t, f) => { on[t] = f }, dispatchEvent: () => true }
    new Function('window', 'EventSource', 'navigator', 'location', 'crypto', 'CustomEvent', 'document', js)(win, ES, { sendBeacon: () => true }, { reload: () => reloads++ }, win.crypto, class { }, { querySelectorAll: () => [] })
    expect(made.length).toBe(1)
    made[0].on.seq({ data: '3' })
    on.pagehide({ persisted: true })
    expect(made[0].closed).toBe(true)
    on.pageshow({ persisted: true })
    expect(made.length).toBe(2)
    expect(made[1].url).toBe(made[0].url)
    made[1].on.seq({ data: '3' })
    expect(reloads).toBe(0)
    on.pagehide({ persisted: true }); on.pageshow({ persisted: true })
    made[2].on.seq({ data: '5' })
    expect(reloads).toBe(1)
})

it('says whether editing is on, and its version, at the identity address', async () => {
    const id = await fetch(url('/__mnfst_run__')).then(r => r.json())
    expect(id).toMatchObject({ name: 'mnfst-run', pid: server.proc.pid, edit: true })
    expect(id.version).toMatch(/^\d+\.\d+\.\d+/)
})

it('reuses a running preview and says whether editing is on', async () => {
    const again = await run(dir, ['--edit'])
    expect(again.code).toBe(0)
    expect(again.out()).toMatch(new RegExp(`already running at http://localhost:${port} \\(pid ${server.proc.pid}, editing on, mnfst-run \\d`))
})

it('refuses --edit when the running preview has editing off', async () => {
    const plain = project()
    const first = await run(plain, [])
    expect(first.port).toBeGreaterThan(0)
    const second = await run(plain, ['--edit'])
    expect(second.code).toBe(1)
    expect(second.out()).toContain(`already running at http://localhost:${first.port} (pid ${first.proc.pid}, editing off`)
    expect(second.out()).toContain(`Editing is off in the preview that is already running. To edit, stop it (pid ${first.proc.pid}) and start the preview again.`)
    const third = await run(plain, [])
    expect(third.code).toBe(0)
}, 20000)

it('prints its flags and environment switches with --help', async () => {
    const help = await run(dir, ['--help'])
    expect(help.code).toBe(0)
    for (const s of ['npx mnfst-run [dir]', '--edit', '--attach', 'MNFST_EDIT=1', 'DO_NOT_TRACK=1', 'MANIFEST_TELEMETRY=0']) expect(help.out()).toContain(s)
    expect(help.out()).not.toContain('*/')
})

it('reports a served file\'s change when the watcher misses it', async () => {
    const at = project()
    const quiet = await new Promise((resolve, reject) => {
        const proc = spawn(process.execPath, [SERVE, at, '--no-open', '--no-idle-shutdown', '--port', String(46000 + Math.floor(Math.random() * 900))], { stdio: ['ignore', 'pipe', 'pipe'], env: { ...env(at), MNFST_WATCH: '0' } })
        procs.push(proc)
        let out = ''
        const scan = c => { out += c; const m = out.match(/running at http:\/\/localhost:(\d+)/); if (m) resolve(+m[1]) }
        proc.stdout.on('data', scan); proc.stderr.on('data', scan); proc.on('exit', () => reject(new Error(out)))
    })
    await fetch(`http://localhost:${quiet}/`)
    const got = new Promise((resolve) => {
        const req = get(`http://localhost:${quiet}/__mnfst_sse__?tabId=sweep`, (res) => {
            let all = ''
            res.on('data', c => { all += c; const m = all.match(/data: (\{"type":"reload".*\})/); if (m) { req.destroy(); resolve(JSON.parse(m[1])) } })
        })
        req.on('error', () => { })
    })
    await new Promise(r => setTimeout(r, 200))
    writeFileSync(path.join(at, 'index.html'), PAGE.replace('Title', 'Changed'))
    expect((await got).files.map(f => f.rel)).toEqual(['index.html'])
}, 15000)

it('reports one change for a file served through a linked folder', async () => {
    const at = project()
    mkdirSync(path.join(at, 'real')); writeFileSync(path.join(at, 'real/a.css'), 'h1 { color: red }\n'); symlinkSync('real', path.join(at, 'link'))
    const plain = await run(at, [])
    expect((await fetch(`http://localhost:${plain.port}/link/a.css`)).status).toBe(200)
    const events = []
    const req = get(`http://localhost:${plain.port}/__mnfst_sse__?tabId=once`, (res) => { res.on('data', c => { for (const m of String(c).matchAll(/data: (\{"type":"css".*\})/g)) events.push(JSON.parse(m[1]).rel) }) })
    req.on('error', () => { })
    await new Promise(r => setTimeout(r, 3000))
    events.length = 0
    appendFileSync(path.join(at, 'real/a.css'), 'h2 { color: blue }\n')
    await new Promise(r => setTimeout(r, 4500))
    req.destroy()
    expect(events).toContain('link/a.css')
    expect(events.filter(e => e === 'link/a.css').length).toBe(1)
}, 15000)

// Every live-reload message a tab gets, as "type:rel".
const listen = (p, tab) => {
    const events = []
    const req = get(`http://localhost:${p}/__mnfst_sse__?tabId=${tab}`, (res) => {
        res.on('data', c => { for (const m of String(c).matchAll(/data: (\{"type":.*\})/g)) { const d = JSON.parse(m[1]); for (const f of d.files || [d]) if (f.rel) events.push(d.type + ':' + f.rel) } })
    })
    req.on('error', () => { })
    return { events, stop: () => req.destroy() }
}
const pause = (ms) => new Promise(r => setTimeout(r, ms))

it('reports each deletion when the project is opened through a link', async () => {
    const at = project(), via = at + '-link', js = path.join(at, 'app.js')
    symlinkSync(at, via); made.push(via)
    writeFileSync(js, '// one\n')
    const plain = await run(via, [])
    await fetch(`http://localhost:${plain.port}/app.js`)
    const tab = listen(plain.port, 'gone')
    await pause(1500)
    tab.events.length = 0
    rmSync(js); await pause(2500)
    writeFileSync(js, '// two\n'); await pause(2500)
    rmSync(js); await pause(2500)
    tab.stop()
    expect(tab.events.filter(e => e === 'reload:app.js').length).toBe(3)
}, 15000)

it('sends a new tab nothing for a change made while no tab was open', async () => {
    const at = project(), css = path.join(at, 'assets/app.css')
    const quiet = await new Promise((resolve, reject) => {
        const proc = spawn(process.execPath, [SERVE, at, '--no-open', '--no-idle-shutdown', '--port', String(45000 + Math.floor(Math.random() * 900))], { stdio: ['ignore', 'pipe', 'pipe'], env: { ...env(at), MNFST_WATCH: '0' } })
        procs.push(proc)
        let out = ''
        const scan = c => { out += c; const m = out.match(/running at http:\/\/localhost:(\d+)/); if (m) resolve(+m[1]) }
        proc.stdout.on('data', scan); proc.stderr.on('data', scan); proc.on('exit', () => reject(new Error(out)))
    })
    await fetch(`http://localhost:${quiet}/assets/app.css`)
    appendFileSync(css, 'h2 { color: blue }\n')
    await pause(2000)
    await fetch(`http://localhost:${quiet}/`)
    const tab = listen(quiet, 'late')
    await pause(200)
    await fetch(`http://localhost:${quiet}/assets/app.css`)
    await pause(3000)
    tab.stop()
    expect(tab.events).toEqual([])
}, 15000)

// A server with the watcher off, so only the timed check sees changes.
const unwatched = (at) => new Promise((resolve, reject) => {
    const proc = spawn(process.execPath, [SERVE, at, '--no-open', '--no-idle-shutdown', '--port', String(44000 + Math.floor(Math.random() * 900))], { stdio: ['ignore', 'pipe', 'pipe'], env: { ...env(at), MNFST_WATCH: '0' } })
    procs.push(proc)
    let out = ''
    const scan = c => { out += c; const m = out.match(/running at http:\/\/localhost:(\d+)/); if (m) resolve(+m[1]) }
    proc.stdout.on('data', scan); proc.stderr.on('data', scan); proc.on('exit', () => reject(new Error(out)))
})
// The change count a tab is given when it connects.
const seqOf = (p, tab) => new Promise((resolve) => {
    const req = get(`http://localhost:${p}/__mnfst_sse__?tabId=${tab}`, (res) => {
        let all = ''
        res.on('data', c => { all += c; const m = all.match(/event: seq\ndata: (\d+)/); if (m) resolve({ seq: +m[1], stop: () => req.destroy() }) })
    })
    req.on('error', () => { })
})

it('reports a change made between a page\'s load and its connection', async () => {
    const at = project(), p = await unwatched(at)
    await fetch(`http://localhost:${p}/`)
    appendFileSync(path.join(at, 'index.html'), '<!-- changed -->\n')
    await pause(300)
    const tab = listen(p, 'early')
    await pause(4000)
    tab.stop()
    expect(tab.events).toEqual(['reload:index.html'])
}, 15000)

it('moves the change count for a change made while its only tab was away', async () => {
    const at = project(), p = await unwatched(at)
    writeFileSync(path.join(at, 'app.js'), '// one\n')
    await fetch(`http://localhost:${p}/`); await fetch(`http://localhost:${p}/app.js`)
    const first = await seqOf(p, 'back')
    await pause(300); first.stop(); await pause(300)
    appendFileSync(path.join(at, 'app.js'), '// two\n')
    await pause(2000)
    const again = await seqOf(p, 'back')
    again.stop()
    expect(again.seq).toBe(first.seq + 1)
}, 15000)

it('moves the change count when another tab loaded the change first', async () => {
    const at = project(), p = await unwatched(at)
    writeFileSync(path.join(at, 'app.js'), '// one\n')
    await fetch(`http://localhost:${p}/`); await fetch(`http://localhost:${p}/app.js`)
    const first = await seqOf(p, 'back')
    await pause(300); first.stop(); await pause(300)
    appendFileSync(path.join(at, 'app.js'), '// two\n')
    await pause(300)
    await fetch(`http://localhost:${p}/`); await fetch(`http://localhost:${p}/app.js`)
    const other = await seqOf(p, 'other')
    await pause(300); other.stop(); await pause(300)
    const again = await seqOf(p, 'back')
    again.stop()
    expect(again.seq).toBe(first.seq + 1)
}, 15000)

it('reports a deletion after the bar put the file back', async () => {
    const at = project(), png = path.join(at, 'assets/pic.png')
    writeFileSync(png, Buffer.from([1, 2, 3]))
    const edit = await run(at, ['--edit']), base = `http://localhost:${edit.port}`
    const key = (await fetch(base + '/').then(r => r.text())).match(/data-token="([0-9a-f]+)"/)[1]
    await fetch(base + '/assets/pic.png')
    const tab = listen(edit.port, 'pic')
    await pause(2500)
    tab.events.length = 0
    rmSync(png); await pause(2500)
    expect(tab.events).toEqual(['reload:assets/pic.png'])
    const up = await fetch(base + '/__edit/upload', { method: 'POST', body: Buffer.from([1, 2, 3]), headers: { Origin: base, 'X-Manifest-Edit': key, 'X-File-Name': 'pic.png', 'X-Folder': 'assets' } }).then(r => r.json())
    expect(up.status).toBe('ok')
    await pause(4500)
    tab.events.length = 0
    rmSync(png); await pause(2500)
    tab.stop()
    expect(tab.events).toEqual(['reload:assets/pic.png'])
}, 20000)
