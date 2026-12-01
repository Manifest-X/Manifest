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