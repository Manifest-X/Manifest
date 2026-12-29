// Node/Workers wrapper — combined at build time (see build.mjs
// buildUtilitiesNodeModule) with the DOM-free subset of the browser plugin's
// subscripts (generators, variants, main, helpers, compile) so this exports
// the exact same generation logic the browser JIT runs, with no document.
//
// compileUtilities() also runs the real `tailwindcss` engine (see the
// "Tailwind engine pass" section below) — a real, lazily-imported dependency
// used only there, via Node's fs/require by default, or via the `tailwind`
// option for runtimes (e.g. Workers) that bundle the engine/CSS themselves
// instead; every other export in this file stays dependency-free and
// DOM-free as before.

/** A bare TailwindCompiler instance carrying only what the pure generation
 * methods (generateUtilitiesFromVars, generateCustomUtilities, parseClassName,
 * ...) read from `this` — mirrors the constructor's generator/variant setup
 * (manifest.utilities.main.js) without any of its DOM work, which this never
 * runs: `new TailwindCompiler()` is never called here. */
function createNodeCompiler() {
    const instance = Object.create(TailwindCompiler.prototype);
    instance.options = { rootSelector: ':root', themeSelector: '@theme' };
    instance.regexPatterns = {
        root: new RegExp(`${instance.options.rootSelector}\\s*{([^}]*)}`, 'g'),
        theme: new RegExp(`${instance.options.themeSelector}\\s*{([^}]*)}`, 'g'),
        variable: /--([\w-]+):\s*([^;]+);/g,
        tailwindPrefix: /^(background-image|color|font|text|font-weight|tracking|leading|breakpoint|container|spacing|radius|shadow|inset-shadow|drop-shadow|blur|perspective|aspect|ease|animate|border-width|border-style|outline|outline-width|outline-style|ring|ring-offset|divide|accent|caret|decoration|placeholder|selection|scrollbar)-/
    };
    instance.utilityGenerators = createUtilityGenerators();
    instance.variants = createVariants();
    instance.variantGroups = createVariantGroups();
    instance.classCache = new Map();
    instance.customUtilities = new Map();
    return instance;
}

// --- Tailwind engine pass -------------------------------------------------
// Bakes the plain Tailwind-style utilities (flex, gap-2, rounded-full,
// w-[37px], md:, hover:, …) that the runtime's bundled Tailwind engine
// (lib/manifest.tailwind.js — a Tailwind v4 "Play CDN" browser build) would
// otherwise generate live. Uses the real `tailwindcss` package's compile()/
// build() — the same core compiler that browser build wraps, not a fork —
// which is pure JS with no native binding and no DOM requirement.
//
// The browser engine reads only `<style type="text/tailwindcss">` tags
// (default: `@import "tailwindcss";` plus whatever such tags are on the
// page) and derives its candidates from `document.querySelectorAll("[class]")`
// — it does not see Manifest's theme vars, so this mirrors that: no bridging
// of `themeCss` into Tailwind's `@theme`. Variants and input: manifest.tailwind.variants.mjs.

/** Balanced-brace extraction of a top-level `@layer <name> { ... }` body —
 * the compiled CSS nests braces (media queries, `&:hover`), so a regex can't
 * safely find the matching close brace. Returns '' when the layer is absent. */
function extractLayerBody(css, layerName) {
    const marker = `@layer ${layerName} {`;
    const start = css.indexOf(marker);
    if (start === -1) return '';
    let depth = 1;
    let i = start + marker.length;
    const bodyStart = i;
    for (; i < css.length && depth > 0; i++) {
        if (css[i] === '{') depth++;
        else if (css[i] === '}') depth--;
    }
    return css.slice(bodyStart, i - 1).trim();
}

let _tailwindEnginePromise = null;
/** Lazily loads tailwindcss's compile() plus its theme.css/utilities.css text
 * — the expensive, reusable I/O (dynamic import, two fs reads). Cached
 * across calls; resolves to null (fail open) when the package or Node's
 * fs/require aren't available in this runtime (e.g. a bare Workers isolate),
 * so callers degrade to Manifest-only utilities rather than throwing.
 *
 * `injected`, when given, skips the fs/require path entirely: a caller that
 * already has the engine and CSS in hand (a bundler-built Workers isolate,
 * which has no `fs`/`require` — see the `tailwind` param on compileUtilities)
 * supplies `{ engine, themeCss, utilitiesCss, version? }`, where `engine` is the
 * imported `tailwindcss` module namespace (its `compile` export is used).
 * Not cached on `_tailwindEnginePromise`: cheap (no I/O, just wrapping
 * already-resident values) and the caller owns the instance's lifetime.
 *
 * Deliberately skips tailwindcss/preflight.css: the browser engine's own
 * default `@import "tailwindcss"` — see `jo`/`Io` in lib/manifest.tailwind.js
 * — wires up only theme.css and utilities.css and leaves preflight empty, so
 * matching it means never importing preflight here either (Manifest ships
 * its own reset; the runtime never asks Tailwind for one). */
function loadTailwindEngine(injected) {
    if (injected) {
        const { engine, themeCss, utilitiesCss } = injected;
        if (!engine || typeof engine.compile !== 'function' || !themeCss || !utilitiesCss) {
            return Promise.resolve(null);
        }
        const version = typeof injected.version === 'string' && injected.version ? injected.version : null;
        return Promise.resolve({ compile: engine.compile, base: '/', themeCss, utilitiesCss, version });
    }
    if (_tailwindEnginePromise) return _tailwindEnginePromise;
    _tailwindEnginePromise = (async () => {
        try {
            const { compile } = await import('tailwindcss');
            const fs = await import('node:fs');
            const path = await import('node:path');
            const { createRequire } = await import('node:module');
            const req = createRequire(import.meta.url);
            const themePath = req.resolve('tailwindcss/theme.css');
            const utilitiesPath = req.resolve('tailwindcss/utilities.css');
            const themeCss = fs.readFileSync(themePath, 'utf8');
            const utilitiesCss = fs.readFileSync(utilitiesPath, 'utf8');
            const base = path.dirname(themePath);
            let version = null;
            try { version = req('tailwindcss/package.json').version || null; } catch (e) { }
            return { compile, base, themeCss, utilitiesCss, version };
        } catch (e) {
            return null;
        }
    })();
    return _tailwindEnginePromise;
}

/** Runs the real Tailwind engine over exactly `classes`, returning `{ css, report }`:
 * css is its (tree-shaken, used-only) `theme` and `utilities` layer bodies as a
 * single CSS chunk, '' when Tailwind can't be loaded here, or produced no
 * utility rules for these classes (the default theme's font/spacing tokens
 * would otherwise show up even for a class list with no real Tailwind match
 * — e.g. Manifest's own `.row`/`.col` — since they're always defined; only
 * emit the theme chunk alongside actual utility output).
 *
 * `injected` is passed straight through to loadTailwindEngine — see there.
 *
 * A fresh compiler is built per call (~a few ms — see loadTailwindEngine for
 * the cached, reusable part): tailwindcss's compiler.build() is an
 * incremental/watch-mode API that accumulates every candidate it has ever
 * seen, so reusing one compiler across calls with different class lists
 * would leak earlier calls' classes into later output — the same reason the
 * browser engine tracks its own "already seen" set (see the header comment)
 * before calling build(). */
const TAILWIND_BAKE_INPUT = TAILWIND_ENGINE_INPUT;
// sha256 prefix of the browser engine this mnfst version bundles (lib/manifest.tailwind.js); stamped by build.mjs
const TAILWIND_ENGINE_HASH = '';

// Pass report: { ran, emitted, reason: null | 'no-classes' | 'unavailable' | 'error', version, seed, input, candidates }
async function compileTailwindPass(classes, injected) {
    const report = { ran: false, emitted: false, reason: null, version: null, seed: null, input: TAILWIND_BAKE_INPUT, candidates: classes.slice().sort() };
    const result = (css, reason) => {
        if (reason) report.reason = reason;
        else {
            report.ran = true;
            report.seed = tailwindSeed(report.version, report.input, TAILWIND_ENGINE_HASH);
        }
        report.emitted = !!css;
        return { css, report };
    };
    if (!classes.length) return result('', 'no-classes');
    const engine = await loadTailwindEngine(injected);
    if (!engine) return result('', 'unavailable');
    report.version = engine.version || null;
    try {
        const { compile, base, themeCss, utilitiesCss } = engine;
        const input = TAILWIND_BAKE_INPUT;
        const compiler = await compile(input, {
            base,
            loadStylesheet: async (id) => {
                if (id === 'tailwindcss/theme') return { base, content: themeCss };
                if (id === 'tailwindcss/utilities') return { base, content: utilitiesCss };
                throw new Error(`manifest utilities: cannot load "${id}" for Tailwind bake`);
            },
            loadModule: async () => { throw new Error('manifest utilities: Tailwind plugins unsupported in bake'); }
        });
        const css = compiler.build(classes);
        const utilities = extractLayerBody(css, 'utilities');
        if (!utilities) return result('');
        const theme = extractLayerBody(css, 'theme');
        const parts = [];
        if (theme) parts.push(`@layer theme {\n${theme}\n}`);
        parts.push(`@layer utilities {\n${utilities}\n}`);
        // Initial values the utilities compose with (shadow, ring, transform): without the engine nothing else declares them.
        // The engine's fallback layer goes in base so it stays below utilities whatever sheet declared the layers first
        const properties = css.match(/@property\s+--[\w-]+\s*\{[^{}]*\}/g);
        if (properties) parts.push(properties.join('\n'));
        const fallback = extractLayerBody(css, 'properties');
        if (fallback) parts.push(`@layer base {\n${fallback}\n}`);
        return result(parts.join('\n\n'));
    } catch (e) {
        return result('', 'error');
    }
}

/**
 * Compile the utility CSS the browser plugin (Manifest's own generators) plus
 * the framework's bundled Tailwind engine would together produce for exactly
 * `classes`. Manifest side: variants, theme-variable-driven utilities
 * (generateUtilitiesFromVars) and custom utilities (generateCustomUtilities)
 * discovered in `themeCss`/`baseCss`. Tailwind side: whatever real Tailwind
 * utilities (`flex`, `gap-2`, `rounded-full`, arbitrary values like
 * `w-[37px]`, and their variants) the class list resolves to, via the actual
 * `tailwindcss` compiler (see compileTailwindPass above) — not a fork.
 * Deterministic for a given (classes, themeCss, baseCss) triple.
 *
 * `baseCss` should include the framework's own utility CSS (lib/manifest.css)
 * whenever the caller isn't already loading it: the browser plugin's compile()
 * finds it for free via discoverCssFiles() scanning the page's own
 * stylesheets, so generateCustomUtilities() recognises Manifest's semantic
 * utilities (.row, .col, .center, …) and bakes variants like `md:row` or
 * `hover:col-wrap`. Without it those variants are silently skipped here —
 * scripts/utilities-static.mjs loads it automatically for this reason.
 *
 * `tailwind`, when given, is passed to the Tailwind engine pass instead of
 * its default lazy `fs`/`require` load — `{ engine, themeCss, utilitiesCss }`
 * where `engine` is the imported `tailwindcss` module namespace and the two
 * CSS strings are the contents of `tailwindcss/theme.css` and
 * `tailwindcss/utilities.css`. For runtimes that can statically import
 * `tailwindcss` and inline its CSS at bundle time but have no `fs`/`require`
 * to read them from node_modules at runtime (e.g. a Cloudflare Workers
 * isolate) — see loadTailwindEngine. Omit it (the default) to keep using the
 * Node/CLI fs-based load.
 *
 * `safelist` adds literal class names as extra candidates alongside `classes`
 * — manifest.json's `utilities.safelist` (see scanClasses below), for classes
 * a project knows it needs baked even though they never turn up in a plain
 * HTML scan (e.g. built from a runtime value: `:class="ok ? 'bg-green-500' :
 * 'bg-amber-500'"`). `utilities.patterns` (regex source strings) has no
 * equivalent here — a pattern can't be enumerated into concrete candidates,
 * so it only ever excuses a class from the runtime's uncovered-class watcher
 * (manifest.utilities.static.js), never bakes one.
 *
 * @param {{classes?: string[], themeCss?: string, baseCss?: string, safelist?: string[], tailwind?: {engine: object, themeCss: string, utilitiesCss: string, version?: string}}} options
 * @returns {Promise<string>}
 */
export async function compileUtilities(options = {}) {
    return (await bakeUtilities(options)).css;
}

/**
 * compileUtilities plus a report of the Tailwind pass.
 * `tailwind.ran`: the engine compiled `candidates`; `emitted`: it produced utility rules;
 * `reason` when it did not run; `version`: engine package version (injected engines: their `version`, else null);
 * `seed`: tailwindSeed(version, input, TAILWIND_ENGINE_HASH) when the pass ran with a known version, else null;
 * `input`: the engine's entry CSS; `candidates`: sorted tokens shown to the engine. Stamp it with utilitiesStamp.
 *
 * @param {Parameters<typeof compileUtilities>[0]} options
 * @returns {Promise<{css: string, tailwind: {ran: boolean, emitted: boolean, reason: null|'no-classes'|'unavailable'|'error', version: string|null, seed: string|null, input: string, candidates: string[]}}>}
 */
export async function bakeUtilities({ classes = [], themeCss = '', baseCss = '', safelist = [], tailwind = null } = {}) {
    const compiler = createNodeCompiler();
    const cssText = [baseCss, themeCss].filter(Boolean).join('\n');
    const uniqueClasses = Array.from(new Set([...classes, ...safelist]));

    const discovered = compiler.extractCustomUtilities(cssText);
    for (const [name, value] of discovered) compiler.customUtilities.set(name, value);

    const usedData = { classes: uniqueClasses, variableSuffixes: [] };

    const allUtilities = compiler.orderedUtilitiesCss(compiler.generateOrderedUtilities(cssText, usedData));

    const manifestLayer = allUtilities ? `@layer utilities {\n${allUtilities}\n}` : '';
    const { css: tailwindLayer, report } = await compileTailwindPass(uniqueClasses, tailwind);

    const body = [manifestLayer, tailwindLayer].filter(Boolean).join('\n\n');
    // Layer order preamble: wins over a later `base` reset regardless of load order.
    return { css: body ? `@layer base, components, utilities;\n\n${body}` : '', tailwind: report };
}

const escapeAttribute = (s) => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const AUTHOR_TAILWIND_BLOCK_RE = /<style\b[^>]*\btype\s*=\s*["']?text\/tailwindcss/i;

/**
 * The Tailwind engine-skip stamp for a baked utilities sheet, or null when the sheet must not be stamped
 * (the Tailwind pass did not run, no engine version, or any `sources` HTML has an author `text/tailwindcss` block).
 *
 * Write `linkAttributes` on the sheet's `<link rel="stylesheet" data-mnfst-utilities>` and `tokensHtml`
 * right after that link, both before the loader `<script>`:
 *   <link rel="stylesheet" href="…" data-mnfst-utilities data-tailwind-stamp="4.3.1:1a2b3c" data-tailwind-mode="shadow">
 *   <script type="application/json" data-tailwind-tokens>{"seed":"4.3.1:1a2b3c","tokens":["flex",…]}</script>
 * `mode`: 'shadow' (engine loads as today; the page records whether it could have skipped) or 'skip'.
 * The loader skips the engine only when the seed equals its own, the tokens' seed matches, and the sheet is readable.
 *
 * @param {Awaited<ReturnType<typeof bakeUtilities>>} result
 * @param {{mode?: 'shadow'|'skip', sources?: string[]}} [options]
 * @returns {{seed: string, mode: 'shadow'|'skip', tokens: string[], attributes: Record<string, string>, linkAttributes: string, tokensHtml: string} | null}
 */
export function utilitiesStamp(result, { mode = 'shadow', sources = [] } = {}) {
    if (mode !== 'shadow' && mode !== 'skip') throw new TypeError(`utilitiesStamp: mode must be "shadow" or "skip", got ${JSON.stringify(mode)}`);
    const report = result && result.tailwind;
    if (!report || !report.ran || !report.seed || report.seed !== tailwindSeed(report.version, report.input, TAILWIND_ENGINE_HASH)) return null;
    if (sources.some(html => typeof html === 'string' && AUTHOR_TAILWIND_BLOCK_RE.test(html))) return null;
    const seed = report.seed;
    const tokens = report.candidates.slice();
    const json = JSON.stringify({ seed, tokens }).replace(/</g, '\\u003c');
    const attributes = { 'data-tailwind-stamp': seed, 'data-tailwind-mode': mode };
    return {
        seed,
        mode,
        tokens,
        attributes,
        linkAttributes: Object.entries(attributes).map(([k, v]) => `${k}="${escapeAttribute(v)}"`).join(' '),
        tokensHtml: `<script type="application/json" data-tailwind-tokens>${json}</script>`
    };
}

export { tailwindSeed, TAILWIND_ENGINE_INPUT, TAILWIND_ENGINE_HASH };

// Markdown containers (`::: frame col gap-4 icon="…" "name"`): the markdown module writes these classes on an <aside>
const MARKDOWN_CONTAINER_RE = /^:::[ \t]*([^\n]*)$/gm;

// `class:token=` per-class conditional bindings; extractClassesFromHTML covers `:class`
const CLASS_TOKEN_BINDING_RE = /\bclass:([a-zA-Z0-9_-]+(?:\\.[a-zA-Z0-9_-]+)*)\s*=/g;

/**
 * Scan HTML for utility class tokens using the same extraction the browser
 * plugin uses (extractClassesFromHTML, which reads `:class` literals), plus `class:` tokens
 * and markdown container classes (`::: frame col gap-4`).
 * Skips `x-`/`$` tokens. Returns a sorted, deduplicated array.
 *
 * `safelist` (manifest.json's `utilities.safelist`) is folded into the result
 * so a caller that bakes per-file (scripts/utilities-static.mjs, or a
 * publish pipeline) doesn't need a separate union step — see compileUtilities.
 *
 * @param {string} html
 * @param {{safelist?: string[]}} [options]
 * @returns {string[]}
 */
export function scanClasses(html, { safelist = [] } = {}) {
    const compiler = createNodeCompiler();
    const set = new Set(safelist.filter(c => typeof c === 'string' && c));
    compiler.extractClassesFromHTML(html, set);

    let m;
    CLASS_TOKEN_BINDING_RE.lastIndex = 0;
    while ((m = CLASS_TOKEN_BINDING_RE.exec(html)) !== null) {
        const cls = m[1].replace(/\\(.)/g, '$1');
        if (cls && !cls.startsWith('x-') && !cls.startsWith('$')) set.add(cls);
    }

    MARKDOWN_CONTAINER_RE.lastIndex = 0;
    while ((m = MARKDOWN_CONTAINER_RE.exec(html)) !== null) {
        const tokens = m[1].replace(/\s*icon="[^"]+"\s*/, ' ').replace(/\s*"[^"]+"\s*/, ' ').split(/\s+/).filter(Boolean);
        const frame = tokens.includes('frame');
        for (const cls of tokens) if (!cls.startsWith('x-') && !cls.startsWith('$') && !(frame && cls === 'demo')) set.add(cls);
    }

    return Array.from(set).sort();
}
