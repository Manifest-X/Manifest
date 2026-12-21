/**
 * @vitest-environment happy-dom
 *
 * The hydration contract must come out the same for the same page. Two run-to-run flips it had:
 * data-order (router bookkeeping, observed or not depending on the component swap race) gave the
 * docs-search root a data-hydrate-id in some renders only, and attribute keys followed the order
 * mutations happened to be seen in.
 */
import { describe, it, expect, beforeEach } from 'vitest'
import { buildHydrationContract } from '../src/scripts/manifest.render.page.mjs'

const mount = (html, sources) => {
  document.body.innerHTML = html
  const map = new Map()
  for (const [sel, rec] of sources) map.set(document.querySelector(sel), rec)
  window.__manifestSourceAttrs = map
  window.__manifestSourceInnerHTML = new Map()
}

describe('hydration contract determinism', () => {
  beforeEach(() => { delete window.__manifestFlushHydrateSources })

  it('ignores data-order the router assigned after the source was recorded', () => {
    mount('<div id="s" @keydown.window="open()" data-order="2"></div>',
      [['#s', { id: 's', '@keydown.window': 'open()' }]])
    expect(buildHydrationContract()).toEqual([])
    expect(document.querySelector('#s').hasAttribute('data-hydrate-id')).toBe(false)
  })

  it('emits the same entry whatever order the mutations were recorded in', () => {
    const html = '<button id="b" x-dropdown="menu" popovertarget="menu" style="anchor-name: --a" hidden aria-expanded="false"></button>'
    mount(html, [['#b', { id: 'b', 'x-dropdown': 'menu', popovertarget: null, style: null, hidden: null, 'aria-expanded': null }]])
    const first = JSON.stringify(buildHydrationContract())
    mount(html, [['#b', { id: 'b', 'x-dropdown': 'menu', hidden: null, 'aria-expanded': null, style: null, popovertarget: null }]])
    expect(JSON.stringify(buildHydrationContract())).toBe(first)
  })

  it('keeps restored values ahead of removals, in source order', () => {
    mount('<nav id="n" :class="open ? \'w-full\' : \'\'" class="row w-full" aria-expanded="false"></nav>',
      [['#n', { id: 'n', ':class': "open ? 'w-full' : ''", class: 'row', 'aria-expanded': null }]])
    const [entry] = buildHydrationContract()
    expect(Object.entries(entry.attrs)).toEqual([['class', 'row'], ['aria-expanded', null]])
  })
})
