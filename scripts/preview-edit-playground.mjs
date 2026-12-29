// Serves a fresh copy of tests/fixtures/preview-edit-playground from a temp folder, so edits never touch the repo.
import { cpSync, rmSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn, execSync } from 'node:child_process';

const repo = join(dirname(fileURLToPath(import.meta.url)), '..');
const dir = mkdtempSync(join(tmpdir(), 'preview-edit-playground-'));
cpSync(join(repo, 'tests/fixtures/preview-edit-playground'), dir, { recursive: true });
// This checkout's framework build, not the published one.
cpSync(join(repo, 'lib'), join(dir, 'lib'), { recursive: true });
const page = join(dir, 'index.html');
writeFileSync(page, readFileSync(page, 'utf8').replaceAll('https://cdn.jsdelivr.net/npm/mnfst@latest/lib/', '/lib/'));
try { execSync('git init -q && git add -A && git -c user.name=playground -c user.email=playground@localhost commit -qm start', { cwd: dir }); } catch { }
console.log(`[playground] ${dir}  (git diff there shows what your edits changed; lib/ is this checkout's build)`);
const child = spawn(process.execPath, [join(repo, 'packages/run/serve.mjs'), dir, '--no-open', '--no-idle-shutdown', '--edit', ...(process.argv.includes('--port') ? ['--strict-port'] : []), ...process.argv.slice(2)], { stdio: 'inherit' });
const stop = () => { child.kill(); rmSync(dir, { recursive: true, force: true }); process.exit(0); };
process.on('SIGINT', stop); process.on('SIGTERM', stop);
child.on('exit', (code) => { rmSync(dir, { recursive: true, force: true }); process.exit(code ?? 0); });
