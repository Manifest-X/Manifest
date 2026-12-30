// Compilation logic and utility generation

// Generate utilities from CSS variables
TailwindCompiler.prototype.generateUtilitiesFromVars = function (cssText, usedData) {
    try {
        const out = [];
        const generatedRules = new Set(); // Track generated rules to prevent duplicates
        const variables = this.extractThemeVariables(cssText);
        const { classes: usedClasses, variableSuffixes } = usedData;
        // Optional: raw rules + their full-regen order keys (incremental apply places deltas by them)
        const rulesOut = usedData.rulesOut, keysOut = usedData.keysOut;
        let slot = null;
        const emit = (rule, sub, order, parsed, cls) => {
            const variants = parsed ? this.selectorVariantOrder(parsed.variants) : NO_VARIANTS;
            out.push({ rule, key: ruleKey(rule, order, variants.concat(slot, [sub, cls])) });
        };

        if (variables.size === 0) {
            return '';
        }

        // Helper to escape special characters in class names
        const escapeClassName = (className) => {
            return className.replace(/[^a-zA-Z0-9-]/g, '\\$&');
        };

        // Helper to generate a single utility with its variants
        const generateUtility = (baseClass, css) => {
            // Find all variants of this base class that are actually used
            const usedVariants = usedClasses
                .filter(cls => {
                    const parts = cls.split(':');
                    const basePart = parts[parts.length - 1];
                    return basePart === baseClass || (basePart.startsWith('!') && basePart.slice(1) === baseClass);
                });

            // Generate base utility if it's used directly
            if (usedClasses.includes(baseClass)) {
                const rule = `.${escapeClassName(baseClass)} { ${css} }`;
                if (!generatedRules.has(rule)) {
                    emit(rule, 0, undefined, null, baseClass);
                    generatedRules.add(rule);
                }
            }
            // Generate important version if used
            if (usedClasses.includes('!' + baseClass)) {
                const importantCss = css.includes(';') ?
                    css.replace(/;/g, ' !important;') :
                    css + ' !important';
                const rule = `.${escapeClassName('!' + baseClass)} { ${importantCss} }`;
                if (!generatedRules.has(rule)) {
                    emit(rule, 1, undefined, null, '!' + baseClass);
                    generatedRules.add(rule);
                }
            }

            // Generate each variant as a separate class
            for (const variantClass of usedVariants) {
                if (variantClass === baseClass) continue;

                const parsed = this.parseClassName(variantClass);
                if (parsed.unknown) continue; // never drop a condition and emit unconditionally

                // Check if this is an important variant
                const isImportant = parsed.important;
                // Ensure css is a string (handle cases where it might be an object)
                const cssString = typeof css === 'string' ? css : (css && typeof css === 'object' && css.css ? css.css : String(css));
                const cssContent = isImportant ?
                    (cssString.includes(';') ? cssString.replace(/;/g, ' !important;') : cssString + ' !important') :
                    cssString;

                // Build selector by applying variants
                let selector = `.${escapeClassName(variantClass)}`;
                let hasMediaQuery = false;
                let mediaQueryRule = '';
                const atRules = [];

                for (const variant of parsed.variants) {
                    if (variant.isArbitrary) {
                        // Handle arbitrary selectors like [&_figure] or [&_fieldset:has(legend):not(.whatever)]
                        // For selectors starting with &, replace & with the base class and use as regular selector
                        let arbitrarySelector = variant.selector;

                        if (arbitrarySelector.startsWith('&')) {
                            // Replace & with the base class selector and convert _ to spaces
                            arbitrarySelector = arbitrarySelector.replace(/_/g, ' ').replace(/&/g, selector);
                            selector = arbitrarySelector;
                        } else {
                            // For other arbitrary selectors (like data attributes), use nested CSS
                            arbitrarySelector = arbitrarySelector.replace(/_/g, ' ');
                            selector = { baseClass: selector, arbitrarySelector };
                        }
                    } else if (variant.selector.includes('&')) {
                        // Substitute & with the current selector. This produces flat CSS that
                        // works for both ancestor patterns (`.dark &` → `.dark .X`) and
                        // self-extending patterns (`& > p` → `.X > p`).
                        selector = variant.selector.replace(/&/g, selector);
                    } else if (variant.selector.startsWith(':')) {
                        // For pseudo-classes, append to selector
                        selector = `${selector}${variant.selector}`;
                    } else if (variant.selector.startsWith('@')) {
                        // At-rules wrap the rule; stacked ones nest outer to inner (md:max-lg:)
                        hasMediaQuery = true;
                        atRules.push(variant.selector);
                        mediaQueryRule = atRules[0];
                    }
                }

                // Generate the final rule
                let rule;
                if (typeof selector === 'object' && selector.arbitrarySelector) {
                    // Handle arbitrary selectors with nested CSS (for non-& selectors)
                    rule = `${selector.baseClass} {\n    ${selector.arbitrarySelector} {\n        ${cssContent}\n    }\n}`;
                } else {
                    // Regular selector
                    rule = `${selector} { ${cssContent} }`;
                }

                const finalRule = hasMediaQuery ? wrapAtRules(atRules, rule) : rule;

                if (!generatedRules.has(finalRule)) {
                    emit(finalRule, 2, atRuleOrder(parsed.variants), parsed, variantClass);
                    generatedRules.add(finalRule);
                }
            }
        };

        // Every generated class ends in its variable's suffix: skip variables no used class mentions
        const usedBases = usedClasses.map(cls => this.parseClassName(cls).baseClass);

        // Generate utilities based on variable prefix; order comes from the key, not variable order
        for (const [varName] of variables.entries()) {
            if (!varName.match(this.regexPatterns.tailwindPrefix)) {
                continue;
            }

            // background-image is the one two-word family resolved here; others keep the first-word split
            const isImage = varName.startsWith('background-image-');
            const prefix = isImage ? 'background-image-' : varName.split('-')[0] + '-';
            const suffix = isImage ? varName.slice(prefix.length) : varName.split('-').slice(1).join('-');
            if (!usedBases.some(base => base.includes(suffix))) continue;
            const value = `var(--${varName})`;
            const generator = this.utilityGenerators[prefix];

            if (generator) {
                const utilityPairs = generator(suffix, value);
                for (const [className, css] of utilityPairs) {
                    // Check if this specific utility class is actually used (including variants and important)
                    const isUsed = usedClasses.some(cls => {
                        // Parse the class to extract the base utility name
                        const parsed = this.parseClassName(cls);
                        const baseClass = parsed.baseClass;

                        // Check both normal and important versions
                        return baseClass === className ||
                            baseClass === '!' + className ||
                            (baseClass.startsWith('!') && baseClass.slice(1) === className);
                    });
                    if (isUsed) {
                        slot = utilitySlot(0, css, className);
                        generateUtility(className, css);
                    }

                    // color-mix() can't take a gradient: no opacity variants for images
                    if (isImage) continue;

                    // Opacity variants: collect the bare base (e.g. `bg-black/10`),
                    // not the prefixed class — generateUtility discovers variant
                    // prefixes itself, so passing the bare base emits the correct
                    // selector (`.backdrop\:bg-black\/10::backdrop`).
                    const opacityBaseClasses = new Set();
                    for (const cls of usedClasses) {
                        // Parse the class to extract the base utility name
                        const parsed = this.parseClassName(cls);
                        const baseClass = parsed.baseClass;

                        // Check if this class has an opacity modifier and matches our base class
                        if (baseClass.includes('/')) {
                            const baseWithoutOpacity = baseClass.split('/')[0];
                            if (baseWithoutOpacity === className) {
                                const opacity = baseClass.split('/')[1];
                                // Validate that the opacity is a number between 0-100
                                if (!isNaN(opacity) && opacity >= 0 && opacity <= 100) {
                                    opacityBaseClasses.add(baseClass);
                                }
                            }
                        }
                    }

                    // Generate opacity utilities for each opacity value found
                    for (const opacityBaseClass of opacityBaseClasses) {
                        const opacity = opacityBaseClass.split('/')[1];
                        const opacityValue = `color-mix(in oklch, ${value} ${opacity}%, transparent)`;
                        const opacityCss = css.replace(value, opacityValue);
                        slot = utilitySlot(0, opacityCss, opacityBaseClass);
                        generateUtility(opacityBaseClass, opacityCss);
                    }
                }
            }
        }

        return flushEntries(out, rulesOut, keysOut);
    } catch (error) {
        console.error('Error generating utilities:', error);
        return '';
    }
};

function wrapAtRules(atRules, rule) {
    return atRules.reduceRight((inner, at) => `${at} { ${inner} }`, rule);
}

// Responsive display ordering: every breakpoint display class sits at 0,2,0, in breakpoint order,
// so it beats an unprefixed `hidden` from any sheet and larger breakpoints still win (col md:row lg:hidden)
const BUILTIN_DISPLAY_CLASSES = new Set(['row', 'row-wrap', 'col', 'col-wrap', 'trailing']);
const BREAKPOINT_PX = { sm: 640, md: 768, lg: 1024, xl: 1280, '2xl': 1536 };
const TAILWIND_DISPLAY = {
    hidden: 'none', block: 'block', 'inline-block': 'inline-block', inline: 'inline', flex: 'flex',
    'inline-flex': 'inline-flex', grid: 'grid', 'inline-grid': 'inline-grid', contents: 'contents',
    'flow-root': 'flow-root', 'list-item': 'list-item', table: 'table', 'inline-table': 'inline-table',
    'table-caption': 'table-caption', 'table-cell': 'table-cell', 'table-column': 'table-column',
    'table-column-group': 'table-column-group', 'table-footer-group': 'table-footer-group',
    'table-header-group': 'table-header-group', 'table-row-group': 'table-row-group', 'table-row': 'table-row'
};

// Breakpoint name (sm, min-sm, max-sm) → { px, max }; null if not a breakpoint
function breakpointOf(name) {
    const max = name.startsWith('max-');
    const base = max ? name.slice(4) : name.startsWith('min-') ? name.slice(4) : name;
    return Object.prototype.hasOwnProperty.call(BREAKPOINT_PX, base) ? { px: BREAKPOINT_PX[base], max } : null;
}

// max-* widest first, then min-width ascending (Tailwind's order)
function breakpointRank(name) {
    const bp = breakpointOf(name);
    return bp.max ? -bp.px : bp.px;
}

// ---- At-rule order (Tailwind v4 variant order; the highest-order variant decides, then the next) ----
const NO_RANK = -1e9;
const ORDER_STEP = 1e7;
const BREAKPOINT_ORDER = 10;
const MEDIA_ORDER = [
    [/prefers-reduced-motion:\s*no-preference/, 1], [/prefers-reduced-motion:\s*reduce/, 2],
    [/prefers-contrast:\s*more/, 3], [/prefers-contrast:\s*less/, 4],
    [/orientation:\s*portrait/, 21], [/orientation:\s*landscape/, 22], [/prefers-color-scheme/, 23],
    [/^@media print/, 25], [/forced-colors/, 26], [/inverted-colors/, 27],
    [/\(pointer:\s*none/, 28], [/\(pointer:\s*coarse/, 29], [/\(pointer:\s*fine/, 30],
    [/any-pointer:\s*none/, 31], [/any-pointer:\s*coarse/, 32], [/any-pointer:\s*fine/, 33],
    [/scripting:\s*none/, 34]
];

function toPx(size) {
    const u = /^(-?\d*\.?\d+)(px|rem|em)$/.exec(size.trim());
    return u ? parseFloat(u[1]) * (u[2] === 'px' ? 1 : 16) : null;
}

// Width condition → rank (max widest first, then min ascending); null if none
function widthRank(selector) {
    let m = /\((?:min-width:\s*|width\s*>=\s*)([^)]+)\)/.exec(selector);
    if (m) { const px = toPx(m[1]); return px === null ? 1e5 : px; }
    m = /\((?:max-width:\s*|width\s*<\s*)([^)]+)\)/.exec(selector);
    if (m) { const px = toPx(m[1]); return px === null ? -1e5 : -px; }
    return null;
}

// One at-rule variant's place in Tailwind's order; null for selector variants
function variantOrder(selector) {
    if (typeof selector !== 'string' || !selector.startsWith('@')) return null;
    if (selector.startsWith('@supports')) return 0;
    if (selector.startsWith('@container')) return 20 * ORDER_STEP + (widthRank(selector) || 0);
    if (selector.startsWith('@starting-style')) return 24 * ORDER_STEP;
    if (!selector.startsWith('@media')) return 40 * ORDER_STEP;
    const r = widthRank(selector);
    if (r !== null) return BREAKPOINT_ORDER * ORDER_STEP + r;
    for (const [re, n] of MEDIA_ORDER) if (re.test(selector)) return n * ORDER_STEP;
    return 40 * ORDER_STEP;
}

// Top three at-rule variant orders, highest first (md: before motion-safe:md: before lg:)
function atRuleOrder(variants) {
    const orders = [];
    for (const v of variants || []) {
        const o = v && variantOrder(v.selector);
        if (o !== null && o !== undefined) orders.push(o);
    }
    orders.sort((a, b) => b - a);
    return [0, 1, 2].map(i => i < orders.length ? orders[i] : NO_RANK);
}

// ---- Utility order (Tailwind v4: property order, then more declarations first, then candidate name) ----
// Tailwind v4's property order (tailwindcss/dist/lib.mjs); tests/utilities-stable-order.test.js checks it
const TAILWIND_PROPERTY_ORDER = 'container-type pointer-events visibility position inset inset-inline inset-block inset-inline-start inset-inline-end inset-block-start inset-block-end top right bottom left isolation z-index order grid-column grid-column-start grid-column-end grid-row grid-row-start grid-row-end float clear --tw-container-component margin margin-inline margin-block margin-inline-start margin-inline-end margin-block-start margin-block-end margin-top margin-right margin-bottom margin-left box-sizing display field-sizing aspect-ratio height max-height min-height width max-width min-width flex flex-shrink flex-grow flex-basis table-layout caption-side border-collapse border-spacing transform-origin translate --tw-translate-x --tw-translate-y --tw-translate-z scale --tw-scale-x --tw-scale-y --tw-scale-z rotate --tw-rotate-x --tw-rotate-y --tw-rotate-z --tw-skew-x --tw-skew-y transform zoom animation cursor touch-action --tw-pan-x --tw-pan-y --tw-pinch-zoom resize scroll-snap-type --tw-scroll-snap-strictness scroll-snap-align scroll-snap-stop scroll-margin scroll-margin-inline scroll-margin-block scroll-margin-inline-start scroll-margin-inline-end scroll-margin-block-start scroll-margin-block-end scroll-margin-top scroll-margin-right scroll-margin-bottom scroll-margin-left scroll-padding scroll-padding-inline scroll-padding-block scroll-padding-inline-start scroll-padding-inline-end scroll-padding-block-start scroll-padding-block-end scroll-padding-top scroll-padding-right scroll-padding-bottom scroll-padding-left scrollbar-width scrollbar-color scrollbar-gutter list-style-position list-style-type list-style-image appearance columns break-before break-inside break-after grid-auto-columns grid-auto-flow grid-auto-rows grid-template-columns grid-template-rows flex-direction flex-wrap place-content place-items align-content align-items justify-content justify-items gap column-gap row-gap --tw-space-x-reverse --tw-space-y-reverse divide-x-width divide-y-width --tw-divide-y-reverse divide-style divide-color place-self align-self justify-self overflow overflow-x overflow-y overscroll-behavior overscroll-behavior-x overscroll-behavior-y scroll-behavior border-radius border-start-radius border-end-radius border-top-radius border-right-radius border-bottom-radius border-left-radius border-start-start-radius border-start-end-radius border-end-end-radius border-end-start-radius border-top-left-radius border-top-right-radius border-bottom-right-radius border-bottom-left-radius border-width border-inline-width border-block-width border-inline-start-width border-inline-end-width border-block-start-width border-block-end-width border-top-width border-right-width border-bottom-width border-left-width border-style border-inline-style border-block-style border-inline-start-style border-inline-end-style border-block-start-style border-block-end-style border-top-style border-right-style border-bottom-style border-left-style border-color border-inline-color border-block-color border-inline-start-color border-inline-end-color border-block-start-color border-block-end-color border-top-color border-right-color border-bottom-color border-left-color background-color background-image --tw-gradient-position --tw-gradient-stops --tw-gradient-via-stops --tw-gradient-from --tw-gradient-from-position --tw-gradient-via --tw-gradient-via-position --tw-gradient-to --tw-gradient-to-position mask-image --tw-mask-top --tw-mask-top-from-color --tw-mask-top-from-position --tw-mask-top-to-color --tw-mask-top-to-position --tw-mask-right --tw-mask-right-from-color --tw-mask-right-from-position --tw-mask-right-to-color --tw-mask-right-to-position --tw-mask-bottom --tw-mask-bottom-from-color --tw-mask-bottom-from-position --tw-mask-bottom-to-color --tw-mask-bottom-to-position --tw-mask-left --tw-mask-left-from-color --tw-mask-left-from-position --tw-mask-left-to-color --tw-mask-left-to-position --tw-mask-linear --tw-mask-linear-position --tw-mask-linear-from-color --tw-mask-linear-from-position --tw-mask-linear-to-color --tw-mask-linear-to-position --tw-mask-radial --tw-mask-radial-shape --tw-mask-radial-size --tw-mask-radial-position --tw-mask-radial-from-color --tw-mask-radial-from-position --tw-mask-radial-to-color --tw-mask-radial-to-position --tw-mask-conic --tw-mask-conic-position --tw-mask-conic-from-color --tw-mask-conic-from-position --tw-mask-conic-to-color --tw-mask-conic-to-position box-decoration-break background-size background-attachment background-clip background-position background-repeat background-origin mask-composite mask-mode mask-type mask-size mask-clip mask-position mask-repeat mask-origin fill stroke stroke-width object-fit object-position padding padding-inline padding-block padding-inline-start padding-inline-end padding-block-start padding-block-end padding-top padding-right padding-bottom padding-left text-align text-indent vertical-align font-family font-feature-settings font-size line-height font-weight letter-spacing text-wrap overflow-wrap word-break text-overflow hyphens white-space tab-size color text-transform font-style font-stretch font-variant-numeric text-decoration-line text-decoration-color text-decoration-style text-decoration-thickness text-underline-offset -webkit-font-smoothing placeholder-color caret-color accent-color color-scheme opacity background-blend-mode mix-blend-mode box-shadow --tw-shadow --tw-shadow-color --tw-ring-shadow --tw-ring-color --tw-inset-shadow --tw-inset-shadow-color --tw-inset-ring-shadow --tw-inset-ring-color --tw-ring-offset-width --tw-ring-offset-color outline outline-width outline-offset outline-color --tw-blur --tw-brightness --tw-contrast --tw-drop-shadow --tw-grayscale --tw-hue-rotate --tw-invert --tw-saturate --tw-sepia filter --tw-backdrop-blur --tw-backdrop-brightness --tw-backdrop-contrast --tw-backdrop-grayscale --tw-backdrop-hue-rotate --tw-backdrop-invert --tw-backdrop-opacity --tw-backdrop-saturate --tw-backdrop-sepia backdrop-filter transition-property transition-behavior transition-delay transition-duration transition-timing-function will-change contain content forced-color-adjust'.split(' ');
let propertyRanks = null;
const NO_PROPERTY = 1e6;
const PROPERTY_SLOTS = 3;

// Known-property ranks ascending (first three) and declaration count
function propertySort(css) {
    if (!propertyRanks) propertyRanks = new Map(TAILWIND_PROPERTY_ORDER.map((p, i) => [p, i]));
    const ranks = new Set();
    let count = 0;
    const re = /(?:^|[{;])\s*(--[\w-]+|-?[a-zA-Z][\w-]*)\s*:\s*[^;{}]*(?=[;}]|$)/g;
    let m;
    while ((m = re.exec(typeof css === 'string' ? css : '')) !== null) {
        count++;
        const r = propertyRanks.get(m[1].toLowerCase());
        if (r !== undefined) ranks.add(r);
    }
    const order = Array.from(ranks).sort((a, b) => a - b);
    const out = [];
    for (let i = 0; i < PROPERTY_SLOTS; i++) out.push(i < order.length ? order[i] : NO_PROPERTY);
    out.push(-count);
    return out;
}

// Tailwind v4's selector-variant order; Manifest-only variants follow it, arbitrary ones last
const TAILWIND_SELECTOR_VARIANTS = ('not group peer first-letter first-line marker selection file placeholder backdrop ' +
    'details-content before after first last only odd even first-of-type last-of-type only-of-type visited target open ' +
    'default checked indeterminate placeholder-shown autofill optional required valid invalid user-valid user-invalid ' +
    'in-range out-of-range read-only empty focus-within hover focus focus-visible active enabled disabled inert in has ' +
    'aria data nth nth-last nth-of-type nth-last-of-type ltr rtl dark').split(' ');
const VARIANT_FAMILIES = ['nth-last-of-type', 'nth-of-type', 'nth-last', 'nth', 'group', 'peer', 'not', 'has', 'aria', 'data', 'in'];
let selectorVariantRanks = null;

TailwindCompiler.prototype.selectorVariantRank = function (variant) {
    if (!selectorVariantRanks) {
        selectorVariantRanks = new Map(TAILWIND_SELECTOR_VARIANTS.map((n, i) => [n, i]));
        let i = 100;
        for (const n of Object.keys(this.variants || {})) if (!selectorVariantRanks.has(n)) selectorVariantRanks.set(n, i++);
    }
    const name = variant.name;
    if (variant.isArbitrary || name.startsWith('[')) return 1000;
    const exact = TAILWIND_SELECTOR_VARIANTS.indexOf(name);
    if (exact !== -1) return exact;
    for (const f of VARIANT_FAMILIES) if (name.startsWith(f + '-')) return selectorVariantRanks.get(f);
    return selectorVariantRanks.has(name) ? selectorVariantRanks.get(name) : 999;
};

// Top three selector-variant ranks, highest first (Tailwind compares the highest variant first)
TailwindCompiler.prototype.selectorVariantOrder = function (variants) {
    const ranks = [];
    for (const v of variants || []) {
        if (v && typeof v.selector === 'string' && v.selector.startsWith('@')) continue;
        if (v) ranks.push(this.selectorVariantRank(v));
    }
    ranks.sort((a, b) => b - a);
    return [0, 1, 2].map(i => i < ranks.length ? ranks[i] : NO_RANK);
};

// Utility slot: [section, p1, p2, p3, -declarations, name, entry]
function utilitySlot(section, css, name, entry) {
    return [section].concat(propertySort(css), [name, entry || 0]);
}

const NO_VARIANTS = [NO_RANK, NO_RANK, NO_RANK];

// Full order key: [at-rule, o1, o2, o3, v1, v2, v3, section, p1, p2, p3, -decls, name, entry, sub, class]
// Variants decide before properties (Tailwind's variant bitmask); sub 0 base, 1 important, 2 variant
const KEY_SECTION = 7;
function ruleKey(rule, order, slotKey) {
    const head = isAtRule(rule) ? [1].concat(order || [40 * ORDER_STEP, NO_RANK, NO_RANK]) : [0, 0, 0, 0];
    return head.concat(slotKey);
}

function sortEntries(entries) {
    return entries.slice().sort(compareEntries);
}

// Sorted text; raw rules + keys go to rulesOut/keysOut when the caller asked for them
function flushEntries(out, rulesOut, keysOut) {
    const sorted = sortEntries(out);
    if (rulesOut) for (const e of sorted) { rulesOut.push(e.rule); keysOut.push(e.key); }
    return sorted.map(e => e.rule).join('\n');
}

// Top-level display declarations only (nested blocks ignored)
function topLevelDisplay(css) {
    let flat = '', depth = 0;
    for (const ch of css) {
        if (ch === '{') depth++;
        else if (ch === '}') depth = Math.max(0, depth - 1);
        else if (depth === 0) flat += ch;
    }
    const m = flat.match(/(?:^|[\s;])display\s*:\s*([^;!]+)/);
    return m ? m[1].trim() : null;
}

// Declarations other than display; nested blocks keep the whole rule
function withoutTopLevelDisplay(css) {
    if (css.includes('{')) return css;
    return css.split(';').map(d => d.trim()).filter(d => d && !/^display\s*:/.test(d)).join('; ');
}

function responsiveDisplayDecl(baseClass, parsed, css) {
    if (!BUILTIN_DISPLAY_CLASSES.has(baseClass) || parsed.variants.length !== 1) return null;
    if (!breakpointOf(parsed.variants[0].name)) return null;
    return topLevelDisplay(css);
}

// Used Tailwind display utilities with one breakpoint prefix (md:hidden, max-lg:flex)
function tailwindResponsiveDisplay(usedClasses) {
    const out = [];
    for (const cls of usedClasses) {
        const parts = cls.split(':');
        if (parts.length !== 2 || !Object.prototype.hasOwnProperty.call(TAILWIND_DISPLAY, parts[1])) continue;
        const bp = breakpointOf(parts[0]);
        if (!bp) continue;
        out.push({
            cls,
            media: bp.max ? `@media (width < ${bp.px}px)` : `@media (min-width: ${bp.px}px)`,
            rank: breakpointRank(parts[0]),
            css: TAILWIND_DISPLAY[parts[1]]
        });
    }
    return out;
}

// Generate custom utilities from discovered custom utility classes
TailwindCompiler.prototype.generateCustomUtilities = function (usedData) {
    try {
        const out = [];
        const generatedRules = new Set();
        const { classes: usedClasses } = usedData;
        const rulesOut = usedData.rulesOut, keysOut = usedData.keysOut;
        let slot = null;
        const emit = (rule, sub, order, parsed, cls) => {
            const variants = parsed ? this.selectorVariantOrder(parsed.variants) : NO_VARIANTS;
            out.push({ rule, key: ruleKey(rule, order, variants.concat(slot, [sub, cls])) });
        };
        const responsiveDisplay = [];

        // Helper to clean up [object Object] from CSS strings
        const cleanCssString = (css) => {
            if (typeof css !== 'string') return css;
            return css.replace(/\[object Object\](;?\s*)/g, '').trim();
        };

        if (this.customUtilities.size === 0) {
            return '';
        }

        // Helper to escape special characters in class names
        const escapeClassName = (className) => {
            return className.replace(/[^a-zA-Z0-9-]/g, '\\$&');
        };

        // Replace & in selectors — legacy/flattened CSS only; nested CSS keeps &
        // as-is so native nesting works.
        const replaceAmpersandInSelectors = (cssText, replacement) => {
            const hasNestedSelectors =
                /&\s*[:\.\[{]/.test(cssText) ||           // &:not(), &::before, &[attr], & {
                /&\s*\n\s*[:\.\[{]/.test(cssText) ||      // & on new line followed by selector
                /\]\s*&/.test(cssText) ||                 // [dir=rtl] & pattern
                /&\s*$/.test(cssText.split('\n').find(line => line.trim().startsWith('&')) || ''); // & on its own line

            if (hasNestedSelectors) {
                // This is nested CSS - don't replace &, preserve it as-is
                return cssText;
            }

            // Legacy behavior: replace & for flattened CSS (shouldn't be needed for nested CSS)
            let result = '';
            let i = 0;
            let inString = false;
            let stringChar = '';
            let inComment = false;

            while (i < cssText.length) {
                const char = cssText[i];
                const nextChar = i + 1 < cssText.length ? cssText[i + 1] : '';
                const prevChar = i > 0 ? cssText[i - 1] : '';

                // Handle strings
                if ((char === '"' || char === "'") && !inComment) {
                    if (!inString) {
                        inString = true;
                        stringChar = char;
                    } else if (char === stringChar && prevChar !== '\\') {
                        inString = false;
                        stringChar = '';
                    }
                    result += char;
                    i++;
                    continue;
                }

                if (inString) {
                    result += char;
                    i++;
                    continue;
                }

                // Handle comments
                if (char === '/' && nextChar === '*') {
                    inComment = true;
                    result += char;
                    i++;
                    continue;
                }

                if (inComment) {
                    if (char === '*' && nextChar === '/') {
                        inComment = false;
                        result += char;
                        i++;
                        continue;
                    }
                    result += char;
                    i++;
                    continue;
                }

                // Replace & when it's in a selector context (only for legacy/flattened CSS)
                if (char === '&') {
                    const lookAhead = cssText.slice(i + 1, Math.min(i + 10, cssText.length));
                    const isSelector =
                        lookAhead.match(/^[:\.\[\+\>~,)]/) ||
                        lookAhead.match(/^\s+[:\.\[\+\>~,{]/) ||
                        lookAhead === '' ||
                        lookAhead[0] === '\n' ||
                        (prevChar === '\n' && (lookAhead[0] === ':' || lookAhead[0] === '.' || lookAhead[0] === '[' || lookAhead[0] === ' '));

                    if (isSelector) {
                        result += replacement;
                        i++;
                        continue;
                    }
                }

                result += char;
                i++;
            }

            return result;
        };

        // Helper to generate a single utility with its variants
        const generateUtility = (baseClass, css, selectorInfo) => {
            // Ensure css is a string at the start
            if (typeof css !== 'string') {
                css = typeof css === 'object' && css && css.css ? css.css : String(css);
            }

            // Find all variants of this base class that are actually used
            const usedVariants = usedClasses
                .filter(cls => {
                    const parts = cls.split(':');
                    const basePart = parts[parts.length - 1];
                    const isMatch = basePart === baseClass || (basePart.startsWith('!') && basePart.slice(1) === baseClass);
                    return isMatch;
                });

            // Skip generating base utility - it already exists in the CSS
            // Only generate variants and important versions

            // Generate important version if used
            if (usedClasses.includes('!' + baseClass)) {
                // Check if CSS already has !important to avoid double !important
                const alreadyHasImportant = /\s!important/.test(css);
                const importantCss = alreadyHasImportant ? css :
                    (css.includes(';') ?
                        css.replace(/;/g, ' !important;') :
                        css + ' !important');
                let rule;
                if (selectorInfo && selectorInfo.selector) {
                    // If the original selector contains :where(), don't try to modify it
                    // Generate a separate rule for the important version
                    // This prevents :where(.row, .col) from becoming :where(.row, .!col) with !important on all
                    if (selectorInfo.selector.includes(':where(')) {
                        // For :where() selectors, generate individual class selector for important version
                        rule = `.${escapeClassName('!' + baseClass)} { ${importantCss} }`;
                    } else {
                        // For other contextual selectors, do the replacement
                        const variantSel = `.${escapeClassName('!' + baseClass)}`;
                        let contextual = selectorInfo.selector.replace(new RegExp(`\\.${baseClass}(?=[^a-zA-Z0-9_-]|$)`), variantSel);
                        if (contextual === selectorInfo.selector) {
                            // Fallback: append class to the end if base token not found
                            contextual = `${selectorInfo.selector}${variantSel}`;
                        }
                        rule = `${contextual} { ${importantCss} }`;
                    }
                } else {
                    rule = `.${escapeClassName('!' + baseClass)} { ${importantCss} }`;
                }
                if (!generatedRules.has(rule)) {
                    emit(rule, 1, undefined, null, '!' + baseClass);
                    generatedRules.add(rule);
                }
            }

            // Generate each variant as a separate class
            for (const variantClass of usedVariants) {
                if (variantClass === baseClass) continue;

                const parsed = this.parseClassName(variantClass);
                if (parsed.unknown) continue; // never drop a condition and emit unconditionally

                // Check if this is an important variant
                const isImportant = parsed.important;
                // Ensure css is a string (handle cases where it might be an object)
                const cssString = typeof css === 'string' ? css : (css && typeof css === 'object' && css.css ? css.css : String(css));
                let cssContent = isImportant ?
                    (cssString.includes(';') ? cssString.replace(/;/g, ' !important;') : cssString + ' !important') :
                    cssString;

                // Build selector by applying variants
                let selector = `.${escapeClassName(variantClass)}`;
                let hasMediaQuery = false;
                let mediaQueryRule = '';
                const atRules = [];
                let nestedSelector = null;

                for (const variant of parsed.variants) {
                    if (variant.isArbitrary) {
                        // Handle arbitrary selectors like [&_figure] or [&_fieldset:has(legend):not(.whatever)]
                        // For selectors starting with &, replace & with the base class and use as regular selector
                        let arbitrarySelector = variant.selector;

                        if (arbitrarySelector.startsWith('&')) {
                            // Replace & with the base class selector and convert _ to spaces
                            arbitrarySelector = arbitrarySelector.replace(/_/g, ' ').replace(/&/g, selector);
                            selector = arbitrarySelector;
                        } else {
                            // For other arbitrary selectors (like data attributes), use nested CSS
                            arbitrarySelector = arbitrarySelector.replace(/_/g, ' ');
                            selector = { baseClass: selector, arbitrarySelector };
                        }
                    } else if (variant.selector.includes('&')) {
                        // Substitute & with the current selector. This produces flat CSS that
                        // works for both ancestor patterns (`.dark &` → `.dark .X`) and
                        // self-extending patterns (`& > p` → `.X > p`).
                        selector = variant.selector.replace(/&/g, selector);
                    } else if (variant.selector.startsWith(':')) {
                        // For pseudo-classes, append to selector
                        selector = `${selector}${variant.selector}`;
                    } else if (variant.selector.startsWith('@')) {
                        // At-rules wrap the rule; stacked ones nest outer to inner (md:max-lg:)
                        hasMediaQuery = true;
                        atRules.push(variant.selector);
                        mediaQueryRule = atRules[0];
                    }
                }

                // Built-in display classes at a breakpoint join the ordered responsive display block
                const display = !isImportant && !parsed.baseClass.startsWith('!') && typeof selector === 'string' && responsiveDisplayDecl(baseClass, parsed, cssString);
                if (display) {
                    responsiveDisplay.push({ cls: variantClass, media: mediaQueryRule, rank: breakpointRank(parsed.variants[0].name), css: display });
                    // The rest of the rule (trailing's margin and color) stays a normal variant
                    const rest = withoutTopLevelDisplay(cssString);
                    if (!rest) continue;
                    cssContent = rest;
                }

                // Generate the final rule
                let rule;
                // Ensure cssContent is a string before using it anywhere
                let cssContentStr = typeof cssContent === 'string' ? cssContent : String(cssContent);
                // Clean up any [object Object] that might have snuck in
                cssContentStr = cssContentStr.replace(/\[object Object\](;?\s*)/g, '').trim();

                if (typeof selector === 'object' && selector.arbitrarySelector) {
                    // Handle arbitrary selectors with nested CSS (for non-& selectors)
                    rule = `${selector.baseClass} {\n    ${selector.arbitrarySelector} {\n        ${cssContentStr}\n    }\n}`;
                } else if (nestedSelector) {
                    // Handle nested selectors (variants ending with &)
                    // Check if CSS is a full block (contains nested blocks like @starting-style)
                    const isFullBlock = selectorInfo && selectorInfo.fullBlock !== undefined ? selectorInfo.fullBlock :
                        (cssContentStr.includes('@starting-style') ||
                            cssContentStr.includes('@media') ||
                            cssContentStr.includes('@supports') ||
                            (cssContentStr.includes('{') && cssContentStr.includes('}')));

                    // Regular selector or contextual replacement using original selector info
                    if (selectorInfo && selectorInfo.selector) {
                        // If the original selector contains :where(), don't try to modify it
                        if (selectorInfo.selector.includes(':where(')) {
                            // For :where() selectors, generate individual class selector
                            if (isFullBlock) {
                                const resolvedCss = replaceAmpersandInSelectors(cssContentStr, selector);
                                rule = `${selector} {\n    ${nestedSelector} {\n${resolvedCss}\n    }\n}`;
                            } else {
                                rule = `${selector} {\n    ${nestedSelector} {\n        ${cssContentStr}\n    }\n}`;
                            }
                        } else {
                            // For other contextual selectors, do the replacement
                            const contextualRe = new RegExp(`\\.${baseClass}(?=[^a-zA-Z0-9_-]|$)`);
                            let contextual = selectorInfo.selector.replace(contextualRe, selector);
                            if (contextual === selectorInfo.selector) {
                                // Fallback when base token not directly present
                                contextual = `${selectorInfo.selector}${selector}`;
                            }
                            if (isFullBlock) {
                                const resolvedCss = replaceAmpersandInSelectors(cssContentStr, contextual);
                                rule = `${contextual} {\n    ${nestedSelector} {\n${resolvedCss}\n    }\n}`;
                            } else {
                                rule = `${contextual} {\n    ${nestedSelector} {\n        ${cssContentStr}\n    }\n}`;
                            }
                        }
                    } else {
                        if (isFullBlock) {
                            const resolvedCss = replaceAmpersandInSelectors(cssContentStr, selector);
                            rule = `${selector} {\n    ${nestedSelector} {\n${resolvedCss}\n    }\n}`;
                        } else {
                            rule = `${selector} {\n    ${nestedSelector} {\n        ${cssContentStr}\n    }\n}`;
                        }
                    }
                } else {
                    // Check if CSS is a full block (contains nested blocks like @starting-style)
                    // Use selectorInfo.fullBlock if available, otherwise check CSS content
                    const isFullBlock = selectorInfo && selectorInfo.fullBlock !== undefined ? selectorInfo.fullBlock :
                        (cssContentStr.includes('@starting-style') ||
                            cssContentStr.includes('@media') ||
                            cssContentStr.includes('@supports') ||
                            (cssContentStr.includes('{') && cssContentStr.includes('}')));

                    // Regular selector or contextual replacement using original selector info
                    if (selectorInfo && selectorInfo.selector) {
                        // If the original selector contains :where(), don't try to modify it
                        // Instead, generate a separate rule for this specific class
                        // This prevents issues where :where(.row, .col) would become :where(.row, .!col)
                        // with !important applied to all classes
                        if (selectorInfo.selector.includes(':where(')) {
                            // For :where() selectors, generate individual class selector
                            // This ensures !important is only applied to the specific class
                            if (isFullBlock) {
                                // Full block CSS includes nested content with & references
                                // Replace & in selectors with the actual selector (handles all selector contexts)
                                const resolvedCss = replaceAmpersandInSelectors(cssContentStr, selector);
                                rule = `${selector} {\n${resolvedCss}\n}`;
                            } else {
                                rule = `${selector} { ${cssContentStr} }`;
                            }
                        } else {
                            // For other contextual selectors, do the replacement
                            const contextualRe = new RegExp(`\\.${baseClass}(?=[^a-zA-Z0-9_-]|$)`);
                            let contextual = selectorInfo.selector.replace(contextualRe, selector);
                            if (contextual === selectorInfo.selector) {
                                // Fallback when base token not directly present
                                contextual = `${selectorInfo.selector}${selector}`;
                            }
                            if (isFullBlock) {
                                // Replace & in selectors with the contextual selector (handles all selector contexts)
                                const resolvedCss = replaceAmpersandInSelectors(cssContentStr, contextual);
                                rule = `${contextual} {\n${resolvedCss}\n}`;
                            } else {
                                rule = `${contextual} { ${cssContentStr} }`;
                            }
                        }
                    } else {
                        if (isFullBlock) {
                            // Replace & in selectors with the actual selector (handles all selector contexts)
                            const resolvedCss = replaceAmpersandInSelectors(cssContentStr, selector);
                            rule = `${selector} {\n${resolvedCss}\n}`;
                        } else {
                            rule = `${selector} { ${cssContentStr} }`;
                        }
                    }
                }

                let finalRule;
                if (hasMediaQuery) {
                    // Wrap once for responsive variants unless the rule already contains @media
                    if (typeof rule === 'string' && rule.trim().startsWith('@media')) {
                        finalRule = rule;
                    } else {
                        finalRule = wrapAtRules(atRules, rule);
                    }
                } else {
                    finalRule = rule;
                }

                if (!generatedRules.has(finalRule)) {
                    emit(finalRule, 2, atRuleOrder(parsed.variants), parsed, variantClass);
                    generatedRules.add(finalRule);
                }
            }
        };

        // Generate utilities for each custom class that's actually used
        for (const [className, cssOrSelector] of this.customUtilities.entries()) {
            // Normalize class name: if it starts with !, extract the base name
            const hasImportantPrefix = className.startsWith('!');
            const baseClassName = hasImportantPrefix ? className.slice(1) : className;

            // Check if this specific utility class is actually used (including variants and important)
            const isUsed = usedClasses.some(cls => {
                // Parse the class to extract the base utility name
                const parsed = this.parseClassName(cls);
                const baseClass = parsed.baseClass;

                // Check both normal and important versions
                return baseClass === className ||
                    baseClass === baseClassName ||
                    baseClass === '!' + baseClassName ||
                    (baseClass.startsWith('!') && baseClass.slice(1) === baseClassName);
            });

            if (isUsed) {
                // Normalize CSS: if className has ! prefix, the CSS should already have !important
                // But we need to pass the base class name to generateUtility
                let normalizedCss = cssOrSelector;
                if (typeof cssOrSelector === 'string') {
                    normalizedCss = cleanCssString(cssOrSelector);
                } else if (Array.isArray(cssOrSelector)) {
                    // For arrays, we'll handle each entry separately below
                } else if (cssOrSelector && cssOrSelector.css) {
                    // Ensure we extract the CSS string, not an object
                    const extracted = typeof cssOrSelector.css === 'string' ? cssOrSelector.css :
                        (cssOrSelector.css && typeof cssOrSelector.css === 'object' && cssOrSelector.css.css ? cssOrSelector.css.css :
                            String(cssOrSelector.css));
                    normalizedCss = cleanCssString(extracted);
                } else {
                    // Fallback: convert to string
                    normalizedCss = cleanCssString(String(cssOrSelector));
                }

                // Generate utility with base class name (without !)
                // The CSS already has !important if className started with !
                if (typeof cssOrSelector === 'string') {
                    slot = utilitySlot(1, normalizedCss, baseClassName);
                    generateUtility(baseClassName, normalizedCss, null);
                } else if (Array.isArray(cssOrSelector)) {
                    for (let ai = 0; ai < cssOrSelector.length; ai++) {
                        const entry = cssOrSelector[ai];
                        if (entry && entry.css && entry.selector) {
                            // Ensure entry.css is a string (not an object)
                            const extracted = typeof entry.css === 'string' ? entry.css :
                                (entry.css && typeof entry.css === 'object' && entry.css.css ? entry.css.css :
                                    String(entry.css));
                            const entryCss = cleanCssString(extracted);
                            slot = utilitySlot(1, entryCss, baseClassName, ai);

                            generateUtility(baseClassName, entryCss, {
                                selector: entry.selector,
                                fullBlock: entry.fullBlock || false
                            });
                        }
                    }
                } else if (cssOrSelector && cssOrSelector.css && cssOrSelector.selector) {
                    // Ensure cssOrSelector.css is a string (not an object)
                    const extracted = typeof cssOrSelector.css === 'string' ? cssOrSelector.css :
                        (cssOrSelector.css && typeof cssOrSelector.css === 'object' && cssOrSelector.css.css ? cssOrSelector.css.css :
                            String(cssOrSelector.css));
                    const selectorCss = cleanCssString(extracted);

                    slot = utilitySlot(1, selectorCss, baseClassName);
                    generateUtility(baseClassName, selectorCss, {
                        selector: cssOrSelector.selector,
                        fullBlock: cssOrSelector.fullBlock || false
                    });
                }
            }
        }

        if (responsiveDisplay.length) {
            const seen = new Set(responsiveDisplay.map(e => e.cls));
            const all = responsiveDisplay.concat(tailwindResponsiveDisplay(usedClasses).filter(e => !seen.has(e.cls)));
            all.sort((a, b) => a.rank - b.rank || (a.cls < b.cls ? -1 : a.cls > b.cls ? 1 : 0));
            for (const e of all) {
                const own = `.${escapeClassName(e.cls)}`;
                const rule = `${e.media} { ${own}${own} { display: ${e.css} } }`;
                if (generatedRules.has(rule)) continue;
                generatedRules.add(rule);
                slot = utilitySlot(2, '', e.cls);
                emit(rule, 2, [BREAKPOINT_ORDER * ORDER_STEP + e.rank, NO_RANK, NO_RANK], null, e.cls);
            }
        }

        return flushEntries(out, rulesOut, keysOut);
    } catch (error) {
        console.error('Error generating custom utilities:', error);
        return '';
    }
};

// Rules + order keys for theme and custom utilities, in sheet order (base, then at-rules in Tailwind variant order).
// Full compile, incremental apply, cache text and the node bake all write this order.
TailwindCompiler.prototype.generateOrderedUtilities = function (themeCss, usedData) {
    const data = Object.assign({}, usedData, { rulesOut: [], keysOut: [] });
    this.generateUtilitiesFromVars(themeCss, data);
    this.generateCustomUtilities(data);
    return sortEntries(data.rulesOut.map((rule, i) => ({ rule, key: data.keysOut[i] })));
};

TailwindCompiler.prototype.orderedUtilitiesCss = function (entries) {
    return entries.map(e => e.rule).join('\n\n');
};

// ---- Incremental apply: new rules go in through CSSOM, never a whole-sheet rewrite ----
// Entries mirror the layer's cssRules 1:1, each keyed by where a full regen would emit it
// (see ruleKey); deltas are inserted at that index.

const utilitiesCssFrom = (applied) => `@layer utilities {\n${applied.entries.map(e => e.rule).join('\n\n')}\n}`;
const isAtRule = (rule) => rule.trim().startsWith('@');

function compareKeys(a, b) {
    for (let i = 0; i < a.length; i++) {
        if (a[i] === b[i]) continue;
        return typeof a[i] === 'string' ? compareNames(a[i], b[i]) : a[i] - b[i];
    }
    return 0;
}

// Total order: key, then rule text
function compareEntries(a, b) {
    return compareKeys(a.key, b.key) || (a.rule < b.rule ? -1 : a.rule > b.rule ? 1 : 0);
}

TailwindCompiler.prototype.compareUtilityEntries = function (a, b) { return compareEntries(a, b); };

// Tailwind's candidate compare: digit runs by value
function compareNames(a, b) {
    const n = Math.min(a.length, b.length);
    for (let i = 0; i < n; i++) {
        let x = a.charCodeAt(i), y = b.charCodeAt(i);
        if (x >= 48 && x <= 57 && y >= 48 && y <= 57) {
            let ea = i + 1, eb = i + 1;
            while (ea < a.length && (x = a.charCodeAt(ea)) >= 48 && x <= 57) ea++;
            while (eb < b.length && (y = b.charCodeAt(eb)) >= 48 && y <= 57) eb++;
            const da = a.slice(i, ea), db = b.slice(i, eb);
            const d = Number(da) - Number(db);
            if (d) return d;
            if (da !== db) return da < db ? -1 : 1;
            if (ea !== eb) return ea - eb;
            i = ea - 1;
            continue;
        }
        if (x !== y) return x - y;
    }
    return a.length - b.length;
}

// Raw rules + order keys for a class set, as a full regen would emit them
TailwindCompiler.prototype.generateKeyedUtilities = function (themeCss, classes) {
    return this.generateOrderedUtilities(themeCss, { classes, variableSuffixes: [] });
};

TailwindCompiler.prototype.utilitiesLayerRule = function () {
    const sheet = this.styleElement && this.styleElement.sheet;
    if (!sheet || typeof CSSLayerBlockRule === 'undefined') return null;
    try {
        for (const rule of sheet.cssRules) {
            if (rule instanceof CSSLayerBlockRule && rule.name === 'utilities') return rule;
        }
    } catch (e) { }
    return null;
};

// Entries must match the parsed sheet rule-for-rule, or deltas could land at the wrong index
TailwindCompiler.prototype.entriesMatchSheet = function (entries) {
    const layer = this.utilitiesLayerRule();
    if (!layer || layer.cssRules.length !== entries.length) return false;
    for (let i = 0; i < entries.length; i++) {
        if (!(layer.cssRules[i] instanceof CSSStyleRule) !== !!entries[i].key[0]) return false;
    }
    return true;
};

// Replacing a sheet's text restyles the document, so the same rules aren't written twice
// (a returning visit replays them from cache). Inserted rules don't show in the text: check the sheet too
TailwindCompiler.prototype.writeUtilities = function (css, entries) {
    if (this.styleElement.textContent === css && this.entriesMatchSheet(entries)) return;
    this.styleElement.textContent = css;
};

// After a full write: remember its rules so later compiles can insert beside them
TailwindCompiler.prototype.recordAppliedUtilities = function (entries, themeCss, compiledClasses) {
    this._applied = null;
    if (window.__manifestRender === true || !this.entriesMatchSheet(entries)) return;
    this._applied = {
        themeKey: this.lastThemeKey,
        themeCss,           // deltas generate against this theme
        entries,
        rules: new Set(entries.map(e => e.rule)),
        classes: new Set(compiledClasses), // only what this write covered
        dirty: false        // inserted rules not yet in textContent
    };
};

// Moving <style> rebuilds its sheet from textContent: write inserted rules back first
TailwindCompiler.prototype.resyncUtilitiesText = function () {
    const applied = this._applied;
    if (!applied || !applied.dirty) return;
    applied.dirty = false;
    this.styleElement.textContent = utilitiesCssFrom(applied);
    if (!this.entriesMatchSheet(applied.entries)) this._applied = null;
};

// Prerender snapshots read #manifest-styles text, so render passes always rewrite it
TailwindCompiler.prototype.canCompileDelta = function () {
    return !!this._applied && window.__manifestRender !== true && !!this.utilitiesLayerRule();
};

// Generate only never-compiled classes and insert each rule where a full regen would put it.
// Returns false when a full compile must decide (display block, shipped at-rule partners, parser splits).
TailwindCompiler.prototype.compileDelta = function (themeCss) {
    const applied = this._applied;
    const candidates = [];
    for (const cls of this.dynamicClassCache) if (!applied.classes.has(cls)) candidates.push(cls);
    // A shipped at-rule variant arriving beside our own rules may need re-emitting after a bare partner: full regen decides
    if (this.staticUtilitiesCoveredClasses && applied.entries.length &&
        candidates.some(c => this.isAtRuleVariantClass(c) && this.isClassCovered(c))) return false;
    const classes = this.filterStaticallyCoveredClasses(candidates);
    // Tailwind display classes at a breakpoint join the display block, which only a full regen emits
    if (tailwindResponsiveDisplay(classes).length) return false;
    const fresh = classes.length ? this.generateKeyedUtilities(themeCss, classes).filter(e => !applied.rules.has(e.rule)) : [];
    // The display block's contents depend on every used class: a new block rule means a full regen
    if (fresh.some(e => e.key[KEY_SECTION] === 2)) return false;
    const entries = applied.entries;

    // Place every rule first
    const plan = [];
    for (const e of fresh) {
        let lo = 0, hi = entries.length;
        while (lo < hi) { const mid = (lo + hi) >> 1; if (compareEntries(entries[mid], e) <= 0) lo = mid + 1; else hi = mid; }
        plan.push({ e, at: lo });
    }
    for (const cls of candidates) applied.classes.add(cls);
    if (!plan.length) return true;

    const layer = this.utilitiesLayerRule();
    try {
        // Insert in key order; each insert shifts later indices by one
        plan.sort((x, y) => compareEntries(x.e, y.e));
        plan.forEach((q, n) => {
            layer.insertRule(q.e.rule, q.at + n);
            entries.splice(q.at + n, 0, q.e);
            applied.rules.add(q.e.rule);
        });
    } catch (err) {
        // A rule the parser splits or drops: the planned indices no longer hold
        this._applied = null;
        return false;
    }
    applied.dirty = true;
    this.schedulePersistentSave(themeCss);
    return true;
};

// Coalesce cache writes: localStorage serialisation is too slow to run per compile
TailwindCompiler.prototype.schedulePersistentSave = function (themeCss) {
    clearTimeout(this._persistTimer);
    const save = () => {
        if (!this._applied) return;
        const classesHash = Array.from(this.dynamicClassCache).sort().join(',');
        const themeHash = this.generateThemeHash(themeCss);
        this.cache.set(`${classesHash}-${themeHash}`, {
            css: utilitiesCssFrom(this._applied),
            timestamp: Date.now(),
            themeHash
        });
        this.savePersistentCache();
    };
    this._persistTimer = setTimeout(window.ManifestPending?.background?.(save) ?? save, 1000);
};

// Helper function to filter critical utilities that are already in layer utilities
TailwindCompiler.prototype.filterCriticalUtilities = function(criticalText, layerUtilities) {
    if (!criticalText || !layerUtilities) return '';
    
    // Extract base class names from layer utilities (including variants)
    const layerClassMatches = layerUtilities.match(/\.([a-zA-Z0-9_:!\\-]+)\s*{/g) || [];
    const layerClasses = new Set();
    
    for (const match of layerClassMatches) {
        // Remove escaping and extract class name
        const className = match.replace(/^\./, '').replace(/\s*{.*$/, '').replace(/\\/g, '');
        // Extract base class name (last part after colons for variants)
        const parts = className.split(':');
        const baseClass = parts.length > 1 ? parts[parts.length - 1] : className;
        // Remove ! prefix if present
        const cleanBase = baseClass.startsWith('!') ? baseClass.slice(1) : baseClass;
        layerClasses.add(cleanBase);
    }
    
    // Filter critical CSS to exclude utilities already in layer
    const criticalLines = criticalText.split('\n');
    const filteredCritical = [];
    let inRule = false;
    let currentRule = '';
    let ruleClass = '';
    
    for (const line of criticalLines) {
        // Check if line starts a new rule
        const ruleMatch = line.match(/^\.([a-zA-Z0-9_:!\\-]+)\s*{/);
        if (ruleMatch) {
            // Save previous rule if it wasn't filtered
            if (currentRule) {
                const prevBaseClass = ruleClass.replace(/\\/g, '').split(':').pop().replace(/^!/, '');
                if (!layerClasses.has(prevBaseClass)) {
                    filteredCritical.push(currentRule);
                }
            }
            // Start new rule
            ruleClass = ruleMatch[1];
            currentRule = line;
            inRule = true;
        } else if (inRule) {
            currentRule += '\n' + line;
            if (line.trim() === '}') {
                // End of rule - check if we should keep it
                const baseClass = ruleClass.replace(/\\/g, '').split(':').pop().replace(/^!/, '');
                if (!layerClasses.has(baseClass)) {
                    filteredCritical.push(currentRule);
                }
                currentRule = '';
                ruleClass = '';
                inRule = false;
            }
        } else {
            // Not in a rule, keep as-is (comments, etc.)
            filteredCritical.push(line);
        }
    }
    
    // Add any remaining rule
    if (currentRule) {
        const baseClass = ruleClass.replace(/\\/g, '').split(':').pop().replace(/^!/, '');
        if (!layerClasses.has(baseClass)) {
            filteredCritical.push(currentRule);
        }
    }
    
    return filteredCritical.join('\n').trim();
};

// Nothing left to generate over the shipped sheets: drop boot-time guesses (sync/critical/cache)
// so no bare rule sits after the sheets' breakpoint rules
TailwindCompiler.prototype.clearStaleUtilityPatches = function () {
    if (!this.staticUtilitiesCoveredClasses) return;
    this._applied = null;
    if (this.styleElement) this.styleElement.textContent = '';
    if (this.criticalStyleElement && this.criticalStyleElement.parentNode) {
        this.criticalStyleElement.parentNode.removeChild(this.criticalStyleElement);
        this.criticalStyleElement = null;
    }
};

// Boot-time guesses are unlayered and beat every layered variant: drop them once real rules cover the page
TailwindCompiler.prototype.dropCriticalStyles = function () {
    if (!this.criticalStyleElement) return;
    requestAnimationFrame(() => requestAnimationFrame(() => {
        if (this.criticalStyleElement && this.criticalStyleElement.parentNode) {
            this.criticalStyleElement.parentNode.removeChild(this.criticalStyleElement);
            this.criticalStyleElement = null;
        }
        this.ensureUtilityStylesLast();
    }));
};

// Nothing to generate yet: arm delta on an empty layer so later classes insert, not regenerate
TailwindCompiler.prototype.armEmptyDelta = function (themeCss, classes) {
    if (!this.styleElement) return;
    // A replayed cache sheet stays until the next full write replaces it
    if (!this.staticUtilitiesCoveredClasses && this.styleElement.textContent.trim()) return;
    this._applied = null;
    this.styleElement.textContent = '@layer utilities {\n}';
    this.recordAppliedUtilities([], themeCss, classes);
};

// Main compilation method
TailwindCompiler.prototype.compile = async function () {
    if (this.usesStaticPrerenderUtilities) {
        // Static utilities shipped with the page — nothing to compile.
        if (!window.__manifestUtilitiesReady) {
            window.__manifestUtilitiesReady = true;
            window.dispatchEvent(new CustomEvent('manifest:utilities-ready'));
        }
        return;
    }

    const compileStart = performance.now();

    try {
        // Throttled or busy: don't DROP the request — queue exactly one retry
        // so late-discovered classes (md: variants on swapped-in components)
        // always get compiled. The pending counter lets manifest:ready and the
        // prerenderer's settle hold until utilities are actually current.
        const now = Date.now();
        if (now - this.lastCompileTime < this.minCompileInterval || this.isCompiling) {
            if (!this._retryQueued) {
                this._retryQueued = true;
                window.__manifestUtilitiesPending = (window.__manifestUtilitiesPending || 0) + 1;
                setTimeout(() => {
                    this._retryQueued = false;
                    window.__manifestUtilitiesPending = Math.max(0, (window.__manifestUtilitiesPending || 1) - 1);
                    this.compile();
                }, this.minCompileInterval + 50);
            }
            return;
        }
        this.lastCompileTime = now;
        this.isCompiling = true;
        this.quietClasses.clear(); // this compile covers them
        window.__manifestUtilitiesPending = (window.__manifestUtilitiesPending || 0) + 1;
        this._compileCounted = true;

        // On first run, scan static classes and CSS variables
        if (!this.hasScannedStatic) {
            await this.scanStaticClasses();

            // Wait for the static utilities sheet's covered-class read to
            // settle (capped at 2s in detectStaticUtilitiesSheet) so this
            // first compile decision isn't a guess — see static.js.
            if (this.staticUtilitiesReady) await this.staticUtilitiesReady;

            // Fetch CSS content once for initial compilation
            const themeCss = await this.fetchThemeContent();
            if (themeCss) {
                // Extract custom utilities. Framework CSS is scanned too so the
                // generator can emit variants of semantic classes (md:row,
                // hover:brand); base forms are suppressed in generateCustomUtilities.
                const discoveredCustomUtilities = this.extractCustomUtilities(themeCss);
                for (const [name, value] of discoveredCustomUtilities.entries()) {
                    this.customUtilities.set(name, value);
                }

                const variables = this.extractThemeVariables(themeCss);
                for (const [name, value] of variables.entries()) {
                    this.currentThemeVars.set(name, value);
                }

                // Generate utilities for all static classes (minus anything the
                // static utilities sheet already covers).
                const staticUsedData = {
                    classes: this.filterStaticallyCoveredClasses(Array.from(this.staticClassCache)),
                    variableSuffixes: []
                };
                // Process static classes for variable suffixes
                for (const cls of this.staticClassCache) {
                    const parts = cls.split(':');
                    const baseClass = parts[parts.length - 1];
                    const classParts = baseClass.split('-');
                    if (classParts.length > 1) {
                        staticUsedData.variableSuffixes.push(classParts.slice(1).join('-'));
                    }
                }

                const staticEntries = this.generateOrderedUtilities(themeCss, staticUsedData);
                const allUtilities = this.orderedUtilitiesCss(staticEntries);

                if (allUtilities) {
                    const finalCss = `@layer utilities {\n${allUtilities}\n}`;

                    this._applied = null; // a move below must not write the previous delta state back
                    this.writeUtilities(finalCss, staticEntries);
                    this.ensureUtilityStylesLast();
                    this.scheduleEnsureUtilityStylesLast();

                    // Remove critical style element entirely after compilation
                    // Use requestAnimationFrame to ensure styles are painted before removing
                    requestAnimationFrame(() => {
                        requestAnimationFrame(() => {
                            // Double RAF ensures paint has occurred
                            if (this.criticalStyleElement && this.criticalStyleElement.parentNode) {
                                this.criticalStyleElement.parentNode.removeChild(this.criticalStyleElement);
                                this.criticalStyleElement = null;
                            }
                            this.ensureUtilityStylesLast();
                        });
                    });
                    this.lastClassesHash = staticUsedData.classes.sort().join(',');
                    this.recordAppliedUtilities(staticEntries, themeCss, []);

                    // Save to cache for next page load
                    const themeHash = this.generateThemeHash(themeCss);
                    const cacheKey = `${this.lastClassesHash}-${themeHash}`;
                    this.cache.set(cacheKey, {
                        css: finalCss,
                        timestamp: Date.now(),
                        themeHash: themeHash
                    });
                    this.savePersistentCache();
                } else {
                    this.clearStaleUtilityPatches();
                    this.armEmptyDelta(themeCss, []);
                }
            }

            this.hasInitialized = true;
            this.isCompiling = false;
            return;
        }

        // Theme unchanged since the last full write: insert only the new classes
        let prefetchedTheme = null;
        if (this.canCompileDelta()) {
            prefetchedTheme = await this.fetchThemeContent();
            if (prefetchedTheme && this.lastThemeKey === this._applied.themeKey && this.compileDelta(this._applied.themeCss)) {
                this.dropCriticalStyles();
                return;
            }
        }

        // For subsequent compilations, check for new dynamic classes
        const usedData = this.getUsedClasses();
        const dynamicClasses = Array.from(this.dynamicClassCache);

        // Create a hash of current dynamic classes to detect changes
        const dynamicClassesHash = dynamicClasses.sort().join(',');

        // Check if dynamic classes have actually changed
        if (dynamicClassesHash !== this.lastClassesHash || !this.hasInitialized) {
            // Fetch CSS content for dynamic compilation
            const themeCss = prefetchedTheme || await this.fetchThemeContent();
            if (!themeCss) {
                this.isCompiling = false;
                return;
            }

            // Update custom utilities cache if needed
            const discoveredCustomUtilities = this.extractCustomUtilities(themeCss);
            for (const [name, value] of discoveredCustomUtilities.entries()) {
                this.customUtilities.set(name, value);
            }

            // Check for variable changes
            const variables = this.extractThemeVariables(themeCss);
            let hasVariableChanges = false;
            for (const [name, value] of variables.entries()) {
                const currentValue = this.currentThemeVars.get(name);
                if (currentValue !== value) {
                    hasVariableChanges = true;
                    this.currentThemeVars.set(name, value);
                }
            }

            // Generate utilities for all classes (static + dynamic) if needed
            if (hasVariableChanges || dynamicClassesHash !== this.lastClassesHash) {

                const entries = this.generateOrderedUtilities(themeCss, usedData);
                const allUtilities = this.orderedUtilitiesCss(entries);

                if (allUtilities) {
                    const finalCss = `@layer utilities {\n${allUtilities}\n}`;

                    this._applied = null; // a move below must not write the previous delta state back
                    this.writeUtilities(finalCss, entries);
                    this.ensureUtilityStylesLast();
                    this.scheduleEnsureUtilityStylesLast();

                    // Remove critical style element entirely after compilation
                    // Use requestAnimationFrame to ensure styles are painted before removing
                    requestAnimationFrame(() => {
                        requestAnimationFrame(() => {
                            // Double RAF ensures paint has occurred
                            if (this.criticalStyleElement && this.criticalStyleElement.parentNode) {
                                this.criticalStyleElement.parentNode.removeChild(this.criticalStyleElement);
                                this.criticalStyleElement = null;
                            }
                            this.ensureUtilityStylesLast();
                        });
                    });
                    this.lastClassesHash = dynamicClassesHash;
                    this.recordAppliedUtilities(entries, themeCss, dynamicClasses);
                    // Classes that arrived during the await above still need a pass
                    if (this.dynamicClassCache.size > dynamicClasses.length) this.compile();

                    // Save to cache for next page load
                    const themeHash = this.generateThemeHash(themeCss);
                    const cacheKey = `${this.lastClassesHash}-${themeHash}`;
                    this.cache.set(cacheKey, {
                        css: finalCss,
                        timestamp: Date.now(),
                        themeHash: themeHash
                    });
                    this.savePersistentCache();
                } else {
                    this.clearStaleUtilityPatches();
                    this.lastClassesHash = dynamicClassesHash;
                    this.armEmptyDelta(themeCss, dynamicClasses);
                }
            } else {
                this._applied = null; // theme text moved: order keys are stale until the next full write
            }
        }

    } catch (error) {
        console.error('[Manifest Utilities] Error compiling Tailwind CSS:', error);
    } finally {
        this.isCompiling = false;
        if (this._compileCounted) {
            this._compileCounted = false;
            window.__manifestUtilitiesPending = Math.max(0, (window.__manifestUtilitiesPending || 1) - 1);
            if (!window.__manifestUtilitiesPending) {
                window.dispatchEvent(new CustomEvent('manifest:utilities-idle'));
            }
        }
        // First-compile settle signal for the manifest:ready coordinator.
        if (!window.__manifestUtilitiesReady) {
            window.__manifestUtilitiesReady = true;
            window.dispatchEvent(new CustomEvent('manifest:utilities-ready'));
        }
    }
};

