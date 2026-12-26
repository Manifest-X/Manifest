// Tailwind engine sheet: the engine sets its style's whole text on every build, and replacing a sheet's
// text restyles the entire document. An own textContent accessor on that style skips unchanged text and
// inserts new utilities at their place in the engine's own output order; any other change is a full write.

const ENGINE_UTILITIES_OPEN = '\n@layer utilities {\n';
const engineSheetListeners = new Set();

// { before, rules, after } around the one utilities layer block; null when the text isn't shaped that way.
// The engine's serializer indents by depth, so a rule in the layer ends at the first two-space brace line.
function splitEngineCss(css) {
    const open = css.indexOf(ENGINE_UTILITIES_OPEN);
    if (open < 0 || css.indexOf(ENGINE_UTILITIES_OPEN, open + 1) >= 0) return null;
    const start = open + ENGINE_UTILITIES_OPEN.length;
    const rules = [];
    let at = start;
    while (!css.startsWith('}\n', at)) {
        const line = css.indexOf('\n', at);
        if (line < 0 || css[line - 1] !== '{' || !css.startsWith('  ', at) || css[at + 2] === ' ') return null;
        const close = css.indexOf('\n  }\n', line - 1);
        if (close < 0) return null;
        rules.push(css.slice(at, close + 5));
        at = close + 5;
    }
    return { before: css.slice(0, start), rules, after: css.slice(at) };
}

// Indices in next that prev lacks; null unless prev is next with rules left out
function insertedRules(prev, next) {
    const added = [];
    let i = 0;
    for (let j = 0; j < next.length; j++) {
        if (i < prev.length && prev[i] === next[j]) i++;
        else added.push(j);
    }
    return i === prev.length ? added : null;
}

function engineUtilitiesLayer(style) {
    if (!style.sheet || typeof CSSLayerBlockRule === 'undefined') return null;
    for (const rule of style.sheet.cssRules) {
        if (rule instanceof CSSLayerBlockRule && rule.name === 'utilities') return rule;
    }
    return null;
}

// True when the live sheet now holds next, rule for rule
function insertEngineRules(style, prev, next) {
    if (!prev || !next || prev.before !== next.before || prev.after !== next.after) return false;
    const added = insertedRules(prev.rules, next.rules);
    if (!added) return false;
    try {
        const layer = engineUtilitiesLayer(style);
        // A rule the browser dropped, or an outside edit: the indices don't hold
        if (!layer || layer.cssRules.length !== prev.rules.length) return false;
        for (const at of added) layer.insertRule(next.rules[at], at);
        return layer.cssRules.length === next.rules.length;
    } catch (e) {
        return false;
    }
}

function adoptEngineSheet(style) {
    if (Object.prototype.hasOwnProperty.call(style, 'textContent')) return;
    let proto = Object.getPrototypeOf(style);
    while (!Object.prototype.hasOwnProperty.call(proto, 'textContent')) proto = Object.getPrototypeOf(proto);
    const nodeText = Object.getOwnPropertyDescriptor(proto, 'textContent');
    let css = nodeText.get.call(style);
    let parts = null;
    let stale = false; // inserted rules not yet in the text node
    const write = () => {
        stale = false;
        nodeText.set.call(style, css);
    };
    Object.defineProperty(style, 'textContent', {
        configurable: true,
        get: () => css,
        set(value) {
            const text = String(value ?? '');
            engineSheetListeners.forEach(fn => queueMicrotask(fn));
            if (text === css) return;
            // Prerender snapshots read the text node
            const incremental = window.__manifestRender !== true;
            const prev = incremental ? parts || splitEngineCss(css) : null;
            const next = incremental ? splitEngineCss(text) : null;
            css = text;
            parts = next;
            if (insertEngineRules(style, prev, next)) stale = true;
            else write();
        }
    });
    // Moving a <style> rebuilds its sheet from the text node
    new MutationObserver((mutations) => {
        if (stale && mutations.some(m => Array.from(m.addedNodes).includes(style))) write();
    }).observe(document.head, { childList: true });
}

// Classes waiting in <template>s, x-transition values and :class literals, shown to the engine ahead of
// use: a first theme variable or @property restyles the document wherever it is added, so it goes in at load
const primedEngineTokens = new Set();
const primedTemplates = new WeakSet();
function primeEngineTokens() {
    if (window.__manifestRender === true) return;
    // Already shown: what is on the page, and a cache handoff's seed
    const shown = documentClassTokens(new Set(window.__tailwindCache?.record?.tokens));
    const fresh = [];
    for (const t of staticClassTokens(new Set(), primedTemplates)) {
        if (primedEngineTokens.has(t)) continue;
        primedEngineTokens.add(t);
        if (!shown.has(t)) fresh.push(t);
    }
    if (fresh.length) feedTailwindEngine(fresh, () => { });
}

function watchEngineSheet() {
    let timer = null;
    const adopt = (style) => {
        adoptEngineSheet(style);
        primeEngineTokens();
        const later = () => {
            clearTimeout(timer);
            timer = setTimeout(primeEngineTokens, 50);
        };
        for (const type of ['manifest:components-processed', 'manifest:components-ready']) window.addEventListener(type, later);
    };
    const found = findTailwindEngineStyle();
    if (found) return adopt(found);
    const o = new MutationObserver((mutations) => {
        for (const m of mutations) {
            for (const el of [m.target, ...m.addedNodes]) {
                if (el.nodeType !== 1 || !isTailwindEngineStyle(el)) continue;
                o.disconnect();
                return adopt(el);
            }
        }
    });
    o.observe(document.head, { childList: true, subtree: true });
}
