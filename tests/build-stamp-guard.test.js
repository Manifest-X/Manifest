// Build guards: a stale tailwindcss install or empty gate lists stop the build with an `npm ci` hint
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import path from 'path'
import { pathToFileURL, fileURLToPath } from 'url'
import { describe, it, expect, afterAll } from 'vitest'
import { assertTailwindInstall, assertGateLists } from '../src/scripts/build.guards.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const dirs = []
const project = (version) => {
    const dir = mkdtempSync(path.join(tmpdir(), 'build-guard-'))
    dirs.push(dir)
    if (version) {
        mkdirSync(path.join(dir, 'node_modules', 'tailwindcss'), { recursive: true })
        writeFileSync(path.join(dir, 'node_modules', 'tailwindcss', 'package.json'), JSON.stringify({ name: 'tailwindcss', version }))
    }
    return pathToFileURL(path.join(dir, 'build.mjs')).href
}
afterAll(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })))

describe('tailwindcss install guard', () => {
    it('passes when installed, pinned and engine agree', () => {
        expect(assertTailwindInstall({ from: project('4.3.1'), pinned: '4.3.1', engine: '4.3.1' })).toBe('4.3.1')
    })

    it('fails on a stale install with an npm ci hint', () => {
        expect(() => assertTailwindInstall({ from: project('4.3.0'), pinned: '4.3.1', engine: '4.3.1' })).toThrow(/4\.3\.0 != 4\.3\.1 pinned.*npm ci/)
    })

    it('fails when tailwindcss is missing', () => {
        expect(() => assertTailwindInstall({ from: project(null), pinned: '4.3.1', engine: '4.3.1' })).toThrow(/not installed.*npm ci/)
    })

    it('fails when the pin and the bundled engine disagree', () => {
        expect(() => assertTailwindInstall({ from: project('4.3.2'), pinned: '4.3.2', engine: '4.3.1' })).toThrow(/bundled engine is 4\.3\.1/)
    })

    it('this checkout: the install matches the pin, and the pin matches the bundled engine', () => {
        const pkg = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'))
        const engine = readFileSync(path.join(root, 'src/scripts/build.mjs'), 'utf8').match(/TAILWIND_V4_FILE:\s*'[^']*v(\d+\.\d+\.\d+)/)?.[1]
        expect(engine).toBeTruthy()
        expect(assertTailwindInstall({ from: pathToFileURL(path.join(root, 'src/scripts/build.mjs')).href, pinned: pkg.dependencies.tailwindcss, engine })).toBe(engine)
    })
})

describe('engine gate list guard', () => {
    const full = { TAILWIND_BARE_UTILITIES: ['flex'], TAILWIND_UTILITY_ROOTS: ['p'], FRAMEWORK_CLASSES: ['btn-x'] }

    it('passes when every list has entries', () => {
        expect(() => assertGateLists(full)).not.toThrow()
    })

    it('names each empty list and hints npm ci', () => {
        expect(() => assertGateLists({ ...full, TAILWIND_UTILITY_ROOTS: [], FRAMEWORK_CLASSES: [] })).toThrow(/TAILWIND_UTILITY_ROOTS, FRAMEWORK_CLASSES.*npm ci/)
    })
})

describe('build wiring', () => {
    const build = readFileSync(path.join(root, 'src/scripts/build.mjs'), 'utf8')

    it('checks the install before the build writes anything', () => {
        const body = build.slice(build.indexOf('async function build()'))
        const guard = body.indexOf('assertTailwindInstall(')
        expect(guard).toBeGreaterThan(-1)
        expect(guard).toBeLessThan(body.indexOf('syncScriptSnippets()'))
    })

    it('checks the gate lists before stamping them', () => {
        const body = build.slice(build.indexOf('async function stampEngineGateLists()'))
        const guard = body.indexOf('assertGateLists(')
        expect(guard).toBeGreaterThan(-1)
        expect(guard).toBeLessThan(body.indexOf('fs.writeFileSync'))
    })
})
