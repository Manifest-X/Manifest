/*  Manifest Code
/*  By Andrew Matlock under MIT license
/*  https://manifestx.dev
*/

// ─── Library loaders ─────────────────────────────────────────────────────────

// Lean mode: core + one language module per explicit language (via esm.run
// ESM). Full mode: the whole bundle, used once any block wants auto-detect.
// Decided on first call; a later auto-detect block flips to full mode
// (harmless — the full bundle overwrites the single hljs global).


(function () {

// mnfst:vendor:start — synced by the build from scripts/snippets/manifest.vendor.js; edit there
// Pinned third-party files (npm paths in src/scripts/vendor.lock.json), loaded with their hash.
// Through the loader when present: CDN fallback, and its integrity map when checks are on.
if (!window.ManifestVendor) {
    const CDN = 'https://cdn.jsdelivr.net/npm/';
    window.ManifestVendor = {
        get checked() { return !!(window.Manifest && window.Manifest.integrity); },
        script(path, hash) {
            const M = window.Manifest;
            if (M && M.loadVendor) return M.loadVendor(path, hash);
            return new Promise((resolve, reject) => {
                const src = CDN + path;
                const found = document.querySelector(`script[src="${src}"]`);
                if (found && found.dataset.vendorLoaded) return resolve();
                const s = found || document.createElement('script');
                s.addEventListener('load', () => { s.dataset.vendorLoaded = '1'; resolve(); });
                s.addEventListener('error', () => reject(new Error(`Failed to load ${src}`)));
                if (found) {
                    // A tag that already ran never fires load again: settle once its fetch is done, or after 4s
                    // (callers check the library's global either way)
                    const done = () => { try { return performance.getEntriesByName(src).length > 0; } catch (_) { return false; } };
                    const poll = setInterval(() => { if (done()) { clearInterval(poll); resolve(); } }, 50);
                    setTimeout(() => { clearInterval(poll); resolve(); }, 4000);
                    return;
                }
                if (hash) { s.integrity = hash; s.crossOrigin = 'anonymous'; }
                s.src = src;
                document.head.appendChild(s);
            });
        },
        fetch(path, hash) {
            const M = window.Manifest;
            if (M && M.fetchVendor) return M.fetchVendor(path, hash);
            return fetch(CDN + path, hash ? { integrity: hash, mode: 'cors', credentials: 'omit' } : undefined)
                .then(r => { if (!r.ok) throw new Error(`Failed to load ${CDN + path}`); return r; });
        }
    };
}
// mnfst:vendor:end

const HLJS_FULL = '@highlightjs/cdn-assets@11.11.1/highlight.min.js';
// With integrity checks on, languages load as verified classic scripts instead of esm.run modules
const HLJS_LANG_FILE = (lang) => `@highlightjs/cdn-assets@11.11.1/languages/${lang}.min.js`;
// esm.run resolves extension-less specifiers; ".js" triggers a deprecation warning.
const HLJS_CORE_URL = 'https://esm.run/highlight.js@11.11.1/lib/core';
const HLJS_LANG_BASE = 'https://esm.run/highlight.js@11.11.1/lib/languages/';

let hljsCorePromise = null;
let hljsFullPromise = null;
// Grammar loads per hljs instance (lean core, then possibly the full bundle); names that failed stay failed
const langLoadPromises = new WeakMap();
const failedLangs = new Set();
// Set once we've committed to the full bundle; never resets.
let usingFullBundle = false;

// The lean core we imported; any other window.hljs is the full bundle or the host's own
let hljsLean = null;

function hljsIsForeign() {
    return typeof window.hljs?.registerLanguage === 'function' && window.hljs !== hljsLean;
}

async function loadHighlightFull() {
    if (hljsFullPromise) return hljsFullPromise;
    hljsFullPromise = window.ManifestVendor.script(HLJS_FULL, 'sha384-RH2xi4eIQ/gjtbs9fUXM68sLSi99C7ZWBRX1vDrVv6GQXRibxXLbwO2NGZB74MbU').then(() => {
        if (typeof hljs === 'undefined') throw new Error('hljs undefined after full load');
        return hljs;
    }).catch((err) => { hljsFullPromise = null; throw err; });
    return hljsFullPromise;
}

async function loadHighlightCore() {
    // Never replace the full bundle (or a host instance) with the lean core
    if (hljsIsForeign()) return window.hljs;
    if (window.ManifestVendor.checked) return loadHighlightFull();
    if (hljsCorePromise) return hljsCorePromise;
    hljsCorePromise = import(HLJS_CORE_URL).then(mod => {
        // esm.run's CJS→ESM shim exposes hljs as the default export; mirror
        // onto window for call sites that read `hljs` as a global.
        const hl = mod.default;
        if (!hl) throw new Error('hljs undefined after core ESM import');
        // The full bundle's <script> may have raced our ESM fetch
        if (hljsIsForeign()) return window.hljs;
        hljsLean = hl;
        window.hljs = hl;
        return hl;
    });
    return hljsCorePromise;
}

async function registerLanguage(lang) {
    const resolved = canonicalLang(lang);
    if (!resolved || resolved === 'auto') return;
    // Plain-text "languages" have no grammar module — never fetch one.
    if (PLAINTEXT_LANGS.has(resolved)) return;
    for (const dep of Object.hasOwn(LANGUAGE_DEPS, resolved) ? LANGUAGE_DEPS[resolved] : []) await registerLanguage(dep);
    const core = await loadHighlightCore();
    if (core.listLanguages().includes(resolved)) return;
    if (failedLangs.has(resolved)) { usingFullBundle = true; return; }
    if (!langLoadPromises.has(core)) langLoadPromises.set(core, new Map());
    const loads = langLoadPromises.get(core);
    if (loads.has(resolved)) return loads.get(resolved);
    // Grammar names only: anything else would resolve outside the languages folder
    const p = (!/^[a-z0-9-]+$/.test(resolved) ? Promise.reject(new Error('unknown language'))
        : window.ManifestVendor.checked
            ? window.ManifestVendor.script(HLJS_LANG_FILE(resolved))
            : import(`${HLJS_LANG_BASE}${resolved}`).then(mod => { core.registerLanguage(resolved, mod.default); }))
        .catch(() => {
            // Module load failed — fall back to the full bundle (auto-detect).
            usingFullBundle = true;
            failedLangs.add(resolved);
            loads.delete(resolved);
        });
    loads.set(resolved, p);
    return p;
}

// Public entry point. Returns hljs ready to highlight `requestedLang` (or to
// auto-detect in full mode).
async function loadHighlightJS(requestedLang = null) {
    requestedLang = canonicalLang(requestedLang) || null;
    // Integrity checks on, or already in full mode: the bundle, plus a grammar for a language outside it
    if (window.ManifestVendor.checked || usingFullBundle || hljsFullPromise) {
        const hl = await loadHighlightFull();
        if (requestedLang && requestedLang !== 'auto' && !PLAINTEXT_LANGS.has(requestedLang)) await registerLanguage(requestedLang);
        return hl;
    }
    // Plain-text needs an hljs instance but must not escalate or fetch a module.
    if (PLAINTEXT_LANGS.has(requestedLang)) return loadHighlightCore();
    // Per-block auto-detect → escalate.
    if (!requestedLang || requestedLang === 'auto') {
        usingFullBundle = true;
        return loadHighlightFull();
    }
    // Lean path: core + just this language.
    const core = await loadHighlightCore();
    await registerLanguage(requestedLang);
    return core;
}

let codeJarPromise = null;
async function loadCodeJar() {
    if (typeof window.CodeJar === 'function') return window.CodeJar;
    if (codeJarPromise) return codeJarPromise;
    // codejar@4.3.0 is ESM-only; with integrity checks on, the verified source is imported from a blob URL
    const CODEJAR = 'codejar@4.3.0/dist/codejar.js';
    codeJarPromise = (window.ManifestVendor.checked
        ? window.ManifestVendor.fetch(CODEJAR).then(r => r.text()).then(src => {
            const url = URL.createObjectURL(new Blob([src], { type: 'text/javascript' }));
            return import(url).finally(() => URL.revokeObjectURL(url));
        })
        : import(`https://cdn.jsdelivr.net/npm/${CODEJAR}`))
        .then(mod => {
            window.CodeJar = mod.CodeJar;
            return mod.CodeJar;
        })
        .catch(err => {
            codeJarPromise = null;
            throw err;
        });
    return codeJarPromise;
}

// Ignore code classes/elements in the utilities scanner so it doesn't fight hljs (Utilities may run after this file)
function ignoreInUtilities() {
    const u = window.ManifestUtilities;
    if (!u) return false;
    u.addIgnoredClassPattern(/^hljs/);
    u.addIgnoredClassPattern(/^language-/);
    u.addIgnoredClassPattern(/^copy$/);
    u.addIgnoredClassPattern(/^copied$/);
    u.addIgnoredClassPattern(/^lines$/);
    u.addIgnoredClassPattern(/^selected$/);
    u.addIgnoredClassPattern(/^expand$/);
    u.addIgnoredElementSelector('pre');
    u.addIgnoredElementSelector('code');
    return true;
}
if (!ignoreInUtilities()) document.addEventListener('alpine:init', ignoreInUtilities, { once: true });

// ─── Language resolution ─────────────────────────────────────────────────────

// Fence names without their own grammar file → the file that has the grammar.
// Targets must exist in vendor.lock.json; a missing file escalates to the full bundle.
const LANGUAGE_ALIASES = {
    js: 'javascript', mjs: 'javascript', cjs: 'javascript', jsx: 'javascript',
    ts: 'typescript', tsx: 'typescript', py: 'python', rb: 'ruby',
    rs: 'rust', kt: 'kotlin', cs: 'csharp', golang: 'go',
    sh: 'bash', zsh: 'bash', console: 'shell', shellsession: 'shell',
    env: 'bash', dotenv: 'bash', ps1: 'powershell',
    yml: 'yaml', toml: 'ini', conf: 'ini', jsonc: 'json', json5: 'json',
    html: 'xml', htm: 'xml', xhtml: 'xml', svg: 'xml', vue: 'xml', svelte: 'xml', astro: 'xml',
    md: 'markdown', mdx: 'markdown', docker: 'dockerfile', patch: 'diff'
};

// Grammars that embed another (shell sessions highlight their commands as bash; HTML its <script> and <style>)
const LANGUAGE_DEPS = { shell: ['bash'], xml: ['javascript', 'css'] };

// "Render as plain text" languages — no module fetch, no auto-detect.
const PLAINTEXT_LANGS = new Set(['txt', 'text', 'plain', 'plaintext', 'none', 'nohighlight', 'csv', 'tsv', 'gitignore']);

// Fence names are case-insensitive (ENV, Vue, CSV)
function canonicalLang(name) {
    const key = String(name || '').trim().toLowerCase();
    return Object.hasOwn(LANGUAGE_ALIASES, key) ? LANGUAGE_ALIASES[key] : key;
}

function resolveLanguage(hljs, langAttr) {
    const lang = canonicalLang(langAttr);
    if (!lang || lang === 'auto') return null;
    return hljs.listLanguages().includes(lang) ? lang : null;
}

// ─── Content prep helpers ────────────────────────────────────────────────────

// Drop leading/trailing blank lines (throw off line numbering and collapse).
function trimWrappingNewlines(text) {
    return text.replace(/^(?:[ \t]*\n)+/, '').replace(/(?:\n[ \t]*)+$/, '');
}

// Remove the smallest common leading-whitespace block from every non-empty line.
function dedent(text) {
    const lines = text.split('\n');
    let minIndent = Infinity;
    for (const line of lines) {
        if (line.trim() === '') continue;
        const indent = line.length - line.trimStart().length;
        if (indent < minIndent) minIndent = indent;
    }
    if (minIndent === Infinity || minIndent === 0) return text;
    return lines.map(l => l.length >= minIndent ? l.slice(minIndent) : l).join('\n');
}

// Convert the raw textContent / innerHTML pulled from a host element into the
// canonical source string we feed to hljs and CodeJar.
function prepSource(raw) {
    return dedent(trimWrappingNewlines(raw));
}

// Resolve an element's source, honouring `from="#id"` (reads the referenced
// element's innerHTML) before the host's own content.
//
// HTML is the special case: authors write literal markup, so the browser parses
// it into real DOM nodes — textContent would lose the tags. innerHTML serialises
// back to source and a textarea decodes entities. Non-HTML keeps textContent
// (innerHTML would wrongly re-encode any entities the author did write).
function resolveSource(el) {
    const fromRef = el.getAttribute('from');
    if (fromRef) {
        const target = document.querySelector(fromRef);
        if (target) return prepSource(target.innerHTML);
    }
    const lang = (el.getAttribute('x-code') || el.getAttribute('language') || '').toLowerCase();
    // Markdown emits <pre x-code><code>source</code></pre>. The <code> body is
    // text-only, so textContent returns the exact author source (preserving
    // valueless attributes and formatting an innerHTML round-trip would normalise).
    const childCode = el.querySelector(':scope > code');
    if (childCode) {
        return prepSource(childCode.textContent);
    }
    // Raw HTML written directly in an .html file: read innerHTML and decode
    // entities. Valueless attributes pick up the browser's `=""` normalisation
    // here — unavoidable once parsed into DOM nodes.
    if (HTML_LIKE_LANGS.has(lang)) {
        const decoder = document.createElement('textarea');
        decoder.innerHTML = el.innerHTML;
        return prepSource(decoder.value);
    }
    return prepSource(el.textContent);
}

// All map to "xml" internally; kept in one set so source-reading behaves the
// same regardless of spelling.
const HTML_LIKE_LANGS = new Set(['html', 'htm', 'xml', 'svg', 'xhtml', 'rss', 'atom', 'vue', 'svelte', 'astro']);

// ─── Highlighting ────────────────────────────────────────────────────────────

// Highlight a <code> element. Returns the language hljs used (or null).
function highlightInto(codeEl, source, hljs, requestedLang) {
    // Explicit plain text: keep the code-block chrome, no token colours.
    if (PLAINTEXT_LANGS.has(canonicalLang(requestedLang))) {
        codeEl.textContent = source;
        codeEl.className = 'hljs language-plaintext';
        codeEl.dataset.highlighted = 'yes';
        return 'plaintext';
    }
    const lang = resolveLanguage(hljs, requestedLang);
    if (lang) {
        const result = hljs.highlight(source, { language: lang, ignoreIllegals: true });
        codeEl.innerHTML = result.value;
        codeEl.className = `hljs language-${lang}`;
        codeEl.dataset.highlighted = 'yes';
        return lang;
    }
    // Auto-detect. Skip HTML-looking content — hljs logs a noisy warning for
    // < and > in close proximity.
    codeEl.textContent = source;
    if (!/^[^<]*<\w[^>]*>[^<]*<\/\w/.test(source)) {
        try {
            hljs.highlightElement(codeEl);
            const detected = (codeEl.className.match(/language-([\w-]+)/) || [])[1] || null;
            return detected;
        } catch (e) { /* swallow; leave content as plain text */ }
    }
    return null;
}

// ─── Inline (<code x-code>, <span x-code>, etc.) ─────────────────────────────

async function setupInline(el, hljs) {
    const source = resolveSource(el);
    const requested = el.getAttribute('x-code') || el.getAttribute('language');
    highlightInto(el, source, hljs, requested);
    if (el.hasAttribute('copy')) setupInlineCopy(el);
}

function setupInlineCopy(el) {
    if (el._copyBound) return;   // idempotent: fresh setup and the prerender re-bind share it
    el._copyBound = true;
    if (!el.hasAttribute('role')) el.setAttribute('role', 'button');
    if (!el.hasAttribute('tabindex')) el.setAttribute('tabindex', '0');
    // Name contains the visible text; data-copy-label marks it generated, 'Click to copy' is the older builds' label
    const generated = () => { const text = el.textContent.replace(/\s+/g, ' ').trim(); return text ? `Copy ${text}` : 'Copy to clipboard'; };
    const label = el.getAttribute('aria-label');
    const ours = label === null || label === 'Click to copy' || (el.hasAttribute('data-copy-label') && label === generated());
    if (!ours) el.removeAttribute('data-copy-label');
    else {
        let written = null, observer = null;
        // Any label not written here is the author's: hand off
        const name = () => {
            const current = el.getAttribute('aria-label');
            if (written !== null && current !== written) {
                el.removeAttribute('data-copy-label');
                if (observer) observer.disconnect();
                return;
            }
            const next = generated();
            if (current !== next) el.setAttribute('aria-label', next);
            written = next;
        };
        el.setAttribute('data-copy-label', '');
        name();
        if (typeof MutationObserver !== 'undefined') {
            observer = new MutationObserver(name);
            observer.observe(el, { childList: true, characterData: true, subtree: true, attributes: true, attributeFilter: ['aria-label'] });
        }
    }
    const fire = async (ev) => {
        if (ev.type === 'keydown' && ev.key !== 'Enter' && ev.key !== ' ') return;
        if (ev.type === 'keydown') ev.preventDefault();
        try {
            await navigator.clipboard.writeText(el.textContent);
            el.classList.add('copied');
            setTimeout(() => el.classList.remove('copied'), 1500);
            // Progressive enhancement: flash a copied-icon tooltip when the
            // tooltip plugin is present and no x-tooltip is already bound.
            if (window.ManifestTooltips && typeof window.ManifestTooltips.showTransient === 'function'
                && !el.hasAttribute('x-tooltip')) {
                window.ManifestTooltips.showTransient(
                    el,
                    '<span class="code-copied-icon" aria-hidden="true"></span>',
                    1500,
                    ['top', 'end']
                );
            }
        } catch { /* clipboard rejected (browser permissions) — fail silently */ }
    };
    el.addEventListener('click', fire);
    el.addEventListener('keydown', fire);
}

// ─── Block (<pre x-code>) ────────────────────────────────────────────────────

async function setupBlock(pre, hljs) {
    // Build-once guard — re-entry would read the .lines gutter digits back as source.
    if (pre.dataset.codeBlockBuilt === 'yes') return;
    pre.dataset.codeBlockBuilt = 'yes';

    const source = resolveSource(pre);
    const requested = pre.getAttribute('x-code') || pre.getAttribute('language');

    pre.innerHTML = '';

    // ARIA: region + label when titled
    const title = pre.getAttribute('name') || pre.getAttribute('title');
    if (title && !pre.hasAttribute('aria-label')) pre.setAttribute('aria-label', title);
    if (!pre.hasAttribute('role')) pre.setAttribute('role', 'region');

    // Title bar — skipped for a group panel (the tab strip already shows [name]).
    const inGroup = !!pre.parentElement?.hasAttribute('x-code-group');
    if (title && !inGroup) {
        const header = document.createElement('header');
        const titleEl = document.createElement('div');
        titleEl.textContent = title;
        header.appendChild(titleEl);
        pre.appendChild(header);
    }

    // Line numbers
    if (pre.hasAttribute('lines')) {
        const lines = document.createElement('div');
        lines.className = 'lines';
        lines.setAttribute('aria-hidden', 'true');
        const count = source.split('\n').length;
        for (let i = 1; i <= count; i++) {
            const span = document.createElement('span');
            span.textContent = String(i);
            lines.appendChild(span);
        }
        pre.appendChild(lines);
    }

    // Code element (the highlight target)
    const code = document.createElement('code');
    const actualLang = highlightInto(code, source, hljs, requested);
    pre.appendChild(code);

    // Copy button (floating, top-end). Suppressed inside a group — the group
    // owns a single wrapper-level copy button targeting the active panel.
    if (pre.hasAttribute('copy') && !inGroup) setupBlockCopy(pre, code);

    // Collapse
    if (pre.hasAttribute('collapse')) setupCollapse(pre, code);

    // Editor (lazy CodeJar)
    if (pre.hasAttribute('edit')) {
        const lang = actualLang || resolveLanguage(hljs, requested);
        setupEditor(pre, code, lang, hljs);
    }

    pre._blockBound = true;   // built this session — the prerender re-bind skips it
}

// Re-attach behavior to a block adopted from prerendered output: its copy,
// expand and editor markup is baked, but listeners cannot survive
// serialization. Idempotent via _blockBound (set by a fresh setupBlock too).
function rebindBlock(pre) {
    if (pre._blockBound) return;
    pre._blockBound = true;
    const code = pre.querySelector(':scope > code');
    if (!code) return;
    const copyBtn = pre.querySelector(':scope > button.copy');
    if (copyBtn) setupBlockCopy(pre, code, copyBtn);
    const expandBtn = pre.querySelector(':scope > button.expand');
    if (expandBtn) {
        const collapseAt = parseInt(pre.style.getPropertyValue('--collapse-lines'), 10) || 20;
        const hiddenCount = Math.max(1, code.textContent.split('\n').length - collapseAt);
        wireExpandButton(pre, expandBtn, hiddenCount);
    }
    if (pre.hasAttribute('edit')) {
        const m = (code.className || '').match(/language-([\w-]+)/);
        const lang = (m && m[1]) || pre.getAttribute('x-code') || pre.getAttribute('language') || '';
        loadHighlightJS(lang).then(hljs => setupEditor(pre, code, resolveLanguage(hljs, lang), hljs)).catch(() => { });
    }
}

function setupBlockCopy(pre, code, existingBtn) {
    const btn = existingBtn || document.createElement('button');
    btn.className = 'copy';
    btn.type = 'button';
    btn.setAttribute('aria-label', 'Copy code to clipboard');
    btn.addEventListener('click', async () => {
        try {
            await navigator.clipboard.writeText(code.textContent);
            btn.classList.add('copied');
            setTimeout(() => btn.classList.remove('copied'), 1500);
        } catch { /* clipboard rejected (browser permissions) — fail silently */ }
    });
    if (!existingBtn) pre.appendChild(btn);
}

function setupCollapse(pre, code) {
    const value = pre.getAttribute('collapse');
    const threshold = parseInt(value, 10);
    const collapseAt = Number.isFinite(threshold) && threshold > 0 ? threshold : 20;
    const lineCount = code.textContent.split('\n').length;
    if (lineCount <= collapseAt) return;

    // Expose the threshold to CSS for the max-height (line-height is 1.5).
    pre.style.setProperty('--collapse-lines', String(collapseAt));
    pre.setAttribute('data-collapsed', '');

    const btn = document.createElement('button');
    btn.className = 'expand';
    btn.type = 'button';
    btn.setAttribute('aria-expanded', 'false');
    wireExpandButton(pre, btn, lineCount - collapseAt);
    pre.appendChild(btn);
}

// Visual label is locale-safe ("+N" / "−"); screen readers get an explicit
// English aria-label. Shared by the build path and the prerender re-bind.
function wireExpandButton(pre, btn, hiddenCount) {
    const updateLabel = () => {
        const collapsed = pre.hasAttribute('data-collapsed');
        btn.setAttribute('aria-expanded', collapsed ? 'false' : 'true');
        btn.textContent = collapsed ? `+${hiddenCount}` : '−';
        btn.setAttribute('aria-label', collapsed
            ? `Show ${hiddenCount} more line${hiddenCount === 1 ? '' : 's'}`
            : 'Show less');
    };
    btn.addEventListener('click', () => {
        if (pre.hasAttribute('data-collapsed')) pre.removeAttribute('data-collapsed');
        else pre.setAttribute('data-collapsed', '');
        updateLabel();
    });
    updateLabel();
}

async function setupEditor(pre, code, lang, hljs) {
    try {
        const CodeJar = await loadCodeJar();
        code.setAttribute('contenteditable', 'plaintext-only');
        // Older Safari lacks plaintext-only — fall back to "true".
        if (code.getAttribute('contenteditable') !== 'plaintext-only' && code.contentEditable !== 'plaintext-only') {
            code.setAttribute('contenteditable', 'true');
        }
        code.setAttribute('spellcheck', 'false');
        if (!pre.hasAttribute('aria-label')) {
            pre.setAttribute('aria-label', lang ? `${lang} editor` : 'Code editor');
        }

        const editor = CodeJar(code, (el) => {
            if (!lang) { /* no language: leave textContent as-is */ return; }
            const text = el.textContent;
            const result = hljs.highlight(text, { language: lang, ignoreIllegals: true });
            el.innerHTML = result.value;
        }, {
            tab: '  ',
            indentOn: /[{[(]\s*$|<[a-zA-Z][^<>]*(?<!\/)>$/,
            addClosing: true
        });
        // CodeJar applies pre-wrap; our blocks are no-wrap (parent scrolls).
        code.style.whiteSpace = 'pre';
        // Expose the editor instance on the host for consumers (e.g. hero editor).
        pre._codeJar = editor;
        pre.dispatchEvent(new CustomEvent('code:editor-ready', { detail: { editor } }));
    } catch { /* CodeJar load / mount failed — fail silently */ }
}

// ─── Dispatch ────────────────────────────────────────────────────────────────

// Process one host element. Routes to inline vs block based on tag.
async function processCodeElement(el) {
    if (el.dataset.codeProcessed === 'yes') return;
    // Group-owned panels are handled wholesale by setupCodeGroup — skip here.
    if (el.parentElement && el.parentElement.hasAttribute('x-code-group')) return;
    el.dataset.codeProcessed = 'yes';

    try {
        const requestedLang = el.getAttribute('x-code') || el.getAttribute('language');
        const hljs = await loadHighlightJS(requestedLang);
        const tag = el.tagName;
        const inPre = tag === 'CODE' && el.parentElement && el.parentElement.tagName === 'PRE';

        if (tag === 'PRE') {
            await setupBlock(el, hljs);
        } else if (tag === 'CODE' && !inPre) {
            await setupInline(el, hljs);
        } else if (inPre) {
            // <pre><code x-code="…"> — bubble up to the <pre> as the block host
            const pre = el.parentElement;
            // Migrate x-code attribute up to pre so the structure is uniform
            if (!pre.hasAttribute('x-code')) {
                pre.setAttribute('x-code', el.getAttribute('x-code') || '');
            }
            await setupBlock(pre, hljs);
        } else {
            // Arbitrary element (div, span, etc.) — treat as inline
            await setupInline(el, hljs);
        }
    } catch { /* highlight / setup failure — leave the block as plain text */ }
}

// ─── Code groups (tab strip across [name] siblings) ──────────────────────────

// A <pre|div x-code-group> wrapper coordinates tabs across its [name] children.
// Each code panel is a full <pre x-code> block run through setupBlock. Feature
// attrs (lines/edit/collapse) inherit from wrapper to children that don't set
// them; children that do win. `copy` is NOT inherited — a single wrapper-level
// copy button targets the active panel instead.
const GROUP_INHERITABLE_ATTRS = ['lines', 'edit', 'collapse'];

async function setupCodeGroup(group) {
    if (group.dataset.groupProcessed === 'yes') return;

    // Panels are children with [name]; children without are ambient (always
    // visible). No names → borderless wrapper around its kids, no tabs.
    const sourcePanels = Array.from(group.children).filter(c => c.hasAttribute('name'));
    const ambientChildren = Array.from(group.children).filter(c => !c.hasAttribute('name'));
    if (sourcePanels.length === 0 && ambientChildren.length === 0) return;
    // Claim synchronously so re-entrant callers (directive + observer) bail out.
    group.dataset.groupProcessed = 'yes';

    // Inherit feature attributes to child <pre x-code> that don't set them.
    // Run BEFORE setupBlock so inherited attrs drive its setup.
    const allCodeChildren = [...sourcePanels, ...ambientChildren].filter(c => c.tagName === 'PRE');
    for (const panel of allCodeChildren) {
        for (const attr of GROUP_INHERITABLE_ATTRS) {
            if (group.hasAttribute(attr) && !panel.hasAttribute(attr)) {
                panel.setAttribute(attr, group.getAttribute(attr));
            }
        }
    }

    // Ordered unique tab names. Panels may share a name (frame + code co-visible).
    const tabNames = [];
    for (const p of sourcePanels) {
        const n = p.getAttribute('name');
        if (!tabNames.includes(n)) tabNames.push(n);
    }
    const active = tabNames[0];
    const slugify = s => s.replace(/\s+/g, '-').toLowerCase();

    // Preload hljs + every language across the group so each setupBlock can
    // highlight synchronously.
    const codeLangs = allCodeChildren
        .filter(p => p.hasAttribute('x-code'))
        .map(p => p.getAttribute('x-code'))
        .filter(Boolean);
    let hljs = null;
    if (codeLangs.length > 0) {
        hljs = await loadHighlightJS(codeLangs[0]);
        for (const l of codeLangs.slice(1)) await registerLanguage(l);
    }

    // Normalize wrapper to <pre> for CSS uniformity. When converting from
    // <div>, transplant children so their Alpine-wired identity stays valid.
    let pre;
    if (group.tagName === 'PRE') {
        pre = group;
    } else {
        pre = document.createElement('pre');
        for (const a of group.attributes) pre.setAttribute(a.name, a.value);
        while (group.firstChild) pre.appendChild(group.firstChild);
        group.replaceWith(pre);
    }
    pre.dataset.groupProcessed = 'yes';
    if (!pre.hasAttribute('role')) pre.setAttribute('role', 'region');

    // Run each code child through setupBlock for full feature treatment.
    // Frames stay as-is; setupBlock suppresses the per-panel title bar in a group.
    for (const panel of allCodeChildren) {
        if (panel.hasAttribute('x-code')) {
            await setupBlock(panel, hljs);
            panel.dataset.codeProcessed = 'yes';
        }
    }

    // Header: tab strip for multiple named panels, plain title bar for one,
    // none when nothing is named.
    const isSingleTab = tabNames.length === 1;
    const isHeaderless = tabNames.length === 0;
    let header = null;
    let tablist = null;
    let tabButtons = [];
    if (!isHeaderless) header = document.createElement('header');
    if (isSingleTab) {
        const titleEl = document.createElement('div');
        titleEl.textContent = active;
        header.appendChild(titleEl);
        if (!pre.hasAttribute('aria-label')) pre.setAttribute('aria-label', active);
    } else if (!isHeaderless) {
        // role=tablist on an inner <div> so it can overflow-x scroll on its own.
        // `unstyle` opts out of manifest.form.css's generic tab styling.
        tablist = document.createElement('div');
        tablist.className = 'unstyle';
        tablist.setAttribute('role', 'tablist');
        tablist.setAttribute('aria-label', 'Code examples');
        header.appendChild(tablist);

        tabButtons = tabNames.map((name, i) => {
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.setAttribute('role', 'tab');
            btn.id = `${slugify(name)}-tab-${i}`;
            btn.textContent = name;
            btn.setAttribute('aria-selected', name === active ? 'true' : 'false');
            btn.tabIndex = name === active ? 0 : -1;
            tablist.appendChild(btn);
            return btn;
        });
    }
    if (header) pre.insertBefore(header, pre.firstChild);

    // Wire ARIA / IDs. Multi-tab: role="tabpanel" + aria-labelledby its tab.
    // Single-tab keeps the region shape (no orphan tabpanel without a tablist).
    sourcePanels.forEach((panel, i) => {
        const name = panel.getAttribute('name');
        panel.id = panel.id || `${slugify(name)}-panel-${i}`;
        if (!isSingleTab) {
            const tabBtn = tabButtons[tabNames.indexOf(name)];
            panel.setAttribute('role', 'tabpanel');
            if (tabBtn && !panel.hasAttribute('aria-labelledby')) {
                panel.setAttribute('aria-labelledby', tabBtn.id);
            }
        }
    });

    // Wrapper-level copy button — created when [copy] is on the wrapper or any
    // panel. Appended as a direct child of <pre> so it can position over the
    // top-end without competing with the header's scroll region.
    const wrapperHasCopy = pre.hasAttribute('copy');
    const anyPanelCopy = [...sourcePanels, ...ambientChildren].some(p => p.hasAttribute('copy'));
    if (wrapperHasCopy || anyPanelCopy) {
        const copyBtn = document.createElement('button');
        copyBtn.className = 'copy';
        copyBtn.type = 'button';
        copyBtn.setAttribute('aria-label', 'Copy code to clipboard');
        pre.appendChild(copyBtn);
    }

    // Stamped only once the group is FULLY built (header, panels, copy). The
    // re-bind pass keys off this, never off data-group-processed, which is
    // claimed synchronously at entry — a scan landing between that claim and
    // the awaited builds above would otherwise wire (and _groupBound-poison)
    // a half-built group.
    pre.dataset.groupBuilt = 'yes';
    wireGroup(pre);
}

// Attach behavior to a built group: tab activation, keyboard nav, wrapper copy.
// Everything is derived from the built DOM, so this wires a group built this
// session AND one adopted from prerendered output (whose listeners cannot
// survive serialization). Idempotent via _groupBound.
function wireGroup(pre) {
    if (pre._groupBound) return;
    pre._groupBound = true;

    const sourcePanels = Array.from(pre.children).filter(c => c.hasAttribute('name'));
    const ambientCode = Array.from(pre.children).filter(c =>
        !c.hasAttribute('name') && c.tagName === 'PRE' && c.hasAttribute('x-code'));
    const tabButtons = Array.from(pre.querySelectorAll(':scope > header [role="tab"]'));
    const copyBtn = pre.querySelector(':scope > button.copy');
    const wrapperHasCopy = pre.hasAttribute('copy');
    const isHeaderless = !pre.querySelector(':scope > header');

    let activeName = (tabButtons.find(b => b.getAttribute('aria-selected') === 'true')
        || tabButtons[0] || {}).textContent
        || (sourcePanels[0] && sourcePanels[0].getAttribute('name'))
        || null;

    // Visibility toggle via style.display (pre's display:flex outweighs the UA
    // [hidden] rule). Also flips per-tab copy-button visibility when [copy] is
    // per-panel rather than on the wrapper.
    function activate(name) {
        activeName = name;
        tabButtons.forEach(btn => {
            const isActive = btn.textContent === name;
            btn.setAttribute('aria-selected', isActive ? 'true' : 'false');
            btn.tabIndex = isActive ? 0 : -1;
        });
        sourcePanels.forEach(panel => {
            panel.style.display = panel.getAttribute('name') === name ? '' : 'none';
        });
        if (copyBtn) {
            const activeCanCopy = wrapperHasCopy || sourcePanels
                .filter(p => p.getAttribute('name') === name)
                .some(p => p.hasAttribute('copy'));
            copyBtn.style.display = activeCanCopy ? '' : 'none';
        }
    }

    tabButtons.forEach(btn => btn.addEventListener('click', () => activate(btn.textContent)));
    tabButtons.forEach((btn, idx) => {
        btn.addEventListener('keydown', (ev) => {
            if (ev.key === 'ArrowRight' || ev.key === 'ArrowLeft') {
                ev.preventDefault();
                const next = ev.key === 'ArrowRight'
                    ? (idx + 1) % tabButtons.length
                    : (idx - 1 + tabButtons.length) % tabButtons.length;
                tabButtons[next].focus();
                tabButtons[next].click();
            } else if (ev.key === 'Home') {
                ev.preventDefault(); tabButtons[0].focus(); tabButtons[0].click();
            } else if (ev.key === 'End') {
                ev.preventDefault(); tabButtons[tabButtons.length - 1].focus(); tabButtons[tabButtons.length - 1].click();
            }
        });
    });

    if (copyBtn) {
        copyBtn.addEventListener('click', async () => {
            // Prefer the <pre x-code> panel for copy (its source, not a frame's
            // rendered text). Headerless groups pick the first ambient <pre x-code>.
            let activePanel;
            if (isHeaderless) {
                activePanel = ambientCode[0];
            } else {
                const sameName = sourcePanels.filter(p => p.getAttribute('name') === activeName);
                activePanel = sameName.find(p => p.tagName === 'PRE' && p.hasAttribute('x-code')) || sameName[0];
            }
            if (!activePanel) return;
            const code = activePanel.querySelector(':scope > code') || activePanel;
            try {
                await navigator.clipboard.writeText(code.textContent);
                copyBtn.classList.add('copied');
                setTimeout(() => copyBtn.classList.remove('copied'), 1500);
            } catch { /* clipboard rejected (browser permissions) — fail silently */ }
        });
    }

    if (!isHeaderless && activeName != null) activate(activeName);
}

// ─── Page scan + observation ─────────────────────────────────────────────────

// Promote markdown's <pre><code class="language-X"> to first-class hosts by
// setting x-code on the <pre>. Accepts a Document/Element (scans) or one <pre>.
function adoptMarkdownBlocks(root = document) {
    if (root && root.tagName === 'PRE' && !root.hasAttribute('x-code')) {
        const code = root.querySelector(':scope > code[class*="language-"]');
        if (!code) return;
        const match = code.className.match(/language-([\w-]+)/);
        root.setAttribute('x-code', match ? match[1] : '');
        if (!root.hasAttribute('name') && root.hasAttribute('title')) {
            root.setAttribute('name', root.getAttribute('title'));
        }
        return;
    }
    const candidates = root.querySelectorAll('pre:not([x-code]):not([data-code-processed]) > code[class*="language-"]');
    for (const code of candidates) {
        const pre = code.parentElement;
        if (!pre) continue;
        const match = code.className.match(/language-([\w-]+)/);
        const lang = match ? match[1] : '';
        pre.setAttribute('x-code', lang);
        if (!pre.hasAttribute('name') && pre.hasAttribute('title')) {
            pre.setAttribute('name', pre.getAttribute('title'));
        }
    }
}

// Per-element IntersectionObserver — process each block only when it nears the
// viewport. Keeps hidden SPA routes from prematurely escalating the loader to
// full mode, and defers highlight cost on long pages.
let codeIO = null;

function ensureObserver() {
    if (codeIO) return codeIO;
    codeIO = new IntersectionObserver((entries, observer) => {
        for (const entry of entries) {
            if (!entry.isIntersecting) continue;
            // During Alpine boot the IO can fire "intersecting" before the router
            // applies display:none. checkVisibility() is the source of truth;
            // if hidden, leave it observed to re-fire on a future route change.
            const t = entry.target;
            if (typeof t.checkVisibility === 'function' && !t.checkVisibility()) continue;
            observer.unobserve(t);
            handleVisible(t);
        }
    }, { rootMargin: '100px', threshold: 0 });
    return codeIO;
}

function handleVisible(el) {
    // Once one block crosses into view, eagerly process every currently-visible
    // candidate so highlighting doesn't "pop" in during scroll. Below-the-fold
    // and hidden-route candidates stay observed for later.
    const candidates = document.querySelectorAll(
        '[x-code]:not([data-code-processed]),' +
        '[x-code-group]:not([data-group-processed]),' +
        'pre:not([x-code]):not([data-code-processed]) > code[class*="language-"],' +
        // Copy-only inline codespans (`text`{copy}); skip x-code and in-pre ones.
        'code[copy]:not([x-code]):not([data-code-processed]):not(pre > code)'
    );
    // Always include the triggering element (it's already known to be visible).
    processOne(el);
    for (const c of candidates) {
        if (c === el) continue;
        const visible = typeof c.checkVisibility === 'function' ? c.checkVisibility() : true;
        if (!visible) continue;
        codeIO && codeIO.unobserve(c);
        processOne(c);
    }
}

function processOne(el) {
    if (el.hasAttribute && el.hasAttribute('x-code-group')) {
        setupCodeGroup(el);
    } else if (el.hasAttribute && el.hasAttribute('x-code')) {
        processCodeElement(el);
    } else if (el.matches && el.matches('pre > code[class*="language-"]')) {
        adoptMarkdownBlocks(el.parentElement);
        processCodeElement(el.parentElement);
    } else if (el.tagName === 'CODE' && el.hasAttribute('copy')) {
        // Copy-only inline codespan — just wire click-to-copy.
        if (el.dataset.codeProcessed !== 'yes') {
            el.dataset.codeProcessed = 'yes';
            setupInlineCopy(el);
        }
    }
}

// Prerendered pages ship groups/blocks already BUILT (data-group-processed /
// data-code-block-built baked in), which the processing pipeline rightly skips —
// but their listeners cannot survive serialization, so tabs, copy, expand and
// editors arrive dead. Re-attach behavior to that adopted markup. Cheap (no
// highlighting), so it runs eagerly rather than through the IntersectionObserver.
function rebindAdopted(root = document) {
    root.querySelectorAll('[x-code-group][data-group-built="yes"]').forEach(g => {
        wireGroup(g);
        Array.from(g.children).forEach(c => { if (c.dataset && c.dataset.codeBlockBuilt === 'yes') rebindBlock(c); });
    });
    root.querySelectorAll('pre[data-code-block-built="yes"]').forEach(rebindBlock);
    root.querySelectorAll('code[copy][data-code-processed="yes"]').forEach(el => {
        if (!(el.parentElement && el.parentElement.tagName === 'PRE')) setupInlineCopy(el);
    });
}

// Observe every unprocessed candidate in `root` (idempotent). Already-visible
// elements process immediately so markdown-injected blocks render synchronously
// instead of waiting for the next IO callback.
function observeAll(root = document) {
    rebindAdopted(root);
    const io = ensureObserver();
    const candidates = [
        ...root.querySelectorAll('[x-code]:not([data-code-processed])'),
        ...root.querySelectorAll('[x-code-group]:not([data-group-processed])'),
        ...root.querySelectorAll('pre:not([x-code]):not([data-code-processed]) > code[class*="language-"]'),
        // Copy-only inline codespans (`text`{copy}) — copy handler only.
        ...root.querySelectorAll('code[copy]:not([x-code]):not([data-code-processed]):not(pre > code)')
    ];
    for (const el of candidates) {
        io.observe(el);
        // Hidden elements stay observed to highlight when later revealed.
        if (typeof el.checkVisibility === 'function' && !el.checkVisibility()) continue;
        io.unobserve(el);
        processOne(el);
    }
}

// Re-scan after markdown injections (the markdown plugin dispatches this
// when a fenced-code render is appended to the DOM).
function onCodeBlocksConverted() {
    observeAll();
}

// ─── Initialization ──────────────────────────────────────────────────────────

let codePluginInitialized = false;

function registerAlpine() {
    if (typeof Alpine === 'undefined' || typeof Alpine.directive !== 'function') return;
    if (window.__manifestCodeDirectivesRegistered) return;
    window.__manifestCodeDirectivesRegistered = true;

    // `x-code` on any element — observe rather than process, so hidden routes
    // don't run hljs until navigated to.
    Alpine.directive('code', (el) => {
        if (el.dataset.codeProcessed === 'yes') return;
        ensureObserver().observe(el);
    });

    // `x-code-group` wrapper; tabs across [name] children.
    Alpine.directive('code-group', (el) => {
        if (el.dataset.groupProcessed === 'yes') return;
        ensureObserver().observe(el);
    });
}

async function ensureCodePluginInitialized() {
    if (codePluginInitialized) return;
    codePluginInitialized = true;

    registerAlpine();
    document.addEventListener('alpine:init', registerAlpine);

    // Markdown plugin hand-off
    document.addEventListener('manifest:code-blocks-converted', onCodeBlocksConverted);
    if (document.body) {
        document.body.addEventListener('manifest:code-blocks-converted', onCodeBlocksConverted);
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', () => observeAll());
    } else {
        observeAll();
    }

    // Re-observe after SPA route changes so newly-visible routes' blocks
    // are picked up (Alpine directives already fired on initial mount).
    window.addEventListener('manifest:route-change', () => observeAll());
}

window.ensureCodePluginInitialized = ensureCodePluginInitialized;

// Expose select internals for the markdown plugin and other consumers.
window.ManifestCode = {
    loadHighlightJS,
    loadCodeJar,
    processCodeElement,
    setupCodeGroup,
    observeAll
};

ensureCodePluginInitialized();


})();
