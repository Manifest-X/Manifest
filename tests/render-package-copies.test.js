/**
 * packages/render carries byte copies of three src/scripts files (written by
 * packages/render/scripts/sync-render.mjs, run from `npm run build`). Fails on drift.
 */
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const files = ['manifest.render.mjs', 'manifest.render.page.mjs', 'manifest.tailwind.variants.mjs']

describe('packages/render copies match src/scripts', () => {
    for (const name of files) {
        it(name, () => {
            const src = readFileSync(path.join(root, 'src/scripts', name))
            const pkg = readFileSync(path.join(root, 'packages/render', name))
            expect(
                src.equals(pkg),
                `packages/render/${name} differs from src/scripts/${name}. Edit src/scripts, then run: npm run build (or node packages/render/scripts/sync-render.mjs)`
            ).toBe(true)
        })
    }
})
