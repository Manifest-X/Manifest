import { describe, it, expect } from 'vitest'
import { mergeUtilityCssBlocks } from '../src/scripts/manifest.render.page.mjs'

const layer = (rules) => `@layer utilities {\n${rules.join('\n\n')}\n}`
const shared = [
  '.text-page { color: var(--color-page) }',
  '.bg-surface-1 { background-color: var(--color-surface-1) }',
  '.hover\\:bg-surface-2:hover { background-color: var(--color-surface-2) }',
  '.content-\\[\\"\\}\\"\\]::after { content: "}" }',
  '@media (min-width: 768px) { .md\\:row {\n  flex-direction: row\n} }',
  '@media (min-width: 1280px) { .xl\\:col.xl\\:col { display: flex } }',
]
// Each page emits the shared rules plus its own, in generator order
const pages = [
  [shared[0], '.text-a { color: red }', ...shared.slice(1)],
  [...shared.slice(0, 4), '.bg-b { background: blue }', ...shared.slice(4)],
  [...shared.slice(0, 5), '@media (min-width: 768px) { .md\\:c { display: block } }', shared[5]],
  shared,
]
const blocks = pages.flatMap((rules, i) => [
  { kind: 'critical', css: `.x-cloak { display: none }\n.page-${i % 2} { opacity: 1 }` },
  { kind: 'main', css: layer(rules) },
])

const count = (s, sub) => s.split(sub).length - 1
const isSubsequence = (seq, out) => {
  let at = -1
  return seq.every((r) => (at = out.indexOf(r, at + 1)) >= 0)
}

describe('mergeUtilityCssBlocks', () => {
  it('keeps one copy of each custom utility in one utilities layer', () => {
    const css = mergeUtilityCssBlocks(blocks)
    expect(count(css, '@layer utilities {')).toBe(1)
    for (const r of [...shared, '.text-a { color: red }', '.bg-b { background: blue }']) expect(count(css, r)).toBe(1)
    expect(count(css, '.x-cloak { display: none }')).toBe(1)
    expect(css.indexOf('manifest utilities: critical')).toBeLessThan(css.indexOf('@layer utilities'))
    for (const rules of pages) expect(isSubsequence(rules, css)).toBe(true)
  })

  it('is byte-identical whatever order pages finish in', () => {
    const first = mergeUtilityCssBlocks(blocks)
    const orders = [[...blocks].reverse(), [blocks[5], blocks[2], blocks[7], blocks[0], blocks[3], blocks[6], blocks[1], blocks[4]]]
    for (const o of orders) expect(mergeUtilityCssBlocks(o)).toBe(first)
  })

  it('keeps base rules before breakpoints when page orders disagree', () => {
    const sm = '@media (min-width: 640px) { .sm\\:a { display: none } }'
    const md = '@media (min-width: 768px) { .md\\:a { display: flex } }'
    const css = mergeUtilityCssBlocks([
      { kind: 'main', css: layer(['.a { color: red }', '.b { background: blue }', '.z { margin: 0 }', sm, md]) },
      { kind: 'main', css: layer(['.b { background: blue }', '.a { color: red }', md]) },
      { kind: 'main', css: layer(['.z { margin: 0 }', '.a { color: red }', sm]) },
    ])
    for (const r of ['.a { color: red }', '.b { background: blue }', '.z { margin: 0 }', sm, md]) expect(count(css, r)).toBe(1)
    const lastBase = Math.max(...['.a {', '.b {', '.z {'].map((r) => css.indexOf('\n' + r)))
    expect(lastBase).toBeLessThan(css.indexOf(sm))
    expect(css.indexOf(sm)).toBeLessThan(css.indexOf(md))
  })
})

describe('mergeUtilityCssBlocks conflicts', () => {
  const a = '.a { display: block }'
  const b = '.b { color: red }'
  const smHidden = '@media (min-width: 640px) { .sm\\:hidden.sm\\:hidden { display: none } }'

  it('never moves a breakpoint ahead of a base rule it followed when other pages conflict', () => {
    const css = mergeUtilityCssBlocks([
      { kind: 'main', css: layer([a, b, smHidden]) },
      { kind: 'main', css: layer([b, a]) },
      ...Array.from({ length: 5 }, () => ({ kind: 'main', css: layer([smHidden]) })),
    ])
    for (const r of [a, b, smHidden]) expect(count(css, r)).toBe(1)
    expect(css.indexOf(a)).toBeLessThan(css.indexOf(smHidden))
    expect(css.indexOf(b)).toBeLessThan(css.indexOf(smHidden))
  })

  it('breaks a base/at-rule cycle with the base rule first', () => {
    const css = mergeUtilityCssBlocks([
      { kind: 'main', css: layer([smHidden, a]) },
      { kind: 'main', css: layer([a, smHidden]) },
      { kind: 'main', css: layer([smHidden, a]) },
    ])
    expect(css.indexOf(a)).toBeLessThan(css.indexOf(smHidden))
  })

  it('orders unrelated rules by mean relative position before rule text', () => {
    const css = mergeUtilityCssBlocks([
      { kind: 'main', css: layer(['.z { top: 0 }']) },
      { kind: 'main', css: layer(['.b { top: 0 }', '.a { top: 0 }']) },
    ])
    const at = (r) => css.indexOf(r)
    expect(at('.b {')).toBeLessThan(at('.z {'))
    expect(at('.z {')).toBeLessThan(at('.a {'))
  })

  it('dedupes rules that differ only in whitespace', () => {
    const css = mergeUtilityCssBlocks([
      { kind: 'main', css: layer(['.p { color: red; }', '.q { content: "a  b" }']) },
      { kind: 'main', css: layer(['.p {\n  color: red\n}', '.q { content: "a b" }']) },
    ])
    expect(count(css, '.p')).toBe(1)
    expect(count(css, '.q')).toBe(2)
  })

  it('keeps /*! */ notices once and drops plain comments', () => {
    const notice = '/*! tailwindcss v4 | MIT License */'
    const css = mergeUtilityCssBlocks([
      { kind: 'main', css: `${notice}\n/* plain */\n${layer([a])}` },
      { kind: 'main', css: `${notice}\n${layer([a])}` },
    ])
    expect(count(css, notice)).toBe(1)
    expect(css).not.toContain('/* plain */')
    expect(count(css, a)).toBe(1)
  })
})
