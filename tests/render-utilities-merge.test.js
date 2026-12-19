import { describe, it, expect } from 'vitest'
import { mergeUtilityCssBlocks, mergeRuleSequences, cssRuleKey, splitCssStatements } from '../src/scripts/manifest.render.page.mjs'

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

describe('mergeRuleSequences constraints', () => {
  const isAt = (k) => k.startsWith('@')
  const pairsOf = (pages) => {
    const before = new Set()
    for (const p of pages) for (let i = 0; i < p.length; i++) for (let j = i + 1; j < p.length; j++) if (p[i] !== p[j]) before.add(p[i] + '|' + p[j])
    return [...before].filter((k) => !before.has(k.split('|').reverse().join('|'))).map((k) => k.split('|'))
  }
  const hasCycle = (nodes, pairs) => {
    const adj = new Map(nodes.map((n) => [n, []]))
    for (const [a, b] of pairs) adj.get(a).push(b)
    const st = new Map()
    let cyc = false
    const dfs = (v) => { st.set(v, 1); for (const w of adj.get(v)) { if (st.get(w) === 1) cyc = true; else if (!st.has(w)) dfs(w) } st.set(v, 2) }
    for (const n of nodes) if (!st.has(n)) dfs(n)
    return cyc
  }

  it('keeps a breakpoint after a base rule no page puts it before, across a three-page cycle', () => {
    const flex = '.flex { display: flex }'
    const p2 = '.p-2 { padding: .5rem }'
    const sm = '@media (min-width: 640px) { .sm\\:hidden { display: none } }'
    const red = '.text-red { color: red }'
    const css = mergeUtilityCssBlocks([
      { kind: 'main', css: layer([flex, p2, sm]) },
      { kind: 'main', css: layer([p2, sm, red]) },
      { kind: 'main', css: layer([red, flex]) },
    ])
    expect(css.indexOf(flex)).toBeLessThan(css.indexOf(sm))
    expect(css.indexOf(p2)).toBeLessThan(css.indexOf(sm))
  })

  it('keeps that guarantee inside a cycle of more than 256 rules', () => {
    const N = 300
    const pages = Array.from({ length: N }, (_, i) => ['r' + i, 'r' + ((i + 1) % N)])
    pages.push(['rA', 'rB', '@y'], ['@y', 'r0'], ['r150', 'rA'])
    for (let k = 0; k < 20; k++) pages.push(['rB'])
    const out = mergeRuleSequences(pages, isAt)
    expect(out.indexOf('rA')).toBeLessThan(out.indexOf('@y'))
    expect(out.indexOf('rB')).toBeLessThan(out.indexOf('@y'))
  })

  it('puts base rules before at-rules when no page orders them', () => {
    expect(mergeRuleSequences([['@m'], ['.a', '.b']], isAt)).toEqual(['.a', '.b', '@m'])
  })

  it('holds the ordering invariants on random page orders', () => {
    let seed = 7
    const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648
    for (let t = 0; t < 3000; t++) {
      const n = 3 + Math.floor(rnd() * 8)
      const rules = Array.from({ length: n }, (_, i) => (rnd() < 0.35 ? '@m' : 'r') + i)
      const pages = Array.from({ length: 1 + Math.floor(rnd() * 5) }, () => {
        const sub = rules.filter(() => rnd() < 0.6)
        if (rnd() < 0.5 && sub.length > 1) { const i = Math.floor(rnd() * (sub.length - 1)); [sub[i], sub[i + 1]] = [sub[i + 1], sub[i]] }
        return sub
      })
      const out = mergeRuleSequences(pages, isAt)
      const pos = new Map(out.map((k, i) => [k, i]))
      const nodes = [...new Set(pages.flat())]
      const undisputed = pairsOf(pages)
      expect(out.length).toBe(nodes.length)
      for (const [a, b] of undisputed) if (isAt(b) && !isAt(a)) expect(pos.get(a)).toBeLessThan(pos.get(b))
      if (!hasCycle(nodes, undisputed)) for (const [a, b] of undisputed) expect(pos.get(a)).toBeLessThan(pos.get(b))
      expect(mergeRuleSequences([...pages].reverse(), isAt)).toEqual(out)
    }
  })
})

describe('cssRuleKey and comments', () => {
  it('keeps escapes apart from separators and hex-escape terminators', () => {
    const distinct = [
      ['.\\31  .b{color:red}', '.\\31 .b{color:red}'],
      ['.a\\{ .b{x:y}', '.a\\{.b{x:y}'],
      ['.a\\; .b{x:y}', '.a\\;.b{x:y}'],
      ['.a\\} .b{x:y}', '.a\\}.b{x:y}'],
      ['.a{x:y\\;}', '.a{x:y}'],
    ]
    for (const [a, b] of distinct) expect(cssRuleKey(a)).not.toBe(cssRuleKey(b))
    expect(cssRuleKey('.\\31\n.b {\n  color: red;\n}')).toBe(cssRuleKey('.\\31 .b{color: red}'))
  })

  it('leaves token boundaries where a plain comment was', () => {
    expect(splitCssStatements('.m{margin:1px/**/2px}')).toEqual(['.m{margin:1px/**/2px}'])
    expect(splitCssStatements('div/* x */span{x:y}')).toEqual(['div/**/span{x:y}'])
    expect(splitCssStatements('/* lead */.a{x:y}/* tail */')).toEqual(['.a{x:y}'])
  })
})
