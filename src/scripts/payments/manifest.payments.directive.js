/* Manifest Payments — x-pay directive (click → initiate a ref) */
//
// Modifiers:
//   .portal             portal flow (ref defaults to "portal")
//   .overlay/.redirect  hint preferred modality (server decides)

const REDIRECT_HOLD_MS = 10000;

function initializePaymentsDirective() {
    if (typeof Alpine === 'undefined') return;
    if (window.__manifestPaymentsDirectiveInitialized) return;
    window.__manifestPaymentsDirectiveInitialized = true;

    Alpine.directive('pay', (el, { expression, modifiers }, { evaluateLater, cleanup }) => {
        const isPortal = modifiers.includes('portal');
        const modeHint = modifiers.includes('overlay') ? 'overlay'
            : modifiers.includes('redirect') ? 'redirect' : null;

        const hasExpr = expression && expression.trim().length > 0;
        const getRef = hasExpr ? evaluateLater(expression) : null;

        // Busy guard: ignore clicks and disable the element while in flight. After a
        // redirect it stays busy until the page is restored or the wait runs out.
        let held = null;
        let gone = false;
        let heldDisabled = null;
        const run = async (ref) => {
            if (el.getAttribute('aria-busy') === 'true') return;
            const payload = modeHint ? { mode: modeHint } : {};
            const api = window.ManifestPayments;
            if (!api) { console.warn('[x-pay] payments core not loaded'); return; }
            if (!isPortal && (ref === undefined || ref === null || ref === '')) {
                console.warn('[x-pay] no ref provided'); return;
            }
            el.setAttribute('aria-busy', 'true');
            const hadDisabled = held ? heldDisabled : 'disabled' in el ? el.disabled : null;
            if (held) held(true);
            if (hadDisabled === false) el.disabled = true;
            let disarm = null;
            const release = (keepBusy) => {
                if (disarm) { disarm(); disarm = null; }
                if (held === release) held = null;
                if (keepBusy === true) return;
                el.removeAttribute('aria-busy');
                if (hadDisabled === false) el.disabled = false;
            };
            let result = null;
            try {
                result = isPortal
                    ? await api.portal(typeof ref === 'string' && ref ? ref : 'portal', payload)
                    : await api.initiate(ref, payload);
            } catch (err) {
                try {
                    const toast = Alpine.evaluate(el, '$toast');
                    if (toast?.negative) toast.negative(err?.message || 'Payment could not be started');
                } catch (_) { /* toasts plugin not loaded */ }
            }
            if (gone || result?.status !== 'redirected') { release(); return; }
            const onShow = (e) => { if (e.persisted) release(); };
            const timer = setTimeout(() => release(), REDIRECT_HOLD_MS);
            window.addEventListener('pageshow', onShow);
            disarm = () => { clearTimeout(timer); window.removeEventListener('pageshow', onShow); };
            held = release;
            heldDisabled = hadDisabled;
        };

        const handler = (e) => {
            e.preventDefault();
            if (getRef) getRef((ref) => run(ref));
            else run('portal'); // bare x-pay.portal
        };

        el.addEventListener('click', handler);
        cleanup(() => { el.removeEventListener('click', handler); gone = true; if (held) held(); });
    });
}

document.addEventListener('alpine:init', () => {
    try { initializePaymentsDirective(); } catch (_) { /* graceful */ }
});

window.ManifestPaymentsDirective = { initialize: initializePaymentsDirective };
