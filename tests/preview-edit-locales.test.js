/**
 * The edit bar's translations: every locale keeps each string's {n} placeholders, has no keys the
 * bar no longer shows, and covers nearly all of the ones it does (the rest show in English).
 * Strings changed since the last translation pass are listed in fixtures/preview-edit-strings-pending.json
 * (node scripts/edit-strings.mjs --pending); a translation pass empties it.
 */
import { it, expect } from 'vitest'
import { readFileSync, readdirSync } from 'node:fs'
import path from 'path'
import { fileURLToPath } from 'url'
import { editStrings } from '../scripts/edit-strings.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url)), DIR = path.join(HERE, '../packages/run/locales')
const strings = editStrings(), known = new Set(strings)
const pending = JSON.parse(readFileSync(path.join(HERE, 'fixtures/preview-edit-strings-pending.json'), 'utf8'))
const untranslated = new Set(pending.untranslated), retired = new Set(pending.retired)
const holes = (s) => (s.match(/\{\d\}/g) || []).sort().join()
const locales = readdirSync(DIR).filter(f => f.endsWith('.json')).map(f => [f, JSON.parse(readFileSync(path.join(DIR, f), 'utf8'))])

for (const [f, t] of locales) {
    it(f, () => {
        expect(Object.keys(t).filter(k => !known.has(k) && !retired.has(k))).toEqual([])
        expect(Object.entries(t).filter(([k, v]) => typeof v !== 'string' || holes(k) !== holes(v)).map(([k]) => k)).toEqual([])
        expect(strings.filter(s => !(s in t) && !untranslated.has(s)).length / strings.length).toBeLessThan(0.05)
    })
}

it('the pending list only names real gaps', () => {
    expect(pending.untranslated.filter(s => !known.has(s) || locales.every(([, t]) => s in t))).toEqual([])
    expect(pending.retired.filter(k => known.has(k) || !locales.some(([, t]) => k in t))).toEqual([])
})

it('finds strings built from choices, attributes with moving parts, the add menu, and server replies', () => {
    const cat = JSON.parse(readFileSync(path.join(HERE, '../packages/run/preview-edit-elements.json'), 'utf8'))
    const names = cat.groups.concat(cat.items.map(m => m.name)).filter(s => !/^[A-Z_]+$/.test(s))
    expect(names.filter(s => !known.has(s))).toEqual([])
    const built = ['Hide in this preview', 'Show in this preview', 'Light mode: {0}', 'Dark mode: {0} (same as light)', '{0} (dark mode)', 'Brand colour', 'Saved',
        'This is locked, so its styles can\'t be changed here.', 'This element appears {0} times in the source, so it can\'t be told apart. Ask your AI to make this change.']
    expect(built.filter(s => !known.has(s))).toEqual([])
    const noise = ['return ({0} )', 'tag{0}', 'toast{0}', 'BUTTON,INPUT,SELECT,TEXTAREA,A,LABEL', 'width .2s ease, height .2s ease']
    expect(noise.filter(s => known.has(s))).toEqual([])
})
