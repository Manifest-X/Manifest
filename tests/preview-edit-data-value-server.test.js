/**
 * The dev server's data value writes (/__edit/save, kind data-val): one CSV cell is rewritten
 * where it sits, and a JSON file is not rewritten when that would change its numbers.
 */
import { it, expect, beforeAll, afterAll } from 'vitest'
import { spawn } from 'node:child_process'
import { mkdtempSync, writeFileSync, readFileSync, rmSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'path'
import { fileURLToPath } from 'url'
import { withBase } from './helpers/edit-base.js'

const SERVE = path.join(path.dirname(fileURLToPath(import.meta.url)), '../packages/run/serve.mjs')
let dir, proc, port

beforeAll(async () => {
    dir = mkdtempSync(path.join(tmpdir(), 'mnfst-preview-data-value-'))
    mkdirSync(path.join(dir, 'data'))
    writeFileSync(path.join(dir, 'index.html'), '<!doctype html>\n<html>\n<body>\n  <h1>Title</h1>\n</body>\n</html>\n')
    writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({ name: 'p', data: { items: '/data/items.csv', people: '/data/people.json' } }))
    const ask = 47000 + Math.floor(Math.random() * 1900)
    proc = spawn(process.execPath, [SERVE, dir, '--no-open', '--no-idle-shutdown', '--port', String(ask), '--edit'], { stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, XDG_CONFIG_HOME: path.join(dir, '.cfg-none'), MANIFEST_TELEMETRY: '0', MNFST_PLAN_CHECK: '0' } })
    port = await new Promise((resolve, reject) => {
        let out = ''
        const t = setTimeout(() => reject(new Error('server did not start: ' + out)), 10000)
        const scan = c => { out += c; const m = out.match(/running at http:\/\/localhost:(\d+)/); if (m) { clearTimeout(t); resolve(+m[1]) } }
        proc.stdout.on('data', scan); proc.stderr.on('data', scan)
    })
}, 15000)
afterAll(() => { try { proc.kill() } catch { } try { rmSync(dir, { recursive: true, force: true }) } catch { } })

const put = (rel, text) => writeFileSync(path.join(dir, rel), text)
const src = (rel) => readFileSync(path.join(dir, rel), 'utf8')
const set = async (source, id, field, value) => (await fetch(`http://localhost:${port}/__edit/save`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Origin: `http://localhost:${port}` },
    body: JSON.stringify(await withBase(port, [{ kind: 'data-val', source, id, field, value }]))
}).then(r => r.json())).results[0]

it('rewrites one CSV cell and leaves a multi-line cell beside it whole', async () => {
    put('data/items.csv', 'id,name,note\r\n1,Mug,"line one\nline two"\r\n2,"Tea, pot",plain\r\n')
    expect((await set('items', '1', 'name', 'Big mug')).status).toBe('written')
    expect(src('data/items.csv')).toBe('id,name,note\r\n1,Big mug,"line one\nline two"\r\n2,"Tea, pot",plain\r\n')
    expect((await set('items', '2', 'name', 'Pot')).status).toBe('written')
    expect(src('data/items.csv')).toBe('id,name,note\r\n1,Big mug,"line one\nline two"\r\n2,Pot,plain\r\n')
})

it('quotes a CSV value that holds a carriage return, a quote, or outer spaces', async () => {
    put('data/items.csv', 'id,name,note\n1,Mug,a\n2,Cup,b\n')
    expect((await set('items', '1', 'note', 'a\rb')).status).toBe('written')
    expect((await set('items', '2', 'note', ' say "hi" ')).status).toBe('written')
    expect(src('data/items.csv')).toBe('id,name,note\n1,Mug,"a\rb"\n2,Cup," say ""hi"" "\n')
    expect((await set('items', '9', 'note', 'x')).status).toBe('error')
    expect((await set('items', '1', 'colour', 'x')).status).toBe('error')
})

it('keeps a JSON file\'s indent, and refuses when a number in it would change', async () => {
    put('data/people.json', '[\n\t{ "id": 1, "name": "Ada" },\n\t{ "id": 2, "name": "Grace" }\n]\n')
    expect((await set('people', '2', 'name', 'Hopper')).status).toBe('written')
    expect(src('data/people.json')).toBe('[\n\t{\n\t\t"id": 1,\n\t\t"name": "Ada"\n\t},\n\t{\n\t\t"id": 2,\n\t\t"name": "Hopper"\n\t}\n]\n')
    const big = '[\n  { "id": 1, "ref": 12345678901234567890, "name": "Ada" }\n]\n'
    put('data/people.json', big)
    const r = await set('people', '1', 'name', 'Lovelace')
    expect(r.status).toBe('error'); expect(r.reason).toMatch(/12345678901234567890/)
    expect(src('data/people.json')).toBe(big)
})

it('replaces a whole CSV cell, and fills an empty or missing last cell', async () => {
    put('data/items.csv', 'id,name,note\n1,"Mug, big" ,x\n2,Cup\n3,Pot,\n4,"Jar" \n5, "quoted" word,x\n')
    expect((await set('items', '1', 'name', 'New')).status).toBe('written')
    expect((await set('items', '2', 'note', 'short row')).status).toBe('written')
    expect((await set('items', '3', 'note', 'last')).status).toBe('written')
    expect((await set('items', '4', 'note', 'N')).status).toBe('written')
    expect((await set('items', '5', 'name', 'N')).status).toBe('written')
    expect(src('data/items.csv')).toBe('id,name,note\n1,New,x\n2,Cup,short row\n3,Pot,last\n4,"Jar" ,N\n5,N,x\n')
})
