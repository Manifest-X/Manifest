/**
 * The preview edit bar (mnfst-run --edit) in real Chromium with real input: mouse clicks and
 * key presses with human press times, on a temp copy of the playground fixture. Every case
 * asserts the file on disk, or what is on screen where the case is about the screen.
 * Nothing leaves the machine: requests to other hosts are answered locally or dropped.
 *
 * Run: node tests/e2e/preview-edit-bar.e2e.mjs            (ONLY=undo runs the cases whose name matches)
 */
import { spawn } from 'child_process'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { fileURLToPath } from 'url'
import puppeteer from 'puppeteer'
import yaml from 'js-yaml'

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const MOD = process.platform === 'darwin' ? 'Meta' : 'Control'
const PRESS = 80
const wait = (ms) => new Promise(r => setTimeout(r, ms))

const failures = []
const check = (name, ok, detail) => {
    console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail === undefined || ok ? '' : ' :: ' + JSON.stringify(detail)}`)
    if (!ok) failures.push(name)
}

// Extra elements the cases need, added to the copy only.
const EXTRA = `
  <!-- Bar suite -->
  <section x-route="/" class="col gap-3 items-start">
    <button>Buy</button>
    <a href="/about">Go to the about page</a>
    <input id="email" type="email" name="email">
  </section>
`
const H1 = '<h1>Edit anything you can read</h1>'

const base = fs.mkdtempSync(path.join(os.tmpdir(), 'mnfst-edit-bar-'))
function project(name) {
    const dir = path.join(base, name)
    fs.cpSync(path.join(ROOT, 'tests/fixtures/preview-edit-playground'), dir, { recursive: true })
    const page = path.join(dir, 'index.html')
    fs.writeFileSync(page, fs.readFileSync(page, 'utf8')
        .replaceAll('https://cdn.jsdelivr.net/npm/mnfst@latest/lib/', '/lib/')
        .replace(' data-tailwind></script>', ' data-tailwind data-module-base="/lib" data-alpine="/lib/alpine.min.js"></script>')
        .replace('\n  <!-- Lists -->', EXTRA + '\n  <!-- Lists -->'))
    return dir
}

// The framework's pinned, hash-checked parsers come from their CDN; its own files from this checkout's build,
// answered here so the project folder holds only the fixture.
const LIB = (rel) => rel === 'alpine.min.js' ? path.join(ROOT, 'node_modules/alpinejs/dist/cdn.min.js') : path.join(ROOT, 'lib', rel)
const MIME = { '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.map': 'application/json' }
const PARSERS = /^https:\/\/cdn\.jsdelivr\.net\/npm\/(papaparse|js-yaml|marked)@/
const OWN = /\/npm\/mnfst@[^/]+\/lib\/([\w.-]+)$/

let browser = null
const servers = new Set()

async function boot(dir) {
    const port = 46000 + Math.floor(Math.random() * 3000)
    const server = spawn(process.execPath, [path.join(ROOT, 'packages/run/serve.mjs'), dir, '--no-open', '--no-idle-shutdown', '--edit', '--strict-port', '--port', String(port)], {
        stdio: ['ignore', 'pipe', 'pipe'],
        env: { ...process.env, MANIFEST_TELEMETRY: '0', DO_NOT_TRACK: '1', MNFST_PLAN_CHECK: '0', MNFST_EDITOR: 'true', XDG_CONFIG_HOME: path.join(dir, '.config-none') },
    })
    servers.add(server)
    let log = ''
    server.stdout.on('data', d => log += d); server.stderr.on('data', d => log += d)
    const url = `http://localhost:${port}`
    for (let i = 0; i < 80; i++) { try { if ((await fetch(url + '/')).ok) break } catch { } await wait(150) }

    const ctx = await browser.createBrowserContext()
    const page = await ctx.newPage()
    await page.setViewport({ width: 1280, height: 900 })
    const st = { loads: 0, errors: [], refuse: null, hold: null }
    await page.setRequestInterception(true)
    page.on('request', (r) => {
        const u = r.url()
        if (st.hold && u.endsWith(st.hold)) return
        if (st.refuse && u.endsWith(st.refuse.path)) return r.respond({ status: 200, contentType: 'application/json', body: JSON.stringify({ status: 'error', reason: st.refuse.reason }) })
        const own = u.startsWith(url + '/lib/') ? u.slice(url.length + 5).split('?')[0] : (u.match(OWN) || [])[1]
        if (own && /^[\w.-]+$/.test(own) && fs.existsSync(LIB(own))) return r.respond({ status: 200, contentType: MIME[path.extname(own)] || 'text/plain', headers: { 'access-control-allow-origin': '*' }, body: fs.readFileSync(LIB(own)) })
        if (/^(data|blob):/.test(u) || u.startsWith(url) || PARSERS.test(u)) return r.continue()
        r.abort()
    })
    page.on('load', () => st.loads++)
    page.on('pageerror', e => st.errors.push(String(e && e.message || e)))

    const file = (rel = 'index.html') => path.join(dir, rel)
    const src = (rel) => fs.readFileSync(file(rel), 'utf8')
    const write = (text, rel) => fs.writeFileSync(file(rel), text)
    // Waits until the file holds what the case expects, then lets the page take the answer.
    const saved = async (test, rel, ms = 6000) => {
        const end = Date.now() + ms
        while (Date.now() < end) { if (test(src(rel))) { await wait(350); return true } await wait(60) }
        return false
    }
    const until = async (fn, ms = 6000) => {
        const end = Date.now() + ms
        while (Date.now() < end) { try { const v = await fn(); if (v) return v } catch { } await wait(60) }
        return null
    }
    const ready = () => until(() => page.evaluate(() => !!(document.querySelector('preview-edit-bar') && window.Alpine && document.querySelector('h1') && document.querySelector('h1').getBoundingClientRect().height)), 15000)
    // The watcher can still be reporting the copy that made the project; the page is ready once reloads stop.
    const settle = async () => { for (let n = -1, same = 0; same < 4;) { await ready(); await wait(300); if (st.loads === n) same++; else { n = st.loads; same = 0 } } }
    const go = async (p = '/') => { await page.goto(url + p, { waitUntil: 'load' }); await settle() }
    // Centre of a page element, scrolled to the middle of the window.
    const at = (sel, i = 0, text) => page.evaluate((sel, i, text) => {
        const e = [...document.querySelectorAll(sel)].filter(e => !text || e.textContent.trim() === text)[i]
        if (!e) return null
        e.scrollIntoView({ block: 'center', behavior: 'instant' })
        const r = e.getBoundingClientRect(), words = document.createRange()
        words.selectNodeContents(e)
        const w = words.getBoundingClientRect()
        return { x: r.x + r.width / 2, y: r.y + r.height / 2, left: r.x, right: r.right, top: r.y, bottom: r.bottom, wordsEnd: w.width ? w.right : r.right }
    }, sel, i, text)
    // Centre of a visible control in the bar's own tree.
    const ui = (sel, text, i = 0) => page.evaluate((sel, text, i) => {
        const root = document.querySelector('preview-edit-bar').shadowRoot
        const e = [...root.querySelectorAll(sel)].filter(e => {
            const r = e.getBoundingClientRect()
            return r.width && r.height && getComputedStyle(e).visibility !== 'hidden' && (!text || (e.textContent || '').trim().includes(text) || (e.getAttribute('aria-label') || '').includes(text))
        })[i]
        if (!e) return null
        const r = e.getBoundingClientRect()
        return { x: r.x + r.width / 2, y: r.y + r.height / 2, left: r.x, right: r.right, top: r.y, bottom: r.bottom, width: r.width, height: r.height }
    }, sel, text, i)
    const click = async (p, opt = {}) => { await page.mouse.move(p.x, p.y, { steps: 4 }); await page.mouse.click(p.x, p.y, { delay: PRESS, ...opt }); await wait(250) }
    const clickUi = async (sel, text, i) => { const p = await until(() => ui(sel, text, i)); if (!p) throw new Error('no control: ' + sel + ' ' + (text || '')); await click(p); return p }
    const key = (k) => page.keyboard.press(k, { delay: PRESS })
    const chord = async (...keys) => { const last = keys.pop(); for (const k of keys) await page.keyboard.down(k); await page.keyboard.press(last, { delay: PRESS }); for (const k of keys.reverse()) await page.keyboard.up(k); await wait(150) }
    // Headless Chromium on macOS needs the editing command named.
    const selectAll = async () => { await page.keyboard.down(MOD); await page.keyboard.press('a', { delay: PRESS, commands: ['SelectAll'] }); await page.keyboard.up(MOD); await wait(150) }
    const type = (t) => page.keyboard.type(t, { delay: PRESS })
    const editing = () => page.evaluate(() => document.documentElement.hasAttribute('data-preview-editing'))
    const editOn = async () => { for (let i = 0; i < 4 && !(await editing()); i++) { await clickUi('button[data-act=edit]'); await wait(250) } if (!(await editing())) throw new Error('edit mode did not start') }
    const typingIn = () => page.evaluate(() => { const a = document.activeElement; return a && a.isContentEditable ? a.tagName.toLowerCase() : '' })
    // Puts the caret at the end of an element's text and waits for typing to start there.
    const caretEnd = async (sel, i = 0, text) => {
        const p = await at(sel, i, text)
        for (let n = 0; n < 5 && !(await typingIn()); n++) { await click({ x: p.wordsEnd - 3, y: p.y }); await wait(200) }
        if (!(await typingIn())) throw new Error('typing did not start in ' + sel)
        await key('End')
    }
    // Leaves the text being typed, which saves it.
    const leave = async () => { await key('Escape'); await wait(150) }
    const undo = async () => { await chord(MOD, 'z'); await wait(500) }
    const redo = async () => { await chord(MOD, 'Shift', 'z'); await wait(500) }
    const toast = () => page.evaluate(() => { const t = document.querySelector('preview-edit-bar').shadowRoot.querySelector('.toast'); return t && !t.hidden ? t.textContent.trim() : '' })
    const close = async () => { await ctx.close().catch(() => { }); server.kill(); servers.delete(server) }
    return { dir, url, page, st, src, write, saved, until, go, settle, at, ui, click, clickUi, key, chord, selectAll, type, editOn, editing, typingIn, caretEnd, leave, undo, redo, toast, close, log: () => log }
}

const cases = []
const test = (name, fn, prep) => cases.push([name, fn, prep])
const count = (s, part) => s.split(part).length - 1

test('type in a heading and save', async (t) => {
    await t.go(); await t.editOn()
    await t.caretEnd('h1')
    await t.type(' today')
    await t.leave()
    check('heading: the typed words are in the file', await t.saved(s => s.includes('<h1>Edit anything you can read today</h1>')), t.src().match(/<h1>.*<\/h1>/))
    check('heading: nothing else in the file changed', t.src().replace(' today</h1>', '</h1>') === t.orig)
})

test('type a two-word button label', async (t) => {
    await t.go(); await t.editOn()
    await t.caretEnd('button', 0, 'Buy')
    await t.selectAll()
    await t.type('Get started now')
    await t.leave()
    check('button: the spaces are kept', await t.saved(s => s.includes('<button>Get started now</button>')), t.src().match(/<button>(?!Learn|Light|Dark|System|English|Fran)[^<]*<\/button>/g))
    check('button: only the label changed', t.src().replace('<button>Get started now</button>', '<button>Buy</button>') === t.orig)
})

test('search then click a style', async (t) => {
    await t.go(); await t.editOn()
    await t.click(await t.at('h1'), { button: 'right' })
    await t.clickUi('[role=tab][data-act=tab]', 'Styles')
    await t.type('padding')
    await wait(400)
    await t.clickUi('.panel .it', 'Padding 3')
    check('styles: one click on a search result adds its class', await t.saved(s => /<h1 class="p-3">Edit anything you can read<\/h1>/.test(s)), t.src().match(/<h1[^>]*>/))
})

test('click a link in edit mode', async (t) => {
    const went = []
    for (let i = 0; i < 6; i++) {
        await t.go(); await t.editOn()
        await t.click(await t.at('a', 0, 'Go to the about page'))
        await wait(500)
        const now = await t.page.evaluate(() => ({ path: location.pathname, selected: [...document.querySelectorAll('a')].find(a => a.textContent === 'Go to the about page').hasAttribute('data-preview-edit-selected') }))
        went.push(now.path + (now.selected ? ' selected' : ' not selected'))
    }
    check('link: six loads, each click selects and stays on the page', went.every(w => w === '/ selected'), went)
    check('link: the file is untouched', t.src() === t.orig)
})

test('undo and redo one of two identical buttons', async (t) => {
    await t.go(); await t.editOn()
    await t.caretEnd('button', 1, 'Learn more')
    await t.selectAll()
    await t.type('Read on')
    await t.leave()
    const after = t.orig.replace('<button>Learn more</button>\n      <button>Learn more</button>', '<button>Learn more</button>\n      <button>Read on</button>')
    check('look-alikes: the second button changed, the first did not', await t.saved(s => s === after), t.src().match(/<button>(Learn more|Read on)<\/button>/g))
    await t.undo()
    check('look-alikes: undo puts the file back exactly', await t.saved(s => s === t.orig), t.src().match(/<button>(Learn more|Read on)<\/button>/g))
    await t.redo()
    check('look-alikes: redo changes the same button again', await t.saved(s => s === after), t.src().match(/<button>(Learn more|Read on)<\/button>/g))
})

test('undo after an outside edit', async (t) => {
    await t.go(); await t.editOn()
    await t.caretEnd('h1'); await t.type(' first'); await t.leave()
    check('outside edit: first change saved', await t.saved(s => s.includes('read first</h1>')))
    await t.caretEnd('p', 0, 'A paragraph to turn into a list.'); await t.type(' Second.'); await t.leave()
    check('outside edit: second change saved', await t.saved(s => s.includes('into a list. Second.</p>')))
    // Something else rewrites the second change's words, so that change can no longer be undone.
    const loads = t.st.loads
    t.write(t.src().replace('A paragraph to turn into a list. Second.', 'Rewritten from outside.'))
    await t.until(() => t.st.loads > loads); await wait(1500)
    await t.editOn()
    await t.undo(); await wait(600)
    await t.undo(); await wait(600)
    await t.undo()
    check('outside edit: the older change is still undone', await t.saved(s => s.includes(H1)), [t.src().match(/<h1>.*<\/h1>/), await t.toast()])
    check('outside edit: the outside words are kept', t.src().includes('<p>Rewritten from outside.</p>'))
})

test('duplicate an input', async (t) => {
    await t.go(); await t.editOn()
    await t.click(await t.at('input#email'))
    await t.chord(MOD, 'd')
    check('duplicate: the copy keeps its type and name', await t.saved(s => count(s, '<input') === 2), t.src().match(/<input[^>]*>/g))
    const inputs = t.src().match(/<input[^>]*>/g) || []
    check('duplicate: both are email fields named email', inputs.length === 2 && inputs.every(i => / type="email"/.test(i) && / name="email"/.test(i)), inputs)
    check('duplicate: the copy has its own id', inputs.length === 2 && inputs[0].includes(' id="email"') && !inputs[1].includes(' id="email"'), inputs)
})

test('edit text from a YAML file', async (t) => {
    await t.go(); await t.editOn()
    check('yaml: the text is on the page', !!(await t.until(() => t.at('p', 0, 'Text from a YAML file'), 10000)))
    await t.caretEnd('p', 0, 'Text from a YAML file')
    await t.type(', and it\'s Ada\'s: yes')
    const typed = [await t.page.evaluate(() => [document.activeElement.tagName, [...document.querySelectorAll('p')].map(p => p.textContent).filter(x => /YAML/.test(x))]), t.st.loads]
    await t.leave()
    const ok = await t.saved(s => s !== t.origYaml, 'data/site.yaml')
    let doc = null, err = ''
    try { doc = yaml.load(t.src('data/site.yaml')) } catch (e) { err = String(e.message) }
    check('yaml: the file still parses, with the typed words', ok && !!doc && doc.tagline === 'Text from a YAML file, and it\'s Ada\'s: yes', [t.src('data/site.yaml'), err, await t.toast(), typed, t.st.loads, t.log().slice(-200), await t.page.evaluate(() => [...document.querySelectorAll('p')].map(p => p.textContent).filter(x => /YAML/.test(x)))])
    check('yaml: the page file is untouched', t.src() === t.orig)
})

test('typing through an outside write', async (t) => {
    await t.go(); await t.editOn()
    await t.caretEnd('h1')
    await t.type(' one')
    const loads = t.st.loads
    t.write(t.src().replace('Second point', 'Second point (outside)'))
    await wait(2000)
    check('held reload: the page did not reload while typing', t.st.loads === loads && (await t.typingIn()) === 'h1', [t.st.loads - loads, await t.typingIn()])
    await t.type(' two')
    await t.leave()
    check('held reload: the typed words are saved', await t.saved(s => s.includes('<h1>Edit anything you can read one two</h1>')), [t.src().match(/<h1>.*<\/h1>/), await t.toast()])
    check('held reload: the outside change is kept', t.src().includes('<li>Second point (outside)</li>'))
})

test('project panel tabs stay put', async (t) => {
    await t.go(); await t.editOn()
    await t.clickUi('button[data-act=menu]')
    const strip = () => t.ui('.layers .ltabs')
    const first = await t.until(strip)
    const seen = []
    const tabs = await t.page.evaluate(() => [...document.querySelector('preview-edit-bar').shadowRoot.querySelectorAll('.ltabs [role=tab]')].map(b => b.dataset.v))
    for (const v of tabs.concat(tabs.slice().reverse())) {
        await t.clickUi('.ltabs [role=tab][data-v="' + v + '"]')
        await wait(450)
        const now = await strip()
        seen.push({ v, dx: Math.round((now.left - first.left) * 10) / 10, dy: Math.round((now.top - first.top) * 10) / 10 })
    }
    check('panel: there are several tabs', tabs.length >= 3, tabs)
    check('panel: the tab strip is in the same place on every tab', seen.every(s => Math.abs(s.dx) < 1 && Math.abs(s.dy) < 1), seen)
})

test('error note over an open panel', async (t) => {
    // A short window, so the panel has to sit where the note shows.
    await t.page.setViewport({ width: 1280, height: 560 })
    await t.go(); await t.editOn()
    await t.click(await t.at('h1'), { button: 'right' })
    await t.clickUi('[role=tab][data-act=tab]', 'Styles')
    await t.type('padding')
    await wait(400)
    t.st.refuse = { path: '/__edit/attr', reason: 'This style was refused for the test, with a sentence long enough to reach across the panel.' }
    await t.clickUi('.panel .it', 'Padding 3')
    const seen = await t.until(() => t.page.evaluate(() => {
        const root = document.querySelector('preview-edit-bar').shadowRoot, el = root.querySelector('.toast'), panel = root.querySelector('.panel')
        if (!el || el.hidden || !el.classList.contains('err')) return null
        const r = el.getBoundingClientRect(), p = panel.getBoundingClientRect()
        // Plain notes ignore the pointer, so the note is made hittable to ask what is painted on top.
        el.style.pointerEvents = 'auto'
        const top = [.1, .3, .5, .7, .9].map(f => { const hit = root.elementFromPoint(r.x + r.width * f, r.y + r.height / 2); return hit && (hit === el || el.contains(hit)) ? true : hit ? hit.tagName + '.' + hit.className : 'nothing' })
        el.style.pointerEvents = ''
        const overlap = Math.max(0, Math.min(r.right, p.right) - Math.max(r.x, p.x)) * Math.max(0, Math.min(r.bottom, p.bottom) - Math.max(r.y, p.y))
        return { text: el.textContent, top, overlap: Math.round(overlap), opacity: getComputedStyle(el).opacity, inView: r.width > 0 && r.x >= 0 && r.right <= innerWidth && r.y >= 0 && r.bottom <= innerHeight, panelOpen: !panel.hidden && p.width > 0 }
    }))
    t.st.refuse = null
    check('error: the note shows with the panel open', !!seen && seen.panelOpen && /refused for the test/.test(seen.text), seen)
    check('error: the note and the panel share space in this window', !!seen && seen.overlap > 0, seen)
    check('error: nothing covers the note', !!seen && seen.inView && seen.opacity === '1' && seen.top.every(v => v === true), seen)
    check('error: the refused change is not in the file', t.src() === t.orig)
})

test('link to a file with an anchor or a query', async (t) => {
    await t.go(); await t.editOn()
    const link = () => (t.src().match(/<a [^>]*>Go to the about page<\/a>/) || [])[0]
    for (const [typed, i] of [['about.html#team', 0], ['index.php?id=3', 1]]) {
        await t.click(await t.at('a', 0, 'Go to the about page'), { button: 'right' })
        await t.clickUi('[role=tab][data-act=tab]', 'Settings')
        await wait(300)
        await t.clickUi('.panel input[name=href]')
        await t.selectAll()
        await t.type(typed)
        await t.key('Enter')
        check('link address: ' + typed + ' is saved as typed', await t.saved(s => s.includes('<a href="' + typed + '">Go to the about page</a>')), link())
        await t.key('Escape'); await wait(300)
    }
})

test('page click takes focus off the bar', async (t) => {
    await t.go(); await t.editOn()
    const focus = () => t.page.evaluate(() => { const a = document.querySelector('preview-edit-bar').shadowRoot.activeElement; return a ? a.getAttribute('data-act') || a.tagName : '' })
    check('bar focus: the Edit button has it after its click', await focus() === 'edit', await focus())
    await t.click(await t.at('#email'))
    const sel = await t.page.evaluate(() => document.querySelector('#email').hasAttribute('data-preview-edit-selected'))
    check('bar focus: a page click selects and leaves no bar button focused', sel && await focus() === '', [sel, await focus()])
    await t.key('Delete')
    check('bar focus: the next key goes to the selection', await t.saved(s => !s.includes('id="email"')), t.src().match(/<input[^>]*>/g))
})

test('arrow keys move between project panel tabs', async (t) => {
    await t.go(); await t.editOn()
    await t.chord('Alt', 'o')
    const tab = () => t.page.evaluate(() => { const r = document.querySelector('preview-edit-bar').shadowRoot, a = r.activeElement, s = r.querySelector('.ltabs [aria-selected=true]'); return [s && s.getAttribute('data-v'), !!a && a === s, r.querySelectorAll('.ltabs [tabindex="0"]').length].join() })
    const first = await tab()
    await t.key('ArrowRight'); await wait(250)
    const second = await tab()
    await t.key('End'); await wait(400)
    const last = await tab()
    await t.key('ArrowRight'); await wait(250)
    check('project tabs: arrows and End move the selection with focus, one tab stop', first === 'project,true,1' && second !== first && /,true,1$/.test(second) && last !== second && /,true,1$/.test(last) && await tab() === first, [first, second, last, await tab()])
})

test('undo while another request hangs', async (t) => {
    await t.go(); await t.editOn()
    await t.caretEnd('h1'); await t.type(' one'); await t.leave()
    check('hang: the typed word is saved', await t.saved(s => s.includes('read one</h1>')), t.src().match(/<h1>.*<\/h1>/))
    t.st.hold = '/__edit/project'
    await t.chord('Alt', 'o'); await wait(400)
    await t.undo()
    check('hang: undo goes ahead while the project panel is still loading', await t.saved(s => s === t.orig, undefined, 3000), t.src().match(/<h1>.*<\/h1>/))
    t.st.hold = '/__edit/text'
    await t.key('Escape'); await wait(300)
    await t.caretEnd('h1'); await t.type(' two'); await t.leave()
    await t.undo()
    const said = await t.until(async () => /still in progress/.test(await t.toast()) && await t.toast(), 5000)
    check('hang: undo gives up on a save that never answers, and says so', !!said && t.src() === t.orig, [said, await t.toast()])
    t.st.hold = null
})

test('an outside change back to an earlier saved state reloads the page', async (t) => {
    await t.go(); await t.editOn()
    await t.caretEnd('h1'); await t.type(' A'); await t.leave()
    check('revert: the first save is in the file', await t.saved(s => s.includes('read A</h1>')))
    const first = t.src()
    await t.caretEnd('h1'); await t.type('B'); await t.leave()
    check('revert: the second save is in the file', await t.saved(s => s.includes('read AB</h1>')))
    await t.page.reload({ waitUntil: 'load' }); await wait(500)
    t.write(first)
    const shown = await t.until(() => t.page.evaluate(() => document.querySelector('h1') && document.querySelector('h1').textContent === 'Edit anything you can read A'), 5000)
    check('revert: the page shows the file again', !!shown, await t.page.evaluate(() => document.querySelector('h1') && document.querySelector('h1').textContent))
})

test('theme contrast note', async (t) => {
    await t.go(); await t.editOn()
    for (let i = 0; i < 4 && !(await t.ui('[data-lact=tab][data-v=theme]')); i++) { await t.chord('Alt', 'o'); await wait(400) }
    await t.clickUi('[data-lact=tab][data-v=theme]'); await wait(600)
    const theme = () => t.src('manifest.theme.css'), light = () => theme().split('.dark {')[0], dark = () => theme().split('.dark {')[1].split('}')[0]
    const set = async (name, value) => {
        await t.page.evaluate((n) => document.querySelector('preview-edit-bar').shadowRoot.querySelector('.ltheme input[name="t:' + n + '"]').scrollIntoView({ block: 'center', behavior: 'instant' }), name)
        await t.clickUi('.ltheme input[name="t:' + name + '"]')
        await t.selectAll()
        await t.page.keyboard.type(value, { delay: 15 })
        await t.key('Enter')
        return t.saved(s => s.split('.dark {')[0].includes(name + ': ' + value + ';'), 'manifest.theme.css')
    }
    const fixShown = () => t.ui('.toast button[data-act=toast]')
    check('contrast: a clearer brand colour is saved', await set('--color-brand-surface', 'var(--color-yellow-200)'), light().match(/--color-brand-surface:.*/))
    check('contrast: no note when the text did not get harder to read', !(await t.toast()), await t.toast())
    check('contrast: a gradient is saved', await set('--color-brand-surface', 'linear-gradient(white, white)'), light().match(/--color-brand-surface:.*/))
    check('contrast: no note for a value that is not one colour', !(await t.toast()), await t.toast())
    check('contrast: a mid grey field is saved', await set('--color-field-surface', '#777'))
    check('contrast: the note offers a fix', /hard to read/.test(await t.toast()) && !!(await fixShown()), await t.toast())
    await t.clickUi('.toast button[data-act=toast]')
    check('contrast: the fix writes readable text for light', await t.saved(() => /--color-field-inverse: black;/.test(light()), 'manifest.theme.css'), light().match(/--color-field-inverse:.*/))
    check('contrast: dark mode keeps the text it had', await t.saved(() => /--color-field-inverse: var\(--color-content-stark\);/.test(dark()), 'manifest.theme.css'), dark().match(/--color-field-inverse:.*/))
    await wait(4500)
    check('contrast: a grey accent is saved', await set('--color-accent-surface', '#888'))
    check('contrast: the note shows for the accent', !!(await fixShown()), await t.toast())
    await set('--color-field-surface', '#888')
    check('contrast: the note stays when another, readable colour changes', !!(await fixShown()), await t.toast())
    await set('--color-accent-surface', 'var(--color-neutral-900)')
    check('contrast: the note goes once the colour is readable again', !(await fixShown()), await t.toast())
    check('contrast: a pale text colour is saved', await set('--color-positive-inverse', 'var(--color-green-400)'))
    check('contrast: a text colour gets its own words and no fix that would replace it', /This text colour is hard to read/.test(await t.toast()) && !(await fixShown()), await t.toast())
    await t.clickUi('.ltheme input[name="t:--color-positive-inverse"]')
    await t.key('Escape'); await wait(300)
    check('contrast: Escape in a theme field closes the theme', !(await t.ui('.ltheme')), await t.ui('.ltheme'))
})

test('element panel on a phone', async (t) => {
    const rects = () => t.page.evaluate(() => {
        const r = document.querySelector('preview-edit-bar').shadowRoot.querySelector('.panel').getBoundingClientRect(), e = document.querySelector('[data-preview-edit-selected]').getBoundingClientRect()
        return { panel: [r.left, r.top, r.right, r.bottom].map(Math.round), el: [e.left, e.top, e.right, e.bottom].map(Math.round), vw: innerWidth }
    })
    await t.page.setViewport({ width: 375, height: 700 })
    await t.go(); await t.editOn()
    await t.click(await t.at('h2', 0, 'Welcome'), { button: 'right' }); await wait(400)
    let r = await rects()
    check('phone: the panel leaves the last element on the page in view', r.el[3] <= r.panel[1] || r.el[1] >= r.panel[3], r)
    await t.key('Escape')
    await t.page.setViewport({ width: 320, height: 700 }); await wait(400)
    await t.click(await t.at('h1'), { button: 'right' }); await wait(400)
    r = await rects()
    check('phone: the panel fits a 320px screen', r.panel[0] >= 0 && r.panel[2] <= r.vw, r)
})

test('element name tab in a long-worded language', async (t) => {
    await t.go()
    await t.page.evaluate(() => localStorage.setItem('preview-edit:uiLang', '"tl"'))
    await t.go(); await t.editOn()
    await t.click(await t.at('h1'), { button: 'right' }); await wait(600)
    const tabs = await t.page.evaluate(() => { const r = document.querySelector('preview-edit-bar').shadowRoot, row = r.querySelector('.panel .tabs').getBoundingClientRect(); return { lang: r.host.getAttribute('lang'), widths: [...r.querySelectorAll('.panel .tabs button')].map(b => Math.round(b.getBoundingClientRect().width)), inside: [...r.querySelectorAll('.panel .tabs button')].every(b => b.getBoundingClientRect().right <= row.right + 1) } })
    check('name tab: keeps room for its name, and every tab stays inside the row', tabs.lang === 'tl' && tabs.widths[0] >= 72 && tabs.inside, tabs)
})

// The Edit module (x-edit) and the bar on one page: a bar save must not leave the module's publish stale.
test('edit module on the same page', async (t) => {
    await t.go()
    check('module: the Edit module is running', !!(await t.until(() => t.page.evaluate(() => !!(window.Alpine && Alpine.store('edit'))), 8000)))
    await t.editOn()
    const loads = t.st.loads
    await t.caretEnd('h1'); await t.type(' both'); await t.leave()
    check('module: the bar saved outside the area', await t.saved(s => s.includes('<h1>Edit anything you can read both</h1>')), t.src().match(/<h1>.*<\/h1>/))
    check('module: the page reloaded onto the new file', !!(await t.until(() => t.st.loads > loads, 5000)))
    await t.settle()
    await t.clickUi('button[data-act=preview]')
    const p = await t.at('p', 0, 'Words in an area')
    await t.click({ x: p.wordsEnd - 3, y: p.y })
    await t.key('End'); await t.type(' more')
    const out = await t.page.evaluate(async () => { const r = await Alpine.store('edit').publish(); return JSON.stringify(r) })
    check('module: its own publish is not refused as stale', await t.saved(s => s.includes('Words in an area more')) && !/stale/.test(out), [out.slice(0, 300), t.src().match(/<p>Words[^<]*<\/p>/)])
    check('module: both changes are in the file', t.src().includes('read both</h1>') && t.src().includes('<p>Words in an area more</p>'))
}, (dir) => {
    const f = path.join(dir, 'index.html')
    fs.writeFileSync(f, fs.readFileSync(f, 'utf8')
        .replace(' data-tailwind ', ' data-tailwind data-modules="edit" ')
        .replace(/<body[\s\S]*<\/body>/, '<body class="col gap-10 p-8">\n  ' + H1 + '\n  <section x-edit="area" class="col gap-3">\n    <p>Words in an area</p>\n  </section>\n</body>'))
})

try {
    // Linux headless reports no mouse; name one so hover styles match a desktop.
    browser = await puppeteer.launch({ headless: 'shell', args: ['--no-sandbox', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows', '--disable-background-timer-throttling', '--blink-settings=primaryHoverType=2,availableHoverTypes=2,primaryPointerType=4,availablePointerTypes=4'] })
    const only = process.env.ONLY, todo = cases.filter(([name]) => !only || name.includes(only))
    // Every project is copied before any server starts, so no watcher sees its own project being made.
    const dirs = todo.map(([name, , prep]) => { const dir = project(name.replace(/\W+/g, '-')); if (prep) prep(dir); return dir })
    await wait(2500)
    for (const [i, [name, fn]] of todo.entries()) {
        const t = await boot(dirs[i])
        t.orig = t.src(); t.origYaml = t.src('data/site.yaml')
        try {
            await Promise.race([fn(t), wait(120000).then(() => { throw new Error('timed out') })])
            check(name + ': no page errors', t.st.errors.length === 0, t.st.errors)
        }
        catch (e) { check(name, false, String(e && e.stack || e)) }
        finally { await t.close() }
    }
} catch (e) {
    check('run', false, String(e && e.stack || e))
} finally {
    if (browser) await Promise.race([browser.close().catch(() => { }), wait(4000)])
    for (const s of servers) s.kill()
    fs.rmSync(base, { recursive: true, force: true })
}

if (failures.length) {
    console.log(`\n${failures.length} failed`)
    process.exit(1)
}
console.log('\nall passed')
process.exit(0)
