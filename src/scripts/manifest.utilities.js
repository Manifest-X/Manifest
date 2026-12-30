/* manifest.utilities.js — built from scripts/utilities/ */

(function () {

// Tailwind custom variants (browser engine, node bake, render CLI)
const TAILWIND_CUSTOM_VARIANTS = [
    '@custom-variant touch (@media (pointer: coarse));',
    '@custom-variant cursor (@media (pointer: fine) and (hover: hover));',
    '@custom-variant pointer (@media (any-pointer: fine));',
    '@custom-variant mac (&:where([data-os="macos"] *));',
    '@custom-variant windows (&:where([data-os="windows"] *));',
    '@custom-variant linux (&:where([data-os="linux"] *));',
    '@custom-variant ios (&:where([data-os="ios"] *));',
    '@custom-variant android (&:where([data-os="android"] *));',
    '@custom-variant apple (&:where([data-os="macos"] *, [data-os="ios"] *));',
    '@custom-variant online (&:where([data-online="true"] *));',
    '@custom-variant offline (&:where([data-online="false"] *));',
    '@custom-variant standalone (&:where([data-standalone] *));',
    '@custom-variant native (&:where([data-native] *));',
    '@custom-variant web (&:where(html:not([data-native]) *));'
];
const TAILWIND_DARK_VARIANT = '@custom-variant dark (&:where(.dark, .dark *));';
const AUTHOR_DARK_RE = /@custom-variant\s+dark[\s({]/;

// Engine entry CSS for a page with no author text/tailwindcss blocks (the bake's input; the browser engine's equivalent)
const TAILWIND_ENGINE_INPUT = `@layer theme, base, components, utilities;\n@import "tailwindcss/theme" layer(theme);\n@import "tailwindcss/utilities" layer(utilities);\n${[...TAILWIND_CUSTOM_VARIANTS, TAILWIND_DARK_VARIANT].join('\n')}\n`;

// Seed: "<engine version>:<FNV-1a of the input and the bundled engine file's hash, base 36>"
function tailwindSeed(version, input = TAILWIND_ENGINE_INPUT, engineHash = '') {
    if (typeof version !== 'string' || !version || typeof input !== 'string' || typeof engineHash !== 'string' || !engineHash) return null;
    const text = `${input}\u0000${engineHash}`;
    let h = 0x811c9dc5;
    for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193);
    return `${version}:${(h >>> 0).toString(36)}`;
}


// Utility generators
// Functions that generate CSS utilities from CSS variable suffixes

function createUtilityGenerators() {
    return {
        'color-': (suffix, value) => {
            const utilities = [];
            const addUtility = (prefix, property, baseValue) => {
                utilities.push([`${prefix}-${suffix}`, `${property}: ${baseValue}`]);
            };
            addUtility('text', 'color', value);
            addUtility('bg', 'background-color', value);
            addUtility('border', 'border-color', value);
            addUtility('outline', 'outline-color', value);
            addUtility('ring', 'box-shadow', `0 0 0 1px ${value}`);
            addUtility('fill', 'fill', value);
            addUtility('stroke', 'stroke', value);
            addUtility('decoration', 'text-decoration-color', value);
            addUtility('accent', 'accent-color', value);
            addUtility('caret', 'caret-color', value);
            utilities.push([`from-${suffix}`, `--tw-gradient-from: ${value}; --tw-gradient-stops: var(--tw-gradient-via-stops)`]);
            utilities.push([`via-${suffix}`, `--tw-gradient-via: ${value}; --tw-gradient-stops: var(--tw-gradient-via-stops)`]);
            utilities.push([`to-${suffix}`, `--tw-gradient-to: ${value}; --tw-gradient-stops: var(--tw-gradient-via-stops)`]);
            return utilities;
        },
        'background-image-': (suffix, value) => [
            [`bg-${suffix}`, `background-image: ${value}`]
        ],
        'font-': (suffix, value) => [
            [`font-${suffix}`, `font-family: ${value}`]
        ],
        'text-': (suffix, value) => [
            [`text-${suffix}`, `font-size: ${value}`]
        ],
        'font-weight-': (suffix, value) => [
            [`font-${suffix}`, `font-weight: ${value}`]
        ],
        'tracking-': (suffix, value) => [
            [`tracking-${suffix}`, `letter-spacing: ${value}`]
        ],
        'leading-': (suffix, value) => [
            [`leading-${suffix}`, `line-height: ${value}`]
        ],
        'breakpoint-': (suffix, value) => [
            [`@${suffix}`, `@media (min-width: ${value})`]
        ],
        'container-': (suffix, value) => [
            [`container-${suffix}`, `max-width: ${value}`],
            [`@container-${suffix}`, `@container (min-width: ${value})`]
        ],
        'spacing-': (suffix, value) => [
            [`gap-${suffix}`, `gap: ${value}`],
            [`p-${suffix}`, `padding: ${value}`],
            [`px-${suffix}`, `padding-left: ${value}; padding-right: ${value}`],
            [`py-${suffix}`, `padding-top: ${value}; padding-bottom: ${value}`],
            [`m-${suffix}`, `margin: ${value}`],
            [`mx-${suffix}`, `margin-left: ${value}; margin-right: ${value}`],
            [`my-${suffix}`, `margin-top: ${value}; margin-bottom: ${value}`],
            [`space-x-${suffix}`, `> * + * { margin-left: ${value}; }`],
            [`space-y-${suffix}`, `> * + * { margin-top: ${value}; }`],
            [`max-w-${suffix}`, `max-width: ${value}`],
            [`max-h-${suffix}`, `max-height: ${value}`],
            [`min-w-${suffix}`, `min-width: ${value}`],
            [`min-h-${suffix}`, `min-height: ${value}`],
            [`w-${suffix}`, `width: ${value}`],
            [`h-${suffix}`, `height: ${value}`]
        ],
        'radius-': (suffix, value) => [
            [`rounded-${suffix}`, `border-radius: ${value}`]
        ],
        'shadow-': (suffix, value) => [
            [`shadow-${suffix}`, `box-shadow: ${value}`]
        ],
        'inset-shadow-': (suffix, value) => [
            [`inset-shadow-${suffix}`, `box-shadow: inset ${value}`]
        ],
        'drop-shadow-': (suffix, value) => [
            [`drop-shadow-${suffix}`, `filter: drop-shadow(${value})`]
        ],
        'blur-': (suffix, value) => [
            [`blur-${suffix}`, `filter: blur(${value})`]
        ],
        'perspective-': (suffix, value) => [
            [`perspective-${suffix}`, `perspective: ${value}`]
        ],
        'aspect-': (suffix, value) => [
            [`aspect-${suffix}`, `aspect-ratio: ${value}`]
        ],
        'ease-': (suffix, value) => [
            [`ease-${suffix}`, `transition-timing-function: ${value}`]
        ],
        'animate-': (suffix, value) => [
            [`animate-${suffix}`, `animation: ${value}`]
        ],
        'border-width-': (suffix, value) => [
            [`border-${suffix}`, `border-width: ${value}`]
        ],
        'border-style-': (suffix, value) => [
            [`border-${suffix}`, `border-style: ${value}`]
        ],
        'outline-': (suffix, value) => [
            [`outline-${suffix}`, `outline-color: ${value}`]
        ],
        'outline-width-': (suffix, value) => [
            [`outline-${suffix}`, `outline-width: ${value}`]
        ],
        'outline-style-': (suffix, value) => [
            [`outline-${suffix}`, `outline-style: ${value}`]
        ],
        'ring-': (suffix, value) => [
            [`ring-${suffix}`, `box-shadow: 0 0 0 ${value} var(--color-ring)`]
        ],
        'ring-offset-': (suffix, value) => [
            [`ring-offset-${suffix}`, `--tw-ring-offset-width: ${value}`]
        ],
        'divide-': (suffix, value) => [
            [`divide-${suffix}`, `border-color: ${value}`]
        ],
        'accent-': (suffix, value) => [
            [`accent-${suffix}`, `accent-color: ${value}`]
        ],
        'caret-': (suffix, value) => [
            [`caret-${suffix}`, `caret-color: ${value}`]
        ],
        'decoration-': (suffix, value) => [
            [`decoration-${suffix}`, `text-decoration-color: ${value}`]
        ],
        'placeholder-': (suffix, value) => [
            [`placeholder-${suffix}`, `&::placeholder { color: ${value} }`]
        ],
        'selection-': (suffix, value) => [
            [`selection-${suffix}`, `&::selection { background-color: ${value} }`]
        ],
        'scrollbar-': (suffix, value) => [
            [`scrollbar-${suffix}`, `scrollbar-color: ${value}`]
        ]
    };
}



// Variants and variant groups
// CSS selector mappings for Tailwind variants

function createVariants() {
    return {
        // State variants
        'hover': ':hover',
        'focus': ':focus',
        'focus-visible': ':focus-visible',
        'focus-within': ':focus-within',
        'active': ':active',
        'visited': ':visited',
        'target': ':target',
        'first': ':first-child',
        'last': ':last-child',
        'only': ':only-child',
        'odd': ':nth-child(odd)',
        'even': ':nth-child(even)',
        'first-of-type': ':first-of-type',
        'last-of-type': ':last-of-type',
        'only-of-type': ':only-of-type',
        'empty': ':empty',
        'disabled': ':disabled',
        'enabled': ':enabled',
        'checked': ':checked',
        'indeterminate': ':indeterminate',
        'default': ':default',
        'required': ':required',
        'valid': ':valid',
        'invalid': ':invalid',
        'in-range': ':in-range',
        'out-of-range': ':out-of-range',
        'placeholder-shown': ':placeholder-shown',
        'autofill': ':autofill',
        'read-only': ':read-only',
        'read-write': ':read-write',
        'optional': ':optional',
        'user-valid': ':user-valid',
        'user-invalid': ':user-invalid',
        'inert': ':inert',
        'open': ':is([open], :popover-open, :open) &',
        'closed': ':not(:is([open], :popover-open, :open)) &',
        'paused': '[data-state="paused"] &',
        'playing': '[data-state="playing"] &',
        'muted': '[data-state="muted"] &',
        'unmuted': '[data-state="unmuted"] &',
        'collapsed': '[data-state="collapsed"] &',
        'expanded': '[data-state="expanded"] &',
        'unchecked': ':not(:checked)',
        'selected': '[data-state="selected"] &',
        'unselected': '[data-state="unselected"] &',
        'details-content': '::details-content',
        'nth': ':nth-child',
        'nth-last': ':nth-last-child',
        'nth-of-type': ':nth-of-type',
        'nth-last-of-type': ':nth-last-of-type',
        'has': ':has',
        'not': ':not',

        // Pseudo-elements
        'before': '::before',
        'after': '::after',
        'first-letter': '::first-letter',
        'first-line': '::first-line',
        'marker': '::marker',
        'selection': '::selection',
        'file': '::file-selector-button',
        'backdrop': '::backdrop',
        'placeholder': '::placeholder',
        'target-text': '::target-text',
        'spelling-error': '::spelling-error',
        'grammar-error': '::grammar-error',

        // Media queries
        'dark': '.dark &',
        'light': '.light &',

        // Group variants
        'group': '.group &',
        'group-hover': '.group:hover &',
        'group-focus': '.group:focus &',
        'group-focus-within': '.group:focus-within &',
        'group-active': '.group:active &',
        'group-disabled': '.group:disabled &',
        'group-visited': '.group:visited &',
        'group-checked': '.group:checked &',
        'group-required': '.group:required &',
        'group-valid': '.group:valid &',
        'group-invalid': '.group:invalid &',
        'group-in-range': '.group:in-range &',
        'group-out-of-range': '.group:out-of-range &',
        'group-placeholder-shown': '.group:placeholder-shown &',
        'group-autofill': '.group:autofill &',
        'group-read-only': '.group:read-only &',
        'group-read-write': '.group:read-write &',
        'group-optional': '.group:optional &',
        'group-user-valid': '.group:user-valid &',
        'group-user-invalid': '.group:user-invalid &',

        // Peer variants
        'peer': '.peer ~ &',
        'peer-hover': '.peer:hover ~ &',
        'peer-focus': '.peer:focus ~ &',
        'peer-focus-within': '.peer:focus-within ~ &',
        'peer-active': '.peer:active ~ &',
        'peer-disabled': '.peer:disabled ~ &',
        'peer-visited': '.peer:visited ~ &',
        'peer-checked': '.peer:checked ~ &',
        'peer-required': '.peer:required ~ &',
        'peer-valid': '.peer:valid ~ &',
        'peer-invalid': '.peer:invalid ~ &',
        'peer-in-range': '.peer:in-range ~ &',
        'peer-out-of-range': '.peer:out-of-range ~ &',
        'peer-placeholder-shown': '.peer:placeholder-shown ~ &',
        'peer-autofill': '.peer:autofill ~ &',
        'peer-read-only': '.peer:read-only ~ &',
        'peer-read-write': '.peer:read-write ~ &',
        'peer-optional': '.peer:optional ~ &',
        'peer-user-valid': '.peer:user-valid ~ &',
        'peer-user-invalid': '.peer:user-invalid &',

        'motion-safe': '@media (prefers-reduced-motion: no-preference)',
        'motion-reduce': '@media (prefers-reduced-motion: reduce)',
        'print': '@media print',
        'portrait': '@media (orientation: portrait)',
        'landscape': '@media (orientation: landscape)',
        'contrast-more': '@media (prefers-contrast: more)',
        'contrast-less': '@media (prefers-contrast: less)',
        'forced-colors': '@media (forced-colors: active)',
        'rtl': '&:where(:dir(rtl), [dir="rtl"], [dir="rtl"] *)',
        'ltr': '&:where(:dir(ltr), [dir="ltr"], [dir="ltr"] *)',
        '[dir=rtl]': '[dir="rtl"] &',
        '[dir=ltr]': '[dir="ltr"] &',
        'pointer-fine': '@media (pointer: fine)',
        'pointer-coarse': '@media (pointer: coarse)',
        'pointer-none': '@media (pointer: none)',
        'any-pointer-fine': '@media (any-pointer: fine)',
        'any-pointer-coarse': '@media (any-pointer: coarse)',
        'any-pointer-none': '@media (any-pointer: none)',
        'scripting-enabled': '@media (scripting: enabled)',
        'can-hover': '@media (hover: hover)',
        'can-not-hover': '@media (hover: none)',
        'any-hover': '@media (any-hover: hover)',
        'any-hover-none': '@media (any-hover: none)',
        'any-pointer': '@media (any-pointer: fine)',
        'any-pointer-coarse': '@media (any-pointer: coarse)',
        'any-pointer-none': '@media (any-pointer: none)',
        'color': '@media (color)',
        'color-gamut': '@media (color-gamut: srgb)',
        'color-gamut-p3': '@media (color-gamut: p3)',
        'color-gamut-rec2020': '@media (color-gamut: rec2020)',
        'monochrome': '@media (monochrome)',
        'monochrome-color': '@media (monochrome: 0)',
        'monochrome-grayscale': '@media (monochrome: 1)',
        'inverted-colors': '@media (inverted-colors: inverted)',
        'inverted-colors-none': '@media (inverted-colors: none)',
        'update': '@media (update: fast)',
        'update-slow': '@media (update: slow)',
        'update-none': '@media (update: none)',
        'overflow-block': '@media (overflow-block: scroll)',
        'overflow-block-paged': '@media (overflow-block: paged)',
        'overflow-inline': '@media (overflow-inline: scroll)',
        'overflow-inline-auto': '@media (overflow-inline: auto)',
        'prefers-color-scheme': '@media (prefers-color-scheme: dark)',
        'prefers-color-scheme-light': '@media (prefers-color-scheme: light)',
        'prefers-contrast': '@media (prefers-contrast: more)',
        'prefers-contrast-less': '@media (prefers-contrast: less)',
        'prefers-contrast-no-preference': '@media (prefers-contrast: no-preference)',
        'prefers-reduced-motion': '@media (prefers-reduced-motion: reduce)',
        'prefers-reduced-motion-no-preference': '@media (prefers-reduced-motion: no-preference)',
        'prefers-reduced-transparency': '@media (prefers-reduced-transparency: reduce)',
        'prefers-reduced-transparency-no-preference': '@media (prefers-reduced-transparency: no-preference)',
        'resolution': '@media (resolution: 1dppx)',
        'resolution-low': '@media (resolution: 1dppx)',
        'resolution-high': '@media (resolution: 2dppx)',
        'scan': '@media (scan: progressive)',
        'scan-interlace': '@media (scan: interlace)',
        'scripting': '@media (scripting: enabled)',
        'scripting-none': '@media (scripting: none)',
        'scripting-initial-only': '@media (scripting: initial-only)',

        // Container queries
        'container': '@container',
        'container-name': '@container',

        // Important modifier
        '!': '!important',

        // Responsive breakpoints
        'sm': '@media (min-width: 640px)',
        'md': '@media (min-width: 768px)',
        'lg': '@media (min-width: 1024px)',
        'xl': '@media (min-width: 1280px)',
        '2xl': '@media (min-width: 1536px)',

        // Starting style
        'starting': '@starting-style',

        // Device / input modality (breakpoint-independent, pure media queries)
        'touch': '@media (pointer: coarse)',
        'cursor': '@media (pointer: fine) and (hover: hover)',
        'pointer': '@media (any-pointer: fine)',

        // Operating system (html[data-os] is set by the utilities plugin)
        'mac': 'html[data-os="macos"] &',
        'windows': 'html[data-os="windows"] &',
        'linux': 'html[data-os="linux"] &',
        'ios': 'html[data-os="ios"] &',
        'android': 'html[data-os="android"] &',
        'apple': 'html[data-os="macos"] &, html[data-os="ios"] &',

        // Attribute variants sit on the element itself (Tailwind v4); data-*, data-[…] and aria-[…] are parsed in parseClassName
        'aria-expanded': '&[aria-expanded="true"]',
        'aria-collapsed': '&[aria-expanded="false"]',
        'aria-pressed': '&[aria-pressed="true"]',
        'aria-unpressed': '&[aria-pressed="false"]',
        'aria-checked': '&[aria-checked="true"]',
        'aria-unchecked': '&[aria-checked="false"]',
        'aria-selected': '&[aria-selected="true"]',
        'aria-unselected': '&[aria-selected="false"]',
        'aria-invalid': '&[aria-invalid="true"]',
        'aria-valid': '&[aria-invalid="false"]',
        'aria-required': '&[aria-required="true"]',
        'aria-optional': '&[aria-required="false"]',
        'aria-disabled': '&[aria-disabled="true"]',
        'aria-enabled': '&[aria-disabled="false"]',
        'aria-hidden': '&[aria-hidden="true"]',
        'aria-visible': '&[aria-hidden="false"]',
        'aria-busy': '&[aria-busy="true"]',
        'aria-available': '&[aria-busy="false"]',
        'aria-current': '&[aria-current="true"]',
        'aria-not-current': '&[aria-current="false"]',
        'aria-live': '&:is([aria-live="polite"], [aria-live="assertive"])',
        'aria-atomic': '&[aria-atomic="true"]',
        'aria-relevant': '&:is([aria-relevant="additions"], [aria-relevant="removals"], [aria-relevant="text"], [aria-relevant="all"])'
    };
}

function createVariantGroups() {
    return {
        'state': ['hover', 'focus', 'active', 'visited', 'target', 'open', 'closed', 'paused', 'playing', 'muted', 'unmuted', 'collapsed', 'expanded', 'unchecked', 'selected', 'unselected'],
        'child': ['first', 'last', 'only', 'odd', 'even'],
        'form': ['disabled', 'enabled', 'checked', 'indeterminate', 'required', 'valid', 'invalid'],
        'pseudo': ['before', 'after', 'first-letter', 'first-line', 'marker', 'selection', 'file', 'backdrop'],
        'media': ['dark', 'light', 'motion-safe', 'motion-reduce', 'print', 'portrait', 'landscape', 'rtl', 'ltr', 'can-hover', 'can-not-hover', 'any-hover', 'any-hover-none', 'color', 'monochrome', 'inverted-colors', 'inverted-colors-none', 'update', 'update-slow', 'update-none', 'overflow-block', 'overflow-block-paged', 'overflow-inline', 'overflow-inline-auto', 'prefers-color-scheme', 'prefers-color-scheme-light', 'prefers-contrast', 'prefers-contrast-less', 'prefers-contrast-no-preference', 'prefers-reduced-motion', 'prefers-reduced-motion-no-preference', 'prefers-reduced-transparency', 'prefers-reduced-transparency-no-preference', 'resolution', 'resolution-low', 'resolution-high', 'scan', 'scan-interlace', 'scripting', 'scripting-none', 'scripting-initial-only', 'forced-colors', 'contrast-more', 'contrast-less', 'pointer-fine', 'pointer-coarse', 'pointer-none', 'any-pointer-fine', 'any-pointer-coarse', 'any-pointer-none', 'scripting-enabled'],
        'responsive': ['sm', 'md', 'lg', 'xl', '2xl'],
        'device': ['touch', 'cursor', 'pointer'],
        'os': ['mac', 'windows', 'linux', 'ios', 'android', 'apple'],
        'group': ['group', 'group-hover', 'group-focus', 'group-active', 'group-disabled', 'group-checked', 'group-required', 'group-valid', 'group-invalid'],
        'peer': ['peer', 'peer-hover', 'peer-focus', 'peer-active', 'peer-disabled', 'peer-checked', 'peer-required', 'peer-valid', 'peer-invalid'],
        'data': ['data-open', 'data-closed', 'data-checked', 'data-unchecked', 'data-visible', 'data-hidden', 'data-disabled', 'data-loading', 'data-error', 'data-success', 'data-warning', 'data-selected', 'data-highlighted', 'data-pressed', 'data-expanded', 'data-collapsed', 'data-active', 'data-inactive', 'data-valid', 'data-invalid', 'data-required', 'data-optional', 'data-readonly', 'data-write'],
        'aria': ['aria-expanded', 'aria-collapsed', 'aria-pressed', 'aria-unpressed', 'aria-checked', 'aria-unchecked', 'aria-selected', 'aria-unselected', 'aria-invalid', 'aria-valid', 'aria-required', 'aria-optional', 'aria-disabled', 'aria-enabled', 'aria-hidden', 'aria-visible', 'aria-busy', 'aria-available', 'aria-current', 'aria-not-current', 'aria-live', 'aria-atomic', 'aria-relevant']
    };
}



/* Manifest Utilities */

/** True when prerender wrote utilities to prerender.utilities.css — skip runtime #manifest-styles generation. */
function manifestPageUsesStaticPrerenderUtilities() {
    if (typeof document === 'undefined') return false;
    try {
        if (!document.querySelector('meta[name="manifest:prerendered"][content="1"]')) return false;
        for (const link of document.querySelectorAll('link[rel="stylesheet"][href]')) {
            if ((link.getAttribute('href') || '').toLowerCase().includes('prerender.utilities.css')) {
                return true;
            }
        }
    } catch (e) {
        return false;
    }
    return false;
}

// Browser runtime compiler
class TailwindCompiler {
    constructor(options = {}) {
        this.usesStaticPrerenderUtilities = manifestPageUsesStaticPrerenderUtilities();

        // Prerender already emitted utility CSS; do not inject duplicate #manifest-styles / observers.
        if (this.usesStaticPrerenderUtilities) {
            this.debug = options.debug === true;
            this.startTime = performance.now();
            this.options = {
                rootSelector: options.rootSelector || ':root',
                themeSelector: options.themeSelector || '@theme',
                debounceTime: options.debounceTime || 50,
                maxCacheAge: options.maxCacheAge || 24 * 60 * 60 * 1000,
                debug: options.debug !== false,
                ...options
            };
            this.criticalStyleElement = null;
            this.styleElement = null;
            this.tailwindLink = null;
            this.observer = null;
            this.isCompiling = false;
            this.compileTimeout = null;
            this.cache = new Map();
            this.hasInitialized = true;
            this.staticUtilitiesCoveredClasses = null;
            // manifest.code.js (and others) may still register ignore rules; mirror full constructor defaults.
            this.ignoredClassPatterns = [
                /^hljs/, /^language-/, /^copy$/, /^copied$/, /^lines$/, /^selected$/
            ];
            this.ignoredElementSelectors = [
                'pre', 'code', 'x-code', 'x-code-group'
            ];
            this.significantChangeSelectors = [
                '[data-component]', '[x-data]'
            ];
            return;
        }

        this.debug = options.debug === true;
        this.startTime = performance.now();

        // Create critical style element FIRST - must be before any rendering
        const criticalStyleStart = performance.now();
        this.criticalStyleElement = document.createElement('style');
        this.criticalStyleElement.id = 'manifest-styles-critical';
        // Insert at the very beginning of head
        if (document.head) {
            if (document.head.firstChild) {
                document.head.insertBefore(this.criticalStyleElement, document.head.firstChild);
            } else {
                document.head.appendChild(this.criticalStyleElement);
            }
        } else {
            // If head doesn't exist yet, wait for it (shouldn't happen, but safety check)
            const checkHead = setInterval(() => {
                if (document.head) {
                    clearInterval(checkHead);
                    if (document.head.firstChild) {
                        document.head.insertBefore(this.criticalStyleElement, document.head.firstChild);
                    } else {
                        document.head.appendChild(this.criticalStyleElement);
                    }
                }
            }, 1);
        }

        // Initialize options first (needed for regex patterns)
        this.options = {
            rootSelector: options.rootSelector || ':root',
            themeSelector: options.themeSelector || '@theme',
            debounceTime: options.debounceTime || 50,
            maxCacheAge: options.maxCacheAge || 24 * 60 * 60 * 1000,
            debug: options.debug !== false,
            ...options
        };

        // Initialize regex patterns (needed for utility generation)
        this.regexPatterns = {
            root: new RegExp(`${this.options.rootSelector}\\s*{([^}]*)}`, 'g'),
            theme: new RegExp(`${this.options.themeSelector}\\s*{([^}]*)}`, 'g'),
            variable: /--([\w-]+):\s*([^;]+);/g,
            tailwindPrefix: /^(background-image|color|font|text|font-weight|tracking|leading|breakpoint|container|spacing|radius|shadow|inset-shadow|drop-shadow|blur|perspective|aspect|ease|animate|border-width|border-style|outline|outline-width|outline-style|ring|ring-offset|divide|accent|caret|decoration|placeholder|selection|scrollbar)-/
        };

        // Initialize utility generators from component
        const generators = createUtilityGenerators();
        // Start with minimal generators needed for synchronous generation
        this.utilityGenerators = {
            'color-': generators['color-'],
            'font-': generators['font-'],
            'text-': generators['text-'],
            'font-weight-': generators['font-weight-'],
            'tracking-': generators['tracking-'],
            'leading-': generators['leading-'],
            'spacing-': generators['spacing-'],
            'radius-': generators['radius-'],
            'shadow-': generators['shadow-'],
            'blur-': generators['blur-']
        };
        // Add remaining generators
        Object.assign(this.utilityGenerators, generators);

        // Initialize variants from component (needed for parseClassName during sync generation)
        this.variants = createVariants();
        this.variantGroups = createVariantGroups();

        // Cache for parsed class names (must be before addCriticalBlockingStylesSync)
        this.classCache = new Map();

        // Read any publish/render-provided static utilities sheet, plus
        // manifest.json's utilities.safelist/patterns, before the first
        // compile — those classes are skipped rather than regenerated. Fails
        // open (never "everything covered") until this resolves — compile()'s
        // first run awaits it, capped at 2s (see static.js). Once settled,
        // arm the engine-skip gate (a no-op without an accepted stamp).
        this.staticUtilitiesCoveredClasses = null;
        this.staticUtilitiesReady = Promise.all([
            this.detectStaticUtilitiesSheet(),
            this.loadUtilitiesSafelist()
        ]);
        this.staticUtilitiesReady.then(() => this.armEngineGate());

        // Add critical styles IMMEDIATELY - don't wait for anything
        this.addCriticalBlockingStylesSync();

        // Create main style element for generated utilities
        this.styleElement = document.createElement('style');
        this.styleElement.id = 'manifest-styles';
        document.head.appendChild(this.styleElement);
        this.setupUtilityStylesOrderObserver();

        // Initialize properties
        this.tailwindLink = null;
        this.observer = null;
        this.isCompiling = false;
        this.compileTimeout = null;
        this.cache = new Map();
        this.lastThemeHash = null;
        this.processedElements = new WeakSet();
        this.activeBreakpoints = new Set();
        this.activeModifiers = new Set();
        this.cssFiles = new Set();
        this.pendingStyles = new Map();
        this.currentThemeVars = new Map();
        this.hasInitialized = false;
        this.lastCompileTime = 0;
        this.minCompileInterval = 100; // Minimum time between compilations in ms
        this.cssContentCache = new Map(); // Cache CSS file contents with timestamps
        this.lastClassesHash = ''; // Track changes in used classes
        this.staticClassCache = new Set(); // Cache classes found in static HTML/components
        this.dynamicClassCache = new Set(); // Cache classes that appear dynamically
        this.quietClasses = new Set(); // Seen only inside ignored elements, not yet compiled
        this.hasScannedStatic = false; // Track if we've done initial static scan
        this.staticScanPromise = null; // Promise for initial static scan
        this.ignoredClassPatterns = [ // Patterns for classes to ignore
            /^hljs/, /^language-/, /^copy$/, /^copied$/, /^lines$/, /^selected$/
        ];
        this.ignoredElementSelectors = [ // Elements to ignore for DOM mutations
            'pre', 'code', 'x-code', 'x-code-group'
        ];
        this.ignoredAttributes = [ // Attribute changes to ignore (non-visual/utility changes)
            'id', 'data-order', 'data-component-id', 'data-highlighted', 'data-processed',
            'x-intersect', 'x-intersect:leave', 'x-show', 'x-hide', 'x-transition',
            'aria-expanded', 'aria-selected', 'aria-current', 'aria-hidden', 'aria-label',
            'tabindex', 'role', 'title', 'alt', 'data-state', 'data-value'
        ];
        this.significantChangeSelectors = [ // Only these DOM additions trigger recompilation
            '[data-component]', '[x-data]' // Components and Alpine elements
        ];

        // Pre-define pseudo classes
        this.pseudoClasses = ['hover', 'focus', 'active', 'disabled', 'dark'];

        // Cache for discovered custom utility classes
        this.customUtilities = new Map();

        // Variants and classCache already initialized above (before addCriticalBlockingStylesSync)

        // Load cache and start processing
        this.loadAndApplyCache();

        // If cache loaded utilities, they'll be in the main style element
        // The critical style element will be cleared when full utilities are ready

        // Try to generate minimal utilities synchronously from inline styles
        this.generateSynchronousUtilities();

        // Listen for component loads
        this.setupComponentLoadListener();

        this.waitForTailwind().then(() => {
            this.startProcessing();
        });
    }

    // Public API for other plugins to configure behavior
    addIgnoredClassPattern(pattern) {
        if (!Array.isArray(this.ignoredClassPatterns)) {
            this.ignoredClassPatterns = [];
        }
        if (pattern instanceof RegExp) {
            this.ignoredClassPatterns.push(pattern);
        } else if (typeof pattern === 'string') {
            this.ignoredClassPatterns.push(new RegExp(pattern));
        }
    }

    addIgnoredElementSelector(selector) {
        if (!Array.isArray(this.ignoredElementSelectors)) {
            this.ignoredElementSelectors = [];
        }
        if (typeof selector === 'string') {
            this.ignoredElementSelectors.push(selector);
        }
    }

    addSignificantChangeSelector(selector) {
        if (!Array.isArray(this.significantChangeSelectors)) {
            this.significantChangeSelectors = [];
        }
        if (typeof selector === 'string') {
            this.significantChangeSelectors.push(selector);
        }
    }

    // Allow plugins to trigger recompilation when needed
    triggerRecompilation(reason = 'manual') {
        this.compile();
    }

    // Debounce utility
    debounce(func, wait) {
        let timeout;
        return function executedFunction(...args) {
            const later = () => {
                clearTimeout(timeout);
                func(...args);
            };
            clearTimeout(timeout);
            timeout = setTimeout(later, wait);
        };
    }

    // Wait for Tailwind to be available
    async waitForTailwind() {
        return new Promise((resolve) => {
            if (this.isTailwindAvailable()) {
                resolve();
                return;
            }

            const checkInterval = setInterval(() => {
                if (this.isTailwindAvailable()) {
                    clearInterval(checkInterval);
                    resolve();
                }
            }, 100);

            // Also check on DOMContentLoaded
            document.addEventListener('DOMContentLoaded', () => {
                if (this.isTailwindAvailable()) {
                    clearInterval(checkInterval);
                    resolve();
                }
            });

            // Set a timeout to prevent infinite waiting
            setTimeout(() => {
                clearInterval(checkInterval);
                resolve();
            }, 5000);
        });
    }

    // Check if Tailwind is available
    isTailwindAvailable() {
        // Check for Tailwind in various ways
        return (
            // Check for Tailwind CSS file
            Array.from(document.styleSheets).some(sheet =>
                sheet.href && (
                    sheet.href.includes('tailwind') ||
                    sheet.href.includes('tailwindcss') ||
                    sheet.href.includes('manifest')
                )
            ) ||
            // Check for Tailwind classes in document
            document.querySelector('[class*="tailwind"]') ||
            // Check for Tailwind in window object
            window.tailwind ||
            // Check for Tailwind in document head
            document.head.innerHTML.includes('tailwind') ||
            // Check for Manifest CSS files
            document.head.innerHTML.includes('manifest')
        );
    }
}



// Synchronous utility generation before first paint

TailwindCompiler.prototype.addCriticalBlockingStylesSync = function () {
    if (!this.criticalStyleElement) return;
    // Unlayered guesses would override the shipped sheets' breakpoint rules
    if (this.hasShippedUtilitiesSheet()) return;

    const syncStart = performance.now();

    try {
        const cssVariables = new Map();

        // 1. From inline style elements (already in DOM)
        const inlineStyles = document.querySelectorAll('style:not(#manifest-styles):not(#manifest-styles-critical)');
        for (const styleEl of inlineStyles) {
            if (styleEl.textContent) {
                const variables = this.extractThemeVariables(styleEl.textContent);
                for (const [name, value] of variables.entries()) {
                    cssVariables.set(name, value);
                }
            }
        }

        // 2. From HTML source (parse style tags in HTML)
        try {
            if (document.documentElement) {
                const htmlSource = document.documentElement.outerHTML;
                const styleRegex = /<style[^>]*>([\s\S]*?)<\/style>/gi;
                let styleMatch;
                while ((styleMatch = styleRegex.exec(htmlSource)) !== null) {
                    const cssContent = styleMatch[1];
                    const variables = this.extractThemeVariables(cssContent);
                    for (const [name, value] of variables.entries()) {
                        cssVariables.set(name, value);
                    }
                }
            }
        } catch (e) {
            // Ignore parsing errors
        }

        // 3. From loaded stylesheets (synchronously read CSS rules)
        try {
            const stylesheets = Array.from(document.styleSheets);
            for (const sheet of stylesheets) {
                try {
                    // Try to access CSS rules (may fail due to CORS)
                    const rules = Array.from(sheet.cssRules || []);
                    for (const rule of rules) {
                        if (rule.type === CSSRule.STYLE_RULE && rule.styleSheet) {
                            // @import rules with nested stylesheets
                            try {
                                const nestedRules = Array.from(rule.styleSheet.cssRules || []);
                                for (const nestedRule of nestedRules) {
                                    if (nestedRule.type === CSSRule.STYLE_RULE) {
                                        const cssText = nestedRule.cssText;
                                        const variables = this.extractThemeVariables(cssText);
                                        for (const [name, value] of variables.entries()) {
                                            cssVariables.set(name, value);
                                        }
                                    }
                                }
                            } catch (e) {
                                // Ignore nested rule errors
                            }
                        }
                        if (rule.type === CSSRule.STYLE_RULE) {
                            const cssText = rule.cssText;
                            const variables = this.extractThemeVariables(cssText);
                            for (const [name, value] of variables.entries()) {
                                cssVariables.set(name, value);
                            }
                        }
                    }
                } catch (e) {
                    // CORS or other access errors - expected for some stylesheets
                }
            }
        } catch (e) {
        }

        // 4. From computed styles. Runs even during 'loading': getComputedStyle
        // reads the resolved cascade across origins (CDN sheets), which the CSSOM
        // path (method 3) can't — without it CDN pages capture no vars and
        // utilities flash as currentColor.
        try {
            if (document.documentElement) {
                const rootStyles = getComputedStyle(document.documentElement);
                let computedVars = 0;
                for (let i = 0; i < rootStyles.length; i++) {
                    const prop = rootStyles[i];
                    if (prop.startsWith('--')) {
                        const value = rootStyles.getPropertyValue(prop);
                        if (value && value.trim()) {
                            cssVariables.set(prop.substring(2), value.trim());
                            computedVars++;
                        }
                    }
                }
            }
        } catch (e) {
            // Ignore errors
        }

        dropGeneratedThemeVars(cssVariables);

        // 5. Scan for classes that need utilities
        const classesToGenerate = new Set();
        try {
            // Method A: Scan HTML source
            if (document.documentElement) {
                const htmlSource = document.documentElement.outerHTML;
                const classRegex = /class=["']([^"']+)["']/gi;
                let classMatch;
                while ((classMatch = classRegex.exec(htmlSource)) !== null) {
                    const classes = classMatch[1].split(/\s+/).filter(Boolean);
                    for (const cls of classes) {
                        if (/^(border|bg|text|ring|outline|decoration|caret|accent|fill|stroke)-[a-z0-9-]+(\/[0-9]+)?$/.test(cls)) {
                            classesToGenerate.add(cls);
                        }
                    }
                }
            }

            // Method B: Scan DOM directly (if body exists)
            if (document.body) {
                const elements = document.body.querySelectorAll('*');
                for (const el of elements) {
                    if (el.className && typeof el.className === 'string') {
                        const classes = el.className.split(/\s+/).filter(Boolean);
                        for (const cls of classes) {
                            if (/^(border|bg|text|ring|outline|decoration|caret|accent|fill|stroke)-[a-z0-9-]+(\/[0-9]+)?$/.test(cls)) {
                                classesToGenerate.add(cls);
                            }
                        }
                    }
                }
            }

        } catch (e) {
        }

        // Generate utilities synchronously if we have CSS variables

        if (cssVariables.size > 0) {
            const generateStart = performance.now();
            const cssText = Array.from(cssVariables.entries())
                .map(([name, value]) => `--${name}: ${value};`)
                .join('\n');

            const tempCss = `:root { ${cssText} }`;

            // If we have classes, use them. Otherwise, try to get classes from cache
            let usedData = null; // Initialize to null so we can detect when it's not set
            if (classesToGenerate.size > 0) {
                usedData = {
                    classes: Array.from(classesToGenerate),
                    variableSuffixes: []
                };
            } else {
                // Fall back to the cache (only generate what was used before)
                const cached = localStorage.getItem(UTILITIES_CACHE_KEY);
                let cachedClasses = new Set();

                if (cached) {
                    try {
                        const parsed = JSON.parse(cached);
                        const cacheEntries = Object.values(parsed);

                        for (const entry of cacheEntries) {
                            const mostRecent = cacheEntries.sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0))[0];
                            if (mostRecent && mostRecent.css) {
                                const classMatches = mostRecent.css.match(/\.([a-zA-Z0-9_-]+(?::[a-zA-Z0-9_-]+)*)\s*{/g);
                                if (classMatches) {
                                    for (const match of classMatches) {
                                        const className = match.replace(/^\./, '').replace(/\s*{.*$/, '');
                                        // Utility classes only (not native like red-500)
                                        if (/^(border|bg|text|ring|outline|decoration|caret|accent|fill|stroke)-[a-z0-9-]+(\/[0-9]+)?$/.test(className.split(':').pop())) {
                                            cachedClasses.add(className);
                                        }
                                    }
                                }
                            }
                        }
                    } catch (e) {
                        // Ignore cache parsing errors
                    }
                }

                if (cachedClasses.size > 0) {
                    usedData = {
                        classes: Array.from(cachedClasses),
                        variableSuffixes: []
                    };
                } else {
                    // Last resort: scan HTML source text directly
                    try {
                        const htmlText = document.documentElement.innerHTML || '';
                        const classMatches = htmlText.match(/class=["']([^"']+)["']/g);
                        if (classMatches) {
                            for (const match of classMatches) {
                                const classString = match.replace(/class=["']/, '').replace(/["']$/, '');
                                const classes = classString.split(/\s+/).filter(Boolean);
                                for (const cls of classes) {
                                    if (/^(border|bg|text|ring|outline|decoration|caret|accent|fill|stroke)-[a-z0-9-]+(\/[0-9]+)?$/.test(cls)) {
                                        cachedClasses.add(cls);
                                    }
                                }
                            }
                        }
                    } catch (e) {
                        // Ignore errors
                    }

                    if (cachedClasses.size > 0) {
                        usedData = {
                            classes: Array.from(cachedClasses),
                            variableSuffixes: []
                        };
                    }
                    // If still no classes, continue to generate utilities for all color variables
                }
            }

            // No classes found: generate every color-* utility to prevent flash.
            if (!usedData || !usedData.classes || usedData.classes.length === 0) {
                const colorVars = Array.from(cssVariables.entries())
                    .filter(([name]) => name.startsWith('color-'));

                if (colorVars.length > 0) {
                    const syntheticClasses = [];
                    for (const [varName] of colorVars) {
                        const suffix = varName.replace('color-', '');
                        syntheticClasses.push(`text-${suffix}`);
                        syntheticClasses.push(`bg-${suffix}`);
                        syntheticClasses.push(`border-${suffix}`);
                    }
                    usedData = {
                        classes: syntheticClasses,
                        variableSuffixes: []
                    };
                }
            }

            if (usedData && usedData.classes && usedData.classes.length > 0) {
                const generated = this.generateUtilitiesFromVars(tempCss, usedData);
                if (generated) {
                    const applyStart = performance.now();
                    this.criticalStyleElement.textContent = generated;

                    // Force a synchronous style recalculation
                    if (document.body) {
                        // Trigger a reflow to force style application
                        void document.body.offsetHeight;
                    } else {
                        // If body doesn't exist yet, force reflow on documentElement
                        void document.documentElement.offsetHeight;
                    }

                    const applyEnd = performance.now();
                }
            }
        }
    } catch (error) {
        // Silently fail - async compilation will handle it
    }
};

// Generate synchronous utilities (fallback method)
TailwindCompiler.prototype.generateSynchronousUtilities = function () {
    if (this.usesStaticPrerenderUtilities || this.hasShippedUtilitiesSheet()) return;
    try {
        // Always try to generate, even if cache exists, to catch any new classes
        const hasExistingStyles = this.styleElement.textContent && this.styleElement.textContent.trim();

        let cssVariables = new Map();
        const commonColorClasses = new Set();

        // Method 1: Extract from inline style elements
        const inlineStyles = document.querySelectorAll('style:not(#manifest-styles)');
        for (const styleEl of inlineStyles) {
            if (styleEl.textContent) {
                const variables = this.extractThemeVariables(styleEl.textContent);
                for (const [name, value] of variables.entries()) {
                    cssVariables.set(name, value);
                }
            }
        }

        // Method 2: Parse HTML source directly for CSS variables in <style> tags
        try {
            const htmlSource = document.documentElement.outerHTML;
            // Extract CSS from <style> tags in HTML source
            const styleRegex = /<style[^>]*>([\s\S]*?)<\/style>/gi;
            let styleMatch;
            while ((styleMatch = styleRegex.exec(htmlSource)) !== null) {
                const cssContent = styleMatch[1];
                const variables = this.extractThemeVariables(cssContent);
                for (const [name, value] of variables.entries()) {
                    cssVariables.set(name, value);
                }
            }
        } catch (e) {
            // Ignore parsing errors
        }

        // Method 3: Computed styles from :root. Runs even during 'loading' —
        // resolves cross-origin (CDN) vars the CSSOM methods can't; see
        // addCriticalBlockingStylesSync.
        try {
            if (document.documentElement) {
                const rootStyles = getComputedStyle(document.documentElement);
                const allProps = rootStyles.length;
                for (let i = 0; i < allProps; i++) {
                    const prop = rootStyles[i];
                    if (prop.startsWith('--')) {
                        const value = rootStyles.getPropertyValue(prop);
                        if (value && value.trim()) {
                            cssVariables.set(prop.substring(2), value.trim());
                        }
                    }
                }
            }
        } catch (e) {
            // Ignore errors accessing computed styles
        }

        dropGeneratedThemeVars(cssVariables);

        // Method 4: Scan HTML source directly for class attributes
        try {
            const htmlSource = document.documentElement.outerHTML;
            const classRegex = /class=["']([^"']+)["']/gi;
            let classMatch;
            while ((classMatch = classRegex.exec(htmlSource)) !== null) {
                const classString = classMatch[1];
                const classes = classString.split(/\s+/).filter(Boolean);
                for (const cls of classes) {
                    if (/^(border|bg|text|ring|outline|decoration|caret|accent|fill|stroke)-[a-z0-9-]+(\/[0-9]+)?$/.test(cls)) {
                        commonColorClasses.add(cls);
                    }
                }
            }
        } catch (e) {
            // Fallback: scan DOM if HTML parsing fails
            const elements = document.querySelectorAll('*');
            for (const el of elements) {
                if (el.className && typeof el.className === 'string') {
                    const classes = el.className.split(/\s+/);
                    for (const cls of classes) {
                        if (/^(border|bg|text|ring|outline|decoration|caret|accent|fill|stroke)-[a-z0-9-]+(\/[0-9]+)?$/.test(cls)) {
                            commonColorClasses.add(cls);
                        }
                    }
                }
            }
        }

        // If we have variables and classes, generate utilities
        if (cssVariables.size > 0 && commonColorClasses.size > 0) {
            const cssText = Array.from(cssVariables.entries())
                .map(([name, value]) => `--${name}: ${value};`)
                .join('\n');

            const tempCss = `:root { ${cssText} }`;
            const usedData = {
                classes: Array.from(commonColorClasses),
                variableSuffixes: []
            };

            const generated = this.generateUtilitiesFromVars(tempCss, usedData);
            if (generated) {
                const finalCss = `@layer utilities {\n${generated}\n}`;
                // Apply styles - append to existing if cache exists, replace if not
                if (hasExistingStyles) {
                    // Append new utilities to existing cache (they'll be deduplicated by CSS)
                    this.styleElement.textContent += '\n\n' + finalCss;
                } else {
                    this.styleElement.textContent = finalCss;
                }
                this.ensureUtilityStylesLast();

                // Clear critical styles once we have generated utilities
                if (this.criticalStyleElement && generated.trim()) {
                    this.criticalStyleElement.textContent = '';
                }
            }
        }
    } catch (error) {
        // Silently fail - async compilation will handle it
    }
};


// Tailwind's own theme (engine or cached output) is Tailwind's to apply, as in a full compile
function dropGeneratedThemeVars(cssVariables) {
    try {
        for (const style of document.querySelectorAll('style')) {
            if (!isGeneratedUtilitiesStyle(style)) continue;
            const re = /--([\w-]+)\s*:/g;
            let m;
            while ((m = re.exec(style.textContent || '')) !== null) cssVariables.delete(m[1]);
        }
    } catch (e) { /* keep what was found */ }
}


// Cache management
// Methods for loading, saving, and managing cached utilities

// Bump when generated rule order changes: older sheets would replay in the old order
const UTILITIES_CACHE_KEY = 'tailwind-cache:v3';
const LEGACY_CACHE_KEYS = ['tailwind-cache', 'tailwind-cache:v2'];

function dropLegacyUtilitiesCache() {
    for (const k of LEGACY_CACHE_KEYS) { try { localStorage.removeItem(k); } catch (_) { } }
}

// Load and apply cached utilities
TailwindCompiler.prototype.loadAndApplyCache = function () {
    const cacheStart = performance.now();
    dropLegacyUtilitiesCache();
    try {
        const cached = localStorage.getItem(UTILITIES_CACHE_KEY);
        if (cached) {
            const parsed = JSON.parse(cached);
            this.cache = new Map(Object.entries(parsed));

            // Try to find the best matching cache entry
            // First, try to get a quick scan of current classes
            let currentClasses = new Set();
            try {
                // Quick scan of HTML source for classes
                if (document.documentElement) {
                    const htmlSource = document.documentElement.outerHTML;
                    const classRegex = /class=["']([^"']+)["']/gi;
                    let classMatch;
                    while ((classMatch = classRegex.exec(htmlSource)) !== null) {
                        const classes = classMatch[1].split(/\s+/).filter(Boolean);
                        classes.forEach(cls => {
                            if (!cls.startsWith('x-') && !cls.startsWith('$')) {
                                currentClasses.add(cls);
                            }
                        });
                    }
                }
            } catch (e) {
                // If HTML parsing fails, just use most recent
            }

            let bestMatch = null;
            let bestScore = 0;

            // Score cache entries by how many classes they match
            if (currentClasses.size > 0) {
                for (const [key, value] of this.cache.entries()) {
                    // Extract classes from cache key (format: "class1,class2-themeHash")
                    // The theme hash has no '-': split on the last one
                    const lastDashIndex = key.lastIndexOf('-');
                    const classesPart = lastDashIndex > 0 ? key.substring(0, lastDashIndex) : key;
                    const cachedClasses = classesPart ? classesPart.split(',') : [];
                    const cachedSet = new Set(cachedClasses);

                    // Count how many current classes are in cache
                    let matches = 0;
                    for (const cls of currentClasses) {
                        if (cachedSet.has(cls)) {
                            matches++;
                        }
                    }

                    // Score based on match ratio and recency
                    const matchRatio = matches / currentClasses.size;
                    const recencyScore = (Date.now() - value.timestamp) / (24 * 60 * 60 * 1000); // Days since cache
                    const score = matchRatio * 0.7 + (1 - Math.min(recencyScore, 1)) * 0.3; // 70% match, 30% recency

                    if (score > bestScore) {
                        bestScore = score;
                        bestMatch = value;
                    }
                }
            }

            // Use best match, or fall back to most recent
            const cacheToUse = bestMatch || Array.from(this.cache.entries())
                .sort((a, b) => b[1].timestamp - a[1].timestamp)[0]?.[1];

            // Pages with shipped utility sheets skip the replay: its bare rules would land after them
            if (cacheToUse && cacheToUse.css && !this.hasShippedUtilitiesSheet()) {
                const applyCacheStart = performance.now();
                // The cached CSS may predate the static utilities sheet (or come
                // from a visitor without one) — strip anything it already covers
                // so we never re-emit those rules.
                const cachedCss = this.stripCoveredRulesFromCss(cacheToUse.css);
                this.styleElement.textContent = cachedCss;
                this.ensureUtilityStylesLast();
                this.scheduleEnsureUtilityStylesLast();
                this.lastThemeHash = cacheToUse.themeHash;

                // Also apply cache to critical style element
                // Extract utilities from @layer utilities block and apply directly (no @layer)
                if (this.criticalStyleElement && !this.criticalStyleElement.textContent) {
                    let criticalCss = cachedCss;
                    // Remove @layer utilities wrapper if present
                    criticalCss = criticalCss.replace(/@layer\s+utilities\s*\{/g, '').replace(/\}\s*$/, '').trim();
                    if (criticalCss) {
                        this.criticalStyleElement.textContent = criticalCss;
                    }
                }

                // Don't clear critical styles yet - keep them until full compilation completes
            }
        }
    } catch (error) {
        // Silently fail - cache is optional
    }
};

// Cap on persisted cache entries.  Each entry stores a full compiled
// stylesheet keyed by the union of classes seen on a given page, so on a
// multi-page MPA this Map grows fast — and localStorage tops out at ~5MB per
// origin.  20 covers typical hot paths; rarer routes recompile (cheap).
TailwindCompiler.prototype.MAX_PERSISTED_CACHE_ENTRIES = 20;

// Drop the oldest entries from this.cache until at most `limit` remain.
// Uses entry.timestamp; entries without one are evicted first.
TailwindCompiler.prototype.evictOldestCacheEntries = function (limit) {
    if (this.cache.size <= limit) return;
    const sorted = Array.from(this.cache.entries())
        .sort((a, b) => (a[1].timestamp || 0) - (b[1].timestamp || 0));
    const toRemove = sorted.length - limit;
    for (let i = 0; i < toRemove; i++) {
        this.cache.delete(sorted[i][0]);
    }
};

// Save cache to localStorage with size cap and quota-aware eviction.
TailwindCompiler.prototype.savePersistentCache = function () {
    // Proactive cap so we don't write something we know is at risk.
    this.evictOldestCacheEntries(this.MAX_PERSISTED_CACHE_ENTRIES);
    let attempts = 0;
    while (this.cache.size > 0 && attempts < 4) {
        try {
            const serialized = JSON.stringify(Object.fromEntries(this.cache));
            localStorage.setItem(UTILITIES_CACHE_KEY, serialized);
            return;
        } catch (error) {
            // QuotaExceededError (name varies by browser): drop the oldest
            // half and retry.  Anything else: bail.
            const isQuotaError =
                error && (
                    error.name === 'QuotaExceededError' ||
                    error.code === 22 ||
                    error.code === 1014 // Firefox: NS_ERROR_DOM_QUOTA_REACHED
                );
            if (!isQuotaError) {
                console.warn('Failed to save cached styles:', error);
                return;
            }
            const halved = Math.max(1, Math.floor(this.cache.size / 2));
            this.evictOldestCacheEntries(halved);
            attempts++;
        }
    }
    // Last resort: cache is unusable in this origin right now, clear the slot
    // so the next session starts clean.  This is a perf optimization, not
    // correctness — drop quietly.
    try { localStorage.removeItem(UTILITIES_CACHE_KEY); } catch (_) {}
};

// Load cache from localStorage
TailwindCompiler.prototype.loadPersistentCache = function () {
    dropLegacyUtilitiesCache();
    try {
        const cached = localStorage.getItem(UTILITIES_CACHE_KEY);
        if (cached) {
            const parsed = JSON.parse(cached);
            this.cache = new Map(Object.entries(parsed));
        }
    } catch (error) {
        console.warn('Failed to load cached styles:', error);
    }
};

// Generate a hash of the theme variables to detect changes
TailwindCompiler.prototype.generateThemeHash = function (themeCss) {
    // FNV-1a over the whole theme text
    let h = 0x811c9dc5;
    for (let i = 0; i < themeCss.length; i++) {
        h ^= themeCss.charCodeAt(i);
        h = Math.imul(h, 0x01000193);
    }
    return (h >>> 0).toString(36) + themeCss.length.toString(36);
};

// Clean up old cache entries
TailwindCompiler.prototype.cleanupCache = function () {
    const now = Date.now();
    const maxAge = this.options.maxCacheAge;
    const entriesToDelete = [];

    for (const [key, value] of this.cache.entries()) {
        if (value.timestamp && (now - value.timestamp > maxAge)) {
            entriesToDelete.push(key);
        }
    }

    for (const key of entriesToDelete) {
        this.cache.delete(key);
    }

    if (entriesToDelete.length > 0) {
        this.savePersistentCache();
    }
};



// Helper methods
// Utility functions for extracting, parsing, and processing CSS and classes

// Ensure #manifest-styles is last in head so our responsive/variant rules win over Tailwind and any later-injected styles
TailwindCompiler.prototype.ensureUtilityStylesLast = function () {
    if (!this.styleElement || !this.styleElement.parentNode) return;
    // Only a stylesheet after ours can out-order it (scripts and meta tags cannot)
    let later = this.styleElement.nextElementSibling;
    while (later && !isStylesheetNode(later)) later = later.nextElementSibling;
    if (!later && this.styleElement.parentNode === document.head) return;
    document.head.appendChild(this.styleElement);
    if (this.resyncUtilitiesText) this.resyncUtilitiesText();
};

// Any <link> counts: a preload can become a stylesheet after insertion
function isStylesheetNode(node) {
    return node.localName === 'style' || node.localName === 'link';
}

// When any element is added to head after ours, move #manifest-styles to end. Handles CDN load order (e.g. Tailwind injecting after we run).
TailwindCompiler.prototype.setupUtilityStylesOrderObserver = function () {
    if (!document.head || !this.styleElement) return;
    const self = this;
    const observer = new MutationObserver((mutations) => {
        for (const mutation of mutations) {
            if (mutation.type !== 'childList' || !mutation.addedNodes.length) continue;
            for (const node of mutation.addedNodes) {
                if (node.nodeType !== Node.ELEMENT_NODE || node === self.styleElement) continue;
                if (!isStylesheetNode(node)) continue;
                self.ensureUtilityStylesLast();
                break;
            }
        }
    });
    observer.observe(document.head, { childList: true, subtree: false });
};

// Schedule ensureUtilityStylesLast at 0ms, 100ms, 500ms so we win when Tailwind (or other scripts) inject styles later (e.g. CDN).
TailwindCompiler.prototype.scheduleEnsureUtilityStylesLast = function () {
    const self = this;
    [0, 100, 500].forEach((ms) => {
        setTimeout(() => self.ensureUtilityStylesLast(), ms);
    });
};

// Tailwind browser runtime output and baked prerender utilities: not theme sources
function isGeneratedUtilitiesStyle(style) {
    return style.hasAttribute('data-mnfst-utilities') ||
        (!style.id && (style.textContent || '').trimStart().startsWith('/*! tailwindcss'));
}

// Discover CSS files from stylesheets and imports
TailwindCompiler.prototype.discoverCssFiles = function () {
    try {
        // Get all stylesheets from the document
        const stylesheets = Array.from(document.styleSheets);

        // Process each stylesheet
        for (const sheet of stylesheets) {
            try {
                // Process local files and framework CDN files (manifestjs, mnfst)
                const isFrameworkCdn = (href) =>
                    href.includes('manifestjs') || href.includes('mnfst') ||
                    (href.includes('jsdelivr') && (href.includes('manifestjs') || href.includes('mnfst'))) ||
                    (href.includes('unpkg') && (href.includes('manifestjs') || href.includes('mnfst')));
                if (sheet.href && (
                    sheet.href.startsWith(window.location.origin) ||
                    isFrameworkCdn(sheet.href)
                )) {
                    this.cssFiles.add(sheet.href);
                }

                // Get all @import rules (local and framework CDN)
                const rules = Array.from(sheet.cssRules || []);
                for (const rule of rules) {
                    if (rule.type === CSSRule.IMPORT_RULE && rule.href && (
                        rule.href.startsWith(window.location.origin) ||
                        isFrameworkCdn(rule.href)
                    )) {
                        this.cssFiles.add(rule.href);
                    }
                }
            } catch (e) {
                // Skip stylesheets that can't be accessed (external CDN files, CORS, etc.)
            }
        }

        // Add any inline styles (exclude generated styles)
        const styleElements = document.querySelectorAll('style:not(#manifest-styles)');
        for (const style of styleElements) {
            if (isGeneratedUtilitiesStyle(style)) continue;
            if (style.textContent && style.textContent.trim()) {
                const id = style.id || `inline-style-${Array.from(styleElements).indexOf(style)}`;
                // Synthetic ids aren't on the element: keep it for fetchThemeContent
                if (!this.inlineStyleSources) this.inlineStyleSources = new Map();
                this.inlineStyleSources.set(id, style);
                this.cssFiles.add('inline:' + id);
            }
        }
    } catch (error) {
        console.warn('Error discovering CSS files:', error);
    }
};

// Scan static HTML files and components for classes
TailwindCompiler.prototype.scanStaticClasses = async function () {
    if (this.staticScanPromise) {
        return this.staticScanPromise;
    }

    this.staticScanPromise = (async () => {
        try {
            const staticClasses = new Set();

            // 1. Scan index.html content
            const htmlContent = document.documentElement.outerHTML;
            this.extractClassesFromHTML(htmlContent, staticClasses);

            // 2. Scan component files from manifest
            // Wait for components registry to be ready (with timeout)
            let registry = window.ManifestComponentsRegistry;
            const maxWaitTime = 2000; // Wait up to 2 seconds for registry
            const checkInterval = 50;
            let waited = 0;
            
            while (!registry && waited < maxWaitTime) {
                await new Promise(resolve => setTimeout(resolve, checkInterval));
                registry = window.ManifestComponentsRegistry;
                waited += checkInterval;
            }
            
            const componentUrls = [];

            // An accepted skip stamp was baked from these same files: nothing to learn by fetching them
            const stamp = window.__tailwindStamp;
            const baked = !!(stamp && stamp.accepted === true && stamp.mode === 'skip');

            if (!baked && registry && registry.manifest) {
                // Get all component paths from manifest
                const allComponents = [
                    ...(registry.manifest.preloadedComponents || []),
                    ...(registry.manifest.components || [])
                ];
                componentUrls.push(...allComponents);
            }

            const componentPromises = componentUrls.map(async (url) => {
                try {
                    // The components loader already holds or is fetching this file: share it
                    const loader = window.ManifestComponentsLoader;
                    const name = url.split('/').pop().replace('.html', '');
                    const held = loader && (loader.cache?.[name] || loader._raw?.[name]);
                    if (held) {
                        const html = await held;
                        if (html) { this.extractClassesFromHTML(html, staticClasses); return; }
                    }
                    // Use root-relative URL first to avoid 404s on doc routes (e.g. /getting-started/...)
                    const rootRelative = url.startsWith('/') ? url : '/' + url;
                    const pathsToTry = [rootRelative, url];
                    for (const path of pathsToTry) {
                        try {
                            const response = await fetch(path);
                            if (response.ok) {
                                const html = await response.text();
                                this.extractClassesFromHTML(html, staticClasses);
                                break;
                            }
                        } catch (e) {
                            continue;
                        }
                    }
                } catch (error) {
                    // Silently ignore missing components
                }
            });

            await Promise.all(componentPromises);

            // Cache static classes
            for (const cls of staticClasses) {
                if (this.staticClassCache.has(cls)) continue;
                this.staticClassCache.add(cls);
                if (this._engineGate) this.checkEngineToken(cls);
            }

            this.hasScannedStatic = true;

            return staticClasses;
        } catch (error) {
            console.warn('[TailwindCompiler] Error scanning static classes:', error);
            this.hasScannedStatic = true;
            return new Set();
        }
    })();

    return this.staticScanPromise;
};

// Character references in an attribute value, as the parser decodes them
const ATTRIBUTE_ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
function decodeAttributeValue(value) {
    if (!value || !value.includes('&')) return value;
    return value.replace(/&(?:#(\d+)|#x([0-9a-f]+)|(amp|lt|gt|quot|apos));/gi, (m, dec, hex, name) => {
        if (name) return ATTRIBUTE_ENTITIES[name.toLowerCase()] ?? m;
        const code = dec ? parseInt(dec, 10) : parseInt(hex, 16);
        return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : m;
    });
}

// Extract classes from HTML content
TailwindCompiler.prototype.extractClassesFromHTML = function (html, classSet) {
    // Literal class="..."/class='...' only — lookbehind excludes `:class=`
    // (Alpine binding), whose "class=" substring would otherwise match and
    // truncate at the literal's first internal quote, leaking a stray '{'.
    // Backreference to the opening quote (rather than stopping at either
    // quote char) so an arbitrary Tailwind value containing the OTHER quote
    // character — `content-['*']`, `content-['']` — survives instead of
    // truncating the whole class list at its first `'`.
    // Whitespace-only split below keeps every token Tailwind would accept
    // (variants, arbitrary values, leading '-', '!'); only x-/$ tokens drop.
    const classRegex = /(?<![:\w])class=(?:(["'])((?:(?!\1)[\s\S])*)\1|([^\s"'=<>`]+))/g;
    let match;

    while ((match = classRegex.exec(html)) !== null) {
        const classString = decodeAttributeValue(match[2] ?? match[3]);
        const classes = classString.split(/\s+/).filter(Boolean);
        for (const cls of classes) {
            if (cls && !cls.startsWith('x-') && !cls.startsWith('$')) {
                classSet.add(cls);
            }
        }
    }

    // x-transition:enter/leave(-start|-end) values are class lists
    const transitionRegex = /(?<![\w:-])x-transition:[\w.-]+=(?:(["'])((?:(?!\1)[\s\S])*)\1|([^\s"'=<>`]+))/g;
    while ((match = transitionRegex.exec(html)) !== null) {
        for (const cls of decodeAttributeValue(match[2] ?? match[3]).split(/\s+/)) {
            if (cls && !cls.startsWith('x-') && !cls.startsWith('$')) classSet.add(cls);
        }
    }

    // Alpine class bindings: every literal they could apply
    const bindingRegex = /(?<![\w-])(?::|x-bind:)class=(["'])((?:(?!\1)[\s\S])*)\1/g;
    while ((match = bindingRegex.exec(html)) !== null) {
        this.collectBindingClasses(match[2], classSet);
    }

    // x-data is arbitrary JS: keep single-token string literals only
    const alpineRegex = /x-data=["']([^"']+)["']/g;
    while ((match = alpineRegex.exec(html)) !== null) {
        const content = match[1];
        const classMatches = content.match(/['"`]([^'"`\s]+)['"`]/g);
        if (classMatches) {
            for (const classMatch of classMatches) {
                const cls = classMatch.replace(/['"`]/g, '');
                // Skip punctuation-only literals such as split('/')
                if (cls && !cls.startsWith('$') && !cls.includes('(') && /[a-zA-Z0-9]/.test(cls)) {
                    classSet.add(cls);
                }
            }
        }
    }
};

// Class names a :class / x-bind:class expression can apply: string literals and object keys
TailwindCompiler.prototype.collectBindingClasses = function (expr, classSet) {
    if (!expr) return;
    if (expr.includes('&')) expr = expr.replace(/&quot;/g, '"').replace(/&#0?39;|&apos;/g, "'").replace(/&amp;/g, '&');
    const add = (token) => {
        if (!token || token.startsWith('x-') || token.startsWith('$') || !/[a-zA-Z0-9]/.test(token)) return;
        if (token.includes('://') || /^\d+:/.test(token)) return; // URLs, times
        if ((token.includes('[') ? /[{}'"`$;]/ : /[(){}'"`$;,]/).test(token)) return;
        classSet.add(token);
    };
    const literal = /(['"`])((?:\\[\s\S]|(?!\1)[^\\])*)\1/g;
    let m;
    while ((m = literal.exec(expr)) !== null) {
        for (const token of m[2].split(/\s+/)) add(token);
        if (m[1] === '`' && m[2].includes('${')) this.collectBindingClasses(m[2].replace(/`/g, ' '), classSet);
    }
    const bareKey = /[{,]\s*([A-Za-z_][\w-]*)\s*:/g;
    while ((m = bareKey.exec(expr)) !== null) add(m[1]);
};

// Get all used classes from static and dynamic sources
TailwindCompiler.prototype.getUsedClasses = function () {
    try {
        const allClasses = new Set();
        const usedVariableSuffixes = new Set();

        // Add static classes (pre-scanned)
        for (const cls of this.staticClassCache) {
            allClasses.add(cls);
        }
        // Classes seen so far, including binding literals not yet in the DOM
        for (const cls of this.dynamicClassCache) {
            allClasses.add(cls);
        }

        // Scan current DOM for dynamic classes only
        const elements = document.getElementsByTagName('*');
        for (const element of elements) {
            let classes = [];
            if (typeof element.className === 'string') {
                classes = element.className.split(/\s+/).filter(Boolean);
            } else if (element.classList) {
                classes = Array.from(element.classList);
            }

            for (const cls of classes) {
                if (!cls) continue;

                // Skip classes using configurable patterns
                const isIgnoredClass = this.ignoredClassPatterns.some(pattern =>
                    pattern.test(cls)
                );

                if (isIgnoredClass) {
                    continue;
                }

                // Add all classes (static + dynamic)
                allClasses.add(cls);

                // Track dynamic classes separately
                if (!this.staticClassCache.has(cls) && !this.dynamicClassCache.has(cls)) {
                    this.dynamicClassCache.add(cls);
                    if (this._engineGate) this.checkEngineToken(cls);
                }
            }
        }

        // Process all classes for variable suffixes
        for (const cls of allClasses) {
            // Extract base class and variants
            const parts = cls.split(':');
            const baseClass = parts[parts.length - 1];

            // Extract suffix for variable matching
            const classParts = baseClass.split('-');
            if (classParts.length > 1) {
                let suffix = classParts.slice(1).join('-');

                // Handle opacity modifiers (like /90, /50)
                let baseSuffix = suffix;
                if (suffix.includes('/')) {
                    const parts = suffix.split('/');
                    baseSuffix = parts[0];
                    const opacity = parts[1];

                    // Add both the base suffix and the full suffix with opacity
                    usedVariableSuffixes.add(baseSuffix);
                    usedVariableSuffixes.add(suffix); // Keep the full suffix with opacity
                } else {
                    usedVariableSuffixes.add(suffix);
                }

                // For compound classes like text-content-subtle, also add the full suffix
                if (classParts.length > 2) {
                    const fullSuffix = classParts.slice(1).join('-');
                    if (fullSuffix.includes('/')) {
                        usedVariableSuffixes.add(fullSuffix.split('/')[0]);
                    } else {
                        usedVariableSuffixes.add(fullSuffix);
                    }
                }
            }
        }

        const result = {
            classes: this.filterStaticallyCoveredClasses(Array.from(allClasses)),
            variableSuffixes: Array.from(usedVariableSuffixes)
        };

        return result;
    } catch (error) {
        console.error('Error getting used classes:', error);
        return { classes: [], variableSuffixes: [] };
    }
};

function isDevHostname(host) {
    const h = String(host || '').toLowerCase();
    return !h || h === 'localhost' || h === '127.0.0.1' || h === '[::1]' || h === '::1' || h === '0.0.0.0' ||
        h.endsWith('.localhost') || h.endsWith('.local') || h.endsWith('.test');
}

// Fetch theme content from CSS files
TailwindCompiler.prototype.fetchThemeContent = async function () {
    const contents = [];
    const fetchPromises = [];

    // If we haven't discovered CSS files yet, do it now
    if (this.cssFiles.size === 0) {
        this.discoverCssFiles();
    }

    // Process all files concurrently; results keep stylesheet order, not arrival order
    let index = -1;
    for (const source of this.cssFiles) {
        const slot = ++index;
        const fetchPromise = (async () => {
            try {
                let content = '';
                let needsFetch = true;

                if (source.startsWith('inline:')) {
                    const styleId = source.replace('inline:', '');
                    const kept = this.inlineStyleSources && this.inlineStyleSources.get(styleId);
                    const styleElement = (kept && kept.isConnected) ? kept : styleId ?
                        document.getElementById(styleId) :
                        document.querySelector('style');
                    if (styleElement) {
                        content = styleElement.textContent;
                    }
                    needsFetch = false;
                } else {
                    // Smart caching: use session storage + timestamp approach
                    const cacheKey = source;
                    const cached = this.cssContentCache.get(cacheKey);
                    const now = Date.now();

                    // Different cache times based on file source
                    let cacheTime;
                    if (source.includes('manifestjs') || source.includes('mnfst') || source.includes('jsdelivr') || source.includes('unpkg')) {
                        // CDN files: cache longer (5 minutes for static, 1 minute for dynamic)
                        cacheTime = this.hasScannedStatic ? 60000 : 300000;
                    } else {
                        // Local files: shorter cache (5 seconds for dynamic, 30 seconds for static)
                        cacheTime = this.hasScannedStatic ? 5000 : 30000;
                    }

                    // Off a dev host a stylesheet never changes under a loaded page: fetch once, from the HTTP cache
                    const dev = isDevHostname(location.hostname);
                    if (cached && (!dev || (now - cached.timestamp) < cacheTime)) {
                        content = cached.content;
                        needsFetch = false;
                    }

                    if (needsFetch) {
                        // Dev: cache-bust so an edited stylesheet is re-read
                        const url = dev ? `${source}${source.includes('?') ? '&' : '?'}t=${Math.floor(now / 1000)}` : source;

                        // Overlapping compiles share one request
                        const inflight = this._cssInflight || (this._cssInflight = new Map());
                        let pending = inflight.get(url);
                        if (!pending) {
                            pending = fetch(url).then(response => (response.ok ? response.text() : null));
                            inflight.set(url, pending);
                            const done = () => inflight.delete(url);
                            pending.then(done, done);
                        }
                        content = await pending;

                        if (content === null) {
                            console.warn('Failed to fetch stylesheet:', url);
                            return;
                        }

                        // Cache the content with timestamp
                        this.cssContentCache.set(cacheKey, {
                            content: content,
                            timestamp: now
                        });
                    }
                }

                if (content) {
                    contents[slot] = content;
                }
            } catch (error) {
                console.warn(`Error fetching CSS from ${source}:`, error);
            }
        })();
        fetchPromises.push(fetchPromise);
    }

    // Wait for all fetches to complete
    await Promise.all(fetchPromises);
    const themeContents = new Set(contents.filter(Boolean));

    // Order-free identity (fetches land in any order) for "theme unchanged" checks
    this.lastThemeKey = Array.from(themeContents).sort().join('\n');
    this.lastThemeCss = Array.from(themeContents).join('\n');
    return this.lastThemeCss;
};

// Extract CSS variables from CSS text
TailwindCompiler.prototype.extractThemeVariables = function (cssText) {
    const variables = new Map();

    // Extract ALL CSS custom properties from ANY declaration block. Terminator
    // is a lookahead (`;` or `}`) rather than a consumed `;` so the last
    // declaration in a block still matches when the author omits the
    // trailing semicolon (valid CSS, e.g. `:root{--x:1rem}`).
    const varRegex = /--([\w-]+):\s*([^;}]+)(?=[;}])/g;

    let varMatch;
    while ((varMatch = varRegex.exec(cssText)) !== null) {
        const name = varMatch[1];
        const value = varMatch[2].trim();
        variables.set(name, value);
    }

    return variables;
};

// Extract custom utilities from CSS text
TailwindCompiler.prototype.extractCustomUtilities = function (cssText) {
    const utilities = new Map();

    // Helper to ensure CSS is always a string
    const ensureCssString = (css) => {
        if (typeof css === 'string') {
            // Clean up any [object Object] that might have snuck in
            return css.replace(/\[object Object\](;?\s*)/g, '').trim();
        }
        if (css && typeof css === 'object' && css.css) {
            return ensureCssString(css.css);
        }
        const stringified = String(css);
        // Return empty string instead of [object Object]
        if (stringified === '[object Object]') {
            return '';
        }
        return stringified;
    };

    // Extract custom utility classes from CSS
    // Match: .classname or .!classname (where classname can contain word chars and hyphens)
    const utilityRegex = /(?:@layer\s+utilities\s*{[^}]*}|^)(?:[^{}]*?)(?:^|\s)(\.!?[\w-]+)\s*{([^}]+)}/gm;

    let match;
    while ((match = utilityRegex.exec(cssText)) !== null) {
        const className = match[1].substring(1); // Remove the leading dot
        const cssRules = match[2].trim();

        // Skip if it's a Tailwind-generated class (check base name without !)
        const baseClassName = className.startsWith('!') ? className.slice(1) : className;
        if (this.isTailwindGeneratedClass(baseClassName)) {
            continue;
        }

        // Check if CSS rules contain !important
        const hasImportant = /\s!important/.test(cssRules);
        const classHasImportantPrefix = className.startsWith('!');

        // Determine final CSS rules
        let finalCssRules = cssRules;
        if (classHasImportantPrefix) {
            // Class has ! prefix, ensure CSS has !important
            if (!hasImportant) {
                finalCssRules = cssRules.includes(';') ?
                    cssRules.replace(/;/g, ' !important;') :
                    cssRules + ' !important';
            }
        } else {
            // Class doesn't have ! prefix, remove !important if present
            if (hasImportant) {
                finalCssRules = cssRules.replace(/\s!important/g, '');
            }
        }

        // Store the utility class with its full name (including ! prefix) as the key
        // This ensures !col is stored separately from col
        // Ensure CSS is always a string
        const cssString = ensureCssString(finalCssRules);
        if (utilities.has(className)) {
            const existingRules = utilities.get(className);
            const existingCssString = ensureCssString(existingRules);
            utilities.set(className, `${existingCssString}; ${cssString}`);
        } else {
            utilities.set(className, cssString);
        }
    }

    // Also look for :where() selectors which are common in Manifest utilities
    // Handle both single class and multiple class selectors
    // Use a function to properly match braces for nested rules
    const extractWhereSelectors = (text) => {
        const matches = [];
        let i = 0;
        while (i < text.length) {
            // Find :where(
            const whereStart = text.indexOf(':where(', i);
            if (whereStart === -1) break;

            // Find matching closing paren for :where(
            let parenDepth = 1;
            let j = whereStart + 7; // Skip ':where('
            while (j < text.length && parenDepth > 0) {
                if (text[j] === '(') parenDepth++;
                else if (text[j] === ')') parenDepth--;
                j++;
            }
            if (parenDepth > 0) {
                i = whereStart + 1;
                continue; // Malformed, skip
            }

            const selectorContent = text.slice(whereStart + 7, j - 1);

            // Skip whitespace and find opening brace
            while (j < text.length && /\s/.test(text[j])) j++;
            if (j >= text.length || text[j] !== '{') {
                i = whereStart + 1;
                continue;
            }

            // Find matching closing brace (handle nested braces)
            let braceDepth = 1;
            let blockStart = j + 1;
            j++;
            while (j < text.length && braceDepth > 0) {
                if (text[j] === '{') braceDepth++;
                else if (text[j] === '}') braceDepth--;
                j++;
            }
            if (braceDepth > 0) {
                i = whereStart + 1;
                continue; // Malformed, skip
            }

            const cssRules = text.slice(blockStart, j - 1).trim();
            matches.push({ selectorContent, cssRules, fullMatch: text.slice(whereStart, j) });
            i = j;
        }
        return matches;
    };

    const whereMatches = extractWhereSelectors(cssText);
    for (const match of whereMatches) {
        const selectorContent = match.selectorContent;
        const cssRules = match.cssRules;

        // Check if CSS rules contain !important
        const hasImportant = /\s!important/.test(cssRules);

        // Extract individual class names from the selector, including those with ! prefix
        // Match: .classname or .!classname (where classname can contain word chars and hyphens)
        const classMatches = selectorContent.match(/\.(!?[\w-]+)/g);
        if (classMatches) {
            for (const classMatch of classMatches) {
                const className = classMatch.substring(1); // Remove the leading dot

                // Skip if it's a Tailwind-generated class (but check base name without !)
                const baseClassName = className.startsWith('!') ? className.slice(1) : className;
                if (this.isTailwindGeneratedClass(baseClassName)) {
                    continue;
                }

                // Determine if this class should have !important
                // Only apply !important if the class name itself starts with ! (e.g., !col)
                const classHasImportantPrefix = className.startsWith('!');
                let finalCssRules = cssRules;

                if (classHasImportantPrefix) {
                    // Class has ! prefix, ensure CSS has !important
                    if (!hasImportant) {
                        finalCssRules = cssRules.includes(';') ?
                            cssRules.replace(/;/g, ' !important;') :
                            cssRules + ' !important';
                    }
                } else {
                    // Class doesn't have ! prefix, remove !important if present
                    if (hasImportant) {
                        finalCssRules = cssRules.replace(/\s!important/g, '');
                    }
                }

                // Store the class with its full name (including ! prefix) as the key
                // This ensures !col is stored separately from col
                // Store as selector-aware object to preserve :where() context for variants
                // Mark as fullBlock since it contains nested rules
                const storageKey = className;
                const originalSelector = `:where(${selectorContent})`;
                // Ensure CSS is always a string
                const cssString = ensureCssString(finalCssRules);
                const value = {
                    selector: originalSelector,
                    css: cssString,
                    fullBlock: true // :where() blocks often contain nested rules
                };

                // Combine CSS rules if the class already exists
                if (utilities.has(storageKey)) {
                    const existing = utilities.get(storageKey);
                    // If existing is a string, convert to array format
                    if (typeof existing === 'string') {
                        const existingCssString = ensureCssString(existing);
                        utilities.set(storageKey, [
                            { selector: `.${className}`, css: existingCssString },
                            value
                        ]);
                    } else if (Array.isArray(existing)) {
                        // Check if this selector already exists in the array
                        const found = existing.find(e => e.selector === value.selector);
                        if (found) {
                            // Ensure both are strings before concatenating
                            const foundCss = ensureCssString(found.css);
                            const valueCss = ensureCssString(value.css);
                            found.css = `${foundCss}; ${valueCss}`;
                        } else {
                            existing.push(value);
                        }
                    } else if (existing && existing.selector) {
                        // Convert single object to array
                        if (existing.selector === value.selector) {
                            // Ensure both are strings before concatenating
                            const existingCss = ensureCssString(existing.css);
                            const valueCss = ensureCssString(value.css);
                            existing.css = `${existingCss}; ${valueCss}`;
                            utilities.set(storageKey, [existing]);
                        } else {
                            utilities.set(storageKey, [existing, value]);
                        }
                    }
                } else {
                    utilities.set(storageKey, [value]);
                }
            }
        }
    }

    // Fallback: detect classes inside compound selectors (e.g., aside[popover].appear-start { ... })
    // Use brace matching to handle nested rules properly
    try {
        let i = 0;
        while (i < cssText.length) {
            // Skip whitespace
            while (i < cssText.length && /\s/.test(cssText[i])) i++;
            if (i >= cssText.length) break;

            // Skip at-rules
            if (cssText[i] === '@') {
                // Skip to next line or closing brace
                while (i < cssText.length && cssText[i] !== '\n' && cssText[i] !== '}') i++;
                continue;
            }

            // Capture selector up to '{'
            let selStart = i;
            while (i < cssText.length && cssText[i] !== '{') i++;
            if (i >= cssText.length) break;
            const selector = cssText.slice(selStart, i).trim();

            // Find matching '}' with brace depth (handles nested braces)
            i++; // skip '{'
            let depth = 1;
            let blockStart = i;
            while (i < cssText.length && depth > 0) {
                if (cssText[i] === '{') depth++;
                else if (cssText[i] === '}') depth--;
                i++;
            }
            if (depth > 0) {
                // Malformed, skip
                continue;
            }
            const cssRules = cssText.slice(blockStart, i - 1).trim();

            // Skip at-rules and keyframes/selectors without classes
            if (selector.startsWith('@')) continue;

            // Match: .classname or .!classname
            const classMatches = selector.match(/\.!?[A-Za-z0-9_-]+/g);
            if (!classMatches) continue;

            // Check if CSS rules contain !important
            const hasImportant = /\s!important/.test(cssRules);

            for (const classToken of classMatches) {
                const className = classToken.substring(1); // Remove the leading dot

                // Skip Tailwind-generated or already captured classes (check base name without !)
                const baseClassName = className.startsWith('!') ? className.slice(1) : className;
                if (this.isTailwindGeneratedClass(baseClassName)) continue;

                // Determine if this class should have !important
                const classHasImportantPrefix = className.startsWith('!');
                let finalCssRules = cssRules;

                if (classHasImportantPrefix) {
                    // Class has ! prefix, ensure CSS has !important
                    if (!hasImportant) {
                        finalCssRules = cssRules.includes(';') ?
                            cssRules.replace(/;/g, ' !important;') :
                            cssRules + ' !important';
                    }
                } else {
                    // Class doesn't have ! prefix, remove !important if present
                    if (hasImportant) {
                        finalCssRules = cssRules.replace(/\s!important/g, '');
                    }
                }

                // Store the class with its full name (including ! prefix) as the key
                // Ensure CSS is always a string
                const cssString = ensureCssString(finalCssRules);
                if (utilities.has(className)) {
                    const existingRules = utilities.get(className);

                    // Handle arrays properly - don't stringify them
                    if (Array.isArray(existingRules)) {
                        // If existing is an array, add this as a new entry
                        // Create a simple selector entry for the compound selector
                        utilities.set(className, [...existingRules, {
                            selector: `.${className}`,
                            css: cssString,
                            fullBlock: true // Compound selectors often have nested rules
                        }]);
                    } else {
                        // Existing is a string or object - convert to array format
                        const existingCssString = ensureCssString(existingRules);
                        utilities.set(className, [
                            { selector: `.${className}`, css: existingCssString },
                            { selector: `.${className}`, css: cssString, fullBlock: true }
                        ]);
                    }
                } else {
                    utilities.set(className, cssString);
                }
            }
        }
    } catch (e) {
        // Be tolerant: this is a best-effort extractor
    }

    // Universal fallback with basic nesting resolution for selectors using '&'
    // Captures context like :where(aside[popover]) &.appear-start &:not(:popover-open)
    try {
        const rules = [];

        // Minimal nested CSS resolver: scans and builds combined selectors
        // Only stores top-level rules with their full block content (including nested blocks)
        const resolveNested = (text, parentSelector = '', isTopLevel = true) => {
            let i = 0;
            while (i < text.length) {
                // Skip whitespace
                while (i < text.length && /\s/.test(text[i])) i++;
                if (i >= text.length) break;

                // Capture selector up to '{'
                let selStart = i;
                while (i < text.length && text[i] !== '{') i++;
                if (i >= text.length) break;
                const rawSelector = text.slice(selStart, i).trim();

                // Find matching '}' with brace depth
                i++; // skip '{'
                let depth = 1;
                let blockStart = i;
                while (i < text.length && depth > 0) {
                    if (text[i] === '{') depth++;
                    else if (text[i] === '}') depth--;
                    i++;
                }
                const block = text.slice(blockStart, i - 1);

                // Build combined selector by replacing '&' with parentSelector
                const combinedSelector = parentSelector
                    ? rawSelector.replace(/&/g, parentSelector).trim()
                    : rawSelector.trim();

                // Only store top-level rules (not nested blocks) with their full content
                // This preserves @starting-style and other nested at-rules in the CSS
                if (isTopLevel) {
                    const fullBlock = block.trim();
                    if (fullBlock) {
                        rules.push({ selector: combinedSelector, css: fullBlock, fullBlock: true });
                    }
                }

                // Recurse into nested blocks but don't store them separately
                // They're already included in the parent block's CSS
                resolveNested(block, combinedSelector, false);
            }
        };

        resolveNested(cssText, '');

        // Map resolved rules to utilities by class token presence
        for (const rule of rules) {
            // Clean selector: strip comments and normalize whitespace
            let cleanedSelector = rule.selector.replace(/\/\*[^]*?\*\//g, '').replace(/\s+/g, ' ').trim();
            // Match: .classname or .!classname
            const classTokens = cleanedSelector.match(/\.!?[A-Za-z0-9_-]+/g);
            if (!classTokens) continue;

            // Check if CSS rules contain !important
            const hasImportant = /\s!important/.test(rule.css);

            for (const token of classTokens) {
                const className = token.slice(1); // Remove the leading dot

                // Skip Tailwind-generated classes (check base name without !)
                const baseClassName = className.startsWith('!') ? className.slice(1) : className;
                if (this.isTailwindGeneratedClass(baseClassName)) continue;

                // Determine if this class should have !important
                const classHasImportantPrefix = className.startsWith('!');
                let finalCss = rule.css;

                if (classHasImportantPrefix) {
                    // Class has ! prefix, ensure CSS has !important
                    if (!hasImportant) {
                        finalCss = rule.css.includes(';') ?
                            rule.css.replace(/;/g, ' !important;') :
                            rule.css + ' !important';
                    }
                } else {
                    // Class doesn't have ! prefix, remove !important if present
                    if (hasImportant) {
                        finalCss = rule.css.replace(/\s!important/g, '');
                    }
                }

                // Store selector-aware utility so variants preserve context and pseudos
                // Use full className (including !) as the key
                // Preserve fullBlock flag if present
                // Ensure CSS is always a string
                const cssString = ensureCssString(finalCss);
                const value = {
                    selector: cleanedSelector,
                    css: cssString,
                    fullBlock: rule.fullBlock || false
                };
                if (utilities.has(className)) {
                    const existing = utilities.get(className);
                    if (typeof existing === 'string') {
                        const existingCssString = ensureCssString(existing);
                        utilities.set(className, [{ selector: `.${className}`, css: existingCssString }, value]);
                    } else if (Array.isArray(existing)) {
                        const found = existing.find(e => e.selector === value.selector);
                        if (found) {
                            // Ensure both are strings before concatenating
                            const foundCss = ensureCssString(found.css);
                            const valueCss = ensureCssString(value.css);
                            found.css = `${foundCss}; ${valueCss}`;
                        } else {
                            existing.push(value);
                        }
                    } else if (existing && existing.selector) {
                        if (existing.selector === value.selector) {
                            // Ensure both are strings before concatenating
                            const existingCss = ensureCssString(existing.css);
                            const valueCss = ensureCssString(value.css);
                            existing.css = `${existingCss}; ${valueCss}`;
                            utilities.set(className, [existing]);
                        } else {
                            utilities.set(className, [existing, value]);
                        }
                    }
                } else {
                    utilities.set(className, [value]);
                }
            }
        }
    } catch (e) {
        // Tolerate parsing errors; this is best-effort
    }

    // Dedupe per class: the four parser passes can capture the same rule with
    // differing whitespace/selector order; normalize before comparing.
    for (const [className, value] of utilities.entries()) {
        if (!Array.isArray(value)) continue;
        const seen = new Set();
        const deduped = [];
        for (const entry of value) {
            if (!entry || typeof entry !== 'object') continue;
            const sel = String(entry.selector || '').replace(/\s+/g, ' ').trim();
            const css = String(entry.css || '').replace(/\s+/g, ' ').trim();
            if (!css) continue;
            const key = `${sel} ${css}`;
            if (seen.has(key)) continue;
            seen.add(key);
            deduped.push(entry);
        }
        if (deduped.length > 0) {
            utilities.set(className, deduped);
        }
    }

    return utilities;
};

// Check if a class name looks like a Tailwind-generated class
TailwindCompiler.prototype.isTailwindGeneratedClass = function (className) {
    // Check if this looks like a Tailwind-generated class
    const tailwindPatterns = [
        /^[a-z]+-\d+$/, // spacing, sizing classes like p-4, w-10
        /^[a-z]+-\[/, // arbitrary values like w-[100px]
        /^(text|bg|border|ring|shadow|opacity|scale|rotate|translate|skew|origin|transform|transition|duration|delay|ease|animate|backdrop|blur|brightness|contrast|drop-shadow|grayscale|hue-rotate|invert|saturate|sepia|filter|backdrop-)/, // common Tailwind prefixes
        /^(sm|md|lg|xl|2xl):/, // responsive prefixes
        /^(hover|focus|active|disabled|group-hover|group-focus|peer-hover|peer-focus):/, // state prefixes
        /^(dark|light):/, // theme prefixes
        /^!/, // important modifier
        /^\[/, // arbitrary selectors
    ];

    return tailwindPatterns.some(pattern => pattern.test(className));
};

// `[data-good]`, `[data-tone="good"]`, `[aria-busy="true"]` for a data-/aria- variant's remainder
function attributeVariantCondition(kind, rest) {
    if (rest.startsWith('[') && rest.endsWith(']')) {
        const m = rest.slice(1, -1).match(/^([a-zA-Z0-9_-]+)(?:([~|^$*]?=)(.+))?$/);
        if (!m) return null;
        if (!m[2]) return `[${kind}-${m[1]}]`;
        const value = m[3].replace(/^(['"])(.*)\1$/, '$2').replace(/_/g, ' ').replace(/"/g, '\\"');
        return `[${kind}-${m[1]}${m[2]}"${value}"]`;
    }
    if (!/^[a-zA-Z0-9_-]+$/.test(rest)) return null;
    return kind === 'aria' ? `[aria-${rest}="true"]` : `[data-${rest}]`;
}

// Parse a class name into its components (variants, base class, important)
TailwindCompiler.prototype.parseClassName = function (className) {
    // Check cache first
    if (this.classCache.has(className)) {
        return this.classCache.get(className);
    }

    const result = {
        important: className.startsWith('!'),
        variants: [],
        baseClass: className
    };

    // Remove important modifier if present
    if (result.important) {
        className = className.slice(1);
    }

    // Split by variant separator, but preserve content within brackets
    const parts = [];
    let current = '';
    let bracketDepth = 0;

    for (let i = 0; i < className.length; i++) {
        const char = className[i];

        if (char === '[') {
            bracketDepth++;
        } else if (char === ']') {
            bracketDepth--;
        }

        if (char === ':' && bracketDepth === 0) {
            parts.push(current);
            current = '';
        } else {
            current += char;
        }
    }
    parts.push(current); // Add the last part

    result.baseClass = parts.pop(); // Last part is always the base class

    // Process variants in order (left to right)
    result.variants = parts.map(variant => {
        // FIRST: Check for exact variant matches (most common case)
        const exactSelector = this.variants[variant];
        if (exactSelector) {
            return {
                name: variant,
                selector: exactSelector,
                isArbitrary: false
            };
        }

        // SECOND: Check for arbitrary selector variants [&_selector]
        if (variant.startsWith('[') && variant.endsWith(']')) {
            const arbitrarySelector = variant.slice(1, -1); // Remove brackets
            if (arbitrarySelector.startsWith('&')) {
                return {
                    name: variant,
                    selector: arbitrarySelector,
                    isArbitrary: true
                };
            }
            // Handle arbitrary data variants like [data-state=active]
            if (arbitrarySelector.startsWith('data-')) {
                return {
                    name: variant,
                    selector: `[${arbitrarySelector}] &`,
                    isArbitrary: true
                };
            }
        }

        // THIRD: Handle parameterized variants (only if exact match not found)

        // Attribute variants (Tailwind v4): the condition sits on the element; group-/peer- move it to the marker
        const attrMatch = variant.match(/^(group-|peer-)?(data|aria)-(.+)$/);
        if (attrMatch) {
            const named = attrMatch[1] && /^&([[:][^&]*)$/.exec(this.variants[`${attrMatch[2]}-${attrMatch[3]}`] || '');
            const condition = named ? named[1] : attributeVariantCondition(attrMatch[2], attrMatch[3]);
            if (condition) {
                const selector = !attrMatch[1] ? `&${condition}`
                    : attrMatch[1] === 'group-' ? `:where(.group${condition}) &`
                    : `:where(.peer${condition}) ~ &`;
                return { name: variant, selector, isArbitrary: false };
            }
        }

        // Handle parameterized nth variants: nth-3, nth-last-2, nth-of-type-2, nth-last-of-type-2
        const nthMatch = variant.match(/^(nth|nth-last|nth-of-type|nth-last-of-type)-(\d+)$/);
        if (nthMatch) {
            const baseVariant = nthMatch[1];
            const param = nthMatch[2];
            const baseSelector = this.variants[baseVariant];
            if (baseSelector) {
                return {
                    name: variant,
                    selector: `${baseSelector}(${param})`,
                    isArbitrary: false
                };
            }
        }

        // Handle arbitrary nth variants: nth-[4n+1], nth-[2n], nth-last-[n+3], nth-of-type-[odd], etc.
        const nthArbitraryMatch = variant.match(/^(nth|nth-last|nth-of-type|nth-last-of-type)-\[(.+)\]$/);
        if (nthArbitraryMatch) {
            const baseVariant = nthArbitraryMatch[1];
            const param = nthArbitraryMatch[2];
            const baseSelector = this.variants[baseVariant];
            if (baseSelector) {
                return {
                    name: variant,
                    selector: `${baseSelector}(${param})`,
                    isArbitrary: false
                };
            }
        }

        // Handle parameterized has/not variants: has-[>p], not-\[hidden\]
        const hasMatch = variant.match(/^has-\[(.+)\]$/);
        if (hasMatch) {
            const param = hasMatch[1];
            const baseSelector = this.variants['has'];
            if (baseSelector) {
                return {
                    name: variant,
                    selector: `${baseSelector}(${param})`,
                    isArbitrary: false
                };
            }
        }

        // Handle not-\[...\] variants like not-\[hidden\]
        // The backslashes escape the brackets in the class name
        // Match: not-\[content\] where content may have escaped brackets
        const notMatch = variant.match(/^not-\\\[(.+?)\\\]$/);
        if (notMatch) {
            const param = notMatch[1];
            // The parameter is already clean (backslashes were just for escaping brackets in class name)
            const baseSelector = this.variants['not'];
            if (baseSelector) {
                return {
                    name: variant,
                    selector: `${baseSelector}([${param}])`,
                    isArbitrary: false
                };
            }
        }

        // Container query variants (Tailwind v4): @[size], @min-[size], @max-[size],
        // named @sm/@md/… and @max-sm/…, each optionally scoped to a /name container.
        // Tailwind emits these for its own utilities; recognising them here keeps them
        // off the "Unknown variant" path and lets the Manifest compiler apply them to
        // theme/semantic utilities too. The @-prefixed selector is wrapped as an
        // at-rule by the generator, producing `@container (width …) { … }`.
        if (variant.startsWith('@')) {
            const containerSizes = {
                '3xs': '16rem', '2xs': '18rem', 'xs': '20rem', 'sm': '24rem',
                'md': '28rem', 'lg': '32rem', 'xl': '36rem', '2xl': '42rem',
                '3xl': '48rem', '4xl': '56rem', '5xl': '64rem', '6xl': '72rem', '7xl': '80rem'
            };
            const slash = variant.indexOf('/');
            const name = slash !== -1 ? variant.slice(slash + 1) : '';
            const ctx = name ? `@container ${name}` : '@container';
            const body = (slash !== -1 ? variant.slice(0, slash) : variant).slice(1); // strip '@'
            let m;
            if (body === '' || body === 'container') {
                return { name: variant, selector: ctx, isArbitrary: false };
            }
            if ((m = body.match(/^(?:min-)?\[(.+)\]$/))) {
                return { name: variant, selector: `${ctx} (width >= ${m[1]})`, isArbitrary: false };
            }
            if ((m = body.match(/^max-\[(.+)\]$/))) {
                return { name: variant, selector: `${ctx} (width < ${m[1]})`, isArbitrary: false };
            }
            if ((m = body.match(/^max-(.+)$/))) {
                if (containerSizes[m[1]]) {
                    return { name: variant, selector: `${ctx} (width < ${containerSizes[m[1]]})`, isArbitrary: false };
                }
            } else if (containerSizes[body]) {
                return { name: variant, selector: `${ctx} (width >= ${containerSizes[body]})`, isArbitrary: false };
            }
            // Unrecognised @-form falls through to the warning below.
        }

        // Breakpoint ranges (Tailwind v4): max-md → width < md, min-md → width >= md, plus min-/max-[size]
        const rangeMatch = variant.match(/^(min|max)-(?:\[(.+)\]|(sm|md|lg|xl|2xl))$/);
        if (rangeMatch) {
            const named = rangeMatch[3] && /\(min-width:\s*([^)]+)\)/.exec(this.variants[rangeMatch[3]] || '');
            const size = rangeMatch[2] ? rangeMatch[2].replace(/_/g, ' ') : named && named[1].trim();
            if (size && !/[{};]/.test(size)) {
                return { name: variant, selector: `@media (width ${rangeMatch[1] === 'max' ? '<' : '>='} ${size})`, isArbitrary: false };
            }
        }

        // If no match found, warn once per unique token and return null.
        // Deduped so unsupported variants (e.g. container queries like
        // `@[10rem]:`) don't flood the console on every compile pass.
        if (!this._warnedVariants) this._warnedVariants = new Set();
        if (!this._warnedVariants.has(variant)) {
            this._warnedVariants.add(variant);
            console.warn(`Unknown variant: ${variant}`);
        }
        result.unknown = true;
        return null;
    }).filter(Boolean);

    // Cache the result
    this.classCache.set(className, result);
    return result;
};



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



// Static utilities sheet detection
// Publish/render may ship a precompiled utilities sheet — `<link rel="stylesheet"
// data-mnfst-utilities>` or `<style data-mnfst-utilities>`. Read the classes it
// already covers once so compile() only generates/patches what's left.

TailwindCompiler.prototype.findStaticUtilitiesElement = function () {
    try {
        return document.querySelector('link[rel="stylesheet"][data-mnfst-utilities], style[data-mnfst-utilities]');
    } catch (e) {
        return null;
    }
};

// Every shipped utilities sheet: the publish bake plus mnfst-render's prerender sheets
TailwindCompiler.prototype.findStaticUtilitiesElements = function () {
    try {
        return Array.from(document.querySelectorAll('link[rel="stylesheet"][data-mnfst-utilities], style[data-mnfst-utilities], link[rel="stylesheet"][href*="prerender.tailwind.css"], link[rel="stylesheet"][href*="prerender.utilities.css"]'));
    } catch (e) {
        return [];
    }
};

TailwindCompiler.prototype.hasShippedUtilitiesSheet = function () {
    return this.findStaticUtilitiesElements().length > 0;
};

// Top-level selector text only (skips declaration bodies, so values like
// `margin: .5rem` can't be mistaken for a `.5` class selector).
TailwindCompiler.prototype.extractSelectorsFromCssText = function (cssText) {
    const selectors = [];
    const len = cssText.length;
    let i = 0;
    while (i < len) {
        if (cssText[i] === ' ' || cssText[i] === '\n' || cssText[i] === '\r' || cssText[i] === '\t') { i++; continue; }   // else an @-rule after a newline reads as a selector
        // Skip inter-rule whitespace first — without this, whitespace before an
        // `@layer`/`@media` (e.g. after a preceding `@layer base, ...;` statement
        // or sibling rule) leaves `i` off the '@', so the block below never fires
        // and the whole nested block is swallowed whole as one bogus selector,
        // losing every class inside it (real Tailwind/compileUtilities output is
        // always `@layer theme {...}` followed by `@layer utilities {...}`).
        while (i < len && /\s/.test(cssText[i])) i++;
        if (i >= len) break;
        if (cssText[i] === '/' && cssText[i + 1] === '*') {
            const end = cssText.indexOf('*/', i + 2);
            i = end === -1 ? len : end + 2;
            continue;
        }
        if (cssText[i] === '@') {
            let j = i;
            while (j < len && cssText[j] !== '{' && cssText[j] !== ';') j++;
            if (j >= len || cssText[j] === ';') { i = j + 1; continue; }
            i = j + 1;
            let depth = 1;
            const start = i;
            while (i < len && depth > 0) {
                if (cssText[i] === '{') depth++;
                else if (cssText[i] === '}') depth--;
                i++;
            }
            selectors.push(...this.extractSelectorsFromCssText(cssText.slice(start, i - 1)));
            continue;
        }
        const selStart = i;
        while (i < len && cssText[i] !== '{' && cssText[i] !== '}') i++;
        if (i >= len || cssText[i] === '}') { i++; continue; }
        const selector = cssText.slice(selStart, i).trim();
        i++;
        let depth = 1;
        while (i < len && depth > 0) {
            if (cssText[i] === '{') depth++;
            else if (cssText[i] === '}') depth--;
            i++;
        }
        if (selector) selectors.push(selector);
    }
    return selectors;
};

// Undo escapeClassName's per-char escaping, including the CSS hex-escape
// form used for a class whose first character can't appear bare at the start
// of an identifier — a leading digit. Real Tailwind/CSS.escape emit `\32 `
// (backslash + hex codepoint + one trailing space) for the '2' in `2xl:*`;
// a naive `\X` → `X` unescape corrupts this (leaves a stray "2" + space and
// drops the rest of the selector), so `2xl:` variants silently stopped being
// recognized as covered — caught by the corpus test (utilities-corpus.test.js).
TailwindCompiler.prototype.unescapeClassToken = function (token) {
    return token.replace(/\\([0-9a-fA-F]{1,6}) ?|\\(.)/g, (m, hex, ch) => hex ? String.fromCodePoint(parseInt(hex, 16)) : ch);
};

// Selectors escape every non-alphanumeric/hyphen char (see escapeClassName),
// so `.hover\:bg-brand` unescapes back to the `hover:bg-brand` token form
// used everywhere else (class attributes, usedClasses, parseClassName). The
// hex-escape alternative is tried first so `\32 ` is consumed as one unit
// rather than stopping at the literal digits.
TailwindCompiler.prototype.classNamesFromCssText = function (cssText) {
    const classSet = new Set();
    const classRe = /\.((?:\\[0-9a-fA-F]{1,6} ?|\\.|[a-zA-Z0-9_-])+)/g;
    for (const selector of this.extractSelectorsFromCssText(cssText)) {
        let m;
        classRe.lastIndex = 0;
        while ((m = classRe.exec(selector)) !== null) {
            classSet.add(this.unescapeClassToken(m[1]));
        }
    }
    return classSet;
};

// Attempt a synchronous CSSOM read of the static link's rules. Returns a Set
// of covered classes, or null when nothing could be read — a security error
// (cross-origin), an exception, a missing sheet, or zero rules (the link
// hasn't finished loading, or its sheet is genuinely empty). null is never
// distinguished from "empty": both fail open in filterStaticallyCoveredClasses
// / stripCoveredRulesFromCss, and neither is ever treated as "everything
// covered".
TailwindCompiler.prototype.readStaticUtilitiesRules = function (el) {
    try {
        const sheet = Array.from(document.styleSheets).find(s => s.ownerNode === el);
        const rules = sheet && sheet.cssRules;
        if (rules && rules.length > 0) {
            const cssText = Array.from(rules).map(r => r.cssText).join('\n');
            return this.classNamesFromCssText(cssText);
        }
    } catch (e) {
        // Cross-origin, or not yet parsed.
    }
    return null;
};

// Read the static sheet's covered classes once per page load. `<style>` and
// an already-loaded `<link>` resolve synchronously. A `<link>` that hasn't
// finished loading (or whose sheet can't be read yet) is awaited via its
// `load`/`error` event, capped at 2s, then re-read once more; the caller
// (compile()'s first run) awaits the returned promise so the very first
// compile decision sees an accurate covered set rather than a guess. Fails
// open the whole time — staticUtilitiesCoveredClasses stays null (nothing
// covered) until a read actually succeeds, never cached as "covered".
TailwindCompiler.prototype.detectStaticUtilitiesSheet = function () {
    this.staticUtilitiesCoveredClasses = null;
    const els = this.findStaticUtilitiesElements();
    if (!els.length) return Promise.resolve();

    const merge = (classes) => {
        if (!classes) return;
        if (!this.staticUtilitiesCoveredClasses) this.staticUtilitiesCoveredClasses = new Set();
        for (const c of classes) this.staticUtilitiesCoveredClasses.add(c);
    };

    return Promise.all(els.map((el) => {
        if (el.tagName === 'STYLE') {
            merge(this.classNamesFromCssText(el.textContent || ''));
            return null;
        }
        const covered = this.readStaticUtilitiesRules(el);
        if (covered) {
            merge(covered);
            return null;
        }
        return new Promise((resolve) => {
            let settled = false;
            const finish = () => {
                if (settled) return;
                settled = true;
                clearTimeout(timer);
                el.removeEventListener('load', onLoad);
                el.removeEventListener('error', onError);
                // Unreadable (e.g. cross-origin without CORS) stays uncounted: fail open
                merge(this.readStaticUtilitiesRules(el));
                resolve();
            };
            const onLoad = () => finish();
            const onError = () => finish();
            const timer = setTimeout(finish, 2000);
            el.addEventListener('load', onLoad, { once: true });
            el.addEventListener('error', onError, { once: true });
        });
    })).then(() => { });
};

// manifest.json's `utilities.safelist` (exact class names) / `utilities.patterns`
// (regex source strings) — classes a project knows are already baked (or
// intentionally safe to leave unbaked) even though a plain HTML/component
// scan can't find them, e.g. built from a runtime value
// (`:class="ok ? 'bg-green-500' : 'bg-amber-500'"`). Read once from the
// shared manifest.json fetch (already in flight for other plugins); fails
// open to "no safelist" so a bad/missing config never blocks anything.
TailwindCompiler.prototype.loadUtilitiesSafelist = async function () {
    this.safelistClasses = new Set();
    this.safelistPatterns = [];
    try {
        let manifest = window.__manifestLoaded || null;
        if (!manifest && window.__manifestPromise) manifest = await window.__manifestPromise;
        const cfg = manifest && typeof manifest === 'object' ? manifest.utilities : null;
        if (cfg && Array.isArray(cfg.safelist)) {
            for (const c of cfg.safelist) if (typeof c === 'string' && c) this.safelistClasses.add(c);
        }
        if (cfg && Array.isArray(cfg.patterns)) {
            for (const p of cfg.patterns) {
                if (typeof p !== 'string') continue;
                try { this.safelistPatterns.push(new RegExp(p)); } catch (e) { /* invalid pattern, ignore */ }
            }
        }
    } catch (e) {
        // Fail open: no manifest.json, or it couldn't be read.
    }
};

TailwindCompiler.prototype.isClassSafelisted = function (cls) {
    if (this.safelistClasses && this.safelistClasses.has(cls)) return true;
    if (this.safelistPatterns) {
        for (const re of this.safelistPatterns) {
            if (re.test(cls)) return true;
        }
    }
    return false;
};

// Single source of truth for "covered" everywhere that concept is used: the
// static sheet's own classes, or the safelist. Both mean "don't regenerate,
// and don't treat as a signal that the Tailwind engine needs to load".
TailwindCompiler.prototype.isClassCovered = function (cls) {
    const covered = this.staticUtilitiesCoveredClasses;
    if (covered && covered.has(cls)) return true;
    return this.isClassSafelisted(cls);
};

TailwindCompiler.prototype.hasSafelistEntries = function () {
    return !!((this.safelistClasses && this.safelistClasses.size) || (this.safelistPatterns && this.safelistPatterns.length));
};

// Drop classes already covered by the static sheet (or the safelist) before
// generating rules for them again — the JIT should only ever patch what's left.
TailwindCompiler.prototype.filterStaticallyCoveredClasses = function (classes) {
    const covered = this.staticUtilitiesCoveredClasses;
    if ((!covered || covered.size === 0) && !this.hasSafelistEntries()) return classes;
    const left = classes.filter(c => !this.isClassCovered(c));
    if (!this.bareClassesEmitRules(left.filter(c => !hasClassVariant(c)))) return left;
    // A bare class emitted last would beat its breakpoint partners in the shipped sheets
    // (text-3xl over md:text-5xl): re-emit the at-rule variant classes after it
    const out = new Set(left);
    const pageClasses = [classes, this.staticClassCache || [], this.dynamicClassCache || []];
    for (const list of pageClasses) for (const c of list) if (this.isAtRuleVariantClass(c)) out.add(c);
    return Array.from(out);
};

// Whether any of these bare classes actually generates a rule (author classes like `card` don't)
TailwindCompiler.prototype.bareClassesEmitRules = function (bare) {
    if (!bare.length) return false;
    const themeCss = this.lastThemeCss;
    if (!themeCss) return true;
    try {
        const probe = { classes: bare, variableSuffixes: [] };
        return !!((this.generateUtilitiesFromVars(themeCss, probe) || '').trim() || (this.generateCustomUtilities(probe) || '').trim());
    } catch (e) {
        return true;
    }
};

// Variant prefixes outside brackets (md:text-5xl, [&_p]:x — not w-[a:b])
function classVariantTokens(cls) {
    const parts = [];
    let depth = 0, current = '';
    for (const ch of cls) {
        if (ch === '[') depth++;
        else if (ch === ']') depth--;
        if (ch === ':' && depth === 0) { parts.push(current); current = ''; }
        else current += ch;
    }
    return parts;
}

function hasClassVariant(cls) {
    return classVariantTokens(cls).length > 0;
}

// Only media/container/supports conditions: same specificity as the bare class, so order decides
TailwindCompiler.prototype.isAtRuleVariantClass = function (cls) {
    const tokens = classVariantTokens(cls.replace(/^!/, ''));
    if (!tokens.length) return false;
    return tokens.every(t => {
        const sel = this.variants && this.variants[t];
        if (sel) return sel.startsWith('@');
        return t.startsWith('@') || /^(min-|max-)?(sm|md|lg|xl|2xl)$/.test(t) || /^(min|max)-\[.+\]$/.test(t);
    });
};

// The localStorage cache (manifest.utilities.cache.js) stores a full compiled
// stylesheet from a previous visit — one that may predate the static sheet, or
// come from a visitor without one. Re-applying it verbatim would re-emit every
// rule the static sheet already covers, so strip those rules out first.
TailwindCompiler.prototype.stripCoveredRulesFromCss = function (cssText) {
    const covered = this.staticUtilitiesCoveredClasses;
    if (!cssText || ((!covered || covered.size === 0) && !this.hasSafelistEntries())) return cssText;

    const strip = (text) => {
        const out = [];
        const len = text.length;
        let i = 0;
        while (i < len) {
            if (text[i] === ' ' || text[i] === '\n' || text[i] === '\r' || text[i] === '\t') { out.push(text[i]); i++; continue; }
            // Skip (but preserve) inter-rule whitespace before checking for an
            // at-rule — see extractSelectorsFromCssText for why this matters.
            const wsStart = i;
            while (i < len && /\s/.test(text[i])) i++;
            if (i > wsStart) out.push(text.slice(wsStart, i));
            if (i >= len) break;
            if (text[i] === '/' && text[i + 1] === '*') {
                const end = text.indexOf('*/', i + 2);
                const stop = end === -1 ? len : end + 2;
                out.push(text.slice(i, stop));
                i = stop;
                continue;
            }
            if (text[i] === '@') {
                let j = i;
                while (j < len && text[j] !== '{' && text[j] !== ';') j++;
                if (j >= len || text[j] === ';') { out.push(text.slice(i, j + 1)); i = j + 1; continue; }
                const atHead = text.slice(i, j + 1);
                i = j + 1;
                let depth = 1;
                const start = i;
                while (i < len && depth > 0) {
                    if (text[i] === '{') depth++;
                    else if (text[i] === '}') depth--;
                    i++;
                }
                out.push(`${atHead}${strip(text.slice(start, i - 1))}}`);
                continue;
            }
            const selStart = i;
            while (i < len && text[i] !== '{' && text[i] !== '}') i++;
            if (i >= len || text[i] === '}') { i++; continue; }
            const selector = text.slice(selStart, i).trim();
            const bodyStart = i;
            i++;
            let depth = 1;
            while (i < len && depth > 0) {
                if (text[i] === '{') depth++;
                else if (text[i] === '}') depth--;
                i++;
            }
            const fullRule = selector + text.slice(bodyStart, i);
            // Match tokens directly against the bare selector text — it has no
            // rule body for classNamesFromCssText's selector-then-`{` scan to key off.
            const classes = [];
            const classRe = /\.((?:\\[0-9a-fA-F]{1,6} ?|\\.|[a-zA-Z0-9_-])+)/g;
            let cm;
            while ((cm = classRe.exec(selector)) !== null) {
                classes.push(this.unescapeClassToken(cm[1]));
            }
            // Only drop a rule once every class it references is covered — a
            // mixed selector (`:where(.row, .col)`) stays if either is new.
            const isFullyCovered = classes.length > 0 && classes.every(c => this.isClassCovered(c));
            const isVariant = classes.some(c => this.isAtRuleVariantClass(c));
            if (!isFullyCovered) {
                out.push(fullRule);
                if (classes.length > 0 && !classes.some(hasClassVariant)) keptBare = true;
            } else if (keepVariants && isVariant) {
                out.push(fullRule);
            }
        }
        return out.join('\n');
    };

    // Kept bare rules sit last: keep the variant rules too so they still follow them
    let keepVariants = false;
    let keptBare = false;
    const stripped = strip(cssText);
    if (!keptBare) return stripped;
    keepVariants = true;
    return strip(cssText);
};

// Engine-skip gate (loader: decideTailwindStamp). Armed once the loader accepts the stamp and the sheet is read;
// after that each token is checked where it is first recorded. utilities.patterns never excuse a token here.
// Stamped by build.mjs from the bundled engine's design system: its bare utilities (flex, hidden, …), the first
// segment of every utility it has (bg, inset, pointer, …), and the framework classes under those that it emits no rule for
const TAILWIND_BARE_UTILITIES = new Set(["@container","absolute","antialiased","block","blur","border","capitalize","collapse","container","contents","filter","fixed","flex","grayscale","grid","grow","hidden","inline","invert","invisible","isolate","italic","lowercase","ordinal","outline","overline","relative","resize","ring","rounded","sepia","shadow","shrink","static","sticky","table","transform","transition","truncate","underline","uppercase","visible"]);
const TAILWIND_UTILITY_ROOTS = new Set(["@container","absolute","accent","align","animate","antialiased","appearance","aspect","auto","backdrop","backface","basis","bg","block","blur","border","bottom","box","break","brightness","capitalize","caption","caret","clear","col","collapse","columns","contain","container","content","contents","contrast","cursor","decoration","delay","diagonal","divide","drop","duration","ease","end","field","fill","filter","fixed","flex","float","flow","font","forced","from","gap","grayscale","grid","grow","h","hidden","hue","hyphens","indent","inline","inset","invert","invisible","isolate","isolation","italic","items","justify","leading","left","line","lining","list","lowercase","m","mask","max","mb","mbe","mbs","me","min","mix","ml","mr","ms","mt","mx","my","no","normal","not","object","oldstyle","opacity","order","ordinal","origin","outline","overflow","overline","overscroll","p","pb","pbe","pbs","pe","perspective","pl","place","placeholder","pointer","pr","proportional","ps","pt","px","py","relative","resize","right","ring","rotate","rounded","row","saturate","scale","scheme","scroll","scrollbar","select","self","sepia","shadow","shrink","size","skew","slashed","snap","space","sr","stacked","start","static","sticky","stroke","subpixel","tab","table","tabular","text","to","top","touch","tracking","transform","transition","translate","truncate","underline","uppercase","via","visible","w","whitespace","will","wrap","z","zoom"]);
const FRAMEWORK_CLASSES = new Set(["bottom-end","bottom-end-corner","bottom-start","bottom-start-corner","col-wrap","cursor-only","end-bottom","end-bottom-corner","end-top","end-top-corner","field-copied-icon","grid-footer","grid-header","grid-row","grid-table","no-android","no-apple","no-callout","no-focus","no-ios","no-linux","no-mac","no-overscroll","no-overscroll-y","no-scrollbar","no-select","no-spinner","no-tap-zoom","no-windows","p-safe","pb-safe","pl-safe","pointer-only","pr-safe","pt-safe","px-safe","py-safe","row-wrap","start-bottom","start-bottom-corner","start-top","start-top-corner","top-end","top-end-corner","top-start","top-start-corner","touch-only"]);
const AUTHOR_TAILWIND_SELECTOR = 'style[type="text/tailwindcss"]:not(#manifest-tailwind-variants)';

// Whether the engine could read this token as a candidate: groups and quotes inside them balanced, no markup or code outside them, no dangling dash
function engineCandidate(cls) {
    let depth = 0, outside = '', quote = '';
    for (let i = 0; i < cls.length; i++) {
        const ch = cls[i];
        if (quote) {
            if (ch === '\\') i++;
            else if (ch === quote) quote = '';
        } else if (depth && (ch === "'" || ch === '"')) quote = ch;
        else if (ch === '[' || ch === '(') depth++;
        else if (ch === ']' || ch === ')') { if (--depth < 0) return false; }
        else if (!depth) outside += ch;
    }
    return !quote && depth === 0 && !/[='"`<>{};,\\$]/.test(outside) && !cls.endsWith('-');
}

// The utility after the last variant, without important or negative marks
function utilityPart(cls) {
    let depth = 0, start = 0, quote = '';
    for (let i = 0; i < cls.length; i++) {
        const ch = cls[i];
        if (quote) {
            if (ch === '\\') i++;
            else if (ch === quote) quote = '';
        } else if (depth && (ch === "'" || ch === '"')) quote = ch;
        else if (ch === '[' || ch === '(') depth++;
        else if (ch === ']' || ch === ')') depth--;
        else if (ch === ':' && !depth) start = i + 1;
    }
    return cls.slice(start).replace(/^!/, '').replace(/!$/, '').replace(/^-/, '');
}

// A token only the engine could style: an arbitrary value or property, a bare utility it has, or a name under one of its utilities
function needsEngine(cls) {
    if (!engineCandidate(cls)) return false;
    if (!/[-:[\/!.(]/.test(cls)) return TAILWIND_BARE_UTILITIES.has(cls);
    const base = utilityPart(cls);
    if (/^[[(]/.test(base)) return true;
    if (!TAILWIND_UTILITY_ROOTS.has(base.split(/[-/[(]/)[0])) return false;
    return !FRAMEWORK_CLASSES.has(cls);
}

TailwindCompiler.prototype.armEngineGate = function () {
    const stamp = window.__tailwindStamp;
    if (!stamp || !stamp.decision || this.usesStaticPrerenderUtilities) return;
    stamp.decision.then((accepted) => {
        if (!accepted || this._engineGate) return;
        this._engineGate = stamp;
        if (!this.staticUtilitiesCoveredClasses) return this.engineNeeded(null, 'sheet');
        if (document.querySelector(AUTHOR_TAILWIND_SELECTOR)) return this.engineNeeded(null, 'author-block');
        for (const set of [this.staticClassCache, this.dynamicClassCache]) {
            for (const cls of set) if (!this.checkEngineToken(cls)) return;
        }
    });
};

// False once a token needs the engine
TailwindCompiler.prototype.checkEngineToken = function (cls) {
    const gate = this._engineGate;
    if (!gate || gate.trigger) return true;
    if (gate.tokens.has(cls) || this.staticUtilitiesCoveredClasses.has(cls) || !needsEngine(cls)) return true;
    if (cls.startsWith('x-') || this.ignoredClassPatterns.some(p => p.test(cls))) return true;
    this.engineNeeded(cls, 'token');
    return false;
};

// An added subtree carrying an author text/tailwindcss block
TailwindCompiler.prototype.checkEngineNode = function (node) {
    const gate = this._engineGate;
    if (!gate || gate.trigger) return;
    if (node.matches(AUTHOR_TAILWIND_SELECTOR) || (node.firstElementChild && node.querySelector(AUTHOR_TAILWIND_SELECTOR))) this.engineNeeded(null, 'author-block');
};

TailwindCompiler.prototype.engineNeeded = function (token, reason) {
    const gate = this._engineGate;
    if (gate && !gate.trigger) gate.needEngine(token, reason);
};


// DOM observation: watch for changes and trigger recompilation

// Setup component load listener and MutationObserver
TailwindCompiler.prototype.setupComponentLoadListener = function () {
    // compile() queues a retry when busy; dropping the call here lost classes seen mid-compile
    const debouncedCompile = this.debounce(() => this.compile(), this.options.debounceTime);

    // Recompile when components load/process (the observer has already collected their classes)
    const handleComponentEvent = () => {
        if (!this.hasScannedStatic) {
            this.staticScanPromise = null;
            this.hasScannedStatic = false;
        }
        debouncedCompile();
    };

    document.addEventListener('manifest:component-loaded', handleComponentEvent);
    document.addEventListener('manifest:components-processed', handleComponentEvent);
    document.addEventListener('manifest:components-ready', handleComponentEvent);

    // Single MutationObserver for all DOM changes: recompile only when a class not yet seen appears
    const observer = new MutationObserver((mutations) => {
        let fresh = false;

        for (const mutation of mutations) {
            if (mutation.type === 'attributes') {
                if (this.ignoredAttributes.includes(mutation.attributeName) || mutation.attributeName !== 'class') continue;
                if (mutation.target.nodeType === Node.ELEMENT_NODE && this.collectNewClasses(mutation.target, false, true)) fresh = true;
            } else if (mutation.type === 'childList') {
                for (const node of mutation.addedNodes) {
                    // Tailwind cache's engine carrier: not page content
                    if (node.nodeType !== Node.ELEMENT_NODE || node.hasAttribute('data-tailwind-seed')) continue;
                    if (this._engineGate) this.checkEngineNode(node);
                    const isIgnoredElement = this.ignoredElementSelectors.some(selector =>
                        node.tagName?.toLowerCase() === selector.toLowerCase() ||
                        node.closest(selector)
                    );
                    // Ignored subtrees (code blocks) are collected for the next compile but never trigger one
                    if (this.collectSubtreeClasses(node, isIgnoredElement)) fresh = true;
                    else if (!fresh && !isIgnoredElement && !this.hasInitialized && this.isSignificantNode(node)) fresh = true;
                }
            }
        }

        if (fresh) {
            debouncedCompile();
        }
    });

    // Start observing the document with the configured parameters
    observer.observe(document.documentElement, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ['class'] // Only observe class changes
    });
};

// Record classes not seen before; true when any were new. Quiet = collect without triggering
// classOnly: a class attribute change (the element's binding expression was read when it was added)
TailwindCompiler.prototype.collectNewClasses = function (el, quiet, classOnly) {
    if (!el.getAttribute) return false;
    const value = el.getAttribute('class');
    let fresh = false;
    if (value) {
        // Rows repeat a handful of class strings: one fully recorded needs no re-split
        const seen = this._seenClassStrings || (this._seenClassStrings = new Set());
        if (!seen.has(value)) {
            fresh = this.recordClasses(value.split(/\s+/), quiet);
            if (!quiet) {
                if (seen.size > 5000) seen.clear();
                seen.add(value);
            }
        }
    }
    if (classOnly) return fresh;
    const bound = el.getAttribute(':class') || el.getAttribute('x-bind:class');
    if (bound && this.recordClasses(this.bindingClasses(bound), quiet)) fresh = true;
    return fresh;
};

// Binding literals per expression, cached: x-for clones repeat the same few
TailwindCompiler.prototype.bindingClasses = function (expr) {
    if (!this._bindingClasses) this._bindingClasses = new Map();
    let list = this._bindingClasses.get(expr);
    if (!list) {
        const set = new Set();
        this.collectBindingClasses(expr, set);
        list = Array.from(set);
        if (this._bindingClasses.size > 500) this._bindingClasses.clear();
        this._bindingClasses.set(expr, list);
    }
    return list;
};

TailwindCompiler.prototype.recordClasses = function (list, quiet) {
    let fresh = false;
    for (const cls of list) {
        if (!cls || this.staticClassCache.has(cls)) continue;
        if (this.dynamicClassCache.has(cls)) {
            if (!quiet && this.quietClasses.delete(cls)) fresh = true;
            continue;
        }
        if (this.ignoredClassPatterns.some(pattern => pattern.test(cls))) continue;
        this.dynamicClassCache.add(cls);
        if (this._engineGate) this.checkEngineToken(cls);
        if (quiet) this.quietClasses.add(cls); else fresh = true;
    }
    return fresh;
};

TailwindCompiler.prototype.collectSubtreeClasses = function (node, quiet) {
    let fresh = this.collectNewClasses(node, quiet);
    const descendants = node.getElementsByTagName ? node.getElementsByTagName('*') : [];
    for (let i = 0; i < descendants.length; i++) {
        if (this.collectNewClasses(descendants[i], quiet)) fresh = true;
    }
    return fresh;
};

TailwindCompiler.prototype.isSignificantNode = function (node) {
    return this.significantChangeSelectors.some(selector => {
        try {
            return node.matches?.(selector) || node.querySelector?.(selector);
        } catch (e) {
            return false;
        }
    });
};

// Initial compilation only. DOM observation is owned by
// setupComponentLoadListener (incremental, scales to thousands of elements);
// don't add a per-mutation getUsedClasses() scan here — it froze the main
// thread on busy pages.
TailwindCompiler.prototype.startProcessing = async function () {
    if (this.usesStaticPrerenderUtilities) return;
    try {
        await this.compile();
        this.hasInitialized = true;
    } catch (error) {
        console.error('Error starting Tailwind compiler:', error);
    }
};



// Device signal — $device (os / touch / online / standalone / native / platform).
// Stamps html[data-online|standalone|native] for CSS variants; $device mirrors it reactively.

// Stamp device-state attributes before first paint. Honors values already set
// (prerenderer, the native umbrella, or manual); data-os is set by detectOS.
function stampManifestDeviceAttrs() {
    try {
        const html = document.documentElement;
        if (!html) return;
        const standalone = (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) || window.navigator.standalone === true;
        if (standalone && !html.hasAttribute('data-standalone')) html.setAttribute('data-standalone', '');
        if (!html.hasAttribute('data-native')) {
            const cap = window.Capacitor;
            const native = !!(cap && (typeof cap.isNativePlatform !== 'function' || cap.isNativePlatform()));
            if (native) html.setAttribute('data-native', '');
        }
        html.setAttribute('data-online', navigator.onLine === false ? 'false' : 'true');
    } catch (e) {
        // Non-fatal: device-scoped utilities simply won't match.
    }
}
stampManifestDeviceAttrs();

// Keep html[data-online] and the reactive store in sync with connectivity changes.
function syncManifestDeviceOnline() {
    try {
        const online = navigator.onLine !== false;
        document.documentElement.setAttribute('data-online', online ? 'true' : 'false');
        if (window.Alpine && typeof window.Alpine.store === 'function') {
            const store = window.Alpine.store('device');
            if (store) store.online = online;
        }
    } catch (e) {}
}
window.addEventListener('online', syncManifestDeviceOnline);
window.addEventListener('offline', syncManifestDeviceOnline);

// Register $device + its reactive store once Alpine is available.
let manifestDeviceInitialized = false;
function initManifestDeviceSignal() {
    const html = document.documentElement;
    window.Alpine.store('device', { online: navigator.onLine !== false });
    window.Alpine.magic('device', () => ({
        get os() { return html.getAttribute('data-os') || ''; },
        get touch() { return (navigator.maxTouchPoints || 0) > 1 || (window.matchMedia && window.matchMedia('(pointer: coarse)').matches) || false; },
        get online() { const s = window.Alpine.store('device'); return s ? s.online !== false : navigator.onLine !== false; },
        get standalone() { return html.hasAttribute('data-standalone') || (!!window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) || window.navigator.standalone === true; },
        get native() { return html.hasAttribute('data-native'); },
        get platform() { return html.getAttribute('data-platform') || (html.hasAttribute('data-native') ? (html.getAttribute('data-os') || 'native') : 'web'); }
    }));
}
function ensureManifestDeviceInitialized() {
    if (manifestDeviceInitialized) return;
    if (!window.Alpine || typeof window.Alpine.magic !== 'function' || typeof window.Alpine.store !== 'function') return;
    manifestDeviceInitialized = true;
    initManifestDeviceSignal();
}
window.ensureManifestDeviceInitialized = ensureManifestDeviceInitialized;
document.addEventListener('alpine:init', ensureManifestDeviceInitialized);
if (window.Alpine && typeof window.Alpine.magic === 'function') {
    setTimeout(ensureManifestDeviceInitialized, 0);
} else {
    const manifestDeviceCheck = setInterval(() => {
        if (window.Alpine && typeof window.Alpine.magic === 'function') {
            clearInterval(manifestDeviceCheck);
            ensureManifestDeviceInitialized();
        }
    }, 10);
    setTimeout(() => clearInterval(manifestDeviceCheck), 5000);
}


// Tailwind engine output cache: the loader replays it (manifest.js replayTailwindCache);
// this side watches for anything it doesn't cover and records the engine's output.

const TAILWIND_CACHE_IGNORED = new Set(['dark', 'light', 'window-resizing']);
const TAILWIND_CACHE_MAX_TOKENS = 6000;
const TAILWIND_CACHE_MAX_CSS = 256 * 1024;
const TAILWIND_CACHE_ENTRIES = 4;
const TAILWIND_CACHE_BUDGET = 1024 * 1024;
const TAILWIND_CACHE_QUIET = 1000;
const TAILWIND_CACHE_MIN_INTERVAL = 10000;
const TAILWIND_CACHE_FEED_DELAY = 250;
const TAILWIND_CACHE_SKIP_PATHS = 32;
const TAILWIND_CACHE_OVER_IDS = 16;
const TAILWIND_CACHE_MAX_AGE = 7 * 24 * 60 * 60 * 1000;
const TAILWIND_CACHE_STRINGS = 4000;

function tailwindAuthorBlockTexts() {
    return Array.from(document.querySelectorAll('style[type="text/tailwindcss"]:not(#manifest-tailwind-variants)'), s => s.textContent);
}

function tailwindVariantsText() {
    const el = document.getElementById('manifest-tailwind-variants');
    return el ? el.textContent : null;
}

function sameTailwindSequence(a, b) {
    return a.length === b.length && a.every((v, i) => v === b[i]);
}

function isTailwindEngineStyle(el) {
    return el.localName === 'style' && !el.id && !el.hasAttribute('data-tailwind-cache') &&
        !el.hasAttribute('data-mnfst-utilities') && (el.textContent || '').startsWith('/*! tailwindcss');
}

function findTailwindEngineStyle() {
    for (const s of document.querySelectorAll('style')) if (isTailwindEngineStyle(s)) return s;
    return null;
}

function addClassTokens(value, into) {
    if (!value) return into;
    for (const t of value.split(/\s+/)) if (t && !TAILWIND_CACHE_IGNORED.has(t)) into.add(t);
    return into;
}

// Class strings already split: churn mostly toggles between a few, so each is split once
function addClassString(value, into, done) {
    if (!value || done.has(value)) return;
    if (done.size > TAILWIND_CACHE_STRINGS) done.clear();
    done.add(value);
    addClassTokens(value, into);
}

function documentClassTokens(into) {
    for (const el of document.querySelectorAll('[class]')) {
        if (!el.hasAttribute('data-tailwind-seed')) addClassTokens(el.getAttribute('class'), into);
    }
    return into;
}

// Literal strings and object keys of an Alpine :class expression
const TAILWIND_LITERAL_TOKEN = /^[^\s"'`{}();,]+$/;
function literalClassTokens(expr, into) {
    const strings = /(['"`])((?:\\.|(?!\1)[^\\])*)\1/g;
    let m;
    while ((m = strings.exec(expr)) !== null) {
        if (m[2].includes('${')) continue;
        for (const t of m[2].split(/\s+/)) if (t && TAILWIND_LITERAL_TOKEN.test(t) && !TAILWIND_CACHE_IGNORED.has(t)) into.add(t);
    }
    const keys = /[{,]\s*([A-Za-z_][\w-]*)\s*:/g;
    while ((m = keys.exec(expr)) !== null) into.add(m[1]);
    return into;
}

// Class tokens a later visit may need beyond what the observers saw: <template> contents,
// x-transition values and literal :class strings. Templates in seen are skipped, the rest added to it
const TAILWIND_TRANSITION_XPATH = ".//*[@*[starts-with(name(), 'x-transition:')]]";
function staticClassTokens(into, seen) {
    const scan = (root) => {
        for (const el of root.querySelectorAll('[\\:class], [x-bind\\:class]')) {
            literalClassTokens(el.getAttribute(':class') || el.getAttribute('x-bind:class') || '', into);
        }
        let hits = null;
        try {
            const snap = document.evaluate(TAILWIND_TRANSITION_XPATH, root, null, 7, null);
            hits = Array.from({ length: snap.snapshotLength }, (_, i) => snap.snapshotItem(i));
        } catch (e) {
            hits = root.querySelectorAll('*');
        }
        for (const el of hits) {
            for (const a of el.attributes) if (a.name.startsWith('x-transition:')) addClassTokens(a.value, into);
        }
        for (const t of root.querySelectorAll('template')) {
            if (!t.content || t.hasAttribute('data-tailwind-seed') || seen?.has(t)) continue;
            seen?.add(t);
            for (const el of t.content.querySelectorAll('[class]')) addClassTokens(el.getAttribute('class'), into);
            scan(t.content);
        }
    };
    scan(document);
    return into;
}

function shippedUtilitiesSheetPresent() {
    try {
        return !!document.querySelector('[data-mnfst-utilities], link[href*="prerender.tailwind.css"], link[href*="prerender.utilities.css"]');
    } catch (e) {
        return true;
    }
}

function isTailwindBlock(node) {
    return node && node.nodeType === 1 && node.localName === 'style' && node.getAttribute('type') === 'text/tailwindcss';
}

function holdsTailwindBlock(node) {
    return isTailwindBlock(node) || !!(node && node.nodeType === 1 && node.firstElementChild && node.querySelector('style[type="text/tailwindcss"]'));
}

// Runs before the next frame is drawn (or soon, in a hidden tab)
function beforeNextFrame(fn) {
    if (document.hidden || typeof requestAnimationFrame !== 'function') setTimeout(fn, 0);
    else requestAnimationFrame(fn);
}

// Shows the engine tokens it hasn't seen, then calls done. The engine scans [class] anywhere in the
// document; an inert <template> in <head>, removed as soon as the engine's sheet updates (else before
// the next frame), is the least visible carrier.
function feedTailwindEngine(tokens, done) {
    const t = document.createElement('template');
    t.setAttribute('data-tailwind-seed', '');
    t.setAttribute('class', Array.from(tokens).join(' '));
    let finished = false;
    const finish = () => {
        if (finished) return;
        finished = true;
        o.disconnect();
        engineSheetListeners.delete(finish);
        t.remove();
        done();
    };
    const o = new MutationObserver((mutations) => {
        for (const m of mutations) {
            const el = m.target.nodeType === 1 ? m.target : m.target.parentNode;
            if (el && isTailwindEngineStyle(el)) return finish();
        }
    });
    o.observe(document.head, { childList: true, subtree: true, characterData: true });
    engineSheetListeners.add(finish);
    document.head.appendChild(t);
    beforeNextFrame(finish);
}

// Replay mode: cached CSS is in place and the engine was not fetched
function watchCachedTailwind(state) {
    const rec = state.record;
    const known = new Set(rec.tokens);
    const known_strings = new Set();
    const blockObservers = [];
    let loading = false;
    let observer = null;
    let swap = null;
    let ready = document.readyState !== 'loading';

    const stop = () => {
        if (observer) observer.disconnect();
        blockObservers.forEach(o => o.disconnect());
    };
    state.stop = () => { stop(); if (swap) swap.disconnect(); };

    const handoff = (seed, reason, unseen) => {
        // Engine sheet takes the cached copy's place in the cascade
        const finish = () => {
            const engine = findTailwindEngineStyle();
            if (!engine) return false;
            if (state.style && state.style.isConnected) {
                state.style.parentNode.insertBefore(engine, state.style);
                state.style.remove();
            }
            state.style = null;
            recordTailwindEngine(state, seed);
            window.dispatchEvent(new CustomEvent('manifest:tailwind-cache', { detail: { engineLoaded: true, reason, unseen: unseen || [] } }));
            return true;
        };
        const swapWhenReady = () => beforeNextFrame(() => {
            if (finish()) return;
            swap = new MutationObserver(() => { if (finish()) swap.disconnect(); });
            swap.observe(document.head, { childList: true, subtree: true, characterData: true });
        });
        if (seed) feedTailwindEngine(seed, swapWhenReady);
        else swapWhenReady();
    };

    const load = (reason, unseen) => {
        if (loading) return;
        loading = true;
        stop();
        state.reason = reason;
        // Same blocks: seed the engine with the cached tokens so its output covers the union
        const seed = reason === 'unseen' ? rec.tokens : null;
        const p = state.load || (state.load = window.Manifest.loadTailwind());
        p.then(() => handoff(seed, reason, unseen)).catch(() => {
            state.load = null;
            loading = false;
            arm();
        });
    };

    // parsed: the mismatch was in the document by DOMContentLoaded (or when the watcher armed)
    const checkBlocks = (parsed = !ready) => {
        const variants = tailwindVariantsText();
        const ok = sameTailwindSequence(tailwindAuthorBlockTexts(), rec.blocks) &&
            (variants === null || rec.variants === undefined || variants === rec.variants);
        if (ok) return true;
        // A block in the parsed page: the cached sheet is another page's theme, so drop it now.
        // One added by script later: keep the previous, correct sheet until the engine's replaces it.
        if (parsed) {
            if (state.style) state.style.remove();
            state.style = null;
            skipTailwindCachePath(state);
        }
        load('config');
        return false;
    };

    const watchBlock = (el) => {
        const o = new MutationObserver(() => checkBlocks());
        o.observe(el, { characterData: true, childList: true, subtree: true });
        blockObservers.push(o);
    };

    const unseenIn = (value, unseen) => {
        if (!value || known_strings.has(value)) return;
        let all = true;
        for (const t of value.split(/\s+/)) {
            if (t && !TAILWIND_CACHE_IGNORED.has(t) && !known.has(t)) { unseen.add(t); all = false; }
        }
        if (all) {
            if (known_strings.size > TAILWIND_CACHE_STRINGS) known_strings.clear();
            known_strings.add(value);
        }
    };

    const arm = () => {
        observer = new MutationObserver((mutations) => {
            if (loading) return;
            const unseen = new Set();
            let blocks = false;
            for (const m of mutations) {
                if (m.type === 'attributes') {
                    if (m.attributeName === 'type') { if (m.target.localName === 'style') blocks = true; continue; }
                    // Old values catch classes that came and went within one task (x-transition)
                    unseenIn(m.oldValue, unseen);
                    unseenIn(m.target.getAttribute('class'), unseen);
                    continue;
                }
                if (isTailwindBlock(m.target)) blocks = true;
                for (const n of m.removedNodes) if (holdsTailwindBlock(n)) blocks = true;
                for (const n of m.addedNodes) {
                    if (n.nodeType !== 1 || n.hasAttribute('data-tailwind-seed')) continue;
                    if (isTailwindBlock(n)) { blocks = true; watchBlock(n); }
                    unseenIn(n.getAttribute('class'), unseen);
                    if (n.firstElementChild) {
                        for (const d of n.querySelectorAll('[class]')) unseenIn(d.getAttribute('class'), unseen);
                        for (const s of n.querySelectorAll('style[type="text/tailwindcss"]')) { blocks = true; watchBlock(s); }
                    }
                }
            }
            if (blocks && !checkBlocks()) return;
            if (unseen.size) load('unseen', Array.from(unseen));
        });
        observer.observe(document.documentElement, { childList: true, subtree: true, attributes: true, attributeOldValue: true, attributeFilter: ['class', 'type'] });
        document.querySelectorAll('style[type="text/tailwindcss"]').forEach(watchBlock);
    };

    const scanAll = () => {
        const unseen = new Set();
        for (const el of document.querySelectorAll('[class]')) if (!el.hasAttribute('data-tailwind-seed')) unseenIn(el.getAttribute('class'), unseen);
        if (unseen.size) load('unseen', Array.from(unseen));
    };

    touchTailwindCacheEntry(state);
    arm();
    if (!checkBlocks(true)) return;
    scanAll();
    const onReady = () => {
        if (loading) return;
        // A shipped sheet means the eager path; blocks parsed in <body> must match too
        if (shippedUtilitiesSheetPresent()) return load('shipped');
        const ok = checkBlocks(true);
        ready = true;
        if (ok) scanAll();
    };
    if (!ready) document.addEventListener('DOMContentLoaded', onReady, { once: true });
    else onReady();
}

function readTailwindCacheIndex(state) {
    try {
        const index = JSON.parse(localStorage.getItem(state.key) || 'null');
        if (index && Array.isArray(index.ids) && index.sizes && typeof index.sizes === 'object') {
            if (!index.skip || typeof index.skip !== 'object' || Array.isArray(index.skip)) index.skip = {};
            if (!index.over || typeof index.over !== 'object') index.over = {};
            return index;
        }
    } catch (e) { /* rebuilt below */ }
    return { ids: [], sizes: {}, skip: {}, over: {} };
}

function saveTailwindCacheIndex(state, index) {
    try {
        localStorage.setItem(state.key, JSON.stringify(index));
        return true;
    } catch (e) {
        return false;
    }
}

// A replayed entry counts as recently used
function touchTailwindCacheEntry(state) {
    try {
        const index = readTailwindCacheIndex(state);
        if (!state.id || index.ids[0] === state.id || !index.ids.includes(state.id)) return;
        index.ids = [state.id, ...index.ids.filter(x => x !== state.id)];
        saveTailwindCacheIndex(state, index);
    } catch (e) { /* order only */ }
}

// This page (by pathname) needed a block in <body>: visits in the next 7 days go straight to the engine
function skipTailwindCachePath(state) {
    try {
        if (!state.pathId) return;
        state.skipped = true;
        const index = readTailwindCacheIndex(state);
        index.skip[state.pathId] = Date.now();
        const paths = Object.keys(index.skip).sort((a, b) => index.skip[b] - index.skip[a]);
        for (const old of paths.slice(TAILWIND_CACHE_SKIP_PATHS)) delete index.skip[old];
        saveTailwindCacheIndex(state, index);
    } catch (e) { /* replay only */ }
}

function isTailwindCacheOver(index, id) {
    const t = index.over[id];
    return typeof t === 'number' && Date.now() - t >= 0 && Date.now() - t <= TAILWIND_CACHE_MAX_AGE;
}

// Over the cap for this block set: no entry, and later visits skip recording
function markTailwindCacheOver(state, id) {
    try {
        const index = readTailwindCacheIndex(state);
        index.over[id] = Date.now();
        const ids = Object.keys(index.over).sort((a, b) => index.over[b] - index.over[a]);
        for (const old of ids.slice(TAILWIND_CACHE_OVER_IDS)) delete index.over[old];
        index.ids = index.ids.filter(x => x !== id);
        delete index.sizes[id];
        localStorage.removeItem(`${state.key}:${id}`);
        saveTailwindCacheIndex(state, index);
    } catch (e) { /* recording stops anyway */ }
}

// Keys under this cache's prefix that the index doesn't list (lost multi-tab races, older versions)
function sweepTailwindCache(state, index) {
    const prefix = state.key.slice(0, state.key.lastIndexOf(':') + 1);
    const keep = new Set([state.key, ...index.ids.map(id => `${state.key}:${id}`)]);
    for (let i = localStorage.length - 1; i >= 0; i--) {
        const k = localStorage.key(i);
        if (k && k.startsWith(prefix) && !keep.has(k)) localStorage.removeItem(k);
    }
}

// Bounded LRU: at most TAILWIND_CACHE_ENTRIES entries within TAILWIND_CACHE_BUDGET
function writeTailwindCache(state, record) {
    const id = state.idFor(record.blocks);
    const entryKey = `${state.key}:${id}`;
    try {
        const index = readTailwindCacheIndex(state);
        const drop = (old) => {
            index.ids = index.ids.filter(x => x !== old);
            delete index.sizes[old];
            localStorage.removeItem(`${state.key}:${old}`);
        };
        const json = JSON.stringify(record);
        index.ids = [id, ...index.ids.filter(x => x !== id)];
        index.sizes[id] = json.length;
        delete index.over[id];
        const total = () => index.ids.reduce((n, x) => n + (index.sizes[x] || 0), 0);
        while (index.ids.length > 1 && (index.ids.length > TAILWIND_CACHE_ENTRIES || total() > TAILWIND_CACHE_BUDGET)) drop(index.ids[index.ids.length - 1]);
        sweepTailwindCache(state, index);
        for (;;) {
            try {
                localStorage.setItem(entryKey, json);
                localStorage.setItem(state.key, JSON.stringify(index));
                return true;
            } catch (e) {
                if (index.ids.length <= 1) {
                    drop(id);
                    saveTailwindCacheIndex(state, index);
                    return false;
                }
                drop(index.ids[index.ids.length - 1]);
            }
        }
    } catch (e) {
        return false;
    }
}

// Engine mode: record its output and every token it has been shown under the current blocks
function recordTailwindEngine(state, seedTokens) {
    if (state.recording) return;
    state.recording = true;
    if (state.parsedMismatch && !state.skipped) skipTailwindCachePath(state);
    const blockId = () => state.idFor(tailwindAuthorBlockTexts());
    if (isTailwindCacheOver(readTailwindCacheIndex(state), blockId())) return;

    const seenStrings = new Set();
    const seen = documentClassTokens(new Set(seedTokens || []));
    // Tokens the engine has compiled under the current blocks; a block change empties it
    let fed = new Set(seedTokens || []);
    let gen = 0;
    let engineGen = findTailwindEngineStyle() ? 0 : -1;
    let dirty = true;
    let saveTimer = null;
    let feedTimer = null;
    let lastSave = 0;
    let feeding = false;
    let stopped = false;
    const blockObservers = [];

    const overCap = (engine) => (engine && engine.textContent.length > TAILWIND_CACHE_MAX_CSS) || seen.size > TAILWIND_CACHE_MAX_TOKENS;
    const giveUp = () => {
        stop();
        markTailwindCacheOver(state, blockId());
        state.over = true;
    };

    const write = (tokens) => {
        if (state.parsedMismatch && !state.skipped) skipTailwindCachePath(state);
        if (stopped || shippedUtilitiesSheetPresent()) return;
        const engine = findTailwindEngineStyle();
        if (!engine) return;
        // Only a sheet built from the current blocks, with tokens shown under them
        if (engineGen !== gen) return schedule();
        if (overCap(engine)) return giveUp();
        dirty = false;
        lastSave = Date.now();
        const body = !!(document.body && document.body.querySelector('style[type="text/tailwindcss"]'));
        const record = { v: state.v, t: lastSave, blocks: tailwindAuthorBlockTexts(), variants: tailwindVariantsText(), body, tokens: Array.from(tokens), css: engine.textContent };
        if (writeTailwindCache(state, record)) state.saved = record;
    };

    // Shows the engine every pending token; the next frame sees it compiled
    const feed = (then) => {
        if (stopped) return;
        if (feeding && !then) { feedTimer = setTimeout(() => feed(), TAILWIND_CACHE_FEED_DELAY); return; }
        const engine = findTailwindEngineStyle();
        if (feeding || !engine || engineGen !== gen) return then && then();
        if (overCap(engine)) return giveUp();
        // On the page now: the engine compiled it in its own pass
        const present = documentClassTokens(new Set());
        const pending = [];
        for (const t of seen) {
            if (fed.has(t)) continue;
            if (present.has(t)) fed.add(t);
            else pending.push(t);
        }
        if (!pending.length) return then && then();
        feeding = true;
        const startGen = gen;
        feedTailwindEngine(pending, () => {
            feeding = false;
            if (gen === startGen) pending.forEach(t => fed.add(t));
            if (then) then();
        });
    };

    // Full save: static scan, stringify and write. Throttled; feeding is not
    const save = () => {
        saveTimer = null;
        if (!dirty || stopped) return;
        if (feeding) return schedule();
        if (overCap(findTailwindEngineStyle())) return giveUp();
        staticClassTokens(seen);
        feed(() => write(fed));
    };

    const schedule = () => {
        if (stopped) return;
        dirty = true;
        clearTimeout(saveTimer);
        saveTimer = setTimeout(save, Math.max(TAILWIND_CACHE_QUIET, lastSave + TAILWIND_CACHE_MIN_INTERVAL - Date.now()));
    };

    const scheduleFeed = () => {
        clearTimeout(feedTimer);
        feedTimer = setTimeout(() => feed(), TAILWIND_CACHE_FEED_DELAY);
        schedule();
    };

    // Any block change ends recording for this page view: the engine rebuilds on some changes and not
    // others (a removal keeps the removed theme), and no later sheet can be attributed to a full build
    const blockChanged = () => {
        if (state.parsedMismatch && !state.skipped) skipTailwindCachePath(state);
        gen++;
        fed = new Set();
        state.recordingEnded = 'blocks';
        stop();
    };
    const watchBlock = (el) => {
        const o = new MutationObserver(blockChanged);
        o.observe(el, { characterData: true, childList: true, subtree: true });
        blockObservers.push(o);
    };

    const tokenObserver = new MutationObserver((mutations) => {
        const before = seen.size;
        let blocks = false;
        for (const m of mutations) {
            if (m.type === 'attributes') {
                if (m.attributeName === 'type') { if (m.target.localName === 'style') blocks = true; continue; }
                if (m.target.hasAttribute('data-tailwind-seed')) continue;
                addClassString(m.oldValue, seen, seenStrings);
                addClassString(m.target.getAttribute('class'), seen, seenStrings);
                continue;
            }
            if (isTailwindBlock(m.target)) blocks = true;
            for (const n of m.removedNodes) if (holdsTailwindBlock(n)) blocks = true;
            for (const n of m.addedNodes) {
                if (n.nodeType !== 1 || n.hasAttribute('data-tailwind-seed')) continue;
                if (isTailwindBlock(n)) { blocks = true; watchBlock(n); }
                addClassString(n.getAttribute('class'), seen, seenStrings);
                if (n.firstElementChild) {
                    for (const d of n.querySelectorAll('[class]')) addClassString(d.getAttribute('class'), seen, seenStrings);
                    for (const s of n.querySelectorAll('style[type="text/tailwindcss"]')) { blocks = true; watchBlock(s); }
                }
            }
        }
        if (blocks) blockChanged();
        else if (seen.size !== before) scheduleFeed();
    });
    tokenObserver.observe(document.documentElement, { childList: true, subtree: true, attributes: true, attributeOldValue: true, attributeFilter: ['class', 'type'] });
    document.querySelectorAll('style[type="text/tailwindcss"]').forEach(watchBlock);

    // Engine sheet updates: it now reflects the current blocks
    const headObserver = new MutationObserver((mutations) => {
        for (const m of mutations) {
            const el = m.target.nodeType === 1 ? m.target : m.target.parentNode;
            if ((el && isTailwindEngineStyle(el)) || Array.from(m.addedNodes).some(n => n.nodeType === 1 && isTailwindEngineStyle(n))) {
                // First sheet built from the current blocks: show it what it lost in the rebuild
                const rebuilt = engineGen !== gen;
                engineGen = gen;
                return rebuilt ? scheduleFeed() : schedule();
            }
        }
    });
    headObserver.observe(document.head, { childList: true, subtree: true, characterData: true });
    engineSheetListeners.add(schedule);

    // Leaving: what the engine has compiled is the fed tokens plus what is on the page now
    const flush = () => {
        if (!dirty || stopped || engineGen !== gen) return;
        clearTimeout(saveTimer);
        write(documentClassTokens(new Set(fed)));
    };
    const onHidden = () => { if (document.visibilityState === 'hidden') flush(); };
    window.addEventListener('pagehide', flush);
    document.addEventListener('visibilitychange', onHidden);

    const stop = () => {
        stopped = true;
        tokenObserver.disconnect();
        headObserver.disconnect();
        engineSheetListeners.delete(schedule);
        blockObservers.forEach(o => o.disconnect());
        clearTimeout(saveTimer);
        clearTimeout(feedTimer);
        window.removeEventListener('pagehide', flush);
        document.removeEventListener('visibilitychange', onHidden);
    };
    state.stop = stop;
    schedule();
}

function armTailwindCache() {
    const state = window.__tailwindCache;
    if (!state || state.armed) return;
    state.armed = true;
    // Replay is decided once <head> is parsed: watch or record after that
    if (state.decision) state.decision.then(() => startTailwindCache(state));
    else startTailwindCache(state);
}

function startTailwindCache(state) {
    if (state.parsedMismatch && !state.skipped) skipTailwindCachePath(state);
    if (state.record && state.style && state.style.isConnected) watchCachedTailwind(state);
    else afterTailwindHead(() => recordTailwindEngine(state, null));
}

// Head blocks the parser inserts are the baseline, not changes: record only once <head> is parsed
function afterTailwindHead(fn) {
    if (document.body) return fn();
    let done = false;
    const go = () => { if (!done) { done = true; o.disconnect(); fn(); } };
    const o = new MutationObserver(() => { if (document.body) go(); });
    o.observe(document.documentElement, { childList: true });
    document.addEventListener('DOMContentLoaded', go, { once: true });
}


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


// Utilities initialization: create compiler, set up event listeners

// Stamp <html data-os> so OS variants (mac:, ios:, …) resolve in pure CSS
// (no CSS media feature for OS). Runs synchronously before first paint;
// honors an existing value (prerenderer or manual).
function detectOS() {
    try {
        const html = document.documentElement;
        if (!html || html.getAttribute('data-os')) return;
        const ua = navigator.userAgent || '';
        const platform = (navigator.userAgentData && navigator.userAgentData.platform) || navigator.platform || '';
        const touch = (navigator.maxTouchPoints || 0) > 1;
        let os = '';
        if (/Android/i.test(ua)) os = 'android';
        // iPadOS reports as "Mac" — disambiguate by the presence of touch points.
        else if (/iPhone|iPad|iPod/i.test(ua) || (/Mac/i.test(platform) && touch)) os = 'ios';
        else if (/Mac/i.test(platform) || /Mac OS X/i.test(ua)) os = 'macos';
        else if (/Win/i.test(platform) || /Windows/i.test(ua)) os = 'windows';
        else if (/Linux|X11|CrOS/i.test(platform) || /Linux/i.test(ua)) os = 'linux';
        if (os) html.setAttribute('data-os', os);
    } catch (e) {
        // Non-fatal: OS-scoped utilities simply won't match.
    }
}
detectOS();

// Teach Tailwind the same device/OS variants via @custom-variant so its own
// utilities (px-4, flex) get touch:/mac:/cursor: like sm:/hover: — the Manifest
// compiler only applies them to its own utilities.
function injectTailwindVariants() {
    try {
        if (document.getElementById('manifest-tailwind-variants')) return;
        // Dark follows $color's .dark class; an author's own declaration wins
        const authorDark = Array.from(document.querySelectorAll('style[type="text/tailwindcss"]'))
            .some(s => AUTHOR_DARK_RE.test(s.textContent || ''));
        const style = document.createElement('style');
        style.id = 'manifest-tailwind-variants';
        style.setAttribute('type', 'text/tailwindcss');
        style.textContent = [
            ...TAILWIND_CUSTOM_VARIANTS,
            ...(authorDark ? [] : [TAILWIND_DARK_VARIANT])
        ].join('\n');
        (document.head || document.documentElement).appendChild(style);
    } catch (e) {
        // Non-fatal: Tailwind-utility variants simply won't be available.
    }
}
injectTailwindVariants();

// One compiler per page: a second copy would own a rival #manifest-styles and
// the two order observers would re-append their own style to <head> forever.
// A compiler whose style element left the document is stale, so it is rebuilt.
const existingCompiler = window.ManifestUtilities;
const compiler = (existingCompiler && existingCompiler.styleElement && existingCompiler.styleElement.isConnected)
    ? existingCompiler
    : new TailwindCompiler();

// Expose utilities compiler for optional integration
window.ManifestUtilities = compiler;

armTailwindCache();
watchEngineSheet();

if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => {
    });
} else {
}

if ('PerformanceObserver' in window) {
    try {
        const paintObserver = new PerformanceObserver((list) => {
            for (const entry of list.getEntries()) {
            }
        });
        paintObserver.observe({ entryTypes: ['paint'] });
    } catch (e) {
        // PerformanceObserver might not be available
    }
}

// Recompile on DOMContentLoaded for late-added elements
if (!compiler.__mnfstDomReadyBound) {
    compiler.__mnfstDomReadyBound = true;
    document.addEventListener('DOMContentLoaded', () => {
        if (!compiler.usesStaticPrerenderUtilities && !compiler.isCompiling) {
            compiler.compile();
        }
    });
}



})();
