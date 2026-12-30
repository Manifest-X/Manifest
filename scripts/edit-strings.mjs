// The edit bar's user-facing English strings, for its translations in packages/run/locales/.
//   node scripts/edit-strings.mjs            → lists every string, one per line
//   node scripts/edit-strings.mjs --missing  → per locale, strings with no translation yet
//   node scripts/edit-strings.mjs --json     → the list as JSON
import { readFileSync, readdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import * as acorn from 'acorn'

const RUN = fileURLToPath(new URL('../packages/run/', import.meta.url))
// Visits every node with its ancestors (the node last).
function visit(node, fns, anc = []) {
    if (!node || typeof node.type !== 'string') return
    anc.push(node)
    if (fns[node.type]) fns[node.type](node, anc)
    for (const k in node) {
        if (k === 'loc' || k === 'start' || k === 'end') continue
        const v = node[k]
        if (Array.isArray(v)) v.forEach(c => c && typeof c.type === 'string' && visit(c, fns, anc))
        else if (v && typeof v.type === 'string') visit(v, fns, anc)
    }
    anc.pop()
}

// Language names, each written in its own language, are never translated.
const ENDONYMS = new Set(Object.values(JSON.parse('{' + (readFileSync(RUN + 'preview-edit.js', 'utf8').match(/var LANGS = \{([^}]*)\}/) || [, ''])[1].replace(/(\w+):/g, '"$1":').replace(/'/g, '"') + '}')))

export function editStrings() {
    const out = new Set()
    const add = (s) => {
        s = s.replace(/\s+/g, ' ').trim()
        if (s.length < 2 || !/[A-Za-z]{2}/.test(s)) return
        if (/[\u0000-\u0002]/.test(s)) return
        if (/^[a-z]+\(/.test(s)) return
        if (ENDONYMS.has(s)) return
        if (/^[a-z][\w-]*$/.test(s) && !/^(or|and|of|to|on|off|yes|no|none|more|link|copy|cut|paste|bold|italic|undo|redo|close)$/.test(s)) return
        if (/^[\w.-]+\.(html|css|js|json|svg|png|woff2?)$/i.test(s) || /^(https?:|\/\/|\/__|--|#|\.|@|data-|aria-|x-|:)/.test(s)) return
        if (/[{};=<>`\\]|\$\(|=>|\bfunction\b|\bvar\(/.test(s.replace(/\{\d\}/g, ''))) return
        if (/^(\{\d\}\W*)+$/.test(s) || /^\W*\{\d\}\W*$/.test(s)) return
        if (!/\s/.test(s) && /[\/+]|-\{\d\}|\{\d\}-|^\w+-\w/.test(s)) return
        if (/^\(|^(Arrow|Key|Digit)[A-Z]\w*$|^[0-9]+x?[a-z]*$/.test(s)) return
        if (/^[a-z]+\.[a-z0-9.{}:-]*$/.test(s)) return
        if (/^(span-|flip-|repeating-|hover:|selection:)/.test(s)) return
        if (/^[a-z][a-z0-9-]*:[a-z0-9-]+$/.test(s)) return
        if (/^[a-z]+:(\{0\})?$/.test(s)) return
        if (/^[A-Z_]+$/.test(s) || /^[a-z]+([A-Z][a-z]+)+$/.test(s)) return
        out.add(s)
    }
    // Text between tags, and the readable attributes, inside markup strings.
    const fromMarkup = (s) => {
        let m; const re = /\b(title|placeholder|aria-label|data-tip|alt)="([^"]*)"/g
        while ((m = re.exec(s))) add(m[2].replace(/&amp;/g, '&').replace(/&quot;/g, '"'))
        for (const t of s.replace(/<[^>]*>/g, '\u0000').split('\u0000')) add(t.replace(/&amp;/g, '&').replace(/&hellip;/g, '…'))
    }
    // A concatenation becomes a pattern: 'Add ' + noun + '…' → "Add {0}…".
    const flatten = (n, parts) => {
        if (n.type === 'BinaryExpression' && n.operator === '+') { flatten(n.left, parts); flatten(n.right, parts) }
        else if (n.type === 'Literal' && typeof n.value === 'string') { parts.push(n.value); parts.used.push(n) }
        else if (n.type === 'TemplateLiteral') n.quasis.forEach((q, i) => { parts.push(q.value.cooked); if (i < n.expressions.length) parts.push(null) })
        else parts.push(null)
        return parts
    }
    const pattern = (parts) => {
        let s = '', k = 0, held = false
        for (const p of parts) { if (p === null) { if (!held) s += '{' + k++ + '}'; held = true } else { s += p; held = false } }
        return k ? s : null
    }
    const scan = (file, only) => {
        const src = readFileSync(RUN + file, 'utf8'), ast = acorn.parse(src, { ecmaVersion: 'latest', sourceType: file.endsWith('.mjs') ? 'module' : 'script' })
        const inBinary = new Set()
        visit(ast, {
            BinaryExpression(n, anc) {
                if (n.operator !== '+') return
                const up = anc[anc.length - 2]; if (up && up.type === 'BinaryExpression' && up.operator === '+') return
                if (only && !only(anc)) return
                const parts = flatten(n, Object.assign([], { used: [] })), joined = parts.map(p => p === null ? '\u0001' : p).join('')
                if (/[<>]/.test(joined)) { fromMarkup(parts.map(p => p === null ? '\u0000' : p).join('')); for (const seg of joined.replace(/<[^>]*>/g, '\u0002').split('\u0002')) { const ps = seg.split('\u0001'); if (ps.length > 1 && ps.some(x => /[A-Za-z]{3}/.test(x))) add(ps.map((x, i) => (i ? '{' + (i - 1) + '}' : '') + x).join('')) } }
                else { const p = pattern(parts); if (p && /[A-Za-z]{3}/.test(p.replace(/\{\d\}/g, ''))) add(p) }
                parts.used.forEach(l => inBinary.add(l))
            },
            Literal(n, anc) {
                if (typeof n.value !== 'string' || inBinary.has(n)) return
                if (only && !only(anc)) return
                const parent = anc[anc.length - 2]
                if (parent && parent.type === 'Property' && parent.key === n) return
                if (parent && parent.type === 'CallExpression' && parent.callee.type === 'MemberExpression' && /^(querySelector(All)?|closest|getAttribute|setAttribute|removeAttribute|hasAttribute|addEventListener|matches|createElement|getPropertyValue|setProperty|indexOf|test|replace|split|startsWith|endsWith|includes)$/.test(parent.callee.property.name)) return
                if (/[<>]/.test(n.value)) fromMarkup(n.value); else add(n.value)
            },
        })
    }
    scan('preview-edit.js')
    // Server replies the bar shows: reason strings.
    scan('serve.mjs', (anc) => anc.some(a => a.type === 'Property' && a.key && (a.key.name === 'reason' || a.key.name === 'error')))
    return [...out].sort()
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
    const list = editStrings()
    if (process.argv.includes('--missing')) {
        for (const f of readdirSync(RUN + 'locales').filter(f => f.endsWith('.json'))) {
            const t = JSON.parse(readFileSync(RUN + 'locales/' + f, 'utf8')), miss = list.filter(s => !(s in t))
            console.log(f + ': ' + miss.length + ' missing of ' + list.length)
            for (const s of miss) console.log('  ' + s)
        }
    } else if (process.argv.includes('--json')) console.log(JSON.stringify(list, null, 1))
    else console.log(list.join('\n') + '\n\n' + list.length + ' strings')
}
