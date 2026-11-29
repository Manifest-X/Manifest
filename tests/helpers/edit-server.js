// A dev server (--edit) on a temp project, driven over HTTP as a page would drive it.
import { spawn } from 'node:child_process'
import { mkdtempSync, writeFileSync, readFileSync, rmSync, mkdirSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'path'
import { fileURLToPath } from 'url'

const SERVE = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../packages/run/serve.mjs')

export async function startServer(files, { nodeArgs = [], env } = {}) {
    const dir = mkdtempSync(path.join(tmpdir(), 'mnfst-edit-srv-'))
    const put = (f, t) => { mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); if (typeof t === 'object' && t.link) symlinkSync(t.link, path.join(dir, f)); else writeFileSync(path.join(dir, f), t) }
    for (const [f, t] of Object.entries(files)) put(f, t)
    const ask = 43000 + Math.floor(Math.random() * 3000)
    const proc = spawn(process.execPath, [...nodeArgs, SERVE, dir, '--edit', '--no-open', '--no-idle-shutdown', '--port', String(ask)], { stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, ...(env || {}) } })
    const port = await new Promise((resolve, reject) => {
        let out = ''
        const t = setTimeout(() => reject(new Error('server did not start: ' + out)), 10000)
        const scan = c => { out += c; const m = out.match(/running at http:\/\/localhost:(\d+)/); if (m) { clearTimeout(t); resolve(+m[1]) } }
        proc.stdout.on('data', scan); proc.stderr.on('data', scan)
    })
    const O = `http://localhost:${port}`
    return {
        dir, port, origin: O, put,
        read: (f) => readFileSync(path.join(dir, f), 'utf8'),
        // As the page asks: its document's pathname, encoded as a query value
        base: (pathname) => fetch(`${O}/__edit/base${pathname != null ? '?page=' + encodeURIComponent(pathname) : ''}`).then(r => r.json()),
        save: (body, referer) => fetch(`${O}/__edit/save`, { method: 'POST', body: JSON.stringify(body), headers: { 'Content-Type': 'application/json', Origin: O, ...(referer ? { Referer: O + referer } : {}) } }).then(r => r.json()),
        stop: () => { try { proc.kill() } catch { } try { rmSync(dir, { recursive: true, force: true }) } catch { } }
    }
}
