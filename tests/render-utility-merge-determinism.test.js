/**
 * Pages render concurrently, so per-page utility blocks reach mergeUtilityCssBlocks in completion
 * order. The merged sheet must not depend on that order, and rules one page carries that set a
 * common property must keep that page's order (later wins among equal specificity).
 */
import { describe, it, expect } from 'vitest'
import { mergeUtilityCssBlocks } from '../src/scripts/manifest.render.page.mjs'

const layered = (rules) => `@layer utilities {\n${rules.join('\n\n')}\n}`

// Canonical order as the runtime compiler sorts it: base rules, variants, then at-rules
const CANON = [
  '.p-2 { padding: 0.5rem }',
  '.p-4 { padding: 1rem }',
  '.text-brand { color: var(--color-brand) }',
  '.outlined { outline: 1px solid var(--color-line) }',
  '.hover\\:text-brand:hover { color: var(--color-brand) }',
  '.focus-within\\:outlined:focus-within { outline: 1px solid var(--color-line) }',
  '.after\\:content-\\[\\\'\\{\\\'\\]::after { content: \'{\' }',
  '@media (min-width: 48rem) { .md\\:p-4 { padding: 1rem } }',
  '@media (min-width: 64rem) { .lg\\:p-2 { padding: 0.5rem } }',
]

// Seeded PRNG so failures reproduce
function rng(seed) {
  return () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 2 ** 32 }
}
function shuffle(list, rand) {
  const a = list.slice()
  for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rand() * (i + 1)); [a[i], a[j]] = [a[j], a[i]] }
  return a
}

// Pages carry ordered subsets of the canonical rules
function pageBlocks(rand, pages) {
  const blocks = []
  for (let p = 0; p < pages; p++) {
    const rules = CANON.filter(() => rand() < 0.55)
    if (!rules.length) rules.push(CANON[p % CANON.length])
    blocks.push({ kind: 'main', css: layered(rules) })
    if (p % 3 === 0) blocks.push({ kind: 'main', css: layered(rules) })
  }
  blocks.push({ kind: 'critical', css: '.hidden { display: none }\n.block { display: block }' })
  blocks.push({ kind: 'critical', css: '.block { display: block }' })
  return blocks
}

const rulesOf = (css) => CANON.filter((r) => css.includes(r))
const prop = (rule) => rule.match(/\{\s*(?:[^{]*\{\s*)?([\w-]+)\s*:/)[1]

describe('mergeUtilityCssBlocks', () => {
  it('gives byte-identical output for any block order', () => {
    const rand = rng(7)
    const blocks = pageBlocks(rand, 24)
    const first = mergeUtilityCssBlocks(blocks)
    for (let n = 0; n < 50; n++) expect(mergeUtilityCssBlocks(shuffle(blocks, rand))).toBe(first)
  })

  it('emits each rule once and keeps every page\'s order', () => {
    const rand = rng(11)
    const blocks = pageBlocks(rand, 30)
    const out = mergeUtilityCssBlocks(shuffle(blocks, rand))
    for (const r of CANON) {
      if (!blocks.some((b) => b.css.includes(r))) continue
      expect(out.split(r).length - 1).toBe(1)
    }
    for (const b of blocks.filter((x) => x.kind === 'main')) {
      const rules = rulesOf(b.css)
      for (let i = 0; i < rules.length; i++) for (let j = i + 1; j < rules.length; j++) {
        if (prop(rules[i]) === prop(rules[j])) expect(out.indexOf(rules[i])).toBeLessThan(out.indexOf(rules[j]))
      }
    }
    expect(out.indexOf('manifest utilities: critical')).toBeLessThan(out.indexOf('/* manifest utilities */'))
    expect(out.match(/@layer utilities \{/g)).toHaveLength(1)
  })

  it('keeps the last copy of a rule a page repeats', () => {
    const out = mergeUtilityCssBlocks([
      { kind: 'main', css: layered(['.a { color: red }', '.b { color: blue }', '.a { color: red }']) },
    ])
    expect(out.indexOf('.b {')).toBeLessThan(out.indexOf('.a {'))
    expect(out.split('.a {').length - 1).toBe(1)
  })

  it('settles pages that disagree in a fixed order and reports it', () => {
    const x = '.x { color: red }', y = '.y { color: blue }'
    const blocks = [{ kind: 'main', css: layered([x, y]) }, { kind: 'main', css: layered([y, x]) }]
    const a = {}, b = {}
    const out = mergeUtilityCssBlocks(blocks, a)
    expect(mergeUtilityCssBlocks(blocks.slice().reverse(), b)).toBe(out)
    expect(a.conflicts).toBe(1)
    expect(b.conflicts).toBe(1)
  })

  it('follows the order most pages give when pages disagree', () => {
    const late = '.bg-stone-400 { background-color: var(--color-stone-400) }'
    const early = '.bg-surface-1 { background-color: var(--color-surface-1) }'
    const other = '.text-brand { color: var(--color-brand) }'
    const majority = { kind: 'main', css: layered([early, other, late]) }
    const minority = { kind: 'main', css: layered([late, early]) }
    for (const blocks of [[majority, majority, majority, minority], [minority, majority, majority, majority]]) {
      const out = mergeUtilityCssBlocks(blocks)
      expect(out.indexOf(early)).toBeLessThan(out.indexOf(late))
    }
  })

  it('orders unrelated rules plain-first, then by text, whatever the pages say', () => {
    const out = mergeUtilityCssBlocks([
      { kind: 'main', css: layered(['@media (min-width: 48rem) { .md\\:p-4 { padding: 1rem } }', '.z { color: red }', '.a { margin: 0 }']) },
    ])
    expect(out.indexOf('.a {')).toBeLessThan(out.indexOf('.z {'))
    expect(out.indexOf('.z {')).toBeLessThan(out.indexOf('@media'))
  })

  it('splits rules with braces in strings, escapes and comments', () => {
    const tricky = '.c\\{ { content: "}" }'
    const out = mergeUtilityCssBlocks([
      { kind: 'main', css: layered(['/* note */', tricky, '.d { color: red /* x */ }']) },
      { kind: 'main', css: layered([tricky]) },
    ])
    expect(out).toBe('/* manifest utilities */\n\n@layer utilities {\n.c\\{ { content: "}" }\n\n.d { color: red /* x */ }\n}')
  })
})
