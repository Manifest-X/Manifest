import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, existsSync, readdirSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { removeStagingOutput, swapIntoPlace } from '../src/scripts/manifest.render.mjs';

const RENDER = resolve(fileURLToPath(new URL('../src/scripts/manifest.render.mjs', import.meta.url)));
const html = '<html><head><script src="https://cdn.example/manifest.min.js" data-tailwind></script></head><body></body></html>';

let tmp, site, prefix;

beforeEach(() => {
    tmp = realpathSync(mkdtempSync(join(tmpdir(), 'mnfst-render-staging-')));
    site = join(tmp, 'site');
    prefix = join(tmp, 'global');
    mkdirSync(join(prefix, 'lib', 'node_modules'), { recursive: true });
    mkdirSync(site);
    writeFileSync(join(site, 'index.html'), html);
    writeFileSync(join(site, 'manifest.json'), '{}');
    writeFileSync(join(site, 'package.json'), JSON.stringify({ devDependencies: { tailwindcss: '^4' } }));
});

afterEach(() => rmSync(tmp, { recursive: true, force: true }));

function fakeGlobalCli(script) {
    const g = join(prefix, 'lib', 'node_modules');
    for (const [name, extra] of [['tailwindcss', {}], ['@tailwindcss/cli', { bin: { tailwindcss: 'cli.mjs' } }]]) {
        mkdirSync(join(g, name), { recursive: true });
        writeFileSync(join(g, name, 'package.json'), JSON.stringify({ name, version: '4.1.0', main: 'index.js', ...extra }));
        writeFileSync(join(g, name, 'index.js'), '');
    }
    writeFileSync(join(g, '@tailwindcss', 'cli', 'cli.mjs'), script);
}

function render() {
    return spawnSync(process.execPath, [RENDER, '--root', site], {
        cwd: site,
        encoding: 'utf8',
        env: { ...process.env, npm_config_prefix: prefix, NODE_PATH: '' },
        stdio: ['ignore', 'pipe', 'pipe'],
        timeout: 60000,
    });
}

const leftovers = () => readdirSync(site).filter((n) => n.includes('mnfst-staging') || n.endsWith('.lock'));

describe('failed render cleanup', () => {
    it('missing declared CLI: exits 1 with one line, no stack, no staging dir', () => {
        const r = render();
        expect(r.status).toBe(1);
        expect(r.stderr.trim().split('\n')).toHaveLength(1);
        expect(r.stderr).toMatch(/^prerender aborted: .*Tailwind CLI was not found/);
        expect(leftovers()).toEqual([]);
        expect(existsSync(join(site, 'website'))).toBe(false);
    });

    it('failing declared CLI: exits 1 naming the cause, no staging dir', () => {
        fakeGlobalCli('console.error("Error: fetch failed"); process.exit(3);\n');
        const r = render();
        expect(r.status).toBe(1);
        const lines = r.stderr.trim().split('\n');
        expect(lines[0]).toBe('Error: fetch failed');
        expect(lines.at(-1)).toMatch(/^prerender aborted: .*exit code 3: Error: fetch failed/);
        expect(r.stderr).not.toMatch(/\n\s+at /);
        expect(leftovers()).toEqual([]);
    });

    it('signalled render: removes the staging dir and exits 143', async () => {
        fakeGlobalCli('import { writeFileSync } from "node:fs"; writeFileSync(process.argv[process.argv.indexOf("-o") + 1], "");\n');
        const child = spawn(process.execPath, [RENDER, '--root', site], {
            cwd: site,
            env: { ...process.env, npm_config_prefix: prefix, NODE_PATH: '' },
            stdio: ['ignore', 'pipe', 'pipe'],
        });
        let out = '';
        const code = await new Promise((done) => {
            child.stdout.on('data', (d) => {
                out += d;
                if (out.includes('prerender: wrote') && existsSync(join(site, 'website.mnfst-staging'))) child.kill('SIGTERM');
            });
            child.on('exit', (c) => done(c));
        });
        expect(out).toContain('prerender: wrote');
        expect(code).toBe(143);
        expect(leftovers()).toEqual([]);
    }, 60000);
});

describe('removeStagingOutput', () => {
    it('removes the staging dir unless another render took the lock', () => {
        const dir = join(tmp, 'out.mnfst-staging');
        mkdirSync(dir);
        removeStagingOutput({ stagingOutput: dir, lock: { held: () => false } });
        expect(existsSync(dir)).toBe(true);
        removeStagingOutput({ stagingOutput: dir, lock: { held: () => true } });
        expect(existsSync(dir)).toBe(false);
        mkdirSync(dir);
        removeStagingOutput({ stagingOutput: dir });
        expect(existsSync(dir)).toBe(false);
        expect(() => removeStagingOutput({})).not.toThrow();
    });
});

describe('swapIntoPlace', () => {
    it('replaces the old output with staging', () => {
        const out = join(tmp, 'out'), staging = join(tmp, 'out.mnfst-staging');
        mkdirSync(out); writeFileSync(join(out, 'old.txt'), 'old');
        mkdirSync(staging); writeFileSync(join(staging, 'new.txt'), 'new');
        swapIntoPlace(staging, out);
        expect(readdirSync(out)).toEqual(['new.txt']);
        expect(existsSync(staging)).toBe(false);
    });

    it('rename failure after the old output is gone: throws and leaves staging as the only build', () => {
        const out = join(tmp, 'out'), staging = join(tmp, 'out.mnfst-staging');
        mkdirSync(out); writeFileSync(join(out, 'old.txt'), 'old');
        mkdirSync(staging); writeFileSync(join(staging, 'new.txt'), 'new');
        const boom = () => { throw new Error('EXDEV'); };
        expect(() => swapIntoPlace(staging, out, boom)).toThrow('EXDEV');
        expect(existsSync(out)).toBe(false);
        expect(readdirSync(staging)).toEqual(['new.txt']);
    });
});
