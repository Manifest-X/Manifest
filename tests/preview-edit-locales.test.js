/**
 * The edit bar's translations: every locale keeps each string's {n} placeholders, has no keys the
 * bar no longer shows, and covers nearly all of the ones it does (the rest show in English).
 */
import { it, expect } from 'vitest'
import { readFileSync, readdirSync } from 'node:fs'
import path from 'path'
import { fileURLToPath } from 'url'
import { editStrings } from '../scripts/edit-strings.mjs'

const DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '../packages/run/locales')
const strings = editStrings(), known = new Set(strings)
const holes = (s) => (s.match(/\{\d\}/g) || []).sort().join()

for (const f of readdirSync(DIR).filter(f => f.endsWith('.json'))) {
    it(f, () => {
        const t = JSON.parse(readFileSync(path.join(DIR, f), 'utf8'))
        expect(Object.keys(t).filter(k => !known.has(k))).toEqual([])
        expect(Object.entries(t).filter(([k, v]) => typeof v !== 'string' || holes(k) !== holes(v)).map(([k]) => k)).toEqual([])
        expect(strings.filter(s => !(s in t)).length / strings.length).toBeLessThan(0.05)
    })
}
