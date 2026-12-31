/**
 * mnfst-starter CLI: no env-var key fallback, --here refuses to overwrite
 * without --force, .mcp.json/.claude/settings.json/.env are merged only with
 * --project-id/--key (connector callers pass neither), and the ui-guard hook
 * is registered only when its script exists.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const CLI = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../packages/create-starter/create-starter.js')
const KEY = 'mfst_free_' + 'a'.repeat(24)
const GUARD = 'node "$CLAUDE_PROJECT_DIR/.claude/hooks/ui-guard.mjs"'

let dir
const run = (args, env = {}) => spawnSync(process.execPath, [CLI, ...args], {
    cwd: dir, encoding: 'utf8', env: { ...process.env, MANIFEST_API_KEY: '', ...env },
})
const read = (f) => fs.readFileSync(path.join(dir, f), 'utf8')
const json = (f) => JSON.parse(read(f))
const write = (f, c) => { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), c) }
const exists = (f) => fs.existsSync(path.join(dir, f))

beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mnfst-starter-')) })
afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }) })

describe('mnfst-starter', () => {
    // Any `npx mnfst-<name>` not followed by @x.y.z or the @<version> placeholder.
    const BARE = /npx mnfst-[a-z]+\b(?!-)(?!@\d+\.\d+\.\d+\b|@<version>)/
    const PKG = JSON.parse(fs.readFileSync(path.resolve(path.dirname(CLI), 'package.json'), 'utf8'))
    const SELF = `npx mnfst-starter@${PKG.version}`

    it('prints no command without a version after scaffolding', () => {
        const plain = run(['--here', '--name', 'Site'])
        expect(plain.status).toBe(0)
        fs.rmSync(dir, { recursive: true, force: true }); fs.mkdirSync(dir)
        const wired = run(['--here', '--name', 'Site', '--project-id=proj_1'])
        expect(wired.status).toBe(0)
        for (const r of [plain, wired]) {
            const out = r.stdout + r.stderr
            expect(out).not.toMatch(/npx/)
            expect(out).toContain('README.md')
            expect(out).toContain('https://manifestx.dev/docs')
        }
    })

    it('names its own exact version in help and hints', () => {
        expect(PKG.version).toMatch(/^\d+\.\d+\.\d+$/)
        const help = run(['--help'])
        expect(help.status).toBe(0)
        expect(help.stdout).toContain(`Usage: ${SELF} [`)
        const outs = [help.stdout, run(['Foo', '--frce']).stderr, run(['--name', 'Site']).stderr, run([]).stderr]
        for (const out of outs) {
            expect(out).toContain(SELF)
            expect(out).not.toMatch(BARE)
        }
    })

    it('the project README shows every command with a version', () => {
        expect(run(['--here', '--name', 'Site']).status).toBe(0)
        const readme = read('README.md')
        for (const name of ['mnfst-starter', 'mnfst-run', 'mnfst-test', 'mnfst-render']) expect(readme).toContain(`npx ${name}@<version>`)
        expect(readme).not.toMatch(BARE)
        expect(readme).toContain('https://manifestx.dev/docs')
        expect(readme).toContain('`npm view mnfst-run version`')
        expect(readme).not.toMatch(/docs[^.\n]*give the current version/)
    })

    it('ships no script that runs another package', () => {
        for (const cmd of Object.values(PKG.scripts || {})) expect(cmd).not.toMatch(/\bnpx\b/)
    })

    it('plain run ignores MANIFEST_API_KEY and writes no MCP wiring', () => {
        const r = run(['--here', '--name', 'Site'], { MANIFEST_API_KEY: KEY })
        expect(r.status).toBe(0)
        expect(exists('index.html')).toBe(true)
        expect(exists('.env')).toBe(false)
        expect(exists('.mcp.json')).toBe(false)
        expect(exists('.claude/settings.json')).toBe(false)
    })

    it('connector invocation (no wiring flags) leaves .mcp.json and settings untouched', () => {
        const mcp = JSON.stringify({ mcpServers: { other: { type: 'stdio', command: 'x' } } })
        write('.mcp.json', mcp)
        write('.claude/settings.json', '{"model":"opus"}')
        const r = run(['--here', '--name', 'My Site'])
        expect(r.status).toBe(0)
        expect(json('manifest.json').name).toBe('My Site')
        expect(read('.mcp.json')).toBe(mcp)
        expect(read('.claude/settings.json')).toBe('{"model":"opus"}')
        expect(exists('.env')).toBe(false)
        expect(r.stdout).not.toContain('.mcp.json')
    })

    it('help says no wiring happens without --project-id/--key', () => {
        const r = run(['--help'])
        expect(r.status).toBe(0)
        expect(r.stdout).toMatch(/Without them nothing is wired/)
    })

    it('fresh folder with project id + key wires production MCP, no hook, key not printed', () => {
        const r = run(['--here', '--name', 'Site', '--project-id=proj_1', `--key=${KEY}`])
        expect(r.status).toBe(0)
        expect(r.stdout + r.stderr).not.toContain(KEY)
        expect(json('.mcp.json').mcpServers.manifest).toEqual({
            type: 'http', url: 'https://mcp.manifestx.dev/mcp', headers: { 'X-Manifest-Project': 'proj_1' },
        })
        const s = json('.claude/settings.json')
        expect(s.permissions.allow).toEqual(['mcp__manifest'])
        expect(s.hooks).toBeUndefined()
        expect(read('.env')).toContain(`MANIFEST_API_KEY=${KEY}`)
        expect(read('.gitignore')).toMatch(/^\.env$/m)
        expect(read('.gitignore').match(/^\*\.tgz$/gm)).toHaveLength(1)
    })

    it('honours --mcp-url', () => {
        expect(run(['--here', '--name', 'Site', '--project-id=p', '--mcp-url=https://staging.example/mcp']).status).toBe(0)
        expect(json('.mcp.json').mcpServers.manifest.url).toBe('https://staging.example/mcp')
    })

    it('refuses to overwrite existing files in --here mode and lists them', () => {
        write('index.html', 'mine')
        write('components/header.html', 'mine')
        write('components/own.html', 'mine')
        const r = run(['--here', '--name', 'Site'])
        expect(r.status).toBe(1)
        expect(r.stderr).toContain('index.html')
        expect(r.stderr).toContain('components/header.html')
        expect(r.stderr).not.toContain('own.html')
        expect(r.stderr).toContain('--force')
        expect(read('index.html')).toBe('mine')
        expect(exists('manifest.json')).toBe(false)
    })

    it('scaffolds into a non-empty folder without collisions, keeping unrelated files', () => {
        write('notes.txt', 'keep')
        write('components/own.html', 'keep')
        expect(run(['--here', '--name', 'Site']).status).toBe(0)
        expect(read('notes.txt')).toBe('keep')
        expect(read('components/own.html')).toBe('keep')
        expect(exists('components/header.html')).toBe(true)
    })

    it('--force overwrites', () => {
        write('index.html', 'mine')
        expect(run(['--here', '--name', 'Site', '--force']).status).toBe(0)
        expect(read('index.html')).not.toBe('mine')
    })

    it('merges existing .mcp.json, settings.json and .env', () => {
        write('.mcp.json', JSON.stringify({ mcpServers: { other: { type: 'stdio', command: 'x' } } }))
        write('.claude/settings.json', JSON.stringify({
            permissions: { allow: ['Bash(ls)'] },
            hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'mine' }] }] },
            model: 'opus',
        }))
        write('.env', 'OTHER=1\nMANIFEST_API_KEY=old\n')
        expect(run(['--here', '--name', 'Site', '--project-id=p', `--key=${KEY}`]).status).toBe(0)
        const m = json('.mcp.json')
        expect(m.mcpServers.other).toEqual({ type: 'stdio', command: 'x' })
        expect(m.mcpServers.manifest.headers).toEqual({ 'X-Manifest-Project': 'p' })
        const s = json('.claude/settings.json')
        expect(s.permissions.allow).toEqual(['Bash(ls)', 'mcp__manifest'])
        expect(s.model).toBe('opus')
        expect(s.hooks.PreToolUse).toEqual([{ matcher: 'Bash', hooks: [{ type: 'command', command: 'mine' }] }])
        expect(read('.env')).toBe(`OTHER=1\nMANIFEST_API_KEY=${KEY}\n`)
    })

    it('registers ui-guard once when its script is present', () => {
        write('.claude/hooks/ui-guard.mjs', '')
        expect(run(['--here', '--name', 'Site', '--project-id=p']).status).toBe(0)
        const s = json('.claude/settings.json')
        expect(s.hooks.UserPromptSubmit).toEqual([{ hooks: [{ type: 'command', command: GUARD }] }])
        expect(s.hooks.PreToolUse).toEqual([{ matcher: 'Write|Edit|MultiEdit', hooks: [{ type: 'command', command: GUARD }] }])
    })

    it('aborts before writing anything when settings.json is malformed', () => {
        write('.claude/settings.json', '{ nope')
        const r = run(['--here', '--name', 'Site', '--project-id=p'])
        expect(r.status).toBe(1)
        expect(r.stderr).toContain('settings.json')
        expect(exists('index.html')).toBe(false)
        expect(read('.claude/settings.json')).toBe('{ nope')
    })

    it('subfolder mode still refuses an existing directory', () => {
        fs.mkdirSync(path.join(dir, 'Site'))
        expect(run(['Site']).status).toBe(1)
    })

    it('subfolder mode honours --name and warns that --force is ignored', () => {
        const r = run(['Foo', '--name', 'Bar Site', '--force'])
        expect(r.status).toBe(0)
        expect(fs.existsSync(path.join(dir, 'Foo', 'index.html'))).toBe(true)
        const m = JSON.parse(fs.readFileSync(path.join(dir, 'Foo', 'manifest.json'), 'utf8'))
        expect(m.name).toBe('Bar Site')
        expect(m.short_name).toBe('Bar Site')
        expect(r.stderr).toMatch(/--force only applies with --here/)
        expect(r.stderr).not.toMatch(/--name/)
    })

    it('subfolder mode without --name names the project after the folder, no warnings', () => {
        const r = run(['Foo'])
        expect(r.status).toBe(0)
        expect(r.stderr).toBe('')
        expect(JSON.parse(fs.readFileSync(path.join(dir, 'Foo', 'manifest.json'), 'utf8')).name).toBe('Foo')
    })

    it('warns that a positional name is ignored with --here', () => {
        const r = run(['--here', 'Foo', '--name', 'Site'])
        expect(r.status).toBe(0)
        expect(r.stderr).toMatch(/"Foo" ignored with --here/)
        expect(json('manifest.json').name).toBe('Site')
        expect(exists('Foo')).toBe(false)
    })

    it('--force lists the files it overwrote', () => {
        write('index.html', 'mine')
        write('components/header.html', 'mine')
        const r = run(['--here', '--name', 'Site', '--force'])
        expect(r.status).toBe(0)
        expect(r.stderr).toMatch(/Overwriting 2 existing files:\n {2}components\/header\.html\n {2}index\.html/)
    })

    it('--force without --name keeps the existing manifest.json name', () => {
        write('manifest.json', JSON.stringify({ name: 'Café Ünïcode', short_name: 'Café' }))
        const r = run(['--here', '--force'])
        expect(r.status).toBe(0)
        const m = json('manifest.json')
        expect(m.name).toBe('Café Ünïcode')
        expect(m.short_name).toBe('Café')
        expect(r.stderr).toMatch(/Keeping the existing manifest.json name "Café Ünïcode"/)
        expect(r.stderr).toMatch(/Overwriting 1 existing file:\n  manifest\.json\n/)
    })

    it('--force with --name replaces the existing manifest.json name', () => {
        write('manifest.json', JSON.stringify({ name: 'Old' }))
        expect(run(['--here', '--force', '--name', 'New']).status).toBe(0)
        expect(json('manifest.json').name).toBe('New')
    })

    it('rejects an unknown option instead of folding it into the folder name', () => {
        const r = run(['Foo', '--frce'])
        expect(r.status).toBe(1)
        expect(r.stderr).toMatch(/unknown option "--frce"/)
        expect(fs.readdirSync(dir)).toEqual([])
    })

    it('rejects unknown options in --key=value form and single-dash options', () => {
        for (const bad of ['--frce=1', '-f']) {
            const r = run(['--here', '--name', 'Site', bad])
            expect(r.status).toBe(1)
            expect(r.stderr).toMatch(/unknown option/)
        }
        expect(exists('index.html')).toBe(false)
    })

    it('keeps the manifest_init invocation working', () => {
        const r = run(['--here', '--name', 'My Site', '--project-id=proj_1', '--mcp-url=https://mcp.example/mcp', `--key=${KEY}`])
        expect(r.status).toBe(0)
        expect(json('manifest.json').name).toBe('My Site')
        expect(json('.mcp.json').mcpServers.manifest.url).toBe('https://mcp.example/mcp')
    })

    it('rejects a blank --name= or other blank value', () => {
        for (const args of [['Foo', '--name='], ['Foo', '--name', '  '], ['--here', '--project-id=']]) {
            const r = run(args)
            expect(r.status).toBe(1)
            expect(r.stderr).toMatch(/requires a value/)
        }
        expect(fs.readdirSync(dir)).toEqual([])
    })

    it('--name without a folder says why', () => {
        const r = run(['--name', 'Site'])
        expect(r.status).toBe(1)
        expect(r.stderr).toMatch(/no folder name given/)
        expect(r.stderr).toMatch(/--here/)
    })

    it('no arguments says a folder or --here is needed', () => {
        const r = run([])
        expect(r.status).toBe(1)
        expect(r.stderr).toMatch(/give a folder name/)
    })

    it('display name may be any text; only the folder is path-checked', () => {
        const r = run(['cafe', '--name', 'Café ☕ & Co'])
        expect(r.status).toBe(0)
        const m = JSON.parse(fs.readFileSync(path.join(dir, 'cafe', 'manifest.json'), 'utf8'))
        expect(m.name).toBe('Café ☕ & Co')
        expect(run(['--here', '--name', 'Ünïcode/Site']).status).toBe(0)
        expect(json('manifest.json').name).toBe('Ünïcode/Site')
        const bad = run(['Café'])
        expect(bad.status).toBe(1)
        expect(bad.stderr).toMatch(/Folder name/)
    })

    it('--force keeps short_name absent when the kept manifest.json had none', () => {
        write('manifest.json', JSON.stringify({ name: 'Kept' }))
        expect(run(['--here', '--force']).status).toBe(0)
        const m = json('manifest.json')
        expect(m.name).toBe('Kept')
        expect('short_name' in m).toBe(false)
    })

    it('--force warns when the existing manifest.json is malformed', () => {
        write('manifest.json', '{ nope')
        const r = run(['--here', '--force'])
        expect(r.status).toBe(0)
        expect(r.stderr).toMatch(/existing manifest.json is not a valid JSON object/)
        expect(json('manifest.json').name).toBe(path.basename(dir))
    })
})
