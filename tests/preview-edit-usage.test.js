/**
 * Preview editing usage stats and feedback: anonymous counts, on unless turned off, one random id per computer;
 * finished days go up once; feedback is relayed with the project's id.
 */
import { it, expect, beforeAll, afterAll } from 'vitest'
import { spawn } from 'node:child_process'
import { createServer } from 'node:http'
import { mkdtempSync, writeFileSync, readFileSync, rmSync, mkdirSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'path'
import { fileURLToPath } from 'url'

const SERVE = path.join(path.dirname(fileURLToPath(import.meta.url)), '../packages/run/serve.mjs')
let dir, cfg, api, apiPort, got = [], servers = []

const start = (env) => new Promise((resolve, reject) => {
    const ask = 49000 + Math.floor(Math.random() * 900)
    const proc = spawn(process.execPath, [SERVE, dir, '--no-open', '--no-idle-shutdown', '--edit', '--port', String(ask)], { stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, CI: '', DO_NOT_TRACK: '', MANIFEST_TELEMETRY: '', XDG_CONFIG_HOME: cfg, MANIFEST_API_URL: `http://127.0.0.1:${apiPort}`, ...env } })
    servers.push(proc)
    let out = ''
    const t = setTimeout(() => reject(new Error('server did not start: ' + out)), 10000)
    proc.stdout.on('data', async c => {
        out += c; const m = out.match(/running at http:\/\/localhost:(\d+)/)
        if (!m) return
        clearTimeout(t)
        const port = +m[1], token = (await fetch(`http://localhost:${port}/`).then(r => r.text())).match(/__mnfst_preview_edit__\.js" data-token="([0-9a-f]+)"/)[1]
        const call = (route, body) => fetch(`http://localhost:${port}/__edit/${route}`, { method: 'POST', body: JSON.stringify(body), headers: { 'Content-Type': 'application/json', Origin: `http://localhost:${port}`, 'X-Manifest-Edit': token } }).then(r => r.json())
        resolve({ proc, call })
    })
})
const wait = (ms) => new Promise(r => setTimeout(r, ms))
const file = () => path.join(cfg, 'manifest', 'editor.json')

beforeAll(async () => {
    dir = mkdtempSync(path.join(tmpdir(), 'mnfst-usage-'))
    cfg = mkdtempSync(path.join(tmpdir(), 'mnfst-usage-cfg-'))
    writeFileSync(path.join(dir, 'index.html'), '<!doctype html><html><body><h1>Hi</h1></body></html>')
    writeFileSync(path.join(dir, 'CLAUDE.md'), '# Project\n- **Project id:** proj_abc123\n')
    api = createServer((req, res) => {
        let raw = ''; req.on('data', c => raw += c); req.on('end', () => {
            got.push({ url: req.url, body: JSON.parse(raw || '{}') })
            if (req.url === '/v1/editor/feedback') { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end('{"status":"ok"}') } else { res.writeHead(204); res.end() }
        })
    })
    await new Promise(r => api.listen(0, '127.0.0.1', r)); apiPort = api.address().port
}, 15000)
afterAll(() => { for (const s of servers) try { s.kill() } catch { } api.close(); for (const d of [dir, cfg]) try { rmSync(d, { recursive: true, force: true }) } catch { } })

it('counts on unless turned off, sends finished days under one random id, and forgets it on no', async () => {
    const { proc, call } = await start({})
    expect((await call('project', {})).usage).toBe(true)
    await call('usage', { lang: 'fr', browser: 'chrome', minutes: 4, session: true, actions: { 'edit.text': 2, 'BAD NAME': 1, 'edit.styles': 1 } })
    await call('usage', { minutes: 2, actions: { 'edit.text': 1 } })
    const saved = JSON.parse(readFileSync(file(), 'utf8')), today = new Date().toISOString().slice(0, 10)
    expect(saved.install).toMatch(/^[0-9a-f]{32}$/)
    expect(saved.days[today]).toMatchObject({ lang: 'fr', browser: 'chrome', minutes: 6, sessions: 1, actions: { 'edit.text': 3, 'edit.styles': 1 } })
    expect(got).toEqual([])
    proc.kill()

    // Finished days go up one per use, oldest first, under the same id, and are then dropped here.
    const day = (n) => new Date(Date.now() - n * 864e5).toISOString().slice(0, 10)
    saved.install = 'a'.repeat(32)
    saved.days[day(1)] = { version: '1.0.0', lang: 'fr', os: 'mac', browser: 'chrome', launcher: 'terminal', minutes: 9, sessions: 2, actions: { 'edit.text': 5 } }
    saved.days[day(2)] = { version: '1.0.0', lang: 'fr', os: 'mac', browser: 'chrome', launcher: 'terminal', minutes: 1, sessions: 1, actions: {} }
    writeFileSync(file(), JSON.stringify(saved))
    const second = await start({})
    await second.call('usage', { actions: { 'edit.undo': 1 } })
    await wait(800)
    expect(got.map(g => [g.url, g.body.install, g.body.days.map(d => d.day)])).toEqual([['/v1/editor/usage', 'a'.repeat(32), [day(2)]]])
    await second.call('usage', { actions: { 'edit.undo': 1 } })
    await wait(800)
    expect(got.map(g => [g.url, g.body.install, g.body.days.map(d => d.day)])).toEqual([['/v1/editor/usage', 'a'.repeat(32), [day(2)]], ['/v1/editor/usage', 'a'.repeat(32), [day(1)]]])
    expect(got[1].body.days[0]).toEqual({ day: day(1), version: '1.0.0', lang: 'fr', os: 'mac', browser: 'chrome', launcher: 'terminal', minutes: 9, sessions: 2, actions: { 'edit.text': 5 } })
    const after = JSON.parse(readFileSync(file(), 'utf8'))
    expect(Object.keys(after.days)).toEqual([today])
    expect(after.install).toBe('a'.repeat(32))

    // Turning it off forgets the counts and the id; back on starts a new one.
    await second.call('usage', { share: false })
    expect(JSON.parse(readFileSync(file(), 'utf8'))).toEqual({ share: false })
    expect((await second.call('usage', { minutes: 3, actions: { 'edit.text': 1 } })).share).toBe(false)
    expect(JSON.parse(readFileSync(file(), 'utf8'))).toEqual({ share: false })
    await second.call('usage', { share: true })
    expect((await second.call('project', {})).usage).toBe(true)
    await second.call('usage', { minutes: 1 })
    const fresh = JSON.parse(readFileSync(file(), 'utf8')).install
    expect(fresh).toMatch(/^[0-9a-f]{32}$/); expect(fresh).not.toBe('a'.repeat(32))
    // A stale tab turning it on again keeps the id.
    await second.call('usage', { share: true })
    expect(JSON.parse(readFileSync(file(), 'utf8')).install).toBe(fresh)
    second.proc.kill(); got = []
}, 30000)

it('stays off under DO_NOT_TRACK, and relays feedback with the project id', async () => {
    const { proc, call } = await start({ DO_NOT_TRACK: '1' })
    expect((await call('project', {})).usage).toBe('off')
    expect((await call('usage', { share: true })).share).toBe('off')

    expect((await call('feedback', { message: 'x' })).reason).toMatch(/few words/)
    expect((await call('feedback', { message: 'More icons please', email: 'not-an-email' })).reason).toMatch(/email/)
    const r = await call('feedback', { message: 'More icons please', email: 'me@example.com', lang: 'de', browser: 'safari' })
    expect(r.status).toBe('ok')
    const f = got.find(g => g.url === '/v1/editor/feedback')
    expect(f.body.kind).toBeUndefined()
    expect(f.body).toMatchObject({ message: 'More icons please', email: 'me@example.com', project: 'proj_abc123', lang: 'de', browser: 'safari' })
    expect(got.some(g => g.url === '/v1/editor/usage')).toBe(false)
    proc.kill()
}, 20000)

it('lets a no written by another editor win over one still counting', async () => {
    got = []
    const { proc, call } = await start({})
    await call('usage', { minutes: 1, actions: { 'edit.text': 1 } })
    writeFileSync(file(), JSON.stringify({ share: false }))
    expect((await call('usage', { minutes: 3, session: true, actions: { 'edit.text': 2 } })).share).toBe(false)
    expect((await call('project', {})).usage).toBe(false)
    expect(JSON.parse(readFileSync(file(), 'utf8'))).toEqual({ share: false })
    expect(got).toEqual([])
    proc.kill()
}, 20000)
