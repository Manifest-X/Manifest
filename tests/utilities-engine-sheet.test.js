/**
 * @vitest-environment happy-dom
 *
 * Tailwind engine sheet writes (manifest.utilities.engine-sheet.js): unchanged output isn't rewritten,
 * new utilities are inserted where a full rewrite puts them, anything else is a full write, and
 * classes waiting in templates reach the engine at load. Cascade in real Chrome: e2e/utilities-engine-sheet.
 */
import { readFileSync } from 'fs'
import { createRequire } from 'module'
import { join, dirname } from 'path'
import { fileURLToPath } from 'url'
import { describe, it, expect, beforeAll, beforeEach, vi } from 'vitest'

const dir = dirname(fileURLToPath(import.meta.url))
const read = (p) => readFileSync(join(dir, '..', p), 'utf8')
const require = createRequire(import.meta.url)
const { compile } = require('tailwindcss')
const wait = (ms = 30) => new Promise(r => setTimeout(r, ms))
const INPUT = '@layer theme, base, components, utilities;\n@layer theme { @theme default { --spacing: 0.25rem; --color-red-500: red; --breakpoint-md: 48rem; --shadow-md: 0 1px 2px #000; } }\n@layer utilities { @tailwind utilities; }'
const BASE = ['p-1', 'text-red-500', 'shadow-md']

class LayerRule {
    constructor(name, rules) { this.name = name; this.cssRules = rules }
    insertRule(rule, at) {
        if (this.refuse) throw new SyntaxError('refused')
        this.cssRules.splice(at, 0, rule)
    }
}
let mod
let writes
// A <style> with a stand-in sheet: the layer's rules follow raw text writes, as a browser's would
function engineStyle(css) {
    const style = document.createElement('style')
    const node = Object.getOwnPropertyDescriptor(Element.prototype, 'textContent')
    const layer = new LayerRule('utilities', [])
    Object.defineProperty(style, 'sheet', { value: { cssRules: [layer] } })
    const reparse = () => { layer.cssRules = mod.splitEngineCss(node.get.call(style))?.rules.slice() ?? [] }
    node.set.call(style, css)
    reparse()
    document.head.append(style)
    mod.adoptEngineSheet(style)
    writes = []
    new MutationObserver(() => { writes.push(node.get.call(style)); reparse() }).observe(style, { childList: true, characterData: true, subtree: true })
    return { style, layer, raw: () => node.get.call(style) }
}

beforeAll(() => {
    globalThis.CSSLayerBlockRule = LayerRule
    mod = new Function(`${read('src/scripts/utilities/manifest.utilities.engine-sheet.js')}
        return { splitEngineCss, insertedRules, adoptEngineSheet, engineSheetListeners }`)()
})
beforeEach(() => { document.head.innerHTML = ''; delete window.__manifestRender })

describe('engine sheet: reading the output', () => {
    it('splits into rules that rebuild the text', async () => {
        const css = (await compile(INPUT)).build([...BASE, 'md:hover:p-2', 'before:content-["}"]', 'space-y-2'])
        const parts = mod.splitEngineCss(css)
        expect(parts.rules.length).toBe(6)
        expect(parts.before + parts.rules.join('') + parts.after).toBe(css)
    })

    it('refuses text shaped any other way', () => {
        expect(mod.splitEngineCss('.a{}')).toBeNull()
        expect(mod.splitEngineCss('\n@layer utilities {\n  .a {\n    b: c;\n  }\n}\n@layer utilities {\n  .b {\n    b: c;\n  }\n}\n')).toBeNull()
        expect(mod.splitEngineCss('\n@layer utilities {\n  /*! x */\n}\n')).toBeNull()
        expect(mod.splitEngineCss('\n@layer utilities {\n  .a {\n')).toBeNull()
    })

    it('reports insertions only when nothing was removed or changed', () => {
        expect(mod.insertedRules(['a', 'c'], ['a', 'b', 'c', 'd'])).toEqual([1, 3])
        expect(mod.insertedRules(['a', 'c'], ['a', 'b'])).toBeNull()
        expect(mod.insertedRules(['a', 'b'], ['b', 'a'])).toBeNull()
    })
})

describe('engine sheet: writing', () => {
    it('leaves the text node alone when the output is unchanged', async () => {
        const { style } = engineStyle((await compile(INPUT)).build(BASE))
        style.textContent = String(style.textContent)
        await wait()
        expect(writes).toEqual([])
    })

    it('matches a full rewrite after classes arrive one at a time, in any order', async () => {
        const classes = ['p-4', 'px-2', 'md:p-6', 'hover:p-3', 'md:hover:p-1', 'p-[7px]', '!p-9', 'text-red-500/50', 'flex', 'block', 'md:block', 'dark:flex', 'mt-2', '-mt-2', 'first:mt-1']
        const want = (await compile(INPUT)).build([...BASE, 'p-0', ...classes])
        for (const order of [classes, [...classes].reverse(), [...classes].sort()]) {
            const engine = await compile(INPUT)
            const { style, layer } = engineStyle(engine.build([...BASE, 'p-0']))
            for (const c of order) style.textContent = engine.build([c])
            await wait()
            expect(writes).toEqual([])
            expect(style.textContent).toBe(want)
            expect(layer.cssRules).toEqual(mod.splitEngineCss(want).rules)
        }
    })

    it('rewrites when a theme variable or @property arrives', async () => {
        const engine = await compile(INPUT)
        const { style, raw } = engineStyle(engine.build(['p-1']))
        style.textContent = engine.build(['text-red-500'])
        expect(raw()).toContain('--color-red-500')
        style.textContent = engine.build(['shadow-md'])
        expect(raw()).toContain('@property --tw-shadow')
    })

    it('rewrites when the live sheet does not hold the expected rules, or refuses one', async () => {
        for (const spoil of [(l) => l.cssRules.pop(), (l) => { l.refuse = true }]) {
            const engine = await compile(INPUT)
            const { style, layer, raw } = engineStyle(engine.build(BASE))
            spoil(layer)
            style.textContent = engine.build(['flex'])
            expect(raw()).toBe(style.textContent)
            expect(raw()).toContain('.flex')
        }
    })

    it('always writes text while prerendering', async () => {
        window.__manifestRender = true
        const engine = await compile(INPUT)
        const { style, raw } = engineStyle(engine.build(BASE))
        style.textContent = engine.build(['flex'])
        expect(raw()).toContain('.flex')
    })

    it('writes inserted rules back when the style moves', async () => {
        const engine = await compile(INPUT)
        const { style, raw } = engineStyle(engine.build(BASE))
        style.textContent = engine.build(['flex'])
        expect(raw()).not.toContain('.flex')
        document.head.append(document.createElement('meta'), style)
        await wait()
        expect(raw()).toContain('.flex')
    })

    it('tells listeners the output changed without a text write', async () => {
        const engine = await compile(INPUT)
        const { style } = engineStyle(engine.build(BASE))
        const heard = vi.fn()
        mod.engineSheetListeners.add(heard)
        style.textContent = engine.build(['flex'])
        await wait()
        expect(heard).toHaveBeenCalledTimes(1)
        mod.engineSheetListeners.clear()
    })
})

describe('engine sheet: with the module and the bundled engine', () => {
    it('skips the write for a class no utility matches, and compiles template classes at load', async () => {
        document.body.innerHTML = `<div class="mt-[1px]"></div><template><p class="mt-[41px]" :class="x ? 'mt-[43px]' : ''"></p></template>`
        window.tailwind = {}
        window.ManifestComponentsRegistry = { manifest: {} }
        await import(/* @vite-ignore */ 'data:text/javascript,' + encodeURIComponent(read('lib/manifest.utilities.js')))
        new Function(read('src/scripts/tailwind.v4.3.1.js'))()
        const engine = () => [...document.querySelectorAll('style')].find(s => !s.id && s.textContent.startsWith('/*! tailwindcss'))
        for (let i = 0; i < 100 && !engine()?.textContent.includes('43px'); i++) await wait()
        expect(engine().textContent).toContain('41px')
        expect(engine().textContent).toContain('43px')
        let count = 0
        new MutationObserver(() => count++).observe(engine(), { childList: true, characterData: true, subtree: true })
        const p = document.createElement('p')
        p.className = 'zz1'
        document.body.append(p)
        await wait(100)
        expect(count).toBe(0)
    })
})
