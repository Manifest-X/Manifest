import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync, realpathSync, symlinkSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join, dirname, delimiter } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
    readGlobalModuleRoots,
    resolveDependency,
    importProjectOnly,
    missingBrowserMessage,
    tailwindMissingMessage,
    locateTailwind,
    tailwindCliCommand,
    TAILWIND_CLI_VERSION,
    runTailwindCliForPrerender,
    projectDeclaresTailwind,
    tailwindHardFailMessage,
    tailwindCliFailCause,
    isTailwindCompileError,
} from '../src/scripts/manifest.render.mjs';

const repoModules = join(dirname(fileURLToPath(import.meta.url)), '..', 'node_modules');

function fakePackage(modulesDir, name, extra = {}) {
    const dir = join(modulesDir, name);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ name, version: '0.0.0', main: 'index.js', ...extra }));
    writeFileSync(join(dir, 'index.js'), 'module.exports = {};\n');
    if (extra.bin) writeFileSync(join(dir, extra.bin.tailwindcss || extra.bin), '');
}

let tmp, project, bareProject, globalRoot;

beforeAll(() => {
    tmp = realpathSync(mkdtempSync(join(tmpdir(), 'mnfst-render-deps-')));
    project = join(tmp, 'project');
    bareProject = join(tmp, 'bare');
    globalRoot = join(tmp, 'global', 'lib', 'node_modules');
    mkdirSync(bareProject, { recursive: true });
    for (const name of ['puppeteer', 'tailwindcss']) {
        const extra = name === 'tailwindcss' ? { version: '4.1.0' } : {};
        fakePackage(join(project, 'node_modules'), name, extra);
        fakePackage(globalRoot, name, extra);
    }
    fakePackage(globalRoot, '@tailwindcss/cli', { bin: { tailwindcss: 'cli.mjs' } });
});

afterAll(() => rmSync(tmp, { recursive: true, force: true }));

describe('resolveDependency', () => {
    it('prefers the project install and does not look up global roots', () => {
        let looked = false;
        const found = resolveDependency('puppeteer', project, () => { looked = true; return [globalRoot]; });
        expect(found.scope).toBe('project');
        expect(found.path.startsWith(join(project, 'node_modules', 'puppeteer'))).toBe(true);
        expect(looked).toBe(false);
    });

    it('falls back to the global root when the project lacks it', () => {
        const found = resolveDependency('puppeteer', bareProject, [globalRoot]);
        expect(found.scope).toBe('global');
        expect(found.path.startsWith(join(globalRoot, 'puppeteer'))).toBe(true);
    });

    it('returns null when missing everywhere', () => {
        expect(resolveDependency('puppeteer', bareProject, [])).toBeNull();
        expect(resolveDependency('puppeteer', bareProject, [join(tmp, 'nowhere')])).toBeNull();
    });
});

describe('readGlobalModuleRoots', () => {
    it('uses npm root -g, then NODE_PATH entries', () => {
        const calls = [];
        const spawn = (cmd, args, opts) => { calls.push([cmd, args, opts.timeout]); return { status: 0, stdout: `${globalRoot}\n` }; };
        const roots = readGlobalModuleRoots({ env: { NODE_PATH: ['/a', globalRoot, '/b'].join(delimiter) }, spawn });
        expect(roots).toEqual([globalRoot, '/a', '/b']);
        expect(calls).toEqual([['npm', ['root', '-g'], 3000]]);
    });

    it('fails soft when npm is missing or errors', () => {
        expect(readGlobalModuleRoots({ env: {}, spawn: () => { throw new Error('ENOENT'); } })).toEqual([]);
        expect(readGlobalModuleRoots({ env: {}, spawn: () => ({ status: null, error: new Error('ETIMEDOUT') }) })).toEqual([]);
        expect(readGlobalModuleRoots({ env: { NODE_PATH: '/a' }, spawn: () => ({ status: 1, stdout: '' }) })).toEqual(['/a']);
    });
});

describe('missing-dependency messages', () => {
    it('recommends one global install, per-project as the alternative', () => {
        expect(missingBrowserMessage()).toContain('npm i -g puppeteer');
        expect(missingBrowserMessage()).toContain('npm i -D puppeteer');
        expect(tailwindMissingMessage()).toContain('npm i -g tailwindcss @tailwindcss/cli');
        expect(tailwindMissingMessage()).toContain('npm i -D tailwindcss @tailwindcss/cli');
    });
});

describe('locateTailwind / tailwindCliCommand', () => {
    it('keeps the project npx invocation when tailwindcss is in the project', () => {
        const loc = locateTailwind(project, [globalRoot]);
        expect(loc).toEqual({ scope: 'project' });
        const env = { PATH: '/bin' };
        const run = tailwindCliCommand(loc, ['-i', 'in.css'], env);
        expect(run).toEqual({ cmd: 'npx', args: ['--yes', `@tailwindcss/cli@${TAILWIND_CLI_VERSION}`, '-i', 'in.css'], env });
    });

    it('pins the CLI that npx downloads to one exact version at both npx sites', () => {
        expect(TAILWIND_CLI_VERSION).toMatch(/^\d+\.\d+\.\d+$/);
        const spec = `@tailwindcss/cli@${TAILWIND_CLI_VERSION}`;
        const project = tailwindCliCommand({ scope: 'project' }, ['-i', 'in.css'], {});
        const global = tailwindCliCommand({ scope: 'global', modulesDir: globalRoot, cliBin: null }, ['-i', 'in.css'], {});
        for (const run of [project, global]) {
            expect(run.cmd).toBe('npx');
            expect(run.args).toEqual(['--yes', spec, '-i', 'in.css']);
        }
        const src = readFileSync(new URL('../src/scripts/manifest.render.mjs', import.meta.url), 'utf8');
        const specs = src.match(/@tailwindcss\/cli@[^\s'"`,)]*/g) || [];
        expect(specs.length).toBeGreaterThan(0);
        for (const found of specs) expect(found).toBe('@tailwindcss/cli@${TAILWIND_CLI_VERSION}');
    });

    it('runs the CLI installed in the project as is, with no npx', () => {
        const dir = join(tmp, 'own-cli');
        fakePackage(join(dir, 'node_modules'), 'tailwindcss', { version: '4.1.0' });
        fakePackage(join(dir, 'node_modules'), '@tailwindcss/cli', { version: '4.1.0', bin: { tailwindcss: 'cli.mjs' } });
        const loc = locateTailwind(dir, [globalRoot]);
        expect(loc).toEqual({ scope: 'project', cliBin: join(dir, 'node_modules', '@tailwindcss', 'cli', 'cli.mjs') });
        const env = { PATH: '/bin' };
        expect(tailwindCliCommand(loc, ['-i', 'in.css'], env)).toEqual({ cmd: process.execPath, args: [loc.cliBin, '-i', 'in.css'], env });
    });

    it('runs the global CLI with NODE_PATH at the global tailwindcss', () => {
        const loc = locateTailwind(bareProject, [globalRoot]);
        expect(loc).toEqual({ scope: 'global', modulesDir: globalRoot, cliBin: join(globalRoot, '@tailwindcss', 'cli', 'cli.mjs') });
        const run = tailwindCliCommand(loc, ['-i', 'in.css'], { NODE_PATH: '/x' });
        expect(run.cmd).toBe(process.execPath);
        expect(run.args).toEqual([loc.cliBin, '-i', 'in.css']);
        expect(run.env.NODE_PATH).toBe([globalRoot, '/x'].join(delimiter));
    });

    it('returns null when tailwindcss is missing everywhere', () => {
        expect(locateTailwind(bareProject, [])).toBeNull();
    });

    it('treats a global Tailwind older than v4 as missing', () => {
        const oldRoot = join(tmp, 'old-global', 'node_modules');
        fakePackage(oldRoot, 'tailwindcss', { version: '3.4.17' });
        expect(locateTailwind(bareProject, [oldRoot])).toBeNull();
    });
});

describe('non-interactive render with Tailwind missing', () => {
    const html = '<html><head><script src="https://cdn.example/manifest.min.js" data-tailwind></script></head><body></body></html>';
    function site(name, pkg) {
        const dir = join(tmp, name);
        mkdirSync(dir, { recursive: true });
        writeFileSync(join(dir, 'index.html'), html);
        if (pkg) writeFileSync(join(dir, 'package.json'), JSON.stringify(pkg));
        return dir;
    }

    it('detects tailwind declared in dependencies or devDependencies', () => {
        expect(projectDeclaresTailwind(site('decl-dev', { devDependencies: { '@tailwindcss/cli': '^4' } }))).toBe(true);
        expect(projectDeclaresTailwind(site('decl-dep', { dependencies: { tailwindcss: '^4' } }))).toBe(true);
        expect(projectDeclaresTailwind(site('decl-none', { dependencies: { mnfst: '^1' } }))).toBe(false);
        expect(projectDeclaresTailwind(site('decl-nopkg'))).toBe(false);
    });

    it('throws when the project declares tailwind and the CLI is missing', () => {
        const dir = site('hard', { devDependencies: { tailwindcss: '^4' } });
        expect(() => runTailwindCliForPrerender(dir, join(dir, 'out'), {}, [], false)).toThrow(/npm ci/);
    });

    it('finds tailwindcss nested under the project @tailwindcss/cli (pnpm layout)', () => {
        const dir = site('pnpm', { devDependencies: { '@tailwindcss/cli': '^4' } });
        const store = join(dir, 'node_modules', '.pnpm', '@tailwindcss+cli@4.1.0', 'node_modules');
        fakePackage(store, '@tailwindcss/cli', { bin: { tailwindcss: 'cli.mjs' } });
        fakePackage(store, 'tailwindcss', { version: '4.1.0' });
        mkdirSync(join(dir, 'node_modules', '@tailwindcss'), { recursive: true });
        symlinkSync(join(store, '@tailwindcss', 'cli'), join(dir, 'node_modules', '@tailwindcss', 'cli'), 'dir');
        expect(locateTailwind(dir, [])).toEqual({ scope: 'project', cliBin: join(store, '@tailwindcss', 'cli', 'cli.mjs') });
    });

    it('prefers a project pnpm CLI over a global Tailwind v3', () => {
        const dir = site('pnpm-g3', { devDependencies: { '@tailwindcss/cli': '^4' } });
        const store = join(dir, 'node_modules', '.pnpm', '@tailwindcss+cli@4.1.0', 'node_modules');
        fakePackage(store, '@tailwindcss/cli', { bin: { tailwindcss: 'cli.mjs' } });
        fakePackage(store, 'tailwindcss', { version: '4.1.0' });
        mkdirSync(join(dir, 'node_modules', '@tailwindcss'), { recursive: true });
        symlinkSync(join(store, '@tailwindcss', 'cli'), join(dir, 'node_modules', '@tailwindcss', 'cli'), 'dir');
        const g3 = join(tmp, 'g3-global', 'node_modules');
        fakePackage(g3, 'tailwindcss', { version: '3.4.17' });
        expect(locateTailwind(dir, [g3])).toEqual({ scope: 'project', cliBin: join(store, '@tailwindcss', 'cli', 'cli.mjs') });
    });

    it('marks the hard-fail error as expected so the bin prints no stack', () => {
        const dir = site('hard2', { devDependencies: { tailwindcss: '^4' } });
        expect(() => runTailwindCliForPrerender(dir, join(dir, 'out'), {}, [], false)).toThrow(expect.objectContaining({ expected: true }));
    });

    it('keeps the runtime fallback when tailwind is not declared', () => {
        const dir = site('soft', { dependencies: {} });
        expect(runTailwindCliForPrerender(dir, join(dir, 'out'), {}, [], false)).toBe(false);
        const none = site('soft-nopkg');
        expect(runTailwindCliForPrerender(none, join(none, 'out'), {}, [], false)).toBe(false);
    });
});

// Verbatim stderr of @tailwindcss/cli@4.3.5 on a bad @apply (it colours output even when piped).
const REAL_APPLY_STDERR = '≈ tailwindcss v4.3.5\n\n\x1b[31mError:\x1b[39m\n\x1b[2m┌\x1b[22m\n\x1b[2m│\x1b[22m Error: Cannot apply unknown utility class `nope`\n\x1b[2m└\x1b[22m\n';

describe('non-interactive render with a failing Tailwind CLI', () => {
    const html = '<html><head><script src="https://cdn.example/manifest.min.js" data-tailwind></script></head><body></body></html>';
    function site(name, pkg) {
        const dir = join(tmp, name);
        mkdirSync(join(dir, 'out'), { recursive: true });
        writeFileSync(join(dir, 'index.html'), html);
        if (pkg) writeFileSync(join(dir, 'package.json'), JSON.stringify(pkg));
        return dir;
    }
    function cliRoot(name, script) {
        const root = join(tmp, name, 'node_modules');
        fakePackage(root, 'tailwindcss', { version: '4.1.0' });
        fakePackage(root, '@tailwindcss/cli', { bin: { tailwindcss: 'cli.mjs' } });
        writeFileSync(join(root, '@tailwindcss', 'cli', 'cli.mjs'), script);
        return root;
    }
    const declared = { devDependencies: { tailwindcss: '^4' } };
    let failing, silent, banner;
    beforeAll(() => {
        failing = cliRoot('cli-fail', 'console.error("Error: fetch failed"); process.exit(2);\n');
        silent = cliRoot('cli-silent', '');
        banner = cliRoot('cli-banner', `process.stderr.write(${JSON.stringify(REAL_APPLY_STDERR)}); process.exit(1);\n`);
    });

    it('names the compile error after the version banner and points at the CSS, not npm ci', () => {
        const dir = site('banner-decl', declared);
        let err;
        try { runTailwindCliForPrerender(dir, join(dir, 'out'), {}, [banner], false); } catch (e) { err = e; }
        expect(err?.expected).toBe(true);
        expect(err.message).toContain('exit code 1: Error: Cannot apply unknown utility class `nope`');
        expect(err.message).not.toContain('≈');
        expect(err.message).not.toContain('\x1b');
        expect(err.message).toContain('text/tailwindcss blocks in index.html');
        expect(err.message).not.toContain('npm ci');
    });

    it('classifies install failures apart from compile errors', () => {
        expect(tailwindCliFailCause({ status: 1, stderr: '≈ tailwindcss v4.3.5\n\n│ ── \nboom\n' })).toBe('exit code 1: boom');
        expect(tailwindCliFailCause({ status: 1, stderr: '' })).toBe('exit code 1');
        expect(tailwindCliFailCause({ status: 1, stderr: REAL_APPLY_STDERR })).toBe('exit code 1: Error: Cannot apply unknown utility class `nope`');
        expect(tailwindCliFailCause({ status: 1, stderr: REAL_APPLY_STDERR.replace("Cannot apply unknown utility class `nope`", "Can't resolve './missing.css' in '/p'") })).toBe("exit code 1: Error: Can't resolve './missing.css' in '/p'");
        expect(isTailwindCompileError({ status: 1, stderr: 'Error: Cannot apply unknown utility class' })).toBe(true);
        expect(isTailwindCompileError({ status: 1, stderr: 'npm error code ENOTFOUND' })).toBe(false);
        expect(isTailwindCompileError({ status: 1, stderr: "Error: Cannot find module '@tailwindcss/oxide'" })).toBe(false);
        expect(isTailwindCompileError({ status: null, error: new Error('spawn npx ENOENT') })).toBe(false);
    });

    const NODE_STACK = [
        'node:internal/modules/cjs/loader:1386',
        '  throw err;',
        '  ^',
        '',
        "Error: Cannot find module '@tailwindcss/oxide-darwin-arm64'",
        'Require stack:',
        '- /p/node_modules/@tailwindcss/oxide/index.js',
        '    at Function._resolveFilename (node:internal/modules/cjs/loader:1383:15)',
    ].join('\n');

    it('names the Error line of a Node stack, not its first frame', () => {
        expect(tailwindCliFailCause({ status: 1, stderr: NODE_STACK })).toBe("exit code 1: Error: Cannot find module '@tailwindcss/oxide-darwin-arm64'");
        expect(tailwindCliFailCause({ status: 1, stderr: '\x1b[31mnode:internal/x:1\n\x1b[0m\x1b[31mTypeError: bad\x1b[0m' })).toBe('exit code 1: TypeError: bad');
        expect(tailwindCliFailCause({ status: 1, stderr: 'noise\nmore noise\n' })).toBe('exit code 1: noise');
    });

    it('keeps long causes up to 300 chars', () => {
        const msg = `Error: ${'x'.repeat(250)}`;
        expect(tailwindCliFailCause({ status: 1, stderr: msg })).toBe(`exit code 1: ${msg}`);
        expect(tailwindCliFailCause({ status: 1, stderr: msg + 'y'.repeat(100) })).toBe(`exit code 1: ${(msg + 'y'.repeat(100)).slice(0, 300)}…`);
    });

    it('gives a missing native binding the npm ci advice, not CSS advice', () => {
        const native = 'Error: Cannot find native binding. npm has a bug related to optional dependencies. Please try `npm i` again after removing both package-lock.json and node_modules directory.';
        expect(isTailwindCompileError({ status: 1, stderr: native })).toBe(false);
        expect(isTailwindCompileError({ status: 1, stderr: 'Error: Failed to load native binding' })).toBe(false);
        expect(isTailwindCompileError({ status: 1, stderr: NODE_STACK })).toBe(false);
        expect(isTailwindCompileError({ status: 1, stderr: 'Error: Cannot apply unknown utility class `nope`' })).toBe(true);
    });

    it('throws an expected error naming the exit code and first error line', () => {
        const dir = site('fail-decl', declared);
        let err;
        try { runTailwindCliForPrerender(dir, join(dir, 'out'), {}, [failing], false); } catch (e) { err = e; }
        expect(err?.expected).toBe(true);
        expect(err.message).toContain('exit code 2: Error: fetch failed');
        expect(err.message).toContain('npm ci');
        expect(err.message).not.toContain('\n');
    });

    it('throws when the CLI exits 0 without writing the stylesheet', () => {
        const dir = site('silent-decl', declared);
        expect(() => runTailwindCliForPrerender(dir, join(dir, 'out'), {}, [silent], false)).toThrow(/no prerender\.tailwind\.css/);
    });

    it('keeps the runtime fallback when undeclared or interactive', () => {
        const soft = site('fail-soft', { dependencies: {} });
        expect(runTailwindCliForPrerender(soft, join(soft, 'out'), {}, [failing], false)).toBe(false);
        const tty = site('fail-tty', declared);
        expect(runTailwindCliForPrerender(tty, join(tty, 'out'), {}, [failing], true)).toBe(false);
    });

    it('gives the two-package install command, not a CLI-only global install', () => {
        const msg = tailwindHardFailMessage('/p');
        expect(msg).toContain('"npm i -g tailwindcss @tailwindcss/cli"');
        expect(msg).not.toMatch(/install @tailwindcss\/cli globally/);
    });
});

describe('project-only browser lookup', () => {
    it('never consults the global roots', async () => {
        await expect(importProjectOnly('puppeteer', bareProject)).rejects.toThrow('not installed in this project');
        expect(resolveDependency('puppeteer', bareProject, [globalRoot])?.scope).toBe('global');
    });

    it.skipIf(!existsSync(join(repoModules, '@tailwindcss', 'cli')))('compiles with a global-only install', () => {
        const site = join(tmp, 'site');
        mkdirSync(site, { recursive: true });
        writeFileSync(join(site, 'index.html'), '<div class="flex mt-4"></div>');
        writeFileSync(join(site, 'in.css'), '@import "tailwindcss";\n');
        const loc = locateTailwind(site, [repoModules]);
        expect(loc.scope).toBe('global');
        const run = tailwindCliCommand(loc, ['-i', join(site, 'in.css'), '-o', join(site, 'out.css')]);
        const r = spawnSync(run.cmd, run.args, { cwd: site, env: run.env, encoding: 'utf8' });
        expect(r.status, r.stderr).toBe(0);
        const css = readFileSync(join(site, 'out.css'), 'utf8');
        expect(css).toContain('.flex');
        expect(css).toContain('.mt-4');
    }, 30000);
});
