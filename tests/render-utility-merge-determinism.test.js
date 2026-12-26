/**
 * Pages render concurrently, so per-page utility blocks reach mergeUtilityCssBlocks in completion
 * order. The merged sheet must not depend on that order, and rules one page carries that set a
 * common property must keep that page's order (later wins among equal specificity).
 */
import { describe, it, expect } from 'vitest'
import { mergeUtilityCssBlocks } from '../src/scripts/manifest.render.page.mjs'
import { budget } from './helpers/time-budget.js'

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

  it('breaks a cycle inside it, never on a rule only downstream of it', () => {
    const a = '.a { color: red }', b = '.b { color: blue }', c = '.c { color: green }', d = '.zd { color: pink }'
    const pages = (rules, n) => Array.from({ length: n }, () => ({ kind: 'main', css: layered(rules) }))
    const stats = {}
    const out = mergeUtilityCssBlocks([...pages([a, b], 3), ...pages([b, c], 3), ...pages([c, a], 3), ...pages([c, d], 1)], stats)
    expect(out.indexOf(c)).toBeLessThan(out.indexOf(d))
    expect(stats.conflicts).toBe(1)
  })

  it('reports a cycle no single pair shows', () => {
    const a = '.a { color: red }', b = '.b { color: blue }', c = '.c { color: green }'
    const stats = {}
    mergeUtilityCssBlocks([[a, b], [b, c], [c, a]].map((r) => ({ kind: 'main', css: layered(r) })), stats)
    expect(stats.conflicts).toBe(1)
  })

  it('relates shorthands, aliases and logical forms, and declarations hidden by comments, strings or nesting', () => {
    const pairs = [
      ['width: 1rem', 'inline-size: 2rem'], ['height: 1rem', 'block-size: 2rem'],
      ['white-space: nowrap', 'text-wrap: balance'], ['word-wrap: break-word', 'overflow-wrap: normal'],
      ['gap: 1rem', 'grid-gap: 2rem'], ['columns: 2', 'column-count: 3'], ['page-break-before: always', 'break-before: auto'],
      ['padding: 1rem', 'padding-inline-start: 0'], ['inset: 0', 'top: 1px'], ['all: unset', 'color: red'],
    ]
    for (const [x, y] of pairs) {
      const first = `.zz { ${x} }`, second = `.aa { ${y} }`
      const out = mergeUtilityCssBlocks([{ kind: 'main', css: layered([first, second]) }])
      expect(out.indexOf(first), `${x} / ${y}`).toBeLessThan(out.indexOf(second))
    }
    for (const [first, second] of [
      ['.zz { @supports (x: y) { .k { margin: 0 } } color: red }', '.aa { color: blue }'],
      ['.zz { /* c */ color: red }', '.aa { color: blue }'],
      ['.zz { content: \'{\'; color: red }', '.aa { color: blue }'],
    ]) {
      const out = mergeUtilityCssBlocks([{ kind: 'main', css: layered([first, second]) }])
      expect(out.indexOf(first), first).toBeLessThan(out.indexOf(second))
    }
  })

  it('drops an unclosed rule without swallowing the rules after it', () => {
    const stats = {}
    const out = mergeUtilityCssBlocks([
      { kind: 'main', css: '@layer utilities {\n.a { color: red }\n\n.b { margin: 0 }\n\n.x { padding: 0' },
      { kind: 'main', css: layered(['.c { color: blue }']) },
    ], stats)
    expect(out).toContain('.a { color: red }')
    expect(out).toContain('.b { margin: 0 }')
    expect(out).toContain('.c { color: blue }')
    expect(out).not.toContain('.x {')
    expect(stats.truncated).toBe(1)
  })

  it('drops a rule cut before its brace and a stray closing brace', () => {
    const stats = {}
    const out = mergeUtilityCssBlocks([
      { kind: 'main', css: '@layer utilities {\n.a { color: red }\n\n.b' },
      { kind: 'main', css: layered(['.c { color: blue }']) },
      { kind: 'critical', css: '.k { margin: 0 } .q' },
      { kind: 'critical', css: '.m { padding: 0 }}' },
    ], stats)
    expect(out).toContain('@layer utilities {\n.a { color: red }\n\n.c { color: blue }\n}')
    expect(out).not.toMatch(/\.b\b|\.q\b/)
    expect(out).not.toMatch(/\}\s*\}\s*\n\n/)
    expect(stats.truncated).toBe(3)
  })

  it('breaks an upstream cycle before a downstream one', () => {
    const r = (n) => `.${n} { color: ${n} }`
    const pages = (x, y, n) => Array.from({ length: n }, () => ({ kind: 'main', css: layered([r(x), r(y)]) }))
    const out = mergeUtilityCssBlocks([
      ...pages('e', 'f', 10), ...pages('f', 'g', 10), ...pages('g', 'e', 10), ...pages('g', 'a', 1),
      ...pages('a', 'b', 5), ...pages('b', 'c', 5), ...pages('c', 'a', 1),
    ])
    const at = (n) => out.indexOf(r(n))
    expect(at('a')).toBeLessThan(at('b'))
    expect(at('b')).toBeLessThan(at('c'))
  })

  it('keeps @layer statements ahead of rules', () => {
    const out = mergeUtilityCssBlocks([{ kind: 'main', css: layered(['@media (x) { .m { color: red } }', '.p { color: blue }', '@layer x, y;']) }])
    expect(out.indexOf('@layer x, y;')).toBeLessThan(out.indexOf('.p {'))
  })

  it('stays fast on large sites', () => {
    let seed = 5
    const rand = () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32
    const pool = Array.from({ length: 3000 }, (_, i) => `.u${i} { prop${i % 40}: ${i}px }`)
    const blocks = Array.from({ length: 100 }, () => {
      const pick = new Set()
      while (pick.size < 1000) pick.add(pool[Math.floor(rand() * pool.length)])
      return { kind: 'main', css: layered([...pick]) }
    })
    const t = Date.now()
    mergeUtilityCssBlocks(blocks)
    expect(Date.now() - t).toBeLessThan(budget(5000))
  }, budget(20000))
})
