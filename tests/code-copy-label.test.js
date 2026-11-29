/**
 * @vitest-environment happy-dom
 *
 * Inline click-to-copy code: the accessible name contains the visible text (WCAG 2.5.3);
 * empty ones keep an action label; authored labels are kept.
 */
import { readFileSync } from 'fs'
import { describe, it, expect, beforeEach } from 'vitest'
import path from 'path'
import { fileURLToPath } from 'url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const SRC = readFileSync(path.join(__dirname, '../src/scripts/manifest.code.js'), 'utf8')

const settle = async () => { for (let i = 0; i < 20; i++) await new Promise(r => setTimeout(r, 0)) }
const label = (id) => document.getElementById(id).getAttribute('aria-label')

beforeEach(() => {
    window.hljs = {
        listLanguages: () => Array.from({ length: 60 }, (_, i) => `l${i}`),
        getLanguage: () => ({}),
        registerLanguage() {},
        highlight: (s) => ({ value: s.replace(/</g, '&lt;') }),
        highlightElement() {},
    }
    globalThis.IntersectionObserver ??= class { observe() {} unobserve() {} disconnect() {} }
})

describe('inline code copy label', () => {
    it('names copy-only, highlighted, empty, authored and baked inline code', async () => {
        document.body.innerHTML = `
            <p><code id="plain" copy>npx mnfst-run</code></p>
            <p><code id="hl" x-code="html" copy>&lt;del&gt;&lt;/del&gt;</code></p>
            <p><code id="empty" copy></code></p>
            <p><code id="own" copy aria-label="Copy the install command">npm i mnfst</code></p>
            <p><code id="baked" copy data-code-processed="yes" role="button" tabindex="0" aria-label="Click to copy">x-data</code></p>
            <pre x-code="plaintext" copy id="block"><code>a</code></pre>`

        new Function(SRC)()
        await settle()

        for (const id of ['plain', 'hl', 'baked']) {
            const el = document.getElementById(id)
            expect(el.getAttribute('role')).toBe('button')
            expect(label(id)).toContain(el.textContent.trim())
            expect(label(id)).toMatch(/^Copy /)
        }
        expect(label('hl')).toBe('Copy <del></del>')
        expect(label('empty')).toBe('Copy to clipboard')
        expect(label('own')).toBe('Copy the install command')
        expect(document.querySelector('#block > button.copy').getAttribute('aria-label')).toBe('Copy code to clipboard')
    })

    it('marks generated labels and keeps them in step with the text, without focus', async () => {
        document.body.innerHTML = '<p><code id="live" copy>one</code></p>'
        new Function(SRC)()
        await settle()
        const el = document.getElementById('live')
        expect(el.hasAttribute('data-copy-label')).toBe(true)
        el.textContent = 'two'
        await settle()
        expect(label('live')).toBe('Copy two')
    })

    it('names x-text code filled after setup', async () => {
        document.body.innerHTML = '<p><code id="xt" copy x-text="cmd"></code></p>'
        new Function(SRC)()
        await settle()
        expect(label('xt')).toBe('Copy to clipboard')
        document.getElementById('xt').textContent = 'npm i mnfst'
        await settle()
        expect(label('xt')).toBe('Copy npm i mnfst')
    })

    it('recomputes a baked generated label, leaves a baked authored one', async () => {
        document.body.innerHTML = `
            <p><code id="gen" copy data-code-processed="yes" role="button" tabindex="0" aria-label="Copy one" data-copy-label>one</code></p>
            <p><code id="auth" copy data-code-processed="yes" role="button" tabindex="0" aria-label="Copy one">one</code></p>`
        new Function(SRC)()
        await settle()
        document.getElementById('gen').textContent = 'two'
        document.getElementById('auth').textContent = 'two'
        await settle()
        expect(label('gen')).toBe('Copy two')
        expect(label('auth')).toBe('Copy one')
        expect(document.getElementById('auth').hasAttribute('data-copy-label')).toBe(false)
    })

    it('collapses whitespace in the generated label', async () => {
        document.body.innerHTML = '<p><code id="ml" copy>  a\n     b\t c  </code></p>'
        new Function(SRC)()
        await settle()
        expect(label('ml')).toBe('Copy a b c')
    })

    it('does not loop on its own write or fight the highlighter', async () => {
        document.body.innerHTML = '<p><code id="hl2" x-code="html" copy>&lt;b&gt;x&lt;/b&gt;</code></p>'
        new Function(SRC)()
        await settle()
        const el = document.getElementById('hl2')
        expect(label('hl2')).toBe('Copy <b>x</b>')
        let writes = 0
        const set = el.setAttribute.bind(el)
        el.setAttribute = (k, v) => { if (k === 'aria-label') writes++; return set(k, v) }
        el.innerHTML = '<span class="hljs-tag">&lt;b&gt;x&lt;/b&gt;</span>'
        await settle()
        expect(writes).toBe(0)
        el.textContent = 'y'
        await settle()
        expect(writes).toBe(1)
        expect(label('hl2')).toBe('Copy y')
    })

    it('a label bound after setup wins, then text changes', async () => {
        document.body.innerHTML = '<p><code id="b" copy></code></p>'
        new Function(SRC)()
        await settle()
        const el = document.getElementById('b')
        el.setAttribute('aria-label', 'Install command')
        el.textContent = 'npm i mnfst'
        await settle()
        expect(label('b')).toBe('Install command')
        expect(el.hasAttribute('data-copy-label')).toBe(false)
        el.textContent = 'npm i mnfst@next'
        await settle()
        expect(label('b')).toBe('Install command')
    })

    it('a label set by script after setup wins and drops the marker, with no text change', async () => {
        document.body.innerHTML = '<p><code id="s" copy>npm i</code></p>'
        new Function(SRC)()
        await settle()
        const el = document.getElementById('s')
        el.setAttribute('aria-label', 'Install')
        await settle()
        expect(label('s')).toBe('Install')
        expect(el.hasAttribute('data-copy-label')).toBe(false)
        el.textContent = 'npm i x'
        await settle()
        expect(label('s')).toBe('Install')
    })

    it('a label the author removes stays removed: the name falls back to the visible text', async () => {
        document.body.innerHTML = '<p><code id="r" copy>npm i</code></p>'
        new Function(SRC)()
        await settle()
        const el = document.getElementById('r')
        el.removeAttribute('aria-label')
        await settle()
        el.textContent = 'npm i x'
        await settle()
        expect(el.hasAttribute('aria-label')).toBe(false)
        expect(el.hasAttribute('data-copy-label')).toBe(false)
    })

    it('a baked marker beside an authored value is dropped on adoption', async () => {
        document.body.innerHTML = `
            <p><code id="bm" copy data-code-processed="yes" role="button" tabindex="0" aria-label="Install command" data-copy-label>npm i mnfst</code></p>
            <p><code id="be" copy data-code-processed="yes" role="button" tabindex="0" aria-label="Copy to clipboard" data-copy-label></code></p>`
        new Function(SRC)()
        await settle()
        const el = document.getElementById('bm')
        expect(el.hasAttribute('data-copy-label')).toBe(false)
        el.textContent = 'npm i x'
        await settle()
        expect(label('bm')).toBe('Install command')
        const empty = document.getElementById('be')
        expect(empty.hasAttribute('data-copy-label')).toBe(true)
        empty.textContent = 'y'
        await settle()
        expect(label('be')).toBe('Copy y')
    })
})
