import { describe, it, expect, afterAll } from 'vitest'
import { createHash } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { compareTrees, diffInTarball, lineSet, normalise, pickVersions } from '../scripts/release-check.mjs'

const sri = s => `sha384-${createHash('sha384').update(s).digest('base64')}`
const tree = (v, body = 'run()') => {
    const js = `const BUILD_VERSION = '${v}';\n${body}\n`
    return new Map([
        ['package.json', Buffer.from(`{ "name": "x", "version": "${v}" }`)],
        ['lib/a.js', Buffer.from(js)],
        ['lib/manifest.integrity.json', Buffer.from(JSON.stringify({ 'a.js': sri(js) }))],
    ])
}
const tmp = mkdtempSync(join(tmpdir(), 'rc-test-'))
afterAll(() => rmSync(tmp, { recursive: true, force: true }))

describe('release-check', () => {
    it('version bump with matching integrity is stamps only', () => {
        expect(compareTrees(tree('1.0.9'), tree('1.0.10'), '1.0.9', '1.0.10', tmp).verdict).toBe('stamps-only')
    })
    it('real edit is reported, integrity entry included', () => {
        const r = compareTrees(tree('1.0.9'), tree('1.0.10', 'run(2)'), '1.0.9', '1.0.10', tmp)
        expect(r.verdict).toBe('changes')
        expect(r.changed.map(c => c.file).sort()).toEqual(['lib/a.js', 'lib/manifest.integrity.json'])
        expect(r.changed.find(c => c.file === 'lib/a.js')).toMatchObject({ add: 1, del: 1 })
    })
    it('integrity hash that does not match its file is not a stamp', () => {
        const n = tree('1.0.10')
        n.set('lib/manifest.integrity.json', Buffer.from(JSON.stringify({ 'a.js': sri('other') })))
        expect(compareTrees(tree('1.0.9'), n, '1.0.9', '1.0.10', tmp).verdict).toBe('changes')
    })
    it('a loader embedding the module map hash is a stamp when the map is', () => {
        const withLoader = (v) => {
            const t = tree(v)
            const map = t.get('lib/manifest.integrity.json')
            t.set('lib/manifest.js', Buffer.from(`const LOADER_VERSION = '${v}';\nconst MODULES_INTEGRITY = '${sri(map)}';\n`))
            return t
        }
        expect(compareTrees(withLoader('1.0.9'), withLoader('1.0.10'), '1.0.9', '1.0.10', tmp).verdict).toBe('stamps-only')
        const edited = withLoader('1.0.10')
        edited.set('lib/manifest.js', Buffer.from(`const LOADER_VERSION = '1.0.10';\nconst MODULES_INTEGRITY = '${sri('other')}';\n`))
        expect(compareTrees(withLoader('1.0.9'), edited, '1.0.9', '1.0.10', tmp).verdict).toBe('changes')
    })
    it('normalise leaves longer versions alone', () => {
        expect(normalise('1.0.9 1.0.90 1.0.9.1 v1.0.9', '1.0.9', '1.0.10')).toBe('1.0.10 1.0.90 1.0.9.1 v1.0.9')
    })
    it('previous version is the last stable publish before the new one', () => {
        const time = { created: 't', modified: 't', '1.0.0': '2026-01-01', '1.0.1-next.0': '2026-01-02', '1.0.1': '2026-01-03' }
        expect(pickVersions(time, '1.0.1')).toEqual({ newV: '1.0.1', prevV: '1.0.0' })
    })
    it('rejects a reversed or unknown previous version', () => {
        const time = { created: 't', modified: 't', '1.0.0': '2026-01-01', '1.0.1': '2026-01-03' }
        expect(() => pickVersions(time, '1.0.1', '1.0.0', '1.0.1')).toThrow(/not published before/)
        expect(() => pickVersions(time, '1.0.1', '1.0.1', '9.9.9')).toThrow(/not found/)
    })
    describe('a file with a NUL past its first 8000 bytes', () => {
        const nul = `${'// filler\n'.repeat(900)}const SEP = '\0';\n`
        const pack = (v, body) => new Map([['lib/u.js', Buffer.from(`${nul}const V = '${v}';\n${body}\n`)]])
        const before = pack('1.0.9', 'sheet.textContent = finalCss;'), after = pack('1.0.10', 'this.writeUtilities(finalCss);')
        const diff = '--- a/lib/u.js\n+++ b/lib/u.js\n@@ -1 +1 @@\n-sheet.textContent = finalCss;\n+this.writeUtilities(finalCss);'
        it('its shipped commit is shipped, and missing from a tarball without it', () => {
            expect(diffInTarball(diff, lineSet(before), lineSet(after))).toBe('shipped')
            expect(diffInTarball(diff, lineSet(before), lineSet(pack('1.0.10', 'sheet.textContent = finalCss;')))).toBe('missing')
        })
        it('its changes are counted, and a version bump alone is a stamp', () => {
            expect(compareTrees(before, after, '1.0.9', '1.0.10', tmp).changed).toEqual([{ file: 'lib/u.js', add: 1, del: 1 }])
            expect(compareTrees(before, pack('1.0.10', 'sheet.textContent = finalCss;'), '1.0.9', '1.0.10', tmp).verdict).toBe('stamps-only')
        })
    })
})
