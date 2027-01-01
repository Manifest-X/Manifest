/**
 * @vitest-environment happy-dom
 *
 * Auth emails (code, link, reset, verification, invite) come in the page's language: the
 * shared Appwrite client carries <html lang> as X-Appwrite-Locale, in a code Appwrite takes.
 */
import { readFileSync } from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'
import { describe, it, expect, beforeEach, afterEach } from 'vitest'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const SRC = readFileSync(path.join(__dirname, '../src/scripts/auth/manifest.appwrite.auth.config.js'), 'utf8')
const HEADER = 'X-Appwrite-Locale'
const html = document.documentElement
const tick = () => new Promise(r => setTimeout(r, 0))

class Client {
    constructor() { this.config = { locale: '' }; this.headers = { 'x-sdk-name': 'Web' } }
    setEndpoint() { return this }
    setProject(id) { this.headers['X-Appwrite-Project'] = id; return this }
    setLocale(value) { this.config.locale = value; this.headers[HEADER] = value; return this }
}
class Service { constructor(client) { this.client = client } }

async function open(lang, appwrite = {}) {
    if (lang === null) html.removeAttribute('lang')
    else html.setAttribute('lang', lang)
    window.__manifestLoaded = { appwrite: { endpoint: 'https://x.test/v1', projectId: 'p', ...appwrite } }
    new Function(SRC)()
    return (await window.ManifestAppwriteAuthConfig.getAppwriteClient()).client
}
const sent = async lang => (await open(lang)).headers[HEADER]

beforeEach(() => { window.Appwrite = { Client, Account: Service, Teams: Service } })
afterEach(() => {
    html.removeAttribute('lang')
    delete window.Appwrite
    delete window.__manifestLoaded
    delete window.ManifestAppwriteAuthConfig
})

describe('auth email language', () => {
    it.each([
        ['en', 'en'],
        ['fr', 'fr'],
        ['pt-BR', 'pt-br'],
        ['pt_BR', 'pt-br'],
        [' FR-ca ', 'fr-ca'],
        ['zh-Hans-CN', 'zh-cn'],
    ])('%j is sent as %s', async (lang, code) => {
        expect(await sent(lang)).toBe(code)
    })

    it.each([
        ['pt-PT', 'pt'],
        ['fr-SN', 'fr'],
        ['es-419', 'es'],
        ['sr-Latn-RS', 'sr'],
    ])('%s has no version of its own in Appwrite, so the base %s is sent', async (lang, code) => {
        expect(await sent(lang)).toBe(code)
    })

    it.each([
        ['zh', 'zh-cn'],
        ['zh-Hant', 'zh-tw'],
        ['ar', 'ar-eg'],
        ['uk', 'ua'],
        ['uk-UA', 'ua'],
        ['yi', 'ji'],
    ])('%s is sent under the code Appwrite knows it by, %s', async (lang, code) => {
        expect(await sent(lang)).toBe(code)
    })

    it.each([[null], [''], ['tlh'], ['sw-KE'], ['und'], ['not a language'], ['en\r\nX-Evil: 1']])('%j sends no header', async (lang) => {
        expect(HEADER in (await open(lang)).headers).toBe(false)
    })

    it('follows a language switch, and drops the header for a language Appwrite lacks', async () => {
        const client = await open('en')
        html.lang = 'pt-BR'
        await tick()
        expect(client.headers[HEADER]).toBe('pt-br')
        html.lang = 'tlh'
        await tick()
        expect(HEADER in client.headers).toBe(false)
        html.lang = 'de'
        await tick()
        expect(client.headers[HEADER]).toBe('de')
    })

    it('is in place for a request made one await after the switch', async () => {
        const client = await open('en')
        html.lang = 'fr'
        await null
        expect(client.headers[HEADER]).toBe('fr')
    })

    it.each([['it'], ['en']])("leaves alone %s, set by the site's own code", async (lang) => {
        const client = await open('en')
        client.setLocale(lang)
        html.lang = 'fr'
        await tick()
        expect(client.headers[HEADER]).toBe(lang)
    })

    it('keeps the other headers, and copes with a client that has none', async () => {
        const client = await open('fr', { devKey: 'dev' })
        expect(client.headers).toEqual({ 'x-sdk-name': 'Web', 'X-Appwrite-Project': 'p', 'X-Appwrite-Dev-Key': 'dev', [HEADER]: 'fr' })
        window.Appwrite.Client = class { setEndpoint() { return this } setProject() { return this } }
        expect((await open('fr')).headers).toBe(undefined)
    })

    it('calls made at the same moment share one client, which follows a switch', async () => {
        html.lang = 'en'
        window.__manifestLoaded = { appwrite: { endpoint: 'https://x.test/v1', projectId: 'p' } }
        new Function(SRC)()
        const get = window.ManifestAppwriteAuthConfig.getAppwriteClient
        const [a, b] = await Promise.all([get(), get()])
        expect(a.client).toBe(b.client)
        expect(a.account).toBe(b.account)
        html.lang = 'fr'
        await tick()
        expect(a.client.headers[HEADER]).toBe('fr')
        expect((await get()).client).toBe(a.client)
    })

    it('a creation that fails is tried again by the next call', async () => {
        window.__manifestLoaded = { appwrite: { endpoint: 'https://x.test/v1', projectId: 'p' } }
        let fail = true
        window.Appwrite.Account = class extends Service { constructor(c) { if (fail) throw new Error('down'); super(c) } }
        new Function(SRC)()
        const get = window.ManifestAppwriteAuthConfig.getAppwriteClient
        const first = await Promise.allSettled([get(), get()])
        expect(first.map(r => r.status)).toEqual(['rejected', 'rejected'])
        fail = false
        const again = await get()
        expect(again.account.client).toBe(again.client)
    })

    it('a missing configuration is looked up again by the next call', async () => {
        window.__manifestLoaded = {}
        new Function(SRC)()
        const get = window.ManifestAppwriteAuthConfig.getAppwriteClient
        expect(await Promise.all([get(), get()])).toEqual([null, null])
        window.__manifestLoaded = { appwrite: { endpoint: 'https://x.test/v1', projectId: 'p' } }
        expect((await get()).client).toBeInstanceOf(Client)
    })
})
