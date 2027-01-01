import { describe, it, expect } from 'vitest'
import * as page from '../src/scripts/manifest.render.page.mjs'

const chrome = '<nav>Docs nav</nav><div>Core Plugins Copy page Ask AI</div>'
const docPage = (body, { head = '', twin = true } = {}) => `<!doctype html><html><head><title>Edit — Manifest</title>${head}</head><body><main>${chrome}
${twin ? '<template x-if="article"><div class="prose" x-markdown="article?.doc"></div></template>' : ''}
<div class="prose" data-mnfst-md-src="/articles/edit.md" data-mnfst-prerender-clone="1">${body}</div>
<footer>Footer</footer></main></body></html>`

describe('extractRouteContentFromHtml', () => {
  it('reads the prerendered article, not its empty markdown twin or a demo <article>', () => {
    const html = docPage('<h1>Edit</h1><p>Intro text.</p><div class="frame"><article><p>Loves pasta</p></article></div><p>After the demo.</p>')
    const { bodyText } = page.extractRouteContentFromHtml(html)
    expect(bodyText).toContain('Intro text.')
    expect(bodyText).toContain('After the demo.')
    expect(bodyText).not.toContain('Copy page')
  })

  it('takes the first non-empty .prose when no markdown source is marked', () => {
    const html = `<html><body><div class="prose" x-markdown="doc"></div><div class="prose"><p>Real body</p></div></body></html>`
    expect(page.extractRouteContentFromHtml(html).bodyText).toBe('Real body')
  })

  it('keeps nested <main> and <article> demos inside the fallback region', () => {
    const main = `<html><body><main>${chrome}<p>Start</p><dialog><main>inner</main></dialog><p>End of page</p></main></body></html>`
    expect(page.extractRouteContentFromHtml(main).bodyText).toContain('End of page')
    const article = `<html><body><article><p>Start</p><article>card</article><p>Article end</p></article></body></html>`
    expect(page.extractRouteContentFromHtml(article).bodyText).toContain('Article end')
  })

  it('reads descriptions containing the other quote character', () => {
    const d = (q, v) => page.extractRouteContentFromHtml(`<html><head><meta name="description" content=${q}${v}${q}></head><body></body></html>`).description
    expect(d('"', "What's free, and what Pro adds.")).toBe("What's free, and what Pro adds.")
    expect(d("'", 'Say "hi" first')).toBe('Say "hi" first')
  })
})

describe('htmlToMarkdown', () => {
  it('keeps code blocks fenced with their language, minus block chrome', () => {
    const html = '<p>Set up like:</p><pre x-code="html" name="&lt;head&gt;"><header><div>&lt;head&gt;</div></header><code class="hljs language-xml"><span class="hljs-tag">&lt;<span>link</span> rel="manifest"&gt;</span>\n&lt;script src="a.js"&gt;&lt;/script&gt;</code><button class="copy"></button><button class="expand">+19</button></pre><p>After.</p>'
    expect(page.htmlToMarkdown(html)).toBe('Set up like:\n\n`<head>`\n\n```html\n<link rel="manifest">\n<script src="a.js"></script>\n```\n\nAfter.')
  })

  it('labels each tab of a code group and keeps them separate', () => {
    const html = '<pre x-code-group=""><header><div role="tablist"><button>All</button><button>Selective</button></div></header><pre x-code="html" name="All"><code>&lt;a&gt;</code></pre><pre x-code="html" name="Selective" style="display: none"><code>&lt;b&gt;</code></pre><button class="copy"></button></pre><p>After.</p>'
    expect(page.htmlToMarkdown(html)).toBe('**All**\n\n```html\n<a>\n```\n\n**Selective**\n\n```html\n<b>\n```\n\nAfter.')
  })

  it('writes headings, lists, links, inline code and emphasis', () => {
    const html = '<h2 id="a">Overview</h2><p>Has <code>manifest.json</code> and <a href="/docs">docs</a>, <strong>always</strong>.</p><ul><li>One</li><li>Two<ul><li>Nested</li></ul></li></ul><ol><li>First</li><li>Second</li></ol>'
    expect(page.htmlToMarkdown(html)).toBe('## Overview\n\nHas `manifest.json` and [docs](/docs), **always**.\n\n- One\n- Two\n  - Nested\n\n1. First\n2. Second')
  })

  it('writes tables, escaping pipes and keeping cell code', () => {
    const html = '<table><thead><tr><th>Method</th><th>Path</th></tr></thead><tbody><tr><td><code>GET</code></td><td>a | b</td></tr></tbody></table>'
    expect(page.htmlToMarkdown(html)).toBe('| Method | Path |\n| --- | --- |\n| `GET` | a \\| b |')
  })

  it('drops buttons, nav, scripts and empty headings', () => {
    const html = '<nav><a href="/">Home</a></nav><h2></h2><p>Body</p><button>Copy page</button><script>x()</script>'
    expect(page.htmlToMarkdown(html)).toBe('Body')
  })

  it('decodes entities once', () => {
    expect(page.htmlToMarkdown('<p>a &amp;lt; b &mdash; c&#39;s</p>')).toBe("a &lt; b — c's")
  })
})

describe('buildLlmsFiles', () => {
  const entry = (bodyMarkdown) => ({ pathSeg: 'docs/setup', url: 'https://example.com/docs/setup', title: 'Setup — Site', description: 'Get set up.', bodyText: 'flat text', bodyMarkdown })

  it('nests page Markdown under its entry and makes root links absolute', () => {
    const { llmsFull } = page.buildLlmsFiles([entry('# Setup\n\nSee [the guide](/docs/guide).\n\n## Install\n\n```sh\n# not a heading\nnpm i\n```')], { siteName: 'Site' })
    expect(llmsFull).toContain('## Setup — Site\n\nSource: https://example.com/docs/setup\n\nSee [the guide](https://example.com/docs/guide).\n\n#### Install\n\n```sh\n# not a heading\nnpm i\n```')
    expect(llmsFull).not.toContain('### Setup')
  })

  it('falls back to plain text when a page has no Markdown', () => {
    expect(page.buildLlmsFiles([entry('')], { siteName: 'Site' }).llmsFull).toContain('flat text')
  })
})
