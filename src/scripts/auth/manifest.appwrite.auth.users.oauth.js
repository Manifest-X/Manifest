/* Auth OAuth */

// One attempt's random id: held by this tab, and returned by Appwrite in the success or failure url
function newOAuthAttempt() {
    return Array.from(crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2, '0')).join('');
}

// Where Appwrite returns to: the given url of this site, else the current page without its query and hash.
// Another origin lacks this tab's attempt id and would be handed the sign-in token
function oauthReturnUrl(target, attemptId) {
    const here = new URL(window.location.href);
    let url = null;
    if (target) {
        try { url = new URL(target, here); } catch (e) { /* not a url */ }
        if (url && (url.protocol !== here.protocol || url.host !== here.host)) url = null;
        if (!url) console.warn('[Manifest Appwrite Auth] OAuth return url is not on this site, using the current page:', String(target));
    }
    if (!url) {
        url = here;
        url.search = url.hash = '';
    }
    url.username = url.password = '';
    // Names the callback reads, as PHP reads them: leading spaces dropped, cut at NUL or [
    const reserved = ['userId', 'secret', 'tokenId', 'expire', 'authAttempt'];
    [...url.searchParams.keys()].forEach(name => {
        if (reserved.includes(name.trimStart().split(/[\0[]/)[0])) url.searchParams.delete(name);
    });
    // Last, so nothing in the url overrides it
    url.searchParams.append('authAttempt', attemptId);
    return url.toString();
}

// Repeats a call while Appwrite is unreachable, failing or rate limiting; a refusal is final
async function retryOAuthCall(call, delays = [500, 1500]) {
    for (let attempt = 0; ; attempt++) {
        try {
            return await call();
        } catch (error) {
            const status = error?.code || error?.statusCode || 0;
            if ((status && status < 500 && status !== 429) || attempt >= delays.length) throw error;
            await new Promise(r => setTimeout(r, delays[attempt]));
        }
    }
}

// Add OAuth methods to auth store
function initializeOAuth() {
    if (typeof Alpine === 'undefined') {
        return;
    }

    const config = window.ManifestAppwriteAuthConfig;
    if (!config) {
        return;
    }

    // Wait for store to be initialized
    const waitForStore = () => {
        const store = Alpine.store('auth');
        if (store && !store.loginOAuth) {
            // Appwrite validates provider strings server-side; no registry needed here
            store.loginOAuth = async function (provider, successUrl, failureUrl) {
                if (!this._appwrite) {
                    this._appwrite = await config.getAppwriteClient();
                }
                if (!this._appwrite) {
                    return { success: false, error: 'Appwrite not configured' };
                }

                // Check if OAuth is enabled
                const appwriteConfig = await config.getAppwriteConfig();
                if (appwriteConfig && !appwriteConfig.oauth) {
                    return { success: false, error: 'OAuth authentication is not enabled' };
                }

                const attempt = newOAuthAttempt();

                // Drop anonymous sessions before OAuth — except with guestUpgrade, where the
                // session stays so Appwrite links the OAuth identity to it (preserving teams)
                if (this.isAnonymous && this.session && !appwriteConfig?.guestUpgrade) {
                    try {
                        await this._beforeSessionEnd?.();
                        await this._appwrite.account.deleteSession(this.session.$id);
                        this.session = null;
                        this.user = null;
                        this.isAuthenticated = false;
                        this.isAnonymous = false;
                    } catch (error) {
                        console.warn('[Manifest Appwrite Auth] Failed to delete anonymous session before OAuth:', error);
                        // Continue anyway - OAuth should still work
                    }
                }

                // Only a return url carrying this value is this sign-in's callback (cleared after callback)
                sessionStorage.setItem('manifest:oauth:redirect', attempt);

                // Store the provider name so we can retrieve it after callback
                // session.provider returns "oauth2" generically, but we know the specific provider
                this._oauthProvider = provider;
                // Use localStorage for provider (persists across redirects, cleared on logout)
                // sessionStorage can be cleared by some browsers during OAuth redirects
                try {
                    localStorage.setItem('manifest:oauth:provider', provider);
                } catch (e) {
                    // Fallback to sessionStorage if localStorage fails
                    sessionStorage.setItem('manifest:oauth:provider', provider);
                }

                this.inProgress = true;
                this.error = null;

                // A newer sign-in in this tab replaces this one
                const replaced = () => sessionStorage.getItem('manifest:oauth:redirect') !== attempt;
                const REPLACED = { success: false, error: 'Replaced by a newer sign-in' };

                try {
                    // createOAuth2Token returns a URL we navigate to; Appwrite redirects
                    // back with userId + secret in URL params
                    const token = await this._appwrite.account.createOAuth2Token(
                        provider,
                        oauthReturnUrl(successUrl, attempt),
                        // Never redeems a token, whatever else the url holds
                        oauthReturnUrl(failureUrl, `${attempt}-failed`),
                        ['email'] // Scopes
                    );

                    if (replaced()) return REPLACED;

                    // Appwrite may return the redirect URL in several formats
                    let redirectUrl = null;

                    if (typeof token === 'string') {
                        redirectUrl = token;
                    } else if (token?.redirectUrl) {
                        redirectUrl = token.redirectUrl;
                    } else if (token?.url) {
                        redirectUrl = token.url;
                    } else if (token && typeof token === 'object') {
                        // Try to find any URL-like property in the object
                        const possibleUrl = Object.values(token).find(v => typeof v === 'string' && (v.startsWith('http://') || v.startsWith('https://')));
                        if (possibleUrl) {
                            redirectUrl = possibleUrl;
                        }
                    }

                    // Clear error before redirect to avoid an error flash
                    this.error = null;

                    if (redirectUrl) {
                        // rAF lets Alpine process the error clear before navigating
                        requestAnimationFrame(() => {
                            if (!replaced()) window.location.href = redirectUrl;
                        });
                        return { success: true, redirectUrl: redirectUrl };
                    } else {
                        // No extractable URL: warn but stay silent — Appwrite's own redirect may still fire
                        console.warn('[Manifest Appwrite Auth] Could not extract redirect URL from token:', token);
                        this.inProgress = false;
                        return { success: false, error: 'Could not extract redirect URL' };
                    }
                } catch (error) {
                    if (replaced()) return REPLACED;
                    // "No redirect URL" errors are usually false positives; surface the rest
                    if (!error.message.includes('No redirect URL') && !error.message.includes('redirect')) {
                        this.error = error.message;
                        this.inProgress = false;
                    } else {
                        // For redirect-related errors, just log and don't show to user
                        console.warn('[Manifest Appwrite Auth] OAuth redirect error (suppressed from UI):', error.message);
                        this.error = null;
                        this.inProgress = false;
                    }
                    return { success: false, error: error.message };
                }
            };
        } else if (!store) {
            // Wait a bit more for store to initialize
            setTimeout(waitForStore, 50);
        }
    };

    // Start waiting after a short delay to ensure store is ready
    setTimeout(waitForStore, 100);
}

// Handle OAuth callbacks via events
function handleOAuthCallbacks() {
    // Handle OAuth callback
    const handleReturn = async (event) => {
        const store = Alpine.store('auth');
        if (!store) return;

        const callbackInfo = event.detail;

        // Restore OAuth provider name from localStorage (set during loginOAuth)
        // Try localStorage first (persists across redirects), fallback to sessionStorage
        let storedProvider = null;
        try {
            storedProvider = localStorage.getItem('manifest:oauth:provider');
        } catch (e) {
            // If localStorage fails, try sessionStorage
            storedProvider = sessionStorage.getItem('manifest:oauth:provider');
        }
        if (storedProvider) {
            store._oauthProvider = storedProvider;
            // Stays in localStorage until logout so the provider name survives refresh
        } else {
            console.warn('[Manifest Appwrite Auth] No OAuth provider found in storage');
        }

        // OAuth uses userId/secret just like magic links - create session manually
        if (!store._appwrite) {
            store._appwrite = await window.ManifestAppwriteAuthConfig.getAppwriteClient();
        }

        if (!store._appwrite) {
            store.error = 'Appwrite not configured';
            return;
        }

        store.inProgress = true;
        store.error = null;
        store.magicLinkExpired = false;
        store.magicLinkSent = false;

        const account = store._appwrite.account;
        const guestId = store.isAnonymous ? store.user?.$id : null;
        let guestEnded = false;

        try {
            const appwriteConfig = await window.ManifestAppwriteAuthConfig.getAppwriteConfig();

            // Appwrite signed in another account instead of linking the guest: carry the teams over, as for OTP
            let migrationTicket = null;
            if (guestId && guestId !== callbackInfo.userId && appwriteConfig?.guestUpgrade
                && appwriteConfig.guestMigrationFunctionId && store._callGuestMigration) {
                const prep = await store._callGuestMigration('/prepare', {});
                if (prep?.ok && prep.ticket) migrationTicket = prep.ticket;
            }

            // Appwrite refuses createSession while a session is active, even for the guest's own upgraded account
            if (store.session && store.isAnonymous) {
                try {
                    await store._beforeSessionEnd?.();
                    // Retried: if only the answer was lost, the next one is 401
                    await retryOAuthCall(() => account.deleteSession(store.session.$id));
                    guestEnded = true;
                } catch (deleteError) {
                    const status = deleteError?.code || deleteError?.statusCode;
                    guestEnded = status === 401 || status === 404;
                }
            }

            let session;
            let user;
            try {
                // The token lasts 60 seconds
                session = await retryOAuthCall(() => account.createSession(callbackInfo.userId, callbackInfo.secret), [500, 1500, 4000, 8000]);
            } catch (createError) {
                if (createError.type !== 'user_session_already_exists' && !createError.message?.includes('prohibited')) throw createError;
                // A session is active: signed in only if it belongs to the returned account
                user = await retryOAuthCall(() => account.get());
                const active = (await retryOAuthCall(() => account.listSessions())).sessions || [];
                session = active.find(s => s.current === true) || active[0];
                if (!session) throw createError;
                if (session.provider === 'anonymous' || user.$id !== callbackInfo.userId) {
                    store.user = user;
                    store.session = session;
                    store.isAuthenticated = true;
                    store.isAnonymous = session.provider === 'anonymous';
                    guestEnded = false;
                    throw createError;
                }
            }
            if (!user) {
                try {
                    user = await retryOAuthCall(() => account.get());
                } catch (getError) {
                    const status = getError?.code || getError?.statusCode;
                    if (status === 401 || status === 403) throw getError;
                    // The session is live: signed in with the id alone, the rest follows
                    user = { $id: session.userId || callbackInfo.userId };
                    retryOAuthCall(() => account.get(), [5000, 15000, 60000]).then(full => {
                        if (store.session?.$id !== session.$id || full.$id !== user.$id) return;
                        store.user = full;
                        store._syncStateToStorage?.(store);
                    }).catch(() => { });
                }
            }
            store.session = session;
            store.user = user;
            store.isAuthenticated = true;
            store.isAnonymous = false;
            store.magicLinkSent = false;
            store.magicLinkExpired = false;
            store.error = null;

            // Team requests and realtime of the ended guest session are void, upgraded or not
            if (guestId && store._resetTeamsState) {
                store._resetTeamsState();
            }

            if (migrationTicket) {
                await store._callGuestMigration('/commit', { ticket: migrationTicket });
            }

            // Sync state
            if (store._syncStateToStorage) {
                store._syncStateToStorage(store);
            }

            // Load teams if enabled (and seed any configured default teams)
            if (appwriteConfig?.teams && store._loadTeamsAndSeed) {
                try {
                    await store._loadTeamsAndSeed(appwriteConfig);
                } catch (teamsError) {
                    console.warn('[Manifest Appwrite Auth] Failed to load teams after OAuth login:', teamsError);
                    // Don't fail login if teams fail to load
                }
            }

            window.dispatchEvent(new CustomEvent('manifest:auth:login', {
                detail: { user: store.user }
            }));
        } catch (error) {
            store.error = error.message;

            // Guest session is gone though sign-in failed. If it was upgraded, its account exists: a new guest signing in to it is
            // refused (user_already_exists) and stays as it is; logout() first, then signing in, gets the account back
            if (guestEnded) {
                store._clearIdentity();
                store._resetTeamsState?.();
            } else if (!store.session) {
                store._clearIdentity();
            }

            // Sync state
            if (store._syncStateToStorage) {
                store._syncStateToStorage(store);
            }

            if (guestEnded) {
                window.dispatchEvent(new CustomEvent('manifest:auth:session-cleared', {
                    detail: { reason: 'oauth-failed' }
                }));
            }
        } finally {
            store.inProgress = false;
        }
    };
    window.addEventListener('manifest:auth:callback:oauth', event => { const done = handleReturn(event); event.detail.waitUntil?.(done); });

    // Refused by Appwrite or the provider: the current session, guest or not, is untouched
    window.addEventListener('manifest:auth:callback:oauth-refused', (event) => {
        const store = Alpine.store('auth');
        if (!store) return;

        store.error = event.detail.oauthError.message;
        store.inProgress = false;
        if (store._syncStateToStorage) {
            store._syncStateToStorage(store);
        }
    });
}

// Initialize when Alpine is ready
document.addEventListener('alpine:init', () => {
    try {
        initializeOAuth();
        handleOAuthCallbacks();
    } catch (error) {
        // Failed to initialize OAuth
    }
});

// Export OAuth interface
window.ManifestAppwriteAuthOAuth = {
    initialize: initializeOAuth,
    handleCallbacks: handleOAuthCallbacks
};