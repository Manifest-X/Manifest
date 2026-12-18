/**
 * @vitest-environment happy-dom
 *
 * P8.1b resume-ahead with a warm cap of one: a pre-resumed container evicted back to its stash
 * drops its ahead state and timer.
 */
import { describe, it, expect } from 'vitest'
import './helpers/defer-ahead-cap1.js'
import { D, INTENT, step, settle, mount, $, over, useAheadEnv } from './helpers/defer-ahead-env.js'

useAheadEnv()

describe('evicted while ahead', () => {
    it('restash clears the ahead state and its idle timer', async () => {
        mount(`<div x-data><button id="ev-t" popovertarget="ev"></button><menu popover id="ev"><b x-text="S.n"></b></menu></div>`)
        const p = $('#ev')
        window.dispatchEvent(new Event('manifest:ready'))
        await step(500); await settle()
        expect(D.isSuspended(p)).toBe(true)
        over($('#ev-t'))
        await step(INTENT); await settle()
        const rec = p.__mnfstDefer
        expect(rec.ahead).toBe(true)
        document.body.dispatchEvent(new Event('keydown', { bubbles: true }))
        mount(`<div x-data><menu popover id="ev2"><b x-text="S.n"></b></menu></div>`)
        await step(500); await settle()
        expect(rec.evicted).toBe(true)
        expect(D.isPending(p)).toBe(true)
        expect(rec.ahead).toBe(false)
        expect(rec.aheadOn).toBeNull()
        expect(rec.aheadTimer).toBeNull()
    })
})
