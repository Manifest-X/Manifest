/**
 * Real-Chrome guard for incremental Tailwind engine writes (manifest.utilities.engine-sheet.js):
 * 1. conflicting and variant classes added at runtime, in several orders, give the rules, order and
 *    computed styles of a full rewrite, and the rules of a page that had every class at load;
 * 2. a new class doesn't restyle the document, nor does a class no utility matches;
 * 3. classes waiting in templates are compiled at load, theme variables and @property included;
 * 4. so are classes in a component's templates, once it is in the page;
 * 5. inserted rules survive the engine's style being moved.
 *
 * Run: npm run build && node tests/e2e/utilities-engine-sheet.e2e.mjs [--master <lib dir>]
 * --master also compares computed styles with another build's.
 */
import puppeteer from 'puppeteer'
import { serve, sitePage } from './fixtures/tailwind-cache-site.mjs'

const i = process.argv.indexOf('--master')
const MASTER = i > 0 ? process.argv[i + 1] : null
const wait = (ms) => new Promise((r) => setTimeout(r, ms))
let failed = 0
const check = (name, ok, detail = '') => {
    console.log(`${ok ? '✓' : '✗'} ${name}${ok ? '' : ` ${detail}`}`)
    if (!ok) failed++
}

const AUTHOR = `<style type="text/tailwindcss">
@theme { --color-accent: #0a7; --spacing-huge: 9rem; }
@utility tight { padding: 1px; letter-spacing: -1px; }
@utility tight-* { letter-spacing: --value(integer)px; }
@layer components { .panel { padding: 11px; color: rgb(1, 2, 3); } }
</style><style>@layer components { .author { margin: 7px; } } .unlayered { display: inline-block; }</style>`

// Sets that conflict with each other, across variants and author layers
const SETS = [
    'p-4 px-2 pt-1', 'p-2 md:p-6 lg:p-8', 'lg:p-3 md:p-5', 'panel p-3', 'author m-2 mx-4', 'unlayered flex', 'tight p-5',
    'tight-3 tracking-wide', 'text-red-500 text-accent', 'bg-accent hover:bg-blue-500', 'dark:bg-red-500 bg-blue-300', 'md:flex block lg:hidden',
    'grid md:grid-cols-3 grid-cols-2', 'w-[37px] w-4 max-md:w-8', 'w-1/2 sm:w-huge', '!p-1 p-9', 'p-7! p-1', 'border border-2 border-t-4 border-red-500',
    'rounded-md rounded-t-none', 'shadow-md ring-2 ring-blue-500', 'shadow-none shadow-lg', 'before:content-["x"] before:p-2 before:block', 'space-y-4 *:p-2',
    'data-[state=open]:p-10 p-0', 'group group-hover:underline underline', 'text-sm/6 leading-3 text-lg', 'translate-x-1 -translate-x-3 rotate-3',
    '[&>b]:font-bold font-light', '@container @md:p-4', 'supports-[display:grid]:grid flex', 'first:mt-1 mt-3 last:mt-5', 'opacity-50 opacity-75',
    'md:hover:p-1 hover:md:p-2', 'min-[500px]:p-12 md:p-11', 'animate-spin', 'gap-2 gap-x-4', 'touch:p-1 mac:p-2 p-6', 'inset-0 top-2 -left-1', 'from-red-500 to-blue-500 bg-linear-to-r', 'zz1 not-a-class'
]
const shuffle = (list, seed) => {
    const out = [...list]
    for (let n = out.length - 1; n > 0; n--) {
        seed = (seed * 1103515245 + 12345) % 2147483648
        const j = seed % (n + 1);
        [out[n], out[j]] = [out[j], out[n]]
    }
    return out
}
const ORDERS = [SETS, [...SETS].reverse(), shuffle(SETS, 7), shuffle(SETS, 42), shuffle(SETS, 1999)]
const markup = (sets) => sets.map((c) => `<div data-set="${SETS.indexOf(c)}" data-state="open" class='${c}'>t<b>b</b><i>i</i></div>`).join('')

const PLAIN_ROWS = Array.from({ length: 1200 }, () => '<div class="row"><span>a</span><b>b</b><i>c</i></div>').join('')
const TEMPLATE = `<div x-data="{ rows: [], on: false }" id="late"><button id="go" @click="rows = [1, 2, 3]">go</button>
<template x-for="r in rows" :key="r"><p class="bg-lime-400 shadow-xl pt-[21px]" :class="r > 1 ? 'text-pink-600' : 'text-teal-700'">x</p></template></div>`

const CARD = `<section x-data="{ on: false }"><button id="open" @click="on = true">open</button>
<template x-if="on"><p id="card" class="bg-lime-400 shadow-xl pt-[21px]">x</p></template></section>`

const PAGES = {
    '/runtime': sitePage({ before: AUTHOR, cache: false, body: '<main id="host"></main>' }),
    '/loaded': sitePage({ before: AUTHOR, cache: false, body: `<main id="host">${markup(SETS)}</main>` }),
    // @property in the sheet makes Chrome restyle everything when its text is replaced
    '/restyle': sitePage({ cache: false, body: `<main id="host"><div class="shadow-md"></div>${PLAIN_ROWS}</main>` }),
    '/manifest.json': JSON.stringify({ name: 'x', components: ['components/card.html'] }),
    '/components/card.html': CARD,
    '/component': sitePage({ cache: false, plugins: 'components,utilities', body: `<main id="host">${PLAIN_ROWS}</main><x-card></x-card>` }).replace('<head>', '<head><link rel="manifest" href="/manifest.json">'),
    '/template': sitePage({ cache: false, body: `<main id="host">${PLAIN_ROWS}</main>${TEMPLATE}` })
}

// Computed styles per set, element and pseudo; in-page helpers
const HELPERS = `
window.__inserts = 0;
const insertRule = CSSGroupingRule.prototype.insertRule;
CSSGroupingRule.prototype.insertRule = function (...a) { if (this.parentStyleSheet.ownerNode === __engine()) __inserts++; return insertRule.apply(this, a); };
window.__engine = () => [...document.querySelectorAll('style')].find(s => !s.id && s.textContent.startsWith('/*! tailwindcss'));
window.__styles = () => {
    const out = {};
    const els = [...document.querySelectorAll('[data-set]')].sort((a, b) => a.dataset.set - b.dataset.set);
    for (const el of els) for (const [n, node, pseudo] of [['', el], ['>b', el.querySelector('b')], ['>i', el.querySelector('i')], ['::before', el, '::before']]) {
        const s = getComputedStyle(node, pseudo);
        const o = {};
        // Position in the page sets these, not the cascade
        for (const p of s) if (!/^(perspective|transform)-origin$/.test(p)) o[p] = s.getPropertyValue(p);
        out[SETS_NAMES[el.dataset.set] + n] = o;
    }
    return out;
};
window.__rules = () => [...__engine().sheet.cssRules].flatMap(r => r.cssRules && r.name ? [r.name, ...[...r.cssRules].map(x => x.cssText)] : [r.cssText]);
window.SETS_NAMES = ${JSON.stringify(SETS)};`

const diff = (a, b) => {
    const out = []
    for (const k of Object.keys(a)) for (const p of Object.keys(a[k])) if (a[k][p] !== b[k]?.[p]) out.push(`${k} ${p}: ${a[k][p]} | ${b[k]?.[p]}`)
    return out
}

const browser = await puppeteer.launch({ headless: 'shell' })
const open = async (server, path, width = 900) => {
    const page = await browser.newPage()
    await page.setViewport({ width, height: 700 })
    await page.evaluateOnNewDocument(HELPERS)
    await page.goto(`http://127.0.0.1:${server.port}${path}`, { waitUntil: 'load' })
    await page.waitForFunction(() => { const p = document.getElementById('probe-w'); return p && getComputedStyle(p).width === '37px' && window.Alpine })
    await wait(300)
    await page.addStyleTag({ content: '*, ::before { animation: none !important; transition: none !important; }' })
    return page
}
// Adds sets one frame apart, as rows arriving do
const addSets = async (page, sets) => {
    for (const s of sets) await page.evaluate((html) => new Promise((r) => {
        document.getElementById('host').insertAdjacentHTML('beforeend', html)
        requestAnimationFrame(() => setTimeout(r, 0))
    }), markup([s]))
    // Same siblings everywhere, so first:/last: and inherited values agree
    await page.evaluate(() => document.getElementById('host').append(...[...document.querySelectorAll('[data-set]')].sort((a, b) => a.dataset.set - b.dataset.set)))
    await wait(200)
}
const restyled = async (page, act) => {
    await page.evaluate(() => document.body.offsetHeight)
    await page.tracing.start({ categories: ['devtools.timeline'] })
    await act()
    await wait(400)
    const events = JSON.parse(Buffer.from(await page.tracing.stop()).toString()).traceEvents
    return Math.max(0, ...events.filter((e) => e.name === 'UpdateLayoutTree').map((e) => e.args.elementCount || 0))
}

const server = await serve({ pages: PAGES })
const master = MASTER ? await serve({ pages: PAGES, libDir: MASTER }) : null
try {
    for (const width of [600, 900, 1300]) {
        const loaded = await open(server, '/loaded', width)
        const want = await loaded.evaluate(() => __styles())
        const wantRules = await loaded.evaluate(() => __rules())
        await loaded.close()
        if (master) {
            const old = await open(master, '/loaded', width)
            const d = diff(await old.evaluate(() => __styles()), want)
            check(`loaded at ${width}px: computed styles equal the other build's`, !d.length, d.slice(0, 5).join('\n  '))
            await old.close()
        }
        for (const [n, order] of ORDERS.entries()) {
            const page = await open(server, '/runtime', width)
            await addSets(page, order)
            const got = await page.evaluate(() => {
                const el = __engine()
                const node = Object.getOwnPropertyDescriptor(Node.prototype, 'textContent')
                const live = { styles: __styles(), rules: __rules(), inserts: __inserts }
                node.set.call(el, el.textContent)
                return { ...live, fullStyles: __styles(), fullRules: __rules() }
            })
            const name = `order ${n + 1} at ${width}px`
            check(`${name}: rules went in one by one`, got.inserts > 20, String(got.inserts))
            check(`${name}: rules equal a full rewrite's`, JSON.stringify(got.rules) === JSON.stringify(got.fullRules))
            check(`${name}: rules equal a loaded page's`, JSON.stringify(got.rules) === JSON.stringify(wantRules), `${got.rules.length} vs ${wantRules.length}`)
            let d = diff(got.fullStyles, got.styles)
            check(`${name}: computed styles equal a full rewrite's`, !d.length, d.slice(0, 5).join('\n  '))
            if (master) {
                const old = await open(master, '/runtime', width)
                await addSets(old, order)
                d = diff(await old.evaluate(() => __styles()), got.styles)
                check(`${name}: computed styles equal the other build's`, !d.length, d.slice(0, 5).join('\n  '))
                await old.close()
            }
            await page.close()
        }
    }

    const page = await open(server, '/restyle')
    const add = (cls) => page.evaluate((c) => { const p = document.createElement('p'); p.className = c; document.getElementById('host').appendChild(p) }, cls)
    for (const cls of ['zz1', 'mt-[3px]', 'md:pt-[9px]', 'hover:flex']) {
        const n = await restyled(page, () => add(cls))
        check(`"${cls}" doesn't restyle the document`, n < 100, `${n} elements`)
    }
    await add('pb-[33px]')
    await wait(100)
    const moved = await page.evaluate(async () => {
        const el = __engine()
        document.head.append(el)
        await new Promise((r) => setTimeout(r, 50))
        return getComputedStyle(document.getElementById('host').lastElementChild).paddingBottom
    })
    check('inserted rules survive a move', moved === '33px', moved)
    await page.close()

    const tpl = await open(server, '/template')
    const css = await tpl.evaluate(() => __engine().textContent)
    check('template classes compile at load', ['.bg-lime-400', '--color-lime-400', '@property --tw-shadow ', '.text-pink-600', '.text-teal-700', 'pt-\\[21px\\]'].every((t) => css.includes(t)))
    const n = await restyled(tpl, () => tpl.evaluate(() => document.getElementById('go').click()))
    check("x-for rows' first classes don't restyle the document", n < 100, `${n} elements`)
    check('the rows are styled', await tpl.evaluate(() => { const s = getComputedStyle(document.querySelector('#late p')); return s.paddingTop === '21px' && s.boxShadow !== 'none' }))
    await tpl.close()

    // The second visit replays cached utilities
    for (const visit of ['first', 'second']) {
        const card = await open(server, '/component')
        await card.waitForSelector('#open')
        await card.waitForFunction(() => __engine().textContent.includes('.bg-lime-400'), { timeout: 5000 }).catch(() => { })
        check(`${visit} visit: component template classes compile once it is in the page`, await card.evaluate(() => __engine().textContent.includes('.bg-lime-400')))
        // Counts engine rewrites, not restyles: Manifest's own first full compile can land here too
        const rewrites = await card.evaluate(async () => {
            let n = 0
            new MutationObserver(() => n++).observe(__engine(), { childList: true, characterData: true, subtree: true })
            document.getElementById('open').click()
            await new Promise((r) => setTimeout(r, 600))
            return n
        })
        check(`${visit} visit: a component's first x-if classes don't rewrite the engine's sheet`, rewrites === 0, `${rewrites} rewrites`)
        check(`${visit} visit: its content is styled`, await card.evaluate(() => getComputedStyle(document.getElementById('card')).paddingTop === '21px'))
        await card.close()
    }
} finally {
    await browser.close()
    await server.close()
    if (master) await master.close()
}
console.log(failed ? `\n${failed} failed` : '\nall passed')
process.exit(failed ? 1 : 0)
