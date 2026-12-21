/**
 * @vitest-environment node
 *
 * Rule order is a function of the class set alone: the theme stylesheets' order, the
 * variables' order inside them and the classes' discovery order never move a rule.
 * Within one at-rule rank, utilities follow Tailwind v4 (property order, more
 * declarations first, candidate name), and selector variants of one utility follow
 * Tailwind's variant order.
 */
import { readFileSync } from 'fs'
import { join, dirname } from 'path'
import { fileURLToPath } from 'url'
import { createRequire } from 'module'
import { describe, it, expect } from 'vitest'
import { compileUtilities } from '../lib/manifest.utilities.node.mjs'

const __dirname = dirname(fileURLToPath(import.meta.url))
const require = createRequire(import.meta.url)

const SHEETS = [
    ':root { --color-red: #f00; --color-blue: #00f; --color-ink: #111; }',
    ':root { --text-sm: 0.875rem; --text-lg: 1.125rem; --text-2xl: 1.5rem; --text-10xl: 9rem; }',
    ':root { --spacing-2: 0.5rem; --spacing-4: 1rem; --spacing-10: 2.5rem; --radius-sm: 2px; --radius-lg: 8px; }',
    '.lead-a { line-height: 10px } .lead-b { line-height: 20px; letter-spacing: 1px } .card { padding: 1rem; background-color: white }'
]
const CLASSES = ['text-red', 'text-blue', 'bg-ink', 'bg-red/50', 'bg-red', 'text-sm', 'text-lg', 'text-2xl', 'text-10xl',
    'p-4', 'px-2', 'py-10', 'p-2', 'm-4', 'gap-2', 'rounded-lg', 'rounded-sm', 'hover:text-red', 'focus:text-red',
    'first:text-red', 'group-hover:text-blue', 'md:text-sm', 'md:text-lg', 'md:p-4', 'md:px-2', 'lg:bg-blue',
    'hover:md:text-blue', 'md:lead-a', 'md:lead-b', 'md:card', 'hover:lead-b', '!text-red', '!p-4']

// Seeded shuffle so a failure reproduces
function shuffled(xs, seed) {
    const a = xs.slice()
    let s = seed
    for (let i = a.length - 1; i > 0; i--) {
        s = (s * 1103515245 + 12345) % 2147483648
        const j = s % (i + 1);
        [a[i], a[j]] = [a[j], a[i]]
    }
    return a
}

const manifestLayer = (css) => {
    const start = css.indexOf('@layer utilities {')
    const end = css.indexOf('\n}\n', start)
    return css.slice(start, end)
}
const pos = (css, needle) => { const i = css.indexOf(needle); expect(i, needle).toBeGreaterThan(-1); return i }
const before = (css, a, b) => expect(pos(css, a), `${a} before ${b}`).toBeLessThan(pos(css, b))

describe('page-independent order', () => {
    it('shuffled stylesheet, variable and class order give byte-identical output', async () => {
        const reference = manifestLayer(await compileUtilities({ classes: CLASSES, themeCss: SHEETS.join('\n') }))
        for (let seed = 1; seed <= 12; seed++) {
            const sheets = shuffled(SHEETS, seed).map(sheet => {
                const m = /^:root \{ (.*) \}$/.exec(sheet)
                if (!m) return sheet
                return `:root { ${shuffled(m[1].split(/;\s*/).filter(Boolean), seed + 99).join('; ')}; }`
            })
            const css = manifestLayer(await compileUtilities({ classes: shuffled(CLASSES, seed + 7), themeCss: sheets.join('\n') }))
            expect(css).toBe(reference)
        }
    })

    it('a class set is ordered the same inside a larger set (any page)', async () => {
        const full = manifestLayer(await compileUtilities({ classes: CLASSES, themeCss: SHEETS.join('\n') }))
        const subset = CLASSES.filter((_, i) => i % 3 !== 1)
        const part = manifestLayer(await compileUtilities({ classes: subset, themeCss: shuffled(SHEETS, 5).join('\n') }))
        const sels = (css) => css.split('\n').filter(l => l.trim() && !l.startsWith('@layer'))
        const inFull = sels(full).filter(l => sels(part).includes(l))
        expect(inFull).toEqual(sels(part))
    })
})

describe('Tailwind v4 order', () => {
    it('same property: candidate name order (digits by value), not variable order', async () => {
        const css = await compileUtilities({ classes: CLASSES, themeCss: SHEETS.join('\n') })
        before(css, '.text-2xl {', '.text-10xl {')
        before(css, '.text-10xl {', '.text-lg {')
        before(css, '.text-lg {', '.text-sm {')
        before(css, '.bg-ink {', '.bg-red {')
        before(css, '.bg-red {', '.bg-red\\/50 {')
        before(css, '.text-blue {', '.text-red {')
    })

    it('property order: padding before padding sides, margin before padding, base before !important', async () => {
        const css = await compileUtilities({ classes: CLASSES, themeCss: SHEETS.join('\n') })
        before(css, '.m-4 {', '.p-2 {')
        before(css, '.p-4 {', '.px-2 {')
        before(css, '.p-4 {', '.\\!p-4 {')
        before(css, '.md\\:p-4 {', '.md\\:px-2 {')
    })

    it('variants decide before properties: every base rule precedes every selector-variant rule', async () => {
        const css = await compileUtilities({ classes: CLASSES, themeCss: SHEETS.join('\n') })
        before(css, '.text-red {', '.group:hover .group-hover\\:text-blue')
        before(css, '.group:hover .group-hover\\:text-blue', '.first\\:text-red')
        before(css, '.first\\:text-red', '.hover\\:text-red')
        before(css, '.hover\\:text-red', '.focus\\:text-red')
    })

    it('cross-utility variant conflicts resolve as in Tailwind (hover/focus, first/hover, hover/active, rtl, dark)', async () => {
        const classes = ['hover:bg-red', 'focus:bg-blue', 'first:bg-ink', 'active:bg-red', 'rtl:text-red', 'text-blue',
            'ltr:text-ink', 'dark:text-red', 'hover:text-ink', 'md:hover:bg-red', 'md:focus:bg-blue']
        const css = await compileUtilities({ classes, themeCss: SHEETS.join('\n') })
        before(css, '.hover\\:bg-red', '.focus\\:bg-blue')
        before(css, '.first\\:bg-ink', '.hover\\:bg-red')
        before(css, '.hover\\:bg-red', '.active\\:bg-red')
        before(css, '.text-blue {', '.rtl\\:text-red')
        before(css, '.hover\\:text-ink', '.ltr\\:text-ink')
        before(css, '.rtl\\:text-red', '.dark .dark\\:text-red')
        before(css, '.md\\:hover\\:bg-red', '.md\\:focus\\:bg-blue')
    })

    it('pairwise order matches the Tailwind engine across utilities and variants', async () => {
        const { compile } = await import('tailwindcss')
        const twDir = dirname(require.resolve('tailwindcss/package.json'))
        const utilitiesCss = readFileSync(join(twDir, 'utilities.css'), 'utf8')
        const theme = '@theme { --color-red: #f00; --color-blue: #00f; --color-ink: #111; --text-sm: 0.875rem; --text-lg: 1.125rem; --spacing: 0.25rem; --radius-sm: 2px; --radius-lg: 8px; --breakpoint-md: 48rem; --breakpoint-lg: 64rem; }'
        const tw = await compile(`${theme}\n@custom-variant dark (&:where(.dark, .dark *));\n@import "tailwindcss/utilities";`, {
            loadStylesheet: async () => ({ base: twDir, content: utilitiesCss, path: 'utilities.css' })
        })
        const utilities = ['bg-red', 'bg-blue', 'text-red', 'text-ink', 'text-sm', 'text-lg', 'p-4', 'px-2', 'm-4', 'rounded-lg', 'rounded-sm']
        const selectorVariants = ['', 'hover:', 'focus:', 'focus-visible:', 'focus-within:', 'active:', 'disabled:', 'first:', 'last:',
            'odd:', 'checked:', 'invalid:', 'group-hover:', 'peer-focus:', 'aria-expanded:', 'rtl:', 'ltr:', 'dark:', 'before:', 'placeholder:']
        const atVariants = ['md:', 'lg:', 'max-md:', 'motion-safe:', 'print:']
        const groups = [selectorVariants.flatMap(v => utilities.map(u => v + u))]
        for (const at of atVariants) groups.push(['', 'hover:', 'focus:', 'active:', 'first:', 'rtl:'].flatMap(v => utilities.map(u => at + v + u)))
        const esc = (c) => '.' + c.replace(/[^a-zA-Z0-9-]/g, '\\$&')
        const at = (css, c) => {
            const needle = esc(c)
            for (let i = css.indexOf(needle); i !== -1; i = css.indexOf(needle, i + 1)) {
                if (!/[\w\\-]/.test(css[i + needle.length] || '')) return i
            }
            return -1
        }
        const disagreements = []
        for (const group of groups) {
            const twCss = tw.build(group)
            const ours = manifestLayer(await compileUtilities({ classes: group, themeCss: SHEETS.join('\n') }))
            const present = group.filter(c => at(twCss, c) >= 0 && at(ours, c) >= 0)
            for (let i = 0; i < present.length; i++) for (let j = i + 1; j < present.length; j++) {
                const a = present[i], b = present[j]
                if ((at(twCss, a) < at(twCss, b)) !== (at(ours, a) < at(ours, b))) disagreements.push(`${a} / ${b}`)
            }
            expect(present.length).toBeGreaterThan(group.length * 0.8)
        }
        expect(disagreements).toEqual([])
    }, 30000)

    it('custom utilities sort by property too (line-height, then letter-spacing)', async () => {
        const css = await compileUtilities({ classes: CLASSES, themeCss: SHEETS.join('\n') })
        before(css, '.md\\:card', '.md\\:lead-a')
        before(css, '.md\\:lead-b', '.md\\:lead-a')
    })

    it('matches the Tailwind engine for same-property groups', async () => {
        const { compile } = await import('tailwindcss')
        const twDir = dirname(require.resolve('tailwindcss/package.json'))
        const utilitiesCss = readFileSync(join(twDir, 'utilities.css'), 'utf8')
        const theme = '@theme { --color-red: #f00; --color-blue: #00f; --color-ink: #111; --text-sm: 0.875rem; --text-lg: 1.125rem; --text-2xl: 1.5rem; --text-10xl: 9rem; --spacing: 0.25rem; --radius-sm: 2px; --radius-lg: 8px; --breakpoint-md: 48rem; --breakpoint-lg: 64rem; }'
        const tw = await compile(`${theme}\n@import "tailwindcss/utilities";`, {
            loadStylesheet: async () => ({ base: twDir, content: utilitiesCss, path: 'utilities.css' })
        })
        const group = ['text-red', 'text-blue', 'bg-ink', 'bg-red', 'p-4', 'p-2', 'm-4', 'gap-2', 'rounded-lg', 'rounded-sm']
        const twCss = tw.build(group)
        const ours = await compileUtilities({ classes: group, themeCss: SHEETS.join('\n') })
        const order = (css) => group.slice().sort((a, b) => pos(css, `.${a} {`) - pos(css, `.${b} {`))
        expect(order(manifestLayer(ours))).toEqual(order(twCss.replace(/\.([\w-]+) \{/g, '.$1 {')))
    })

    it('embedded property order equals the installed Tailwind engine\'s', () => {
        const ours = /TAILWIND_PROPERTY_ORDER = '([^']+)'/.exec(readFileSync(join(__dirname, '../lib/manifest.utilities.node.mjs'), 'utf8'))[1].split(' ')
        const twDir = dirname(require.resolve('tailwindcss/package.json'))
        const lib = readFileSync(join(twDir, 'dist/lib.mjs'), 'utf8')
        const theirs = JSON.parse(/\["container-type","pointer-events"[^\]]*\]/.exec(lib)[0])
        expect(ours).toEqual(theirs)
    })
})
