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

    it('follows text that changes after setup', async () => {
        document.body.innerHTML = '<p><code id="live" copy>one</code></p>'
        new Function(SRC)()
        await settle()
        const el = document.getElementById('live')
        el.textContent = 'two'
        el.dispatchEvent(new Event('focus'))
        expect(label('live')).toBe('Copy two')
    })
})
