/**
 * The render pass turns view transitions off (headless OG snapshots capture the frozen
 * transition layer otherwise). That opt-out is render-only: published pages must keep
 * the project's own view-transition behaviour.
 */
import { readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, it, expect } from 'vitest'
import { stripRenderViewTransitionOverrides, finalizeRouteHtml, scriptSrcSet } from '../src/scripts/manifest.render.page.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const pageSrc = readFileSync(join(here, '../src/scripts/manifest.render.page.mjs'), 'utf8')

// outerHTML as the render pass serializes it
const SNAPSHOT = `<html lang="en" data-no-view-transitions=""><head><title>T</title>
<link rel="stylesheet" href="/manifest.css">
<style>@view-transition { navigation: auto }</style>
<style data-render-vt="">@view-transition { navigation: none }</style></head>
<body><main><h1>Hi</h1></main></body></html>`

const NONE_RULE = /@view-transition\s*\{\s*navigation\s*:\s*none\s*\}/

describe('render-only view-transition opt-out', () => {
  it('strips the injected style and the html attribute', () => {
    const out = stripRenderViewTransitionOverrides(SNAPSHOT)
    expect(out).not.toMatch(NONE_RULE)
    expect(out).not.toContain('data-no-view-transitions')
    expect(out).not.toContain('data-render-vt')
    expect(out).toMatch(/^<html lang="en"><head>/)
  })

  it("keeps the project's own @view-transition opt-in", () => {
    expect(stripRenderViewTransitionOverrides(SNAPSHOT)).toContain('<style>@view-transition { navigation: auto }</style>')
  })

  it('keeps an opt-out the source <html> authored', () => {
    const out = stripRenderViewTransitionOverrides(SNAPSHOT, { keepNoViewTransitions: true })
    expect(out).toContain('<html lang="en" data-no-view-transitions="">')
    expect(out).not.toMatch(NONE_RULE)
  })

  it("leaves a project's own navigation:none style and body attributes alone", () => {
    const html = '<html data-no-view-transitions><head><style>@view-transition { navigation: none }</style></head><body><div data-no-view-transitions=""></div></body></html>'
    const out = stripRenderViewTransitionOverrides(html)
    expect(out).toContain('<html><head><style>@view-transition { navigation: none }</style>')
    expect(out).toContain('<div data-no-view-transitions=""></div>')
  })

  it('handles attribute spellings', () => {
    for (const tag of ['<html data-no-view-transitions>', "<html data-no-view-transitions=''>", '<html data-no-view-transitions=x lang="en">', '<html\n  data-no-view-transitions="" lang="en">']) {
      expect(stripRenderViewTransitionOverrides(tag + '</html>')).not.toContain('data-no-view-transitions')
    }
    expect(stripRenderViewTransitionOverrides('<html data-no-view-transitions-x="">')).toBe('<html data-no-view-transitions-x="">')
  })

  it('only strips the attribute, never the same text inside another value', () => {
    const tag = `<html lang="en" class="a data-no-view-transitions b" title='x data-no-view-transitions=""' data-no-view-transitions="">`
    expect(stripRenderViewTransitionOverrides(tag + '</html>'))
      .toBe(`<html lang="en" class="a data-no-view-transitions b" title='x data-no-view-transitions=""'></html>`)
    const quoted = '<html class="a data-no-view-transitions b"><head></head></html>'
    expect(stripRenderViewTransitionOverrides(quoted)).toBe(quoted)
  })

  it('only strips styles marked exactly data-render-vt', () => {
    const own = '<head><style data-render-vt-theme="">@view-transition { navigation: none }</style><style data-render-vtx>p{}</style></head>'
    expect(stripRenderViewTransitionOverrides(own)).toBe(own)
    for (const style of ['<style data-render-vt>a{}</style>', '<style data-render-vt="">a{}</style>', '<style media="all" data-render-vt="" >a{}</style>']) {
      expect(stripRenderViewTransitionOverrides(`<head>${style}</head>`)).toBe('<head></head>')
    }
  })

  it('renderRouteDom marks its style and strips both from the serialized snapshot', () => {
    expect(pageSrc).toMatch(/setAttribute\('data-render-vt', ''\)/)
    expect(pageSrc).toMatch(/stripRenderViewTransitionOverrides\(snapshot\.html, \{ keepNoViewTransitions: snapshot\.vtAuthored \}\)/)
    expect(pageSrc).not.toMatch(/document\.documentElement\.outerHTML\);/)
  })

  it('finalized output keeps the hydration contract and adds no opt-out', () => {
    const raw = stripRenderViewTransitionOverrides(SNAPSHOT.replace('</body>',
      '<script type="application/json" id="__manifest_hydrate__">[{"id":"h1"}]</script></body>'))
    const { html } = finalizeRouteHtml(raw, {
      pathSeg: '', is404: false, currentLocale: 'en', locales: [], defaultLocale: null, routerBasePath: '',
      tailwindBuilt: false, bundleUtilities: false, originalScriptSrcs: scriptSrcSet(''),
      xData: { manifest: {}, content: {} }, lazyIcons: false, localeRouteExclude: [], liveUrl: '',
    })
    expect(html).not.toMatch(NONE_RULE)
    expect(html).not.toContain('data-no-view-transitions')
    expect(html).toContain('id="__manifest_hydrate__">[{"id":"h1"}]</script>')
  })
})
