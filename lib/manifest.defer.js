/* Manifest Defer */

(function () {


// Directives that render their own children — never stash under them
const OWNS_CHILDREN = new Set([
    'x-html', 'x-text', 'x-ignore', 'x-markdown', 'x-icon', 'x-svg', 'x-code', 'x-code-group',
    'x-chart', 'x-carousel', 'x-virtual', 'x-combobox', 'x-colorpicker', 'x-date', 'x-rich-text'
]);

// Kill switch: data-defer="off" on the loader script; prerender snapshots keep eager markup
const killed = !!document.querySelector('script[data-defer="off"]') || window.__manifestRender === true;

// Route deferral (spike, opt-in): data-defer-routes on the loader script or ManifestDeferConfig.routes
let routesScriptFlag = null;
function routesOn() {
    const cfg = window.ManifestDeferConfig;
    if (cfg && cfg.routes !== undefined) return cfg.routes === true;
    if (routesScriptFlag === null) routesScriptFlag = !!document.querySelector('script[data-defer-routes]');
    return routesScriptFlag;
}

// Suspension (soak, opt-in): data-defer-suspend on the loader script or ManifestDeferConfig.suspend
let suspendScriptFlag = null;
function suspendOn() {
    const cfg = window.ManifestDeferConfig;
    if (cfg && cfg.suspend !== undefined) return cfg.suspend === true;
    if (suspendScriptFlag === null) suspendScriptFlag = !!document.querySelector('script[data-defer-suspend]');
    return suspendScriptFlag;
}

const pending = new Set();
const suspended = new Set();     // rendered, closed containers whose subtree effects are paused
const holds = new WeakMap();     // el -> cooperative hold count (ManifestDefer.hold)
const routes = new Set();        // deferred route panes: render on activation only, never prewarmed
let ready = false;
let bootDrained = false;
let idleHandle = null;

// Urgent = mounted after boot, within a gesture window (a pane the user just opened), capped per gesture
const URGENT_WINDOW_MS = 1500;
const URGENT_CAP = 8;
const REVEAL_MAX = 64;           // reveals carried across restarted promotion passes
const PREWARM_CAP = (window.ManifestDeferConfig && window.ManifestDeferConfig.prewarmCap) || 48; // warm-but-unopened containers kept live
const IDLE_BUDGET_MS = 4;
const SLICE_MAX = 2;          // containers per idle slice: one big menu render is already a long task, so keep slices short
const warm = new Set();          // prewarmed, never opened by the user
let lastGestureAt = -Infinity;
let urgentWindowAt = -Infinity;
let urgentInWindow = 0;
let promoteTimer = null;
let lastPromoteAt = -Infinity;
let promoting = false;           // a gesture's promotion passes are running
let gestureX = 0, gestureY = 0;
const revealed = new Map();      // pending rec -> when it was mounted, made reachable or unhidden during promotion passes
let invokersDirty = true;
let idleIsTimer = false;
const now = () => (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();

function isUrgent() {
    if (!ready || !bootDrained || now() - lastGestureAt > URGENT_WINDOW_MS) return false;
    if (urgentWindowAt !== lastGestureAt) { urgentWindowAt = lastGestureAt; urgentInWindow = 0; }
    return urgentInWindow++ < URGENT_CAP;
}

// ---- Detection ----

const isPopoverOpen = (el) => { try { return el.matches(':popover-open'); } catch (_) { return false; } };

// x-defer modifiers + whether a child-owning directive sits on the element
function readAttrs(el) {
    const attrs = el.attributes;
    let opts = null, owns = false;
    for (let i = 0; i < attrs.length; i++) {
        const name = attrs[i].name;
        if (name.charCodeAt(0) !== 120) continue;
        if (name === 'x-defer' || name.startsWith('x-defer.')) {
            const mods = name.split('.').slice(1);
            opts = {
                lazy: mods.includes('lazy'),
                discard: mods.includes('discard'),
                off: mods.includes('off'),
                live: mods.includes('live'),
                priority: mods.includes('priority') ? (parseInt(attrs[i].value, 10) || 0) : Infinity
            };
        } else if (OWNS_CHILDREN.has(name) || OWNS_CHILDREN.has(name.split('.')[0])) {
            owns = true;
        }
    }
    return { opts, owns };
}

// First panel of a tab set is the initially selected one (tabs.js default)
function firstPanel(el) {
    const set = (el.getAttribute('x-tabpanel') || '').replace(/["\\]/g, '\\$&');
    const root = el.getRootNode();
    const scope = root && typeof root.querySelector === 'function' ? root : document;
    return scope.querySelector(`[x-tabpanel="${set}"]`);
}

// A route pane is closed when the router says it does not match the URL (or it is already hidden)
function routeInactive(el) {
    if (el.hasAttribute('hidden')) return true;
    const vis = window.ManifestRoutingVisibility;
    return !!(vis && typeof vis.isRouteActive === 'function' && !vis.isRouteActive(el));
}

// Closed-container rule, or the visibility rule for explicit x-defer
function ruleFor(el, explicit) {
    const isRoute = el.hasAttribute('x-route');
    if (isRoute && routesOn() && routeInactive(el)) return 'route';
    if (el.hasAttribute('popover')) return isPopoverOpen(el) ? null : 'popover';
    const tag = el.tagName;
    if (tag === 'DIALOG' || tag === 'DETAILS') return el.hasAttribute('open') ? null : 'toggle';
    if (el.hasAttribute('hidden') && !isRoute) return 'hidden';
    if (el.hasAttribute('x-tabpanel') && window.ensureTabsPluginInitialized) return firstPanel(el) === el ? null : 'panel';
    return explicit ? 'visible' : null;
}

function shown(el, computed) {
    if (el.hidden || el.style.display === 'none') return false;
    if (computed && el.isConnected) { try { return getComputedStyle(el).display !== 'none'; } catch (_) { } }
    return true;
}

// ---- Stash / render ----

// A details element's summary is its closed-state label: it stays out of the stash
const summaryOf = (el) => el.tagName === 'DETAILS' ? Array.from(el.children).find((c) => c.tagName === 'SUMMARY') || null : null;

function register(el, rule, opts) {
    const summary = summaryOf(el);
    const existing = el.lastElementChild;
    let tpl;
    // Adopt a stash serialized by an earlier session (one marked template, after any summary)
    if (existing && existing.tagName === 'TEMPLATE' && existing.hasAttribute('data-mnfst-defer') && el.children.length === (summary ? 2 : 1)) {
        tpl = existing;
    } else {
        tpl = document.createElement('template');
        tpl.setAttribute('data-mnfst-defer', '');
        Alpine.mutateDom(() => {
            for (const n of Array.from(el.childNodes)) if (n !== summary) tpl.content.appendChild(n);
            el.appendChild(tpl);
        });
    }
    const rec = el.__mnfstDefer = {
        el, tpl, rule, summary,
        lazy: !!(opts && opts.lazy),
        discard: !!(opts && opts.discard),
        live: !!(opts && opts.live),
        open: false,
        paused: false,
        priority: opts ? opts.priority : Infinity,
        urgent: isUrgent(),
        rendered: false,
        cleanup: []
    };
    wire(rec);
    invokersDirty = true;
    Alpine.onElRemoved?.(el, () => forget(rec));
    if (rule === 'route') routes.add(rec);
    else if (!rec.lazy) { addPending(rec); if (!el.closest('[x-route][hidden]')) track(rec); if (rec.urgent || warm.size < PREWARM_CAP) schedule(); }
    return rec;
}

// A copy that renders like the original: a baked x-if clone is adopted through expandos
// cloneNode drops, so the copy leaves it out and its x-if renders fresh.
function pristineCopy(fragment) {
    const copy = fragment.cloneNode(true);
    const copies = copy.querySelectorAll('template[x-if]');
    fragment.querySelectorAll('template[x-if]').forEach((t, i) => {
        if (t._x_currentIfEl && t._x_currentIfEl === t.nextElementSibling) copies[i].nextElementSibling?.remove();
    });
    return copy;
}

function render(rec, viaPrewarm) {
    if (!viaPrewarm) { rec.open = true; stopAhead(rec); }
    if (rec.rendered) {
        if (!viaPrewarm && warm.delete(rec)) {
            rec.pristine = null; // opened: never evicted
            schedule();
        }
        sync(rec, true);
        if (rec.held && !viaPrewarm) drainSoon(rec);
        return;
    }
    rec.rendered = true;
    pending.delete(rec);
    revealed.delete(rec);
    if (viaPrewarm) { warm.add(rec); rec.warmAt = now(); } else { warm.delete(rec); untrack(rec); }
    const { el, tpl } = rec;
    // A prewarm can be evicted, and eviction must restore unused markup: re-initializing
    // used nodes stacks listeners on any directive without cleanup and re-runs plugins that
    // rewrite their markup. So it keeps a copy, and the originals (with whatever adoption
    // set on them) still render.
    if (viaPrewarm && !rec.discard) rec.pristine = pristineCopy(tpl.content);
    const content = rec.discard ? pristineCopy(tpl.content) : tpl.content;
    const added = Array.from(content.children);
    Alpine.mutateDom(() => {
        tpl.remove();
        el.appendChild(content);
    });
    added.forEach((child) => Alpine.initTree(child));
    el.dispatchEvent(new CustomEvent('manifest:defer-render'));
    sync(rec);
}

function teardown(rec) {
    if (!rec.rendered) return;
    rec.rendered = false;
    endAhead(rec);
    unsuspend(rec);
    releaseHeld(rec);
    const { el, tpl } = rec;
    Alpine.mutateDom(() => {
        clear(rec);
        el.appendChild(tpl);
    });
}

// Destroy and remove the rendered children (a details summary stays)
function clear(rec) {
    for (const n of Array.from(rec.el.childNodes)) {
        if (n === rec.summary) continue;
        if (n.nodeType === 1) Alpine.destroyTree(n);
        n.remove();
    }
}

// Records hold the element and its anchor: a removed one must not pin its page.
function forget(rec) {
    rec.forgotten = true;
    rec.pristine = null;
    endAhead(rec);
    releaseHeld(rec);
    pending.delete(rec);
    routes.delete(rec);
    revealed.delete(rec);
    suspended.delete(rec);
    pool = null;
    untrack(rec);
    rec.invoker = null;
    if (warm.delete(rec)) schedule();
}

// A forgotten container initialized again (re-attached, or destroyed and re-walked).
// destroyTree also dropped its attribute watchers.
function revive(rec) {
    if (!rec.forgotten) return;
    rec.forgotten = false;
    invokersDirty = true;
    Alpine.onElRemoved?.(rec.el, () => forget(rec));
    if (rec.paused) suspended.add(rec);
    if (rec.rendered) return;
    rec.rearm?.();
    if (rec.rule === 'route') routes.add(rec);
    else if (!rec.lazy) { addPending(rec); track(rec); schedule(); }
}

// Evict a warm, still-closed, never-opened container back to its stash (not rendered since the last gesture,
// non-urgent, least reachable, oldest first)
function restash(rec) {
    if (!rec.rendered) return;
    rec.rendered = false;
    rec.near = undefined;
    rec.urgent = false;
    rec.evicted = true; // never promoted again, or it re-renders and evicts forever; renders on open or when a slot frees
    rec.evictedReachable = reachable(rec);
    endAhead(rec);
    unsuspend(rec);
    releaseHeld(rec);
    const { el, tpl } = rec;
    Alpine.mutateDom(() => {
        clear(rec);
        if (rec.pristine) { tpl.content.appendChild(rec.pristine); rec.pristine = null; }
        el.appendChild(tpl);
    });
    warm.delete(rec);
    addPending(rec);
}

function evict() {
    if (warm.size <= PREWARM_CAP) return;
    for (const rec of warm) rec.near = undefined;
    while (warm.size > PREWARM_CAP) {
        let victim = null, score = -1;
        for (const rec of warm) {
            if (!rec.el.isConnected) { warm.delete(rec); untrack(rec); continue; }
            if (rec.rule === 'popover' && isPopoverOpen(rec.el)) continue;
            const sc = (rec.warmAt >= lastGestureAt ? 0 : 8) + (rec.urgent ? 0 : 4) + (reachable(rec) ? 0 : 2) + (isNear(rec) ? 0 : 1);
            if (sc > score) { victim = rec; score = sc; }
        }
        if (!victim) return;
        restash(victim);
    }
}

// ---- Open signals ----

function wire(rec) {
    const { el, rule } = rec;
    const onState = (open) => { if (open) render(rec); else if (rec.discard) teardown(rec); else close(rec); };
    const listen = (type, fn) => {
        el.addEventListener(type, fn);
        rec.cleanup.push(() => el.removeEventListener(type, fn));
    };
    const observe = (attrs, fn) => {
        const mo = new MutationObserver(fn);
        mo.observe(el, { attributes: true, attributeFilter: attrs });
        rec.cleanup.push(() => mo.disconnect());
    };

    if (rule === 'popover') {
        // Render before the popover paints so positioning sees real content
        listen('beforetoggle', (e) => { if (e.newState === 'open') render(rec); else if (!rec.discard) close(rec); });
        if (rec.discard) listen('toggle', (e) => { if (e.newState === 'closed') teardown(rec); });
        else if (suspendOn()) listen('toggle', () => { if (!isPopoverOpen(el)) close(rec); else if (rec.rendered) render(rec); });
    } else if (rule === 'toggle') {
        listen('beforetoggle', (e) => { if (e.newState === 'open') render(rec); else if (!rec.discard) close(rec); });
        listen('toggle', () => onState(el.hasAttribute('open')));
        observe(['open'], () => onState(el.hasAttribute('open')));
    } else if (rule === 'hidden') {
        const arm = () => Alpine.onAttributeRemoved(el, 'hidden', () => {
            if (el.hasAttribute('hidden')) { arm(); return; }
            render(rec);
            if (rec.discard) arm();
        });
        rec.rearm = arm;
        arm();
        if (rec.discard) observe(['hidden'], () => { if (el.hasAttribute('hidden')) teardown(rec); });
        else if (suspendOn()) observe(['hidden'], () => { if (el.hasAttribute('hidden')) close(rec); else if (rec.rendered) render(rec); });
    } else if (rule === 'route') {
        // Router fires manifest:route-activate before it unhides the pane; hidden removal is the fallback
        listen('manifest:route-activate', () => render(rec));
        const arm = () => Alpine.onAttributeRemoved(el, 'hidden', () => {
            if (!el.hasAttribute('hidden')) render(rec);
            if (!rec.rendered || rec.discard) arm();
        });
        rec.rearm = arm;
        arm();
        if (rec.discard) observe(['hidden'], () => { if (el.hasAttribute('hidden')) teardown(rec); });
    } else if (rule === 'panel') {
        observe(['style', 'x-show', 'x-tabpanel'], () => onState(shown(el, false)));
    } else if (rule === 'visible') {
        observe(['style', 'hidden', 'class'], () => onState(shown(el, true)));
        queueMicrotask(() => { if (!rec.rendered && shown(el, true)) render(rec); });
    }
}

// ---- Suspension: closed containers pause their subtree's element-bound effects ----

function close(rec) {
    rec.open = false;
    stopAhead(rec);
    if (aheadArmed && wantsPause(rec) && aheadHot(rec)) { rec.ahead = true; idleAhead(rec); }
    sync(rec);
}

// Routes suspend in P8.4, not here
function wantsPause(rec) {
    return rec.rendered && !rec.open && !rec.live && !rec.ahead && rec.rule !== 'route' && !(holds.get(rec.el) > 0) && suspendOn();
}

// Pause now; resume always in a microtask (a resume inside an Alpine flush loses its update)
function sync(rec, paint) {
    if (!rec.paused && !suspendOn()) return;
    if (wantsPause(rec)) { if (!rec.paused) suspend(rec); return; }
    if (!(rec.paused || rootPaused(rec.el))) return;
    if (paint) rec.paintFirst = true;
    if (rec.resumeQueued) return;
    rec.resumeQueued = true;
    queueMicrotask(() => {
        rec.resumeQueued = false;
        const first = rec.paintFirst;
        rec.paintFirst = false;
        if (wantsPause(rec)) return;
        if (first) paintWindow(rec);
        if (rec.paused) resume(rec); else eachEffect(rec.el, resumeFx);
    });
}

// An open container's own bindings, paused by a suspended ancestor's sweep
function rootPaused(el) {
    if (!el._x_effects) return false;
    for (const r of el._x_effects) if (r && r.effect && r.effect.flags & 64) return true;
    return false;
}

// Elements under start (start included), DOM children only; visit returning false prunes
function walk(start, visit) {
    const stack = [start];
    while (stack.length) {
        const e = stack.pop();
        if (visit(e) === false) continue;
        for (let c = e.firstElementChild; c; c = c.nextElementSibling) stack.push(c);
    }
}

// Fail open: an engine without pause/resume leaves effects live
function eachEffect(e, fn) {
    if (!e._x_effects) return;
    for (const r of e._x_effects) {
        const fx = r && r.effect;
        if (fx && typeof fx.pause === 'function' && typeof fx.resume === 'function') fn(fx);
    }
}
const pauseFx = (fx) => fx.pause();
const resumeFx = (fx) => { if (fx.flags === undefined || fx.flags & 1) fx.resume(); }; // a stopped effect would run untracked

// An open nested container (rendered, not paused) keeps its whole subtree live
const openNested = (e, rec) => { const n = e.__mnfstDefer; return !!n && n !== rec && n.rendered && !n.paused; };
// A popover or dialog the module doesn't manage can open on its own: never paused by a container around it
const unmanaged = (e) => !e.__mnfstDefer && (e.tagName === 'DIALOG' || e.hasAttribute('popover'));

function pauseFrom(rec, start) {
    walk(start, (e) => {
        if (e === rec.el) return true;
        if (e === rec.summary || e.__mnfstDeferLive || openNested(e, rec) || unmanaged(e)) return false;
        eachEffect(e, pauseFx);
    });
}

function suspend(rec) {
    if (!aheadArmed) armAhead();
    rec.paused = true;
    suspended.add(rec);
    pauseFrom(rec, rec.el);
    if (scopeOf(rec.el)) eachEffect(rec.el, pauseFx); // its home is closed too
}

// Live DOM only, never a cached runner list; a nested container still suspended keeps its subtree paused
function resume(rec) {
    unsuspend(rec);
    walk(rec.el, (e) => {
        if (e === rec.el) { eachEffect(e, resumeFx); return true; }
        if (e === rec.summary || e.__mnfstDeferLive) return false;
        eachEffect(e, resumeFx);
        const n = e.__mnfstDefer;
        if (n && n !== rec && n.paused) {
            if (n.summary) walk(n.summary, (x) => { eachEffect(x, resumeFx); });
            return false;
        }
    });
}

function unsuspend(rec) {
    rec.paused = false;
    suspended.delete(rec);
}

// Nearest suspended container above el in the DOM (a teleported clone's target side, never its home);
// stops at an open container, an unmanaged popover/dialog, a .live subtree, or a summary's own container
function scopeOf(el) {
    const own = el.__mnfstDefer;
    if ((own && own.rendered && !own.paused) || unmanaged(el)) return null;
    for (let child = el, p = el.parentElement; p; child = p, p = p.parentElement) {
        if (p.__mnfstDeferLive || unmanaged(p)) return null;
        const rec = p.__mnfstDefer;
        if (!rec) continue;
        if (rec.rendered && !rec.paused) return null;
        if (rec.paused && child !== rec.summary) return rec;
    }
    return null;
}

// Late inits under a suspended container re-pause once their initTree has finished (top-most nodes only)
let late = null;
function noteLate(el) {
    if (!scopeOf(el)) return;
    if (!late) { late = []; queueMicrotask(flushLate); }
    late.push(el);
}
function flushLate() {
    const batch = late;
    late = null;
    const seen = new Set(batch);
    for (const el of batch) {
        let p = el.parentElement;
        while (p && !seen.has(p)) p = p.parentElement;
        if (p) continue;
        const rec = scopeOf(el);
        if (rec) pauseFrom(rec, el);
    }
}

// ---- Chunked first paint: a resume at open or press inits its first rows; the rest init after the open paints ----

const FIRST_ROWS = 40;
const ROW_SLICE_MS = 5;
const painting = new Set();      // recs whose resume flush is running (until the next task)
const holding = new Set();       // recs with held rows

function paintWindow(rec) {
    rec.painted = 0;
    painting.add(rec);
    setTimeout(() => painting.delete(rec), 0);
}

// A top-level x-for row created by a resume flush, past the first FIRST_ROWS
function rowToHold(el) {
    if (!el._x_refreshXForScope || el.__mnfstRow) return null;
    for (const rec of painting) {
        if (!rec.el.contains(el)) continue;
        for (let p = el.parentElement; p && p !== rec.el; p = p.parentElement) if (p._x_refreshXForScope) return null;
        return ++rec.painted > FIRST_ROWS ? rec : null;
    }
    return null;
}

// Uninitialized and hidden; its x-for still refreshes its scope or removes it
function holdRow(el, rec) {
    const st = el.style;
    el.__mnfstRow = { display: st.getPropertyValue('display'), priority: st.getPropertyPriority('display'), bare: !el.hasAttribute('style') };
    el._x_ignore = true;
    st.setProperty('display', 'none', 'important');
    (rec.held || (rec.held = [])).push(el);
    if (!holding.size) document.addEventListener('keydown', paintOpenRows, true);
    holding.add(rec);
    if (rec.open) drainSoon(rec);
}

function unholdRow(el) {
    const saved = el.__mnfstRow;
    if (!saved) return false;
    el.__mnfstRow = null;
    delete el._x_ignore;
    Alpine.mutateDom(() => {
        if (saved.bare) el.removeAttribute('style');
        else if (saved.display) el.style.setProperty('display', saved.display, saved.priority);
        else el.style.removeProperty('display');
    });
    return true;
}

function paintRow(el) {
    if (unholdRow(el) && el.isConnected) Alpine.initTree(el);
}

// After the open's first frame, while open
function drainSoon(rec) {
    if (rec.draining) return;
    rec.draining = true;
    let started = false;
    const start = () => { if (!started) { started = true; drainRows(rec); } };
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(() => setTimeout(start, 0));
    setTimeout(start, 100); // rAF stalls in background tabs
}

function drainRows(rec) {
    const held = rec.held;
    if (!held || !rec.open || rec.forgotten) { rec.draining = false; return; }
    painting.delete(rec);
    const t = now();
    while (held.length && now() - t < ROW_SLICE_MS) paintRow(held.shift());
    if (held.length) setTimeout(() => drainRows(rec), 0);
    else { rec.draining = false; dropHeld(rec); }
}

// A key press paints them all first, so arrow keys reach every row
function paintOpenRows() {
    for (const rec of Array.from(holding)) {
        if (!rec.open) continue;
        painting.delete(rec);
        while (rec.held && rec.held.length) paintRow(rec.held.shift());
        dropHeld(rec);
    }
}

// Back to plain markup: a later init of the tree inits them
function releaseHeld(rec) {
    if (rec.held) rec.held.forEach(unholdRow);
    dropHeld(rec);
}

function dropHeld(rec) {
    rec.held = null;
    holding.delete(rec);
    if (!holding.size) document.removeEventListener('keydown', paintOpenRows, true);
}

// ---- Resume ahead: a suspended container resumes on its trigger's hover/focus/pointerdown, so the open has nothing to flush ----

const AHEAD_INTENT_MS = 50;      // a pointer passing over a trigger doesn't resume it
const AHEAD_IDLE_MS = 1500;      // re-suspend once every trigger has been left this long without an open
const HOVER = 1, FOCUS = 2;
let aheadArmed = false;

// Containers a trigger opens: popovertarget, commandfor, aria-controls (ids), or a summary's details
function aheadRecs(t) {
    const inv = t && t.nodeType === 1 ? t.closest('[popovertarget], [commandfor], [aria-controls], summary') : null;
    if (!inv) return null;
    const recs = targets(inv);
    return recs.length ? { inv, recs } : null;
}

function targets(inv) {
    const recs = [];
    const add = (el) => { const rec = el && el.__mnfstDefer; if (rec && !recs.includes(rec)) recs.push(rec); };
    if (inv.tagName === 'SUMMARY') {
        const rec = inv.parentElement && inv.parentElement.__mnfstDefer;
        if (rec && rec.summary === inv) recs.push(rec);
    } else {
        add(inv.popoverTargetElement);
        add(inv.commandForElement);
        for (const name of ['popovertarget', 'commandfor', 'aria-controls']) {
            for (const id of (inv.getAttribute(name) || '').split(/\s+/)) if (id) add(document.getElementById(id));
        }
    }
    return recs;
}

function armAhead() {
    aheadArmed = true;
    const on = (type, fn) => document.addEventListener(type, fn, { capture: true, passive: true });
    const each = (e, fn) => { const h = aheadRecs(e.target); if (h) for (const rec of h.recs) fn(rec, h.inv); };
    // Click focus is not keyboard focus; mouse focus lands in the pointerdown's task, touch focus before the click
    let pressed = null;
    const isPressed = (inv) => !!pressed && pressed.deref() === inv;
    const leave = (bit) => (e) => each(e, (rec, inv) => {
        if (e.relatedTarget && inv.contains(e.relatedTarget)) return;
        if (bit === FOCUS && isPressed(inv)) pressed = null;
        leaveAhead(rec, inv, bit);
    });
    on('pointerover', (e) => each(e, (rec, inv) => enterAhead(rec, inv, HOVER, AHEAD_INTENT_MS)));
    on('focusin', (e) => each(e, (rec, inv) => { if (!isPressed(inv)) enterAhead(rec, inv, FOCUS, 0); }));
    on('pointerdown', (e) => {
        const h = aheadRecs(e.target);
        pressed = h ? new WeakRef(h.inv) : null;
        if (!h) return;
        for (const rec of h.recs) enterAhead(rec, h.inv, HOVER, 0, true);
        if (e.pointerType !== 'touch') { const p = pressed; setTimeout(() => { if (pressed === p) pressed = null; }); }
    });
    on('click', () => { pressed = null; });
    on('pointercancel', () => { pressed = null; });
    on('pointerout', leave(HOVER));
    on('focusout', leave(FOCUS));
}

// Per-trigger hover/focus bits are kept while open too, so a close under the pointer or focus stays ahead
function enterAhead(rec, inv, bit, delay, paint) {
    if (rec.forgotten || !rec.rendered) return;
    const on = rec.aheadOn || (rec.aheadOn = new Map());
    on.set(inv, (on.get(inv) || 0) | bit);
    if (rec.open || rec.ahead || !rec.paused) return;
    if (delay && rec.aheadTimer) return;
    clearTimeout(rec.aheadTimer);
    rec.aheadTimer = null;
    if (delay) rec.aheadTimer = setTimeout(() => { rec.aheadTimer = null; startAhead(rec); }, delay);
    else startAhead(rec, paint);
}

function startAhead(rec, paint) {
    if (rec.forgotten || !rec.rendered || rec.open || !rec.paused) return;
    rec.ahead = true;
    sync(rec, paint);
    idleAhead(rec);
}

function leaveAhead(rec, inv, bit) {
    const on = rec.aheadOn;
    if (!on || !on.has(inv)) return;
    const left = on.get(inv) & ~bit;
    if (left) on.set(inv, left); else on.delete(inv);
    if (aheadHot(rec)) return;
    if (!rec.ahead) { clearTimeout(rec.aheadTimer); rec.aheadTimer = null; return; }
    idleAhead(rec);
}

// Any trigger still under the pointer or focused; removed or re-pointed triggers are dropped
function aheadHot(rec) {
    const on = rec.aheadOn;
    if (!on) return false;
    for (const inv of on.keys()) if (!inv.isConnected || !targets(inv).includes(rec)) on.delete(inv);
    return on.size > 0;
}

function idleAhead(rec) {
    clearTimeout(rec.aheadTimer);
    rec.aheadTimer = setTimeout(() => {
        rec.aheadTimer = null;
        if (!rec.ahead) return;
        if (aheadHot(rec)) { idleAhead(rec); return; }
        rec.ahead = false;
        rec.aheadOn = null;
        sync(rec);
    }, AHEAD_IDLE_MS);
}

function stopAhead(rec) {
    if (rec.aheadTimer) { clearTimeout(rec.aheadTimer); rec.aheadTimer = null; }
    rec.ahead = false;
}

function endAhead(rec) {
    stopAhead(rec);
    rec.aheadOn = null;
}

function hold(el) {
    if (!el) return;
    holds.set(el, (holds.get(el) || 0) + 1);
    if (el.__mnfstDefer) sync(el.__mnfstDefer);
}
function unhold(el) {
    if (!el || !holds.has(el)) return;
    const n = holds.get(el) - 1;
    if (n > 0) holds.set(el, n); else holds.delete(el);
    if (el.__mnfstDefer) sync(el.__mnfstDefer);
}
function isSuspended(el) {
    if (!el || !suspended.size) return false;
    if (el.__mnfstDefer && el.__mnfstDefer.paused) return true;
    return !el.__mnfstDeferLive && !!scopeOf(el);
}

// ---- Idle prewarm (after manifest:ready; urgent first, then priority asc, then document order) ----

// Genuine idle only: no timeout, so a never-idle page never prewarms (its stashed containers cost nothing)
const idle = (fn) => {
    idleIsTimer = !window.requestIdleCallback;
    return idleIsTimer
        ? setTimeout(() => fn({ didTimeout: false, timeRemaining: () => IDLE_BUDGET_MS + 1 }), 200)
        : window.requestIdleCallback(fn);
};
function cancelIdle() {
    if (idleHandle === null) return;
    if (idleIsTimer) clearTimeout(idleHandle); else if (window.cancelIdleCallback) window.cancelIdleCallback(idleHandle);
    idleHandle = null;
}

// A gesture that revealed a pane (tab switch, panel open) makes its containers urgent. Only containers that came
// on screen after the gesture qualify: ones already showing or merely scrolled in stay in plain prewarm order.
function promoteNearViewport(first) {
    if (!ready || !bootDrained) return;
    if (first && invokersDirty) refreshInvokers();
    if (!revealed.size) return;
    // The fresh on-screen containers nearest the gesture point (a revealed pane sits under the click)
    const candidates = [];
    const stale = now() - URGENT_WINDOW_MS;
    for (const [rec, at] of revealed) {
        if (at < stale || rec.urgent || rec.evicted || !pending.has(rec) || !rec.el.isConnected) { revealed.delete(rec); continue; }
        if (!reachable(rec)) continue;
        const r = nearRect(rec);
        if (!r) continue;
        const dx = Math.max(r.left - gestureX, 0, gestureX - r.right);
        const dy = Math.max(r.top - gestureY, 0, gestureY - r.bottom);
        candidates.push([dx * dx + dy * dy, rec]);
    }
    if (!candidates.length) return;
    candidates.sort((a, b) => (a[1].priority === b[1].priority ? 0 : a[1].priority < b[1].priority ? -1 : 1) || (a[0] - b[0])); // authored priority first, then nearest
    let n = 0;
    for (const [, rec] of candidates) { if (n++ >= URGENT_CAP) break; rec.urgent = true; revealed.delete(rec); }
    cancelIdle();
    schedule();
}
function onGesture(e) {
    lastGestureAt = now();
    bumpReach();
    if (e && typeof e.clientX === 'number' && (e.clientX || e.clientY)) { gestureX = e.clientX; gestureY = e.clientY; }
    if (now() - lastPromoteAt < 300) return;
    clearTimeout(promoteTimer);
    lastPromoteAt = now();
    promoting = true;
    const last = () => { promoteNearViewport(); promoting = false; revealed.clear(); };
    // Three passes: a revealed pane lays out and mounts its menus over the next few hundred ms
    promoteTimer = setTimeout(() => { promoteNearViewport(true); promoteTimer = setTimeout(() => { promoteNearViewport(); promoteTimer = setTimeout(last, 400); }, 150); }, 50);
}
// A reveal or navigation gives back one promotion to a container evicted while reachable;
// one evicted because its route was left stays stashed until opened
function unevict(rec) {
    if (rec.evicted && rec.evictedReachable && !rec.unevicted) { rec.evicted = false; rec.unevicted = true; }
}
function markRevealed(rec) {
    if (!promoting || rec.evicted || rec.urgent || !pending.has(rec) || revealed.size >= REVEAL_MAX) return;
    revealed.set(rec, now());
}

// Only containers the user can reach: not under a hidden route (cached until the next gesture or route change)
let reachEpoch = 0;
let pool = null, poolEpoch = -1;   // reachable subset of pending, rebuilt once per epoch
const bumpReach = () => { reachEpoch++; };
function reachablePending() {
    if (pool && poolEpoch === reachEpoch && pool.length < pending.size * 2 + 64) return pool;
    poolEpoch = reachEpoch;
    pool = [];
    for (const set of [warm, routes]) for (const rec of set) if (!rec.el.isConnected) { set.delete(rec); untrack(rec); }
    for (const rec of pending) {
        if (!rec.el.isConnected) { pending.delete(rec); untrack(rec); continue; }
        if (reachable(rec)) { track(rec); pool.push(rec); } else untrack(rec);
    }
    return pool;
}
function addPending(rec) {
    pending.add(rec);
    if (pool && poolEpoch === reachEpoch && reachable(rec)) { track(rec); pool.push(rec); }
}
function reachable(rec) {
    if (rec.reachAt !== reachEpoch) { rec.reachAt = reachEpoch; rec.reach = !rec.el.closest('[x-route][hidden]'); }
    return rec.reach;
}

// ---- Geometry: IntersectionObserver keeps near/box per record; sync reads only until it reports ----

let io = null;
const anchors = new Map();       // anchor el -> { recs, box, near, seen }
const MAX_DEPTH = 6;

function ioReady() {
    if (io === null) io = typeof IntersectionObserver === 'function' ? new IntersectionObserver(onIntersect) : false;
    return io;
}

// A boxless start (invoker or parent inside a hidden pane) anchors to the nearest boxed ancestor and stays
// watched: when it gets a box, the pane was shown, so the record re-anchors there and counts as revealed.
function applyAnchor(rec, a) {
    if (!a.box && rec.depth + 1 < MAX_DEPTH && rec.anchor.parentElement) {
        const start = rec.depth === 0 ? rec.anchor : rec.start;
        anchorTo(rec, rec.anchor.parentElement, rec.depth + 1);
        if (start && !rec.start && rec.anchor !== start) { rec.start = start; entry(start).watch.add(rec); }
        return;
    }
    const was = rec.ioNear;
    rec.box = a.box;
    rec.ioNear = a.near;
    if (a.near && was === undefined && rec.depth === 0) markRevealed(rec); // first report since (re)anchoring; not a scroll-in
}

function onIntersect(entries) {
    for (const e of entries) {
        const a = anchors.get(e.target);
        if (!a) continue;
        const r = e.boundingClientRect;
        a.seen = true;
        a.box = (r.width || r.height) ? r : null;
        a.near = !!a.box && e.isIntersecting;
        for (const rec of Array.from(a.recs)) applyAnchor(rec, a);
        if (a.box) for (const rec of Array.from(a.watch)) { a.watch.delete(rec); rec.start = null; unevict(rec); anchorTo(rec, e.target, 0); }
    }
}

function entry(el) {
    let a = anchors.get(el);
    if (!a) { anchors.set(el, a = { recs: new Set(), watch: new Set(), box: undefined, near: false, seen: false }); io.observe(el); }
    return a;
}
function release(el, a) {
    if (!a.recs.size && !a.watch.size) { anchors.delete(el); io.unobserve(el); }
}

function anchorTo(rec, el, depth, near) {
    untrack(rec);
    rec.anchor = el; rec.depth = depth; rec.box = undefined; rec.ioNear = near;
    const a = entry(el);
    a.recs.add(rec);
    if (a.seen) applyAnchor(rec, a);
}

function untrack(rec) {
    const start = rec.start;
    if (start) {
        rec.start = null;
        const w = anchors.get(start);
        if (w) { w.watch.delete(rec); release(start, w); }
    }
    const el = rec.anchor;
    if (!el) return;
    rec.anchor = null; rec.box = undefined; rec.ioNear = undefined;
    const a = anchors.get(el);
    if (!a) return;
    a.recs.delete(rec);
    release(el, a);
}

// Judge by the invoker (popovertarget / aria-controls), else the nearest ancestor with a box
function invokerFor(rec, map) {
    const el = rec.el;
    if (!el.id) return null;
    if (map) return map.get(el.id) || null;
    if (!window.CSS || !CSS.escape) return null;
    const id = CSS.escape(el.id);
    return document.querySelector(`[popovertarget="${id}"], [aria-controls="${id}"]`);
}

function track(rec) {
    if (rec.anchor || !ioReady() || !rec.el.isConnected) return;
    if (rec.invoker === undefined) rec.invoker = invokerFor(rec);
    const start = (rec.invoker && rec.invoker.isConnected) ? rec.invoker : rec.el.parentElement;
    if (start) anchorTo(rec, start, 0);
}

// Late invokers / late-bound ids: once per gesture, re-anchor tracked records that had none
function refreshInvokers() {
    if (!io) return;
    const orphans = [];
    for (const rec of reachablePending()) if (!rec.invoker && rec.anchor && rec.el.id && pending.has(rec)) orphans.push(rec);
    invokersDirty = false;
    if (!orphans.length) return;
    let map = null;
    if (orphans.length > 8) {
        map = new Map();
        for (const inv of document.querySelectorAll('[popovertarget], [aria-controls]')) {
            const id = inv.getAttribute('popovertarget') || inv.getAttribute('aria-controls');
            if (id && !map.has(id)) map.set(id, inv);
        }
    }
    for (const rec of orphans) {
        const inv = invokerFor(rec, map);
        if (inv) { rec.invoker = inv; anchorTo(rec, inv, 0, !!rec.ioNear); } // a re-anchor keeps its near state: never a reveal
    }
}

// Rect of the invoker or the nearest boxed ancestor (null when nothing has a box)
function anchorRect(rec) {
    const el = rec.el;
    if (rec.invoker === undefined || (rec.invoker === null && !io)) rec.invoker = invokerFor(rec);
    let p = (rec.invoker && rec.invoker.isConnected) ? rec.invoker : el.parentElement;
    for (let depth = 0; p && depth < MAX_DEPTH; p = p.parentElement, depth++) {
        const r = p.getBoundingClientRect();
        if (r.width || r.height) return r;
    }
    return null;
}
const inViewport = (r) => !!r && r.bottom > 0 && r.top < window.innerHeight && r.right > 0 && r.left < window.innerWidth;

// On-screen rect for ranking, or null when off-screen / boxless
function nearRect(rec) {
    if (rec.box !== undefined) return rec.ioNear ? rec.box : null;
    if (rec.anchor) return null; // IO reports within a frame; a read here forces layout per record
    const r = anchorRect(rec);
    rec.near = inViewport(r);
    return rec.near ? r : null;
}
function isNear(rec) {
    if (rec.box !== undefined) return !!rec.ioNear;
    if (rec.anchor) return false;
    if (rec.near === undefined) rec.near = inViewport(anchorRect(rec));
    return rec.near;
}
function rank(rec) {
    return (rec.urgent ? 0 : 4) + (isNear(rec) ? 0 : 2);
}
function next() {
    let best = null, bestRank = 0;
    for (const rec of reachablePending()) {
        if (!pending.has(rec)) continue;
        if (!rec.el.isConnected) { pending.delete(rec); untrack(rec); continue; }
        const r = rank(rec);
        // Ties keep registration order: document order for the initial walk, mount order after
        if (!best || r < bestRank || (r === bestRank && rec.priority < best.priority)) {
            best = rec; bestRank = r;
        }
    }
    return best;
}

// Inside a gesture's urgent window only urgent containers render
const quiet = () => bootDrained && now() - lastGestureAt < URGENT_WINDOW_MS;
let quietTimer = null;

function schedule() {
    if (pending.size === 0) { if (ready) bootDrained = true; return; }
    if (idleHandle !== null || !ready) return;
    const head = next();
    if (!head) { if (ready) bootDrained = true; return; }
    if (!head.urgent && warm.size >= PREWARM_CAP) return;       // paused at the cap; resumes when a warm one opens or evicts
    if (!head.urgent && quiet()) {                              // slots freed by a gesture go to its own containers
        if (!quietTimer) quietTimer = setTimeout(() => { quietTimer = null; schedule(); }, URGENT_WINDOW_MS - (now() - lastGestureAt) + 1);
        return;
    }
    idleHandle = idle((deadline) => {
        idleHandle = null;
        // Render while the browser reports idle time; the first container of a slice always gets its turn
        let n = 0;
        while (n < SLICE_MAX && (n === 0 || (deadline && deadline.timeRemaining() > IDLE_BUDGET_MS))) {
            if (deadline && deadline.didTimeout) break;
            const rec = next();
            if (!rec) break;
            if (!rec.urgent && (warm.size >= PREWARM_CAP || quiet())) break;   // cap = max warm; only urgent renders may exceed it
            if (!io) for (const other of pending) other.near = undefined;
            render(rec, true);
            n++;
        }
        evict();
        schedule();
    });
}

function markReady() {
    if (ready) return;
    ready = true;
    schedule();
    // lazy components may keep the boot queue busy; only gates gesture promotion, so not page work
    const drained = () => { bootDrained = true; };
    setTimeout(window.ManifestPending?.background?.(drained) ?? drained, 5000);
}

function armReady() {
    if (window.__manifestReady) { markReady(); return; }
    window.addEventListener('manifest:ready', markReady, { once: true });
    // No loader → no coordinator; settle on window load instead
    if (!window.__manifestLoaderStarted) {
        if (document.readyState === 'complete') setTimeout(markReady, 0);
        else window.addEventListener('load', markReady, { once: true });
    }
}

// ---- Interceptor + cooperative API ----

function defer(el) {
    if (killed || !window.Alpine || !el || el.nodeType !== 1) return null;
    if (el.__mnfstDefer) return el.__mnfstDefer;
    const { opts, owns } = readAttrs(el);
    if (opts && opts.live) el.__mnfstDeferLive = true;
    if (owns || (opts && opts.off)) return null;
    const rule = ruleFor(el, !!opts);
    if (!rule || el.children.length <= (summaryOf(el) ? 1 : 0)) return null;
    return register(el, rule, opts);
}

function intercept(el, skip) {
    if (painting.size) { const rec = rowToHold(el); if (rec) { holdRow(el, rec); return; } }
    if (suspended.size) noteLate(el);
    if (el.__mnfstDefer) { revive(el.__mnfstDefer); return; }
    const rec = defer(el);
    if (rec && !rec.summary) skip(); // a kept summary initializes with the walk
}

function initializeDeferPlugin() {
    Alpine.directive('defer', () => { });
    if (!killed) Alpine.interceptInit(Alpine.skipDuringClone(intercept));
    ['pointerdown', 'keydown'].forEach((type) => document.addEventListener(type, onGesture, { capture: true, passive: true }));
    ['manifest:route-change', 'manifest:components-processed'].forEach((type) => window.addEventListener(type, () => { bumpReach(); invokersDirty = true; }));
    window.addEventListener('manifest:route-change', () => { for (const rec of pending) unevict(rec); });
    armReady();
}

window.ManifestDefer = {
    enabled: !killed,
    defer,
    render: (el) => { if (el && el.__mnfstDefer) render(el.__mnfstDefer); },
    isPending: (el) => !!(el && el.__mnfstDefer && !el.__mnfstDefer.rendered),
    hold,
    release: unhold,
    isSuspended,
    stats: () => ({
        pending: pending.size, warm: warm.size, suspended: suspended.size, held: Array.from(holding).reduce((n, r) => n + (r.held ? r.held.length : 0), 0), suspend: suspendOn(), cap: PREWARM_CAP, ready, bootDrained, armed: idleHandle !== null, observed: anchors.size,
        head: (() => { const h = next(); return h ? (h.el.id || h.el.tagName) : null; })(),
        routes: { enabled: routesOn(), stashed: Array.from(routes).filter((r) => !r.rendered).length, rendered: Array.from(routes).filter((r) => r.rendered).length }
    })
};
if (window.Manifest && typeof window.Manifest === 'object') window.Manifest.defer = defer;

// ---- Plugin init boilerplate ----

let deferPluginInitialized = false;

function ensureDeferPluginInitialized() {
    if (deferPluginInitialized) return;
    if (!window.Alpine || typeof window.Alpine.interceptInit !== 'function') return;
    deferPluginInitialized = true;
    initializeDeferPlugin();
}

window.ensureDeferPluginInitialized = ensureDeferPluginInitialized;

if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', ensureDeferPluginInitialized);
}
document.addEventListener('alpine:init', ensureDeferPluginInitialized);

if (window.Alpine && typeof window.Alpine.interceptInit === 'function') {
    ensureDeferPluginInitialized();
} else {
    const checkAlpine = setInterval(() => {
        if (window.Alpine && typeof window.Alpine.interceptInit === 'function') {
            clearInterval(checkAlpine);
            ensureDeferPluginInitialized();
        }
    }, 10);
    const giveUp = () => clearInterval(checkAlpine);
    setTimeout(window.ManifestPending?.background?.(giveUp) ?? giveUp, 5000);
}

})();
