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
