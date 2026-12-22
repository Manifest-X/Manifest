import { describe, it, expect } from 'vitest'
import { classifyHtml, isFloating, routeMatch, rosterTargets, table } from '../scripts/flip-sweep.mjs'

const page = head => `<!doctype html><html><head>${head}</head><body></body></html>`

describe('flip-sweep classify', () => {
    it('jsDelivr @latest loader and CSS', () => {
        const r = classifyHtml(page(`<link rel="stylesheet" href="https://cdn.jsdelivr.net/npm/mnfst@latest/lib/manifest.min.css">
<script src="https://cdn.jsdelivr.net/npm/mnfst@latest/lib/manifest.min.js" data-version="latest"></script>`))
        expect(r).toMatchObject({ status: 'latest', loader: 'jsdelivr@latest', modules: '@latest', css: '@latest' })
    })

    it('fully pinned on the first-party CDN', () => {
        const r = classifyHtml(page(`<link rel="stylesheet" href="https://cdn.manifestx.dev/npm/mnfst@0.5.354/lib/manifest.min.css">
<script src="https://cdn.manifestx.dev/npm/mnfst@0.5.354/lib/manifest.min.js" data-version="0.5.354"></script>`))
        expect(r).toMatchObject({ status: 'pinned', loader: 'manifestx@0.5.354', modules: '@0.5.354' })
        expect(r.notes).toEqual([])
    })

    it('pinned loader without data-version floats its modules', () => {
        const r = classifyHtml(page(`<script src="https://unpkg.com/mnfst@0.5.300/lib/manifest.js"></script>`))
        expect(r.status).toBe('latest')
        expect(r.modules).toBe('@latest (default)')
        expect(r.notes.join()).toMatch(/modules float/)
    })

    it('integrity on a pinned loader keeps modules on the loader version', () => {
        const r = classifyHtml(page(`<script src="https://cdn.manifestx.dev/npm/mnfst@0.5.359/lib/manifest.min.js" integrity="sha384-x" crossorigin="anonymous"></script>`))
        expect(r).toMatchObject({ status: 'pinned', modules: '@0.5.359' })
    })

    it('removed dist path is frozen, not latest', () => {
        const r = classifyHtml(page(`<link rel="stylesheet" href="https://cdn.jsdelivr.net/npm/mnfst@latest/dist/manifest.min.css">
<script src="https://cdn.jsdelivr.net/npm/mnfst@latest/dist/manifest.min.js" data-tailwind data-version="0.5.25"></script>`))
        expect(r.status).toBe('frozen')
        expect(r.loader).toBe('jsdelivr@latest/dist')
        expect(r.notes.join()).toMatch(/mnfst@latest\/dist\//)
    })

    it('self-hosted loader with a module base', () => {
        const r = classifyHtml(page(`<script src="/vendor/manifest.min.js" data-module-base="/vendor"></script>`))
        expect(r).toMatchObject({ status: 'self-hosted', loader: '/vendor/manifest.min.js', modules: 'base /vendor' })
    })

    it('self-hosted loader without data-version still pulls CDN modules at @latest', () => {
        const r = classifyHtml(page(`<script src="./manifest.js"></script>`))
        expect(r.status).toBe('latest')
        expect(r.notes.join()).toMatch(/self-hosted loader/)
    })

    it('no framework', () => {
        expect(classifyHtml(page(`<script defer src="/__mnfst/beacon.js"></script>`)).status).toBe('none')
    })

    it('floating tags and ranges count as floating', () => {
        const r = classifyHtml(page(`<script src="https://cdn.jsdelivr.net/npm/mnfst@0.5/lib/manifest.min.js" data-version="next"></script>`))
        expect(r.status).toBe('latest')
        expect(r.floating.sort()).toEqual(['0.5', 'next'])
        expect(isFloating('0.5.363')).toBe(false)
        expect(isFloating('1.0.0-next.2')).toBe(false)
        expect(isFloating('latest')).toBe(true)
    })

    it('single-quoted and unquoted attributes', () => {
        const r = classifyHtml(page(`<script src='https://cdn.manifestx.dev/npm/mnfst@latest/lib/manifest.min.js' data-version=0.5.1></script>`))
        expect(r).toMatchObject({ status: 'latest', loader: 'manifestx@latest', modules: '@0.5.1' })
    })
})

describe('flip-sweep routing and roster', () => {
    it('routes floating lib requests on every CDN host only', () => {
        expect(routeMatch('https://cdn.jsdelivr.net/npm/mnfst@latest/lib/manifest.min.js')).toBe('manifest.min.js')
        expect(routeMatch('https://unpkg.com/mnfst@latest/lib/manifest.data.js')).toBe('manifest.data.js')
        expect(routeMatch('https://cdn.manifestx.dev/npm/mnfst@next/lib/manifest.min.css?v=1')).toBe('manifest.min.css')
        expect(routeMatch('https://cdn.manifestx.dev/npm/mnfst@0.5.363/lib/manifest.min.css')).toBe(null)
        expect(routeMatch('https://cdn.jsdelivr.net/npm/mnfst@latest/dist/manifest.min.js')).toBe(null)
        expect(routeMatch('https://example.com/npm/mnfst@latest/lib/manifest.min.js')).toBe(null)
    })

    it('expands prod and staging targets and prints a table', () => {
        const t = rosterTargets([{ name: 'A', url: 'https://a.test/', stagingUrl: 'https://a-staging.test/' }, { name: 'B', url: 'https://b.test/' }])
        expect(t.map(x => x.env)).toEqual(['prod', 'staging', 'prod'])
        const out = table([{ ...t[0], status: 'latest', notes: ['x'] }])
        expect(out.split('\n')).toHaveLength(3)
        expect(out).toMatch(/A\s+prod\s+latest/)
    })
})

describe('flip-sweep review fixes', () => {
    it('unversioned CDN loader floats', () => {
        const r = classifyHtml(page(`<script src="https://cdn.jsdelivr.net/npm/mnfst/lib/manifest.min.js" data-version="0.5.300"></script>`))
        expect(r.status).toBe('latest')
        expect(r.floating).toContain('unversioned')
        expect(r.notes.join()).toMatch(/external unversioned loader/)
    })

    it('GitHub-hosted loader on a branch floats', () => {
        const r = classifyHtml(page(`<script src="//cdn.jsdelivr.net/gh/someone/manifest@main/lib/manifest.min.js" data-version="0.5.300"></script>`))
        expect(r.status).toBe('latest')
    })

    it('commented-out tags are ignored', () => {
        const r = classifyHtml(page(`<!-- <script src="https://cdn.jsdelivr.net/npm/mnfst@latest/lib/manifest.min.js"></script> -->
<script src="https://cdn.manifestx.dev/npm/mnfst@0.5.354/lib/manifest.min.js" data-version="0.5.354"></script>`))
        expect(r).toMatchObject({ status: 'pinned', loader: 'manifestx@0.5.354' })
    })

    it('every loader tag counts, not just the first', () => {
        const r = classifyHtml(page(`<script src="https://cdn.manifestx.dev/npm/mnfst@0.5.354/lib/manifest.min.js" data-version="0.5.354"></script>
<script src="https://cdn.jsdelivr.net/npm/mnfst@0.5.354/lib/manifest.min.js"></script>`))
        expect(r.status).toBe('latest')
        expect(r.notes.join()).toMatch(/2 loader tags/)
    })

    it('empty integrity attribute is off', () => {
        const r = classifyHtml(page(`<script src="https://cdn.manifestx.dev/npm/mnfst@0.5.359/lib/manifest.min.js" integrity=""></script>`))
        expect(r).toMatchObject({ status: 'latest', modules: '@latest (default)' })
        const on = classifyHtml(page(`<script src="https://cdn.manifestx.dev/npm/mnfst@0.5.359/lib/manifest.min.js" data-integrity></script>`))
        expect(on).toMatchObject({ status: 'pinned', modules: '@0.5.359' })
        const off = classifyHtml(page(`<script src="https://cdn.manifestx.dev/npm/mnfst@0.5.359/lib/manifest.min.js" integrity="sha384-x" data-integrity="off"></script>`))
        expect(off.status).toBe('latest')
    })

    it('malformed percent-encoding does not throw', () => {
        expect(() => routeMatch('https://cdn.jsdelivr.net/npm/mnfst@%E0%A4%A/lib/manifest.min.js')).not.toThrow()
        expect(routeMatch('https://cdn.jsdelivr.net/npm/mnfst@%E0%A4%A/lib/manifest.min.js')).toBe(null)
        expect(routeMatch('https://cdn.jsdelivr.net/npm/mnfst@latest/lib/%E0%A4%A.js')).toBe(null)
    })
})
