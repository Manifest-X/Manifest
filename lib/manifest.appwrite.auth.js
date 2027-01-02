/* manifest.appwrite.auth.js — built from scripts/auth/ */

(function () {

/*  Manifest Appwrite Auth — config resolution
/*  By Andrew Matlock under MIT license
*/

// mnfst:realtime.hub:start
/* Shared Appwrite Realtime hub — ONE Realtime instance (one socket) per tab
   across the data, auth and presences plugins. The first carrier to load
   defines it; the build syncs this block byte-identical into each carrier
   from scripts/snippets/manifest.realtime.hub.js.

   Subscriptions are keyed by a caller-chosen name and ref-counted by
   (channel + canonical server-filter key); server-side realtime queries ride
   per subscription where the instance supports them (verified SDK/server
   contract: see the manifest.data.realtime.js header). Messages are
   classified ONCE — Appwrite sends ~20 event-name variants per change —
   so each handler gets one (action, payload, response) call per message. */
if (!window.ManifestRealtimeHub) {
    window.ManifestRealtimeHub = (function () {
        // Identity events drop the instance memo (the socket re-authenticates
        // as the new session) and re-bind live subscriptions
        const AUTH_EVENTS = ['manifest:auth:login', 'manifest:auth:logout', 'manifest:auth:anonymous', 'manifest:auth:session-cleared', 'manifest:auth:initialized'];

        // One Realtime (one socket) per tab, keyed to the client it wraps
        let realtimeCache = null;
        let realtimeClient = null;
        function acquire(client) {
            if (!client || !window.Appwrite?.Realtime) return null;
            if (!realtimeCache || realtimeClient !== client) {
                realtimeCache = new window.Appwrite.Realtime(client);
                realtimeClient = client;
            }
            return realtimeCache;
        }

        // Map<subKey, { channel, queries, refs, unsubscribe, handlers: Map<name, handler> }>
        const entries = new Map();
        // Map<name, { subKey, channel, token, handler, getFilters, getRealtime }>
        const sources = new Map();
        // Map<name, fn(action, payload, response)> — pre-filters, run once per message per name
        const filters = new Map();
        // Map<name, n> — explicit teardowns; aborts a subscribe in flight
        const tombstones = new Map();
        // Instance the current subscriptions live on
        let activeRealtime = null;

        // Reduce a message's event-name variants to the single most specific
        // action: delete > update (upsert counts: presences) > create
        function classify(events) {
            const list = Array.isArray(events) ? events : (events ? [events] : []);
            let action = null;
            for (const event of list) {
                if (typeof event !== 'string') continue;
                // Verbs match as path segments only — event names embed
                // user-chosen ids (a table named deleted_posts is not a delete)
                const parts = event.split('.');
                if (parts.includes('delete')) return 'delete';
                if (parts.includes('update') || parts.includes('upsert')) action = 'update';
                else if (!action && parts.includes('create')) action = 'create';
            }
            return action;
        }

        // Query-capable Realtime service: detect per instance, never assume
        function supportsQueries(realtime) {
            return !!(realtime && (realtime.pendingSubscribes || realtime.slotToSubscriptionId));
        }

        // (channel, resolved filter set) → stable subscription key; resolved.key
        // is already canonical so equivalent filter sets share one subscription
        function subKeyFor(channel, resolved) {
            if (!resolved || !resolved.key) return channel;
            return `${channel}\u001f${resolved.key}`;
        }

        // Fan one SDK message out, classified once: each registered handler gets
        // ONE (action, payload, response) call per message, after that name's
        // pre-filter (setFilter) — before any merge/dedup work
        function dispatch(subKey, response) {
            const entry = entries.get(subKey);
            if (!entry || !response || !response.events) return;
            const action = classify(response.events);
            if (!action) return;
            let payload = response.payload;
            if (!payload || (!payload.$id && !payload.row)) payload = response;
            for (const [name, handler] of entry.handlers) {
                const filter = filters.get(name);
                if (filter && filter(action, payload, response) === false) continue;
                handler(action, payload, response);
            }
        }

        // subscribe() returns an unsubscribe function (legacy client) or a
        // Promise<RealtimeSubscription> (Realtime service): normalize teardown
        function dropSub(sub) {
            if (typeof sub === 'function') sub();
            else if (sub && typeof sub.unsubscribe === 'function') sub.unsubscribe(); // per-subscription; never risks the shared socket
            else if (sub && typeof sub.close === 'function') sub.close();
        }

        function makeUnsubscriber(result) {
            if (!result || typeof result.then !== 'function') {
                return () => { try { dropSub(result); } catch (e) { /* socket already gone */ } };
            }
            const settled = result.catch(() => null);
            return () => { settled.then(dropSub).catch(() => { /* socket already gone */ }); };
        }

        function sdkSubscribe(realtime, subKey, channel, queries) {
            const cb = response => dispatch(subKey, response);
            const result = (queries && queries.length)
                ? realtime.subscribe(channel, cb, queries)
                : realtime.subscribe(channel, cb);
            return makeUnsubscriber(result);
        }

        // Get or create the shared entry for (channel, filters); registered in the
        // map before the SDK call so an event arriving mid-subscribe already dispatches
        function ensureEntry(realtime, subKey, channel, queries) {
            let entry = entries.get(subKey);
            if (entry) return entry;
            entry = { channel, queries: queries || [], refs: 0, unsubscribe: null, handlers: new Map() };
            entries.set(subKey, entry);
            try {
                entry.unsubscribe = sdkSubscribe(realtime, subKey, channel, queries);
            } catch (error) {
                entries.delete(subKey);
                throw error;
            }
            return entry;
        }

        function removeFromEntry(name, subKey) {
            const entry = entries.get(subKey);
            if (!entry) return;
            entry.handlers.delete(name);
            entry.refs = entry.handlers.size;
            if (entry.refs === 0) {
                entries.delete(subKey);
                if (typeof entry.unsubscribe === 'function') {
                    try { entry.unsubscribe(); } catch (e) { /* socket already gone */ }
                }
            }
        }

        // Drop a name's registration; tear the subscription down when the last one leaves
        function detach(name, token) {
            const cur = sources.get(name);
            if (!cur || (token && cur.token !== token)) return;
            sources.delete(name);
            removeFromEntry(name, cur.subKey);
        }

        // Instance changed (rebuilt on identity change): re-resolve each name's
        // filters ($auth. values are stale) and regroup subscriptions on the new
        // instance. Chained so overlapping rebuilds run in order; superseded stops.
        let syncChain = Promise.resolve();
        function syncInstance(realtime) {
            if (activeRealtime === realtime) return syncChain;
            activeRealtime = realtime;
            syncChain = syncChain
                .then(() => rebindAll(realtime))
                .catch(error => console.error('[Manifest Realtime] Rebind failed:', error));
            return syncChain;
        }

        async function rebindAll(realtime) {
            for (const [, entry] of entries) {
                if (typeof entry.unsubscribe === 'function') {
                    try { entry.unsubscribe(); } catch (e) { /* old instance */ }
                }
            }
            entries.clear();
            const canQuery = supportsQueries(realtime);
            for (const [name, src] of sources) {
                if (activeRealtime !== realtime) return; // superseded by a newer instance
                try {
                    // Inside the try: one source's failing getFilters must not
                    // strand the sources after it unsubscribed
                    const resolved = (canQuery && src.getFilters) ? await src.getFilters() : null;
                    if (activeRealtime !== realtime) return;
                    const subKey = subKeyFor(src.channel, resolved);
                    const entry = ensureEntry(realtime, subKey, src.channel, resolved?.queries);
                    entry.handlers.set(name, src.handler);
                    entry.refs = entry.handlers.size;
                    src.subKey = subKey;
                } catch (error) {
                    console.error('[Manifest Realtime] Failed to re-subscribe channel:', src.channel, error);
                }
            }
        }

        // One SDK subscribe per distinct (channel, filter set); names sharing both
        // share it. getRealtime: async () => instance (re-run on identity rebuilds).
        // isCurrent: false once the requesting load is superseded — skip, never
        // touch a newer entry. getFilters: async () => ({ queries, key }) | null,
        // re-run per (re)subscribe; null → channel-only subscribe. A replaced
        // registration detaches only after the new subscription is live (no event
        // gap); overlap double-delivery is the consumer's dedupe to absorb.
        async function subscribe({ name, channel, onEvent, isCurrent, getFilters, getRealtime }) {
            const epoch = tombstones.get(name) || 0;
            const realtime = getRealtime ? await getRealtime() : null;
            if (isCurrent && !isCurrent()) return null;
            if (!realtime) {
                detach(name);
                return null;
            }
            await syncInstance(realtime);
            if (isCurrent && !isCurrent()) return null;

            const resolved = (supportsQueries(realtime) && getFilters) ? await getFilters() : null;
            if (isCurrent && !isCurrent()) return null;
            // Torn down while resolving: land nothing
            if ((tombstones.get(name) || 0) !== epoch) return null;
            // Instance replaced while resolving (identity rebuild): re-run against the live one
            if (activeRealtime !== realtime) return subscribe({ name, channel, onEvent, isCurrent, getFilters, getRealtime });
            const subKey = subKeyFor(channel, resolved);

            const prev = sources.get(name);
            let entry;
            try {
                entry = ensureEntry(realtime, subKey, channel, resolved?.queries);
            } catch (error) {
                console.error('[Manifest Realtime] Failed to subscribe:', channel, error);
                detach(name);
                return null;
            }
            const token = Symbol(name);
            entry.handlers.set(name, onEvent);
            entry.refs = entry.handlers.size;
            sources.set(name, { subKey, channel, token, handler: onEvent, getFilters, getRealtime });
            if (prev && prev.subKey !== subKey) removeFromEntry(name, prev.subKey);

            return () => detach(name, token);
        }

        // Explicit teardown by name; also aborts a subscribe in flight and
        // drops the name's pre-filter (a replacement re-registers its own)
        function unsubscribe(name) {
            tombstones.set(name, (tombstones.get(name) || 0) + 1);
            filters.delete(name);
            detach(name);
        }

        // Programmatic pre-filter: fn(action, payload, response) runs once per
        // message per name BEFORE the handler; false drops it. null clears.
        function setFilter(name, fn) {
            if (fn == null) filters.delete(name);
            else if (typeof fn === 'function') filters.set(name, fn);
        }

        // Identity events: drop the memo, then re-bind live subscriptions on a
        // fresh instance from any registered source's getter
        if (typeof window !== 'undefined') {
            AUTH_EVENTS.forEach(type => window.addEventListener(type, async () => {
                realtimeCache = null;
                realtimeClient = null;
                if (!sources.size) return;
                try {
                    const src = [...sources.values()].find(s => s.getRealtime);
                    const realtime = src ? await src.getRealtime() : null;
                    if (realtime) syncInstance(realtime);
                } catch (error) {
                    console.error('[Manifest Realtime] Identity rebuild failed:', error);
                }
            }));
        }

        return {
            AUTH_EVENTS,
            acquire,
            subscribe,
            unsubscribe,
            setFilter,
            classify,
            supportsQueries,
            _entries: entries, // Expose for debugging (keyed by channel + filter set)
            _sources: sources
        };
    })();
}
// mnfst:realtime.hub:end

// Reject strings still holding an unresolved ${VAR} — an undefined env var that
// would leak verbatim into an Appwrite HTTP header. Loud-fail instead.
function resolvedOrNull(value, fieldName) {
    if (typeof value !== 'string') return value;
    if (/\$\{[^}]+\}/.test(value)) {
        console.error(`[Manifest Auth] manifest.appwrite.${fieldName} references an undefined env var (${value}). Auth disabled.`);
        return null;
    }
    return value;
}

// Load manifest if not already loaded
async function ensureManifest() {
    if (window.ManifestComponentsRegistry?.manifest) {
        return window.ManifestComponentsRegistry.manifest;
    }
    if (window.__manifestLoaded) {
        return window.__manifestLoaded;
    }

    if (window.__manifestPromise) {
        const shared = await window.__manifestPromise.catch(() => null);
        if (shared) return shared;
    }
    try {
        const manifestUrl = (document.querySelector('link[rel="manifest"]')?.getAttribute('href')) || '/manifest.json';
        window.__manifestPromise = fetch(manifestUrl).then(r => r.json()).then(m => { window.ManifestDataConfig?.interpolateManifest?.(m); return m; });
        return await window.__manifestPromise;
    } catch (error) {
        return null;
    }
}

let memberLimitWarned = false;

// Get Appwrite config from manifest
async function getAppwriteConfig() {
    const manifest = await ensureManifest();
    if (!manifest?.appwrite) {
        return null;
    }

    const appwriteConfig = manifest.appwrite;
    const endpoint = resolvedOrNull(appwriteConfig.endpoint, 'endpoint');
    const projectId = resolvedOrNull(appwriteConfig.projectId, 'projectId');
    // Optional dev key to bypass rate limits in development.
    const devKey = appwriteConfig.devKey ? resolvedOrNull(appwriteConfig.devKey, 'devKey') : undefined;

    if (!endpoint || !projectId) {
        return null;
    }
    // Supplied-but-unresolved devKey: drop the config rather than send a literal ${VAR} header.
    if (appwriteConfig.devKey && devKey === null) {
        return null;
    }

    // Auth methods (defaults to magic + oauth)
    const authMethods = appwriteConfig.auth?.methods || ["magic", "oauth"];

    // Guest sessions: "guest"/"guest-auto" = automatic, "guest-manual" = manual only.
    const guestAuto = authMethods.includes("guest") || authMethods.includes("guest-auto");
    const guestManual = authMethods.includes("guest-manual");
    const hasGuest = guestAuto || guestManual;

    const magicEnabled = authMethods.includes("magic");
    const otpEnabled = authMethods.includes("otp");
    const phoneEnabled = authMethods.includes("phone");
    const oauthEnabled = authMethods.includes("oauth");

    // Teams (presence of teams object enables it)
    const teamsEnabled = !!appwriteConfig.auth?.teams;
    const permanentTeams = appwriteConfig.auth?.teams?.permanent || null; // immutable
    const templateTeams = appwriteConfig.auth?.teams?.template || null; // deletable + reappliable
    const teamsPollInterval = appwriteConfig.auth?.teams?.pollInterval || null; // ms, null = disabled
    // Page size of the framework's own member listings: an integer from 1 to 100, else Appwrite's default (25)
    const rawMemberLimit = appwriteConfig.auth?.teams?.memberLimit;
    let memberLimit = null;
    if (rawMemberLimit !== undefined && rawMemberLimit !== null && rawMemberLimit !== '') {
        const n = typeof rawMemberLimit === 'number' || typeof rawMemberLimit === 'string' ? Number(rawMemberLimit) : NaN;
        if (Number.isInteger(n) && n >= 1 && n <= 100) memberLimit = n;
        else if (!memberLimitWarned) {
            memberLimitWarned = true;
            console.warn('[Manifest Appwrite Auth] auth.teams.memberLimit must be an integer from 1 to 100; using Appwrite\'s default:', rawMemberLimit);
        }
    }
    // Coerce a config boolean that may arrive as an interpolated string. `${VAR}`
    // placeholders resolve to strings, so a bare !! would read "false" as truthy and
    // break per-environment config (e.g. teams.guests via `${PUBLIC_GUESTS}`).
    const toBool = v => typeof v === 'string' ? /^(true|1|yes|on)$/i.test(v.trim()) : !!v;

    const guestTeams = toBool(appwriteConfig.auth?.teams?.guests); // seed default teams for guests
    const rememberTeam = toBool(appwriteConfig.auth?.teams?.remember); // start each signed-in user on their last current team
    // Seed default teams for authenticated (non-anonymous) sessions. Defaults to true
    // (historical behavior). Set teams.authenticated:false with teams.guests:true to make
    // seeding guest-only — e.g. a per-guest sandbox that must never be minted for a
    // signed-in user who already belongs to their real workspace.
    const authenticatedTeams = appwriteConfig.auth?.teams?.authenticated === undefined
        ? true
        : toBool(appwriteConfig.auth.teams.authenticated);

    // Guest upgrade: preserve the anonymous account + teams on sign-in (oauth only;
    // magic links and OTP can't convert anonymous accounts). Defaults to guestTeams.
    const guestUpgrade = appwriteConfig.auth?.guestUpgrade !== undefined
        ? toBool(appwriteConfig.auth.guestUpgrade)
        : guestTeams;

    // Default roles: { "RoleName": ["permission", ...] }
    const permanentRoles = appwriteConfig.auth?.roles?.permanent || null; // not deletable
    const templateRoles = appwriteConfig.auth?.roles?.template || null; // deletable

    // Member roles: permanent + template merged (fallback to legacy memberRoles)
    const memberRoles = permanentRoles || templateRoles
        ? { ...(permanentRoles || {}), ...(templateRoles || {}) }
        : (appwriteConfig.auth?.memberRoles || null);

    // Creator role: memberRoles key the creator gets by default (legacy singular)
    const creatorRole = appwriteConfig.auth?.creatorRole || null;

    // Creator roles (plural): role(s) assigned to the team creator atomically at creation.
    // string | string[] | null; explicit null/[] = owner-only. Wins over creatorRole.
    // Resolves to array (configured) or null (use historical default of first role).
    let creatorRoles = null;
    if (appwriteConfig.auth && Object.prototype.hasOwnProperty.call(appwriteConfig.auth, 'creatorRoles')) {
        const raw = appwriteConfig.auth.creatorRoles;
        creatorRoles = raw == null ? [] : (Array.isArray(raw) ? raw.filter(r => typeof r === 'string') : [raw]).filter(Boolean);
    } else if (creatorRole && memberRoles && memberRoles[creatorRole]) {
        creatorRoles = [creatorRole];
    }

    // Guest migration: deployed Appwrite Function id that carries guest teams to
    // the OTP account (which Appwrite can't convert in place).
    const guestMigrationFunctionId = appwriteConfig.auth?.guestMigration?.functionId || null;

    return {
        endpoint,
        projectId,
        devKey,
        authMethods,
        guest: hasGuest,
        guestAuto: guestAuto,
        guestManual: guestManual,
        anonymous: guestAuto, // back-compat alias
        magic: magicEnabled,
        otp: otpEnabled,
        phone: phoneEnabled,
        oauth: oauthEnabled,
        passkey: authMethods.includes("passkey"),
        teams: teamsEnabled,
        permanentTeams: permanentTeams,
        templateTeams: templateTeams,
        teamsPollInterval: teamsPollInterval,
        memberLimit: memberLimit,
        rememberTeam: rememberTeam,
        guestTeams: guestTeams,
        authenticatedTeams: authenticatedTeams, // seed defaults for authenticated sessions (default true)
        guestUpgrade: guestUpgrade,
        guestMigrationFunctionId: guestMigrationFunctionId,
        memberRoles: memberRoles,
        permanentRoles: permanentRoles,
        templateRoles: templateRoles,
        creatorRole: creatorRole,
        creatorRoles: creatorRoles
    };
}

// Initialize Appwrite client (assumes SDK loaded separately)
let appwriteClient = null;
let appwriteAccount = null;
let appwriteTeams = null;
let appwriteUsers = null;

// Legacy subscribe(channel, cb) surface over the shared realtime hub: auth
// subscriptions (teams/memberships/account) ride the same socket as data and
// presence, ref-counted and re-bound across identity rebuilds.
let authRealtimeAdapter = null;
let authSubSeq = 0;
function getAuthRealtimeAdapter() {
    if (!window.Appwrite?.Realtime || !window.ManifestRealtimeHub) return null;
    if (authRealtimeAdapter) return authRealtimeAdapter;
    const hub = window.ManifestRealtimeHub;
    const getRealtime = async () => {
        const services = await getAppwriteClient();
        return services?.client ? hub.acquire(services.client) : null;
    };
    authRealtimeAdapter = {
        subscribe(channel, callback) {
            // Unique per call: two subscriptions to one channel keep separate
            // handlers/teardowns (the subKey ref-count still shares the socket sub)
            const name = `auth:${channel}:${++authSubSeq}`;
            hub.subscribe({
                name,
                channel,
                getRealtime,
                // Callers parse response.events themselves; the hub already
                // classified, so this fires once per message
                onEvent: (action, payload, response) => callback(response)
            }).catch(error => console.error('[Manifest Auth] Realtime subscribe failed:', channel, error));
            return () => hub.unsubscribe(name);
        }
    };
    return authRealtimeAdapter;
}

// Language codes Appwrite takes, compared exactly; it ignores any other
const APPWRITE_LOCALES = new Set('af ar-ae ar-bh ar-dz ar-eg ar-iq ar-jo ar-kw ar-lb ar-ly ar-ma ar-om ar-qa ar-sa ar-sy ar-tn ar-ye as az be bg bh bn bs ca cs cy da de de-at de-ch de-li de-lu el en en-au en-bz en-ca en-gb en-ie en-jm en-nz en-tt en-us en-za eo es es-ar es-bo es-cl es-co es-cr es-do es-ec es-gt es-hn es-mx es-ni es-pa es-pe es-pr es-py es-sv es-uy es-ve et eu fa fi fo fr fr-be fr-ca fr-ch fr-lu ga gd he hi hr hu id is it it-ch ja ji ko ku lt lv mk ml ms mt nb ne nl nl-be nn no pa pl pt pt-br rm ro ro-md ru ru-md sb sk sl sq sr sv sv-fi th tn tr ts ua ur ve vi xh zh-cn zh-hk zh-sg zh-tw zu'.split(' '));
const LOCALE_HEADER = 'X-Appwrite-Locale';

// Appwrite's own spellings of Ukrainian and Yiddish
const LOCALE_ALIASES = { uk: 'ua', yi: 'ji' };

// "pt-BR" → "pt-br", "fr-SN" → "fr", "zh" → "zh-cn"; a language Appwrite lacks → null
function toAppwriteLocale(lang) {
    try {
        const locale = new Intl.Locale(String(lang || '').trim().replace(/_/g, '-'));
        const base = LOCALE_ALIASES[locale.language] || locale.language;
        return [`${base}-${locale.region}`, base, `${base}-${locale.maximize().region}`]
            .map(code => code.toLowerCase())
            .find(code => APPWRITE_LOCALES.has(code)) || null;
    } catch {
        return null;
    }
}

// Emails come in the page's language: <html lang>, which the localization module keeps current
function syncLocale() {
    const headers = appwriteClient?.headers;
    // A language the site chose with the SDK's setLocale stays
    if (!headers || appwriteClient.config?.locale) return;
    const code = toAppwriteLocale(document.documentElement?.lang);
    if (code) headers[LOCALE_HEADER] = code;
    else delete headers[LOCALE_HEADER];
}

async function createAppwriteClient() {
    const config = await getAppwriteConfig();
    if (!config) return;

    const client = new window.Appwrite.Client()
        .setEndpoint(config.endpoint)
        .setProject(config.projectId);

    // Dev key header bypasses rate limits in development.
    if (config.devKey) {
        client.headers['X-Appwrite-Dev-Key'] = config.devKey;
    }

    appwriteAccount = new window.Appwrite.Account(client);
    appwriteTeams = new window.Appwrite.Teams(client);

    if (window.Appwrite.Users) {
        appwriteUsers = new window.Appwrite.Users(client);
    }

    appwriteClient = client;
    syncLocale();
    if (document.documentElement && typeof MutationObserver === 'function') {
        new MutationObserver(syncLocale).observe(document.documentElement, { attributes: true, attributeFilter: ['lang'] });
    }
}

// Calls made before the client exists share one creation; a failed one is retried by the next call
let appwriteClientCreation = null;

async function getAppwriteClient() {
    if (!window.Appwrite || !window.Appwrite.Client || !window.Appwrite.Account) {
        return null;
    }

    if (!appwriteClient) {
        if (!appwriteClientCreation) {
            appwriteClientCreation = createAppwriteClient().finally(() => { appwriteClientCreation = null; });
        }
        await appwriteClientCreation;
        if (!appwriteClient) return null;
    }

    return {
        client: appwriteClient,
        account: appwriteAccount,
        teams: appwriteTeams,
        users: appwriteUsers,
        functions: window.Appwrite?.Functions ? new window.Appwrite.Functions(appwriteClient) : null,
        realtime: getAuthRealtimeAdapter() // shared-socket hub adapter, never a second Realtime
    };
}

// Export configuration interface
window.ManifestAppwriteAuthConfig = {
    getAppwriteConfig,
    getAppwriteClient,
    ensureManifest
};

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

/* Auth main */

// Initialize auth plugin - orchestrates all modules
let _pluginInitializing = false;
let _initHandled = false;
async function initializeAppwriteAuthPlugin() {
    if (_pluginInitializing) {
        return;
    }

    // Wait for dependencies
    if (!window.ManifestAppwriteAuthConfig) {
        return;
    }

    if (typeof Alpine === 'undefined') {
        return;
    }

    _pluginInitializing = true;

    // Wait for store to be ready
    const waitForStore = () => {
        const store = Alpine.store('auth');
        if (store) {
            // Initialize store first
            if (!store._initialized && !store._initializing) {
                store.init();
            }

            // After store init, process callbacks and validate config
            const handleInitialized = async () => {
                const callbacks = window.ManifestAppwriteAuthCallbacks;
                const callbackInfo = callbacks ? callbacks.detect() : null;
                const returning = !!callbackInfo && !!(callbackInfo.hasCallback || callbackInfo.hasExpired || callbackInfo.oauthError);
                store._callbackPending = returning;
                // Store methods this work calls attach on the other modules' 100 ms timers: wait briefly for them
                const needed = [];
                if (store._guestAuto) needed.push('_createAnonymousSession');
                if (callbackInfo?.hasCallback && !callbackInfo.isOAuth) needed.push(callbackInfo.isTeamInvite ? 'acceptInvite' : 'handleMagicLinkCallback');
                const missing = () => needed.filter(name => typeof store[name] !== 'function');
                for (let i = 0; i < 40 && missing().length; i++) {
                    await new Promise(r => setTimeout(r, 50));
                }
                if (missing().length) console.warn('[Manifest Appwrite Auth] Auth modules not ready after init:', missing().join(', '));
                // Validate role configuration if roles module is loaded
                if (store.validateRoleConfig) {
                    const validation = await store.validateRoleConfig();
                    if (!validation.valid) {
                        // Invalid role configuration
                    } else if (validation.warnings && validation.warnings.length > 0) {
                        // Validation warnings
                    }
                }

                // Process callbacks after store is initialized
                if (returning) {
                    await callbacks.process(callbackInfo);
                }
            };
            const onInitialized = async () => {
                if (_initHandled) return;
                _initHandled = true;
                try {
                    await handleInitialized();
                } catch (error) {
                    console.warn('[Manifest Appwrite Auth] Work after init failed:', error);
                }
                store._callbackPending = false;
                store._ensureGuest();
            };
            // Init may have finished inside the start delay
            if (store._initAnnounced) onInitialized();
            else window.addEventListener('manifest:auth:initialized', onInitialized, { once: true });

            _pluginInitializing = false;
        } else {
            setTimeout(waitForStore, 50);
        }
    };

    // Start waiting after a short delay
    setTimeout(waitForStore, 150);
}

// Handle initialization
if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => {
        if (window.Alpine) initializeAppwriteAuthPlugin();
    });
}

document.addEventListener('alpine:init', initializeAppwriteAuthPlugin);

// Export main interface
window.ManifestAppwriteAuth = {
    initialize: initializeAppwriteAuthPlugin
};

/* Auth frontend */

// Initialize $auth magic method
function initializeAuthMagic() {
    if (typeof Alpine === 'undefined') {
        return false;
    }

    // Add $auth magic method (like $locale, $colors)
    Alpine.magic('auth', () => {
        const store = Alpine.store('auth');
        if (!store) {
            return {};
        }

        return new Proxy({}, {
            get(target, prop) {
                // Handle special keys
                if (prop === Symbol.iterator || prop === 'then' || prop === 'catch' || prop === 'finally') {
                    return undefined;
                }

                // Direct store property access
                if (prop in store) {
                    const value = store[prop];
                    // If it's a function, bind it to store context
                    if (typeof value === 'function') {
                        return value.bind(store);
                    }
                    // Non-function value that should be a convenience method → store was recreated
                    if (typeof prop === 'string') {
                        const convenienceMethodNames = [
                            'isCreatingTeam', 'isUpdatingTeam', 'isDeletingTeam', 'isInvitingMember',
                            'isUpdatingMember', 'isDeletingMember', 'createTeamFromName', 'updateCurrentTeamName',
                            'inviteToCurrentTeam', 'viewTeam', 'isCurrentTeamOwner', 'isTeamDeletable',
                            'isTeamRenamable', 'hasTeamPermission', 'hasTeamPermissionSync', 'canManageRoles',
                            'canInviteMembers', 'canUpdateMembers', 'canRemoveMembers', 'canRenameTeam',
                            'canDeleteTeam', 'isRoleDeletable', 'isRoleBeingEdited', 'getCurrentTeamRoles',
                            'getUserRole', 'getUserRoles', 'getAllAvailablePermissions',
                            'isActionDisabled', 'isInviteRoleSelected', 'teamCreatedAt', 'teamUpdatedAt',
                            'getMemberDisplayName', 'getMemberEmail'
                        ];

                        if (convenienceMethodNames.includes(prop)) {
                            // Reinitialize synchronously, then re-check
                            if (window.ManifestAppwriteAuthTeamsConvenience && window.ManifestAppwriteAuthTeamsConvenience.initialize) {
                                try {
                                    window.ManifestAppwriteAuthTeamsConvenience.initialize();
                                    const reinitializedValue = store[prop];
                                    if (typeof reinitializedValue === 'function') {
                                        return reinitializedValue.bind(store);
                                    }
                                } catch (error) {
                                    // Failed to reinitialize, continue to fallback
                                }
                            }
                            // Safe fallbacks while methods reinitialize
                            if (prop.startsWith('is') || prop.startsWith('can') || prop.startsWith('has')) {
                                return () => false;
                            }
                            if (prop.startsWith('getAll')) {
                                return () => Promise.resolve([]);
                            }
                            if (prop.startsWith('get')) {
                                return () => null;
                            }
                            return () => ({ success: false, error: 'Method not initialized' });
                        }
                    }
                    // Hand back the real value — no placeholder. A signed-out
                    // user is null, not a stand-in object: `?.`, `||` and typeof
                    // must all behave. Templates use `$auth.user?.email`; Alpine
                    // renders undefined as ''.
                    return value;
                }

                // Missing property: reinitialize known convenience methods (guards post-idle errors)
                const convenienceMethodNames = [
                    'isCreatingTeam', 'isUpdatingTeam', 'isDeletingTeam', 'isInvitingMember',
                    'isUpdatingMember', 'isDeletingMember', 'createTeamFromName', 'updateCurrentTeamName',
                    'inviteToCurrentTeam', 'viewTeam', 'isCurrentTeamOwner', 'isTeamDeletable',
                    'isTeamRenamable', 'hasTeamPermission', 'hasTeamPermissionSync', 'canManageRoles',
                    'canInviteMembers', 'canUpdateMembers', 'canRemoveMembers', 'canRenameTeam',
                    'canDeleteTeam', 'isRoleDeletable', 'isRoleBeingEdited', 'getCurrentTeamRoles',
                    'getUserRole', 'getUserRoles', 'getAllAvailablePermissions',
                    'isActionDisabled', 'isInviteRoleSelected', 'teamCreatedAt', 'teamUpdatedAt',
                    'getMemberDisplayName', 'getMemberEmail'
                ];

                if (typeof prop === 'string' && convenienceMethodNames.includes(prop)) {
                    const currentStore = Alpine.store('auth');
                    if (currentStore && (!currentStore[prop] || typeof currentStore[prop] !== 'function')) {
                        // Method is missing, try to reinitialize convenience methods
                        if (window.ManifestAppwriteAuthTeamsConvenience && window.ManifestAppwriteAuthTeamsConvenience.initialize) {
                            try {
                                window.ManifestAppwriteAuthTeamsConvenience.initialize();
                                // After reinitialization, check if the property now exists
                                const reinitializedStore = Alpine.store('auth');
                                if (reinitializedStore && prop in reinitializedStore) {
                                    const reinitializedValue = reinitializedStore[prop];
                                    if (typeof reinitializedValue === 'function') {
                                        return reinitializedValue.bind(reinitializedStore);
                                    }
                                    return reinitializedValue;
                                }
                            } catch (error) {
                                // Failed to reinitialize, continue to fallback
                            }
                        }
                    }
                    // Safe fallback for convenience methods that failed to reinitialize
                    if (prop.startsWith('is') || prop.startsWith('can') || prop.startsWith('has')) {
                        return () => false;
                    }
                    if (prop.startsWith('getAll')) {
                        return () => Promise.resolve([]);
                    }
                    if (prop.startsWith('get') || prop.startsWith('team')) {
                        return () => null;
                    }
                    return () => ({ success: false, error: 'Method not initialized' });
                }

                // Special handling for computed properties
                if (prop === 'method') {
                    return store.getMethod();
                }

                if (prop === 'provider') {
                    // getProvider() is synchronous but may trigger async fetch in background
                    return store.getProvider();
                }

                // Unknown property — undefined, same as any other object.
                return undefined;
            },
            set(target, prop, value) {
                // Forward assignments to the store for two-way binding (x-model)
                if (prop in store) {
                    store[prop] = value;
                    return true;
                }
                // Allow setting new properties (though they won't persist)
                target[prop] = value;
                return true;
            }
        });
    });

    return true;
}

// Handle both DOMContentLoaded and alpine:init
if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => {
        if (window.Alpine) {
            initializeAuthMagic();
        }
    });
}

document.addEventListener('alpine:init', () => {
    try {
        initializeAuthMagic();
    } catch (error) {
        // Failed to initialize magic method
    }
});

// Also try immediately if Alpine is already available
if (typeof Alpine !== 'undefined') {
    try {
        initializeAuthMagic();
    } catch (error) {
        // Alpine might not be fully initialized yet, that's okay
    }
}

// Export magic interface
window.ManifestAppwriteAuthMagic = {
    initialize: initializeAuthMagic
};

/* Auth teams - Core operations */

// Add core team methods to auth store
function initializeTeamsCore() {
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
        if (store && !store.createTeam) {
            // Team creation
            store.createTeam = async function (teamId, name, roles = []) {
                if (!this._appwrite) {
                    this._appwrite = await config.getAppwriteClient();
                }
                if (!this._appwrite) {
                    return { success: false, error: 'Appwrite not configured' };
                }

                // Check if teams are enabled
                const appwriteConfig = await config.getAppwriteConfig();
                if (appwriteConfig && !appwriteConfig.teams) {
                    return { success: false, error: 'Teams are not enabled' };
                }

                if (!this.isAuthenticated) {
                    return { success: false, error: 'You must be signed in to create a team' };
                }

                // Set operation-specific loading state
                this._creatingTeam = true;
                this.error = null;

                try {
                    // Generate unique teamId if not provided
                    let finalTeamId = teamId;
                    if (!finalTeamId) {
                        if (window.Appwrite && window.Appwrite.ID && window.Appwrite.ID.unique) {
                            finalTeamId = window.Appwrite.ID.unique();
                        } else {
                            finalTeamId = 'team_' + Date.now() + '_' + Math.random().toString(36).substr(2, 9);
                        }
                    }

                    // Determine initial roles for team creator
                    let creatorRoles = roles;
                    if (creatorRoles.length === 0) {
                        const memberRoles = appwriteConfig?.memberRoles;
                        const configuredCreatorRoles = appwriteConfig?.creatorRoles; // array | null

                        if (Array.isArray(configuredCreatorRoles)) {
                            // Explicitly configured via auth.creatorRoles (or legacy creatorRole).
                            // An empty array means "owner-only" — the creator holds just
                            // Appwrite's intrinsic owner, with no template role assigned.
                            creatorRoles = configuredCreatorRoles.length ? configuredCreatorRoles.slice() : ['owner'];
                        } else if (memberRoles && Object.keys(memberRoles).length > 0) {
                            // No creatorRole specified, find role with all owner permissions or use first
                            let foundRole = null;
                            for (const [roleName, permissions] of Object.entries(memberRoles)) {
                                if (this.roleHasAllOwnerPermissions && await this.roleHasAllOwnerPermissions(roleName)) {
                                    foundRole = roleName;
                                    break;
                                }
                            }
                            // If no role has all permissions, use first role
                            creatorRoles = [foundRole || Object.keys(memberRoles)[0]];
                        } else {
                            // No memberRoles defined - use Appwrite default (owner)
                            creatorRoles = ['owner'];
                        }
                    }

                    // Normalize custom roles for Appwrite (add "owner" if needed)
                    if (this.normalizeRolesForAppwrite) {
                        creatorRoles = await this.normalizeRolesForAppwrite(creatorRoles);
                    }

                    const result = await this._appwrite.teams.create(finalTeamId, name, creatorRoles);

                    // Apply default roles to the newly created team
                    if (window.ManifestAppwriteAuthTeamsRolesDefaults && this.ensureDefaultRoles) {
                        await this.ensureDefaultRoles(finalTeamId);
                    }

                    // Refresh teams list
                    await this.listTeams();

                    return { success: true, team: result };
                } catch (error) {
                    this.error = error.message;
                    return { success: false, error: error.message };
                } finally {
                    this._creatingTeam = false;
                }
            };

            // List user's teams
            store.listTeams = async function (queries = [], search = '', { prefetched = null, prefetchedMembers = null } = {}) {
                if (!this._appwrite) {
                    this._appwrite = await config.getAppwriteClient();
                }
                if (!this._appwrite) {
                    return { success: false, error: 'Appwrite not configured' };
                }

                if (!this.isAuthenticated) {
                    console.warn('[Manifest Appwrite Auth] listTeams: User not authenticated');
                    return { success: false, error: 'You must be signed in to list teams' };
                }

                // Answer for this identity only: a reset or identity change discards it
                const owner = this.user?.$id || null;
                const generation = this._teamsEpoch;
                const stale = () => !this.isAuthenticated || (this.user?.$id || null) !== owner || this._teamsEpoch !== generation;
                const discarded = { success: false, error: 'Identity changed during team load', stale: true };

                try {
                    const params = {
                        queries: queries
                    };
                    if (search && search.trim().length > 0) {
                        params.search = search;
                    }
                    // Boot prefetch: only for this identity and epoch, once; a failed or superseded one falls through to a fresh list
                    let result = null;
                    if (prefetched && !prefetched.used && Array.isArray(queries) && queries.length === 0 && !params.search
                        && prefetched.userId === owner && prefetched.teamsEpoch === generation && prefetched.authEpoch === this._authEpoch) {
                        prefetched.used = true;
                        // A hung prefetch is abandoned after a bounded wait; its late answer is ignored
                        let timer;
                        const early = await Promise.race([prefetched.request, new Promise(r => { timer = setTimeout(() => r({ timedOut: true }), this._prefetchWaitMs ?? 3000); })]);
                        clearTimeout(timer);
                        if (stale()) return discarded;
                        if (!early.timedOut && !early.error && early.value && prefetched.authEpoch === this._authEpoch) result = early.value;
                    }
                    if (!result) result = await this._appwrite.teams.list(params);
                    if (stale()) return discarded;

                    // Update store with teams
                    this.teams = result.teams || [];

                    // Update currentTeam if it exists and was updated
                    if (this.currentTeam && this.currentTeam.$id) {
                        const updatedCurrentTeam = this.teams?.find(t => t.$id === this.currentTeam.$id);
                        if (updatedCurrentTeam) {
                            // Only update if name changed (to avoid unnecessary reactivity triggers)
                            if (updatedCurrentTeam.name !== this.currentTeam.name) {
                                this.currentTeam = { ...updatedCurrentTeam };
                            }
                        }
                    }

                    // Cache immutable status for all teams (if defaults module is loaded)
                    if (window.ManifestAppwriteAuthTeamsDefaults && this.isTeamImmutable) {
                        for (const team of this.teams) {
                            if (!this._teamImmutableCache[team.$id]) {
                                const immutable = await this.isTeamImmutable(team.$id);
                                if (stale()) return discarded;
                                this._teamImmutableCache[team.$id] = immutable;
                            }
                        }
                    }

                    // Load deleted template teams (if defaults module is loaded)
                    if (window.ManifestAppwriteAuthTeamsDefaults && this.getDeletedTemplateTeams) {
                        const deletedTemplateTeams = await this.getDeletedTemplateTeams();
                        if (stale()) return discarded;
                        this.deletedTemplateTeams = deletedTemplateTeams;
                    }

                    // Clean up duplicate default teams (permanent/template) if any exist
                    if (window.ManifestAppwriteAuthTeamsDefaults && this.cleanupDuplicateDefaultTeams) {
                        const cleanupResult = await this.cleanupDuplicateDefaultTeams();
                        if (stale()) return discarded;
                        if (cleanupResult.cleaned > 0) {
                            if (cleanupResult.errors && cleanupResult.errors.length > 0) {
                                console.warn('[Manifest Appwrite Auth] Some duplicate teams could not be deleted:', cleanupResult.errors);
                            }
                            // Refresh teams list after cleanup
                            if (this.listTeams) {
                                await this.listTeams();
                            }
                            if (stale()) return discarded;
                        }
                    }

                    // Load deleted template roles for current team (if roles defaults module is loaded)
                    if (this.currentTeam && this.currentTeam.$id && window.ManifestAppwriteAuthTeamsRolesDefaults && this.getDeletedTemplateRoles) {
                        const rolesTeamId = this.currentTeam.$id;
                        const deletedTemplateRoles = await this.getDeletedTemplateRoles(rolesTeamId);
                        if (stale()) return discarded;
                        // Another team may have been viewed meanwhile; its own load owns this
                        if (this.currentTeam?.$id === rolesTeamId) this.deletedTemplateRoles = deletedTemplateRoles;
                    }

                    // Set currentTeam to first default team if available and not already set
                    if (!this.currentTeam && this.teams.length > 0) {
                        const appwriteConfig = await config.getAppwriteConfig();
                        const hasDefaultTeams = (appwriteConfig?.permanentTeams && Array.isArray(appwriteConfig.permanentTeams) && appwriteConfig.permanentTeams.length > 0) ||
                            (appwriteConfig?.templateTeams && Array.isArray(appwriteConfig.templateTeams) && appwriteConfig.templateTeams.length > 0);

                        if (stale()) return discarded;
                        // A team the app viewed during these awaits wins over the default pick
                        const startTeam = this._startTeam ? this._startTeam(appwriteConfig, this.teams) : null;
                        if (startTeam) {
                            if (!this.currentTeam) this.currentTeam = startTeam;
                        } else if (hasDefaultTeams && window.ManifestAppwriteAuthTeamsDefaults && this.getDefaultTeams) {
                            const defaultTeams = await this.getDefaultTeams();
                            if (stale()) return discarded;
                            if (!this.currentTeam) this.currentTeam = defaultTeams.length > 0 ? defaultTeams[0] : this.teams[0];
                        } else if (!this.currentTeam) {
                            this.currentTeam = this.teams[0];
                        }
                        if (this._rememberTeam) this._rememberTeam(this.currentTeam);
                    }

                    // Auto-load memberships for current team (if members module is loaded)
                    if (this.currentTeam && this.currentTeam.$id && window.ManifestAppwriteAuthTeamsMembers && this.listMemberships) {
                        // Written only while that team is still current: a viewTeam meanwhile owns the list
                        const membersTeamId = this.currentTeam.$id;
                        try {
                            const membershipsResult = prefetchedMembers
                                ? await this.listMemberships(membersTeamId, [], '', { prefetched: prefetchedMembers })
                                : await this.listMemberships(membersTeamId);
                            if (stale()) return discarded;
                            if (membershipsResult.success && this.currentTeam?.$id === membersTeamId) {
                                this.currentTeamMemberships = membershipsResult.memberships || [];
                            }
                        } catch (error) {
                            // Silently handle errors (e.g., team was deleted)
                            // listMemberships already handles "team not found" gracefully
                            if (stale()) return discarded;
                            if (this.currentTeam?.$id === membersTeamId) this.currentTeamMemberships = [];
                        }
                    }

                    // Start teams realtime subscription if available (only if not already subscribed)
                    // Also skip if we're in the middle of a realtime-triggered refresh
                    // Check for any truthy value (function, object, or true flag)
                    if (!this._teamsRealtimeUnsubscribe && !this._teamsRealtimeSubscribing) {
                        const appwriteConfig = await config.getAppwriteConfig();
                        if (stale()) return discarded;
                        if (this._appwrite?.realtime && this.startTeamsRealtime) {
                            this.startTeamsRealtime();
                        } else if (appwriteConfig?.teamsPollInterval && typeof appwriteConfig.teamsPollInterval === 'number' && appwriteConfig.teamsPollInterval > 0) {
                            // Fallback to polling if realtime not available
                            console.warn('[Manifest Appwrite Auth] Realtime not available, falling back to polling');
                            if (this.startTeamsPolling) {
                                this.startTeamsPolling(appwriteConfig.teamsPollInterval);
                            }
                        }
                    }

                    return { success: true, teams: result.teams || [], total: result.total || 0 };
                } catch (error) {
                    if (stale()) return discarded;
                    this.error = error.message;
                    return { success: false, error: error.message };
                }
            };

            // Get team by ID
            store.getTeam = async function (teamId) {
                if (!this._appwrite) {
                    this._appwrite = await config.getAppwriteClient();
                }
                if (!this._appwrite) {
                    return { success: false, error: 'Appwrite not configured' };
                }

                if (!this.isAuthenticated) {
                    return { success: false, error: 'You must be signed in to get team details' };
                }

                try {
                    const result = await this._appwrite.teams.get({
                        teamId: teamId
                    });

                    return { success: true, team: result };
                } catch (error) {
                    this.error = error.message;
                    return { success: false, error: error.message };
                }
            };

            // Update team name
            store.updateTeamName = async function (teamId, name) {
                if (!this._appwrite) {
                    this._appwrite = await config.getAppwriteClient();
                }
                if (!this._appwrite) {
                    return { success: false, error: 'Appwrite not configured' };
                }

                if (!this.isAuthenticated) {
                    return { success: false, error: 'You must be signed in to update team name' };
                }

                if (!teamId) {
                    return { success: false, error: 'Team ID is required' };
                }

                if (!name || !name.trim()) {
                    return { success: false, error: 'Team name is required' };
                }

                // Set operation-specific loading state
                this._updatingTeam = teamId;
                this.error = null;

                // Optimistically update the UI immediately
                const trimmedName = name.trim();
                const teamIndex = this.teams?.findIndex(t => t.$id === teamId);
                if (teamIndex !== undefined && teamIndex >= 0 && this.teams) {
                    // Optimistically update teams array
                    this.teams = [
                        ...this.teams.slice(0, teamIndex),
                        { ...this.teams[teamIndex], name: trimmedName },
                        ...this.teams.slice(teamIndex + 1)
                    ];
                }

                // Optimistically update currentTeam if it's the team being updated
                if (this.currentTeam && this.currentTeam.$id === teamId) {
                    this.currentTeam = { ...this.currentTeam, name: trimmedName };
                }

                try {
                    const result = await this._appwrite.teams.updateName(teamId, trimmedName);

                    // Use the result directly (it has the updated name from Appwrite)
                    const updatedTeam = result;

                    // Refresh teams list (this will update the teams array with server data)
                    await this.listTeams();

                    // Update currentTeam reference if it was the updated team
                    // Reassign the entire object to trigger Alpine reactivity
                    if (this.currentTeam && this.currentTeam.$id === teamId) {
                        // Use the result from Appwrite, or find it from the refreshed teams list
                        const refreshedTeam = this.teams?.find(t => t.$id === teamId) || updatedTeam;

                        if (refreshedTeam) {
                            // Force Alpine reactivity by creating a new object reference
                            // Alpine needs to see a new reference to trigger updates
                            this.currentTeam = { ...refreshedTeam };

                            // Also update the teams array reference in case it's being watched
                            const refreshedTeamIndex = this.teams?.findIndex(t => t.$id === teamId);
                            if (refreshedTeamIndex !== undefined && refreshedTeamIndex >= 0 && this.teams) {
                                // Create new array to trigger reactivity
                                this.teams = [
                                    ...this.teams.slice(0, refreshedTeamIndex),
                                    { ...refreshedTeam },
                                    ...this.teams.slice(refreshedTeamIndex + 1)
                                ];
                            }

                            // Use Alpine's nextTick if available to ensure reactivity is triggered
                            if (typeof Alpine !== 'undefined' && Alpine.nextTick) {
                                Alpine.nextTick(() => {
                                    // Ensure the update is visible, unless another team was viewed meanwhile
                                    if (this.currentTeam?.$id === teamId) this.currentTeam = refreshedTeam;
                                });
                            }
                        }
                    }

                    return { success: true, team: updatedTeam };
                } catch (error) {
                    // Revert optimistic update on error
                    const revertTeamIndex = this.teams?.findIndex(t => t.$id === teamId);
                    if (revertTeamIndex !== undefined && revertTeamIndex >= 0 && this.teams) {
                        // Find original team name from teams list (before optimistic update)
                        // Since we already refreshed, we need to reload to get the original
                        await this.listTeams();
                    }

                    // Revert currentTeam if it was updated
                    if (this.currentTeam && this.currentTeam.$id === teamId) {
                        const originalTeam = this.teams?.find(t => t.$id === teamId);
                        if (originalTeam) {
                            this.currentTeam = { ...originalTeam };
                        }
                    }

                    this.error = error.message;
                    return { success: false, error: error.message };
                } finally {
                    this._updatingTeam = null;
                }
            };

            // Delete team
            store.deleteTeam = async function (teamId) {
                if (!this._appwrite) {
                    this._appwrite = await config.getAppwriteClient();
                }
                if (!this._appwrite) {
                    return { success: false, error: 'Appwrite not configured' };
                }

                if (!this.isAuthenticated) {
                    return { success: false, error: 'You must be signed in to delete a team' };
                }

                // Check if team is immutable
                if (this.isTeamImmutable) {
                    const isImmutable = await this.isTeamImmutable(teamId);
                    if (isImmutable) {
                        return { success: false, error: 'This team cannot be deleted' };
                    }
                }

                // Set operation-specific loading state
                this._deletingTeam = teamId;
                this.error = null;

                // Get team name before deletion (for tracking)
                const team = this.teams?.find(t => t.$id === teamId);
                const teamName = team?.name;

                // Optimistically remove team from UI immediately
                if (this.teams && Array.isArray(this.teams)) {
                    this.teams = this.teams.filter(t => t.$id !== teamId);
                }

                // Clear current team if it was deleted (before refreshing list to avoid loading memberships for deleted team)
                if (this.currentTeam && this.currentTeam.$id === teamId) {
                    this.currentTeam = null;
                    this.currentTeamMemberships = [];

                    // Select the first available team if any remain
                    if (this.teams && this.teams.length > 0) {
                        const remainingTeam = this.teams[0];
                        if (remainingTeam && this.viewTeam) {
                            // Don't await - let it happen in background
                            this.viewTeam(remainingTeam).catch(() => { });
                        } else if (remainingTeam) {
                            this.currentTeam = remainingTeam;
                            if (this._rememberTeam) this._rememberTeam(remainingTeam);
                        }
                    }
                }

                try {
                    await this._appwrite.teams.delete({
                        teamId: teamId
                    });

                    // Track deleted template team (don't recreate it, but allow reapplying)
                    if (teamName && window.ManifestAppwriteAuthTeamsDefaults) {
                        const config = await window.ManifestAppwriteAuthConfig.getAppwriteConfig();
                        if (config?.templateTeams && Array.isArray(config.templateTeams)) {
                            const resolvePersonalTeamName = window.ManifestAppwriteAuthTeamsDefaults.resolvePersonalTeamName;
                            // Check if this was a template team
                            for (const nameConfig of config.templateTeams) {
                                const resolvedName = await resolvePersonalTeamName(nameConfig);
                                if (resolvedName === teamName) {
                                    // Store deletion in localStorage (keyed by user ID)
                                    try {
                                        const userId = this.user?.$id;
                                        if (userId) {
                                            const key = `manifest:deleted-teams:${userId}`;
                                            const deleted = JSON.parse(localStorage.getItem(key) || '[]');
                                            if (!deleted.includes(teamName)) {
                                                deleted.push(teamName);
                                                localStorage.setItem(key, JSON.stringify(deleted));
                                            }
                                        }
                                    } catch (e) {
                                        console.warn('[Manifest Appwrite Auth] Failed to track deleted team:', e);
                                    }
                                    break;
                                }
                            }
                        }
                    }

                    // Refresh teams list to ensure consistency (but UI already updated optimistically)
                    await this.listTeams();

                    return { success: true };
                } catch (error) {
                    // Revert optimistic update on error - reload teams list
                    await this.listTeams();

                    // Restore currentTeam if it was the deleted team
                    if (!this.currentTeam && teamId) {
                        const restoredTeam = this.teams?.find(t => t.$id === teamId);
                        if (restoredTeam && this.viewTeam) {
                            await this.viewTeam(restoredTeam);
                        } else if (restoredTeam) {
                            this.currentTeam = restoredTeam;
                            if (this._rememberTeam) this._rememberTeam(restoredTeam);
                        }
                    }

                    this.error = error.message;
                    return { success: false, error: error.message };
                } finally {
                    this._deletingTeam = null;
                }
            };

            // Duplicate team
            store.duplicateTeam = async function (teamId, options = {}) {
                const { newName, copyMembers = false, copyRoles = false } = options;

                if (!this._appwrite) {
                    this._appwrite = await config.getAppwriteClient();
                }
                if (!this._appwrite) {
                    return { success: false, error: 'Appwrite not configured' };
                }

                if (!this.isAuthenticated) {
                    return { success: false, error: 'You must be signed in to duplicate a team' };
                }

                // Get the original team
                const originalTeam = this.teams?.find(t => t.$id === teamId);
                if (!originalTeam) {
                    return { success: false, error: 'Team not found' };
                }

                // Determine new team name
                let finalName = newName;
                if (!finalName) {
                    finalName = `${originalTeam.name} copy`;
                }

                // Set operation-specific loading state
                this._duplicatingTeam = teamId;
                this.error = null;

                try {
                    // Create new team with same roles as creator (if copyRoles is true)
                    let creatorRoles = [];
                    if (copyRoles && this._listAllMemberships) {
                        // Get memberships to find creator's roles
                        const membershipsResult = await this._listAllMemberships(teamId);
                        if (membershipsResult.success && membershipsResult.memberships) {
                            // Find current user's membership
                            const currentUserMembership = membershipsResult.memberships.find(
                                m => m.userId === this.user?.$id
                            );
                            if (currentUserMembership && currentUserMembership.roles) {
                                creatorRoles = Array.isArray(currentUserMembership.roles)
                                    ? currentUserMembership.roles
                                    : [currentUserMembership.roles];
                            }
                        }
                    }

                    // Create the duplicate team
                    const createResult = await this.createTeam(null, finalName, creatorRoles);
                    if (!createResult.success) {
                        return createResult;
                    }

                    const newTeam = createResult.team;
                    const newTeamId = newTeam.$id;

                    // Copy members if requested
                    if (copyMembers && this._listAllMemberships) {
                        const membershipsResult = await this._listAllMemberships(teamId);
                        if (membershipsResult.success && membershipsResult.memberships) {
                            // Get all memberships (excluding current user, who is already creator)
                            const otherMemberships = membershipsResult.memberships.filter(
                                m => m.userId !== this.user?.$id
                            );

                            // Invite each member with their original roles
                            for (const membership of otherMemberships) {
                                try {
                                    const roles = Array.isArray(membership.roles)
                                        ? membership.roles
                                        : (membership.roles ? [membership.roles] : []);

                                    // Use email if available, otherwise userId; a role-less member stays role-less
                                    const email = membership.email || membership.userEmail;
                                    if (email) {
                                        await this.inviteMember(newTeamId, roles, email, null, null, null, null, { allowNoRoles: true });
                                    } else if (membership.userId) {
                                        await this.inviteMember(newTeamId, roles, null, membership.userId, null, null, null, { allowNoRoles: true });
                                    }
                                } catch (inviteError) {
                                    // Log but continue with other members
                                    console.warn(`[Manifest Appwrite Auth] Failed to invite member to duplicated team:`, inviteError);
                                }
                            }
                        }
                    }

                    // Refresh teams list
                    await this.listTeams();

                    return { success: true, team: newTeam };
                } catch (error) {
                    this.error = error.message;
                    return { success: false, error: error.message };
                } finally {
                    this._duplicatingTeam = false;
                }
            };

            // Get team preferences
            store.getTeamPrefs = async function (teamId) {
                if (!this._appwrite) {
                    this._appwrite = await config.getAppwriteClient();
                }
                if (!this._appwrite) {
                    return { success: false, error: 'Appwrite not configured' };
                }

                if (!this.isAuthenticated) {
                    return { success: false, error: 'You must be signed in to get team preferences' };
                }

                try {
                    const result = await this._appwrite.teams.getPrefs({
                        teamId: teamId
                    });

                    return { success: true, prefs: result };
                } catch (error) {
                    this.error = error.message;
                    return { success: false, error: error.message };
                }
            };

            // Start realtime subscription for all auth entities (teams, memberships, account, roles/permissions)
            store.startTeamsRealtime = function () {
                // Don't subscribe if already subscribed (check for function, object, array, or true flag)
                if (this._teamsRealtimeUnsubscribe) {
                    return;
                }

                // Only subscribe if authenticated and realtime is available
                if (!this.isAuthenticated || !this._appwrite?.realtime) {
                    return;
                }

                const unsubscribes = [];

                try {
                    // Subscribe to teams channel (covers: team create/update/delete, team preferences/roles)
                    const teamsSubscription = this._appwrite.realtime.subscribe('teams', (response) => {
                        // Prevent recursive subscription (don't subscribe again when refreshing)
                        if (this._teamsRealtimeSubscribing) {
                            return;
                        }

                        // Handle different event types
                        if (response.events && Array.isArray(response.events)) {
                            let shouldRefreshTeams = false;

                            for (const event of response.events) {
                                // Event format can be: "teams.update", "teams.create", "teams.delete", 
                                // "teams.{teamId}", "teams *", etc.
                                const parts = event.split(/[.\s]+/);
                                const eventType = parts[0]; // 'teams', etc.
                                const action = parts[1]; // 'update', 'create', 'delete', or teamId

                                if (eventType === 'teams') {
                                    // Check if it's an action (update, create, delete) or a team-specific event
                                    // Note: team preferences (roles/permissions) updates trigger teams.update
                                    if (action === 'update' || action === 'create' || action === 'delete' || action === '*') {
                                        shouldRefreshTeams = true;
                                    } else if (action && action.length > 10) {
                                        // Likely a teamId (Appwrite IDs are long), treat as update
                                        shouldRefreshTeams = true;
                                    }
                                }
                            }

                            // Refresh teams list if needed (only once per event batch)
                            // This also refreshes roles/permissions since they're stored in team preferences
                            if (shouldRefreshTeams && !this._teamsRealtimeSubscribing) {
                                // Prefs may have changed elsewhere
                                if (typeof invalidateRolesCache === 'function') invalidateRolesCache();
                                this._teamsRealtimeSubscribing = true;
                                if (this.listTeams) {
                                    this.listTeams().finally(() => {
                                        this._teamsRealtimeSubscribing = false;
                                    });
                                } else {
                                    this._teamsRealtimeSubscribing = false;
                                }
                            }
                        }
                    });

                    // Subscribe to memberships channel (covers: invite, accept, update roles, delete)
                    // Also subscribe to team-specific membership channels for better reactivity
                    const membershipsSubscription = this._appwrite.realtime.subscribe('memberships', (response) => {
                        // Prevent recursive subscription
                        if (this._teamsRealtimeSubscribing) {
                            return;
                        }

                        if (response.events && Array.isArray(response.events)) {
                            let shouldRefreshMemberships = false;
                            let affectedTeamId = null;

                            // First, check payload for teamId (most reliable source)
                            if (response.payload) {
                                // Check various possible payload structures
                                if (response.payload.teamId) {
                                    affectedTeamId = response.payload.teamId;
                                } else if (response.payload.team && response.payload.team.$id) {
                                    affectedTeamId = response.payload.team.$id;
                                } else if (response.payload.membership && response.payload.membership.teamId) {
                                    affectedTeamId = response.payload.membership.teamId;
                                }
                            }

                            for (const event of response.events) {
                                // Handle different event formats:
                                // - "memberships.update" (legacy format)
                                // - "memberships.delete" (legacy format)
                                // - "teams.{teamId}.memberships.{membershipId}.delete" (current format)
                                // - "teams.*.memberships.*.delete" (wildcard format)
                                // - "teams.{teamId}.memberships.*" (team-specific wildcard)
                                const parts = event.split(/[.\s]+/);
                                const eventType = parts[0]; // 'teams' or 'memberships'

                                // Check for both legacy format (memberships.*) and current format (teams.*.memberships.*)
                                if (eventType === 'memberships') {
                                    // Legacy format: "memberships.update", "memberships.delete", etc.
                                    const action = parts[1];

                                    // Check if second part is a teamId (long alphanumeric string)
                                    const possibleTeamId = parts[1];
                                    if (possibleTeamId && possibleTeamId.length > 10 && /^[a-f0-9]+$/i.test(possibleTeamId)) {
                                        // This is a team-specific event
                                        if (!affectedTeamId) {
                                            affectedTeamId = possibleTeamId;
                                        }
                                        const actionFromTeamId = parts[2];
                                        if (actionFromTeamId === 'create' || actionFromTeamId === 'update' || actionFromTeamId === 'delete' || actionFromTeamId === '*' || !actionFromTeamId) {
                                            shouldRefreshMemberships = true;
                                        }
                                    } else if (action === 'create' || action === 'update' || action === 'delete' || action === '*') {
                                        // Global membership event
                                        shouldRefreshMemberships = true;
                                    }
                                } else if (eventType === 'teams' && parts.length >= 3 && parts[2] === 'memberships') {
                                    // Current format: "teams.{teamId}.memberships.{membershipId}.delete"
                                    // or "teams.*.memberships.*.delete"
                                    const teamIdPart = parts[1]; // teamId or '*'
                                    const membershipIdPart = parts[3]; // membershipId or '*'
                                    const action = parts[4]; // 'create', 'update', 'delete', or undefined

                                    // Extract teamId if it's not a wildcard
                                    if (teamIdPart && teamIdPart !== '*' && teamIdPart.length > 10 && /^[a-f0-9]+$/i.test(teamIdPart)) {
                                        if (!affectedTeamId) {
                                            affectedTeamId = teamIdPart;
                                        }
                                    }

                                    // Check if this is a create, update, or delete action
                                    if (action === 'create' || action === 'update' || action === 'delete' || action === '*' || !action) {
                                        shouldRefreshMemberships = true;
                                    }
                                }
                            }

                            // Refresh memberships for current team if viewing one
                            // This ensures the UI updates immediately when a member is updated/deleted
                            if (shouldRefreshMemberships) {
                                // If we know which team was affected, only refresh if it's the current team
                                // Otherwise, refresh for current team if viewing one
                                const shouldRefreshCurrentTeam = !affectedTeamId ||
                                    (this.currentTeam && this.currentTeam.$id === affectedTeamId);

                                if (shouldRefreshCurrentTeam && this.currentTeam && this.currentTeam.$id && this.listMemberships) {
                                    // Use async/await to ensure memberships are refreshed
                                    this.listMemberships(this.currentTeam.$id).then((result) => {
                                        // Force reactivity by ensuring new array reference
                                        if (this.currentTeamMemberships) {
                                            this.currentTeamMemberships = [...this.currentTeamMemberships];
                                        }
                                    }).catch(err => {
                                        // Failed to refresh memberships after realtime event
                                    });
                                }

                                // Also refresh teams list (membership changes affect team member counts)
                                if (!this._teamsRealtimeSubscribing) {
                                    this._teamsRealtimeSubscribing = true;
                                    if (this.listTeams) {
                                        this.listTeams().finally(() => {
                                            this._teamsRealtimeSubscribing = false;
                                        });
                                    } else {
                                        this._teamsRealtimeSubscribing = false;
                                    }
                                }
                            }
                        }
                    });

                    // Subscribe to account channel (covers: user profile updates, account status changes)
                    const accountSubscription = this._appwrite.realtime.subscribe('account', (response) => {
                        if (response.events && Array.isArray(response.events)) {
                            let shouldRefreshUser = false;

                            for (const event of response.events) {
                                const parts = event.split(/[.\s]+/);
                                const eventType = parts[0]; // 'account'
                                const action = parts[1]; // 'update', 'delete', etc.

                                if (eventType === 'account') {
                                    if (action === 'update' || action === 'delete' || action === '*') {
                                        shouldRefreshUser = true;
                                    }
                                }
                            }

                            // Refresh user data if account was updated
                            if (shouldRefreshUser && this.getAccount) {
                                this.getAccount();
                            }
                        }
                    });

                    // Store unsubscribe functions/objects
                    const subscriptions = [teamsSubscription, membershipsSubscription, accountSubscription];
                    const unsubscribeFunctions = [];

                    for (const sub of subscriptions) {
                        if (typeof sub === 'function') {
                            unsubscribeFunctions.push(sub);
                        } else if (sub && typeof sub.unsubscribe === 'function') {
                            unsubscribeFunctions.push(() => sub.unsubscribe());
                        } else if (sub) {
                            unsubscribeFunctions.push(sub);
                        }
                    }

                    // Store as array if multiple, or single value if only one
                    if (unsubscribeFunctions.length > 1) {
                        this._teamsRealtimeUnsubscribe = unsubscribeFunctions;
                    } else if (unsubscribeFunctions.length === 1) {
                        this._teamsRealtimeUnsubscribe = unsubscribeFunctions[0];
                    } else {
                        this._teamsRealtimeUnsubscribe = true; // Mark as subscribed
                    }
                } catch (error) {
                    // Failed to start realtime subscriptions
                }
            };

            // Stop realtime subscriptions
            store.stopTeamsRealtime = function () {
                if (!this._teamsRealtimeUnsubscribe) {
                    return;
                }

                try {
                    // Handle array of unsubscribe functions (multiple channels)
                    if (Array.isArray(this._teamsRealtimeUnsubscribe)) {
                        for (const unsubscribe of this._teamsRealtimeUnsubscribe) {
                            if (typeof unsubscribe === 'function') {
                                unsubscribe();
                            } else if (unsubscribe && typeof unsubscribe.unsubscribe === 'function') {
                                unsubscribe.unsubscribe();
                            }
                        }
                    } else if (typeof this._teamsRealtimeUnsubscribe === 'function') {
                        // Direct unsubscribe function
                        this._teamsRealtimeUnsubscribe();
                    } else if (this._teamsRealtimeUnsubscribe === true) {
                        // Subscription active but no unsubscribe method available
                    } else {
                        // Subscription object - try to call unsubscribe if it exists
                        if (typeof this._teamsRealtimeUnsubscribe.unsubscribe === 'function') {
                            this._teamsRealtimeUnsubscribe.unsubscribe();
                        }
                    }
                } catch (error) {
                    console.warn('[Manifest Appwrite Auth] Error stopping realtime subscriptions:', error);
                } finally {
                    this._teamsRealtimeUnsubscribe = null;
                }
            };

            // Start polling teams for updates (optional, configured via teamsPollInterval) - DEPRECATED: Use realtime instead
            store.startTeamsPolling = function (intervalMs) {
                // Clear existing interval if any
                if (this._teamsPollInterval) {
                    clearInterval(this._teamsPollInterval);
                }

                // Only poll if authenticated
                if (!this.isAuthenticated) {
                    return;
                }

                this._teamsPollInterval = setInterval(async () => {
                    if (this.isAuthenticated && this.listTeams) {
                        try {
                            if (typeof invalidateRolesCache === 'function') invalidateRolesCache();
                            await this.listTeams();
                        } catch (error) {
                            console.warn('[Manifest Appwrite Auth] Teams polling error:', error);
                        }
                    } else {
                        // Stop polling if user logs out
                        if (this.stopTeamsPolling) {
                            this.stopTeamsPolling();
                        }
                    }
                }, intervalMs);
            };

            // Stop polling teams
            store.stopTeamsPolling = function () {
                if (this._teamsPollInterval) {
                    clearInterval(this._teamsPollInterval);
                    this._teamsPollInterval = null;
                }
            };

            // Update team preferences
            store.updateTeamPrefs = async function (teamId, prefs) {
                if (!this._appwrite) {
                    this._appwrite = await config.getAppwriteClient();
                }
                if (!this._appwrite) {
                    return { success: false, error: 'Appwrite not configured' };
                }

                if (!this.isAuthenticated) {
                    return { success: false, error: 'You must be signed in to update team preferences' };
                }

                this.inProgress = true;
                this.error = null;

                try {
                    const result = await writeTeamPrefs(this._appwrite, teamId, prefs);

                    return { success: true, prefs: result };
                } catch (error) {
                    this.error = error.message;
                    return { success: false, error: error.message };
                } finally {
                    this.inProgress = false;
                }
            };
        } else if (!store) {
            setTimeout(waitForStore, 50);
        }
    };

    setTimeout(waitForStore, 100);
}

// Initialize when Alpine is ready
document.addEventListener('alpine:init', () => {
    try {
        initializeTeamsCore();
    } catch (error) {
        // Failed to initialize teams core
    }
});

// Also try immediately if Alpine is already available
if (typeof Alpine !== 'undefined') {
    try {
        initializeTeamsCore();
    } catch (error) {
        // Alpine might not be fully initialized yet, that's okay
    }
}

// Export core teams interface
window.ManifestAppwriteAuthTeamsCore = {
    initialize: initializeTeamsCore
};



/* Auth teams - Default teams (permanent and template) */

// Helper function to resolve personal team name (handles static strings and $x paths)
async function resolvePersonalTeamName(nameConfig) {
    if (!nameConfig || typeof nameConfig !== 'string') {
        return null;
    }

    // If it starts with $x., resolve via Manifest data source
    if (nameConfig.startsWith('$x.')) {
        try {
            // Remove '$x.' prefix and resolve path
            const path = nameConfig.substring(3);

            // Data store, not the $x proxy: unloaded paths must read as null, not a loading proxy
            const dataStore = Alpine.store('data');
            if (dataStore) {
                const parts = path.split('.');
                let value = dataStore;
                for (const part of parts) {
                    if (value && typeof value === 'object' && part in value) {
                        value = value[part];
                    } else {
                        return null;
                    }
                }
                return value || null;
            }
        } catch (error) {
            // Data source may not be loaded yet - silently return null
            return null;
        }
    }

    // Otherwise, treat as static string
    return nameConfig;
}

// Default teams this browser seeded, per user
function readSeededTeamIds(userId) {
    if (!userId) return [];
    try {
        const ids = JSON.parse(localStorage.getItem(`manifest:default-teams:${userId}`) || '[]');
        return Array.isArray(ids) ? ids : [];
    } catch (e) {
        return [];
    }
}

function writeSeededTeamIds(userId, ids) {
    if (!userId) return;
    try {
        localStorage.setItem(`manifest:default-teams:${userId}`, JSON.stringify(ids));
    } catch (e) {
        console.warn('[Manifest Appwrite Auth] Failed to record default teams:', e);
    }
}

function recordSeededTeam(userId, teamId) {
    if (!userId || !teamId) return;
    const ids = readSeededTeamIds(userId);
    if (!ids.includes(teamId)) writeSeededTeamIds(userId, [...ids, teamId]);
}

// Add default teams methods to auth store
function initializeTeamsDefaults() {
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
        if (store && !store.isTeamImmutable) {
            // Check if a team is immutable (cannot be deleted)
            store.isTeamImmutable = async function (teamId) {
                const team = this.teams?.find(t => t.$id === teamId);
                if (!team) return false;

                const appwriteConfig = await config.getAppwriteConfig();
                if (!appwriteConfig?.permanentTeams || !Array.isArray(appwriteConfig.permanentTeams)) {
                    return false;
                }

                // Check if this team matches any permanent team
                for (const nameConfig of appwriteConfig.permanentTeams) {
                    const resolvedName = await resolvePersonalTeamName(nameConfig);
                    if (resolvedName === team.name) {
                        return true; // Immutable
                    }
                }
                return false;
            };

            // Get deleted template teams (teams that can be reapplied)
            store.getDeletedTemplateTeams = async function () {
                const appwriteConfig = await config.getAppwriteConfig();
                if (!appwriteConfig?.templateTeams || !Array.isArray(appwriteConfig.templateTeams)) {
                    return [];
                }

                // Get list of deleted template teams for this user
                let deletedTeams = [];
                try {
                    const userId = this.user?.$id;
                    if (userId) {
                        const key = `manifest:deleted-teams:${userId}`;
                        deletedTeams = JSON.parse(localStorage.getItem(key) || '[]');
                    }
                } catch (e) {
                    return [];
                }

                // Resolve all template team names and filter to only deleted ones
                const deletedTemplateTeams = [];
                for (const nameConfig of appwriteConfig.templateTeams) {
                    const resolvedName = await resolvePersonalTeamName(nameConfig);
                    if (resolvedName && deletedTeams.includes(resolvedName)) {
                        deletedTemplateTeams.push(resolvedName);
                    }
                }

                return deletedTemplateTeams;
            };

            // Track deleted template team (internal helper)
            store.trackDeletedTemplateTeam = async function (teamName) {
                const appwriteConfig = await config.getAppwriteConfig();
                if (appwriteConfig?.templateTeams && Array.isArray(appwriteConfig.templateTeams)) {
                    // Check if this was a template team
                    for (const nameConfig of appwriteConfig.templateTeams) {
                        const resolvedName = await resolvePersonalTeamName(nameConfig);
                        if (resolvedName === teamName) {
                            // Store deletion in localStorage (keyed by user ID)
                            try {
                                const userId = this.user?.$id;
                                if (userId) {
                                    const key = `manifest:deleted-teams:${userId}`;
                                    const deleted = JSON.parse(localStorage.getItem(key) || '[]');
                                    if (!deleted.includes(teamName)) {
                                        deleted.push(teamName);
                                        localStorage.setItem(key, JSON.stringify(deleted));
                                    }
                                }
                            } catch (e) {
                                console.warn('[Manifest Appwrite Auth] Failed to track deleted team:', e);
                            }
                            break;
                        }
                    }
                }
            };

            // Get default teams (teams matching configured default team names - both permanent and template)
            store.getDefaultTeams = async function () {
                if (!this.teams || this.teams.length === 0) {
                    return [];
                }

                const appwriteConfig = await config.getAppwriteConfig();
                const allDefaultTeamNames = [];

                // Resolve permanent teams
                if (appwriteConfig?.permanentTeams && Array.isArray(appwriteConfig.permanentTeams)) {
                    for (const nameConfig of appwriteConfig.permanentTeams) {
                        const resolvedName = await resolvePersonalTeamName(nameConfig);
                        if (resolvedName) {
                            allDefaultTeamNames.push(resolvedName);
                        }
                    }
                }

                // Resolve template teams
                if (appwriteConfig?.templateTeams && Array.isArray(appwriteConfig.templateTeams)) {
                    for (const nameConfig of appwriteConfig.templateTeams) {
                        const resolvedName = await resolvePersonalTeamName(nameConfig);
                        if (resolvedName) {
                            allDefaultTeamNames.push(resolvedName);
                        }
                    }
                }

                // Find teams matching default team names; a same-name seed from this browser goes first
                const defaultTeams = this.teams.filter(team => allDefaultTeamNames.includes(team.name));
                const seeded = readSeededTeamIds(this.user?.$id);
                const ordered = [];
                for (const team of defaultTeams) {
                    if (ordered.includes(team)) continue;
                    const own = seeded.includes(team.$id) ? null
                        : defaultTeams.find(t => t.name === team.name && seeded.includes(t.$id) && !ordered.includes(t));
                    if (own) ordered.push(own);
                    ordered.push(team);
                }
                return ordered;
            };

            // Clean up duplicate permanent/template teams this browser seeded (keeps the oldest one, deletes the rest)
            // This bypasses the immutable check for duplicates only
            store.cleanupDuplicateDefaultTeams = async function () {
                if (!this.teams || this.teams.length === 0) {
                    return { success: true, cleaned: 0 };
                }

                const appwriteConfig = await config.getAppwriteConfig();
                if (!appwriteConfig) {
                    return { success: false, error: 'Appwrite config not available' };
                }

                const allDefaultTeamNames = [];

                // Resolve permanent teams
                if (appwriteConfig?.permanentTeams && Array.isArray(appwriteConfig.permanentTeams)) {
                    for (const nameConfig of appwriteConfig.permanentTeams) {
                        const resolvedName = await resolvePersonalTeamName(nameConfig);
                        if (resolvedName) {
                            allDefaultTeamNames.push(resolvedName);
                        }
                    }
                }

                // Resolve template teams
                if (appwriteConfig?.templateTeams && Array.isArray(appwriteConfig.templateTeams)) {
                    for (const nameConfig of appwriteConfig.templateTeams) {
                        const resolvedName = await resolvePersonalTeamName(nameConfig);
                        if (resolvedName) {
                            allDefaultTeamNames.push(resolvedName);
                        }
                    }
                }

                let cleanedCount = 0;
                const errors = [];
                const userId = this.user?.$id;
                const seeded = readSeededTeamIds(userId);
                const removed = [];

                // For each default team name, find duplicates among this browser's seeds and delete all but the oldest
                for (const teamName of allDefaultTeamNames) {
                    const matchingTeams = this.teams.filter(team => team.name === teamName && seeded.includes(team.$id));

                    if (matchingTeams.length > 1) {
                        // Sort by creation date (oldest first) and keep the first one
                        const sortedTeams = matchingTeams.sort((a, b) => {
                            const dateA = new Date(a.$createdAt || 0);
                            const dateB = new Date(b.$createdAt || 0);
                            return dateA - dateB;
                        });

                        const teamToKeep = sortedTeams[0];
                        const teamsToDelete = sortedTeams.slice(1);

                        // Delete all duplicates (bypass immutable check for duplicates)
                        for (const team of teamsToDelete) {
                            try {
                                if (!this._appwrite) {
                                    this._appwrite = await config.getAppwriteClient();
                                }
                                if (this._appwrite && this._appwrite.teams) {
                                    // Directly delete via Appwrite API (bypassing our deleteTeam method which checks immutable)
                                    await this._appwrite.teams.delete({ teamId: team.$id });
                                    cleanedCount++;
                                    removed.push(team.$id);
                                }
                            } catch (error) {
                                const errorMsg = `Error deleting duplicate team ${team.$id}: ${error.message}`;
                                errors.push(errorMsg);
                            }
                        }
                    }
                }

                if (removed.length > 0) {
                    writeSeededTeamIds(userId, readSeededTeamIds(userId).filter(id => !removed.includes(id)));
                }

                // Refresh teams list after cleanup
                if (cleanedCount > 0 && this.listTeams) {
                    await this.listTeams();
                }

                return {
                    success: errors.length === 0,
                    cleaned: cleanedCount,
                    errors: errors.length > 0 ? errors : undefined
                };
            };

            // Get personal team (first default team, or first team as fallback)
            // Kept for backwards compatibility
            store.getPersonalTeam = async function () {
                const defaultTeams = await this.getDefaultTeams();
                if (defaultTeams.length > 0) {
                    return defaultTeams[0];
                }
                // Fallback to first team if no default teams
                return this.teams && this.teams.length > 0 ? this.teams[0] : null;
            };

            // Reapply a template team (create it if it was previously deleted)
            store.reapplyTemplateTeam = async function (teamName) {
                if (!this._appwrite) {
                    this._appwrite = await config.getAppwriteClient();
                }
                if (!this._appwrite) {
                    return { success: false, error: 'Appwrite not configured' };
                }

                if (!this.isAuthenticated) {
                    return { success: false, error: 'You must be signed in to reapply a template team' };
                }

                const appwriteConfig = await config.getAppwriteConfig();
                if (!appwriteConfig?.templateTeams || !Array.isArray(appwriteConfig.templateTeams)) {
                    return { success: false, error: 'Template teams are not configured' };
                }

                // Verify this is a valid template team name
                let isTemplateTeam = false;
                for (const nameConfig of appwriteConfig.templateTeams) {
                    const resolvedName = await resolvePersonalTeamName(nameConfig);
                    if (resolvedName === teamName) {
                        isTemplateTeam = true;
                        break;
                    }
                }

                if (!isTemplateTeam) {
                    return { success: false, error: 'This is not a valid template team' };
                }

                // Check if team already exists
                if (this.teams && this.teams.some(team => team.name === teamName)) {
                    return { success: false, error: 'This team already exists' };
                }

                this.inProgress = true;
                this.error = null;

                try {
                    // Create the template team (pass empty array to use creatorRole logic)
                    const result = await this.createTeam(null, teamName, []);

                    if (result.success) {
                        recordSeededTeam(this.user?.$id, result.team?.$id);

                        // Remove from deleted teams list
                        try {
                            const userId = this.user?.$id;
                            if (userId) {
                                const key = `manifest:deleted-teams:${userId}`;
                                const deleted = JSON.parse(localStorage.getItem(key) || '[]');
                                const updated = deleted.filter(name => name !== teamName);
                                localStorage.setItem(key, JSON.stringify(updated));
                            }
                        } catch (e) {
                            console.warn('[Manifest Appwrite Auth] Failed to update deleted teams list:', e);
                        }

                        // Refresh teams list (this will also update deletedTemplateTeams)
                        if (this.listTeams) {
                            await this.listTeams();
                        }

                        // Update deletedTemplateTeams property
                        if (this.getDeletedTemplateTeams) {
                            this.deletedTemplateTeams = await this.getDeletedTemplateTeams();
                        }

                        return { success: true, team: result.team };
                    } else {
                        return { success: false, error: result.error };
                    }
                } catch (error) {
                    this.error = error.message;
                    return { success: false, error: error.message };
                } finally {
                    this.inProgress = false;
                }
            };
        } else if (!store) {
            setTimeout(waitForStore, 50);
        }
    };

    setTimeout(waitForStore, 100);
}

// Auto-create default teams if enabled - mandatory for all users
async function ensureDefaultTeams(store) {
    const appwriteConfig = await window.ManifestAppwriteAuthConfig.getAppwriteConfig();

    // Check if default teams are enabled
    const hasPermanent = appwriteConfig?.permanentTeams && Array.isArray(appwriteConfig.permanentTeams) && appwriteConfig.permanentTeams.length > 0;
    const hasTemplate = appwriteConfig?.templateTeams && Array.isArray(appwriteConfig.templateTeams) && appwriteConfig.templateTeams.length > 0;

    if ((!hasPermanent && !hasTemplate) || !appwriteConfig?.teams) {
        return { success: true, created: false, teams: [] };
    }

    // Ensure teams list is loaded
    if (!store.teams || store.teams.length === 0) {
        if (store.listTeams) {
            await store.listTeams();
        }
    }

    const createdTeams = [];
    const existingTeams = [];
    const userId = store.user?.$id;
    const seeded = readSeededTeamIds(userId);

    // Get list of deleted template teams for this user (don't recreate them)
    let deletedTeams = [];
    try {
        const userId = store.user?.$id;
        if (userId) {
            const key = `manifest:deleted-teams:${userId}`;
            deletedTeams = JSON.parse(localStorage.getItem(key) || '[]');
        }
    } catch (e) {
        console.warn('[Manifest Appwrite Auth] Failed to load deleted teams list:', e);
    }

    // Process permanent teams (always create if missing)
    if (hasPermanent) {
        for (const nameConfig of appwriteConfig.permanentTeams) {
            // Resolve team name (static or $x path)
            const teamName = await resolvePersonalTeamName(nameConfig);
            if (!teamName) {
                // Data source may not be loaded yet - skip for now, will retry on next load
                continue;
            }

            // Check if user already has this permanent team (by name matching)
            // Find ALL teams with this name to detect duplicates
            const matchingTeams = store.teams?.filter(team => team.name === teamName) || [];
            if (matchingTeams.length > 0) {
                // If there are duplicates, log a warning and use the first one
                if (matchingTeams.length > 1) {
                    console.warn(`[Manifest Appwrite Auth] Found ${matchingTeams.length} duplicate permanent teams with name "${teamName}". Using the first one.`);
                    console.warn('[Manifest Appwrite Auth] Duplicate team IDs:', matchingTeams.map(t => t.$id));
                }
                existingTeams.push(matchingTeams.find(team => seeded.includes(team.$id)) || matchingTeams[0]);
                continue;
            }

            // Permanent team doesn't exist - create it (mandatory for all users)
            try {
                // Pass empty array to use creatorRole logic from config
                const result = await store.createTeam(null, teamName, []);

                if (result.success) {
                    recordSeededTeam(userId, result.team?.$id);
                    createdTeams.push(result.team);
                } else {
                    console.warn(`[Manifest Appwrite Auth] Could not seed permanent team "${teamName}":`, result.error);
                }
            } catch (error) {
                console.warn(`[Manifest Appwrite Auth] Error seeding permanent team "${teamName}":`, error);
            }
        }
    }

    // Process template teams (only create if not deleted)
    if (hasTemplate) {
        for (const nameConfig of appwriteConfig.templateTeams) {
            // Resolve team name (static or $x path)
            const teamName = await resolvePersonalTeamName(nameConfig);
            if (!teamName) {
                // Data source may not be loaded yet - skip for now, will retry on next load
                continue;
            }

            // Skip if this template team was previously deleted by the user
            if (deletedTeams.includes(teamName)) {
                continue;
            }

            // Check if user already has this template team (by name matching)
            // Find ALL teams with this name to detect duplicates
            const matchingTeams = store.teams?.filter(team => team.name === teamName) || [];
            if (matchingTeams.length > 0) {
                // If there are duplicates, log a warning and use the first one
                if (matchingTeams.length > 1) {
                    console.warn(`[Manifest Appwrite Auth] Found ${matchingTeams.length} duplicate template teams with name "${teamName}". Using the first one.`);
                    console.warn('[Manifest Appwrite Auth] Duplicate team IDs:', matchingTeams.map(t => t.$id));
                }
                existingTeams.push(matchingTeams.find(team => seeded.includes(team.$id)) || matchingTeams[0]);
                continue;
            }

            // Template team doesn't exist - create it (mandatory for all users)
            try {
                // Pass empty array to use creatorRole logic from config
                const result = await store.createTeam(null, teamName, []);

                if (result.success) {
                    recordSeededTeam(userId, result.team?.$id);
                    createdTeams.push(result.team);
                } else {
                    console.warn(`[Manifest Appwrite Auth] Could not seed template team "${teamName}":`, result.error);
                }
            } catch (error) {
                console.warn(`[Manifest Appwrite Auth] Error seeding template team "${teamName}":`, error);
            }
        }
    }

    // Set currentTeam to first default team if not already set
    if (!store.currentTeam) {
        const allDefaultTeams = [...existingTeams, ...createdTeams];
        if (allDefaultTeams.length > 0) {
            store.currentTeam = allDefaultTeams[0];
            if (store._rememberTeam) store._rememberTeam(store.currentTeam);
        }
    }

    return {
        success: true,
        created: createdTeams.length > 0,
        teams: [...existingTeams, ...createdTeams],
        createdCount: createdTeams.length
    };
}

// Initialize when Alpine is ready
document.addEventListener('alpine:init', () => {
    try {
        initializeTeamsDefaults();
    } catch (error) {
        // Failed to initialize teams defaults
    }
});

// Also try immediately if Alpine is already available
if (typeof Alpine !== 'undefined') {
    try {
        initializeTeamsDefaults();
    } catch (error) {
        // Alpine might not be fully initialized yet, that's okay
    }
}

// Export defaults interface
window.ManifestAppwriteAuthTeamsDefaults = {
    initialize: initializeTeamsDefaults,
    ensureDefaultTeams: ensureDefaultTeams,
    resolvePersonalTeamName: resolvePersonalTeamName
};



/* Auth teams - Default roles (permanent and template) */

// Add default roles methods to auth store
function initializeTeamsRolesDefaults() {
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
        if (store && !store.isRolePermanent) {
            // Initialize cache if needed
            if (!store._rolePermanentCache) store._rolePermanentCache = {};

            // Check if a role is permanent (cannot be deleted)
            store.isRolePermanent = async function (teamId, roleName) {
                const appwriteConfig = await config.getAppwriteConfig();
                // permanentRoles is now an object: { "RoleName": ["permission1", ...] }
                if (!appwriteConfig?.permanentRoles || typeof appwriteConfig.permanentRoles !== 'object') {
                    return false;
                }
                const isPermanent = roleName in appwriteConfig.permanentRoles;
                // Cache the result
                if (!this._rolePermanentCache[teamId]) this._rolePermanentCache[teamId] = {};
                this._rolePermanentCache[teamId][roleName] = isPermanent;
                return isPermanent;
            };

            // Synchronous check using cache (for Alpine reactivity)
            store.isRolePermanentSync = function (teamId, roleName) {
                if (!teamId || !roleName || !this._rolePermanentCache) return false;
                return this._rolePermanentCache[teamId]?.[roleName] === true;
            };

            // Check if a role is a template role (can be deleted)
            store.isRoleTemplate = async function (teamId, roleName) {
                const appwriteConfig = await config.getAppwriteConfig();
                // templateRoles is now an object: { "RoleName": ["permission1", ...] }
                if (!appwriteConfig?.templateRoles || typeof appwriteConfig.templateRoles !== 'object') {
                    return false;
                }
                return roleName in appwriteConfig.templateRoles;
            };

            // Get deleted template roles for a team
            // NOTE: Deleted template roles are stored in team preferences (not localStorage) so they're shared across all team members
            store.getDeletedTemplateRoles = async function (teamId) {
                if (!teamId) {
                    return [];
                }

                const appwriteConfig = await config.getAppwriteConfig();
                if (!appwriteConfig?.templateRoles || typeof appwriteConfig.templateRoles !== 'object') {
                    return [];
                }

                // Get list of deleted template roles from team preferences (shared across all team members)
                let deletedRoles = [];
                try {
                    if (this._appwrite && this._appwrite.teams) {
                        // Shared prefs read; a cached failure other than 404 is retried as its own read
                        const fresh = () => this._appwrite.teams.getPrefs({ teamId }).then(prefs => ({ prefs }), error => ({ error }));
                        const shared = typeof readTeamPrefs === 'function';
                        let read = shared ? await readTeamPrefs(teamId, this._appwrite) : await fresh();
                        if (shared && read.error && !String(read.error.message || '').includes('could not be found')) read = await fresh();
                        if (read.error) throw read.error;
                        const prefs = read.prefs;
                        // Deleted template roles are stored in team preferences under 'deletedTemplateRoles'
                        if (prefs && prefs.deletedTemplateRoles && Array.isArray(prefs.deletedTemplateRoles)) {
                            deletedRoles = prefs.deletedTemplateRoles;
                        }
                    }
                } catch (e) {
                    // If team was deleted (404), silently return empty array (expected behavior)
                    if (e.message && e.message.includes('could not be found')) {
                        return [];
                    }
                    // For other errors, fall back to localStorage (for backwards compatibility)
                    try {
                        const userId = this.user?.$id;
                        if (userId) {
                            const key = `manifest:deleted-roles:${userId}:${teamId}`;
                            deletedRoles = JSON.parse(localStorage.getItem(key) || '[]');
                        }
                    } catch (e2) {
                        // Silently ignore localStorage errors
                    }
                }

                // Filter to only include roles that are actually template roles
                const templateRoleNames = Object.keys(appwriteConfig.templateRoles);
                return deletedRoles.filter(roleName => templateRoleNames.includes(roleName));
            };

            // Reapply a deleted template role
            store.reapplyTemplateRole = async function (teamId, roleName) {
                if (!teamId || !roleName) {
                    return { success: false, error: 'Team ID and role name are required' };
                }

                const appwriteConfig = await config.getAppwriteConfig();
                if (!appwriteConfig?.templateRoles || typeof appwriteConfig.templateRoles !== 'object') {
                    return { success: false, error: 'Template roles are not configured' };
                }

                const templateRole = appwriteConfig.templateRoles[roleName];
                if (!templateRole || !Array.isArray(templateRole)) {
                    return { success: false, error: `Template role "${roleName}" does not exist` };
                }

                try {
                    // Get current team preferences
                    const currentPrefs = await this._appwrite.teams.getPrefs({ teamId });
                    const currentRoles = currentPrefs?.roles ? { ...currentPrefs.roles } : {};

                    // Check if role already exists
                    if (currentRoles[roleName]) {
                        return { success: false, error: 'This role already exists' };
                    }

                    // Add the template role
                    const updatedRoles = {
                        ...currentRoles,
                        [roleName]: templateRole
                    };

                    // Remove from deleted list in team preferences (shared across all team members)
                    let deletedRoles = [];
                    if (currentPrefs && currentPrefs.deletedTemplateRoles && Array.isArray(currentPrefs.deletedTemplateRoles)) {
                        deletedRoles = currentPrefs.deletedTemplateRoles.filter(r => r !== roleName);
                    }

                    const updatedPrefs = {
                        ...currentPrefs,
                        roles: updatedRoles,
                        deletedTemplateRoles: deletedRoles // Update deleted list in team preferences
                    };
                    await writeTeamPrefs(this._appwrite, teamId, updatedPrefs);

                    // Also remove from localStorage for backwards compatibility (if it exists)
                    try {
                        const userId = this.user?.$id;
                        if (userId) {
                            const key = `manifest:deleted-roles:${userId}:${teamId}`;
                            const deleted = JSON.parse(localStorage.getItem(key) || '[]');
                            const updated = deleted.filter(name => name !== roleName);
                            localStorage.setItem(key, JSON.stringify(updated));
                        }
                    } catch (e) {
                        // Ignore localStorage errors (team preferences is the source of truth)
                    }

                    // Refresh cache for this team
                    if (this.getAllRoles) {
                        const allRoles = await this.getAllRoles(teamId);
                        const rolesCopy = allRoles ? { ...allRoles } : {};
                        if (!this._allRolesCacheByTeam) this._allRolesCacheByTeam = {};
                        this._allRolesCacheByTeam[teamId] = { ...rolesCopy };

                        // Pre-cache permanent role status
                        if (!this._rolePermanentCache) this._rolePermanentCache = {};
                        if (!this._rolePermanentCache[teamId]) this._rolePermanentCache[teamId] = {};
                        for (const rName of Object.keys(rolesCopy)) {
                            if (this.isRolePermanent) {
                                await this.isRolePermanent(teamId, rName);
                            }
                        }
                    }

                    // Refresh permission cache
                    if (this.refreshPermissionCache) {
                        await this.refreshPermissionCache();
                    }

                    return { success: true };
                } catch (error) {
                    return { success: false, error: error.message };
                }
            };

            // Ensure default roles are applied to a team
            store.ensureDefaultRoles = async function (teamId) {
                const appwriteConfig = await config.getAppwriteConfig();
                if (!appwriteConfig || !teamId) {
                    return { success: false, error: 'Invalid config or team ID' };
                }

                // permanentRoles and templateRoles are now objects: { "RoleName": ["permission1", ...] }
                const permanentRoles = appwriteConfig.permanentRoles || {};
                const templateRoles = appwriteConfig.templateRoles || {};

                // Get list of deleted template roles for this team (don't recreate them)
                // Use getDeletedTemplateRoles which reads from team preferences (shared across all team members)
                let deletedRoles = [];
                if (this.getDeletedTemplateRoles) {
                    try {
                        deletedRoles = await this.getDeletedTemplateRoles(teamId);
                    } catch (e) {
                        // Failed to load deleted roles list
                    }
                }

                // Merge permanent and template roles into one object
                const allDefaultRoles = { ...permanentRoles };
                // Only include template roles that haven't been deleted
                for (const [roleName, permissions] of Object.entries(templateRoles)) {
                    if (!deletedRoles.includes(roleName)) {
                        allDefaultRoles[roleName] = permissions;
                    }
                }

                if (Object.keys(allDefaultRoles).length === 0) {
                    return { success: true, applied: false };
                }

                try {
                    // Get current team preferences
                    const currentPrefs = await this._appwrite.teams.getPrefs({ teamId });
                    const currentRoles = currentPrefs?.roles ? { ...currentPrefs.roles } : {};

                    let rolesUpdated = false;
                    const updatedRoles = { ...currentRoles };

                    // Apply default roles that don't already exist
                    for (const [roleName, permissions] of Object.entries(allDefaultRoles)) {
                        if (!updatedRoles[roleName] && Array.isArray(permissions)) {
                            updatedRoles[roleName] = permissions;
                            rolesUpdated = true;
                        }
                    }

                    // Only update if roles were added
                    if (rolesUpdated) {
                        const updatedPrefs = {
                            ...currentPrefs,
                            roles: updatedRoles
                        };
                        await writeTeamPrefs(this._appwrite, teamId, updatedPrefs);

                        // Refresh cache for this team
                        if (this.getAllRoles) {
                            const allRoles = await this.getAllRoles(teamId);
                            const rolesCopy = allRoles ? { ...allRoles } : {};
                            if (!this._allRolesCacheByTeam) this._allRolesCacheByTeam = {};
                            this._allRolesCacheByTeam[teamId] = rolesCopy;

                            // Pre-cache permanent role status for all roles
                            if (!this._rolePermanentCache) this._rolePermanentCache = {};
                            if (!this._rolePermanentCache[teamId]) this._rolePermanentCache[teamId] = {};
                            for (const roleName of Object.keys(rolesCopy)) {
                                if (this.isRolePermanent) {
                                    await this.isRolePermanent(teamId, roleName);
                                }
                            }
                        }

                        return { success: true, applied: true };
                    }

                    return { success: true, applied: false };
                } catch (error) {
                    return { success: false, error: error.message };
                }
            };
        } else if (!store) {
            setTimeout(waitForStore, 50);
        }
    };

    setTimeout(waitForStore, 100);
}

// Initialize when Alpine is ready
document.addEventListener('alpine:init', () => {
    initializeTeamsRolesDefaults();
});

// Also try immediately if Alpine is already available
if (typeof Alpine !== 'undefined') {
    try {
        initializeTeamsRolesDefaults();
    } catch (error) {
        // Alpine might not be fully initialized yet, that's okay
    }
}

// Export for use in other modules
window.ManifestAppwriteAuthTeamsRolesDefaults = {
    initialize: initializeTeamsRolesDefaults
};



/* Auth teams - Role abstraction layer */

// Valid owner permission values (must map precisely to Appwrite owner capabilities)
const OWNER_PERMISSIONS = [
    'inviteMembers',   // Can invite team members
    'updateMembers',   // Can update member roles
    'removeMembers',   // Can remove team members
    'renameTeam',      // Can rename the team
    'deleteTeam',      // Can delete the team
    'manageRoles'      // Can create, update, rename, and delete custom roles
];

// Get all owner permissions
function getOwnerPermissions() {
    return [...OWNER_PERMISSIONS];
}

// Validate role configuration from manifest
function validateRoleConfig(memberRoles, creatorRole) {
    const errors = [];
    const warnings = [];

    // Assumes teams enabled; roles are ignored otherwise

    // Validate memberRoles structure
    if (memberRoles && typeof memberRoles !== 'object') {
        errors.push('memberRoles must be an object');
        return { valid: false, errors, warnings };
    }

    if (!memberRoles || Object.keys(memberRoles).length === 0) {
        // No roles defined - this is valid (will use Appwrite default: everyone is owner)
        return { valid: true, errors: [], warnings: [] };
    }

    // Validate each role
    for (const [roleName, permissions] of Object.entries(memberRoles)) {
        if (!Array.isArray(permissions)) {
            errors.push(`Role "${roleName}" must have a permissions array`);
            continue;
        }

        // Validate owner permissions (warn about invalid ones, but allow custom permissions)
        for (const permission of permissions) {
            if (typeof permission !== 'string') {
                errors.push(`Role "${roleName}" has invalid permission type. Permissions must be strings.`);
            } else if (!OWNER_PERMISSIONS.includes(permission)) {
                // Custom permissions are valid; no error
            }
        }
    }

    // Validate creatorRole reference
    if (creatorRole) {
        if (typeof creatorRole !== 'string') {
            errors.push('creatorRole must be a string reference to a memberRoles key');
        } else if (!memberRoles || !memberRoles[creatorRole]) {
            errors.push(`creatorRole "${creatorRole}" does not exist in memberRoles`);
        }
    }

    if (errors.length > 0) {
        return { valid: false, errors, warnings };
    }

    return { valid: true, errors: [], warnings };
}

// Check if a role requires owner permissions (has any owner permission)
function roleRequiresOwner(roleName, memberRoles) {
    if (!memberRoles || !memberRoles[roleName]) {
        return false;
    }

    const permissions = memberRoles[roleName] || [];

    // If role has any owner permission, it requires owner role
    return permissions.some(perm => OWNER_PERMISSIONS.includes(perm));
}

// Check if a role has ALL owner permissions (effectively replaces "owner" in UI)
function roleHasAllOwnerPermissions(roleName, memberRoles) {
    if (!memberRoles || !memberRoles[roleName]) {
        return false;
    }

    const permissions = memberRoles[roleName] || [];

    // Check if role has all owner permissions
    return OWNER_PERMISSIONS.every(perm => permissions.includes(perm));
}

// Team prefs (user-generated roles, deleted template roles): one read per team shared for a short
// window; dropped on any identity change, around every prefs write and on a realtime team update
const ROLES_CACHE_TTL_MS = 15000;
const rolesCache = new Map();   // teamId -> { at, promise of { prefs } | { error } }
function invalidateRolesCache(teamId) { if (teamId === undefined) rolesCache.clear(); else rolesCache.delete(teamId); }
if (typeof window !== 'undefined') {
    ['manifest:auth:login', 'manifest:auth:logout', 'manifest:auth:anonymous', 'manifest:auth:session-cleared', 'manifest:auth:initialized']
        .forEach(type => window.addEventListener(type, () => invalidateRolesCache()));
}

function readTeamPrefs(teamId, appwrite) {
    const hit = rolesCache.get(teamId);
    if (hit && Date.now() - hit.at < ROLES_CACHE_TTL_MS) return hit.promise;
    let request;
    try { request = Promise.resolve(appwrite.teams.getPrefs({ teamId })); } catch (error) { request = Promise.reject(error); }
    const promise = request.then(prefs => ({ prefs }), error => ({ error }));
    rolesCache.set(teamId, { at: Date.now(), promise });
    return promise;
}

async function writeTeamPrefs(appwrite, teamId, prefs) {
    invalidateRolesCache(teamId);
    try {
        return await appwrite.teams.updatePrefs({ teamId, prefs });
    } finally {
        invalidateRolesCache(teamId);
    }
}

async function getUserGeneratedRoles(teamId, appwrite) {
    if (!appwrite || !appwrite.teams) {
        return null;
    }
    // A failed read (404, no prefs yet) is "no custom roles"
    const { prefs } = await readTeamPrefs(teamId, appwrite);
    return prefs?.roles || null;
}

// Merge manifest roles with user-generated roles (user-generated overrides manifest)
function mergeRoles(manifestRoles, userGeneratedRoles) {
    if (!manifestRoles && !userGeneratedRoles) {
        return null;
    }

    // Start with manifest roles
    const merged = manifestRoles ? { ...manifestRoles } : {};

    // Override with user-generated roles (if enabled)
    if (userGeneratedRoles && typeof userGeneratedRoles === 'object') {
        Object.assign(merged, userGeneratedRoles);
    }

    return merged;
}

// Appwrite membership role tokens allow only [a-zA-Z0-9._-]. Role definitions are
// keyed by display name (which may contain spaces/unicode), so we store an
// Appwrite-safe slug on the membership and resolve by matching slug(token) against
// slug(defName). Idempotent, and "owner" (Appwrite's intrinsic role) passes through.
function roleSlug(name) {
    if (name === 'owner') return 'owner';
    return String(name)
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9._-]+/g, '-')
        .replace(/^-+|-+$/g, '');
}

// Normalize custom roles for Appwrite: slugify tokens (so space/unicode names stay
// assignable) and add "owner" if any role requires it.
function normalizeRolesForAppwrite(customRoles, memberRoles, userGeneratedRoles = null) {
    if (!Array.isArray(customRoles)) {
        return customRoles;
    }

    const slugged = customRoles.map(role => roleSlug(role));

    // Merge manifest and user-generated roles
    const allRoles = mergeRoles(memberRoles, userGeneratedRoles);

    // If no roles config, return slugged tokens (Appwrite handles owner default)
    if (!allRoles || Object.keys(allRoles).length === 0) {
        return slugged;
    }

    // Which definition slugs require owner — checked by slug so this works whether the
    // incoming tokens are display names or already slugged.
    const ownerSlugs = new Set();
    for (const name of Object.keys(allRoles)) {
        if (roleRequiresOwner(name, allRoles)) ownerSlugs.add(roleSlug(name));
    }
    const requiresOwner = slugged.some(s => ownerSlugs.has(s));

    // If owner is already in the list, don't duplicate
    if (requiresOwner && !slugged.includes('owner')) {
        return [...slugged, 'owner'];
    }

    return slugged;
}

// Normalize Appwrite roles for display (filter "owner" if a custom role replaces it)
function normalizeRolesForDisplay(appwriteRoles, memberRoles, userGeneratedRoles = null) {
    if (!Array.isArray(appwriteRoles)) {
        return appwriteRoles;
    }

    // Merge manifest and user-generated roles
    const allRoles = mergeRoles(memberRoles, userGeneratedRoles);

    // If custom roles are defined, filter out "owner" (a background Appwrite role) and
    // translate slug tokens back to their display names (legacy exact-name tokens map
    // through slug() too; unknown tokens pass through as-is).
    if (allRoles && Object.keys(allRoles).length > 0) {
        const bySlug = {};
        for (const name of Object.keys(allRoles)) bySlug[roleSlug(name)] = name;
        return appwriteRoles
            .filter(role => role !== 'owner')
            .map(role => bySlug[roleSlug(role)] || role);
    }

    // If no custom roles config, show "owner" as-is (legacy behavior)
    return appwriteRoles;
}

// Get the primary role for display (first custom role, or "owner" if no custom roles)
function getPrimaryDisplayRole(appwriteRoles, memberRoles, userGeneratedRoles = null) {
    const displayRoles = normalizeRolesForDisplay(appwriteRoles, memberRoles, userGeneratedRoles);

    if (displayRoles.length === 0) {
        return null;
    }

    // Return first role (typically the most important)
    return displayRoles[0];
}

// Check if a user has a specific permission based on their roles
function hasPermission(userRoles, permission, memberRoles, userGeneratedRoles = null) {
    if (!Array.isArray(userRoles)) {
        return false;
    }

    // Merge manifest and user-generated roles
    const allRoles = mergeRoles(memberRoles, userGeneratedRoles);

    // If no custom roles config, owner has all permissions (including manageRoles)
    if (!allRoles || Object.keys(allRoles).length === 0) {
        // Owner always has all permissions when no custom roles are defined
        return userRoles.includes('owner');
    }

    // With custom roles defined, check ONLY custom roles — Appwrite auto-grants "owner"
    // alongside them, but permissions must stay limited to the custom role(s).
    const customRoles = userRoles.filter(role => role !== 'owner');

    // Only Appwrite's owner role (no custom role) → full owner permissions; no roles at all → none
    if (customRoles.length === 0) {
        return userRoles.includes('owner');
    }

    // Check if any of the user's custom roles has this permission. Match by slug so
    // display-name definitions resolve against slugged membership tokens, and legacy
    // exact-name tokens still resolve.
    const bySlug = {};
    for (const [name, perms] of Object.entries(allRoles)) bySlug[roleSlug(name)] = perms;
    for (const roleName of customRoles) {
        const rolePermissions = bySlug[roleSlug(roleName)];
        if (rolePermissions && Array.isArray(rolePermissions) && rolePermissions.includes(permission)) {
            return true;
        }
    }

    // User has custom roles but none of them grant this permission
    return false;
}

// Get creator role permissions (with fallback logic)
function getCreatorRolePermissions(memberRoles, creatorRole) {
    // If creatorRole specified and exists in memberRoles
    if (creatorRole && memberRoles && memberRoles[creatorRole]) {
        return memberRoles[creatorRole];
    }

    // If no creatorRole specified, find role with all owner permissions
    if (memberRoles) {
        for (const [roleName, permissions] of Object.entries(memberRoles)) {
            if (roleHasAllOwnerPermissions(roleName, memberRoles)) {
                return permissions;
            }
        }
        // If no role has all permissions, use first role
        const firstRole = Object.keys(memberRoles)[0];
        if (firstRole) {
            return memberRoles[firstRole];
        }
    }

    // Fallback: return empty array (will use Appwrite default: owner)
    return [];
}

// Initialize role abstraction
function initializeTeamsRoles() {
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
        if (store && !store._rolesInitialized) {
            // Add role abstraction methods to store
            store.getOwnerPermissions = function () {
                return getOwnerPermissions();
            };

            store.roleSlug = function (name) {
                return roleSlug(name);
            };

            store.validateRoleConfig = async function () {
                const appwriteConfig = await config.getAppwriteConfig();
                const memberRoles = appwriteConfig?.memberRoles || null;
                const creatorRole = appwriteConfig?.creatorRole || null;
                return validateRoleConfig(memberRoles, creatorRole);
            };

            store.roleRequiresOwner = async function (roleName) {
                const appwriteConfig = await config.getAppwriteConfig();
                const memberRoles = appwriteConfig?.memberRoles || null;
                return roleRequiresOwner(roleName, memberRoles);
            };

            store.roleHasAllOwnerPermissions = async function (roleName) {
                const appwriteConfig = await config.getAppwriteConfig();
                const memberRoles = appwriteConfig?.memberRoles || null;
                return roleHasAllOwnerPermissions(roleName, memberRoles);
            };

            // Boot prefetch of a team's prefs ({ value } | { error }); only a success is used, a failed or hung one gives way to the normal read
            store._seedTeamPrefs = function (teamId, request) {
                const hit = rolesCache.get(teamId);
                if ((hit && Date.now() - hit.at < ROLES_CACHE_TTL_MS) || !this._appwrite?.teams) return;
                const appwrite = this._appwrite;
                let timer;
                const wait = new Promise(r => { timer = setTimeout(() => r({ timedOut: true }), this._prefetchWaitMs ?? 3000); });
                const promise = Promise.race([request, wait]).then(answer => {
                    clearTimeout(timer);
                    if (!answer.timedOut && !answer.error) return { prefs: answer.value };
                    try {
                        return Promise.resolve(appwrite.teams.getPrefs({ teamId })).then(prefs => ({ prefs }), error => ({ error }));
                    } catch (error) {
                        return { error };
                    }
                });
                rolesCache.set(teamId, { at: Date.now(), promise });
            };

            store.getUserGeneratedRoles = async function (teamId) {
                if (!this._appwrite) {
                    return null;
                }
                return await getUserGeneratedRoles(teamId, this._appwrite);
            };

            store.getAllRoles = async function (teamId) {
                // Check if team still exists before trying to access preferences
                if (teamId && this.teams && !this.teams.find(t => t.$id === teamId)) {
                    // Team was deleted, return only memberRoles (no user-generated roles)
                    const appwriteConfig = await config.getAppwriteConfig();
                    return appwriteConfig?.memberRoles || null;
                }

                const appwriteConfig = await config.getAppwriteConfig();
                let memberRoles = appwriteConfig?.memberRoles || null;

                // Filter out deleted template roles from memberRoles
                if (memberRoles && teamId && window.ManifestAppwriteAuthTeamsRolesDefaults && this.getDeletedTemplateRoles) {
                    const deletedRoles = await this.getDeletedTemplateRoles(teamId);
                    if (deletedRoles && deletedRoles.length > 0) {
                        // Create a filtered copy of memberRoles without deleted template roles
                        const filteredMemberRoles = { ...memberRoles };
                        for (const deletedRoleName of deletedRoles) {
                            delete filteredMemberRoles[deletedRoleName];
                        }
                        memberRoles = filteredMemberRoles;
                    }
                }

                // Always check for user-generated roles (stored in team preferences)
                let userRoles = null;
                if (teamId && this._appwrite) {
                    userRoles = await this.getUserGeneratedRoles(teamId);
                }

                return mergeRoles(memberRoles, userRoles);
            };

            store.normalizeRolesForAppwrite = async function (customRoles, teamId = null) {
                const appwriteConfig = await config.getAppwriteConfig();
                const memberRoles = appwriteConfig?.memberRoles || null;

                // Always check for user-generated roles (stored in team preferences)
                let userRoles = null;
                if (teamId && this._appwrite) {
                    userRoles = await this.getUserGeneratedRoles(teamId);
                }

                return normalizeRolesForAppwrite(customRoles, memberRoles, userRoles);
            };

            store.normalizeRolesForDisplay = async function (appwriteRoles, teamId = null) {
                const appwriteConfig = await config.getAppwriteConfig();
                const memberRoles = appwriteConfig?.memberRoles || null;

                // Always check for user-generated roles (stored in team preferences)
                let userRoles = null;
                if (teamId && this._appwrite) {
                    userRoles = await this.getUserGeneratedRoles(teamId);
                }

                return normalizeRolesForDisplay(appwriteRoles, memberRoles, userRoles);
            };

            store.getPrimaryDisplayRole = async function (appwriteRoles, teamId = null) {
                const appwriteConfig = await config.getAppwriteConfig();
                const memberRoles = appwriteConfig?.memberRoles || null;

                // Always check for user-generated roles (stored in team preferences)
                let userRoles = null;
                if (teamId && this._appwrite) {
                    userRoles = await this.getUserGeneratedRoles(teamId);
                }

                return getPrimaryDisplayRole(appwriteRoles, memberRoles, userRoles);
            };

            store.hasPermission = async function (userRoles, permission, teamId = null) {
                const appwriteConfig = await config.getAppwriteConfig();
                const memberRoles = appwriteConfig?.memberRoles || null;

                // Always check for user-generated roles (stored in team preferences)
                let userGenRoles = null;
                if (teamId && this._appwrite) {
                    userGenRoles = await this.getUserGeneratedRoles(teamId);
                }

                return hasPermission(userRoles, permission, memberRoles, userGenRoles);
            };

            store.getCreatorRolePermissions = async function () {
                const appwriteConfig = await config.getAppwriteConfig();
                const memberRoles = appwriteConfig?.memberRoles || null;
                const creatorRole = appwriteConfig?.creatorRole || null;
                return getCreatorRolePermissions(memberRoles, creatorRole);
            };

            // Check if custom roles are configured
            store.hasCustomRoles = async function () {
                const appwriteConfig = await config.getAppwriteConfig();
                const memberRoles = appwriteConfig?.memberRoles || null;
                return memberRoles && Object.keys(memberRoles).length > 0;
            };

            // Check if user can manage roles (has manageRoles permission)
            store.canManageRoles = async function () {
                if (!this.currentTeam || !this.currentTeamMemberships || !this.user) {
                    return false;
                }
                return await this.hasTeamPermission('manageRoles');
            };

            // Alias for backwards compatibility
            store.canCreateRoles = store.canManageRoles;

            store._rolesInitialized = true;
        } else if (!store) {
            setTimeout(waitForStore, 50);
        }
    };

    setTimeout(waitForStore, 100);
}

// Initialize when Alpine is ready
document.addEventListener('alpine:init', () => {
    try {
        initializeTeamsRoles();
    } catch (error) {
        // Failed to initialize teams roles
    }
});

// Also try immediately if Alpine is already available
if (typeof Alpine !== 'undefined') {
    try {
        initializeTeamsRoles();
    } catch (error) {
        // Alpine might not be fully initialized yet, that's okay
    }
}

// Export roles interface
window.ManifestAppwriteAuthTeamsRoles = {
    initialize: initializeTeamsRoles,
    getOwnerPermissions,
    validateRoleConfig,
    roleRequiresOwner,
    roleHasAllOwnerPermissions,
    getUserGeneratedRoles,
    mergeRoles,
    roleSlug,
    normalizeRolesForAppwrite,
    normalizeRolesForDisplay,
    getPrimaryDisplayRole,
    hasPermission,
    getCreatorRolePermissions
};


/* Auth teams - User-generated roles management */

// Add user-generated role methods to auth store
function initializeTeamsUserRoles() {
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
        if (store && !store.createUserRole) {
            // Create user-generated role
            store.createUserRole = async function (teamId, roleName, permissions) {
                if (!this._appwrite) {
                    this._appwrite = await config.getAppwriteClient();
                }
                if (!this._appwrite) {
                    return { success: false, error: 'Appwrite not configured' };
                }

                if (!this.isAuthenticated) {
                    return { success: false, error: 'You must be signed in to create roles' };
                }

                // Check if user has manageRoles permission
                if (!this.hasTeamPermission || !await this.hasTeamPermission('manageRoles')) {
                    return { success: false, error: 'You do not have permission to create roles' };
                }

                if (!roleName || !roleName.trim()) {
                    return { success: false, error: 'Role name is required' };
                }

                if (!Array.isArray(permissions)) {
                    return { success: false, error: 'Permissions must be an array' };
                }

                // Set operation-specific loading state
                this._creatingRole = true;
                this.error = null;

                try {
                    // Get current team preferences (preserve all existing prefs)
                    const currentPrefs = await this._appwrite.teams.getPrefs({ teamId });
                    // Ensure we have a fresh copy of roles, not a shared reference
                    const currentRoles = currentPrefs?.roles ? { ...currentPrefs.roles } : {};

                    // Check if role already exists
                    if (currentRoles[roleName]) {
                        return { success: false, error: `Role "${roleName}" already exists` };
                    }

                    // Add new role
                    const updatedRoles = {
                        ...currentRoles,
                        [roleName]: permissions
                    };

                    // Update team preferences (preserve all other preferences)
                    const updatedPrefs = {
                        ...currentPrefs,
                        roles: updatedRoles
                    };
                    await writeTeamPrefs(this._appwrite, teamId, updatedPrefs);

                    // Refresh permission cache to update UI
                    if (this.refreshPermissionCache) {
                        await this.refreshPermissionCache();
                    }

                    // Also update per-team cache for this specific team
                    if (this.getAllRoles) {
                        const allRoles = await this.getAllRoles(teamId);
                        const rolesCopy = allRoles ? { ...allRoles } : {};
                        if (!this._allRolesCacheByTeam) this._allRolesCacheByTeam = {};
                        this._allRolesCacheByTeam[teamId] = rolesCopy;
                        // Also update _allRolesCache if this is the current team
                        if (this.currentTeam && this.currentTeam.$id === teamId) {
                            this._allRolesCache = { ...rolesCopy };
                        }
                    }

                    return { success: true, role: { name: roleName, permissions } };
                } catch (error) {
                    this.error = error.message;
                    return { success: false, error: error.message };
                } finally {
                    this._creatingRole = false;
                }
            };

            // Convenience method: create role using newRoleName and newRolePermissions properties
            store.createRoleFromInputs = async function (teamId) {
                if (!teamId) {
                    return { success: false, error: 'Team ID is required' };
                }

                // Ensure role name is a string
                const roleName = String(this.newRoleName || '').trim();
                // newRolePermissions is now an array (from checkboxes)
                const permissions = Array.isArray(this.newRolePermissions)
                    ? this.newRolePermissions.filter(p => p && typeof p === 'string')
                    : [];

                if (!roleName) {
                    return { success: false, error: 'Role name is required' };
                }

                const result = await this.createUserRole(teamId, roleName, permissions);
                if (result.success) {
                    this.newRoleName = ''; // Clear inputs
                    this.newRolePermissions = []; // Clear permissions array
                }
                return result;
            };

            // Update user-generated role (permissions only)
            store.updateUserRole = async function (teamId, roleName, permissions) {
                if (!this._appwrite) {
                    this._appwrite = await config.getAppwriteClient();
                }
                if (!this._appwrite) {
                    return { success: false, error: 'Appwrite not configured' };
                }

                if (!this.isAuthenticated) {
                    return { success: false, error: 'You must be signed in to update roles' };
                }

                // Check if user has manageRoles permission
                if (!this.hasTeamPermission || !await this.hasTeamPermission('manageRoles')) {
                    return { success: false, error: 'You do not have permission to update roles' };
                }

                if (!roleName || !roleName.trim()) {
                    return { success: false, error: 'Role name is required' };
                }

                if (!Array.isArray(permissions)) {
                    return { success: false, error: 'Permissions must be an array' };
                }

                // Set operation-specific loading state
                this._updatingRole = { teamId, roleName };
                this.error = null;

                try {
                    // Get current team preferences (preserve all existing prefs)
                    const currentPrefs = await this._appwrite.teams.getPrefs({ teamId });
                    // Ensure we have a fresh copy of roles, not a shared reference
                    const currentRoles = currentPrefs?.roles ? { ...currentPrefs.roles } : {};

                    // Check if role exists
                    if (!currentRoles[roleName]) {
                        // Revert optimistic update
                        if (this.getAllRoles) {
                            const allRoles = await this.getAllRoles(teamId);
                            const rolesCopy = allRoles ? { ...allRoles } : {};
                            if (!this._allRolesCacheByTeam) this._allRolesCacheByTeam = {};
                            this._allRolesCacheByTeam[teamId] = rolesCopy;
                            if (this.currentTeam && this.currentTeam.$id === teamId) {
                                this._allRolesCache = { ...rolesCopy };
                            }
                        }
                        return { success: false, error: `Role "${roleName}" does not exist` };
                    }

                    // Update role permissions
                    const updatedRoles = {
                        ...currentRoles,
                        [roleName]: permissions
                    };

                    // Update team preferences (preserve all other preferences)
                    const updatedPrefs = {
                        ...currentPrefs,
                        roles: updatedRoles
                    };
                    await writeTeamPrefs(this._appwrite, teamId, updatedPrefs);

                    // Refresh permission cache to update UI
                    if (this.refreshPermissionCache) {
                        await this.refreshPermissionCache();
                    }

                    // Also update per-team cache for this specific team (create new object reference for reactivity)
                    if (this.getAllRoles) {
                        const allRoles = await this.getAllRoles(teamId);
                        const rolesCopy = allRoles ? { ...allRoles } : {};
                        if (!this._allRolesCacheByTeam) this._allRolesCacheByTeam = {};
                        this._allRolesCacheByTeam[teamId] = { ...rolesCopy };

                        // Also update _allRolesCache if this is the current team
                        if (this.currentTeam && this.currentTeam.$id === teamId) {
                            this._allRolesCache = { ...rolesCopy };
                        }
                    }

                    return { success: true, role: { name: roleName, permissions } };
                } catch (error) {
                    this.error = error.message;
                    return { success: false, error: error.message };
                } finally {
                    this._updatingRole = null;
                }
            };

            // Rename a user-generated role
            store.renameUserRole = async function (teamId, oldRoleName, newRoleName) {
                if (!this._appwrite) {
                    this._appwrite = await config.getAppwriteClient();
                }
                if (!this._appwrite) {
                    return { success: false, error: 'Appwrite not configured' };
                }

                if (!this.isAuthenticated) {
                    return { success: false, error: 'You must be signed in to rename roles' };
                }

                // Check if user has manageRoles permission
                if (!this.hasTeamPermission || !await this.hasTeamPermission('manageRoles')) {
                    return { success: false, error: 'You do not have permission to rename roles' };
                }

                oldRoleName = String(oldRoleName || '').trim();
                newRoleName = String(newRoleName || '').trim();

                if (!oldRoleName || !newRoleName) {
                    return { success: false, error: 'Both old and new role names are required' };
                }

                if (oldRoleName === newRoleName) {
                    return { success: false, error: 'New role name must be different from the current name' };
                }

                // Check if role is permanent (cannot be renamed)
                if (this.isRolePermanent && await this.isRolePermanent(teamId, oldRoleName)) {
                    return { success: false, error: 'Permanent roles cannot be renamed' };
                }

                // Set operation-specific loading state
                this._updatingRole = { teamId, roleName: oldRoleName };
                this.error = null;

                try {
                    // Get current team preferences (preserve all existing prefs)
                    const currentPrefs = await this._appwrite.teams.getPrefs({ teamId });
                    // Ensure we have a fresh copy of roles, not a shared reference
                    const currentRoles = currentPrefs?.roles ? { ...currentPrefs.roles } : {};

                    // Check if old role exists
                    if (!currentRoles[oldRoleName]) {
                        return { success: false, error: `Role "${oldRoleName}" does not exist` };
                    }

                    // Check if new role name already exists
                    if (currentRoles[newRoleName]) {
                        return { success: false, error: `Role "${newRoleName}" already exists` };
                    }

                    // Get permissions from old role
                    const permissions = Array.isArray(currentRoles[oldRoleName])
                        ? [...currentRoles[oldRoleName]]
                        : [];

                    // Create updated roles object: remove old, add new
                    const updatedRoles = { ...currentRoles };
                    delete updatedRoles[oldRoleName];
                    updatedRoles[newRoleName] = permissions;

                    // Update team preferences (preserve all other preferences)
                    const updatedPrefs = {
                        ...currentPrefs,
                        roles: updatedRoles
                    };
                    await writeTeamPrefs(this._appwrite, teamId, updatedPrefs);

                    // Update all memberships that have the old role name to use the new role name
                    // This prevents data drift where role names in memberships don't match role definitions
                    try {
                        if (this._listAllMemberships) {
                            const membershipsResult = await this._listAllMemberships(teamId);
                            if (membershipsResult && membershipsResult.success && membershipsResult.memberships) {
                                const memberships = membershipsResult.memberships;
                                let updatedCount = 0;

                                for (const membership of memberships) {
                                    if (membership.roles && Array.isArray(membership.roles)) {
                                        // Check if membership has the old role name
                                        const hasOldRole = membership.roles.includes(oldRoleName);

                                        if (hasOldRole) {
                                            // Replace old role name with new role name
                                            const updatedRoles = membership.roles.map(role =>
                                                role === oldRoleName ? newRoleName : role
                                            );

                                            // Update membership with new roles
                                            if (this.updateMembership) {
                                                await this.updateMembership(teamId, membership.$id, updatedRoles);
                                                updatedCount++;
                                            }
                                        }
                                    }
                                }
                            }
                        }
                    } catch (membershipError) {
                        // Log error but don't fail the rename operation
                    }

                    // Refresh permission cache to update UI
                    if (this.refreshPermissionCache) {
                        await this.refreshPermissionCache();
                    }

                    // Refresh memberships to update UI with new role names
                    if (this.listMemberships && this.currentTeam && this.currentTeam.$id === teamId) {
                        await this.listMemberships(teamId);
                    }

                    // Also update per-team cache for this specific team (create new object reference for reactivity)
                    if (this.getAllRoles) {
                        const allRoles = await this.getAllRoles(teamId);
                        const rolesCopy = allRoles ? { ...allRoles } : {};
                        if (!this._allRolesCacheByTeam) this._allRolesCacheByTeam = {};
                        this._allRolesCacheByTeam[teamId] = { ...rolesCopy };

                        // Also update _allRolesCache if this is the current team
                        if (this.currentTeam && this.currentTeam.$id === teamId) {
                            this._allRolesCache = { ...rolesCopy };
                        }
                    }

                    return { success: true, role: { name: newRoleName, permissions } };
                } catch (error) {
                    this.error = error.message;
                    return { success: false, error: error.message };
                } finally {
                    this._updatingRole = null;
                }
            };

            // Delete user-generated role
            store.deleteUserRole = async function (teamId, roleName) {
                if (!this._appwrite) {
                    this._appwrite = await config.getAppwriteClient();
                }
                if (!this._appwrite) {
                    return { success: false, error: 'Appwrite not configured' };
                }

                if (!this.isAuthenticated) {
                    return { success: false, error: 'You must be signed in to delete roles' };
                }

                // Check if user has manageRoles permission
                if (!this.hasTeamPermission || !await this.hasTeamPermission('manageRoles')) {
                    return { success: false, error: 'You do not have permission to delete roles' };
                }

                if (!roleName || !roleName.trim()) {
                    return { success: false, error: 'Role name is required' };
                }

                // Check if role is permanent (cannot be deleted)
                if (this.isRolePermanent && await this.isRolePermanent(teamId, roleName)) {
                    return { success: false, error: 'This role cannot be deleted' };
                }

                // Set operation-specific loading state
                this._deletingRole = { teamId, roleName };
                this.error = null;

                try {
                    // Check if role is assigned to any members (UI/platform requirement)
                    if (this._listAllMemberships) {
                        // Every member is checked; if they cannot all be read, the role is kept
                        const membershipsResult = await this._listAllMemberships(teamId);
                        if (!membershipsResult.success) {
                            return { success: false, error: `Could not check whether role "${roleName}" is assigned: ${membershipsResult.error}` };
                        }
                        const roleInUse = (membershipsResult.memberships || []).some(m =>
                            m.roles && Array.isArray(m.roles) && m.roles.includes(roleName)
                        );
                        if (roleInUse) {
                            return {
                                success: false,
                                error: `Cannot delete role "${roleName}" - it is assigned to one or more team members. Please reassign members to other roles first.`
                            };
                        }
                    }

                    // Get current team preferences (preserve all existing prefs)
                    const currentPrefs = await this._appwrite.teams.getPrefs({ teamId });
                    // Ensure we have a fresh copy of roles, not a shared reference
                    const currentRoles = currentPrefs?.roles ? { ...currentPrefs.roles } : {};

                    // Check if role exists in team preferences OR if it's a template role (which might only exist in manifest)
                    const roleExistsInPrefs = !!currentRoles[roleName];
                    let isTemplateRole = false;
                    if (!roleExistsInPrefs && window.ManifestAppwriteAuthTeamsRolesDefaults && this.isRoleTemplate) {
                        isTemplateRole = await this.isRoleTemplate(teamId, roleName);
                    }

                    if (!roleExistsInPrefs && !isTemplateRole) {
                        return { success: false, error: `Role "${roleName}" does not exist` };
                    }

                    // Track deleted template role (don't recreate it, but allow reapplying)
                    // Note: isTemplateRole was already checked above if role doesn't exist in prefs
                    if (!isTemplateRole && window.ManifestAppwriteAuthTeamsRolesDefaults && this.isRoleTemplate) {
                        isTemplateRole = await this.isRoleTemplate(teamId, roleName);
                    }
                    if (isTemplateRole) {
                        // Store deletion in team preferences (shared across all team members)
                        // This ensures all team members see the role as deleted, not just the user who deleted it
                        try {
                            // Get current team preferences
                            const currentPrefs = await this._appwrite.teams.getPrefs({ teamId });

                            // Get existing deleted template roles list
                            let deletedRoles = [];
                            if (currentPrefs && currentPrefs.deletedTemplateRoles && Array.isArray(currentPrefs.deletedTemplateRoles)) {
                                deletedRoles = [...currentPrefs.deletedTemplateRoles];
                            }

                            // Add role to deleted list if not already there
                            if (!deletedRoles.includes(roleName)) {
                                deletedRoles.push(roleName);

                                // Update team preferences with deleted roles list
                                const updatedPrefs = {
                                    ...currentPrefs,
                                    deletedTemplateRoles: deletedRoles
                                };

                                await writeTeamPrefs(this._appwrite, teamId, updatedPrefs);
                            }
                        } catch (e) {
                            // Fallback to localStorage for backwards compatibility
                            try {
                                const userId = this.user?.$id;
                                if (userId) {
                                    const key = `manifest:deleted-roles:${userId}:${teamId}`;
                                    const deleted = JSON.parse(localStorage.getItem(key) || '[]');
                                    if (!deleted.includes(roleName)) {
                                        deleted.push(roleName);
                                        localStorage.setItem(key, JSON.stringify(deleted));
                                    }
                                }
                            } catch (e2) {
                                // Failed to track deleted role in localStorage
                            }
                        }
                    }

                    // Remove role from team preferences (if it exists there)
                    const updatedRoles = { ...currentRoles };
                    if (roleExistsInPrefs) {
                        delete updatedRoles[roleName];
                    }

                    // Update team preferences only if role existed in prefs (preserve all other preferences)
                    if (roleExistsInPrefs) {
                        const updatedPrefs = {
                            ...currentPrefs,
                            roles: updatedRoles
                        };
                        await writeTeamPrefs(this._appwrite, teamId, updatedPrefs);
                    }

                    // Update per-team cache for this specific team (create new object reference for reactivity)
                    if (this.getAllRoles) {
                        const allRoles = await this.getAllRoles(teamId);
                        const rolesCopy = allRoles ? { ...allRoles } : {};
                        if (!this._allRolesCacheByTeam) this._allRolesCacheByTeam = {};
                        // Create new object reference to ensure Alpine reactivity
                        this._allRolesCacheByTeam[teamId] = { ...rolesCopy };

                        // Also update _allRolesCache if this is the current team
                        if (this.currentTeam && this.currentTeam.$id === teamId) {
                            this._allRolesCache = { ...rolesCopy };
                        }

                        // Update permanent role cache for remaining roles
                        if (!this._rolePermanentCache) this._rolePermanentCache = {};
                        if (!this._rolePermanentCache[teamId]) this._rolePermanentCache[teamId] = {};
                        if (this.isRolePermanent) {
                            for (const rName of Object.keys(rolesCopy)) {
                                await this.isRolePermanent(teamId, rName);
                            }
                            // Remove deleted role from cache
                            if (this._rolePermanentCache[teamId][roleName] !== undefined) {
                                delete this._rolePermanentCache[teamId][roleName];
                            }
                        }
                    }

                    // Refresh permission cache to update UI (after cache updates)
                    if (this.refreshPermissionCache) {
                        await this.refreshPermissionCache();
                    }

                    return { success: true };
                } catch (error) {
                    this.error = error.message;
                    return { success: false, error: error.message };
                } finally {
                    this._deletingRole = null;
                }
            };

            // Check if role is user-generated (stored in team preferences, not in manifest)
            store.isUserGeneratedRole = async function (teamId, roleName) {
                if (!this._appwrite) {
                    return false;
                }

                try {
                    const userRoles = await this.getUserGeneratedRoles(teamId);
                    return userRoles && userRoles[roleName] !== undefined;
                } catch (error) {
                    return false;
                }
            };
        } else if (!store) {
            setTimeout(waitForStore, 50);
        }
    };

    setTimeout(waitForStore, 100);
}

// Initialize when Alpine is ready
document.addEventListener('alpine:init', () => {
    try {
        initializeTeamsUserRoles();
    } catch (error) {
        // Failed to initialize teams user roles
    }
});

// Also try immediately if Alpine is already available
if (typeof Alpine !== 'undefined') {
    try {
        initializeTeamsUserRoles();
    } catch (error) {
        // Alpine might not be fully initialized yet, that's okay
    }
}

// Export user roles interface
window.ManifestAppwriteAuthTeamsUserRoles = {
    initialize: initializeTeamsUserRoles
};



/* Auth teams - Membership operations */

// The Users service is server-only (node-appwrite); it is never present on the
// browser SDK, so member-email enrichment degrades gracefully. Warn once rather
// than on every membership lookup to avoid flooding the console. The flag lives on
// window (not a module `let`) so "once" holds across the whole page even if the
// bundle is evaluated more than once or memberships load concurrently.
function _warnUsersServiceOnce() {
    if (typeof window !== 'undefined') {
        if (window.__manifestAuthUsersServiceWarned) return;
        window.__manifestAuthUsersServiceWarned = true;
    }
    console.warn('[Manifest Appwrite Auth] Users service unavailable on the browser SDK — member emails will not be enriched. (This is expected; logged once.)');
}

// Add membership methods to auth store
function initializeTeamsMembers() {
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
        if (store && !store.inviteMember) {
            // Invite member to team
            store.inviteMember = async function (teamId, roles, email = null, userId = null, phone = null, url = null, name = null, { allowNoRoles = false } = {}) {
                if (!this._appwrite) {
                    this._appwrite = await config.getAppwriteClient();
                }
                if (!this._appwrite) {
                    return { success: false, error: 'Appwrite not configured' };
                }

                if (!this.isAuthenticated) {
                    return { success: false, error: 'You must be signed in to invite members' };
                }

                if (!email && !userId && !phone) {
                    return { success: false, error: 'You must provide email, userId, or phone' };
                }

                // Use current URL as default redirect if not provided
                if (!url) {
                    const currentUrl = new URL(window.location.href);
                    url = `${currentUrl.origin}${currentUrl.pathname}`;
                }

                // Set operation-specific loading state
                this._invitingMember = true;
                this.error = null;

                try {
                    // Ensure roles is an array
                    let rolesArray = Array.isArray(roles) ? roles : (roles ? [roles] : []);

                    // With custom roles defined, a role-less invite is refused rather than sent as owner
                    let hasCustomRoles = false;
                    if (rolesArray.length === 0) {
                        const appwriteConfig = await config.getAppwriteConfig();
                        const teamRoles = this.getUserGeneratedRoles ? await this.getUserGeneratedRoles(teamId) : null;
                        hasCustomRoles = Object.keys(appwriteConfig?.memberRoles || {}).length > 0
                            || Object.keys(teamRoles || {}).length > 0;
                        if (hasCustomRoles && !allowNoRoles) {
                            this.error = 'Choose at least one role for this invite.';
                            return { success: false, error: this.error };
                        }
                    }

                    // Normalize roles for Appwrite (add "owner" if custom roles require it)
                    let normalizedRoles = rolesArray;
                    if (this.normalizeRolesForAppwrite && rolesArray.length > 0) {
                        normalizedRoles = await this.normalizeRolesForAppwrite(rolesArray, teamId);
                    }

                    // If no roles provided, use default "owner" role (Appwrite requires at least one role)
                    if ((!normalizedRoles || normalizedRoles.length === 0) && !hasCustomRoles) {
                        normalizedRoles = ['owner'];
                    }

                    // Build the membership creation params (only include defined values)
                    const membershipParams = {
                        teamId: teamId,
                        roles: normalizedRoles
                    };

                    // Only include email, userId, or phone if provided (not empty strings)
                    if (email && email.trim()) {
                        membershipParams.email = email.trim();
                    } else if (userId && userId.trim()) {
                        membershipParams.userId = userId.trim();
                    } else if (phone && phone.trim()) {
                        membershipParams.phone = phone.trim();
                    }

                    // Include optional parameters if provided
                    if (url && url.trim()) {
                        membershipParams.url = url.trim();
                    }
                    if (name && name.trim()) {
                        membershipParams.name = name.trim();
                    }

                    const result = await this._appwrite.teams.createMembership(membershipParams);

                    // Surface the requested vs. stored tokens. They diverge by design —
                    // role names are slugified for Appwrite, and owner-level roles carry the
                    // "owner" token — so `normalized: true` signals an intentional transform,
                    // not a failed write.
                    const normalized = !(rolesArray.length === normalizedRoles.length
                        && rolesArray.every((r, i) => r === normalizedRoles[i]));
                    return { success: true, membership: result, requestedRoles: rolesArray, normalizedRoles, normalized };
                } catch (error) {
                    this.error = error.message;
                    return { success: false, error: error.message };
                } finally {
                    this._invitingMember = false;
                }
            };

            // List team memberships
            store.listMemberships = async function (teamId, queries = [], search = '', { prefetched = null } = {}) {
                if (!this._appwrite) {
                    this._appwrite = await config.getAppwriteClient();
                }
                if (!this._appwrite) {
                    return { success: false, error: 'Appwrite not configured' };
                }

                if (!this.isAuthenticated) {
                    return { success: false, error: 'You must be signed in to list memberships' };
                }

                try {
                    const ownQueries = !!(queries && queries.length);
                    // A listing with no queries of its own uses auth.teams.memberLimit when set
                    if (!queries || queries.length === 0) {
                        const memberQueries = this._memberQueries ? this._memberQueries(this._appwriteConfig || await config.getAppwriteConfig()) : [];
                        if (memberQueries.length) queries = memberQueries;
                    }
                    const params = {
                        teamId: teamId,
                        queries: queries
                    };
                    if (search && search.trim().length > 0) {
                        params.search = search;
                    }
                    // Boot prefetch of the starting team: once, for this team, user, epoch and queries
                    const userId = this.user?.$id;
                    const early = prefetched && !prefetched.used && prefetched.teamId === teamId && !params.search && prefetched.userId === userId
                        && prefetched.authEpoch === this._authEpoch && prefetched.teamsEpoch === this._teamsEpoch
                        && JSON.stringify(prefetched.queries) === JSON.stringify(queries) ? prefetched : null;
                    if (early) {
                        early.used = true;
                        if (this._seedTeamPrefs) this._seedTeamPrefs(teamId, early.prefs);
                    }
                    const request = early ? null : this._appwrite.teams.listMemberships(params);
                    // The current team's prefs are needed next (display roles, permissions): read them alongside
                    if (this.currentTeam?.$id === teamId && this.getUserGeneratedRoles) this.getUserGeneratedRoles(teamId).catch(() => { });
                    let result = null;
                    if (early) {
                        let timer;
                        const answer = await Promise.race([early.members, new Promise(r => { timer = setTimeout(() => r({ timedOut: true }), this._prefetchWaitMs ?? 3000); })]);
                        clearTimeout(timer);
                        if (!answer.timedOut && !answer.error && answer.value && early.authEpoch === this._authEpoch
                            && early.teamsEpoch === this._teamsEpoch && this.user?.$id === userId) result = answer.value;
                    }
                    if (!result) result = await (request || this._appwrite.teams.listMemberships(params));
                    let memberships = result.memberships || [];

                    // Enhance memberships with user email if missing
                    // Appwrite membership objects have 'email' for pending invites, confirmed members need user lookup
                    for (const membership of memberships) {
                        // Log all membership properties to debug
                        const allProps = Object.keys(membership);
                        const allPropValues = {};
                        allProps.forEach(prop => {
                            const value = membership[prop];
                            // Only log string/number values, skip objects/arrays
                            if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
                                allPropValues[prop] = value;
                            } else if (value && typeof value === 'object') {
                                allPropValues[prop] = Array.isArray(value) ? `[Array(${value.length})]` : '[Object]';
                            }
                        });

                        // For pending invites, email should already be in membership.email
                        // For confirmed members, we need to look it up
                        if (!membership.email && !membership.userEmail) {
                            try {
                                // For the current user, use the auth store's user object
                                if (this.user && this.user.$id === membership.userId && this.user.email) {
                                    membership.email = this.user.email;
                                    membership.userEmail = this.user.email;
                                } else if (membership.userId && membership.confirm === true) {
                                    // For confirmed members, try to fetch user details
                                    // Note: This requires 'users.read' permission
                                    try {
                                        // Check if users service is available
                                        if (!this._appwrite || !this._appwrite.users || typeof this._appwrite.users.get !== 'function') {
                                            _warnUsersServiceOnce();
                                        } else {
                                            const user = await this._appwrite.users.get({ userId: membership.userId });
                                            if (user && user.email) {
                                                membership.email = user.email;
                                                membership.userEmail = user.email;
                                            } else {
                                                console.warn('[Manifest Appwrite Auth] User fetched but no email found');
                                            }
                                        }
                                    } catch (e) {
                                        console.warn('[Manifest Appwrite Auth] Failed to fetch user:', e.message);
                                        // Silently fail if we can't fetch user (permission issue or user deleted)
                                    }
                                } else if (membership.confirm === false) {
                                    // For pending invites, try to get email from membership object
                                    // Appwrite may store it in different properties
                                    const possibleEmailProps = ['email', 'userEmail', 'inviteeEmail', 'invitedEmail', 'userName'];
                                    let foundEmail = null;
                                    for (const prop of possibleEmailProps) {
                                        const value = membership[prop];
                                        if (value && typeof value === 'string' && value.includes('@')) {
                                            foundEmail = value;
                                            break;
                                        }
                                    }
                                    if (foundEmail) {
                                        membership.email = foundEmail;
                                        membership.userEmail = foundEmail;
                                    } else {
                                        // If still not found and we have userId, try fetching user
                                        if (membership.userId) {
                                            try {
                                                // Check if users service is available
                                                if (!this._appwrite || !this._appwrite.users || typeof this._appwrite.users.get !== 'function') {
                                                    _warnUsersServiceOnce();
                                                } else {
                                                    const user = await this._appwrite.users.get({ userId: membership.userId });
                                                    if (user && user.email) {
                                                        membership.email = user.email;
                                                        membership.userEmail = user.email;
                                                    }
                                                }
                                            } catch (e) {
                                                console.warn('[Manifest Appwrite Auth] Failed to fetch user for pending invite:', e.message);
                                            }
                                        } else {
                                            console.warn('[Manifest Appwrite Auth] Pending invite has no email and no userId');
                                        }
                                    }
                                }
                            } catch (e) {
                                // Silently continue if user lookup fails
                            }
                        }
                        // Ensure both properties are set for consistency
                        if (membership.email && !membership.userEmail) {
                            membership.userEmail = membership.email;
                        }
                        if (membership.userEmail && !membership.email) {
                            membership.email = membership.userEmail;
                        }
                    }

                    // Normalize roles for display (filter "owner" if custom role replaces it)
                    if (this.normalizeRolesForDisplay) {
                        for (const membership of memberships) {
                            if (membership.roles && Array.isArray(membership.roles)) {
                                membership.displayRoles = await this.normalizeRolesForDisplay(membership.roles, teamId);
                            }
                        }
                    }

                    // Roles come from the user's own membership, even when this page does not include it
                    if (this.currentTeam?.$id === teamId && this._resolveOwnMembership) {
                        await this._resolveOwnMembership(teamId, memberships, result.total || 0, ownQueries || !!params.search);
                    }

                    // Update currentTeamMemberships if this is the current team
                    // Use spread operator to create new array reference for Alpine reactivity
                    if (this.currentTeam && this.currentTeam.$id === teamId) {
                        this.currentTeamMemberships = [...memberships];
                        this.currentTeamMembershipsTotal = result.total || memberships.length;
                        // Refresh permission cache after loading memberships
                        if (this.refreshPermissionCache) {
                            await this.refreshPermissionCache();
                        }
                    }

                    return { success: true, memberships: memberships, total: result.total || 0 };
                } catch (error) {
                    // Handle "team not found" errors gracefully (e.g., team was just deleted)
                    if (error.message && error.message.includes('could not be found')) {
                        // Silently return empty memberships for deleted teams
                        if (this.currentTeam && this.currentTeam.$id === teamId) {
                            this.currentTeamMemberships = [];
                            this.currentTeamMembershipsTotal = 0;
                        }
                        return { success: true, memberships: [], total: 0 };
                    }
                    this.error = error.message;
                    return { success: false, error: error.message };
                }
            };

            // Get membership
            store.getMembership = async function (teamId, membershipId) {
                if (!this._appwrite) {
                    this._appwrite = await config.getAppwriteClient();
                }
                if (!this._appwrite) {
                    return { success: false, error: 'Appwrite not configured' };
                }

                if (!this.isAuthenticated) {
                    return { success: false, error: 'You must be signed in to get membership details' };
                }

                try {
                    const result = await this._appwrite.teams.getMembership({
                        teamId: teamId,
                        membershipId: membershipId
                    });

                    return { success: true, membership: result };
                } catch (error) {
                    this.error = error.message;
                    return { success: false, error: error.message };
                }
            };

            // Update membership roles
            store.updateMembership = async function (teamId, membershipId, roles) {
                if (!this._appwrite) {
                    this._appwrite = await config.getAppwriteClient();
                }
                if (!this._appwrite) {
                    return { success: false, error: 'Appwrite not configured' };
                }

                if (!this.isAuthenticated) {
                    return { success: false, error: 'You must be signed in to update membership' };
                }

                const onCurrentTeam = this.currentTeam?.$id === teamId;
                let own = null;
                if (this.user) {
                    if (onCurrentTeam) {
                        const mine = this.currentTeamMemberships?.find(m => m.$id === membershipId && m.userId === this.user.$id)
                            || this._currentMembership?.();
                        if (mine?.$id === membershipId) own = mine;
                    } else {
                        // Permissions are known for the current team only: look the membership up
                        try {
                            const found = await this._appwrite.teams.getMembership({ teamId, membershipId });
                            if (found?.userId === this.user.$id) own = found;
                        } catch (e) {
                            return { success: false, error: 'You do not have permission to update member roles' };
                        }
                    }
                }

                const canUpdateMembers = !!this.hasTeamPermission && await this.hasTeamPermission('updateMembers');
                if (!own) {
                    if (!canUpdateMembers) {
                        return { success: false, error: 'You do not have permission to update member roles' };
                    }
                } else if (!canUpdateMembers || !onCurrentTeam) {
                    // Without updateMembers a member may drop their own roles, never add one
                    const slug = this.roleSlug || (x => x);
                    const held = new Set((own.roles || []).map(slug));
                    const wanted = this.normalizeRolesForAppwrite ? await this.normalizeRolesForAppwrite(roles, teamId) : roles;
                    if (!Array.isArray(wanted) || wanted.some(role => !held.has(role))) {
                        return { success: false, error: 'You do not have permission to change your own roles' };
                    }
                }

                // Set operation-specific loading state
                this._updatingMember = membershipId;
                this.error = null;

                // Optimistically update the UI immediately (only the current team's list is shown)
                if (this.currentTeam?.$id === teamId && this.currentTeamMemberships && Array.isArray(this.currentTeamMemberships)) {
                    const membershipIndex = this.currentTeamMemberships.findIndex(m => m.$id === membershipId);
                    if (membershipIndex >= 0) {
                        // Optimistically update membership with new roles
                        this.currentTeamMemberships = [
                            ...this.currentTeamMemberships.slice(0, membershipIndex),
                            { ...this.currentTeamMemberships[membershipIndex], roles: roles },
                            ...this.currentTeamMemberships.slice(membershipIndex + 1)
                        ];
                    }
                }

                try {
                    // Normalize roles for Appwrite (add "owner" if custom roles require it)
                    let normalizedRoles = roles;
                    if (this.normalizeRolesForAppwrite) {
                        normalizedRoles = await this.normalizeRolesForAppwrite(roles, teamId);
                    }

                    const result = await this._appwrite.teams.updateMembership({
                        teamId: teamId,
                        membershipId: membershipId,
                        roles: normalizedRoles
                    });

                    // Check if this was the current user's membership (before refreshing)
                    const isCurrentUser = this.user && result.membership && result.membership.userId === this.user.$id;

                    // Refresh memberships if this was the current team
                    if (this.currentTeam && this.currentTeam.$id === teamId && this.listMemberships) {
                        await this.listMemberships(teamId);
                    }

                    // Refresh permission cache if this was the current user's membership
                    // (This must happen after listMemberships so currentTeamMemberships is updated)
                    if (isCurrentUser && this.currentTeam && this.currentTeam.$id === teamId && this.refreshPermissionCache) {
                        await this.refreshPermissionCache();
                    }

                    // `normalized: true` signals the stored tokens intentionally differ from
                    // the requested roles (slugified names, and an appended "owner" token for
                    // owner-level roles) — a by-design transform, not a failed write.
                    const normalized = !(Array.isArray(roles) && Array.isArray(normalizedRoles)
                        && roles.length === normalizedRoles.length
                        && roles.every((r, i) => r === normalizedRoles[i]));
                    return { success: true, membership: result, requestedRoles: roles, normalizedRoles, normalized };
                } catch (error) {
                    // Revert optimistic update on error
                    if (this.currentTeam && this.currentTeam.$id === teamId && this.listMemberships) {
                        await this.listMemberships(teamId);
                    }

                    this.error = error.message;
                    return { success: false, error: error.message };
                } finally {
                    this._updatingMember = null;
                }
            };

            // Accept team invitation
            store.acceptInvite = async function (teamId, membershipId, userId, secret) {
                if (!this._appwrite) {
                    this._appwrite = await config.getAppwriteClient();
                }
                if (!this._appwrite) {
                    return { success: false, error: 'Appwrite not configured' };
                }

                if (!this.isAuthenticated) {
                    console.warn('[Manifest Appwrite Auth] acceptInvite: User not authenticated');
                    return { success: false, error: 'You must be signed in to accept an invitation' };
                }

                if (userId && userId !== this.user?.$id) {
                    this.error = 'This invite is for a different account.';
                    return { success: false, error: this.error };
                }

                this.inProgress = true;
                this.error = null;

                try {
                    const result = await this._appwrite.teams.updateMembershipStatus({
                        teamId: teamId,
                        membershipId: membershipId,
                        userId: userId,
                        secret: secret
                    });

                    // Refresh teams list to ensure the new team appears
                    if (this.listTeams) {
                        await this.listTeams();
                    } else {
                        console.warn('[Manifest Appwrite Auth] acceptInvite: listTeams method not available');
                    }

                    // If this is now the current team, refresh memberships
                    if (this.currentTeam && this.currentTeam.$id === teamId && this.listMemberships) {
                        await this.listMemberships(teamId);
                    }

                    return { success: true, membership: result };
                } catch (error) {
                    this.error = error.message;
                    return { success: false, error: error.message };
                } finally {
                    this.inProgress = false;
                }
            };

            // Delete membership (leave team or remove member)
            store.deleteMembership = async function (teamId, membershipId) {
                if (!this._appwrite) {
                    this._appwrite = await config.getAppwriteClient();
                }
                if (!this._appwrite) {
                    return { success: false, error: 'Appwrite not configured' };
                }

                if (!this.isAuthenticated) {
                    return { success: false, error: 'You must be signed in to delete membership' };
                }

                // Check if user has removeMembers permission (unless removing themselves)
                // Note: Users can always leave a team themselves, but need permission to remove others
                const isRemovingSelf = !!this.user && (this.currentTeamMemberships?.some(
                    m => m.$id === membershipId && m.userId === this.user.$id
                ) || (this.currentTeam?.$id === teamId && this._currentMembership?.()?.$id === membershipId));

                if (!isRemovingSelf) {
                    // Removing another member - requires permission
                    if (!this.hasTeamPermission || !await this.hasTeamPermission('removeMembers')) {
                        return { success: false, error: 'You do not have permission to remove members' };
                    }
                }

                // Set operation-specific loading state
                this._deletingMember = membershipId;
                this.error = null;

                // Optimistically remove member from UI immediately (only the current team's list is shown)
                if (this.currentTeam?.$id === teamId && this.currentTeamMemberships && Array.isArray(this.currentTeamMemberships)) {
                    const kept = this.currentTeamMemberships.filter(m => m.$id !== membershipId);
                    if (kept.length < this.currentTeamMemberships.length) this.currentTeamMembershipsTotal = Math.max(0, (this.currentTeamMembershipsTotal || 0) - 1);
                    this.currentTeamMemberships = kept;
                }

                try {
                    await this._appwrite.teams.deleteMembership({
                        teamId: teamId,
                        membershipId: membershipId
                    });

                    // Refresh memberships if this was the current team (to ensure consistency)
                    if (this.currentTeam && this.currentTeam.$id === teamId && this.listMemberships) {
                        await this.listMemberships(teamId);
                    }

                    // Refresh teams list (this will also trigger realtime updates for other users)
                    if (this.listTeams) {
                        await this.listTeams();
                    }

                    return { success: true };
                } catch (error) {
                    // Revert optimistic update on error
                    if (this.currentTeam && this.currentTeam.$id === teamId && this.listMemberships) {
                        await this.listMemberships(teamId);
                    }

                    this.error = error.message;
                    return { success: false, error: error.message };
                } finally {
                    this._deletingMember = null;
                }
            };
        } else if (!store) {
            setTimeout(waitForStore, 50);
        }
    };

    setTimeout(waitForStore, 100);
}

// Initialize when Alpine is ready
document.addEventListener('alpine:init', () => {
    try {
        initializeTeamsMembers();
    } catch (error) {
        // Failed to initialize teams members
    }
});

// Also try immediately if Alpine is already available
if (typeof Alpine !== 'undefined') {
    try {
        initializeTeamsMembers();
    } catch (error) {
        // Alpine might not be fully initialized yet, that's okay
    }
}

// Export members interface
window.ManifestAppwriteAuthTeamsMembers = {
    initialize: initializeTeamsMembers
};



/* Auth teams - Callback handlers */

// Handle team invitation callbacks via events
function handleTeamCallbacks() {
    // Handle team invitation callback
    window.addEventListener('manifest:auth:callback:team', async (event) => {
        const store = Alpine.store('auth');
        if (!store) {
            return;
        }

        const callbackInfo = event.detail;

        store.inProgress = true;
        store.error = null;

        try {
            // Accept the invitation
            if (store.acceptInvite) {
                const result = await store.acceptInvite(
                    callbackInfo.teamId,
                    callbackInfo.membershipId,
                    callbackInfo.userId,
                    callbackInfo.secret
                );

                if (result.success) {
                    window.dispatchEvent(new CustomEvent('manifest:auth:team:invite-accepted', {
                        detail: { membership: result.membership }
                    }));
                } else {
                    store.error = result.error;
                }
            }
        } catch (error) {
            store.error = error.message;
        } finally {
            store.inProgress = false;
        }
    });
}

// Initialize when Alpine is ready
document.addEventListener('alpine:init', () => {
    try {
        handleTeamCallbacks();
    } catch (error) {
        // Failed to initialize team callbacks
    }
});

// Also try immediately if Alpine is already available
if (typeof Alpine !== 'undefined') {
    try {
        handleTeamCallbacks();
    } catch (error) {
        // Alpine might not be fully initialized yet, that's okay
    }
}

// Export callbacks interface
window.ManifestAppwriteAuthTeamsCallbacks = {
    handleCallbacks: handleTeamCallbacks
};



/* Auth teams - Convenience methods for UI */

// Add convenience methods to auth store
function initializeTeamsConvenience() {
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
        if (store) {
            // Sentinel must be a method ONLY this module defines. isCreatingTeam
            // won't do — the store stubs it at init, so it reads present too early.
            const needsReinitialization = typeof store.createTeamFromName !== 'function';
            
            // Ensure cache properties are initialized (methods are already in store)
            if (!store._permissionCache) store._permissionCache = {};
            if (store._userRoleCache === undefined) store._userRoleCache = null;
            if (!store._allRolesCache) store._allRolesCache = null;
            if (!store._allRolesCacheByTeam) store._allRolesCacheByTeam = {};
            if (!store._userGeneratedRolesCache) store._userGeneratedRolesCache = {};

            const sameMembers = (a, b) => Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((m, i) => m === b[i]);

            // Update permission cache when team changes
            const updatePermissionCache = async function () {
                if (!this.currentTeam || !this.currentTeamMemberships || !this.user) {
                    this._permissionCache = {};
                    this._userRoleCache = null;
                    this._allRolesCache = null;
                    this._userGeneratedRolesCache = {};
                    // Don't clear _allRolesCacheByTeam - keep cached roles for all teams
                    return;
                }

                const teamId = this.currentTeam.$id;
                const memberships = this.currentTeamMemberships;
                const own = this._currentMembership ? this._currentMembership() : null;
                const permissions = ['inviteMembers', 'updateMembers', 'removeMembers', 'renameTeam', 'deleteTeam', 'manageRoles'];

                // Computed first, written only if the team and its members are unchanged (a newer refresh owns them otherwise)
                const permissionCache = {};
                for (const perm of permissions) {
                    permissionCache[perm] = this.hasTeamPermission ? await this.hasTeamPermission(perm) : false;
                }
                const userRole = this.getUserRole ? await this.getUserRole() : null;

                let rolesCopy = {};
                const userGenerated = {};
                if (this.getAllRoles) {
                    const allRoles = await this.getAllRoles(teamId);
                    rolesCopy = allRoles ? { ...allRoles } : {};

                    // Pre-populate permanent role cache for all roles (for isRoleDeletable to work)
                    if (!this._rolePermanentCache) this._rolePermanentCache = {};
                    if (!this._rolePermanentCache[teamId]) this._rolePermanentCache[teamId] = {};
                    if (this.isRolePermanent) {
                        for (const roleName of Object.keys(rolesCopy)) {
                            await this.isRolePermanent(teamId, roleName);
                        }
                    }

                    // Which roles are user-generated
                    if (this.isUserGeneratedRole) {
                        for (const roleName of Object.keys(rolesCopy)) {
                            userGenerated[roleName] = await this.isUserGeneratedRole(teamId, roleName);
                        }
                    }
                }

                // Per-team roles are correct for their key either way
                if (!this._allRolesCacheByTeam) this._allRolesCacheByTeam = {};
                this._allRolesCacheByTeam[teamId] = { ...rolesCopy };
                if (this.currentTeam?.$id !== teamId || !sameMembers(memberships, this.currentTeamMemberships)
                    || (this._currentMembership ? this._currentMembership() : null) !== own) return;
                this._permissionCache = permissionCache;
                this._userRoleCache = userRole;
                this._allRolesCache = rolesCopy;
                this._userGeneratedRolesCache = userGenerated;
                this._permissionRefresh = { seq: (this._permissionRefresh?.seq || 0) + 1, teamId, memberships };
            };

            // Public method to refresh permission cache
            if (!store.refreshPermissionCache) {
                store.refreshPermissionCache = async function () {
                    await updatePermissionCache.call(this);
                };
            }

            // Re-attach methods if the store was replaced or methods were lost after idle
            if (needsReinitialization) {
                // Convenience method: create team using newTeamName property
                store.createTeamFromName = async function () {
                    // Ensure newTeamName is a string and has content
                    const teamNameValue = String(this.newTeamName || '').trim();
                    if (!teamNameValue) {
                        return { success: false, error: 'Team name is required' };
                    }

                    const result = await this.createTeam(null, teamNameValue, []);
                    if (result.success) {
                        this.newTeamName = ''; // Clear input
                    }
                    return result;
                };

                // Convenience method: update current team name using updateTeamNameInput property
                store.updateCurrentTeamName = async function () {
                    if (!this.currentTeam || !this.currentTeam.$id) {
                        return { success: false, error: 'No team selected' };
                    }

                    // Ensure updateTeamNameInput is a string and has content
                    const teamNameValue = String(this.updateTeamNameInput || '').trim();
                    if (!teamNameValue) {
                        return { success: false, error: 'Team name is required' };
                    }

                    const teamId = this.currentTeam.$id;
                    const result = await this.updateTeamName(teamId, teamNameValue);

                    if (result.success) {
                        this.updateTeamNameInput = ''; // Clear input
                        // Note: updateTeamName() already calls listTeams() and updates currentTeam
                    }
                    return result;
                };

                // Convenience method: invite to current team using inviteEmail and inviteRoles properties
                store.inviteToCurrentTeam = async function () {
                    if (!this.currentTeam) {
                        return { success: false, error: 'No team selected' };
                    }

                    // Ensure email is a string
                    const email = String(this.inviteEmail || '').trim();

                    // Email is required for invitations
                    if (!email) {
                        return { success: false, error: 'Email is required' };
                    }

                    // Use inviteRoles array directly (already an array)
                    const roles = Array.isArray(this.inviteRoles)
                        ? this.inviteRoles.filter(r => r && typeof r === 'string')
                        : [];

                    // No roles: refused by inviteMember when custom roles exist, else sent as "owner"
                    const result = await this.inviteMember(this.currentTeam.$id, roles, email);
                    if (result.success) {
                        this.inviteEmail = ''; // Clear inputs
                        this.inviteRoles = []; // Clear roles array
                        if (this.listMemberships) {
                            await this.listMemberships(this.currentTeam.$id); // Refresh memberships
                        }
                    }
                    return result;
                };

                // Role management methods for invite (similar to permission management)
                store.toggleInviteRole = function (roleName) {
                    if (!roleName || typeof roleName !== 'string') return;
                    if (!this.inviteRoles) this.inviteRoles = [];
                    const index = this.inviteRoles.indexOf(roleName);
                    if (index === -1) {
                        // Add role (create new array for reactivity)
                        this.inviteRoles = [...this.inviteRoles, roleName];
                    } else {
                        // Remove role (create new array for reactivity)
                        this.inviteRoles = this.inviteRoles.filter(r => r !== roleName);
                    }
                };

                store.isInviteRoleSelected = function (roleName) {
                    if (!this.inviteRoles || !Array.isArray(this.inviteRoles)) return false;
                    return this.inviteRoles.includes(roleName);
                };

                store.addCustomInviteRoles = function (inputValue) {
                    if (!inputValue || typeof inputValue !== 'string') return;
                    if (!this.inviteRoles) this.inviteRoles = [];

                    // Parse comma-separated roles
                    const newRoles = inputValue.split(',')
                        .map(r => r.trim())
                        .filter(r => r && typeof r === 'string');

                    // Add each role if not already present
                    const updated = [...this.inviteRoles];
                    for (const role of newRoles) {
                        if (!updated.includes(role)) {
                            updated.push(role);
                        }
                    }

                    // Create new array reference for reactivity
                    this.inviteRoles = updated;
                };

                store.clearInviteRoles = function () {
                    this.inviteRoles = [];
                };

                // Member editing methods (for existing members)
                store.startEditingMember = async function (teamId, membershipId, currentRoles) {
                    if (!teamId || !membershipId) return;

                    // Initialize editing state
                    this.editingMember = {
                        teamId: teamId,
                        membershipId: membershipId,
                        roles: Array.isArray(currentRoles) ? [...currentRoles] : []
                    };

                    // Initialize role selection with current roles
                    this.inviteRoles = Array.isArray(currentRoles) ? [...currentRoles] : [];
                };

                store.cancelEditingMember = function () {
                    this.editingMember = null;
                    this.inviteRoles = [];
                };

                store.saveEditingMember = async function () {
                    if (!this.editingMember) {
                        return { success: false, error: 'No member being edited' };
                    }

                    const { teamId, membershipId } = this.editingMember;
                    const roles = Array.isArray(this.inviteRoles)
                        ? this.inviteRoles.filter(r => r && typeof r === 'string')
                        : [];

                    // Update membership roles (this will refresh memberships and permission cache if needed)
                    const result = await this.updateMembership(teamId, membershipId, roles);

                    if (result.success) {
                        this.cancelEditingMember();
                        // Note: updateMembership already refreshes memberships and permission cache
                    }

                    return result;
                };

                // Convenience method: delete/remove a member
                store.deleteMember = async function (teamId, membershipId) {
                    if (!teamId || !membershipId) {
                        return { success: false, error: 'Team ID and membership ID are required' };
                    }

                    // Check permission
                    if (!this.hasTeamPermissionSync || !this.hasTeamPermissionSync('removeMembers')) {
                        return { success: false, error: 'You do not have permission to remove members' };
                    }

                    const result = await this.deleteMembership(teamId, membershipId);
                    return result;
                };

                // Convenience method: leave a team (user removes themselves)
                store.leaveTeam = async function (teamId, membershipId) {
                    if (!teamId || !membershipId) {
                        return { success: false, error: 'Team ID and membership ID are required' };
                    }

                    // Verify this is the current user's membership
                    const isCurrentUser = !!this.user && (this.currentTeamMemberships?.some(
                        m => m.$id === membershipId && m.userId === this.user.$id
                    ) || (this.currentTeam?.$id === teamId && this._currentMembership?.()?.$id === membershipId));

                    if (!isCurrentUser) {
                        return { success: false, error: 'You can only leave teams you are a member of' };
                    }

                    // Delete membership (users can always leave themselves)
                    const result = await this.deleteMembership(teamId, membershipId);

                    // If leaving the current team, clear it and select another team if available
                    if (result.success && this.currentTeam && this.currentTeam.$id === teamId) {
                        this.currentTeam = null;
                        this.currentTeamMemberships = [];

                        // Select the first available team if any remain
                        if (this.teams && this.teams.length > 0) {
                            const remainingTeam = this.teams.find(t => t.$id !== teamId);
                            if (remainingTeam) {
                                if (this.viewTeam) {
                                    await this.viewTeam(remainingTeam);
                                } else {
                                    this.currentTeam = remainingTeam;
                                    if (this._rememberTeam) this._rememberTeam(remainingTeam);
                                }
                            }
                        }
                    }

                    return result;
                };

                // Convenience method: view team (sets current team and loads memberships)
                store.viewTeam = async function (team) {
                    this.currentTeam = team;
                    if (this._rememberTeam) this._rememberTeam(team);
                    // Reset rename input to current team name when viewing a team
                    if (team && team.name) {
                        this.updateTeamNameInput = team.name;
                    } else {
                        this.updateTeamNameInput = '';
                    }
                    if (team && team.$id && this.listMemberships) {
                        const result = await this.listMemberships(team.$id);
                        // A later viewTeam owns the members list once it has switched team
                        if (result.success && this.currentTeam?.$id === team.$id) {
                            this.currentTeamMemberships = result.memberships || [];
                        }
                        // Deleted template roles are per team too (shared prefs read, no extra request)
                        if (this.getDeletedTemplateRoles && window.ManifestAppwriteAuthTeamsRolesDefaults) {
                            const deleted = await this.getDeletedTemplateRoles(team.$id);
                            if (this.currentTeam?.$id === team.$id) this.deletedTemplateRoles = deleted;
                        }
                    }
                    return { success: true };
                };

                // Check if current user is an owner of the current team
                store.isCurrentTeamOwner = function () {
                    const userMembership = this._currentMembership ? this._currentMembership() : null;
                    return !!(userMembership && userMembership.roles && userMembership.roles.includes('owner'));
                };

                // Check if a team can be deleted (checks both immutable status and permissions)
                store.isTeamDeletable = function (team) {
                    if (!team || !team.$id) {
                        return false;
                    }
                    // Check if team is immutable/permanent
                    if (this._teamImmutableCache && this._teamImmutableCache[team.$id]) {
                        return false;
                    }
                    // If checking current team, also check permissions
                    if (this.currentTeam && this.currentTeam.$id === team.$id) {
                        return (this._permissionCache && this._permissionCache.deleteTeam) || false;
                    }
                    // For other teams, assume deletable if not immutable
                    return true;
                };

                // Check if a team can be renamed (checks permissions for current team)
                store.isTeamRenamable = function (team) {
                    if (!team || !team.$id) {
                        return false;
                    }
                    // If checking current team, check permissions
                    if (this.currentTeam && this.currentTeam.$id === team.$id) {
                        return (this._permissionCache && this._permissionCache.renameTeam) || false;
                    }
                    // For other teams, assume renamable (permissions will be checked when team becomes current)
                    return true;
                };

                // Check if a role can be deleted (checks if it's permanent) - synchronous version for Alpine
                store.isRoleDeletable = function (teamId, roleName) {
                    if (!teamId || !roleName) {
                        return false;
                    }
                    // Permanent roles cannot be deleted
                    if (this.isRolePermanentSync && this.isRolePermanentSync(teamId, roleName)) {
                        return false;
                    }
                    // Template roles and user-generated roles can be deleted
                    return true;
                };

                // Check if a role is currently being edited - cleaner state check
                store.isRoleBeingEdited = function (teamId, roleName) {
                    if (!this.editingRole || !teamId || !roleName) {
                        return false;
                    }
                    return this.editingRole.teamId === teamId &&
                        this.editingRole.oldRoleName === roleName;
                };

                // Permission convenience methods (synchronous for Alpine bindings)
                // Note: These override async versions from roles.js for use in Alpine bindings
                store.canManageRolesSync = function () {
                    return this.hasTeamPermissionSync && this.hasTeamPermissionSync('manageRoles');
                };

                // Alias for cleaner HTML (overrides async version for Alpine bindings)
                store.canManageRoles = store.canManageRolesSync;

                store.canInviteMembers = function () {
                    return this.hasTeamPermissionSync && this.hasTeamPermissionSync('inviteMembers');
                };

                store.canUpdateMembers = function () {
                    return this.hasTeamPermissionSync && this.hasTeamPermissionSync('updateMembers');
                };

                store.canRemoveMembers = function () {
                    return this.hasTeamPermissionSync && this.hasTeamPermissionSync('removeMembers');
                };

                store.canRenameTeam = function () {
                    return this.hasTeamPermissionSync && this.hasTeamPermissionSync('renameTeam');
                };

                store.canDeleteTeam = function () {
                    return this.hasTeamPermissionSync && this.hasTeamPermissionSync('deleteTeam');
                };

                // Combined action disabled check (combines inProgress and permission)
                store.isActionDisabled = function (permission) {
                    if (this.inProgress) return true;
                    if (permission && this.hasTeamPermissionSync) {
                        return !this.hasTeamPermissionSync(permission);
                    }
                    return false;
                };

                // Operation-specific loading state checks for better UI reactivity
                store.isUpdatingTeam = function (teamId) {
                    return this._updatingTeam === teamId;
                };

                store.isDeletingTeam = function (teamId) {
                    return this._deletingTeam === teamId;
                };

                store.isCreatingTeam = function () {
                    return this._creatingTeam === true;
                };

                // Check if any team operation is in progress (for general UI disabling)
                store.isAnyTeamOperationInProgress = function () {
                    return this._updatingTeam !== null ||
                        this._deletingTeam !== null ||
                        this._creatingTeam === true;
                };

                // Member operation-specific loading state checks
                store.isUpdatingMember = function (membershipId) {
                    return this._updatingMember === membershipId;
                };

                store.isDeletingMember = function (membershipId) {
                    return this._deletingMember === membershipId;
                };

                store.isInvitingMember = function () {
                    return this._invitingMember === true;
                };

                // Check if any member operation is in progress
                store.isAnyMemberOperationInProgress = function () {
                    return this._updatingMember !== null ||
                        this._deletingMember !== null ||
                        this._invitingMember === true;
                };

                // Role operation-specific loading state checks
                store.isUpdatingRole = function (teamId, roleName) {
                    const result = this._updatingRole !== null &&
                        this._updatingRole.teamId === teamId &&
                        this._updatingRole.roleName === roleName;
                    return result;
                };

                store.isDeletingRole = function (teamId, roleName) {
                    return this._deletingRole !== null &&
                        this._deletingRole.teamId === teamId &&
                        this._deletingRole.roleName === roleName;
                };

                store.isCreatingRole = function () {
                    return this._creatingRole === true;
                };

                // Check if any role operation is in progress
                store.isAnyRoleOperationInProgress = function () {
                    return this._updatingRole !== null ||
                        this._deletingRole !== null ||
                        this._creatingRole === true;
                };

                // Get member display name (extracts complex logic)
                store.getMemberDisplayName = function (membership) {
                    if (!membership) return 'Unknown user';
                    if (membership.userId === this.user?.$id) {
                        return this.user?.name || this.user?.email || 'You';
                    }
                    return membership.userName ||
                        membership.email ||
                        membership.userEmail ||
                        (membership.confirm === false ? 'Pending invitation' : 'Unknown user');
                };

                // Get member email (extracts complex logic)
                store.getMemberEmail = function (membership) {
                    if (!membership) return 'No email';
                    return membership.email ||
                        membership.userEmail ||
                        (membership.userId === this.user?.$id ? (this.user?.email || '') : '') ||
                        'No email';
                };

                // Get all available permissions (standard + custom from existing roles)
                store.getAllAvailablePermissions = async function (teamId) {
                    const permissions = new Set();

                    // Add standard owner permissions (from roles module)
                    // These are defined in manifest.appwrite.auth.teams.roles.js
                    const standardPermissions = [
                        'inviteMembers',
                        'removeMembers',
                        'renameTeam',
                        'deleteTeam',
                        'manageRoles'
                    ];
                    standardPermissions.forEach(p => permissions.add(p));

                    // Add permissions from existing roles in this team
                    if (teamId && this.getAllRoles) {
                        const allRoles = await this.getAllRoles(teamId);
                        if (allRoles && typeof allRoles === 'object') {
                            for (const rolePermissions of Object.values(allRoles)) {
                                if (Array.isArray(rolePermissions)) {
                                    rolePermissions.forEach(p => permissions.add(p));
                                }
                            }
                        }
                    }

                    // Also check permanent and template roles from config
                    const config = window.ManifestAppwriteAuthConfig;
                    if (config) {
                        const appwriteConfig = await config.getAppwriteConfig();
                        const permanentRoles = appwriteConfig?.permanentRoles || {};
                        const templateRoles = appwriteConfig?.templateRoles || {};

                        for (const rolePermissions of Object.values(permanentRoles)) {
                            if (Array.isArray(rolePermissions)) {
                                rolePermissions.forEach(p => permissions.add(p));
                            }
                        }

                        for (const rolePermissions of Object.values(templateRoles)) {
                            if (Array.isArray(rolePermissions)) {
                                rolePermissions.forEach(p => permissions.add(p));
                            }
                        }
                    }

                    return Array.from(permissions).sort();
                };

                // Permission management methods for role creation
                store.togglePermission = function (permission) {
                    if (!permission || typeof permission !== 'string') return;
                    if (!this.newRolePermissions) this.newRolePermissions = [];
                    const index = this.newRolePermissions.indexOf(permission);
                    if (index === -1) {
                        // Add permission (create new array for reactivity)
                        this.newRolePermissions = [...this.newRolePermissions, permission];
                    } else {
                        // Remove permission (create new array for reactivity)
                        this.newRolePermissions = this.newRolePermissions.filter(p => p !== permission);
                    }
                };

                store.isPermissionSelected = function (permission) {
                    if (!this.newRolePermissions || !Array.isArray(this.newRolePermissions)) return false;
                    return this.newRolePermissions.includes(permission);
                };

                store.addCustomPermissions = function (inputValue) {
                    if (!inputValue || typeof inputValue !== 'string') return;
                    if (!this.newRolePermissions) this.newRolePermissions = [];

                    // Parse comma-separated permissions
                    const newPerms = inputValue.split(',')
                        .map(p => p.trim())
                        .filter(p => p && typeof p === 'string');

                    // Add each permission if not already present
                    const updated = [...this.newRolePermissions];
                    for (const perm of newPerms) {
                        if (!updated.includes(perm)) {
                            updated.push(perm);
                        }
                    }

                    // Create new array reference for reactivity
                    this.newRolePermissions = updated;
                };

                store.removePermission = function (permission) {
                    if (!permission || !this.newRolePermissions || !Array.isArray(this.newRolePermissions)) return;
                    this.newRolePermissions = this.newRolePermissions.filter(p => p !== permission);
                };

                store.clearPermissions = function () {
                    this.newRolePermissions = [];
                };

                // Role editing methods (for existing roles)
                store.startEditingRole = async function (teamId, roleName) {
                    if (!teamId || !roleName) {
                        return;
                    }

                    // If already editing this role, don't reset
                    if (this.editingRole &&
                        this.editingRole.teamId === teamId &&
                        this.editingRole.oldRoleName === roleName) {
                        return;
                    }

                    // Get current role permissions
                    const allRoles = this.allTeamRoles({ $id: teamId });
                    const permissions = allRoles && allRoles[roleName] ? [...allRoles[roleName]] : [];

                    // Set state synchronously, before the async fetch below, so a caller
                    // mutating editingRole.permissions right after isn't overwritten.
                    this.editingRole = {
                        teamId: teamId,
                        oldRoleName: roleName,
                        newRoleName: roleName,
                        permissions: permissions
                    };

                    // Ensure allAvailablePermissions is populated (for dropdown)
                    if (!this.allAvailablePermissions || this.allAvailablePermissions.length === 0) {
                        if (this.getAllAvailablePermissions) {
                            await this.getAllAvailablePermissions(teamId);
                        }
                    }

                    // Don't modify newRolePermissions when editing existing roles - that's only for new role creation
                    // The UI will use editingRole.permissions or pendingPermissions for existing roles
                };

                // Reactive-safe write: persist via updateUserRole, bypassing the reactive
                // editingRole (mutating $auth.editingRole.permissions directly recurses).
                store.updateRolePermissions = async function (teamId, roleName, permissions) {
                    if (!this.updateUserRole) {
                        return { success: false, error: 'Roles module not ready' };
                    }
                    const plain = Array.isArray(permissions)
                        ? permissions.filter(p => p && typeof p === 'string')
                        : [];
                    return await this.updateUserRole(teamId, roleName, plain);
                };

                // Set permissions on the in-progress edit by replacing editingRole with a
                // fresh object (not mutating the reactive nested array). Pair with saveEditingRole().
                store.setEditingPermissions = function (permissions) {
                    if (!this.editingRole) {
                        return;
                    }
                    const plain = Array.isArray(permissions)
                        ? permissions.filter(p => p && typeof p === 'string')
                        : [];
                    this.editingRole = { ...this.editingRole, permissions: plain };
                };

                store.cancelEditingRole = function () {
                    this.editingRole = null;
                    this.newRolePermissions = [];
                };

                store.saveEditingRole = async function (overridePermissions = null) {
                    if (!this.editingRole) {
                        return { success: false, error: 'No role being edited' };
                    }

                    const { teamId, oldRoleName, newRoleName } = this.editingRole;
                    // Use overridePermissions if provided, otherwise use editingRole.permissions if available (for existing role edits), otherwise fall back to newRolePermissions
                    const permissions = overridePermissions !== null && Array.isArray(overridePermissions)
                        ? overridePermissions.filter(p => p && typeof p === 'string')
                        : (Array.isArray(this.editingRole.permissions) && this.editingRole.permissions.length > 0
                            ? this.editingRole.permissions.filter(p => p && typeof p === 'string')
                            : (Array.isArray(this.newRolePermissions)
                                ? this.newRolePermissions.filter(p => p && typeof p === 'string')
                                : []));

                    let result;

                    // If name changed, rename the role
                    if (oldRoleName !== newRoleName && newRoleName.trim()) {
                        result = await this.renameUserRole(teamId, oldRoleName, newRoleName.trim());
                        if (!result.success) {
                            return result;
                        }
                    }

                    // Update permissions (use new name if renamed, otherwise old name)
                    const roleNameToUpdate = newRoleName.trim() || oldRoleName;
                    result = await this.updateUserRole(teamId, roleNameToUpdate, permissions);

                    if (result.success) {
                        this.cancelEditingRole();
                    }

                    return result;
                };

                // Format team date (createdAt or updatedAt)
                store.formatTeamDate = function (dateString) {
                    if (!dateString) return '';
                    try {
                        const date = new Date(dateString);
                        if (isNaN(date.getTime())) return dateString; // Return original if invalid
                        return date.toLocaleDateString() + ' ' + date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
                    } catch (e) {
                        return dateString; // Return original if parsing fails
                    }
                };

                // Get formatted createdAt for a team
                store.teamCreatedAt = function (team) {
                    if (!team) return '';
                    return this.formatTeamDate(team.$createdAt || team.createdAt);
                };

                // Get formatted updatedAt for a team
                store.teamUpdatedAt = function (team) {
                    if (!team) return '';
                    return this.formatTeamDate(team.$updatedAt || team.updatedAt);
                };

                // Get current user's roles in the current team
                store.getCurrentTeamRoles = function () {
                    const userMembership = this._currentMembership ? this._currentMembership() : null;
                    const raw = userMembership?.roles || [];
                    // Membership tokens are Appwrite-safe slugs; translate them back to the
                    // author's display names using the cached role map. "owner" and unknown
                    // tokens pass through unchanged.
                    const slug = this.roleSlug;
                    const allRoles = (this.allTeamRoles && this.allTeamRoles(this.currentTeam)) || {};
                    const keys = Object.keys(allRoles);
                    if (typeof slug !== 'function' || !keys.length) {
                        return raw;
                    }
                    const bySlug = {};
                    for (const name of keys) bySlug[slug(name)] = name;
                    return raw.map(r => (r === 'owner' ? 'owner' : (bySlug[slug(r)] || r)));
                };

                // Check if current user has a specific permission in the current team
                // Uses role abstraction layer to check permissions based on custom roles
                store.hasTeamPermission = async function (permission) {
                    // No membership found for the current user: no permissions
                    if (!this.currentTeam || !this.user || !this._currentMembership?.()) {
                        return false;
                    }

                    const userRoles = this.getCurrentTeamRoles();
                    const teamId = this.currentTeam?.$id;
                    if (this.hasPermission) {
                        return await this.hasPermission(userRoles, permission, teamId);
                    }

                    // Fallback: check owner role directly
                    return userRoles.includes('owner');
                };

                // Sync version for Alpine bindings. Resolves from cached allTeamRoles so it
                // matches async hasTeamPermission, including custom (non-built-in) keys.
                store.hasTeamPermissionSync = function (permission) {
                    if (!this.currentTeam || !this.user || !this._currentMembership?.()) {
                        return false;
                    }

                    const userRoles = this.getCurrentTeamRoles();
                    if (!Array.isArray(userRoles)) {
                        return false;
                    }

                    // The merged config + user-generated role map for the current team
                    // (same map the async path resolves against), available synchronously.
                    const allRoles = (this.allTeamRoles && this.allTeamRoles(this.currentTeam)) || {};

                    // No custom roles defined → owner has every permission.
                    if (!allRoles || Object.keys(allRoles).length === 0) {
                        return userRoles.includes('owner');
                    }

                    // Only Appwrite's owner role, no custom role → all permissions
                    const customRoles = userRoles.filter(role => role !== 'owner');
                    if (customRoles.length === 0) {
                        return userRoles.includes('owner');
                    }

                    // Granted if any of the user's custom roles includes this permission
                    // (built-in or custom key). Match by slug so slugged/legacy membership
                    // tokens resolve against display-name definitions.
                    const slug = this.roleSlug || (x => x);
                    const bySlug = {};
                    for (const [name, perms] of Object.entries(allRoles)) bySlug[slug(name)] = perms;
                    for (const roleName of customRoles) {
                        const rolePermissions = bySlug[slug(roleName)];
                        if (Array.isArray(rolePermissions) && rolePermissions.includes(permission)) {
                            return true;
                        }
                    }
                    return false;
                };

                // Check if current user has a specific role
                store.hasRole = function (roleName) {
                    if (!this.currentTeam || !this.currentTeamMemberships || !this.user) {
                        return false;
                    }
                    const userRoles = this.getCurrentTeamRoles();
                    const slug = this.roleSlug || (x => x);
                    return userRoles.some(r => slug(r) === slug(roleName));
                };

                // Get current user's primary role in current team
                store.getUserRole = async function () {
                    if (!this.currentTeam || !this.currentTeamMemberships || !this.user) {
                        return null;
                    }
                    const userRoles = this.getCurrentTeamRoles();
                    const teamId = this.currentTeam?.$id;
                    if (this.getPrimaryDisplayRole) {
                        return await this.getPrimaryDisplayRole(userRoles, teamId);
                    }
                    return userRoles[0] || null;
                };

                // Get current user's all roles in current team
                store.getUserRoles = async function () {
                    if (!this.currentTeam || !this.currentTeamMemberships || !this.user) {
                        return [];
                    }
                    const userRoles = this.getCurrentTeamRoles();
                    const teamId = this.currentTeam?.$id;
                    if (this.normalizeRolesForDisplay) {
                        return await this.normalizeRolesForDisplay(userRoles, teamId);
                    }
                    return userRoles;
                };

            } // End needsReinitialization

            // Wrap viewTeam to refresh permission cache after a team is viewed
            if (store.viewTeam && !store._viewTeamWrapped) {
                const originalViewTeam = store.viewTeam;
                store.viewTeam = async function (team) {
                    const before = this._permissionRefresh?.seq || 0;
                    const result = await originalViewTeam.call(this, team);
                    // listMemberships refreshes for the current team; refresh here only if that did not cover this team and these members
                    const last = this._permissionRefresh;
                    const covered = !!(last && last.seq > before && team?.$id && this.currentTeam?.$id === team.$id
                        && last.teamId === team.$id && sameMembers(last.memberships, this.currentTeamMemberships));
                    if (!covered && updatePermissionCache) {
                        await updatePermissionCache.call(this);
                    }
                    // Update available permissions for autocomplete
                    if (this.getAllAvailablePermissions && team && team.$id) {
                        const available = await this.getAllAvailablePermissions(team.$id);
                        if (this.currentTeam?.$id === team.$id) this.allAvailablePermissions = available;
                    }
                    return result;
                };
                store._viewTeamWrapped = true; // Prevent double-wrapping
            }

        } else if (!store) {
            setTimeout(waitForStore, 50);
        }
    };

    setTimeout(waitForStore, 100);
}

// Initialize when Alpine is ready
document.addEventListener('alpine:init', () => {
    try {
        initializeTeamsConvenience();
    } catch (error) {
        // Failed to initialize teams convenience
    }
});

// Also try immediately if Alpine is already available
if (typeof Alpine !== 'undefined') {
    try {
        initializeTeamsConvenience();
    } catch (error) {
        // Alpine might not be fully initialized yet, that's okay
    }
}

// Export convenience interface
window.ManifestAppwriteAuthTeamsConvenience = {
    initialize: initializeTeamsConvenience
};



/* Auth anonymous */

// Add anonymous session methods to auth store
function initializeAnonymous() {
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
        if (store && !store._createAnonymousSession) {
            // Add anonymous session method to store (internal, used by store itself)
            store._createAnonymousSession = async function () {
                if (!this._appwrite) {
                    this._appwrite = await config.getAppwriteClient();
                }
                if (!this._appwrite) {
                    return { success: false, error: 'Appwrite not configured' };
                }

                // Check if guest sessions are enabled (auto or manual)
                if (!this._guestAuto && !this._guestManual) {
                    return { success: false, error: 'Guest sessions are not enabled' };
                }

                try {
                    const session = await this._appwrite.account.createAnonymousSession();
                    this.session = session;
                    this.user = await this._appwrite.account.get();
                    this.isAuthenticated = true;
                    this.isAnonymous = true;

                    // Seed default teams for the guest when auth.teams.guests is enabled
                    const appwriteConfig = await config.getAppwriteConfig();
                    if (appwriteConfig?.guestTeams && this._loadTeamsAndSeed) {
                        try {
                            await this._loadTeamsAndSeed(appwriteConfig);
                        } catch (teamsError) {
                            // Don't fail guest creation if teams fail to load, but surface why
                            console.warn('[Manifest Appwrite Auth] Failed to seed guest teams:', teamsError);
                        }
                    }

                    // Sync state to localStorage for cross-tab synchronization
                    if (this._syncStateToStorage) {
                        this._syncStateToStorage(this);
                    }

                    window.dispatchEvent(new CustomEvent('manifest:auth:anonymous', {
                        detail: { user: this.user }
                    }));

                    return { success: true, user: this.user };
                } catch (error) {
                    this.error = error.message;
                    this.isAuthenticated = false;
                    this.isAnonymous = false;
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

// Initialize when Alpine is ready
document.addEventListener('alpine:init', () => {
    try {
        initializeAnonymous();
    } catch (error) {
        // Failed to initialize anonymous
    }
});

// Export anonymous interface
window.ManifestAppwriteAuthAnonymous = {
    initialize: initializeAnonymous
};

/* Auth magic links */

// Links requested in this browser sign in at once; any other link asks first
const MAGIC_REQUESTED_KEY = 'manifest:magic-link:requested';
const MAGIC_REQUESTED_TTL = 60 * 60 * 1000;
let pendingMagicSignIn = null;

function magicRequested() {
    try {
        const list = JSON.parse(localStorage.getItem(MAGIC_REQUESTED_KEY) || '[]');
        const now = Date.now();
        return Array.isArray(list) ? list.filter(e => e && typeof e.u === 'string' && now - e.t < MAGIC_REQUESTED_TTL) : [];
    } catch (e) {
        return [];
    }
}

function writeMagicRequested(list) {
    try {
        if (list.length) localStorage.setItem(MAGIC_REQUESTED_KEY, JSON.stringify(list.slice(-5)));
        else localStorage.removeItem(MAGIC_REQUESTED_KEY);
    } catch (e) {}
}

// Appwrite 2.8+ hides an existing account's id from the requester; its link also carries the token's id
function isMagicRequest(entry, userId, tokenId) {
    return entry.u === userId || (!!tokenId && entry.k === tokenId);
}

// A link known only by its token must redeem that token, not whatever account the url names
function magicRedeemId(userId, tokenId) {
    const list = magicRequested();
    const byTokenOnly = !!tokenId && !list.some(e => e.u === userId) && list.some(e => e.k === tokenId);
    return byTokenOnly ? tokenId : userId;
}

function rememberMagicRequest(token) {
    const userId = token?.userId;
    if (!userId || typeof userId !== 'string') return;
    const entry = { u: userId, t: Date.now() };
    if (typeof token.$id === 'string' && token.$id) entry.k = token.$id;
    writeMagicRequested([...magicRequested().filter(e => e.u !== userId || (e.k && e.k !== entry.k)), entry]);
}

function forgetMagicRequest(userId, tokenId) {
    writeMagicRequested(magicRequested().filter(e => !isMagicRequest(e, userId, tokenId)));
}

// Default confirmation; a page with its own UI calls preventDefault() on manifest:auth:signin-confirm
function showSignInConfirm(store) {
    if (typeof document.createElement !== 'function' || !document.body) return;
    const dialog = document.createElement('dialog');
    if (typeof dialog.showModal !== 'function') return;
    dialog.setAttribute('data-auth-signin-confirm', '');
    const title = document.createElement('h2');
    title.textContent = 'Continue signing in?';
    const text = document.createElement('p');
    text.textContent = 'This sign-in link was requested from another browser or device. Only continue if you asked for it.';
    const actions = document.createElement('footer');
    const cancel = document.createElement('button');
    cancel.type = 'button';
    cancel.textContent = 'Cancel';
    const proceed = document.createElement('button');
    proceed.type = 'button';
    proceed.textContent = 'Continue';
    actions.append(cancel, proceed);
    dialog.append(title, text, actions);
    cancel.addEventListener('click', () => dialog.close());
    proceed.addEventListener('click', () => { store.confirmSignIn(); dialog.close(); });
    dialog.addEventListener('close', () => { store.cancelSignIn(); dialog.remove(); });
    document.body.appendChild(dialog);
    dialog.showModal();
}

// Add magic link methods to auth store
function initializeMagicLinks() {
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
        if (store && !store.createMagicLink) {
            // Add magic link methods to store
            store.createMagicLink = async function (email, redirectUrl = window.location.href) {
                if (!this._appwrite) {
                    this._appwrite = await config.getAppwriteClient();
                }
                if (!this._appwrite) {
                    return { success: false, error: 'Appwrite not configured' };
                }

                // Don't allow magic link request if already signed in (non-anonymous)
                if (this.isAuthenticated && !this.isAnonymous) {
                    return { success: false, error: 'Already signed in. Please logout first.' };
                }

                // Check if magic links are enabled
                const appwriteConfig = await config.getAppwriteConfig();
                if (appwriteConfig && !appwriteConfig.magic) {
                    return { success: false, error: 'Magic link authentication is not enabled' };
                }

                // A link can't convert a guest — warn so lost guest teams aren't a surprise.
                if (this.isAnonymous && appwriteConfig?.guestUpgrade && !appwriteConfig.guestMigrationFunctionId) {
                    console.warn('[Manifest Appwrite Auth] Magic links cannot upgrade a guest account (Appwrite limitation); the guest session and any guest-created teams will be replaced. Set auth.guestMigration to carry guest teams over.');
                }

                // Use origin + pathname for redirect URL to avoid query params
                // This prevents Appwrite from adding parameters to URLs that already have query strings
                const currentUrl = new URL(window.location.href);
                const cleanRedirectUrl = redirectUrl === window.location.href
                    ? `${currentUrl.origin}${currentUrl.pathname}`
                    : redirectUrl;

                this.inProgress = true;
                this.error = null;
                // Clear expired flag when requesting new link
                this.magicLinkExpired = false;

                try {
                    // Check if account method exists
                    if (!this._appwrite || !this._appwrite.account) {
                        return { success: false, error: 'Account instance not available' };
                    }

                    const account = this._appwrite.account;

                    // Never the guest's own id: Appwrite creates an account with the id it is given (409)
                    const magicUserId = (window.Appwrite?.ID?.unique) ? window.Appwrite.ID.unique() : 'unique()';

                    // Try createMagicURLSession first (standard method)
                    if (typeof account.createMagicURLSession === 'function') {
                        const token = await account.createMagicURLSession(magicUserId, email, cleanRedirectUrl);
                        rememberMagicRequest(token);
                        this.magicLinkSent = true;
                        this.magicLinkExpired = false;
                        this.error = null;
                        window.dispatchEvent(new CustomEvent('manifest:auth:magic-link-sent', {
                            detail: { email }
                        }));
                        return { success: true, message: 'Magic link sent to email', token };
                    }

                    // Fallback: try createMagicURLToken (alternative method name)
                    if (typeof account.createMagicURLToken === 'function') {
                        const token = await account.createMagicURLToken(magicUserId, email, redirectUrl);
                        rememberMagicRequest(token);
                        this.magicLinkSent = true;
                        this.magicLinkExpired = false;
                        this.error = null;
                        window.dispatchEvent(new CustomEvent('manifest:auth:magic-link-sent', {
                            detail: { email }
                        }));
                        return { success: true, message: 'Magic link sent to email', token };
                    }

                    // If neither method exists, return helpful error
                    return {
                        success: false,
                        error: 'Magic link method not available. Please ensure you are using the latest Appwrite SDK.'
                    };
                } catch (error) {
                    this.error = error.message;
                    this.magicLinkSent = false;
                    this.magicLinkExpired = false;
                    return { success: false, error: error.message };
                } finally {
                    this.inProgress = false;
                }
            };

            // Convenience method: send magic link and automatically clear email on success
            // Accepts: email input element, selector string, Alpine reactive object {email}, email string, or nothing (auto-find)
            store.sendMagicLink = async function (emailInputOrRef, redirectUrl = window.location.href) {
                let email = null;
                let emailInputElement = null;
                let emailDataObj = null;

                // If no argument provided, try to auto-find the email input
                if (emailInputOrRef === undefined || emailInputOrRef === null) {
                    // Try to find the email input in the current context
                    // First, try to find the closest email input relative to the event target
                    let eventTarget = null;
                    if (typeof window !== 'undefined' && window.event) {
                        eventTarget = window.event.target;
                    }

                    // If we have an event target, look for email input in the same form/parent
                    if (eventTarget) {
                        const form = eventTarget.closest('form');
                        if (form) {
                            emailInputElement = form.querySelector('input[type="email"]');
                            if (emailInputElement) {
                                email = emailInputElement.value;
                            }
                        } else {
                            // Look for email input in the same parent container
                            const parent = eventTarget.parentElement;
                            if (parent) {
                                emailInputElement = parent.querySelector('input[type="email"]');
                                if (emailInputElement) {
                                    email = emailInputElement.value;
                                }
                            }
                        }
                    }

                    // Fallback: find first email input in document
                    if (!emailInputElement) {
                        emailInputElement = document.querySelector('input[type="email"]');
                        if (emailInputElement) {
                            email = emailInputElement.value;
                        }
                    }
                }
                // Handle different input types
                else if (typeof emailInputOrRef === 'string') {
                    // Could be a selector or direct email string
                    // Try as selector first (most common case)
                    try {
                        const element = document.querySelector(emailInputOrRef);
                        if (element && (element.tagName === 'INPUT' && element.type === 'email')) {
                            emailInputElement = element;
                            email = element.value;
                        } else {
                            // Treat as direct email string
                            email = emailInputOrRef;
                        }
                    } catch (e) {
                        // Invalid selector, treat as email string
                        email = emailInputOrRef;
                    }
                } else if (emailInputOrRef && typeof emailInputOrRef === 'object') {
                    // Could be DOM element or Alpine reactive object
                    if (emailInputOrRef.tagName === 'INPUT' || emailInputOrRef.matches?.('input[type="email"]')) {
                        // DOM input element
                        emailInputElement = emailInputOrRef;
                        email = emailInputElement.value;
                    } else if ('email' in emailInputOrRef) {
                        // Alpine reactive object { email }
                        email = emailInputOrRef.email;
                        emailDataObj = emailInputOrRef;
                    } else {
                        return { success: false, error: 'Invalid email input. Provide an input element, selector, {email} object, email string, or nothing (auto-find).' };
                    }
                }

                if (!email || !email.trim()) {
                    return { success: false, error: 'Email is required' };
                }

                const result = await this.createMagicLink(email.trim(), redirectUrl);

                // Clear email on success
                if (result.success) {
                    // Use a microtask to ensure Alpine processes the update smoothly
                    Promise.resolve().then(() => {
                        if (emailInputElement) {
                            // Clear DOM input element
                            emailInputElement.value = '';
                            // Trigger input event for Alpine reactivity (if x-model is bound, it will update)
                            emailInputElement.dispatchEvent(new Event('input', { bubbles: true }));
                        } else if (emailDataObj) {
                            // Clear Alpine reactive object
                            emailDataObj.email = '';
                        }
                        // If we auto-found the input and it has x-model, the input event will update Alpine
                        // This handles the case where x-model="email" is bound to the input
                    });
                }

                return result;
            };

            // Answer a pending confirmation (link opened outside the browser that requested it)
            store.confirmSignIn = async function () {
                const pending = pendingMagicSignIn;
                pendingMagicSignIn = null;
                this.signInPending = false;
                if (!pending) return { success: false, error: 'No sign-in is waiting for confirmation' };
                this._confirmPending = true;
                try {
                    return await this.handleMagicLinkCallback(pending.userId, pending.secret, pending.tokenId);
                } finally {
                    this._confirmPending = false;
                    this._ensureGuest();
                }
            };

            store.cancelSignIn = function () {
                const wasPending = !!pendingMagicSignIn;
                pendingMagicSignIn = null;
                this.signInPending = false;
                if (wasPending) this._ensureGuest();
            };

            // Handle magic link callback
            store.handleMagicLinkCallback = async function (userId, secret, tokenId) {
                if (!this._appwrite) {
                    this._appwrite = await config.getAppwriteClient();
                }
                if (!this._appwrite) {
                    return { success: false, error: 'Appwrite not configured' };
                }

                this.inProgress = true;
                this.error = null;
                this.magicLinkExpired = false;
                this.magicLinkSent = false;
                let keepIdentity = false;

                try {
                    const appwriteConfig = await config.getAppwriteConfig();
                    // The guest's own account (its email already set); any other account replaces the guest
                    const upgradingGuest = !!(appwriteConfig?.guestUpgrade && this.isAnonymous && this.user?.$id === userId);
                    // A guest being replaced (not upgraded) by a different account — its
                    // team state must be cleared before loading the new user's teams.
                    const replacingGuest = this.isAnonymous && !upgradingGuest;
                    // A session this callback does not end keeps its identity if sign-in fails
                    keepIdentity = this.isAuthenticated && !replacingGuest;

                    // Guest team carryover, as for OTP. Only for a link requested here: a
                    // stranger's link must not collect the guest's teams.
                    let migrationTicket = null;
                    if (this.session && replacingGuest && appwriteConfig?.guestMigrationFunctionId && this._callGuestMigration
                        && magicRequested().some(e => isMagicRequest(e, userId, tokenId))) {
                        const prep = await this._callGuestMigration('/prepare', {});
                        if (prep?.ok && prep.ticket) migrationTicket = prep.ticket;
                    }

                    // Appwrite refuses createSession while a session is active
                    if (this.session && this.isAnonymous && !upgradingGuest) {
                        try {
                            await this._beforeSessionEnd?.();
                            await this._appwrite.account.deleteSession(this.session.$id);
                        } catch (deleteError) {
                            // Could not delete anonymous session
                        }
                    }

                    // Create session from magic link credentials. When upgrading a guest the
                    // anonymous session may still be active; Appwrite can reject the duplicate
                    // with a "prohibited" error, in which case the account is already upgraded
                    // and we just reuse the current session.
                    let session;
                    try {
                        session = await this._appwrite.account.createSession(magicRedeemId(userId, tokenId), secret);
                    } catch (createError) {
                        if (upgradingGuest && createError.message?.includes('prohibited')) {
                            session = await this._appwrite.account.getSession('current');
                            // Still the guest's session: not upgraded
                            if (!session || session.provider === 'anonymous') throw createError;
                        } else {
                            throw createError;
                        }
                    }
                    this.session = session;
                    this.user = await this._appwrite.account.get();
                    this.isAuthenticated = true;
                    this.isAnonymous = false;
                    this.magicLinkSent = false;
                    this.magicLinkExpired = false;
                    this.error = null;
                    forgetMagicRequest(userId, tokenId);

                    // Clear stored callback on success
                    try {
                        sessionStorage.removeItem('manifest:magic-link:callback');
                    } catch (e) {
                        // Ignore
                    }

                    // Replacing a guest with a different account: drop the guest's stale
                    // team state so listTeams doesn't query teams the new user can't access.
                    if (replacingGuest && this._resetTeamsState) {
                        this._resetTeamsState();
                    }

                    // Redeemed as the new account. A failure doesn't fail the sign-in, but a slow function delays it
                    if (migrationTicket) {
                        await this._callGuestMigration('/commit', { ticket: migrationTicket });
                    }

                    // Sync state
                    if (this._syncStateToStorage) {
                        this._syncStateToStorage(this);
                    }

                    // Load teams if enabled (and seed any configured default teams)
                    if (appwriteConfig?.teams && this.listTeams) {
                        try {
                            await this._loadTeamsAndSeed(appwriteConfig);
                        } catch (teamsError) {
                            console.warn('[Manifest Appwrite Auth] Failed to load teams after magic link login:', teamsError);
                            // Don't fail login if teams fail to load
                        }
                    }

                    window.dispatchEvent(new CustomEvent('manifest:auth:login', {
                        detail: { user: this.user }
                    }));

                    return { success: true, user: this.user };
                } catch (error) {
                    // Categorize errors
                    const errorMessage = error.message || '';
                    const errorCode = error.code || error.statusCode || '';
                    const isRateLimit = errorCode === 429 || errorMessage.includes('Rate limit') || errorMessage.includes('429');
                    const sessionExists = keepIdentity && (error.type === 'user_session_already_exists' || errorMessage.includes('prohibited'));
                    const isExpiredOrInvalid = !isRateLimit && !sessionExists && errorMessage && (
                        errorMessage.includes('expired') ||
                        errorMessage.includes('Invalid token') ||
                        errorMessage.includes('invalid') ||
                        errorMessage.includes('not found') ||
                        errorMessage.includes('404') ||
                        errorMessage.includes('prohibited') ||
                        errorCode === 404
                    );

                    if (isRateLimit) {
                        // Don't persist {userId, secret} for retry — the secret is a
                        // bearer credential that any same-origin XSS could lift. On
                        // rate limit the user must re-request the magic link from
                        // their email (cleanupUrl has already stripped URL params).
                        this.error = 'Rate limit exceeded. Please wait a moment and request a new magic link.';
                        if (!keepIdentity) {
                            this.isAuthenticated = false;
                            this.isAnonymous = false;
                        }
                        this.magicLinkExpired = false;
                    } else if (isExpiredOrInvalid) {
                        try {
                            sessionStorage.removeItem('manifest:magic-link:callback');
                        } catch (e) {
                            // Ignore
                        }
                        this.magicLinkExpired = true;
                        this.magicLinkSent = false;
                        this.error = null;
                    } else {
                        try {
                            sessionStorage.removeItem('manifest:magic-link:callback');
                        } catch (e) {
                            // Ignore
                        }
                        this.error = error.message;
                        this.magicLinkExpired = false;
                        this.magicLinkSent = false;
                    }

                    if (!keepIdentity) {
                        this.isAuthenticated = false;
                        this.isAnonymous = false;
                        // The ended guest's teams are not the next guest's
                        this._resetTeamsState?.();
                    }

                    // Sync state
                    if (this._syncStateToStorage) {
                        this._syncStateToStorage(this);
                    }

                    return { success: false, error: error.message };
                } finally {
                    this.inProgress = false;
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

// Handle magic link callbacks via events
function handleMagicLinkCallbacks() {
    // Handle expired magic link
    const handleExpired = async (event) => {
        const store = Alpine.store('auth');
        if (!store) return;

        const callbackInfo = event.detail;

        // Check if user is already authenticated - preserve session
        let hasExistingSession = false;
        if (store.isAuthenticated && store.user) {
            hasExistingSession = true;
        } else if (store._appwrite) {
            // Only check if we don't have existing state (prevents rate limits)
            try {
                const user = await store._appwrite.account.get();
                if (user) {
                    hasExistingSession = true;
                    store.user = user;
                    store.isAuthenticated = true;
                    // Try to get session info
                    try {
                        const sessionsResponse = await store._appwrite.account.listSessions();
                        const allSessions = sessionsResponse.sessions || [];
                        const currentSession = allSessions.find(s => s.current === true) || allSessions[0];
                        if (currentSession) {
                            store.session = currentSession;
                            store.isAnonymous = currentSession.provider === 'anonymous';
                        }
                    } catch (sessionError) {
                        // Session fetch failed, but user exists
                        console.warn('[Manifest Appwrite Auth] Could not get session info:', sessionError);
                    }
                }
            } catch (userError) {
                // No existing session
                hasExistingSession = false;
            }
        }

        // Set expired flag (always true for expired links)
        store.magicLinkExpired = true;
        store.magicLinkSent = false;
        store.error = null;

        // Only clear state if no existing session
        if (!hasExistingSession) {
            store.isAuthenticated = false;
            store.isAnonymous = false;
            store.user = null;
            store.session = null;
        }

        store.inProgress = false;

        // Sync state
        if (store._syncStateToStorage) {
            store._syncStateToStorage(store);
        }

        // Force Alpine reactivity
        requestAnimationFrame(() => {
            const authStore = Alpine.store('auth');
            if (authStore) {
                void authStore.isAuthenticated;
                void authStore.magicLinkExpired;
                void authStore.user;
            }
        });
    };
    window.addEventListener('manifest:auth:callback:expired', event => { const done = handleExpired(event); event.detail.waitUntil?.(done); });

    // Handle valid magic link callback
    const handleLink = async (event) => {
        const store = Alpine.store('auth');
        if (!store) return;

        const callbackInfo = event.detail;

        // Note: we deliberately do NOT persist {userId, secret} to sessionStorage
        // as a retry safety net. The secret is a single-use bearer credential
        // that any same-origin XSS could read; UX of "refresh to retry on rate
        // limit" isn't worth the credential-exfil risk.

        if (magicRequested().some(e => isMagicRequest(e, callbackInfo.userId, callbackInfo.tokenId))) {
            await store.handleMagicLinkCallback(callbackInfo.userId, callbackInfo.secret, callbackInfo.tokenId);
            return;
        }

        // Not requested here: nothing is consumed and no session ends until the visitor confirms
        pendingMagicSignIn = { userId: callbackInfo.userId, secret: callbackInfo.secret, tokenId: callbackInfo.tokenId };
        store.signInPending = true;
        const ask = new CustomEvent('manifest:auth:signin-confirm', { cancelable: true });
        if (window.dispatchEvent(ask)) showSignInConfirm(store);
    };
    window.addEventListener('manifest:auth:callback:magic', event => { const done = handleLink(event); event.detail.waitUntil?.(done); });
}

// Initialize when Alpine is ready
document.addEventListener('alpine:init', () => {
    try {
        initializeMagicLinks();
        handleMagicLinkCallbacks();
    } catch (error) {
        // Failed to initialize magic links
    }
});

// Export magic links interface
window.ManifestAppwriteAuthMagicLinks = {
    initialize: initializeMagicLinks,
    handleCallbacks: handleMagicLinkCallbacks
};

/* Auth email OTP (one-time passcode) */

// Two-step in-page flow (no redirect): createEmailOTP(email) emails a code + returns
// a userId, verifyOTP(code) creates the session. verifyOTP/submitOTP are shared
// with phone OTP (users.phone.js).
// Gotcha: Appwrite can't convert an anonymous guest via OTP — a guest verifying an OTP
// gets a fresh account; auth.guestMigration carries the guest's teams over.

function initializeEmailOTP() {
    if (typeof Alpine === 'undefined') {
        return;
    }

    const config = window.ManifestAppwriteAuthConfig;
    if (!config) {
        return;
    }

    // Resolve an email from an input/selector/{ email } object/string, or auto-find
    // the nearest email input. Returns { email, inputEl, dataObj }.
    function resolveEmailInput(emailInputOrRef) {
        let email = null;
        let inputEl = null;
        let dataObj = null;

        if (emailInputOrRef === undefined || emailInputOrRef === null) {
            let eventTarget = (typeof window !== 'undefined' && window.event) ? window.event.target : null;
            if (eventTarget) {
                const form = eventTarget.closest('form');
                const scope = form || eventTarget.parentElement;
                if (scope) {
                    inputEl = scope.querySelector('input[type="email"]');
                    if (inputEl) email = inputEl.value;
                }
            }
            if (!inputEl) {
                inputEl = document.querySelector('input[type="email"]');
                if (inputEl) email = inputEl.value;
            }
        } else if (typeof emailInputOrRef === 'string') {
            try {
                const element = document.querySelector(emailInputOrRef);
                if (element && element.tagName === 'INPUT' && element.type === 'email') {
                    inputEl = element;
                    email = element.value;
                } else {
                    email = emailInputOrRef; // Treat as a direct email string
                }
            } catch (e) {
                email = emailInputOrRef; // Invalid selector -> treat as email string
            }
        } else if (emailInputOrRef && typeof emailInputOrRef === 'object') {
            if (emailInputOrRef.tagName === 'INPUT' || emailInputOrRef.matches?.('input[type="email"]')) {
                inputEl = emailInputOrRef;
                email = inputEl.value;
            } else if ('email' in emailInputOrRef) {
                email = emailInputOrRef.email;
                dataObj = emailInputOrRef;
            }
        }

        return { email, inputEl, dataObj };
    }

    const waitForStore = () => {
        const store = Alpine.store('auth');
        if (store && !store.createEmailOTP) {
            // Step 1: email a passcode. { phrase: true } enables Appwrite's anti-phishing
            // security phrase, surfaced on the store as `otpPhrase`.
            store.createEmailOTP = async function (email, options = {}) {
                if (!this._appwrite) {
                    this._appwrite = await config.getAppwriteClient();
                }
                if (!this._appwrite) {
                    this.error = 'Appwrite not configured';
                    return { success: false, error: this.error };
                }

                // Don't allow OTP request if already signed in (non-anonymous)
                if (this.isAuthenticated && !this.isAnonymous) {
                    this.error = 'Already signed in. Please logout first.';
                    return { success: false, error: this.error };
                }

                const appwriteConfig = await config.getAppwriteConfig();
                if (appwriteConfig && !appwriteConfig.otp) {
                    this.error = 'Email OTP authentication is not enabled';
                    return { success: false, error: this.error };
                }

                // OTP can't convert a guest — warn so lost guest teams aren't a surprise.
                if (this.isAnonymous && appwriteConfig?.guestUpgrade && !appwriteConfig.guestMigrationFunctionId) {
                    console.warn('[Manifest Appwrite Auth] Email OTP cannot upgrade a guest account (Appwrite limitation); the guest session and any guest-created teams will be replaced. Set auth.guestMigration to carry guest teams over.');
                }

                const account = this._appwrite.account;
                if (typeof account.createEmailToken !== 'function') {
                    this.error = 'Email OTP method not available. Please ensure you are using a recent Appwrite SDK.';
                    return { success: false, error: this.error };
                }

                this.inProgress = true;
                this.error = null;
                this.otpExpired = false;

                try {
                    const uniqueId = (window.Appwrite?.ID?.unique) ? window.Appwrite.ID.unique() : 'unique()';
                    // Third arg toggles Appwrite's security phrase feature.
                    const token = await account.createEmailToken(uniqueId, email, options.phrase === true);

                    // Stash the userId Appwrite assigned; verifyOTP needs it to complete login.
                    this._otpUserId = token.userId;
                    this._otpRecipient = String(email).trim().toLowerCase();
                    this.otpPhrase = token.phrase || null;
                    this.otpSent = true;
                    this.otpExpired = false;
                    this.error = null;

                    window.dispatchEvent(new CustomEvent('manifest:auth:otp-sent', {
                        detail: { email, phrase: this.otpPhrase }
                    }));

                    return { success: true, message: 'OTP sent to email', phrase: this.otpPhrase };
                } catch (error) {
                    // Appwrite returns 501 when Email OTP isn't enabled — surface an
                    // actionable message rather than the raw error.
                    const code = error.code || error.statusCode;
                    const notEnabled = code === 501 || /not implemented/i.test(error.message || '');
                    this.error = notEnabled
                        ? 'Email OTP is not enabled for this Appwrite project. Enable it under Auth → Settings.'
                        : error.message;
                    this.otpSent = false;
                    this.otpExpired = false;
                    return { success: false, error: this.error };
                } finally {
                    this.inProgress = false;
                }
            };

            // Convenience: resolve the email from an input/selector/object/string and send.
            // Clears the email input on success (mirrors sendMagicLink).
            store.sendEmailOTP = async function (emailInputOrRef, options = {}) {
                const { email, inputEl, dataObj } = resolveEmailInput(emailInputOrRef);

                if (!email || !email.trim()) {
                    this.error = 'Email is required';
                    return { success: false, error: this.error };
                }

                const result = await this.createEmailOTP(email.trim(), options);

                if (result.success) {
                    Promise.resolve().then(() => {
                        if (inputEl) {
                            inputEl.value = '';
                            inputEl.dispatchEvent(new Event('input', { bubbles: true }));
                        } else if (dataObj) {
                            dataObj.email = '';
                        }
                    });
                }

                return result;
            };

            // Step 2: verify the code and create the session.
            store.verifyOTP = async function (code) {
                if (!this._appwrite) {
                    this._appwrite = await config.getAppwriteClient();
                }
                if (!this._appwrite) {
                    return { success: false, error: 'Appwrite not configured' };
                }
                if (!this._otpUserId) {
                    return { success: false, error: 'Request a code first' };
                }
                if (!code || !String(code).trim()) {
                    return { success: false, error: 'Code is required' };
                }

                this.inProgress = true;
                this.error = null;
                let guestEnded = false;

                try {
                    const appwriteConfig = await config.getAppwriteConfig();
                    const wasGuest = this.isAnonymous;

                    // Guest team carryover: issue the migration ticket while the guest session
                    // still authenticates. Kept on the store, bound to this code's account, so a
                    // retry after a wrong code redeems it and no other sign-in can.
                    if (wasGuest && appwriteConfig?.guestMigrationFunctionId && this._callGuestMigration) {
                        const prep = await this._callGuestMigration('/prepare', {});
                        if (prep?.ok && prep.ticket) {
                            this._otpMigrationTicket = { ticket: prep.ticket, userId: this._otpUserId, recipient: this._otpRecipient };
                        }
                    }
                    const kept = this._otpMigrationTicket;
                    // Appwrite 2.8+ gives every code its own id, so a resend is matched by its recipient
                    const sameAccount = kept && (kept.userId === this._otpUserId || (!!kept.recipient && kept.recipient === this._otpRecipient));
                    const migrationTicket = sameAccount ? kept.ticket : null;

                    // Appwrite refuses createSession while any session is active, before it
                    // checks the code, so the guest session must go first.
                    if (this.session && this.isAnonymous) {
                        try {
                            await this._beforeSessionEnd?.();
                            await this._appwrite.account.deleteSession(this.session.$id);
                            guestEnded = true;
                        } catch (deleteError) {
                            const status = deleteError?.code || deleteError?.statusCode;
                            guestEnded = status === 401 || status === 404;
                        }
                    }

                    const session = await this._appwrite.account.createSession(this._otpUserId, String(code).trim());
                    this.session = session;
                    this.user = await this._appwrite.account.get();
                    this.isAuthenticated = true;
                    this.isAnonymous = false;
                    this.otpSent = false;
                    this.otpExpired = false;
                    this.otpPhrase = null;
                    this._otpUserId = null;
                    this._otpRecipient = null;
                    this.error = null;

                    // Clear the guest's team state before loading the new user's teams,
                    // else the stale currentTeam triggers 404s in listTeams.
                    if (this._resetTeamsState) {
                        this._resetTeamsState();
                    }

                    // Redeem the migration ticket as the new account to carry teams over.
                    // Best-effort; failure never blocks the already-successful sign-in.
                    this._otpMigrationTicket = null;
                    if (migrationTicket && this._callGuestMigration) {
                        await this._callGuestMigration('/commit', { ticket: migrationTicket });
                    }

                    if (this._syncStateToStorage) {
                        this._syncStateToStorage(this);
                    }

                    // Load teams + seed any configured default teams for the new account
                    if (appwriteConfig?.teams && this.listTeams) {
                        try {
                            await this._loadTeamsAndSeed(appwriteConfig);
                        } catch (teamsError) {
                            console.warn('[Manifest Appwrite Auth] Failed to load teams after OTP login:', teamsError);
                        }
                    }

                    window.dispatchEvent(new CustomEvent('manifest:auth:login', {
                        detail: { user: this.user }
                    }));

                    return { success: true, user: this.user };
                } catch (error) {
                    const errorMessage = error.message || '';
                    const errorCode = error.code || error.statusCode || '';
                    const isExpiredOrInvalid = error.type !== 'user_session_already_exists' && errorMessage && (
                        errorMessage.includes('expired') ||
                        errorMessage.includes('Invalid token') ||
                        errorMessage.includes('invalid') ||
                        errorMessage.includes('not found') ||
                        errorCode === 401 || errorCode === 404
                    );

                    this.otpExpired = !!isExpiredOrInvalid;
                    this.error = isExpiredOrInvalid ? null : error.message;

                    // Guest session is gone though sign-in failed: drop its identity and teams.
                    // otpSent, the code's userId and the migration ticket stay for a retry.
                    if (guestEnded) {
                        this.isAuthenticated = false;
                        this.isAnonymous = false;
                        this.user = null;
                        this.session = null;
                        if (this._resetTeamsState) {
                            this._resetTeamsState();
                        }
                    }

                    if (this._syncStateToStorage) {
                        this._syncStateToStorage(this);
                    }

                    if (guestEnded) {
                        window.dispatchEvent(new CustomEvent('manifest:auth:session-cleared', {
                            detail: { reason: 'otp-failed' }
                        }));
                    }

                    return { success: false, error: error.message, guestEnded };
                } finally {
                    this.inProgress = false;
                }
            };

            // Convenience: resolve the code from an input/selector/object/string and verify.
            store.submitOTP = async function (codeInputOrRef) {
                let code = null;
                if (codeInputOrRef === undefined || codeInputOrRef === null) {
                    const el = document.querySelector('input[name="otp"], input[autocomplete="one-time-code"], input[inputmode="numeric"]');
                    if (el) code = el.value;
                } else if (typeof codeInputOrRef === 'string') {
                    try {
                        const el = document.querySelector(codeInputOrRef);
                        code = (el && el.tagName === 'INPUT') ? el.value : codeInputOrRef;
                    } catch (e) {
                        code = codeInputOrRef;
                    }
                } else if (codeInputOrRef && typeof codeInputOrRef === 'object') {
                    if (codeInputOrRef.tagName === 'INPUT') {
                        code = codeInputOrRef.value;
                    } else if ('code' in codeInputOrRef) {
                        code = codeInputOrRef.code;
                    } else if ('otp' in codeInputOrRef) {
                        code = codeInputOrRef.otp;
                    }
                }

                return await this.verifyOTP(code);
            };
        } else if (!store) {
            setTimeout(waitForStore, 50);
        }
    };

    setTimeout(waitForStore, 100);
}

// Initialize when Alpine is ready
document.addEventListener('alpine:init', () => {
    try {
        initializeEmailOTP();
    } catch (error) {
        // Failed to initialize email OTP
    }
});

// Export email OTP interface
window.ManifestAppwriteAuthEmailOTP = {
    initialize: initializeEmailOTP
};


/* Auth phone OTP (SMS one-time passcode) */

// Two-step in-page flow (no redirect): createPhoneOTP(phone) texts a code + returns
// a userId, then the shared verifyOTP(code)/submitOTP() (users.otp.js) creates the
// session. Phone numbers must be E.164 (+ country code).
// Gotcha: like email OTP, Appwrite can't convert an anonymous guest via phone OTP —
// a guest verifying a code gets a fresh account; auth.guestMigration carries its teams over.

function initializePhoneOTP() {
    if (typeof Alpine === 'undefined') {
        return;
    }

    const config = window.ManifestAppwriteAuthConfig;
    if (!config) {
        return;
    }

    // Resolve a phone from an input/selector/{ phone } object/string, or auto-find
    // the nearest tel input. Returns { phone, inputEl, dataObj }.
    function resolvePhoneInput(phoneInputOrRef) {
        let phone = null;
        let inputEl = null;
        let dataObj = null;

        if (phoneInputOrRef === undefined || phoneInputOrRef === null) {
            let eventTarget = (typeof window !== 'undefined' && window.event) ? window.event.target : null;
            if (eventTarget) {
                const form = eventTarget.closest('form');
                const scope = form || eventTarget.parentElement;
                if (scope) {
                    inputEl = scope.querySelector('input[type="tel"]');
                    if (inputEl) phone = inputEl.value;
                }
            }
            if (!inputEl) {
                inputEl = document.querySelector('input[type="tel"]');
                if (inputEl) phone = inputEl.value;
            }
        } else if (typeof phoneInputOrRef === 'string') {
            try {
                const element = document.querySelector(phoneInputOrRef);
                if (element && element.tagName === 'INPUT' && element.type === 'tel') {
                    inputEl = element;
                    phone = element.value;
                } else {
                    phone = phoneInputOrRef; // Treat as a direct phone string
                }
            } catch (e) {
                phone = phoneInputOrRef; // Invalid selector -> treat as phone string
            }
        } else if (phoneInputOrRef && typeof phoneInputOrRef === 'object') {
            if (phoneInputOrRef.tagName === 'INPUT' || phoneInputOrRef.matches?.('input[type="tel"]')) {
                inputEl = phoneInputOrRef;
                phone = inputEl.value;
            } else if ('phone' in phoneInputOrRef) {
                phone = phoneInputOrRef.phone;
                dataObj = phoneInputOrRef;
            }
        }

        return { phone, inputEl, dataObj };
    }

    const waitForStore = () => {
        const store = Alpine.store('auth');
        if (store && !store.createPhoneOTP) {
            // Step 1: text a passcode. Verification reuses verifyOTP/submitOTP.
            store.createPhoneOTP = async function (phone) {
                if (!this._appwrite) {
                    this._appwrite = await config.getAppwriteClient();
                }
                if (!this._appwrite) {
                    this.error = 'Appwrite not configured';
                    return { success: false, error: this.error };
                }

                // Don't allow OTP request if already signed in (non-anonymous)
                if (this.isAuthenticated && !this.isAnonymous) {
                    this.error = 'Already signed in. Please logout first.';
                    return { success: false, error: this.error };
                }

                const appwriteConfig = await config.getAppwriteConfig();
                if (appwriteConfig && !appwriteConfig.phone) {
                    this.error = 'Phone OTP authentication is not enabled';
                    return { success: false, error: this.error };
                }

                // Normalize to E.164: strip separators, require the country code.
                const normalized = String(phone).replace(/[\s().-]/g, '');
                if (!/^\+\d{6,15}$/.test(normalized)) {
                    this.error = 'Phone number must be in international format, e.g. +14155550123';
                    return { success: false, error: this.error };
                }

                // Phone OTP can't convert a guest — warn so lost guest teams aren't a surprise.
                if (this.isAnonymous && appwriteConfig?.guestUpgrade && !appwriteConfig.guestMigrationFunctionId) {
                    console.warn('[Manifest Appwrite Auth] Phone OTP cannot upgrade a guest account (Appwrite limitation); the guest session and any guest-created teams will be replaced. Set auth.guestMigration to carry guest teams over.');
                }

                const account = this._appwrite.account;
                if (typeof account.createPhoneToken !== 'function') {
                    this.error = 'Phone OTP method not available. Please ensure you are using a recent Appwrite SDK.';
                    return { success: false, error: this.error };
                }

                this.inProgress = true;
                this.error = null;
                this.otpExpired = false;

                try {
                    const uniqueId = (window.Appwrite?.ID?.unique) ? window.Appwrite.ID.unique() : 'unique()';
                    const token = await account.createPhoneToken(uniqueId, normalized);

                    // Stash the userId Appwrite assigned; verifyOTP needs it to complete login.
                    this._otpUserId = token.userId;
                    this._otpRecipient = normalized;
                    this.otpPhrase = null; // phone tokens have no security phrase
                    this.otpSent = true;
                    this.otpExpired = false;
                    this.error = null;

                    window.dispatchEvent(new CustomEvent('manifest:auth:otp-sent', {
                        detail: { phone: normalized }
                    }));

                    return { success: true, message: 'OTP sent by SMS' };
                } catch (error) {
                    // Appwrite returns 501 when phone auth/SMS isn't set up — surface an
                    // actionable message rather than the raw error.
                    const code = error.code || error.statusCode;
                    const notEnabled = code === 501 || /not implemented/i.test(error.message || '');
                    this.error = notEnabled
                        ? 'Phone OTP is not enabled for this Appwrite project. Enable Phone under Auth → Settings and configure an SMS provider under Messaging.'
                        : error.message;
                    this.otpSent = false;
                    this.otpExpired = false;
                    return { success: false, error: this.error };
                } finally {
                    this.inProgress = false;
                }
            };

            // Convenience: resolve the phone from an input/selector/object/string and send.
            // Clears the phone input on success (mirrors sendEmailOTP).
            store.sendPhoneOTP = async function (phoneInputOrRef) {
                const { phone, inputEl, dataObj } = resolvePhoneInput(phoneInputOrRef);

                if (!phone || !String(phone).trim()) {
                    this.error = 'Phone number is required';
                    return { success: false, error: this.error };
                }

                const result = await this.createPhoneOTP(String(phone).trim());

                if (result.success) {
                    Promise.resolve().then(() => {
                        if (inputEl) {
                            inputEl.value = '';
                            inputEl.dispatchEvent(new Event('input', { bubbles: true }));
                        } else if (dataObj) {
                            dataObj.phone = '';
                        }
                    });
                }

                return result;
            };
        } else if (!store) {
            setTimeout(waitForStore, 50);
        }
    };

    setTimeout(waitForStore, 100);
}

// Initialize when Alpine is ready
document.addEventListener('alpine:init', () => {
    try {
        initializePhoneOTP();
    } catch (error) {
        // Failed to initialize phone OTP
    }
});

// Export phone OTP interface
window.ManifestAppwriteAuthPhoneOTP = {
    initialize: initializePhoneOTP
};


/* Auth passkeys (WebAuthn) */

function initializePasskeys() {
    if (typeof Alpine === 'undefined') {
        return;
    }

    const config = window.ManifestAppwriteAuthConfig;
    if (!config) {
        return;
    }

    const PKC = () => window.PublicKeyCredential;
    const webauthnSupported = () => typeof PKC() === 'function'
        && typeof window.navigator?.credentials?.get === 'function'
        && typeof window.navigator?.credentials?.create === 'function';

    // base64url <-> bytes, for browsers without the WebAuthn JSON helpers
    function decode(value) {
        const base64 = String(value).replace(/-/g, '+').replace(/_/g, '/');
        const binary = atob(base64 + '='.repeat((4 - base64.length % 4) % 4));
        const bytes = new Uint8Array(binary.length);
        for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
        return bytes.buffer;
    }
    function encode(buffer) {
        const bytes = new Uint8Array(buffer);
        let binary = '';
        for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
        return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    }
    const decodeDescriptors = list => (list || []).map(item => ({ ...item, id: decode(item.id) }));

    function creationOptions(json) {
        if (typeof PKC().parseCreationOptionsFromJSON === 'function') {
            return PKC().parseCreationOptionsFromJSON(json);
        }
        return {
            ...json,
            challenge: decode(json.challenge),
            user: { ...json.user, id: decode(json.user.id) },
            excludeCredentials: decodeDescriptors(json.excludeCredentials)
        };
    }
    function requestOptions(json) {
        if (typeof PKC().parseRequestOptionsFromJSON === 'function') {
            return PKC().parseRequestOptionsFromJSON(json);
        }
        return {
            ...json,
            challenge: decode(json.challenge),
            allowCredentials: decodeDescriptors(json.allowCredentials)
        };
    }
    function credentialJSON(credential) {
        if (typeof credential.toJSON === 'function') {
            return credential.toJSON();
        }
        const source = credential.response;
        const response = {};
        for (const key of ['clientDataJSON', 'attestationObject', 'authenticatorData', 'signature', 'userHandle']) {
            if (source[key]) response[key] = encode(source[key]);
        }
        if (typeof source.getTransports === 'function') response.transports = source.getTransports();
        // Registration responses carry these behind getters
        if (typeof source.getAuthenticatorData === 'function') response.authenticatorData = encode(source.getAuthenticatorData());
        if (typeof source.getPublicKey === 'function') {
            const publicKey = source.getPublicKey();
            if (publicKey) response.publicKey = encode(publicKey);
            response.publicKeyAlgorithm = source.getPublicKeyAlgorithm();
        }
        const json = {
            id: credential.id,
            rawId: encode(credential.rawId),
            type: credential.type,
            clientExtensionResults: typeof credential.getClientExtensionResults === 'function' ? credential.getClientExtensionResults() : {},
            response
        };
        if (credential.authenticatorAttachment) json.authenticatorAttachment = credential.authenticatorAttachment;
        return json;
    }

    const APPWRITE_CODES = {
        user_auth_method_unsupported: 'not-enabled',
        user_reauthentication_required: 'reauth-required',
        user_passkey_limit_exceeded: 'limit',
        user_passkey_already_exists: 'exists',
        user_passkey_invalid: 'invalid',
        user_passkey_not_found: 'invalid',
        user_invalid_token: 'invalid',
        general_rate_limit_exceeded: 'rate-limited'
    };
    const MESSAGES = {
        'not-enabled': 'Passkeys are not enabled for this Appwrite project. Enable Passkey under Auth → Settings.',
        'reauth-required': 'Sign in again to manage passkeys.',
        'limit': 'This account already has the maximum number of passkeys.',
        'exists': 'This passkey is already registered.'
    };

    // { code, error } for a thrown WebAuthn or Appwrite error; error is null when the user dismissed the prompt
    function describe(error, ceremony) {
        const name = error?.name;
        if (name === 'NotAllowedError' || name === 'AbortError') {
            return { code: 'cancelled', error: null };
        }
        if (name === 'InvalidStateError' && ceremony === 'create') {
            return { code: 'exists', error: MESSAGES.exists };
        }
        const code = APPWRITE_CODES[error?.type] || 'failed';
        return { code, error: MESSAGES[code] || error?.message || 'Passkey request failed' };
    }

    function refuse(store, code, message) {
        store.error = message;
        return { success: false, error: message, code };
    }

    // Shared gates; returns { account } or { refusal }
    async function prepare(store, method) {
        if (!store._appwrite) {
            store._appwrite = await config.getAppwriteClient();
        }
        if (!store._appwrite) {
            return { refusal: refuse(store, 'failed', 'Appwrite not configured') };
        }
        const appwriteConfig = await config.getAppwriteConfig();
        if (appwriteConfig && !appwriteConfig.passkey) {
            return { refusal: refuse(store, 'not-enabled', 'Passkey authentication is not enabled') };
        }
        const account = store._appwrite.account;
        if (typeof account[method] !== 'function') {
            return { refusal: refuse(store, 'unsupported', 'Passkey methods not available. Please ensure you are using a recent Appwrite SDK.') };
        }
        return { account, appwriteConfig };
    }

    function signedInRefusal(store) {
        if (!store.isAuthenticated || !store.user) {
            return refuse(store, 'not-signed-in', 'Sign in first');
        }
        if (store.isAnonymous) {
            return refuse(store, 'guest', 'Guests cannot manage passkeys. Sign in first.');
        }
        return null;
    }

    const passkeyId = value => (value && typeof value === 'object' ? value.$id : value) || null;

    const waitForStore = () => {
        const store = Alpine.store('auth');
        if (store && !store.loginPasskey) {
            store.passkeySupported = webauthnSupported();

            // Bumped whenever the identity changes; in-flight lists for the old one are dropped
            let identityEpoch = 0;
            const clearPasskeys = () => {
                identityEpoch++;
                const current = Alpine.store('auth');
                if (current && current.passkeys?.length) current.passkeys = [];
            };
            for (const type of ['manifest:auth:login', 'manifest:auth:anonymous', 'manifest:auth:logout', 'manifest:auth:session-cleared']) {
                window.addEventListener(type, clearPasskeys);
            }
            // A ticket kept from a failed guest sign-in must not outlive an explicit logout
            window.addEventListener('manifest:auth:logout', () => {
                const current = Alpine.store('auth');
                if (current) current._passkeyMigrationTicket = null;
            });

            // One browser prompt at a time
            let busy = false;
            const busyRefusal = { success: false, error: null, code: 'busy' };

            store.loginPasskey = async function () {
                if (!webauthnSupported()) {
                    return refuse(this, 'unsupported', 'This browser does not support passkeys');
                }
                if (this.isAuthenticated && !this.isAnonymous) {
                    return refuse(this, 'signed-in', 'Already signed in. Please logout first.');
                }
                if (busy) return { ...busyRefusal };
                busy = true;
                let prepared;
                try {
                    prepared = await prepare(this, 'createPasskeyToken');
                } catch (error) {
                    busy = false;
                    throw error;
                }
                const { account, appwriteConfig, refusal } = prepared;
                if (refusal) {
                    busy = false;
                    return refusal;
                }

                this.inProgress = true;
                this.error = null;
                let guestEnded = false;

                try {
                    const challenge = await account.createPasskeyToken();
                    const credential = await window.navigator.credentials.get({ publicKey: requestOptions(challenge.publicKey) });
                    if (!credential) {
                        return { success: false, error: null, code: 'cancelled' };
                    }
                    const token = await account.updatePasskeyToken({ challengeId: challenge.$id, credential: credentialJSON(credential) });

                    // The guest session is only given up once the passkey is proven
                    if (this.session && this.isAnonymous) {
                        // Kept on the store, bound to this account, so a retry after a failed exchange redeems it
                        if (appwriteConfig?.guestMigrationFunctionId && this._callGuestMigration) {
                            const prep = await this._callGuestMigration('/prepare', {});
                            if (prep?.ok && prep.ticket) {
                                this._passkeyMigrationTicket = { ticket: prep.ticket, userId: token.userId };
                            }
                        }
                        // Appwrite refuses createSession while a session is active
                        try {
                            await this._beforeSessionEnd?.();
                            await account.deleteSession(this.session.$id);
                            guestEnded = true;
                        } catch (deleteError) {
                            const status = deleteError?.code || deleteError?.statusCode;
                            guestEnded = status === 401 || status === 404;
                        }
                    }

                    const kept = this._passkeyMigrationTicket;
                    const migrationTicket = kept?.userId === token.userId ? kept.ticket : null;

                    const session = await account.createSession(token.userId, token.secret);
                    this.session = session;
                    this.user = await account.get();
                    this.isAuthenticated = true;
                    this.isAnonymous = false;
                    this.error = null;

                    if (this._resetTeamsState) {
                        this._resetTeamsState();
                    }

                    this._passkeyMigrationTicket = null;
                    if (migrationTicket && this._callGuestMigration) {
                        await this._callGuestMigration('/commit', { ticket: migrationTicket });
                    }

                    if (this._syncStateToStorage) {
                        this._syncStateToStorage(this);
                    }

                    if (appwriteConfig?.teams && this.listTeams) {
                        try {
                            await this._loadTeamsAndSeed(appwriteConfig);
                        } catch (teamsError) {
                            console.warn('[Manifest Appwrite Auth] Failed to load teams after passkey login:', teamsError);
                        }
                    }

                    window.dispatchEvent(new CustomEvent('manifest:auth:login', {
                        detail: { user: this.user }
                    }));

                    return { success: true, user: this.user };
                } catch (error) {
                    const described = describe(error, 'get');
                    this.error = described.error;

                    // Guest session is gone though sign-in failed: drop its identity and teams
                    if (guestEnded) {
                        this.isAuthenticated = false;
                        this.isAnonymous = false;
                        this.user = null;
                        this.session = null;
                        if (this._resetTeamsState) {
                            this._resetTeamsState();
                        }
                        if (this._syncStateToStorage) {
                            this._syncStateToStorage(this);
                        }
                        window.dispatchEvent(new CustomEvent('manifest:auth:session-cleared', {
                            detail: { reason: 'passkey-failed' }
                        }));
                    }

                    return { success: false, ...described, guestEnded };
                } finally {
                    busy = false;
                    this.inProgress = false;
                }
            };

            store.addPasskey = async function (name) {
                if (!webauthnSupported()) {
                    return refuse(this, 'unsupported', 'This browser does not support passkeys');
                }
                const blocked = signedInRefusal(this);
                if (blocked) return blocked;
                if (busy) return { ...busyRefusal };
                busy = true;
                let prepared;
                try {
                    prepared = await prepare(this, 'createPasskey');
                } catch (error) {
                    busy = false;
                    throw error;
                }
                const { account, refusal } = prepared;
                if (refusal) {
                    busy = false;
                    return refusal;
                }

                // The id is always Appwrite's to choose
                const params = {};
                const label = typeof name === 'string' ? name.trim().slice(0, 128) : '';
                if (label) params.name = label;

                this.inProgress = true;
                this.error = null;
                const epoch = identityEpoch;

                try {
                    const challenge = await account.createPasskey(params);
                    const credential = await window.navigator.credentials.create({ publicKey: creationOptions(challenge.publicKey) });
                    if (!credential) {
                        return { success: false, error: null, code: 'cancelled' };
                    }
                    const passkey = await account.updatePasskeyVerification({
                        passkeyId: challenge.passkeyId,
                        credential: credentialJSON(credential)
                    });

                    // Registered for the account that asked; that account may no longer be the one shown
                    if (epoch === identityEpoch) {
                        this.passkeys = [...(this.passkeys || []).filter(p => p.$id !== passkey.$id), passkey];
                        window.dispatchEvent(new CustomEvent('manifest:auth:passkey-added', {
                            detail: { passkey }
                        }));
                    }

                    return { success: true, passkey };
                } catch (error) {
                    const described = describe(error, 'create');
                    this.error = described.error;
                    return { success: false, ...described };
                } finally {
                    busy = false;
                    this.inProgress = false;
                }
            };

            store.listPasskeys = async function () {
                const blocked = signedInRefusal(this);
                if (blocked) return blocked;
                const { account, refusal } = await prepare(this, 'listPasskeys');
                if (refusal) return refusal;

                const epoch = identityEpoch;
                try {
                    const response = await account.listPasskeys();
                    if (epoch !== identityEpoch) {
                        return { success: false, error: null, code: 'cancelled' };
                    }
                    this.passkeys = response?.passkeys || [];
                    this.error = null;
                    return { success: true, passkeys: this.passkeys };
                } catch (error) {
                    const described = describe(error);
                    this.error = described.error;
                    return { success: false, ...described };
                }
            };

            store.renamePasskey = async function (passkey, name) {
                const id = passkeyId(passkey);
                const label = typeof name === 'string' ? name.trim().slice(0, 128) : '';
                if (!id) return refuse(this, 'failed', 'Passkey is required');
                if (!label) return refuse(this, 'failed', 'Name is required');
                const blocked = signedInRefusal(this);
                if (blocked) return blocked;
                const { account, refusal } = await prepare(this, 'updatePasskey');
                if (refusal) return refusal;

                const epoch = identityEpoch;
                try {
                    const updated = await account.updatePasskey({ passkeyId: id, name: label });
                    if (epoch === identityEpoch) {
                        this.passkeys = (this.passkeys || []).map(p => (p.$id === id ? updated : p));
                    }
                    this.error = null;
                    return { success: true, passkey: updated };
                } catch (error) {
                    const described = describe(error);
                    this.error = described.error;
                    return { success: false, ...described };
                }
            };

            store.removePasskey = async function (passkey) {
                const id = passkeyId(passkey);
                if (!id) return refuse(this, 'failed', 'Passkey is required');
                const blocked = signedInRefusal(this);
                if (blocked) return blocked;
                const { account, refusal } = await prepare(this, 'deletePasskey');
                if (refusal) return refusal;

                const epoch = identityEpoch;
                try {
                    await account.deletePasskey({ passkeyId: id });
                    if (epoch === identityEpoch) {
                        this.passkeys = (this.passkeys || []).filter(p => p.$id !== id);
                    }
                    this.error = null;

                    window.dispatchEvent(new CustomEvent('manifest:auth:passkey-removed', {
                        detail: { passkeyId: id }
                    }));

                    return { success: true };
                } catch (error) {
                    const described = describe(error);
                    this.error = described.error;
                    return { success: false, ...described };
                }
            };
        } else if (!store) {
            setTimeout(waitForStore, 50);
        }
    };

    // The store exists by alpine:init; attach now so markup can call these as soon as it renders
    waitForStore();
}

document.addEventListener('alpine:init', () => {
    try {
        initializePasskeys();
    } catch (error) {
        // Failed to initialize passkeys
    }
});

window.ManifestAppwriteAuthPasskey = {
    initialize: initializePasskeys
};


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

})();
