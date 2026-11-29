// A multi-page project on a live page: index.html and about.html share a nav region.
import Alpine from 'alpinejs'
import { bootLivePage } from './edit-live-page.js'

export const NAV = `<nav x-edit="nav"><a href="/">Home</a> <a href="/about.html">About us</a></nav>`
const page = (b) => `<!doctype html>\n<html>\n<body>\n${b}\n</body>\n</html>\n`
export const INDEX_BODY = `${NAV}\n<main><h1>Home</h1></main>`
export const ABOUT = page(`${NAV}\n<main><h1>About</h1></main>`)
export const store = () => Alpine.store('edit')
export const editText = (el, v) => { el.dispatchEvent(new Event('focus')); el.innerHTML = v; el.dispatchEvent(new Event('blur')) }
export const bootPage = (path, net, dom) => bootLivePage(INDEX_BODY, net || {}, { path, files: { 'about.html': ABOUT, 'team/index.html': ABOUT }, dom: dom || `${NAV}\n<main><h1>About</h1></main>` })
export function renameAbout() { editText([...document.querySelectorAll('nav a')].find(x => x.textContent === 'About us'), 'About the team') }
