// Build guards: stale installs and empty engine gate lists fail the build before anything ships
import fs from 'fs';
import { createRequire } from 'module';

const FIX = 'run `npm ci` in the repo root, then build again';

export function installedVersion(name, from) {
    try {
        const require = createRequire(from);
        return JSON.parse(fs.readFileSync(require.resolve(`${name}/package.json`), 'utf8')).version;
    } catch {
        return null;
    }
}

export function assertTailwindInstall({ from, pinned, engine }) {
    const installed = installedVersion('tailwindcss', from);
    if (!pinned) throw new Error(`tailwindcss is not pinned in package.json dependencies; pin it to the bundled engine ${engine}`);
    if (!installed) throw new Error(`tailwindcss is not installed (package.json pins ${pinned}): ${FIX}`);
    if (installed !== pinned) throw new Error(`installed tailwindcss ${installed} != ${pinned} pinned in package.json: ${FIX}`);
    if (engine && pinned !== engine) throw new Error(`package.json pins tailwindcss ${pinned} but the bundled engine is ${engine}: align the pin with TAILWIND_V4_FILE`);
    return installed;
}

export function assertGateLists(lists) {
    const empty = Object.entries(lists).filter(([, list]) => !Array.isArray(list) || list.length === 0).map(([name]) => name);
    if (empty.length) throw new Error(`engine gate lists came out empty (${empty.join(', ')}); the installed tailwindcss is likely stale or broken: ${FIX}`);
}
