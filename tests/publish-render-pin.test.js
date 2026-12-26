/**
 * mnfst-publish downloads one exact mnfst-render, never whatever is newest.
 */
import { it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { RENDER_VERSION } from '../packages/publish/manifest.publish.mjs'

it('pins the mnfst-render it downloads to an exact version', () => {
    expect(RENDER_VERSION).toMatch(/^\d+\.\d+\.\d+$/)
    const src = readFileSync(new URL('../packages/publish/manifest.publish.mjs', import.meta.url), 'utf8')
    expect(src).toContain('`mnfst-render@${RENDER_VERSION}`')
    expect(src).not.toMatch(/runCommand\('npx', \['mnfst-render'\]/)
})

it('uses an mnfst-render installed in the project or a folder above it', async () => {
    const { mkdtempSync, mkdirSync, writeFileSync, rmSync } = await import('node:fs')
    const { tmpdir } = await import('node:os')
    const { join } = await import('node:path')
    const { hasOwnRender } = await import('../packages/publish/manifest.publish.mjs')
    const top = mkdtempSync(join(tmpdir(), 'mnfst-render-pin-'))
    const site = join(top, 'apps', 'site'); mkdirSync(site, { recursive: true })
    try {
        expect(hasOwnRender(site)).toBe(false)
        mkdirSync(join(top, 'node_modules', '.bin'), { recursive: true })
        writeFileSync(join(top, 'node_modules', '.bin', process.platform === 'win32' ? 'mnfst-render.cmd' : 'mnfst-render'), '')
        expect(hasOwnRender(site)).toBe(true)
    } finally { rmSync(top, { recursive: true, force: true }) }
})
