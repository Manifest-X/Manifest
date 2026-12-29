/**
 * @vitest-environment happy-dom
 *
 * Gradient theme values: --background-image-<name> → bg-<name>, Tailwind's own
 * namespace. Checks the live browser compiler and the node compiler agree.
 */
import { readFileSync } from 'fs'
import { join, dirname } from 'path'
import { fileURLToPath } from 'url'
import { describe, it, expect } from 'vitest'
import { compileUtilities } from '../lib/manifest.utilities.node.mjs'

const __dirname = dirname(fileURLToPath(import.meta.url))

window.tailwind = {}
window.ManifestComponentsRegistry = { manifest: {} }
await import(/* @vite-ignore */ 'data:text/javascript,' + encodeURIComponent(
    readFileSync(join(__dirname, '../lib/manifest.utilities.js'), 'utf8')
))
const live = window.ManifestUtilities

function liveCompile(classes, themeCss) {
    const usedData = { classes: Array.from(new Set(classes)), variableSuffixes: [] }
    return live.orderedUtilitiesCss(live.generateOrderedUtilities(themeCss, usedData))
}

const THEME = `:root {
    --color-brand: #ff0000;
    --background-image-hero: linear-gradient(90deg, var(--color-brand), #0000ff);
}
.dark { --background-image-hero: linear-gradient(90deg, #000, #111); }`

describe('--background-image-* theme values', () => {
    it('compiles bg-<name> to background-image', () => {
        const css = liveCompile(['bg-hero'], THEME)
        expect(css).toContain('.bg-hero { background-image: var(--background-image-hero) }')
    })

    it('supports variants', () => {
        const css = liveCompile(['hover:bg-hero', 'md:bg-hero', 'dark:bg-hero'], THEME)
        expect(css).toContain('.hover\\:bg-hero:hover { background-image: var(--background-image-hero) }')
        expect(css).toMatch(/@media[^{]*\{\s*\.md\\:bg-hero \{ background-image: var\(--background-image-hero\) \}/)
        expect(css).toMatch(/\.dark\\:bg-hero[^{]*\{ background-image: var\(--background-image-hero\) \}/)
    })

    it('emits no opacity form', () => {
        const css = liveCompile(['bg-hero/50'], THEME)
        expect(css).not.toContain('bg-hero\\/50')
        expect(css).not.toContain('color-mix')
    })

    it('leaves colour utilities alone', () => {
        const css = liveCompile(['bg-brand', 'bg-brand/50', 'text-brand'], THEME)
        expect(css).toContain('.bg-brand { background-color: var(--color-brand) }')
        expect(css).toContain('color-mix(in oklch, var(--color-brand) 50%, transparent)')
        expect(css).not.toContain('background-image')
    })

    it('does not emit a class for a gradient that is not used', () => {
        expect(liveCompile(['bg-brand'], THEME)).not.toContain('bg-hero')
    })

    it('node compile matches the browser compiler', async () => {
        const classes = ['bg-hero', 'hover:bg-hero', 'bg-hero/50', 'bg-brand']
        const node = await compileUtilities({ classes, themeCss: THEME })
        expect(node).toContain('.bg-hero { background-image: var(--background-image-hero) }')
        expect(node).toContain('.hover\\:bg-hero:hover { background-image: var(--background-image-hero) }')
        expect(node).not.toContain('bg-hero\\/50')
        for (const line of liveCompile(classes, THEME).split('\n').filter(Boolean)) {
            expect(node).toContain(line.trim())
        }
    })
})
