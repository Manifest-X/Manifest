// A component area on a live page: index.html holds <x-card>, the page shows its rendered root.
import Alpine from 'alpinejs'
import { bootLivePage } from './edit-live-page.js'

export const CARD = '<div class="card">\n  <h3>Title</h3>\n  <p>Body</p>\n</div>\n'
export const SHIFTED = '<div class="card">\n  <span>New</span>\n  <h3>Title</h3>\n  <p>Body</p>\n</div>\n'
export const SRC = `<section x-edit="c"><x-card></x-card></section>`
const DOM = `<section x-edit="c"><div class="card" data-component="card-1"><h3>Title</h3><p>Body</p></div></section>`
export const store = () => Alpine.store('edit')
export const editText = (el, v) => { el.dispatchEvent(new Event('focus')); el.innerHTML = v; el.dispatchEvent(new Event('blur')) }
export const bootCard = (net) => bootLivePage(SRC, net || {}, { files: { 'components/card.html': CARD }, dom: DOM })
export function editBody(scope, v = 'Edited body') {
    const p = document.querySelector('.card p')
    if (scope === 'main') store().scope('main', p)
    editText(p, v)
    return p
}
