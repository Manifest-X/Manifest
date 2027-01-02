/* Auth callbacks */

// Handle authentication callbacks from URL parameters
// This module coordinates callback detection and delegates to method-specific handlers

function initializeCallbacks() {
    const config = window.ManifestAppwriteAuthConfig;
    if (!config) {
        return;
    }

    // Appwrite reports a refused OAuth sign-in as JSON in `error`; any other `error` param is the app's own
    function parseOAuthError(raw) {
        try {
            const error = JSON.parse(raw);
            return error && typeof error.type === 'string' && typeof error.message === 'string' ? error : null;
        } catch (e) {
            return null;
        }
    }

    // The attempt this page arrived with. One stored later belongs to a sign-in started on this page, still leaving
    const ATTEMPT_KEY = 'manifest:oauth:redirect';
    let arrivedAttempt = null;
    try { arrivedAttempt = sessionStorage.getItem(ATTEMPT_KEY); } catch (e) { /* storage blocked */ }

    // One use per attempt
    function endArrivedAttempt() {
        try {
            if (arrivedAttempt && sessionStorage.getItem(ATTEMPT_KEY) === arrivedAttempt) sessionStorage.removeItem(ATTEMPT_KEY);
        } catch (e) { /* storage blocked */ }
        arrivedAttempt = null;
    }

    // Check for callback in URL or sessionStorage
    function detectCallback() {
        const fullUrl = window.location.href;
        const urlParams = new URLSearchParams(window.location.search);

        // Eagerly clear any stale magic-link credentials left in sessionStorage
        // by an earlier (pre-fix) Manifest version. We no longer persist them,
        // and reading stale ones could resurrect a credential that should have
        // been forgotten.
        try { sessionStorage.removeItem('manifest:magic-link:callback'); } catch (e) {}

        // The url must carry the random id loginOAuth gave this tab. Anything else is an unvouched link,
        // including one opened while a sign-in is pending ('true' is what older versions stored)
        const attempt = arrivedAttempt;
        const returnedId = urlParams.get('authAttempt');
        const hasAttempt = /^[0-9a-f]{32}$/.test(attempt || '');
        // The failure url has its own id: a token found there was planted, and is ignored
        const isFailure = hasAttempt && returnedId === `${attempt}-failed`;
        const credential = name => (isFailure ? null : urlParams.get(name));
        const userId = credential('userId');
        const secret = credential('secret');
        const tokenId = credential('tokenId');
        const expire = credential('expire');
        const oauthError = isFailure ? parseOAuthError(urlParams.get('error')) : null;
        const isOAuthCallback = !!oauthError || (hasAttempt && returnedId === attempt && !!(userId && secret));

        // An abandoned OAuth attempt ends here
        if (!isOAuthCallback) {
            endArrivedAttempt();
            // Still a failure url when read again
            if (isFailure) arrivedAttempt = attempt;
        }

        // Check for team invitation (teamId and membershipId in URL)
        const teamId = urlParams.get('teamId');
        const membershipId = urlParams.get('membershipId');
        const isTeamInvite = !isOAuthCallback && !!(teamId && membershipId && userId && secret);

        const callbackInfo = {
            userId: userId,
            secret: secret,
            tokenId: tokenId,
            expire: expire,
            teamId: teamId,
            membershipId: membershipId,
            isOAuth: isOAuthCallback,
            oauthError: oauthError,
            isTeamInvite: isTeamInvite,
            hasCallback: !!userId && !!secret,
            hasExpired: !!expire && !userId && !secret
        };

        return callbackInfo;
    }

    // Clean up URL parameters. An OAuth return keeps the rest of the url the app chose
    function cleanupUrl(extraParams = [], isOAuth = false) {
        const url = new URL(window.location.href);
        const paramsToRemove = ['userId', 'secret', 'tokenId', 'expire', 'authAttempt', ...(isOAuth ? [] : ['project', 'teamId', 'membershipId']), ...extraParams];
        paramsToRemove.forEach(param => {
            while (url.searchParams.has(param)) {
                url.searchParams.delete(param);
            }
        });
        // Facebook adds #_=_
        if (!isOAuth || url.hash === '#_=_') url.hash = '';
        window.history.replaceState({}, '', url.toString());
    }

    // Resolves once the handlers that called waitUntil(promise) are done
    async function dispatchCallback(type, callbackInfo) {
        const pending = [];
        window.dispatchEvent(new CustomEvent(`manifest:auth:callback:${type}`, {
            detail: { ...callbackInfo, waitUntil: p => pending.push(p) }
        }));
        await Promise.allSettled(pending);
    }

    // Process callback - delegates to method-specific handlers
    async function processCallback(callbackInfo) {
        const store = Alpine.store('auth');
        if (!store || !store._appwrite) {
            return { handled: false };
        }

        const appwrite = store._appwrite;

        // Clean up URL immediately
        cleanupUrl(callbackInfo.oauthError ? ['error'] : [], callbackInfo.isOAuth);
        endArrivedAttempt();

        // Handle refused OAuth sign-in
        if (callbackInfo.oauthError) {
            window.dispatchEvent(new CustomEvent('manifest:auth:callback:oauth-refused', {
                detail: callbackInfo
            }));
            return { handled: true, type: 'oauth-refused' };
        }

        // Handle expired magic link
        if (callbackInfo.hasExpired) {
            // Dispatch event for magic link handler
            await dispatchCallback('expired', callbackInfo);
            return { handled: true, type: 'expired' };
        }

        // Handle valid callback (userId + secret)
        if (callbackInfo.hasCallback) {
            if (callbackInfo.isTeamInvite) {
                // Team invitation callback - dispatch event
                window.dispatchEvent(new CustomEvent('manifest:auth:callback:team', {
                    detail: callbackInfo
                }));
                return { handled: true, type: 'team' };
            } else if (callbackInfo.isOAuth) {
                // OAuth callback - dispatch event
                await dispatchCallback('oauth', callbackInfo);
                return { handled: true, type: 'oauth' };
            } else {
                // Magic link callback - dispatch event
                await dispatchCallback('magic', callbackInfo);
                return { handled: true, type: 'magic' };
            }
        }

        return { handled: false };
    }

    // Export callback detection and processing
    window.ManifestAppwriteAuthCallbacks = {
        detect: detectCallback,
        process: processCallback,
        cleanupUrl
    };
}

// Initialize when config is available
if (window.ManifestAppwriteAuthConfig) {
    initializeCallbacks();
} else {
    document.addEventListener('DOMContentLoaded', () => {
        if (window.ManifestAppwriteAuthConfig) {
            initializeCallbacks();
        }
    });
}