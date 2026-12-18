/**
 * @vitest-environment happy-dom
 *
 * P8.1b resume-ahead with a single suspended container: once it resumes nothing else is suspended,
 * and leaving its trigger must still re-suspend it.
 */
import { describe, it, expect } from 'vitest'
import { D, IDLE, INTENT, step, settle, $, over, out, focus, blur, closedMenu, menuHtml, useAheadEnv } from './helpers/defer-ahead-env.js'

useAheadEnv()

describe('the only suspended container', () => {
    it('re-suspends after the pointer leaves, and again after focus leaves', async () => {
        const p = await closedMenu('solo', menuHtml('solo'))
        expect(D.stats().suspended).toBe(1)
        over($('#solo-t'))
        await step(INTENT)
        await settle()
        expect(D.stats().suspended).toBe(0)
        out($('#solo-t'))
        await step(IDLE * 3)
        await settle()
        expect(D.isSuspended(p)).toBe(true)
        focus($('#solo-t'))
        await settle()
        expect(D.isSuspended(p)).toBe(false)
        blur($('#solo-t'))
        await step(IDLE * 3)
        await settle()
        expect(D.isSuspended(p)).toBe(true)
    })
})
