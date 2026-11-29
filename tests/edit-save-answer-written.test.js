/**
 * The save's answer describes the files as this save wrote them: their hashes, fingerprints and
 * instances come from what was written, not from reading the files back, so a program writing
 * one in between is never taken for the page's own write.
 */
import { it, expect, beforeAll, afterAll } from 'vitest'
import path from 'path'
import { fileURLToPath } from 'url'
import { createHash } from 'node:crypto'
import { startServer } from './helpers/edit-server.js'

const HOOK = path.join(path.dirname(fileURLToPath(import.meta.url)), 'helpers/fs-after-write.mjs')
const CARD = '<div class="card">\n  <h3>Title</h3>\n  <p>Body</p>\n</div>\n'
const OTHER = '<div class="card">\n  <span>New</span>\n  <h3>Title</h3>\n  <p>Body</p>\n</div>\n'
let s
beforeAll(async () => {
    s = await startServer({ 'manifest.json': '{"name":"w"}', 'index.html': '<section x-edit="c"><x-card></x-card></section>\n', 'components/card.html': CARD },
        { nodeArgs: ['--import', HOOK], env: { AFTER_WRITE_FILE: 'components/card.html', AFTER_WRITE_TEXT: OTHER } })
}, 15000)
afterAll(() => s && s.stop())

it('hashes and path fingerprints in the answer are those of the written file', async () => {
    const b = await s.base('/')
    const r = await s.save({ base: b.files, patches: [{ kind: 'component', scope: 'main', component: 'card', edits: [{ path: '1', key: '1', prop: 'text', value: 'Edited body' }], fps: { 1: b.paths['components/card.html']['1'] } }] })
    expect(r.results[0].status).toBe('written')
    expect(s.read('components/card.html')).toBe(CARD.replace('<p>Body</p>', '<p>Edited body</p>'))
    const sha = createHash('sha1').update(s.read('components/card.html')).digest('hex')
    expect(r.base['components/card.html']).toBe(sha)
    const now = await s.base('/')   // the file as written, read once the hook has passed
    expect(r.paths['components/card.html']).toEqual(now.paths['components/card.html'])
})
