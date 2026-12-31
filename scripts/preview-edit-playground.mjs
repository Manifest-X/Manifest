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
cpSync(join(repo, 'node_modules/alpinejs/dist/cdn.min.js'), join(dir, 'lib/alpine.min.js'));
const page = join(dir, 'index.html');
// The elements page holds every element in the add menu, as it adds them today.
const cat = JSON.parse(readFileSync(join(repo, 'packages/run/preview-edit-elements.json'), 'utf8'));
let made = 0;
// Images come with a file when added; the sample one stands in.
const WITH_FILE = { img: '<img src="/assets/images/hero.svg" alt="">', figure: '<figure><img src="/assets/images/hero.svg" alt="" class="w-full"><figcaption>Caption</figcaption></figure>' };
const one = (m) => { if (WITH_FILE[m.key]) return WITH_FILE[m.key]; const id = `el-${m.key.replace(/s$/, '')}-${++made}`; return m.markup.replaceAll('{{id}}', id).replace('{{text}}', () => m.fill || ''); };
const every = cat.groups.map(g => `\n    <!-- ${g} -->\n    <h2>${g}</h2>` + cat.items.filter(m => m.group === g).map(m => `\n    <small class="text-content-subtle">${m.name}</small>\n    ${one(m)}`).join('')).join('\n');
writeFileSync(page, readFileSync(page, 'utf8').replaceAll('https://cdn.jsdelivr.net/npm/mnfst@latest/lib/', '/lib/').replace(' data-tailwind></script>', ' data-tailwind data-module-base="/lib" data-alpine="/lib/alpine.min.js"></script>').replace(/(<!-- elements:start -->)[\s\S]*?(\n\s*<!-- elements:end -->)/, (m, a, b) => a + every + b));
try { execSync('git init -q && git add -A && git -c user.name=playground -c user.email=playground@localhost commit -qm start', { cwd: dir }); } catch { }
console.log(`[playground] ${dir}  (git diff there shows what your edits changed; lib/ is this checkout's build)`);
const child = spawn(process.execPath, [join(repo, 'packages/run/serve.mjs'), dir, '--no-open', '--no-idle-shutdown', '--edit', ...(process.argv.includes('--port') ? ['--strict-port'] : []), ...process.argv.slice(2)], { stdio: 'inherit', env: { MANIFEST_TELEMETRY: '0', ...process.env } });
const stop = () => { child.kill(); rmSync(dir, { recursive: true, force: true }); process.exit(0); };
process.on('SIGINT', stop); process.on('SIGTERM', stop);
child.on('exit', (code) => { rmSync(dir, { recursive: true, force: true }); process.exit(code ?? 0); });
