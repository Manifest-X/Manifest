import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

// Package READMEs ship in the npm tarballs.
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const BARE = /npx mnfst-[a-z]+\b(?!-)(?!@\d+\.\d+\.\d+\b|@<version>)/

describe('package READMEs', () => {
    for (const name of ['publish', 'render', 'run', 'test', 'types', 'export']) {
        it(`mnfst-${name}: every npx command carries a version, and the README says how to find it`, () => {
            const readme = fs.readFileSync(path.join(ROOT, 'packages', name, 'README.md'), 'utf8')
            expect(readme).toContain(`npx mnfst-${name}@<version>`)
            expect(readme).toContain(`\`npm view mnfst-${name} version\``)
            for (const line of readme.split('\n')) expect(line).not.toMatch(BARE)
        })
    }
})
