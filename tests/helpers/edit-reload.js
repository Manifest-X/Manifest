// Page loads against the real dev server for reload scenarios: each load evaluates Edit afresh
// (its .persist log restored from storage) on a DOM given as it would render, and resolves once
// the boot pass ran and the base arrived (as tests/helpers/edit-sessions.js does).
import { readFileSync, writeFileSync, mkdtempSync, rmSync, mkdirSync } from 'fs'
import { tmpdir } from 'os'
import { spawn } from 'child_process'
import http from 'http'
import path from 'path'
import { fileURLToPath } from 'url'
import Alpine from 'alpinejs'
import { EDIT_SRC } from './edit-setup.js'

const SERVE = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../packages/run/serve.mjs')
const flush = () => new Promise(r => setTimeout(r, 0))
async function until(ready, what, ms = 8000) {
    const end = Date.now() + ms
    while (!ready()) { if (Date.now() > end) throw new Error('timed out waiting for ' + what); await new Promise(r => setTimeout(r, 2)) }
}
const BOOT_DELAY = 450

export async function reloadServer(files) {
    const dir = mkdtempSync(path.join(tmpdir(), 'mnfst-edit-reload-'))
    const put = (f, t) => { mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); writeFileSync(path.join(dir, f), t) }
    for (const [f, t] of Object.entries(files)) put(f, t)
    const ask = 50000 + Math.floor(Math.random() * 3000)
    const proc = spawn(process.execPath, [SERVE, dir, '--edit', '--no-open', '--no-idle-shutdown', '--port', String(ask)], { stdio: ['ignore', 'pipe', 'pipe'] })
    const port = await new Promise((resolve, reject) => {
        let out = ''
        const t = setTimeout(() => reject(new Error('server did not start: ' + out)), 10000)
        const scan = c => { out += c; const m = out.match(/running at http:\/\/localhost:(\d+)/); if (m) { clearTimeout(t); resolve(+m[1]) } }
        proc.stdout.on('data', scan); proc.stderr.on('data', scan)
    })
    window.happyDOM.setURL(`http://localhost:${port}/`)
    let bases = 0
    window.fetch = (u, o = {}) => new Promise((resolve, reject) => {
        const save = String(u).includes('/__edit/save')
        const req = http.request({ host: 'localhost', port, path: save ? '/__edit/save' : String(u).replace(/^https?:\/\/[^/]+/, ''), method: save ? 'POST' : 'GET', headers: save ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(o.body), Origin: `http://localhost:${port}` } : {} }, res => {
            let data = ''; res.on('data', c => data += c)
            res.on('end', () => { if (!save && String(u).includes('/__edit/base')) bases++; resolve({ ok: res.statusCode < 400, status: res.statusCode, json: () => Promise.resolve(JSON.parse(data)) }) })
        })
        req.on('error', reject); req.end(save ? o.body : undefined)
    })
    window.__mnfstEdit = true
    try { window.location.reload = () => { } } catch { }
    let started = false
    return {
        port, put,
        read: (f) => readFileSync(path.join(dir, f), 'utf8'),
        store: () => Alpine.store('edit'),
        // A page load showing `dom`
        async load(dom) {
            document.body.innerHTML = ''
            const seen = bases
            let boot = null
            const timer = (fn, ms, ...args) => { if (ms === BOOT_DELAY && !boot) { boot = fn; return 0 } return setTimeout(fn, ms, ...args) }
            new Function('setTimeout', EDIT_SRC)(timer)
            if (!started) { window.Alpine = Alpine; globalThis.Alpine = Alpine; Alpine.start(); started = true }
            await until(() => boot, "Edit's init")
            const root = document.createElement('div')
            root.innerHTML = dom
            Alpine.mutateDom(() => document.body.appendChild(root))
            Alpine.initTree(root)
            await flush(); await flush()
            await until(() => bases > seen, 'the base')
            boot()
            await new Promise(r => setTimeout(r, 300))
            return root
        },
        stop() { try { proc.kill() } catch { } try { rmSync(dir, { recursive: true, force: true }) } catch { } }
    }
}
