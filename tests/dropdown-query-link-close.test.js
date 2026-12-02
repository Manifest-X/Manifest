/**
 * @vitest-environment happy-dom
 *
 * A menu item that is a query-only link (?sort=asc) closes its menu. The router claims
 * internal link clicks in the capture phase with stopImmediatePropagation and fires no
 * route change for query-only URLs, so the menu's own click handler never sees them.
 * The router is stood in for by a capture listener doing the same. happy-dom has no
 * Popover API, so it is polyfilled as in dropdown-shared-menu.test.js.
 */
import { readFileSync } from 'fs'
import { describe, it, expect, beforeAll, afterEach } from 'vitest'
import path from 'path'
import { fileURLToPath } from 'url'
import Alpine from 'alpinejs'

const __dirname = path.dirname(fileURLToPath(import.meta.url))

const openPopovers = new WeakSet()
const origMatches = Element.prototype.matches
HTMLElement.prototype.showPopover = function () {
    if (openPopovers.has(this)) return
    openPopovers.add(this)
    this.dispatchEvent(Object.assign(new Event('toggle'), { oldState: 'closed', newState: 'open' }))
}
HTMLElement.prototype.hidePopover = function () {
    if (!openPopovers.has(this)) return
    openPopovers.delete(this)
    this.dispatchEvent(Object.assign(new Event('toggle'), { oldState: 'open', newState: 'closed' }))
}
Element.prototype.matches = function (sel) {
    if (sel === ':popover-open') return openPopovers.has(this)
    return origMatches.call(this, sel)
}

window.__manifestLoaderStarted = true
window.Alpine = Alpine

await import(/* @vite-ignore */ 'data:text/javascript,' + encodeURIComponent(
    readFileSync(path.join(__dirname, '../src/scripts/manifest.dropdowns.js'), 'utf8')
))
window.ensureDropdownPluginInitialized()

// Router stand-in: same-origin, unmodified, non-_blank link clicks are claimed and pushed
document.addEventListener('click', (e) => {
    const link = e.target.closest('a[href]')
    if (!link || e.button > 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return
    const href = link.getAttribute('href')
    if (href.startsWith('#')) return
    e.preventDefault()
    e.stopPropagation()
    e.stopImmediatePropagation()
    if ((link.getAttribute('target') || '') === '_blank') return
    history.pushState(null, '', href)
}, true)

const tick = () => new Promise((r) => setTimeout(r, 0))
const settle = async (n = 5) => { for (let i = 0; i < n; i++) await tick() }

async function mount(trigger, items) {
    const host = document.createElement('div')
    host.innerHTML = `<div x-data>${trigger}<menu popover id="m">${items}</menu></div>`
    document.body.appendChild(host)
    Alpine.initTree(host)
    await settle()
    const menu = host.querySelector('#m')
    menu.showPopover()
    return { host, menu }
}

const click = (el, init = {}) => el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, ...init }))
const isOpen = (el) => el.matches(':popover-open')

beforeAll(() => { Alpine.start() })
afterEach(async () => {
    document.body.innerHTML = ''
    history.replaceState(null, '', '/')
    await settle()
})

describe('dropdown: query-only link items', () => {
    it('closes an x-dropdown.close menu', async () => {
        const { menu } = await mount('<button x-dropdown.close="m">Sort</button>', '<a href="?sort=asc">Asc</a>')
        click(menu.querySelector('a'))
        await settle()
        expect(location.search).toBe('?sort=asc')
        expect(isOpen(menu)).toBe(false)
    })

    it('closes a menu whose item opts in with the close attribute', async () => {
        const { menu } = await mount('<button x-dropdown="m">Sort</button>', '<a href="?sort=desc" close>Desc</a>')
        click(menu.querySelector('a'))
        await settle()
        expect(isOpen(menu)).toBe(false)
    })

    it('closes a nested menu and the menu it sits in', async () => {
        const { host, menu } = await mount('<button x-dropdown.close="m">Sort</button>',
            '<li><button x-dropdown.close="sub">More</button><menu popover id="sub"><a href="?sort=new">New</a></menu></li>')
        await settle()
        const sub = host.querySelector('#sub')
        sub.showPopover()
        click(sub.querySelector('a'))
        await settle()
        expect(isOpen(sub)).toBe(false)
        expect(isOpen(menu)).toBe(false)
    })

    it('leaves the menu open without close, and for keep-open, _blank and modifier clicks', async () => {
        const plain = await mount('<button x-dropdown="m">Sort</button>', '<a href="?sort=asc">Asc</a>')
        click(plain.menu.querySelector('a'))
        await settle()
        expect(isOpen(plain.menu)).toBe(true)
        document.body.innerHTML = ''

        const keep = await mount('<button x-dropdown.close="m">Sort</button>', '<li keep-open><a href="?sort=asc">Asc</a></li>')
        click(keep.menu.querySelector('a'))
        await settle()
        expect(isOpen(keep.menu)).toBe(true)
        document.body.innerHTML = ''

        const blank = await mount('<button x-dropdown="m">Sort</button>', '<a href="?sort=asc" target="_blank">Asc</a>')
        click(blank.menu.querySelector('a'))
        await settle()
        expect(isOpen(blank.menu)).toBe(true)
    })

    it('still closes on non-link items and modifier-clicked links through the menu handler', async () => {
        const { menu } = await mount('<button x-dropdown.close="m">Sort</button>', '<li id="row">Row</li><a href="?sort=asc">Asc</a>')
        click(menu.querySelector('#row'))
        expect(isOpen(menu)).toBe(false)
        menu.showPopover()
        click(menu.querySelector('a'), { metaKey: true })
        expect(isOpen(menu)).toBe(false)
    })
})
