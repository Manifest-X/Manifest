/* Auth store */

// Initialize auth store
function initializeAuthStore() {
    if (typeof Alpine === 'undefined') {
        return;
    }

    const config = window.ManifestAppwriteAuthConfig;
    if (!config) {
        return;
    }

    // Cross-tab synchronization using localStorage events
    const STORAGE_KEY = 'manifest:auth:state';
    // Cap on holding scoped data for a guest/callback sign-in that may fail
    const SIGN_IN_PENDING_MS = 5000;
    // The latest seeding of default teams: { key, promise, ended }. Kept off the store, which would proxy it
    let seedRun = null;
    let seedTick = 0;
    const SEED_WAIT_MS = 10000;
    // Teams modules a team load relies on: script export -> a method it attaches
    const TEAM_MODULES = {
        TeamsDefaults: 'isTeamImmutable', TeamsRolesDefaults: 'isRolePermanent', TeamsRoles: 'normalizeRolesForDisplay',
        TeamsUserRoles: 'isUserGeneratedRole', TeamsMembers: 'listMemberships', TeamsConvenience: 'refreshPermissionCache'
    };
    ['manifest:auth:login', 'manifest:auth:anonymous', 'manifest:auth:logout', 'manifest:auth:session-cleared'].forEach(type =>
        window.addEventListener(type, () => { const store = Alpine.store('auth'); if (store) { store._signInPendingUntil = 0; store._authEpoch++; markVerified(store); } }));
    // An app-chosen starting team belongs to the user it was first used for: dropped on sign-out or a different user
    ['manifest:auth:login', 'manifest:auth:anonymous', 'manifest:auth:logout', 'manifest:auth:session-cleared'].forEach(type =>
        window.addEventListener(type, () => {
            const store = Alpine.store('auth');
            if (!store) return;
            const signedOut = type === 'manifest:auth:logout' || type === 'manifest:auth:session-cleared';
            if (signedOut || (store._startTeamUserId && store._startTeamUserId !== store.user?.$id)) {
                store.startTeamId = null;
                store._startTeamUserId = null;
            }
        }));

    // Unverified session: recheck on reconnect, on return to the tab, and on a bounded backoff
    const RECHECK_DELAYS_MS = [2000, 5000, 15000, 60000];
    const recheck = () => { Alpine.store('auth')?._recheckSession?.(); };
    window.addEventListener('online', recheck);
    if (typeof document !== 'undefined') document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') recheck(); });

    // Plugins hand session-bound work to waitUntil(promise); bounded so logout never hangs
    async function beforeLogout() {
        const pending = [];
        try {
            window.dispatchEvent(new CustomEvent('manifest:auth:before-logout', { detail: { waitUntil: p => pending.push(Promise.resolve(p)) } }));
        } catch (e) { }
        if (!pending.length) return;
        await Promise.race([Promise.allSettled(pending), new Promise(r => setTimeout(r, 3000))]);
    }

    function markVerified(store) {
        store._sessionUnverified = false;
        store._recheckAttempt = 0;
        if (store._recheckTimer) { clearTimeout(store._recheckTimer); store._recheckTimer = null; }
    }

    function scheduleRecheck(store) {
        if (!store._sessionUnverified || store._recheckTimer) return;
        const delay = RECHECK_DELAYS_MS[Math.min(store._recheckAttempt++, RECHECK_DELAYS_MS.length - 1)];
        store._recheckTimer = setTimeout(() => { store._recheckTimer = null; store._recheckSession(); }, delay);
    }

    // Appwrite's "no session" answer; anything else (offline, 5xx) leaves the session unknown
    const NO_SESSION_TYPES = ['general_unauthorized_scope', 'user_unauthorized', 'user_session_not_found', 'user_jwt_invalid', 'user_not_found', 'user_blocked'];
    const isNoSession = error => error?.code === 401 || NO_SESSION_TYPES.includes(error?.type);

    // Session fields safe to mirror across tabs. Excludes `secret` and provider
    // tokens — this copy is only for UI cross-tab sync, not the auth of record.
    const SAFE_SESSION_FIELDS = [
        '$id', 'userId', 'provider', 'expire', 'current',
        'clientName', 'osName', 'osCode', 'deviceName',
        'deviceBrand', 'deviceModel', 'countryCode', 'countryName'
    ];

    // User id in a mirrored state ('' / null when signed out)
    function mirroredUserId(raw) {
        try { const saved = JSON.parse(raw || 'null'); return saved?.isAuthenticated ? (saved.user?.$id || null) : null; } catch { return null; }
    }

    // Last signed-in identity this browser mirrored: a hint only, never trusted as identity
    function persistedIdentity() {
        try {
            const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null');
            return saved?.isAuthenticated === true && saved.user?.$id ? { userId: saved.user.$id, isAnonymous: saved.isAnonymous === true } : null;
        } catch { return null; }
    }

    // Last current team per user (auth.teams.remember): keyed by project and user, so a shared device never crosses users
    const teamMemoryKey = (cfg, userId) => `manifest:auth:team:${cfg.endpoint}|${cfg.projectId}|${userId}`;
    // Most recent users first; only the last TEAM_MEMORY_USERS keep an entry per project
    const TEAM_MEMORY_USERS = 10;
    const teamMemoryIndexKey = cfg => `manifest:auth:team-users:${cfg.endpoint}|${cfg.projectId}`;
    function rememberTeamFor(cfg, userId, teamId) {
        localStorage.setItem(teamMemoryKey(cfg, userId), teamId);
        let users = [];
        try { users = JSON.parse(localStorage.getItem(teamMemoryIndexKey(cfg)) || '[]'); } catch (e) { users = []; }
        users = [userId, ...(Array.isArray(users) ? users : []).filter(id => id !== userId)];
        for (const dropped of users.slice(TEAM_MEMORY_USERS)) localStorage.removeItem(teamMemoryKey(cfg, dropped));
        localStorage.setItem(teamMemoryIndexKey(cfg), JSON.stringify(users.slice(0, TEAM_MEMORY_USERS)));
    }

    // Identity this tab is showing data for: while unverified, the last one mirrored
    function shownUserId(store, mirrored) {
        if (store.user?.$id) return store.user.$id;
        if (!store._sessionUnverified) return null;
        if (mirrored === undefined) { try { mirrored = localStorage.getItem(STORAGE_KEY); } catch { mirrored = null; } }
        return mirroredUserId(mirrored);
    }

    function sanitizeSessionForStorage(session) {
        if (!session || typeof session !== 'object') return session;
        const safe = {};
        for (const f of SAFE_SESSION_FIELDS) {
            if (f in session) safe[f] = session[f];
        }
        return safe;
    }

    // Listen for storage events from other tabs
    window.addEventListener('storage', (e) => {
        if (e.key === STORAGE_KEY && e.newValue) {
            try {
                const state = JSON.parse(e.newValue);
                const store = Alpine.store('auth');
                if (store) {
                    const prevId = shownUserId(store, e.oldValue);
                    const wasAuthenticated = store.isAuthenticated === true;
                    // Update store state from other tab
                    store._authEpoch++;
                    if (state.isAuthenticated) markVerified(store);
                    store.isAuthenticated = state.isAuthenticated;
                    store.isAnonymous = state.isAnonymous;
                    store.user = state.user;
                    store.session = state.session;
                    store.magicLinkSent = state.magicLinkSent || false;
                    store.magicLinkExpired = state.magicLinkExpired || false;
                    store.otpSent = state.otpSent || false;
                    store.otpExpired = state.otpExpired || false;
                    // A code row shown here must be verifiable here
                    if (state.otpSent && state.otpUserId) {
                        // The recipient is not mirrored: another tab's code may be for someone else
                        if (store._otpUserId !== state.otpUserId) store._otpRecipient = null;
                        store._otpUserId = state.otpUserId;
                    }
                    store.error = state.error;
                    // Identity ended or changed in another tab: scoped data must drop this tab's rows
                    const nextId = state.isAuthenticated ? (state.user?.$id || null) : null;
                    if (prevId && nextId !== prevId) {
                        store._resetTeamsState();
                        window.dispatchEvent(new CustomEvent('manifest:auth:session-cleared'));
                        if (nextId) store._adoptCrossTabTeams(nextId);
                    } else if (nextId && !wasAuthenticated) {
                        // Signed in from another tab: this tab's identity-bound data reloads
                        window.dispatchEvent(new CustomEvent(state.isAnonymous ? 'manifest:auth:anonymous' : 'manifest:auth:login', { detail: { user: state.user, crossTab: true } }));
                        store._adoptCrossTabTeams(nextId);
                    }
                }
            } catch (error) {
                // Failed to sync state from other tab
            }
        }
    });

    // Helper to sync state to localStorage (for cross-tab communication)
    function syncStateToStorage(store) {
        // An unverified signed-out state must not sign other tabs out
        if (store._sessionUnverified && !store.isAuthenticated) return;
        try {
            const state = {
                isAuthenticated: store.isAuthenticated,
                isAnonymous: store.isAnonymous,
                user: store.user,
                session: sanitizeSessionForStorage(store.session),
                magicLinkSent: store.magicLinkSent,
                magicLinkExpired: store.magicLinkExpired,
                otpSent: store.otpSent,
                otpExpired: store.otpExpired,
                otpUserId: store.otpSent ? store._otpUserId : null,
                error: store.error
            };
            localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
        } catch (error) {
            // Failed to sync state to storage
        }
    }

    const authStore = {
        // Awaited before any deleteSession: session-bound cleanup (presence) still authenticates
        _beforeSessionEnd: beforeLogout,
        user: null,
        session: null,
        isAuthenticated: false,
        isAnonymous: false,
        inProgress: false,
        error: null,
        magicLinkSent: false,
        magicLinkExpired: false,
        signInPending: false, // A sign-in link awaits confirmation
        _callbackPending: false, // The url's sign-in callback is being handled (set by init, cleared by auth main)
        _confirmPending: false, // confirmSignIn is signing in
        _guestRequest: null, // guest-auto creation in flight
        otpSent: false, // OTP (email/phone): a code has been sent and is awaiting entry
        otpExpired: false, // OTP (email/phone): the entered code was wrong/expired
        otpPhrase: null, // Email OTP: security phrase to display (when enabled; phone has none)
        _otpRecipient: null, // OTP: email or phone the current code went to
        _otpUserId: null, // OTP: userId returned by createEmailToken/createPhoneToken, used by verifyOTP
        _otpMigrationTicket: null, // OTP: { ticket, userId, recipient } guest-migration ticket, kept across failed verify attempts
        passkeys: [], // Passkeys of the signed-in user, loaded by listPasskeys()
        passkeySupported: false, // Browser has WebAuthn
        _passkeyMigrationTicket: null, // Passkey: { ticket, userId } guest-migration ticket, kept across a failed session exchange
        teams: [], // List of user's teams
        currentTeam: null, // Currently selected/active team
        startTeamId: null, // App-chosen team to start on when the teams first load (used if the user has it)
        _startTeamUserId: null, // user the startTeamId was first used for
        _teamsPollInterval: null, // Interval ID for teams polling (deprecated, use realtime instead)
        _teamsRealtimeUnsubscribe: null, // Realtime subscription cleanup function (may be array of unsubscribes)
        _teamsRealtimeSubscribing: false, // Flag to prevent recursive subscription during refresh
        // Operation-specific loading states for better UI reactivity
        _updatingTeam: null, // Team ID being updated (null when not updating)
        _deletingTeam: null, // Team ID being deleted (null when not deleting)
        _creatingTeam: false, // Boolean flag for team creation
        // Stub team convenience methods (replaced by teams.convenience.js; prevent "is not a function" before init)
        isCreatingTeam() { return this._creatingTeam === true; },
        isUpdatingTeam() { return false; },
        isDeletingTeam() { return false; },
        isInvitingMember() { return false; },
        isUpdatingMember() { return false; },
        isDeletingMember() { return false; },
        isUpdatingRole() { return false; },
        isDeletingRole() { return false; },
        isCreatingRole() { return false; },
        // Member operation-specific loading states
        _updatingMember: null, // Membership ID being updated (null when not updating)
        _deletingMember: null, // Membership ID being deleted (null when not deleting)
        _invitingMember: false, // Boolean flag for member invitation
        // Role operation-specific loading states
        _updatingRole: null, // Object { teamId, roleName } being updated (null when not updating)
        _deletingRole: null, // Object { teamId, roleName } being deleted (null when not deleting)
        _creatingRole: false, // Boolean flag for role creation
        // Team management properties (reactive, no x-data needed)
        newTeamName: '',
        updateTeamNameInput: '',
        inviteEmail: '',
        inviteRoles: [], // Array of selected roles for checkboxes
        currentTeamMemberships: [],
        currentTeamMembershipsTotal: 0, // Appwrite's total for the current team's last listing
        // Last listed membership id while more remain: pass to Query.cursorAfter for the next page
        get currentTeamMembershipsCursor() {
            const list = this.currentTeamMemberships || [];
            return list.length && list.length < (this.currentTeamMembershipsTotal || 0) ? list[list.length - 1].$id : null;
        },
        _ownMembership: null, // { teamId, userId, membership, status }: the user's own membership as of the newest listing
        _ownGen: 0, // bumped by each listing and reset; an older own-membership answer is dropped
        _ownRetryTimer: null,
        _ownRetryDelays: [5000, 15000, 45000], // retries after a failed own-membership fetch
        // The current user's membership in the current team (read-only; null until known or when there is none)
        get currentTeamMembership() {
            return this._currentMembership();
        },
        // Why currentTeamMembership is what it is: 'loading' | 'ready' | 'none' | 'error', or null with no current team or signed out
        get currentTeamMembershipStatus() {
            const teamId = this.currentTeam?.$id;
            const userId = this.user?.$id;
            if (!teamId || !userId || !this.isAuthenticated) return null;
            if (this._currentMembership()) return 'ready';
            const own = this._ownMembership;
            return own && own.teamId === teamId && own.userId === userId && own.status !== 'ready' ? own.status : 'loading';
        },
        deletedTemplateTeams: [],
        deletedTemplateRoles: [], // Deleted template roles (can be reapplied)
        _teamImmutableCache: {},
        // User-generated roles properties
        newRoleName: '',
        newRolePermissions: [], // Array of selected permissions for checkboxes
        allAvailablePermissions: [], // Cached list of all available permissions for autocomplete
        editingRole: null, // Current role being edited: { teamId, oldRoleName, newRoleName, permissions }
        editingMember: null, // Current member being edited: { teamId, membershipId, roles }
        _initialized: false,
        _initializing: false,
        _initAnnounced: false, // manifest:auth:initialized has fired
        _appwrite: null,
        _appwriteConfig: null,
        _guestAuto: false,
        _guestManual: false,
        _signInPendingUntil: 0, // signed-out init with guest-auto or an auth callback still to sign in
        _sessionUnverified: false, // init could not reach Appwrite: signed out locally, never broadcast
        _crossTabTeams: null, // latest cross-tab team load; older ones skip their writes
        _teamsEpoch: 0, // bumped by every team reset; an in-flight listTeams from an older one is discarded
        _authEpoch: 0, // bumped by every identity change; an in-flight recheck from an older epoch is dropped
        _prefetchWaitMs: 3000, // longest the boot teams load waits on its prefetched list
        _recheckTimer: null,
        _recheckAttempt: 0,
        guestManualEnabled: false,
        _oauthProvider: null, // Store OAuth provider name (google, github, etc.) when login is initiated
        _syncStateToStorage: syncStateToStorage,

        // Permission cache properties (initialized early for Alpine reactivity)
        _permissionCache: {},
        _userRoleCache: null,
        _allRolesCache: null,
        _allRolesCacheByTeam: {}, // Cache roles per team ID
        _rolePermanentCache: {}, // Cache permanent role status per team: { teamId: { roleName: true/false } }
        _userGeneratedRolesCache: {},
        _permissionRefresh: null, // last finished permission refresh: { seq, teamId, memberships }

        // Permission cache methods (always available, return safe defaults)
        canInviteMembers() {
            return (this._permissionCache && this._permissionCache.inviteMembers) || false;
        },
        canRemoveMembers() {
            return (this._permissionCache && this._permissionCache.removeMembers) || false;
        },
        canRenameTeam() {
            return (this._permissionCache && this._permissionCache.renameTeam) || false;
        },
        // Check if user can authenticate (not already authenticated as non-anonymous or in progress)
        canAuthenticate() {
            return !((this.isAuthenticated && !this.isAnonymous) || this.inProgress);
        },
        canDeleteTeam() {
            return (this._permissionCache && this._permissionCache.deleteTeam) || false;
        },
        currentUserRole() {
            return this._userRoleCache || null;
        },
        allTeamRoles(team) {
            // If team is provided, get roles for that specific team
            if (team && team.$id) {
                // Return cached roles for this specific team
                return this._allRolesCacheByTeam[team.$id] || {};
            }
            // Fallback: return roles for current team
            if (this.currentTeam && this.currentTeam.$id) {
                return this._allRolesCacheByTeam[this.currentTeam.$id] || this._allRolesCache || {};
            }
            return this._allRolesCache || {};
        },
        isUserGeneratedRoleCached(roleName) {
            return (this._userGeneratedRolesCache && this._userGeneratedRolesCache[roleName]) || false;
        },
        // Fallback for canManageRoles (will be overridden by roles module if available)
        async canManageRoles() {
            // If no custom roles defined, owner has manageRoles permission
            const config = window.ManifestAppwriteAuthConfig;
            if (config) {
                try {
                    const appwriteConfig = await config.getAppwriteConfig();
                    const memberRoles = appwriteConfig?.memberRoles;
                    if (!memberRoles || Object.keys(memberRoles).length === 0) {
                        // No custom roles - owner has all permissions including manageRoles
                        if (this.isCurrentTeamOwner) {
                            return await this.isCurrentTeamOwner();
                        }
                        return false;
                    }
                    // Custom roles defined - check if user has manageRoles permission
                    if (this.hasTeamPermission) {
                        return await this.hasTeamPermission('manageRoles');
                    }
                } catch (error) {
                    return false;
                }
            }
            return false;
        },

        // Alias for backwards compatibility
        async canCreateRoles() {
            return await this.canManageRoles();
        },

        // Get personal team (convenience getter - returns first default team)
        get personalTeam() {
            // Lookup is async; use getPersonalTeam()/getDefaultTeams() instead
            return null;
        },

        // Get authentication method (anonymous, magic, otp, phone, passkey, oauth)
        getMethod() {
            if (!this.session) return null;
            // Appwrite session.provider: anonymous | magic-url | email (OTP) |
            // token (OTP, some versions) | phone | passkey | oauth2 (or a specific provider).
            switch (this.session.provider) {
                case 'anonymous': return 'anonymous';
                case 'magic-url': return 'magic';
                case 'email':     return 'otp';   // this plugin uses email tokens for OTP
                case 'token':     return 'otp';
                case 'phone':     return 'phone';
                case 'passkey':   return 'passkey';
                case 'oauth2':    return 'oauth';
                default:          return this.session.provider ? 'oauth' : null;
            }
        },

        // OAuth provider name (google, github, …), or null for non-OAuth methods.
        // Reads stored provider, else falls back to session.provider / identities fetch.
        getProvider() {
            if (!this.session) {
                return null;
            }
            const sessionProvider = this.session.provider;

            // session.provider is generically "oauth2", so use _oauthProvider. Gate on
            // getMethod() so non-OAuth sessions skip the pointless identities lookup.
            if (this.getMethod() === 'oauth') {
                // Try to get from store first, then localStorage, then sessionStorage
                let provider = this._oauthProvider;
                if (!provider) {
                    try {
                        // Try localStorage first (persists across redirects)
                        provider = localStorage.getItem('manifest:oauth:provider');
                        if (!provider) {
                            // Fallback to sessionStorage
                            provider = sessionStorage.getItem('manifest:oauth:provider');
                        }
                        if (provider) {
                            this._oauthProvider = provider; // Cache it in store
                        }
                    } catch (e) {
                        // Storage error
                    }
                }

                // If still no provider, trigger async fetch from Appwrite identities (for existing sessions)
                // This runs in background and updates _oauthProvider when complete
                if (!provider && this._appwrite && this._appwrite.account && !this._fetchingProvider) {
                    this._fetchingProvider = true; // Prevent multiple simultaneous fetches
                    this._appwrite.account.listIdentities().then(identities => {
                        if (identities && identities.identities && identities.identities.length > 0) {
                            // Find OAuth identity (provider will be google, github, etc.)
                            const oauthIdentity = identities.identities.find(id =>
                                id.provider &&
                                id.provider !== 'anonymous' &&
                                id.provider !== 'magic-url' &&
                                id.provider !== 'oauth2'
                            );
                            if (oauthIdentity && oauthIdentity.provider) {
                                this._oauthProvider = oauthIdentity.provider; // Cache it
                                // Store in localStorage for future use
                                try {
                                    localStorage.setItem('manifest:oauth:provider', oauthIdentity.provider);
                                    // Trigger Alpine reactivity by accessing store
                                    const store = Alpine.store('auth');
                                    if (store) {
                                        void store._oauthProvider;
                                    }
                                } catch (e) {
                                    // Ignore storage errors
                                }
                            }
                        }
                        this._fetchingProvider = false;
                    }).catch(error => {
                        this._fetchingProvider = false;
                    });
                }

                const finalProvider = provider || sessionProvider;
                return finalProvider;
            }
            return null;
        },

        // Initialize auth state - simple session restoration
        async init() {
            if (this._initializing) {
                return;
            }

            if (this._initialized) {
                return;
            }

            this._initializing = true;
            this.inProgress = true;
            this.error = null;

            // Hoisted so the post-init background team load (below) can read it.
            let appwriteConfig = null;
            let earlyTeams = null;
            let earlyMembers = null;

            try {
                const appwrite = await config.getAppwriteClient();
                if (!appwrite) {
                    this._initialized = true;
                    this._initializing = false;
                    this.inProgress = false;
                    return;
                }

                this._appwrite = appwrite;

                // Get auth methods config from manifest
                appwriteConfig = await config.getAppwriteConfig();
                this._appwriteConfig = appwriteConfig; // read synchronously where an await would reorder requests
                this._guestAuto = appwriteConfig?.guestAuto === true;
                this._guestManual = appwriteConfig?.guestManual === true;
                this.guestManualEnabled = appwriteConfig?.guestManual === true;

                // Try to restore existing session
                try {
                    const restoring = this._restoreSession(appwrite);
                    earlyTeams = this._prefetchTeams(appwrite, appwriteConfig);
                    earlyMembers = earlyTeams && this._prefetchStartTeam(appwrite, appwriteConfig);
                    await restoring;

                    // Team loading is deferred (not awaited) — runs in the background after
                    // manifest:auth:initialized so a session gate isn't held up by it.
                } catch (error) {
                    this._clearIdentity();
                    // Signed out for now; other tabs keep their session
                    if (!isNoSession(error)) {
                        this._sessionUnverified = true;
                        scheduleRecheck(this);
                        console.warn('[Manifest Appwrite Auth] Session check failed (signed out until reachable):', error?.message || error);
                    }
                }

                // Sync state to localStorage
                syncStateToStorage(this);
            } catch (error) {
                // Passive lifecycle step: resolve to signed-out and log. Don't set
                // $auth.error — that's reserved for user-actionable sign-in failures.
                console.warn('[Manifest Appwrite Auth] Session restore failed (treating as signed out):', error?.message || error);
                this.isAuthenticated = false;
                this.isAnonymous = false;
            } finally {
                this.inProgress = false;
                this._initialized = true;
                this._initializing = false;

                let callbackInfo = null;
                try { callbackInfo = window.ManifestAppwriteAuthCallbacks?.detect?.() || null; } catch (e) { /* no-op */ }
                // Held from here: a recheck may finish before auth main starts
                this._callbackPending = !!(callbackInfo?.hasCallback || callbackInfo?.hasExpired || callbackInfo?.oauthError);

                // Guest-auto / callback sign-in follows: scoped data holds instead of flashing signed-out.
                // Not while unverified: nothing signs in until Appwrite is reachable (the recheck handles it)
                if (!this.isAuthenticated && !this._sessionUnverified) {
                    // Team invites need an existing session (acceptInvite refuses signed-out), so they don't sign in
                    const callback = !!(callbackInfo?.hasCallback && !callbackInfo.isTeamInvite);
                    if (this._guestAuto || callback) this._signInPendingUntil = Date.now() + SIGN_IN_PENDING_MS;
                }

                // Fire as soon as identity is known, before teams load, so a session
                // gate / splash clears in a few hundred ms.
                this._initAnnounced = true;
                window.dispatchEvent(new CustomEvent('manifest:auth:initialized', {
                    detail: {
                        isAuthenticated: this.isAuthenticated,
                        isAnonymous: this.isAnonymous
                    }
                }));
            }

            // Background load + seed teams after init. Populates reactively; fires
            // manifest:auth:teams-loaded for anything needing the full set.
            if (appwriteConfig && this.isAuthenticated && appwriteConfig.teams
                && (!this.isAnonymous || appwriteConfig.guestTeams)) {
                const owner = this.user?.$id;
                const prefetched = earlyTeams && earlyTeams.userId === owner && earlyTeams.authEpoch === this._authEpoch
                    && earlyTeams.teamsEpoch === this._teamsEpoch ? earlyTeams : null;
                const prefetchedMembers = prefetched && earlyMembers ? earlyMembers : null;
                this._loadTeamsAndSeed(appwriteConfig, { prefetched, prefetchedMembers })
                    .then(() => {
                        if (!this.isAuthenticated || this.user?.$id !== owner) return;
                        window.dispatchEvent(new CustomEvent('manifest:auth:teams-loaded', {
                            detail: { teams: this.teams, currentTeam: this.currentTeam }
                        }));
                    })
                    .catch(e => console.warn('[Manifest Appwrite Auth] Background team load failed:', e?.message || e));
            }
        },

        // Adopt the session Appwrite reports (throws when there is none or it is unreachable)
        async _restoreSession(appwrite, isCurrent = () => true) {
            // Both in flight when a session is likely; account.get's error still wins
            const userRequest = appwrite.account.get();
            let sessionsRequest = null;
            if (persistedIdentity()) {
                try { sessionsRequest = Promise.resolve(appwrite.account.listSessions()); } catch (error) { sessionsRequest = Promise.reject(error); }
                sessionsRequest.catch(() => { });
            }
            const user = await userRequest;
            const sessionsResponse = await (sessionsRequest || appwrite.account.listSessions());
            if (!isCurrent()) return false;
            this.user = user;
            const allSessions = sessionsResponse.sessions || [];
            const currentSession = allSessions.find(s => s.current === true) || allSessions[0];

            if (currentSession) {
                this.session = currentSession;
                this.isAuthenticated = true;
                this.isAnonymous = currentSession.provider === 'anonymous';

                // Restore OAuth provider from storage (persists across redirects/refresh)
                if (!this.isAnonymous && currentSession.provider !== 'magic-url') {
                    try {
                        // Try localStorage first (persists across redirects), fallback to sessionStorage
                        let storedProvider = localStorage.getItem('manifest:oauth:provider');
                        if (!storedProvider) {
                            storedProvider = sessionStorage.getItem('manifest:oauth:provider');
                        }
                        if (storedProvider) {
                            this._oauthProvider = storedProvider;
                        }
                    } catch (e) {
                        // Storage error
                    }
                }

                // If guest is disabled but we have anonymous session, clear it
                if (this.isAnonymous && !this._guestAuto && !this._guestManual) {
                    try {
                        await beforeLogout();
                        await appwrite.account.deleteSession(this.session.$id);
                        this.isAuthenticated = false;
                        this.isAnonymous = false;
                        this.user = null;
                        this.session = null;
                    } catch (deleteError) {
                        // Failed to delete guest session
                    }
                }
            } else {
                this.isAuthenticated = true; // User exists, session might be managed by cookies
                this.isAnonymous = false;
            }
            return true;
        },

        // Boot teams list issued alongside the identity check for the mirrored identity; listTeams uses it only for that identity
        _prefetchTeams(appwrite, cfg) {
            const hint = persistedIdentity();
            if (!hint || !cfg?.teams || typeof appwrite?.teams?.list !== 'function') return null;
            if (hint.isAnonymous && (!cfg.guestTeams || (!this._guestAuto && !this._guestManual))) return null;
            let request;
            try {
                request = Promise.resolve(appwrite.teams.list({ queries: [] })).then(value => ({ value }), error => ({ error }));
            } catch (error) {
                return null;
            }
            return { userId: hint.userId, authEpoch: this._authEpoch, teamsEpoch: this._teamsEpoch, request, used: false };
        },

        // Starting team's members and prefs, alongside the identity check; listMemberships uses them only for that team, user and epoch
        _prefetchStartTeam(appwrite, cfg) {
            const hint = persistedIdentity();
            if (!hint || typeof appwrite?.teams?.listMemberships !== 'function' || typeof appwrite.teams.getPrefs !== 'function') return null;
            const teamId = this.startTeamId || (hint.isAnonymous ? null : this._rememberedTeamId(cfg, hint.userId));
            if (!teamId) return null;
            const queries = this._memberQueries(cfg);
            const settle = call => { try { return Promise.resolve(call()).then(value => ({ value }), error => ({ error })); } catch (error) { return Promise.resolve({ error }); } };
            return {
                teamId, userId: hint.userId, authEpoch: this._authEpoch, teamsEpoch: this._teamsEpoch, queries, used: false,
                members: settle(() => appwrite.teams.listMemberships({ teamId, queries })),
                prefs: settle(() => appwrite.teams.getPrefs({ teamId })),
            };
        },

        // Every member of a team, 100 per page, for internal checks and copies: never shown, and it leaves the
        // current team's list and own membership alone (those follow their own listings)
        async _listAllMemberships(teamId) {
            if (!this._appwrite?.teams) return { success: false, error: 'Appwrite not configured' };
            const Query = window.Appwrite?.Query;
            if (!Query?.limit || !Query?.cursorAfter) return { success: false, error: 'Appwrite Query is not available' };
            const memberships = [];
            try {
                let cursor = null;
                for (let page = 0; page < 10000; page++) {
                    const queries = [Query.limit(100), ...(cursor ? [Query.cursorAfter(cursor)] : [])];
                    const result = await this._appwrite.teams.listMemberships({ teamId, queries });
                    const rows = result?.memberships || [];
                    memberships.push(...rows);
                    if (rows.length < 100) break;
                    cursor = rows[rows.length - 1].$id;
                }
                return { success: true, memberships, total: memberships.length };
            } catch (error) {
                return { success: false, error: error?.message || String(error) };
            }
        },

        // Queries for a member listing that brings none of its own (auth.teams.memberLimit)
        _memberQueries(cfg) {
            return cfg?.memberLimit && window.Appwrite?.Query?.limit ? [window.Appwrite.Query.limit(cfg.memberLimit)] : [];
        },

        _rememberedTeamId(cfg, userId) {
            if (!cfg?.rememberTeam || !userId) return null;
            try { return localStorage.getItem(teamMemoryKey(cfg, userId)) || null; } catch { return null; }
        },

        // Team to start on: the app's startTeamId, else the remembered one, if this user still has it
        _startTeam(cfg, teams) {
            if (this.startTeamId && !this._startTeamUserId) this._startTeamUserId = this.user?.$id || null;
            const remembered = this.isAnonymous ? null : this._rememberedTeamId(cfg, this.user?.$id);
            for (const id of [this.startTeamId, remembered]) {
                const team = id && (teams || []).find(t => t.$id === id);
                if (team) return team;
            }
            return null;
        },

        // Record the current team as this signed-in user's starting team (auth.teams.remember)
        async _rememberTeam(team) {
            const teamId = team?.$id;
            const userId = this.user?.$id;
            if (!teamId || !userId || this.isAnonymous) return;
            const cfg = await config.getAppwriteConfig();
            if (!cfg?.rememberTeam || this.currentTeam?.$id !== teamId || this.user?.$id !== userId || this.isAnonymous) return;
            try { rememberTeamFor(cfg, userId, teamId); } catch (e) { }
        },

        // The current user's membership in the current team, from the listed page or fetched on its own; null means none (no permissions)
        _currentMembership() {
            const teamId = this.currentTeam?.$id;
            const userId = this.user?.$id;
            if (!teamId || !userId) return null;
            const listed = (this.currentTeamMemberships || []).find(m => m.userId === userId && (!m.teamId || m.teamId === teamId));
            if (listed) return listed;
            const own = this._ownMembership;
            return own && own.teamId === teamId && own.userId === userId ? own.membership : null;
        },

        // Every listing of the current team is the newest word on the user's membership: a page with the user stores that entry;
        // a page without them re-fetches it (the known one stays meanwhile); only a complete unfiltered page without them means none
        async _resolveOwnMembership(teamId, page, total, filtered) {
            const userId = this.user?.$id;
            if (!userId || !this._appwrite?.teams) return;
            const gen = ++this._ownGen;
            if (this._ownRetryTimer) { clearTimeout(this._ownRetryTimer); this._ownRetryTimer = null; }
            const listed = page.find(m => m.userId === userId);
            if (listed) { this._ownMembership = { teamId, userId, membership: listed, status: 'ready' }; return; }
            if (!filtered && !(total > page.length)) { this._ownMembership = { teamId, userId, membership: null, status: 'none' }; return; }
            await this._fetchOwnMembership(teamId, userId, gen, 0);
        },

        // Applied only while it is the newest word for this team and user; a hung fetch is abandoned (denied) after the bounded wait
        async _fetchOwnMembership(teamId, userId, gen, attempt) {
            const current = () => this._ownGen === gen && this.currentTeam?.$id === teamId && this.user?.$id === userId;
            const set = (membership, status) => { this._ownMembership = { teamId, userId, membership, status }; };
            const failed = () => { set(null, 'error'); this._scheduleOwnRetry(teamId, userId, gen, attempt); };
            const Query = window.Appwrite?.Query;
            if (!Query?.equal) { set(null, 'error'); return; }
            // A known membership is served while this runs; otherwise the status reads loading
            const known = this._ownMembership;
            if (!(known && known.teamId === teamId && known.userId === userId && known.membership)) set(null, 'loading');
            const request = (async () => {
                const queries = [Query.equal('userId', [userId]), ...(Query.limit ? [Query.limit(1)] : [])];
                const result = await this._appwrite.teams.listMemberships({ teamId, queries });
                const membership = (result?.memberships || []).find(m => m.userId === userId) || null;
                if (membership && Array.isArray(membership.roles) && this.normalizeRolesForDisplay) {
                    membership.displayRoles = await this.normalizeRolesForDisplay(membership.roles, teamId);
                }
                return { membership };
            })().catch(error => ({ error }));
            let timer;
            const answer = await Promise.race([request, new Promise(r => { timer = setTimeout(() => r({ timedOut: true }), this._prefetchWaitMs ?? 3000); })]);
            clearTimeout(timer);
            if (!current()) return;
            if (answer.timedOut) {
                set(null, 'error');
                request.then(late => {
                    if (!current()) return;
                    if (late.error) { failed(); return; }
                    set(late.membership, late.membership ? 'ready' : 'none');
                    if (this.refreshPermissionCache) this.refreshPermissionCache().catch(() => { });
                });
                return;
            }
            if (answer.error) { failed(); return; }
            set(answer.membership, answer.membership ? 'ready' : 'none');
        },

        // Retries after a failed own-membership fetch, on a capped backoff; any newer listing, team switch or reset drops them
        _scheduleOwnRetry(teamId, userId, gen, attempt) {
            const delays = this._ownRetryDelays || [];
            if (attempt >= delays.length) return;
            if (this._ownRetryTimer) clearTimeout(this._ownRetryTimer);
            this._ownRetryTimer = setTimeout(async () => {
                this._ownRetryTimer = null;
                if (this._ownGen !== gen || this.currentTeam?.$id !== teamId || this.user?.$id !== userId) return;
                await this._fetchOwnMembership(teamId, userId, gen, attempt + 1);
                if (this._ownGen === gen && this.refreshPermissionCache) this.refreshPermissionCache().catch(() => { });
            }, delays[attempt]);
        },

        // Offline-booted tab: re-run the session check once Appwrite is reachable
        async _recheckSession() {
            if (!this._sessionUnverified || this._rechecking || !this._appwrite) return;
            if (this._recheckTimer) { clearTimeout(this._recheckTimer); this._recheckTimer = null; }
            this._rechecking = true;
            const epoch = this._authEpoch;
            const current = () => this._authEpoch === epoch && this._sessionUnverified && !this.isAuthenticated;
            try {
                if (!await this._restoreSession(this._appwrite, current)) return;
            } catch (error) {
                if (!current()) return;
                if (!isNoSession(error)) { scheduleRecheck(this); return; }
                const prevId = shownUserId(this);
                this._clearIdentity();
                markVerified(this);
                syncStateToStorage(this);
                // Rows shown for the last-known user drop
                if (prevId) window.dispatchEvent(new CustomEvent('manifest:auth:session-cleared'));
                await this._ensureGuest();
                return;
            } finally {
                this._rechecking = false;
            }
            markVerified(this);
            const cfg = await config.getAppwriteConfig();
            if (this._authEpoch !== epoch) return;
            if (this.isAuthenticated && cfg?.teams && (!this.isAnonymous || cfg.guestTeams)) {
                try { await this._loadTeamsAndSeed(cfg); } catch (e) { console.warn('[Manifest Appwrite Auth] Team load failed:', e?.message || e); }
                if (this._authEpoch !== epoch) return;
            }
            syncStateToStorage(this);
            if (this.isAuthenticated) {
                window.dispatchEvent(new CustomEvent(this.isAnonymous ? 'manifest:auth:anonymous' : 'manifest:auth:login', { detail: { user: this.user } }));
            }
        },

        // guest-auto: create the guest, unless someone is signed in, may be, or is signing in
        _ensureGuest() {
            if (!this._guestAuto || this.isAuthenticated || this._sessionUnverified || this.signInPending || this._callbackPending || this._confirmPending || !this._createAnonymousSession) return;
            if (this._guestRequest) return this._guestRequest;
            // A failed sign-in's own reason outlives a failed guest
            const reason = this.error;
            const signInFailed = !!reason || this.magicLinkExpired;
            this._guestRequest = this._createAnonymousSession().then(result => {
                if (signInFailed && result?.success === false && this.error === result.error) this.error = reason;
                return result;
            }).finally(() => { this._guestRequest = null; });
            return this._guestRequest;
        },

        _clearIdentity() {
            this.isAuthenticated = false;
            this.isAnonymous = false;
            this.user = null;
            this.session = null;
        },

        // Clear team state when the identity changes to a different user (e.g. guest
        // replaced on OTP sign-in). Otherwise stale currentTeam/teams cause 404s.
        _resetTeamsState() {
            this.teams = [];
            this.currentTeam = null;
            this.currentTeamMemberships = [];
            this.currentTeamMembershipsTotal = 0;
            this._ownMembership = null;
            this._ownGen++;
            if (this._ownRetryTimer) { clearTimeout(this._ownRetryTimer); this._ownRetryTimer = null; }
            this.deletedTemplateTeams = [];
            this.deletedTemplateRoles = [];
            this._teamImmutableCache = {};
            this._teamsEpoch++;
            if (this.stopTeamsRealtime) {
                try { this.stopTeamsRealtime(); } catch (e) { /* ignore */ }
            }
            if (this.stopTeamsPolling) {
                try { this.stopTeamsPolling(); } catch (e) { /* ignore */ }
            }
        },

        // Teams for an identity adopted from another tab. That tab seeds; this one
        // only lists. A newer adoption or identity change supersedes this load.
        _adoptCrossTabTeams(userId) {
            const token = Symbol(); // an object would come back from the store as a proxy
            this._crossTabTeams = token;
            const current = () => this._crossTabTeams === token && this.isAuthenticated === true && this.user?.$id === userId;
            (async () => {
                try {
                    const cfg = await config.getAppwriteConfig();
                    if (!cfg?.teams || (this.isAnonymous && !cfg.guestTeams) || !current()) return;
                    await this._loadTeamsAndSeed(cfg, { seed: false });
                } catch (e) {
                    console.warn('[Manifest Appwrite Auth] Cross-tab team load failed:', e?.message || e);
                }
                if (!current()) return;
                window.dispatchEvent(new CustomEvent('manifest:auth:teams-loaded', {
                    detail: { teams: this.teams, currentTeam: this.currentTeam }
                }));
            })();
        },

        // Call the deployed guest-migration function; the current session authenticates it.
        // Returns parsed JSON, or null on failure (best-effort — never blocks sign-in).
        async _callGuestMigration(path, body) {
            const appwriteConfig = await config.getAppwriteConfig();
            const fnId = appwriteConfig?.guestMigrationFunctionId;
            if (!fnId || !this._appwrite?.functions) {
                return null;
            }
            try {
                const exec = await this._appwrite.functions.createExecution(
                    fnId, JSON.stringify(body || {}), false, path, 'POST'
                );
                const raw = exec?.responseBody ?? exec?.response ?? '';
                try { return JSON.parse(raw); } catch (e) { return null; }
            } catch (e) {
                console.warn(`[Manifest Appwrite Auth] Guest migration ${path} failed:`, e.message);
                return null;
            }
        },

        // Load the user's teams and seed configured defaults. Shared by the guest,
        // magic-link, OAuth, and init/restore paths.
        async _loadTeamsAndSeed(appwriteConfig, { seed = true, prefetched = null, prefetchedMembers = null } = {}) {
            const cfg = appwriteConfig || await config.getAppwriteConfig();
            if (!cfg?.teams) {
                return;
            }
            // Startup race: the teams modules attach in separate timer turns; wait briefly for those loaded
            const needsSeed = seed && !!(cfg.permanentTeams || cfg.templateTeams);
            const needed = ['listTeams', ...Object.keys(TEAM_MODULES).filter(name => window[`ManifestAppwriteAuth${name}`]).map(name => TEAM_MODULES[name])];
            const missing = () => needed.filter(name => typeof this[name] !== 'function');
            const generation = this._teamsEpoch;
            for (let i = 0; i < 40 && missing().length; i++) {
                await new Promise(r => setTimeout(r, 50));
                // Signed out or teams reset meanwhile: the next identity loads its own
                if (!this.isAuthenticated || this._teamsEpoch !== generation) return;
            }
            if (typeof this.listTeams !== 'function') {
                console.warn('[Manifest Appwrite Auth] Teams module never became ready; skipping team load/seed.');
                return;
            }
            if (missing().length) console.warn('[Manifest Appwrite Auth] Teams modules not ready, loading teams without:', missing().join(', '));
            // Always load the user's real teams. Capture the result — never seed defaults
            // off an unconfirmed team list: a failed/incomplete load must not read as
            // "teamless" and mint a duplicate tenant (the settle-window mis-provision).
            let listedAt = ++seedTick;
            let loadResult = prefetched ? await this.listTeams([], '', { prefetched, prefetchedMembers }) : await this.listTeams();
            if (!needsSeed) {
                return;
            }
            // Seeded by an overlapping load since this list went out: list again, or the same team is created twice
            const seedKey = () => `${this.user?.$id}|${this._teamsEpoch}`;
            while (seedRun?.key === seedKey() && !(seedRun.ended < listedAt)) {
                let timer;
                const finished = await Promise.race([seedRun.promise.then(() => true), new Promise(r => { timer = setTimeout(r, SEED_WAIT_MS, false); })]);
                clearTimeout(timer);
                if (!finished || this._teamsEpoch !== generation) return;
                listedAt = ++seedTick;
                loadResult = await this.listTeams();
            }
            if (loadResult && loadResult.success === false) {
                console.warn('[Manifest Appwrite Auth] Team list did not load; skipping seed to avoid mis-provisioning.');
                return;
            }
            // Audience gate: seed defaults only for the configured session type. Guests
            // need teams.guests; authenticated (non-anonymous) sessions need
            // teams.authenticated (default true). Keeps a per-guest sandbox from being
            // minted for a signed-in user who already holds their real workspace.
            const audienceAllows = this.isAnonymous ? !!cfg.guestTeams : (cfg.authenticatedTeams !== false);
            if (!audienceAllows) {
                return;
            }
            if (window.ManifestAppwriteAuthTeamsDefaults?.ensureDefaultTeams) {
                const run = seedRun = { key: seedKey(), ended: Infinity };
                const seeding = window.ManifestAppwriteAuthTeamsDefaults.ensureDefaultTeams(this);
                run.promise = seeding.catch(() => { }).then(() => { run.ended = ++seedTick; });
                await seeding;
            }
        },

        // Manually create guest session (only works if guest-manual is enabled)
        async createGuest() {
            if (!this._guestManual) {
                return { success: false, error: 'Manual guest creation is not enabled' };
            }

            if (this.isAuthenticated && !this.isAnonymous) {
                return { success: false, error: 'Already signed in. Please logout first.' };
            }

            if (this.isAnonymous) {
                return { success: true, user: this.user, message: 'Already a guest' };
            }

            // Use the internal method if available, otherwise create it inline
            if (this._createAnonymousSession) {
                return await this._createAnonymousSession();
            }

            // Fallback: create anonymous session directly
            if (!this._appwrite) {
                this._appwrite = await config.getAppwriteClient();
            }
            if (!this._appwrite) {
                return { success: false, error: 'Appwrite not configured' };
            }

            this.inProgress = true;

            try {
                const session = await this._appwrite.account.createAnonymousSession();
                this.session = session;
                this.user = await this._appwrite.account.get();
                this.isAuthenticated = true;
                this.isAnonymous = true;
                this._oauthProvider = null;
                try {
                    localStorage.removeItem('manifest:oauth:provider');
                    sessionStorage.removeItem('manifest:oauth:provider');
                } catch (e) {
                    // Ignore
                }

                // Guests are full sessions and can own teams: seed defaults when
                // guestTeams is enabled, otherwise none.
                const cfg = await config.getAppwriteConfig();
                if (cfg?.guestTeams) {
                    await this._loadTeamsAndSeed(cfg);
                } else {
                    this.teams = [];
                    this.currentTeam = null;
                }

                syncStateToStorage(this);
                window.dispatchEvent(new CustomEvent('manifest:auth:anonymous', {
                    detail: { user: this.user }
                }));

                return { success: true, user: this.user };
            } catch (error) {
                this.error = error.message;
                this.isAuthenticated = false;
                this.isAnonymous = false;
                return { success: false, error: error.message };
            } finally {
                this.inProgress = false;
            }
        },

        // Convenience method: request guest session with automatic error handling
        async requestGuest() {
            const result = await this.createGuest();

            // Automatically handle errors
            if (!result.success) {
                this.error = result.error;
            } else {
                this.error = null;
            }

            return result;
        },

        // Logout from current session (works for both guest and authenticated sessions)
        async logout() {
            if (!this._appwrite) {
                return { success: false, error: 'Appwrite not configured' };
            }

            // A ticket kept from a failed guest OTP must not outlive an explicit logout
            this._otpMigrationTicket = null;

            // If not authenticated, nothing to logout from
            if (!this.isAuthenticated) {
                return { success: true };
            }

            this._authEpoch++;
            markVerified(this);
            this.inProgress = true;

            try {
                // Session-bound cleanup (presence delete) runs while the session is valid
                await beforeLogout();

                // Delete current session (works for guest, magic link, and OAuth sessions)
                if (this.session) {
                    await this._appwrite.account.deleteSession(this.session.$id);
                }

                // Clear OAuth provider on logout
                this._oauthProvider = null;
                try {
                    localStorage.removeItem('manifest:oauth:provider');
                    sessionStorage.removeItem('manifest:oauth:provider');
                } catch (e) {
                    // Ignore
                }

                // Clear magic link flags
                this.magicLinkSent = false;
                this.magicLinkExpired = false;

                // Clear OTP flags (email/phone)
                this.otpSent = false;
                this.otpExpired = false;
                this.otpPhrase = null;
                this._otpUserId = null;
                this._otpRecipient = null;

                // Clear teams (stops realtime/polling, discards in-flight lists)
                this._resetTeamsState();

                // Restore to guest state after logout (guest-auto only, and not when
                // already a guest — don't mint a new guest on top).
                let restored = false;
                if (!this.isAnonymous && this._guestAuto && this._createAnonymousSession) {
                    await this._createAnonymousSession();
                    restored = this.isAuthenticated && this.isAnonymous;
                }
                if (!restored) this._clearIdentity();

                syncStateToStorage(this);
                window.dispatchEvent(new CustomEvent('manifest:auth:logout'));
                return { success: true };
            } catch (error) {
                this.error = error.message;
                // If guest-auto is enabled and we were logged out from a non-guest session, try to restore guest
                if (!this.isAnonymous && this._guestAuto && this._createAnonymousSession) {
                    try {
                        await this._createAnonymousSession();
                    } catch (guestError) {
                        // Fall through to clear state
                        this.isAuthenticated = false;
                        this.isAnonymous = false;
                        this.user = null;
                        this.session = null;
                    }
                } else {
                    // Clear auth state completely
                    this.isAuthenticated = false;
                    this.isAnonymous = false;
                    this.user = null;
                    this.session = null;
                }
                // Clear teams on logout error too
                this._resetTeamsState();
                if (!this.isAuthenticated) this._clearIdentity();
                // Expired session (401) is still a logout: scoped data must drop the old rows
                syncStateToStorage(this);
                window.dispatchEvent(new CustomEvent('manifest:auth:logout'));
                return { success: false, error: error.message };
            } finally {
                this.inProgress = false;
            }
        },

        // Clear current session
        async clearSession() {
            if (!this._appwrite) {
                return { success: false, error: 'Appwrite not configured' };
            }

            this._authEpoch++;
            markVerified(this);
            this.inProgress = true;

            try {
                if (this.session) {
                    await beforeLogout();
                    await this._appwrite.account.deleteSession(this.session.$id);
                }

                this.isAuthenticated = false;
                this.isAnonymous = false;
                this.user = null;
                this.session = null;
                this.magicLinkSent = false;
                this.magicLinkExpired = false;
                this.error = null;
                this._oauthProvider = null;

                // Clear teams
                this._resetTeamsState();

                // Clear OAuth provider from storage
                try {
                    localStorage.removeItem('manifest:oauth:provider');
                    sessionStorage.removeItem('manifest:oauth:provider');
                } catch (e) {
                    // Ignore
                }

                syncStateToStorage(this);
                window.dispatchEvent(new CustomEvent('manifest:auth:session-cleared'));
                return { success: true };
            } catch (error) {
                this.error = error.message;
                this.isAuthenticated = false;
                this.isAnonymous = false;
                this.user = null;
                this.session = null;
                this.magicLinkSent = false;
                this.magicLinkExpired = false;
                this._resetTeamsState();
                syncStateToStorage(this);
                window.dispatchEvent(new CustomEvent('manifest:auth:session-cleared'));
                return { success: false, error: error.message };
            } finally {
                this.inProgress = false;
            }
        },

        // Refresh user data
        async refresh() {
            if (!this._appwrite) {
                throw new Error('Appwrite not configured');
            }

            try {
                this.user = await this._appwrite.account.get();
                if (this.isAuthenticated) markVerified(this);
                syncStateToStorage(this);
                return this.user;
            } catch (error) {
                if (!isNoSession(error)) throw error;
                const prevId = shownUserId(this);
                markVerified(this);
                this.isAuthenticated = false;
                this.isAnonymous = false;
                this.user = null;
                this.session = null;
                syncStateToStorage(this);
                if (prevId) {
                    this.teams = [];
                    this.currentTeam = null;
                    window.dispatchEvent(new CustomEvent('manifest:auth:session-cleared'));
                }
                throw error;
            }
        }
    };

    Alpine.store('auth', authStore);
}

// Initialize when Alpine is ready
document.addEventListener('alpine:init', () => {
    try {
        initializeAuthStore();
    } catch (error) {
        // Failed to initialize store
    }
});

// Export store interface
window.ManifestAppwriteAuthStore = {
    initialize: initializeAuthStore
};