/* manifest.router.js — built from scripts/router/ */

(function () {

/* Manifest Router */

// Main routing initialization
function initializeRouting() {

    // Mark as initialized
    window.__manifestRoutingInitialized = true;
    window.dispatchEvent(new CustomEvent('manifest:routing-ready'));

}

// mnfst:route.match:start — synced by the build from scripts/snippets/manifest.route.match.js; edit there
// x-route matching, shared by the router and the loader's parse-time pass

// Logical route path for a pathname under an app base path ('' at the root)
function routeLogicalPath(pathname, base) {
    if (!base) {
        const p = (pathname || '/').replace(/\/$/, '') || '/';
        if (p === '/' || p === '/index.html' || p === '/index') return '/';
        return p.startsWith('/') ? p : '/' + p;
    }
    if (pathname === base || pathname === base + '/') return '/';
    if (pathname.startsWith(base + '/')) {
        let logical = pathname.slice(base.length) || '/';
        if (logical === '/index.html' || logical === '/index') logical = '/';
        return logical;
    }
    if (pathname === base + '/index.html' || pathname === base + '/index') return '/';
    return pathname;
}

// One condition against a path; a leading locale code in the path is ignored
function routePathMatches(path, condition, localizationCodes) {
    const normalizedPath = path === '/' ? '/' : path.replace(/^\/+|\/+$/g, '') || '/';

    let pathToCheck = normalizedPath;
    if (localizationCodes.length > 0) {
        const pathSegments = normalizedPath.split('/').filter(segment => segment);
        if (pathSegments.length > 0 && localizationCodes.includes(pathSegments[0])) {
            pathToCheck = pathSegments.slice(1).join('/') || '/';
        }
    }

    // Wildcards
    if (condition.includes('*')) {
        if (condition === '*') return true;
        const wildcardPattern = condition.replace('*', '');
        const normalizedPattern = wildcardPattern.replace(/^\/+|\/+$/g, '');
        return pathToCheck.startsWith(normalizedPattern + '/');
    }

    // Exact (=)
    if (condition.startsWith('=')) {
        const exactPath = condition.slice(1);
        if (exactPath === '/') {
            return pathToCheck === '/' || pathToCheck === '';
        }
        const normalizedExactPath = exactPath.replace(/^\/+|\/+$/g, '');
        return pathToCheck === normalizedExactPath;
    }

    // Path and subpaths (/)
    if (condition.startsWith('/')) {
        if (condition === '/') {
            return pathToCheck === '/' || pathToCheck === '';
        }
        const routePath = condition.replace(/^\//, '');
        return pathToCheck === routePath || pathToCheck.startsWith(routePath + '/');
    }

    // Substring
    return pathToCheck.includes(condition);
}

// A comma list of conditions ('!' negates); null when the list has '!*', which needs every defined route
function routeConditionsMatch(routeCondition, normalizedPath, matches) {
    const conditions = routeCondition.split(',').map(cond => cond.trim());
    if (conditions.includes('!*')) return null;
    const positiveConditions = conditions.filter(cond => !cond.startsWith('!'));
    const negativeConditions = conditions
        .filter(cond => cond.startsWith('!'))
        .map(cond => cond.slice(1));
    const hasNegativeMatch = negativeConditions.some(cond => matches(normalizedPath, cond));
    const hasPositiveMatch = positiveConditions.length === 0 || positiveConditions.some(cond => matches(normalizedPath, cond));
    return hasPositiveMatch && !hasNegativeMatch;
}
// mnfst:route.match:end

// Locale codes: manifest data keys shaped like one
function localizationCodesFromManifest() {
    const localizationCodes = [];
    try {
        const manifest = window.ManifestComponentsRegistry?.manifest || window.manifest;
        if (manifest && manifest.data) {
            Object.values(manifest.data).forEach(dataSource => {
                if (typeof dataSource === 'object' && dataSource !== null) {
                    Object.keys(dataSource).forEach(key => {
                        if (key.match(/^[a-z]{2}(-[A-Z]{2})?$/)) {
                            localizationCodes.push(key);
                        }
                    });
                }
            });
        }
    } catch (e) {
        // Manifest not available
    }
    return localizationCodes;
}

// Export main routing interface
window.ManifestRouting = {
    initialize: initializeRouting,
    // Route matching utility
    matchesCondition: (path, condition) => routePathMatches(path, condition, localizationCodesFromManifest()),
    // A whole x-route value; null for lists with '!*'
    conditionsMatch: (routeCondition, path) => routeConditionsMatch(routeCondition, path, window.ManifestRouting.matchesCondition)
};

// Start when DOM is ready; after the export so routing-ready listeners can read ManifestRouting
if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initializeRouting);
} else {
    initializeRouting();
}


// Router position

// Assign data-order attributes to all top-level elements
function assignDataPositions() {
    if (!document.body) return;

    const bodyChildren = Array.from(document.body.children);

    bodyChildren.forEach((element, index) => {
        element.setAttribute('data-order', index.toString());
    });
}

// Initialize position management
function initializePositionManagement() {
    assignDataPositions();
}

// Run immediately if DOM is ready, otherwise wait
if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initializePositionManagement);
} else {
    initializePositionManagement();
}

// Export position management interface
window.ManifestRoutingPosition = {
    initialize: initializePositionManagement,
    assignDataPositions
}; 

// Router navigation

// Current route state (logical path, e.g. /gadget; not full pathname when app is in a subpath)
let currentRoute = '/';
let isInternalNavigation = false;

function isPrerenderedStaticBuild() {
    // Prerendered static pages navigate MPA-style (each URL loads its own HTML).
    const prerendered = document.querySelector('meta[name="manifest:prerendered"]');
    const val = (prerendered?.getAttribute('content') || '').trim().toLowerCase();
    if (prerendered && val !== '0' && val !== 'false') return true;
    // Backstop: per-page depth marker written by prerender.
    return !!document.querySelector('meta[name="manifest:router-base-depth"]');
}

function getBasePath() {
    return (typeof window.getManifestBasePath === 'function' ? window.getManifestBasePath() : '') || '';
}

// Locale codes from manifest data (same idea as ManifestRouting.matchesCondition).
function getLocalizationCodesFromManifest() {
    const localizationCodes = [];
    try {
        const manifest = window.ManifestComponentsRegistry?.manifest || window.manifest;
        if (manifest?.data && typeof manifest.data === 'object') {
            Object.values(manifest.data).forEach((dataSource) => {
                if (typeof dataSource === 'object' && dataSource !== null) {
                    Object.keys(dataSource).forEach((key) => {
                        if (key.match(/^[a-z]{2}(-[A-Z]{2})?$/)) {
                            localizationCodes.push(key);
                        }
                    });
                }
            });
        }
    } catch {
        /* ignore */
    }
    return [...new Set(localizationCodes)];
}

function logicalSegmentsFromPathname(pathname) {
    const logical = pathnameToLogical(pathname);
    const s = logical.replace(/^\/+|\/+$/g, '');
    return s ? s.split('/') : [];
}

const STICKY_LOCALE_SKIP_FIRST_SEGMENTS = new Set([
    'api',
    'assets',
    'static',
    'public',
    'dist',
    'icons',
    'fonts',
    'media',
    '.well-known',
]);

const STICKY_LOCALE_STATIC_FILE_EXT = new Set([
    'js', 'mjs', 'cjs', 'css', 'map', 'png', 'jpg', 'jpeg', 'webp', 'gif', 'svg', 'ico',
    'woff', 'woff2', 'ttf', 'eot', 'json', 'xml', 'txt', 'pdf', 'zip', 'wasm', 'avif',
    'mp4', 'webm', 'mp3',
]);

function shouldSkipStickyLocaleForLogicalSegments(segments) {
    if (!segments.length) return false;
    if (STICKY_LOCALE_SKIP_FIRST_SEGMENTS.has(segments[0])) return true;
    const last = segments[segments.length - 1];
    if (!last || !last.includes('.')) return false;
    const ext = last.slice(last.lastIndexOf('.') + 1).toLowerCase();
    return STICKY_LOCALE_STATIC_FILE_EXT.has(ext);
}

// manifest.render.localeRouteExclude → JSON array in meta; logical path prefixes (after locale).
function parseLocaleRouteExcludePatterns() {
    const meta = document.querySelector('meta[name="manifest:locale-route-exclude"]');
    const raw = meta?.getAttribute('content') || '';
    if (raw.trim().startsWith('[')) {
        try {
            const parsed = JSON.parse(raw.replace(/&quot;/g, '"'));
            if (Array.isArray(parsed)) {
                return parsed.map((s) => String(s).trim()).filter(Boolean);
            }
        } catch {
            /* fall through */
        }
    }
    const legacy = document.querySelector('meta[name="manifest:locale-sticky-exclude"]');
    const legacyRaw = legacy?.getAttribute('content') || '';
    if (!legacyRaw.trim()) return [];
    return legacyRaw.split(',').map((s) => s.trim().replace(/^\/+/, '').split('/')[0]).filter(Boolean);
}

function logicalPathMatchesLocaleRouteExclude(segments, patterns) {
    if (!patterns.length || !segments.length) return false;
    const lower = segments.map((s) => s.toLowerCase());
    for (const pattern of patterns) {
        const p = String(pattern)
            .trim()
            .replace(/^\/+/, '')
            .split('/')
            .filter(Boolean)
            .map((x) => x.toLowerCase());
        if (p.length === 0) continue;
        if (lower.length < p.length) continue;
        let match = true;
        for (let i = 0; i < p.length; i++) {
            if (lower[i] !== p[i]) {
                match = false;
                break;
            }
        }
        if (match) return true;
    }
    return false;
}

// /fr/legal/terms → /legal/terms when patterns include "legal" or "legal/terms" (prefix match).
function normalizeRedundantLocalePrefixInUrl() {
    if (!isPrerenderedStaticBuild()) return false;
    const codes = getLocalizationCodesFromManifest();
    const patterns = parseLocaleRouteExcludePatterns();
    if (!codes.length || !patterns.length) return false;

    const segs = logicalSegmentsFromPathname(window.location.pathname);
    if (segs.length < 2) return false;
    if (!codes.includes(segs[0])) return false;
    const rest = segs.slice(1);
    if (!logicalPathMatchesLocaleRouteExclude(rest, patterns)) return false;

    const newLogical = '/' + rest.join('/');
    const base = getBasePath();
    let newPathname = base ? base.replace(/\/+$/, '') + newLogical : newLogical;
    newPathname = newPathname.replace(/\/{2,}/g, '/');
    if (!newPathname.startsWith('/')) newPathname = '/' + newPathname;
    if (newPathname === window.location.pathname) return false;

    const prevLogical = pathnameToLogical(window.location.pathname);
    const u = new URL(window.location.href);
    u.pathname = newPathname;
    history.replaceState(null, '', u.toString());
    currentRoute = pathnameToLogical(newPathname);
    const np = currentRoute === '/' ? '/' : String(currentRoute).replace(/^\/|\/$/g, '');
    window.dispatchEvent(new CustomEvent('manifest:route-change', {
        detail: { from: prevLogical, to: currentRoute, normalizedPath: np }
    }));
    return true;
}

// When the URL already has a locale prefix (e.g. /zh/pricing), keep it for same-origin links
// that omit the prefix (/articles → /zh/articles). No-op on default-locale URLs (/pricing).
function applyStickyLocaleToPathname(absolutePathname) {
    const codes = getLocalizationCodesFromManifest();
    if (!codes.length) return absolutePathname;

    const currentSegs = logicalSegmentsFromPathname(window.location.pathname);
    const sticky = currentSegs.length && codes.includes(currentSegs[0]) ? currentSegs[0] : null;
    if (!sticky) return absolutePathname;

    const targetSegs = logicalSegmentsFromPathname(absolutePathname);
    if (targetSegs.length && codes.includes(targetSegs[0])) {
        return absolutePathname;
    }

    const routeEx = parseLocaleRouteExcludePatterns();
    if (routeEx.length && logicalPathMatchesLocaleRouteExclude(targetSegs, routeEx)) {
        return absolutePathname;
    }

    if (shouldSkipStickyLocaleForLogicalSegments(targetSegs)) {
        return absolutePathname;
    }

    const base = getBasePath();
    const newLogical = targetSegs.length ? `/${sticky}/${targetSegs.join('/')}` : `/${sticky}`;
    const normalizedLogical = newLogical.replace(/\/{2,}/g, '/') || '/';
    if (!base) return normalizedLogical;
    const combined = `${base}${normalizedLogical}`.replace(/([^:])\/{2,}/g, '$1/');
    return combined.startsWith('/') ? combined : `/${combined}`;
}

function pathnameToLogical(pathname) {
    return routeLogicalPath(pathname, getBasePath());
}

// mnfst:route.match:start — synced by the build from scripts/snippets/manifest.route.match.js; edit there
// x-route matching, shared by the router and the loader's parse-time pass

// Logical route path for a pathname under an app base path ('' at the root)
function routeLogicalPath(pathname, base) {
    if (!base) {
        const p = (pathname || '/').replace(/\/$/, '') || '/';
        if (p === '/' || p === '/index.html' || p === '/index') return '/';
        return p.startsWith('/') ? p : '/' + p;
    }
    if (pathname === base || pathname === base + '/') return '/';
    if (pathname.startsWith(base + '/')) {
        let logical = pathname.slice(base.length) || '/';
        if (logical === '/index.html' || logical === '/index') logical = '/';
        return logical;
    }
    if (pathname === base + '/index.html' || pathname === base + '/index') return '/';
    return pathname;
}

// One condition against a path; a leading locale code in the path is ignored
function routePathMatches(path, condition, localizationCodes) {
    const normalizedPath = path === '/' ? '/' : path.replace(/^\/+|\/+$/g, '') || '/';

    let pathToCheck = normalizedPath;
    if (localizationCodes.length > 0) {
        const pathSegments = normalizedPath.split('/').filter(segment => segment);
        if (pathSegments.length > 0 && localizationCodes.includes(pathSegments[0])) {
            pathToCheck = pathSegments.slice(1).join('/') || '/';
        }
    }

    // Wildcards
    if (condition.includes('*')) {
        if (condition === '*') return true;
        const wildcardPattern = condition.replace('*', '');
        const normalizedPattern = wildcardPattern.replace(/^\/+|\/+$/g, '');
        return pathToCheck.startsWith(normalizedPattern + '/');
    }

    // Exact (=)
    if (condition.startsWith('=')) {
        const exactPath = condition.slice(1);
        if (exactPath === '/') {
            return pathToCheck === '/' || pathToCheck === '';
        }
        const normalizedExactPath = exactPath.replace(/^\/+|\/+$/g, '');
        return pathToCheck === normalizedExactPath;
    }

    // Path and subpaths (/)
    if (condition.startsWith('/')) {
        if (condition === '/') {
            return pathToCheck === '/' || pathToCheck === '';
        }
        const routePath = condition.replace(/^\//, '');
        return pathToCheck === routePath || pathToCheck.startsWith(routePath + '/');
    }

    // Substring
    return pathToCheck.includes(condition);
}

// A comma list of conditions ('!' negates); null when the list has '!*', which needs every defined route
function routeConditionsMatch(routeCondition, normalizedPath, matches) {
    const conditions = routeCondition.split(',').map(cond => cond.trim());
    if (conditions.includes('!*')) return null;
    const positiveConditions = conditions.filter(cond => !cond.startsWith('!'));
    const negativeConditions = conditions
        .filter(cond => cond.startsWith('!'))
        .map(cond => cond.slice(1));
    const hasNegativeMatch = negativeConditions.some(cond => matches(normalizedPath, cond));
    const hasPositiveMatch = positiveConditions.length === 0 || positiveConditions.some(cond => matches(normalizedPath, cond));
    return hasPositiveMatch && !hasNegativeMatch;
}
// mnfst:route.match:end

// Handle route changes
async function handleRouteChange() {
    const pathname = window.location.pathname;
    const newRoute = pathnameToLogical(pathname);
    // Path-only: query changes belong to $url
    if (newRoute === currentRoute) return;

    const prevRoute = currentRoute;
    currentRoute = newRoute;

    // Route change scrolls to top; anchor links let the browser scroll naturally.
    if (!window.location.hash) {
        setTimeout(() => {
            window.scrollTo({ top: 0, behavior: 'smooth' });
            resetScrolledContainers();
        }, 50);
    }

    // Build the route-change event once so dispatch + transition wrapper share it.
    const event = new CustomEvent('manifest:route-change', {
        detail: {
            from: prevRoute,
            to: newRoute,
            normalizedPath: newRoute === '/' ? '/' : newRoute.replace(/^\/|\/$/g, '')
        }
    });

    // Wrap the SPA dispatch in a View Transition when available (MPA is handled
    // by @view-transition in reset CSS). Callback must stay synchronous:
    // returning a promise freezes the frame until Alpine's update queue drains.
    if (shouldUseViewTransition()) {
        document.startViewTransition(() => {
            window.dispatchEvent(event);
        });
    } else {
        window.dispatchEvent(event);
    }
}

// Scroll containers reset on route change. Only elements that fired a scroll
// event can be off top, so track those instead of sweeping the document.
const SCROLL_CONTAINER_SELECTOR = 'div, main, section, article, aside, nav, header, footer, .prose';
const scrolledContainers = new Set();
// Loaded after parse began → elements may have scrolled unseen; first reset sweeps once
let scrollSweepPending = document.readyState !== 'loading';

document.addEventListener('scroll', (event) => {
    const el = event.target;
    if (!el || el.nodeType !== 1 || scrolledContainers.has(el)) return;
    // Prune detached entries so long single-route sessions don't retain them
    if (scrolledContainers.size >= 64) {
        for (const tracked of scrolledContainers) if (!tracked.isConnected) scrolledContainers.delete(tracked);
    }
    scrolledContainers.add(el);
}, { capture: true, passive: true });

// True when done with the element: reset, or rendered and nothing to reset.
// A container under a hidden route reads scrollTop 0 but keeps its offset: stay tracked.
// data-scroll-keep (on the container or an ancestor) opts out of every reset.
function resetContainer(element) {
    if (element.closest('[data-scroll-keep]')) return false;
    if (!element.getClientRects().length) return false;
    if (!element.scrollTop) return true;
    const computedStyle = window.getComputedStyle(element);
    const isScrollable = (
        computedStyle.overflowY === 'auto' ||
        computedStyle.overflowY === 'scroll' ||
        computedStyle.overflow === 'auto' ||
        computedStyle.overflow === 'scroll'
    ) && element.scrollHeight > element.clientHeight;
    if (isScrollable) element.scrollTop = 0;
    return true;
}

function resetScrolledContainers() {
    if (scrollSweepPending) {
        scrollSweepPending = false;
        document.querySelectorAll(SCROLL_CONTAINER_SELECTOR).forEach(resetContainer);
    }
    for (const element of scrolledContainers) {
        if (!element.isConnected || !element.matches(SCROLL_CONTAINER_SELECTOR) || resetContainer(element)) scrolledContainers.delete(element);
    }
}

// Whether SPA route changes run inside a View Transition. Priority:
// data-no-view-transitions → off, data-view-transitions → on, else auto
// (on under VT_AUTO_THRESHOLD elements). Auto threshold: VT rasterizes the
// full viewport per snapshot, so cost scales with DOM size (~500ms/snapshot
// on a 10k-element page). Per-element opt-out and prefers-reduced-motion are
// handled in reset CSS / by the browser.
const VT_AUTO_THRESHOLD = 3000;

function shouldUseViewTransition() {
    if (typeof document === 'undefined') return false;
    if (typeof document.startViewTransition !== 'function') return false;
    const html = document.documentElement;
    if (!html) return false;
    if (html.hasAttribute('data-no-view-transitions')) return false;
    if (html.hasAttribute('data-view-transitions')) return true;
    try {
        return !document.getElementsByTagName('*')[VT_AUTO_THRESHOLD - 1];
    } catch {
        return false;
    }
}

// Disable transitions under WebDriver automation, which captures screenshots
// mid-transition and gets blank frames. Only affects automation
// (navigator.webdriver); data-view-transitions overrides.
if (typeof navigator !== 'undefined' && navigator.webdriver === true) {
    const html = document.documentElement;
    if (html && !html.hasAttribute('data-view-transitions')) {
        html.setAttribute('data-no-view-transitions', '');
    }
}

// Href parts: path, ?query, #hash
function splitHref(href) {
    const hashAt = href.indexOf('#');
    const hash = hashAt === -1 ? '' : href.slice(hashAt + 1);
    const beforeHash = hashAt === -1 ? href : href.slice(0, hashAt);
    const queryAt = beforeHash.indexOf('?');
    return {
        path: queryAt === -1 ? beforeHash : beforeHash.slice(0, queryAt),
        search: queryAt === -1 ? '' : beforeHash.slice(queryAt),
        hash
    };
}

// Resolve internal link to absolute pathname against the app base
function resolveHref(href) {
    if (!href || href.startsWith('#') || href.startsWith('mailto:') || href.startsWith('tel:')) return href;
    try {
        const base = getBasePath();
        const baseUrl = base ? (window.location.origin + base + '/') : (window.location.origin + '/');
        const url = new URL(href, baseUrl);
        if (url.origin !== window.location.origin) return href;
        let path = url.pathname.replace(/\/$/, '') || '/';
        let resolved;
        if (!base) {
            resolved = path.startsWith('/') ? path : '/' + path;
        } else if (path === base || path.startsWith(base + '/')) {
            resolved = path;
        } else if (path.startsWith('/')) {
            const pathSegs = path.split('/').filter(Boolean);
            const baseSegs = base.split('/').filter(Boolean);
            let i = 0;
            while (i < baseSegs.length && i < pathSegs.length && baseSegs[i] === pathSegs[i]) i++;
            const routeSegs = pathSegs.slice(i);
            if (routeSegs.length) {
                resolved = base + '/' + routeSegs.join('/');
            } else {
                const out = base + (path.startsWith('/') ? path : '/' + path);
                resolved = out.startsWith('/') ? out : '/' + out;
            }
        } else {
            const out = base + (path.startsWith('/') ? path : '/' + path);
            resolved = out.startsWith('/') ? out : '/' + out;
        }
        return applyStickyLocaleToPathname(resolved);
    } catch {
        const base = getBasePath();
        const safe = (href || '').trim();
        if (!safe) return applyStickyLocaleToPathname(base || '/');
        const raw = base ? (base + (safe.startsWith('/') ? safe : '/' + safe)) : (safe.startsWith('/') ? safe : '/' + safe);
        return applyStickyLocaleToPathname(raw);
    }
}

// Prerendered MPA: same-origin navigations use full page loads; rewrite targets so locale prefix sticks.
function installMpaStickyLocaleLinks() {
    document.addEventListener('click', (event) => {
        if (event.defaultPrevented) return;
        if (event.button !== 0) return;
        if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;

        const link = event.target.closest('a');
        if (!link || link.closest('[data-manifest-skip-locale-sticky]')) return;
        const target = (link.getAttribute('target') || '').toLowerCase();
        if (target && target !== '_self' && target !== '_blank') return;
        const editable = link.closest('[contenteditable]');
        if (link.isContentEditable || (editable && editable.getAttribute('contenteditable') !== 'false')) return;   // content in editable text
        if (link.hasAttribute('download')) return;

        const hrefAttr = link.getAttribute('href');
        if (!hrefAttr || hrefAttr.startsWith('mailto:') || hrefAttr.startsWith('tel:') || hrefAttr.startsWith('javascript:')) return;
        if (hrefAttr.startsWith('#')) return;

        let url;
        try {
            url = new URL(hrefAttr, window.location.href);
        } catch {
            return;
        }
        if (url.origin !== window.location.origin) return;

        const path = url.pathname.replace(/\/$/, '') || '/';
        const adjusted = applyStickyLocaleToPathname(path);
        event.preventDefault();
        event.stopPropagation();
        event.stopImmediatePropagation();
        // MPA directory paths need a trailing slash so the static host resolves
        // them to the right index.html, not the root one.
        const hasFileExt = /\.[a-zA-Z0-9]+$/.test(adjusted);
        url.pathname = (adjusted !== '/' && !hasFileExt && !adjusted.endsWith('/'))
            ? adjusted + '/'
            : adjusted;

        const dest = url.toString();
        if (target === '_blank') {
            window.open(dest, '_blank', link.relList?.contains('noreferrer') ? 'noopener,noreferrer' : 'noopener');
        } else {
            window.location.assign(dest);
        }
    }, true);
}

// Intercept link clicks to prevent page reloads
function interceptLinkClicks() {
    // Use capture phase to intercept before other handlers
    document.addEventListener('click', (event) => {
        if (event.defaultPrevented) return;             // an editor (or the page) owns this click
        const link = event.target.closest('a');
        if (!link) return;

        // New tab or window: modifier keys, middle click, or a frame target stay with the browser
        if (event.button > 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
        const target = (link.getAttribute('target') || '').toLowerCase();
        if (target && target !== '_self' && target !== '_blank') return;

        // A link inside editable text (x-rich-text, x-edit page text) is content: the click
        // places the caret, as the browser does natively, and never navigates
        const host = link.closest('[contenteditable]');
        if (link.isContentEditable || (host && host.getAttribute('contenteditable') !== 'false')) return;

        const href = link.getAttribute('href');
        if (!href || href.startsWith('mailto:') || href.startsWith('tel:')) return;

        // Handle pure anchor links normally - don't intercept them
        if (href.startsWith('#')) return;

        // Don't intercept blob:/data: (e.g. export plugin's download links) —
        // pushState would turn them into a bogus same-origin path and 404.
        if (href.startsWith('blob:') || href.startsWith('data:')) return;

        // Honor `download` — same opt-out intent, via the standard attribute.
        if (link.hasAttribute('download')) return;

        // Check if it's an external link FIRST (before any other processing)
        let isExternalLink = false;
        try {
            const url = new URL(href, window.location.origin);
            if (url.origin !== window.location.origin) {
                isExternalLink = true; // External link
            }
        } catch (e) {
            // Invalid URL, treat as relative
        }

        // If it's an external link, don't intercept it
        if (isExternalLink) {
            return;
        }

        const { path, search, hash } = splitHref(href);
        const fullHref = (path ? resolveHref(path) : '') + search + (hash ? '#' + hash : '');

        // target=_blank: open the resolved URL (base path, locale) in a new tab
        if (target === '_blank') {
            event.preventDefault();
            event.stopPropagation();
            event.stopImmediatePropagation();
            window.open(fullHref, '_blank', link.relList?.contains('noreferrer') ? 'noopener,noreferrer' : 'noopener');
            return;
        }

        // Handle links with both route and anchor (e.g., /page#section)
        if (hash) {
            event.preventDefault();
            event.stopPropagation();
            event.stopImmediatePropagation();

            // Set flag to prevent recursive calls
            isInternalNavigation = true;

            // Update URL without page reload (use base path when app is in a subpath)
            history.pushState(null, '', fullHref);

            // Handle route change (but don't scroll to top since there's an anchor)
            handleRouteChange();

            // Reset flag
            isInternalNavigation = false;

            // After route change, scroll to the anchor
            setTimeout(() => {
                const targetElement = document.getElementById(hash);
                if (targetElement) {
                    targetElement.scrollIntoView({ behavior: 'smooth' });
                }
            }, 100);

            return;
        }

        event.preventDefault();
        event.stopPropagation();
        event.stopImmediatePropagation();

        // Set flag to prevent recursive calls
        isInternalNavigation = true;

        // Update URL without page reload (use base path when app is in a subpath, e.g. /src/dist/gadget)
        history.pushState(null, '', fullHref);

        // Handle route change
        handleRouteChange();

        // Reset flag
        isInternalNavigation = false;

    }, true); // Use capture phase
}

// Initialize navigation
function initializeNavigation() {
    currentRoute = pathnameToLogical(window.location.pathname);
    normalizeRedundantLocalePrefixInUrl();

    // In prerendered/static output, use default browser navigation (no SPA interception)
    if (!isPrerenderedStaticBuild()) {
        interceptLinkClicks();

        window.addEventListener('popstate', () => {
            if (!isInternalNavigation) {
                handleRouteChange();
            }
        });
    } else {
        installMpaStickyLocaleLinks();
    }

    // Handle initial route
    handleRouteChange();
}

// Match the browser URL at module load: later chunks (e.g. router magic) may
// read getCurrentRoute() before DOMContentLoaded; stale '/' breaks $route.
currentRoute = pathnameToLogical(window.location.pathname);

// Run immediately if DOM is ready, otherwise wait
if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initializeNavigation);
} else {
    initializeNavigation();
}

// Export navigation interface
window.ManifestRoutingNavigation = {
    initialize: initializeNavigation,
    getCurrentRoute: () => currentRoute,
    getBasePath,
    resolveHref,
    pathnameToLogical
}; 

// Router visibility

function isPrerenderedStaticMPA() {
    try {
        return document.querySelector('meta[name="manifest:prerendered"][content="1"]') !== null;
    } catch (e) {
        return false;
    }
}

// Logical path for the current URL, normalized the way route conditions expect
function currentNormalizedPath() {
    const currentPath = window.ManifestRoutingNavigation?.getCurrentRoute() ?? window.location.pathname;
    return currentPath === '/' ? '/' : currentPath.replace(/^\/|\/$/g, '');
}

// Localization codes from manifest.json data sources
function getLocalizationCodes() {
    const localizationCodes = [];
    try {
        const manifest = window.ManifestComponentsRegistry?.manifest || window.manifest;
        if (manifest && manifest.data) {
            Object.values(manifest.data).forEach(dataSource => {
                if (typeof dataSource === 'object' && dataSource !== null) {
                    Object.keys(dataSource).forEach(key => {
                        if (key.match(/^[a-z]{2}(-[A-Z]{2})?$/)) {
                            localizationCodes.push(key);
                        }
                    });
                }
            });
        }
    } catch (e) {
        // Ignore errors if manifest is not available
    }
    return localizationCodes;
}

// Positive conditions of every route, including routes stashed inside a deferred route
function collectDefinedRoutes() {
    const definedRoutes = [];
    const collect = (element) => {
        const routeCondition = element.getAttribute('x-route');
        if (!routeCondition) return;
        routeCondition.split(',').map(cond => cond.trim()).forEach(cond => {
            if (!cond.startsWith('!') && cond !== '!*') definedRoutes.push(cond);
        });
    };
    document.querySelectorAll('[x-route]').forEach(collect);
    document.querySelectorAll('[x-route] > template[data-mnfst-defer]').forEach(tpl => {
        tpl.content.querySelectorAll('[x-route]').forEach(collect);
    });
    return definedRoutes;
}

// Whether any defined route (or its localized form) covers the path — drives x-route="!*"
function isRouteDefined(normalizedPath, definedRoutes) {
    let defined = definedRoutes.some(route =>
        window.ManifestRouting.matchesCondition(normalizedPath, route)
    );
    const localizationCodes = getLocalizationCodes();
    if (!defined && localizationCodes.length > 0) {
        const pathSegments = normalizedPath.split('/').filter(segment => segment);
        if (pathSegments.length > 0 && localizationCodes.includes(pathSegments[0])) {
            const remainingPath = pathSegments.slice(1).join('/');
            if (remainingPath === '') {
                defined = definedRoutes.some(route =>
                    window.ManifestRouting.matchesCondition('/', route) ||
                    window.ManifestRouting.matchesCondition('', route)
                );
            } else {
                defined = definedRoutes.some(route =>
                    window.ManifestRouting.matchesCondition(remainingPath, route)
                );
            }
        }
    }
    return defined;
}

// Match one route element against a path: true/false, or null when it carries no condition
function routeMatches(element, normalizedPath, defined) {
    const routeCondition = element.getAttribute('x-route');
    if (!routeCondition) return null;

    const match = window.ManifestRouting.conditionsMatch(routeCondition, normalizedPath);
    if (match !== null) return match;
    if (defined === undefined) defined = isRouteDefined(normalizedPath, collectDefinedRoutes());
    return !defined;
}

// Cooperative check (defer plugin): is this route active for the current URL? Static MPA output always is.
function isRouteActive(element, normalizedPath) {
    if (isPrerenderedStaticMPA()) return true;
    return routeMatches(element, normalizedPath === undefined ? currentNormalizedPath() : normalizedPath) !== false;
}

// x-show owns inline display on its element; the route then hides with [hidden] alone
function hasXShow(element) {
    for (const attr of element.attributes) if (attr.name === 'x-show' || attr.name.startsWith('x-show.')) return true;
    return false;
}

// Activation hook fires before the route becomes visible so deferred content renders first
function showRoute(element) {
    element.dispatchEvent(new CustomEvent('manifest:route-activate'));
    const wasHidden = element.hasAttribute('hidden');
    if (wasHidden) element.removeAttribute('hidden');
    // A cloak added only because the route was hidden goes with it
    if (element.__manifestRouteCloak && !hasXShow(element)) element.removeAttribute('x-cloak');
    element.__manifestRouteCloak = false;
    const prior = element.__manifestRouteDisplay;
    if (prior) {
        element.__manifestRouteDisplay = null;
        // x-show added since (tabs panels, components) now owns the inline display
        if (!hasXShow(element) && element.style.display === 'none') element.style.setProperty('display', prior.value, prior.priority);
    } else if (wasHidden && !hasXShow(element) && element.style.display === 'none') {
        // Route-hidden markup cloned or copied without its record (component placeholders and roots)
        element.style.removeProperty('display');
    }
}

// Skip no-op writes: each one is a mutation record for every observer
function hideRoute(element) {
    const wasHidden = element.hasAttribute('hidden');
    if (!wasHidden) element.setAttribute('hidden', '');
    if (hasXShow(element)) return;
    // An author's own display:none is recorded too, so showRoute puts it back
    if (element.style.display === 'none') {
        if (!wasHidden && !element.__manifestRouteDisplay) element.__manifestRouteDisplay = { value: 'none', priority: element.style.getPropertyPriority('display') };
        return;
    }
    // Restored on show, so an author's own inline display survives
    element.__manifestRouteDisplay = { value: element.style.display, priority: element.style.getPropertyPriority('display') };
    element.style.display = 'none';
}

// Process visibility for all elements with x-route
function processRouteVisibility(normalizedPath) {
    // Static prerender output already contains only this route's sections; x-cloak + toggling here
    // causes a visible flash (content → hidden via x-cloak → shown when Alpine boots).
    if (isPrerenderedStaticMPA()) return;

    const defined = isRouteDefined(normalizedPath, collectDefinedRoutes());

    // Worklist: activating a deferred route can reveal nested routes that need this pass too
    const seen = new Set();
    const queue = Array.from(document.querySelectorAll('[x-route]'));
    while (queue.length) {
        const element = queue.shift();
        if (seen.has(element)) continue;
        seen.add(element);
        const match = routeMatches(element, normalizedPath, defined);
        if (match === null) continue;
        if (match) {
            showRoute(element);
            element.querySelectorAll('[x-route]').forEach(nested => { if (!seen.has(nested)) queue.push(nested); });
        } else {
            hideRoute(element);
        }
    }
}

// Cloak what the route pass hid and x-show elements (Alpine decides their display); matching routes keep painting
function cloakRouteElements() {
    if (isPrerenderedStaticMPA()) return;
    document.querySelectorAll('[x-route]:not([x-cloak])').forEach(element => {
        if (element.hasAttribute('hidden') || hasXShow(element)) {
            element.setAttribute('x-cloak', '');
            element.__manifestRouteCloak = true;
        }
    });
}

// Initialize visibility management
function initializeVisibility() {
    // Process initial visibility (use logical path when app is in a subpath)
    processRouteVisibility(currentNormalizedPath());
    cloakRouteElements();

    // Listen for route changes
    window.addEventListener('manifest:route-change', (event) => {
        if (isPrerenderedStaticMPA()) return;
        processRouteVisibility(event.detail.normalizedPath);
    });

    // Listen for component processing to ensure visibility is applied after components load
    window.addEventListener('manifest:components-processed', () => {
        if (isPrerenderedStaticMPA()) return;
        processRouteVisibility(currentNormalizedPath());
        cloakRouteElements();
    });
}

if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initializeVisibility);
} else {
    initializeVisibility();
}

// Export visibility interface
window.ManifestRoutingVisibility = {
    initialize: initializeVisibility,
    processRouteVisibility,
    isRouteActive,
    isPrerenderedStaticMPA,
    // Raw match for other plugins (components gate): no static-MPA shortcut
    routeMatches,
    routesDefined: (normalizedPath) => isRouteDefined(normalizedPath, collectDefinedRoutes())
};


// Router head

// Prerendered MPA output has route head content baked in
function headIsPrerenderedMPA() {
    try {
        return document.querySelector('meta[name="manifest:prerendered"][content="1"]') !== null;
    } catch (e) {
        return false;
    }
}

// Check if an element should be visible based on route conditions
function shouldElementBeVisible(element, normalizedPath) {

    // Check if element has x-route attribute
    if (element.hasAttribute('x-route')) {
        const routeCondition = element.getAttribute('x-route');

        if (routeCondition) {
            const conditions = routeCondition.split(',').map(cond => cond.trim());
            const positiveConditions = conditions.filter(cond => !cond.startsWith('!'));
            const negativeConditions = conditions
                .filter(cond => cond.startsWith('!'))
                .map(cond => cond.slice(1));

            const hasNegativeMatch = negativeConditions.some(cond => {
                const matches = window.ManifestRouting.matchesCondition(normalizedPath, cond);
                return matches;
            });

            const hasPositiveMatch = positiveConditions.length === 0 || positiveConditions.some(cond => {
                const matches = window.ManifestRouting.matchesCondition(normalizedPath, cond);
                return matches;
            });

            const result = hasPositiveMatch && !hasNegativeMatch;
            return result;
        }
    }

    // Check parent elements for x-route
    const parentWithRoute = element.closest('[x-route]');
    if (parentWithRoute) {
        return shouldElementBeVisible(parentWithRoute, normalizedPath);
    }

    // If no route conditions, element is visible
    return true;
}

// Resolve :attr and x-bind:attr whose value is $x.path so injected meta/link have real content (SPA + prerender).
function resolveDataHeadBindings(element) {
    const x = typeof window !== 'undefined' && window.$x;
    if (!x) return;
    const toResolve = [];
    for (let i = 0; i < element.attributes.length; i++) {
        const attr = element.attributes[i];
        const name = attr.name;
        let bindingAttr = null;
        if (name.startsWith(':')) bindingAttr = name.slice(1);
        else if (name.startsWith('x-bind:')) bindingAttr = name.slice(7);
        if (!bindingAttr) continue;
        const expr = (attr.value || '').trim();
        if (!expr.startsWith('$x.')) continue;
        const path = expr.slice(3).trim();
        if (!path) continue;
        toResolve.push({ bindingName: attr.name, attrName: bindingAttr, path });
    }
    for (const { bindingName, attrName, path } of toResolve) {
        let value;
        try {
            value = path.split('.').reduce(function (obj, key) {
                return obj != null && typeof obj === 'object' ? obj[key] : undefined;
            }, x);
        } catch (e) {
            continue;
        }
        if (value === undefined) continue;
        element.setAttribute(attrName, String(value));
        element.removeAttribute(bindingName);
    }
}

// Template id → head elements it owns (attached or superseded)
const injectedHead = new Map();
const templateHeadIds = new WeakMap();
const usedHeadIds = new Set();
// Static index.html tags set aside while a route provides their identity → { key, next }
const supersededStatic = new Map();
let headIdCounter = 0;

// Stable per-template id, so leaving a route finds what it injected
function generateHeadId(template, host) {
    if (templateHeadIds.has(template)) return templateHeadIds.get(template);
    const order = host && host.getAttribute('data-order');
    const componentId = host && host.getAttribute('data-component-id');
    let id = order ? `head-${order}` : componentId ? `head-${componentId}` : '';
    if (!id || usedHeadIds.has(id)) {
        do { id = `head-${++headIdCounter}`; } while (usedHeadIds.has(id));
    }
    usedHeadIds.add(id);
    templateHeadIds.set(template, id);
    return id;
}

// Tags that replace each other by identity
function headIdentity(el) {
    const tag = el.tagName;
    if (tag === 'TITLE') return 'title';
    if (tag === 'META') {
        const name = el.getAttribute('name');
        if (name) return `meta:name:${name.toLowerCase()}|${el.getAttribute('media') || ''}`;
        const prop = el.getAttribute('property');
        if (prop) return `meta:property:${prop.toLowerCase()}`;
        return null;
    }
    if (tag === 'LINK' && (el.getAttribute('rel') || '').toLowerCase() === 'canonical') return 'link:canonical';
    return null;
}

// Route host for a non-component template
function headTemplateHost(template) {
    let element = template.closest('[data-order], [data-component-id], [x-route]');
    if (!element || element === template) {
        if (template.hasAttribute('data-order') || template.hasAttribute('data-component') || template.hasAttribute('x-route')) {
            element = template;
        } else {
            element = template.parentElement;
        }
    }
    return element;
}

function headTemplateIsActive(template, host, normalizedPath) {
    if (template.hasAttribute('data-component')) {
        const componentRoute = template.getAttribute('x-route');
        if (componentRoute) return window.ManifestRouting.matchesCondition(normalizedPath, componentRoute);
        // Rendered component without its own route: active while connected under active routes
        return template.isConnected && shouldElementBeVisible(template, normalizedPath);
    }
    return host ? shouldElementBeVisible(host, normalizedPath) : true;
}

function createHeadElements(template, headId) {
    const created = [];
    Array.from(template.content.children).forEach(child => {
        let el;
        if (child.tagName === 'SCRIPT') {
            // Fresh script so it executes; keep src/type/async/nonce etc.
            el = document.createElement('script');
            for (const attr of child.attributes) el.setAttribute(attr.name, attr.value);
            if (child.textContent) el.textContent = child.textContent;
        } else {
            el = child.cloneNode(true);
            resolveDataHeadBindings(el);
        }
        el.setAttribute('data-route-head', headId);
        document.head.appendChild(el);
        created.push(el);
    });
    return created;
}

// Route element a template answers to, for nesting comparisons
function headRouteHost(template, host) {
    const base = host || template;
    return (base.closest && base.closest('[x-route]')) || base;
}

// Later candidate wins, unless the current owner's route is nested inside it
function headOutranks(candidate, current, routeHosts) {
    const a = routeHosts.get(candidate), b = routeHosts.get(current);
    if (a && b && a !== b && a.contains(b)) return false;
    return true;
}

// Per identity, the winning active template keeps all its tags for it (og:image ×2,
// theme-color by media…); static tags of that identity step aside as a group
function applyHeadIdentities(activeIds, routeHosts) {
    const owner = new Map();
    for (const id of activeIds) {
        const keys = new Set();
        for (const el of injectedHead.get(id) || []) {
            const key = headIdentity(el);
            if (key) keys.add(key);
        }
        for (const key of keys) {
            if (!owner.has(key) || headOutranks(id, owner.get(key), routeHosts)) owner.set(key, id);
        }
    }
    for (const id of activeIds) {
        for (const el of injectedHead.get(id) || []) {
            const key = headIdentity(el);
            if (!key) continue;
            if (owner.get(key) === id) {
                if (!el.isConnected) document.head.appendChild(el);
            } else if (el.isConnected) {
                el.remove();
            }
        }
    }
    // Remember each static tag's place by the next sibling that stays, so a group restores in order
    const aside = Array.from(document.head.children).filter(el => {
        if (el.hasAttribute('data-route-head') || supersededStatic.has(el)) return false;
        const key = headIdentity(el);
        return !!key && owner.has(key);
    });
    const asideSet = new Set(aside);
    for (const el of aside) {
        let next = el.nextElementSibling;
        while (next && asideSet.has(next)) next = next.nextElementSibling;
        supersededStatic.set(el, { key: headIdentity(el), next });
    }
    aside.forEach(el => el.remove());
    // A tag of the same identity added meanwhile takes the set-aside one's place
    const taken = new Set();
    for (const el of Array.from(document.head.children)) {
        if (!el.hasAttribute('data-route-head')) taken.add(headIdentity(el));
    }
    for (const [el, { key, next }] of supersededStatic) {
        if (owner.has(key)) continue;
        supersededStatic.delete(el);
        if (el.isConnected || taken.has(key)) continue;
        if (next && next.parentNode === document.head) document.head.insertBefore(el, next);
        else document.head.appendChild(el);
    }
}

// Sync document.head with the route's active <template data-head> blocks
function processAllHeadContent(normalizedPath) {
    if (headIsPrerenderedMPA()) return;

    const activeIds = [];
    const active = new Map();
    const routeHosts = new Map();
    document.querySelectorAll('template[data-head]').forEach(template => {
        const host = template.hasAttribute('data-component') ? template : headTemplateHost(template);
        if (!headTemplateIsActive(template, host, normalizedPath)) return;
        const headId = generateHeadId(template, host);
        if (active.has(headId)) return;
        active.set(headId, template);
        routeHosts.set(headId, headRouteHost(template, host));
        activeIds.push(headId);
    });

    for (const [id, els] of injectedHead) {
        if (active.has(id)) continue;
        els.forEach(el => el.remove());
        injectedHead.delete(id);
    }
    document.head.querySelectorAll('[data-route-head]').forEach(el => {
        if (!active.has(el.getAttribute('data-route-head'))) el.remove();
    });

    for (const id of activeIds) {
        if (injectedHead.has(id)) continue;
        const existing = Array.from(document.head.querySelectorAll(`[data-route-head="${id}"]`));
        injectedHead.set(id, existing.length ? existing : createHeadElements(active.get(id), id));
    }

    applyHeadIdentities(activeIds, routeHosts);
}

// Single-template entry point (kept for the public interface)
function processElementHeadContent(element, normalizedPath) {
    processAllHeadContent(normalizedPath);
}

// Initialize head content management
function initializeHeadContent() {
    // Wait for components to be ready before processing head content
    function processHeadContentAfterComponentsReady() {
        // Process initial head content after a longer delay to let components settle
        setTimeout(() => {
            if (headIsPrerenderedMPA()) return;
            const currentPath = window.ManifestRoutingNavigation?.getCurrentRoute() ?? window.location.pathname;
            const normalizedPath = currentPath === '/' ? '/' : currentPath.replace(/^\/|\/$/g, '');

            processAllHeadContent(normalizedPath);
        }, 200);
    }

    // Function to process head content immediately (for projects without components)
    function processHeadContentImmediately() {
        if (headIsPrerenderedMPA()) return;
        const currentPath = window.ManifestRoutingNavigation?.getCurrentRoute() ?? window.location.pathname;
        const normalizedPath = currentPath === '/' ? '/' : currentPath.replace(/^\/|\/$/g, '');
        processAllHeadContent(normalizedPath);
    }

    // Check if components system exists
    if (window.ManifestComponents) {
        // Components system exists - wait for it to be fully processed
        if (window.__manifestComponentsInitialized) {
            // Components are initialized, but we need to wait for them to be processed
            // Check if components have already been processed
            if (document.querySelector('[data-component]')) {
                processHeadContentAfterComponentsReady();
            } else {
                // Wait for components to be processed
                window.addEventListener('manifest:components-processed', processHeadContentAfterComponentsReady);
            }
        } else {
            // Wait for components to be ready, then wait for them to be processed
            window.addEventListener('manifest:components-ready', () => {
                window.addEventListener('manifest:components-processed', processHeadContentAfterComponentsReady);
            });
        }
    } else {
        // No components system - process immediately
        processHeadContentImmediately();
    }

    // Listen for route changes - process immediately after components are ready
    window.addEventListener('manifest:route-change', (event) => {

        // Wait a bit for components to settle after route change
        setTimeout(() => {
            if (headIsPrerenderedMPA()) return;
            // Process head content immediately to catch components before they're reverted
            const currentPath = window.ManifestRoutingNavigation?.getCurrentRoute() ?? window.location.pathname;
            const normalizedPath = currentPath === '/' ? '/' : currentPath.replace(/^\/|\/$/g, '');

            processAllHeadContent(normalizedPath);
        }, 100);
    });
}

// Run immediately if DOM is ready, otherwise wait
if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initializeHeadContent);
} else {
    initializeHeadContent();
}

// Export head content interface
window.ManifestRoutingHead = {
    initialize: initializeHeadContent,
    processElementHeadContent,
    processAllHeadContent
}; 

// Router anchors

// Parse pipeline syntax: 'scope | targets' (shared for directive and route-change handler)
function parseAnchorsExpression(expr) {
    if (!expr || expr.trim() === '') {
        return { scope: '', targets: 'h1, h2, h3, h4, h5, h6' };
    }
    if (expr.includes('|')) {
        const parts = expr.split('|').map(p => p.trim());
        return {
            scope: parts[0] || '',
            targets: parts[1] || 'h1, h2, h3, h4, h5, h6'
        };
    }
    return { scope: '', targets: expr };
}

function isVisible(el) {
    if (!el || !el.getBoundingClientRect) return false;
    const rect = el.getBoundingClientRect();
    if (rect.width === 0 && rect.height === 0) return false;
    const style = window.getComputedStyle(el);
    return style.display !== 'none' && style.visibility !== 'hidden' && style.opacity !== '0';
}

// Anchors functionality
function initializeAnchors() {

    // Register anchors directive
    Alpine.directive('anchors', (el, { expression, modifiers }, { effect, evaluateLater, Alpine }) => {


        try {
            const parseExpression = parseAnchorsExpression;

            // Apply an Alpine-style :class binding to the cloned link. Goes
            // through Alpine.evaluate so the expression runs in Alpine's
            // sandboxed evaluator (no eval()) and gets anchor as a real scope
            // variable — not interpolated into source. Supports the three
            // standard :class shapes: object ({foo: cond}), string, array.
            const applyClassBinding = (linkElement, classBinding, anchor) => {
                try {
                    const result = Alpine.evaluate(linkElement, classBinding, { scope: { anchor } });
                    if (result && typeof result === 'object' && !Array.isArray(result)) {
                        Object.entries(result).forEach(([className, active]) => {
                            if (active) linkElement.classList.add(className);
                        });
                    } else if (typeof result === 'string') {
                        result.split(/\s+/).filter(Boolean).forEach(c => linkElement.classList.add(c));
                    } else if (Array.isArray(result)) {
                        result.filter(c => typeof c === 'string').forEach(c => linkElement.classList.add(c));
                    }
                } catch (error) {
                    console.warn('[Manifest Anchors] Could not evaluate class binding:', classBinding, error);
                }
            };

            // Extract anchors function (only from visible scope containers to avoid prior-route content)
            const extractAnchors = (expr) => {
                const parsed = parseExpression(expr);

                let containers = [];
                if (!parsed.scope) {
                    containers = [document.body];
                } else {
                    const all = Array.from(document.querySelectorAll(parsed.scope));
                    containers = all.filter(isVisible);
                }

                let elements = [];
                const targets = parsed.targets.split(',').map(t => t.trim());

                containers.forEach(container => {
                    // Query all targets at once, then filter and sort by DOM order
                    const allMatches = [];
                    targets.forEach(target => {
                        const matches = container.querySelectorAll(target);
                        allMatches.push(...Array.from(matches));
                    });

                    // Remove duplicates and sort by DOM order
                    const uniqueMatches = [...new Set(allMatches)];
                    uniqueMatches.sort((a, b) => {
                        const position = a.compareDocumentPosition(b);
                        if (position & Node.DOCUMENT_POSITION_FOLLOWING) return -1;
                        if (position & Node.DOCUMENT_POSITION_PRECEDING) return 1;
                        return 0;
                    });

                    elements.push(...uniqueMatches);
                });

                return elements.map((element, index) => {
                    // Generate simple ID
                    let id = element.id;
                    if (!id) {
                        id = element.textContent.toLowerCase().replace(/[^a-z0-9]/g, '-').replace(/-+/g, '-');
                        if (id) element.id = id;
                    }

                    // Selected state will be managed by intersection observer

                    return {
                        id: id,
                        text: element.textContent,
                        link: `#${id}`,
                        tag: element.tagName.toLowerCase(),
                        class: element.className.split(' ')[0] || '',
                        classes: Array.from(element.classList),
                        index: index,
                        element: element,

                    };
                });
            };

            // Track rendered elements to prevent duplicates
            let renderedElements = [];

            // Update Alpine data with anchors
            const updateAnchors = (anchors) => {
                // Remove existing rendered elements if they exist
                renderedElements.forEach(element => {
                    if (element.parentElement) {
                        element.remove();
                    }
                });
                renderedElements = [];

                // Set Alpine reactive property for anchor count
                Alpine.store('anchors', { count: anchors.length });

                // Render using the template element's structure and classes
                if (anchors.length > 0) {
                    // Find the container div inside the template
                    const templateContent = el.content || el;
                    const containerTemplate = templateContent.querySelector('div') || el.querySelector('div');

                    if (containerTemplate) {
                        // Clone the container div from the template
                        const containerElement = containerTemplate.cloneNode(false); // Don't clone children

                        // Remove Alpine directives from the container
                        containerElement.removeAttribute('x-show');

                        anchors.forEach(anchor => {
                            // Find the <a> element inside the template
                            const anchorTemplate = templateContent.querySelector('a') || el.querySelector('a');

                            if (anchorTemplate) {
                                // Clone the <a> element from inside the template
                                const linkElement = anchorTemplate.cloneNode(true);

                                // Remove Alpine directives
                                linkElement.removeAttribute('x-text');
                                linkElement.removeAttribute(':href');

                                // Set the actual href and text content
                                linkElement.href = anchor.link;
                                linkElement.textContent = anchor.text;

                                // Evaluate :class binding if present
                                if (linkElement.hasAttribute(':class')) {
                                    const classBinding = linkElement.getAttribute(':class');
                                    linkElement.removeAttribute(':class');
                                    applyClassBinding(linkElement, classBinding, anchor);
                                }

                                containerElement.appendChild(linkElement);
                            }
                        });

                        // Insert the container before the template element
                        el.parentElement.insertBefore(containerElement, el);
                        renderedElements.push(containerElement);
                    } else {
                        // Fallback: insert links directly if no container found
                        anchors.forEach(anchor => {
                            const templateContent = el.content || el;
                            const anchorTemplate = templateContent.querySelector('a') || el.querySelector('a');

                            if (anchorTemplate) {
                                const linkElement = anchorTemplate.cloneNode(true);
                                linkElement.removeAttribute('x-text');
                                linkElement.removeAttribute(':href');
                                linkElement.href = anchor.link;
                                linkElement.textContent = anchor.text;

                                // Evaluate :class binding if present
                                if (linkElement.hasAttribute(':class')) {
                                    const classBinding = linkElement.getAttribute(':class');
                                    linkElement.removeAttribute(':class');
                                    applyClassBinding(linkElement, classBinding, anchor);
                                }

                                el.parentElement.insertBefore(linkElement, el);
                                renderedElements.push(linkElement);
                            }
                        });
                    }

                    el.style.display = 'none'; // Hide template
                } else {
                    // No anchors - ensure template is visible and elements are cleared
                    el.style.display = '';
                }
            };

            // Try extraction and update data
            const tryExtraction = () => {
                const anchors = extractAnchors(expression);
                updateAnchors(anchors);
                return anchors;
            };

            // Try extraction with progressive delays and content detection
            const attemptExtraction = (attempt = 1, maxAttempts = 10) => {
                const anchors = extractAnchors(expression);

                if (anchors.length > 0) {
                    updateAnchors(anchors);
                    return true;
                } else if (attempt < maxAttempts && window.__manifestRenderSettle !== 'auto') {
                    // mnfst-render's auto settle re-extracts anchors once content settles; no need to poll for it
                    setTimeout(() => {
                        attemptExtraction(attempt + 1, maxAttempts);
                    }, attempt * 200); // Progressive delay: 200ms, 400ms, 600ms, etc.
                } else {
                    // No anchors found after all attempts, update store to clear previous state
                    updateAnchors([]);
                }
                return false;
            };

            // Store refresh function on element for route changes
            el._x_anchorRefresh = () => {
                attemptExtraction();
            };

            // Start extraction attempts
            attemptExtraction();


        } catch (error) {
            console.error('[Manifest Anchors] Error in directive:', error);
        }
    });
}

// Initialize anchors when Alpine is ready
document.addEventListener('alpine:init', () => {

    try {
        initializeAnchors();

    } catch (error) {
        console.error('[Manifest Anchors] Failed to initialize:', error);
    }
});

// Refresh anchors when route changes — wait for scope DOM to update (e.g. x-markdown) to avoid showing prior page's anchors
window.addEventListener('manifest:route-change', () => {
    Alpine.store('anchors', { count: 0 });

    const runWhenScopeReady = (el) => {
        const expression = el.getAttribute('x-anchors');
        if (!expression || !el._x_anchorRefresh) return;
        const { scope } = parseAnchorsExpression(expression);
        if (!scope) {
            setTimeout(() => el._x_anchorRefresh(), 400);
            return;
        }
        const containers = Array.from(document.querySelectorAll(scope)).filter(isVisible);
        const container = containers[0];
        if (!container) {
            el._x_anchorRefresh();
            return;
        }
        let done = false;
        const finish = () => {
            if (done) return;
            done = true;
            observer?.disconnect();
            clearTimeout(fallback);
            el._x_anchorRefresh();
        };
        let t = 0;
        const observer = new MutationObserver(() => {
            clearTimeout(t);
            t = setTimeout(finish, 50);
        });
        observer.observe(container, { childList: true, subtree: true });
        // Under mnfst-render's auto settle the engine re-extracts anchors from settled content: don't hold it
        const fallback = setTimeout(window.__manifestRenderSettle === 'auto' ? (window.ManifestPending?.background?.(finish) ?? finish) : finish, 800);
    };

    requestAnimationFrame(() => {
        document.querySelectorAll('[x-anchors]').forEach(runWhenScopeReady);
    });
});

// Refresh anchors when hash changes (for active state updates)
window.addEventListener('hashchange', () => {
    const anchorElements = document.querySelectorAll('[x-anchors]');
    anchorElements.forEach(el => {
        if (el._x_anchorRefresh) {
            el._x_anchorRefresh();
        }
    });
});

// Also refresh anchors when components are processed
window.addEventListener('manifest:components-processed', () => {
    setTimeout(() => {
        const anchorElements = document.querySelectorAll('[x-anchors]');
        anchorElements.forEach(el => {
            const expression = el.getAttribute('x-anchors');
            if (expression && el._x_anchorRefresh) {
                el._x_anchorRefresh();
            }
        });
    }, 100);
});

// Export anchors interface
window.ManifestRoutingAnchors = {
    initialize: initializeAnchors
};


// Router magic property

// Initialize router magic property
function initializeRouterMagic() {
    // Check if Alpine is available
    if (typeof Alpine === 'undefined') {
        console.error('[Manifest Router Magic] Alpine is not available');
        return;
    }
    if (window.__manifestRouterMagicInitialized) return;
    window.__manifestRouterMagicInitialized = true;

    // Create a reactive object for route data (use logical path when app is in a subpath)
    const route = Alpine.reactive({
        current: window.ManifestRoutingNavigation?.getCurrentRoute() || window.location.pathname,
        segments: [],
        params: {},
        matches: null
    });

    // Update route when route changes
    const updateRoute = () => {
        const currentRoute = window.ManifestRoutingNavigation?.getCurrentRoute() ?? window.location.pathname;

        // Strip localization codes and other injected segments to get the logical route
        let logicalRoute = currentRoute;

        // Check if there's a localization code at the start of the path
        const pathParts = currentRoute.split('/').filter(Boolean);
        if (pathParts.length > 0) {
            // Check if first segment is a language code (2-5 characters, alphanumeric with hyphens/underscores)
            const firstSegment = pathParts[0];
            if (/^[a-zA-Z0-9_-]{2,5}$/.test(firstSegment)) {
                // This might be a language code, check if it's in the available locales
                const store = Alpine.store('locale');
                if (store && store.available && store.available.includes(firstSegment)) {
                    // Remove the language code from the path
                    logicalRoute = '/' + pathParts.slice(1).join('/');
                    if (logicalRoute === '/') logicalRoute = '/';
                }
            }
        }

        const normalizedPath = logicalRoute === '/' ? '' : logicalRoute.replace(/^\/|\/$/g, '');
        const segments = normalizedPath ? normalizedPath.split('/').filter(segment => segment) : [];

        route.current = logicalRoute;
        route.segments = segments;
        route.params = {};
    };

    // Listen for route changes
    window.addEventListener('manifest:route-change', updateRoute);
    window.addEventListener('popstate', updateRoute);

    // Align with navigation + locale stripping; initial reactive value can be wrong if magic ran before DOMContentLoaded.
    updateRoute();

    // Register $route magic property - return the route string directly
    Alpine.magic('route', () => route.current);
}

// Initialize when Alpine is ready and router is ready
document.addEventListener('alpine:init', () => {
    // Wait for router to be ready
    const waitForRouter = () => {
        if (window.ManifestRoutingNavigation && window.ManifestRouting) {
            try {
                initializeRouterMagic();
            } catch (error) {
                console.error('[Manifest Router Magic] Failed to initialize:', error);
            }
        } else {
            // Wait a bit more for router to initialize
            setTimeout(waitForRouter, 50);
        }
    };

    waitForRouter();
});

// Also try to initialize immediately if Alpine and router are already available
if (typeof Alpine !== 'undefined' && window.ManifestRoutingNavigation && window.ManifestRouting) {
    try {
        initializeRouterMagic();
    } catch (error) {
        console.error('[Manifest Router Magic] Failed to initialize immediately:', error);
    }
}

// Export magic property interface
window.ManifestRoutingMagic = {
    initialize: initializeRouterMagic
};


})();
