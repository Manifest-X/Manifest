/**
 * @vitest-environment happy-dom
 *
 * Colour picker gradient parsing: side and corner directions, stops without
 * positions, and stop colours the browser resolves (var()). The parser and
 * builders are lifted from the source; canvas colour reading is stood in for
 * by a small hex/rgb reader, as happy-dom has no 2D canvas.
 */
import { readFileSync } from 'fs'
import { join, dirname } from 'path'
import { fileURLToPath } from 'url'
import { describe, it, expect, beforeAll } from 'vitest'

const __dirname = dirname(fileURLToPath(import.meta.url))
const src = readFileSync(join(__dirname, '../src/scripts/manifest.colorpicker.js'), 'utf8')
const body = src.slice(src.indexOf('    // ---- Color conversions ----'), src.indexOf('    // ---- Layer / stop factories ----'))

function parseCssColor(str) {
    str = String(str || '').trim().toLowerCase()
    const named = { red: '#ff0000', blue: '#0000ff', white: '#ffffff', black: '#000000', transparent: '#00000000' }
    if (named[str]) str = named[str]
    let m = str.match(/^#([0-9a-f]{6})([0-9a-f]{2})?$/)
    if (m) { const n = parseInt(m[1], 16); return { r: n >> 16 & 255, g: n >> 8 & 255, b: n & 255, a: m[2] ? +(parseInt(m[2], 16) / 255).toFixed(3) : 1 } }
    m = str.match(/^rgba?\(\s*(\d+)[,\s]+(\d+)[,\s]+(\d+)(?:\s*[,/]\s*([\d.]+))?\s*\)$/)
    if (m) return { r: +m[1], g: +m[2], b: +m[3], a: m[4] != null ? +m[4] : 1 }
    return null
}
const api = new Function('parseCssColor', body + '; return { parseGradientString, buildFullGradientString };')(parseCssColor)
const parse = api.parseGradientString
const stops = (layer) => layer.stops.map(s => [s.source, s.position])

describe('picker gradient parsing', () => {
    beforeAll(() => {
        const st = document.createElement('style')
        st.textContent = ':root { --color-brand: #ff0000; --color-accent: rgb(0, 0, 255); }'
        document.head.appendChild(st)
    })

    it('reads its own output unchanged', () => {
        const css = 'linear-gradient(45deg, #ff0000 0%, rgba(0,0,255,0.5) 100%)'
        expect(api.buildFullGradientString(parse(css))).toBe(css)
        const radial = 'radial-gradient(circle at 20% 30%, #ff0000 0%, #0000ff 100%), conic-gradient(from 90deg at 50% 50%, #ff0000 0%, #0000ff 100%)'
        expect(api.buildFullGradientString(parse(radial))).toBe(radial)
    })

    it('reads side and corner directions as angles', () => {
        const angle = (d) => parse(`linear-gradient(${d}, red, blue)`)[0].angle
        expect(angle('to top')).toBe(0)
        expect(angle('to right')).toBe(90)
        expect(angle('to bottom')).toBe(180)
        expect(angle('to left')).toBe(270)
        expect(angle('to top right')).toBe(45)
        expect(angle('to right top')).toBe(45)
        expect(angle('to bottom right')).toBe(135)
        expect(angle('to bottom left')).toBe(225)
        expect(angle('to top left')).toBe(315)
        expect(angle('0.25turn')).toBe(90)
        expect(parse('linear-gradient(red, blue)')[0].angle).toBe(180)
    })

    it('spreads stops without positions evenly', () => {
        expect(stops(parse('linear-gradient(90deg, red, white, blue)')[0])).toEqual([['red', 0], ['white', 50], ['blue', 100]])
        expect(stops(parse('linear-gradient(red 20%, white, black, blue 80%)')[0]).map(s => s[1])).toEqual([20, 40, 60, 80])
        // A position before an earlier one moves up to it, as CSS draws it
        expect(stops(parse('linear-gradient(red 50%, blue 20%)')[0]).map(s => s[1])).toEqual([50, 50])
    })

    it('splits two-position stops and skips colour hints', () => {
        expect(stops(parse('linear-gradient(90deg, red 0% 40%, 50%, blue 60%)')[0])).toEqual([['red', 0], ['red', 40], ['blue', 60]])
    })

    it('resolves var() stop colours through the page', () => {
        const [layer] = parse('linear-gradient(90deg, var(--color-brand), var(--color-accent) 100%)')
        expect(stops(layer)).toEqual([['var(--color-brand)', 0], ['var(--color-accent)', 100]])
        expect(api.buildFullGradientString([layer])).toBe('linear-gradient(90deg, #ff0000 0%, #0000ff 100%)')
    })

    it('drops a stop whose variable is not defined, keeping the rest', () => {
        const [layer] = parse('linear-gradient(90deg, var(--nope), red, blue)')
        expect(stops(layer).map(s => s[0])).toEqual(['red', 'blue'])
    })

    it('opens repeating gradients and keyword positions as their plain form', () => {
        const [l] = parse('repeating-linear-gradient(to right, red 0px, blue 20px)')
        expect(l.angle).toBe(90)
        expect(stops(l)).toEqual([['red', 0], ['blue', 100]])
        expect(stops(parse('linear-gradient(red 0 10px, blue 10px 20px)')[0]).map(s => s[1])).toEqual([0, 33.33, 66.67, 100])
        const [r] = parse('radial-gradient(at top left, red, blue)')
        expect(r.position).toEqual({ x: 0, y: 0 })
    })
})
