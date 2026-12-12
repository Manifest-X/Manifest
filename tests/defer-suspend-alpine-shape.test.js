/**
 * @vitest-environment happy-dom
 *
 * Pin guard for P8 suspension: the defer module pauses Alpine's element-bound effects
 * through the bundled @vue/reactivity ReactiveEffect. If an Alpine pin bump changes
 * any of this, suspension silently fails open; this file fails CI instead.
 */
import { readFileSync } from 'fs'
import { describe, it, expect, beforeAll } from 'vitest'
import path from 'path'
import { fileURLToPath } from 'url'
import Alpine from 'alpinejs'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const root = path.join(__dirname, '..')

globalThis.P = Alpine.reactive({ n: 1 })
let runs = 0
globalThis.bump = (v) => { runs++; return v }
window.Alpine = Alpine
beforeAll(() => { Alpine.start() })

const flush = () => new Promise((r) => setTimeout(r, 0))

describe('Alpine pin: effect internals P8 relies on', () => {
    it('the shape below is checked against the pinned Alpine', () => {
        const pkg = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'))
        const installed = JSON.parse(readFileSync(path.join(root, 'node_modules/alpinejs/package.json'), 'utf8')).version
        const loader = readFileSync(path.join(root, 'src/scripts/manifest.js'), 'utf8')
        const pinned = loader.match(/DEFAULT_ALPINE_VERSION = '([^']+)'/)[1]
        expect(pkg.dependencies?.alpinejs ?? pkg.devDependencies?.alpinejs).toBe(pinned)
        expect(installed).toBe(pinned)
    })

    it('directive effects live in el._x_effects as runners exposing a pausable ReactiveEffect', async () => {
        const host = document.createElement('div')
        host.innerHTML = `<div x-data><span x-text="bump(P.n)"></span><template x-teleport="#shape-tgt"><i></i></template></div><div id="shape-tgt"></div>`
        document.body.appendChild(host)
        Alpine.initTree(host)
        const span = host.querySelector('span')
        expect(span._x_effects).toBeInstanceOf(Set)
        expect(span._x_effects.size).toBe(1)
        const runner = Array.from(span._x_effects)[0]
        const fx = runner.effect
        expect(typeof fx.pause).toBe('function')
        expect(typeof fx.resume).toBe('function')
        expect(fx.flags & 1).toBe(1)

        // Paused: a trigger records instead of running
        const before = runs
        fx.pause()
        expect(fx.flags & 64).toBe(64)
        P.n = 2
        await flush()
        expect(runs).toBe(before)
        expect(span.textContent).toBe('1')

        // Resume: exactly one re-run, through Alpine's scheduler (queued, not synchronous)
        fx.resume()
        expect(runs).toBe(before)
        await flush()
        expect(runs).toBe(before + 1)
        expect(span.textContent).toBe('2')

        // Resume without a trigger while paused: no run
        fx.pause()
        fx.resume()
        await flush()
        expect(runs).toBe(before + 1)

        // Released (stopped): the active bit clears, which the resume guard reads
        Alpine.release(runner)
        expect(fx.flags & 1).toBe(0)

        // Teleport expandos followed by the walk
        const tpl = host.querySelector('template')
        expect(tpl._x_teleport).toBeTruthy()
        expect(tpl._x_teleport._x_teleportBack).toBe(tpl)
    })
})
