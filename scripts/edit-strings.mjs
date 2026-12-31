// The edit bar's user-facing English strings, for its translations in packages/run/locales/.
//   node scripts/edit-strings.mjs            → lists every string, one per line
//   node scripts/edit-strings.mjs --missing  → per locale, strings with no translation yet
//   node scripts/edit-strings.mjs --json     → the list as JSON
//   node scripts/edit-strings.mjs --pending  → rewrites tests/fixtures/preview-edit-strings-pending.json: strings awaiting translation, keys no longer shown
//   node scripts/edit-strings.mjs --prune    → drops the keys no longer shown from every locale
import { readFileSync, readdirSync, writeFileSync } from 'node:fs'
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
        if (/^[a-z-]+\(/.test(s) || /^'\{0\}', /.test(s)) return
        if (/^\{\d\}[A-Za-z]+$/.test(s) || ((s.match(/\{\d\}/g) || []).length > 2 && s.replace(/\{\d\}|\W/g, '').length < 8)) return
        if (ENDONYMS.has(s) || /^["']/.test(s)) return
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
        if (/^[A-Z]+(,[A-Z]+)+$/.test(s) || /^return\b/.test(s) || /^[a-z-]+ \.\d+s /.test(s)) return
        out.add(s)
    }
    // A run with moving parts (\u0001) becomes a pattern, "Add {0}…"; choices between fixed strings (\uE000+) are each spelled out.
    const ALT = /[\uE000-\uF8FF]/g
    const spell = (s, table) => {
        const marks = s.match(ALT) || []
        if (marks.length > 3) return [s.replace(ALT, '\u0001')]
        let out = [s]
        for (const m of marks) out = out.flatMap(v => table[m.charCodeAt(0) - 0xE000].map(a => v.replace(m, a)))
        return out
    }
    const asPattern = (s) => { let k = 0; return s.replace(/\u0001+/g, () => '{' + k++ + '}') }
    const wordy = (s) => /[A-Za-z]{3}/.test(s.replace(/\{\d\}/g, ''))
    const plain = (s) => s.replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&hellip;/g, '…')
    // Text between tags, and the readable attributes, inside markup strings.
    const fromMarkup = (s, table = []) => {
        let m; const re = /\b(title|placeholder|aria-label|data-tip|alt)="([^"]*)"/g
        while ((m = re.exec(s))) for (const v of spell(plain(m[2]), table)) { if (!v.includes('\u0001')) add(v); else if (wordy(asPattern(v))) add(asPattern(v)) }
        for (const seg of s.replace(/<[^>]*>/g, '\u0002').split('\u0002')) {
            plain(seg).split(/[\u0001\uE000-\uF8FF]+/).forEach(add)
            for (const v of spell(plain(seg), table)) { if (!v.includes('\u0001')) add(v); else if (v.split(/\u0001+/).some(x => /[A-Za-z]{3}/.test(x))) add(asPattern(v)) }
        }
    }
    // The fixed strings a choice can give: cond ? 'Show' : 'Hide' → both.
    const choices = (n, used) => {
        if (n.type === 'Literal' && typeof n.value === 'string') { used.push(n); return [n.value] }
        if (n.type !== 'ConditionalExpression') return null
        const a = choices(n.consequent, used), b = a && choices(n.alternate, used)
        return b ? a.concat(b) : null
    }
    // A concatenation becomes a pattern: 'Add ' + noun + '…' → "Add {0}…".
    const flatten = (n, parts) => {
        if (n.type === 'BinaryExpression' && n.operator === '+') { flatten(n.left, parts); flatten(n.right, parts) }
        else if (n.type === 'Literal' && typeof n.value === 'string') { parts.push(n.value); parts.used.push(n) }
        else if (n.type === 'TemplateLiteral') n.quasis.forEach((q, i) => { parts.push(q.value.cooked); if (i < n.expressions.length) parts.push(null) })
        else if (n.type === 'ConditionalExpression') { const used = [], c = choices(n, used); if (c) { parts.push({ alts: [...new Set(c)] }); parts.used.push(...used) } else parts.push(null) }
        else parts.push(null)
        return parts
    }
    // Class names and inline styles are never shown.
    const styled = (anc) => anc.some(a => a.type === 'AssignmentExpression' && a.left.type === 'MemberExpression' && (a.left.property.name === 'className' || (a.left.object.type === 'MemberExpression' && a.left.object.property.name === 'style')))
    const scan = (file, only) => {
        const src = readFileSync(RUN + file, 'utf8'), ast = acorn.parse(src, { ecmaVersion: 'latest', sourceType: file.endsWith('.mjs') ? 'module' : 'script' })
        const inBinary = new Set()
        visit(ast, {
            BinaryExpression(n, anc) {
                if (n.operator !== '+') return
                const up = anc[anc.length - 2]; if (up && up.type === 'BinaryExpression' && up.operator === '+') return
                if (only && !only(anc)) return
                if (styled(anc)) return
                const parts = flatten(n, Object.assign([], { used: [] })), table = []
                const joined = parts.map(p => p === null ? '\u0001' : typeof p === 'string' ? p : p.alts.some(a => /[<>]/.test(a)) ? (p.alts.forEach(a => fromMarkup(a)), '<>') : String.fromCharCode(0xE000 + table.push(p.alts) - 1)).join('')
                if (/[<>]/.test(joined)) fromMarkup(joined, table)
                else for (const v of spell(joined, table)) { if (!v.includes('\u0001')) add(v); else if (wordy(asPattern(v))) add(asPattern(v)) }
                parts.used.forEach(l => inBinary.add(l))
            },
            TemplateLiteral(n, anc) {
                const up = anc[anc.length - 2]; if (up && (up.type === 'TaggedTemplateExpression' || (up.type === 'BinaryExpression' && up.operator === '+'))) return
                if (only && !only(anc)) return
                const v = flatten(n, Object.assign([], { used: [] })).map(p => p === null ? '\u0001' : p).join('')
                if (/[<>]/.test(v)) fromMarkup(v); else if (!v.includes('\u0001')) add(v); else if (wordy(asPattern(v))) add(asPattern(v))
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
    // The add menu's groups and element names.
    const cat = JSON.parse(readFileSync(RUN + 'preview-edit-elements.json', 'utf8'))
    cat.groups.forEach(add); cat.items.forEach(m => add(m.name))
    // Server replies the bar shows: reason strings, and the named sentences they reuse.
    const sentence = (a) => a.type === 'VariableDeclarator' && /^[A-Z][A-Z0-9_]+$/.test(a.id.name || '') && a.init && a.init.type === 'Literal' && /^[A-Z].* .*\.$/.test(a.init.value)
    const client = new Set(out)
    const thrown = (a) => a.type === 'NewExpression' && a.callee.name === 'Error' && a.arguments[0] && a.arguments[0].type === 'Literal' && /^[A-Z].* .*\.$/.test(a.arguments[0].value)
    scan('serve.mjs', (anc) => anc.some(a => sentence(a) || thrown(a) || (a.type === 'Property' && a.key && (a.key.name === 'reason' || a.key.name === 'error'))))
    // The Edit module's own results (refused: …, file not found: …) are for developers and stay in English.
    for (const v of out) if (!client.has(v) && !/\.$/.test(v) && /^([a-z]|\{\d\} )/.test(v)) out.delete(v)
    return [...out].sort()
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
    const list = editStrings()
    const files = readdirSync(RUN + 'locales').filter(f => f.endsWith('.json')), known = new Set(list)
    const read = (f) => JSON.parse(readFileSync(RUN + 'locales/' + f, 'utf8'))
    if (process.argv.includes('--pending')) {
        const all = files.map(read), untranslated = list.filter(s => all.some(t => !(s in t))), retired = [...new Set(all.flatMap(t => Object.keys(t).filter(k => !known.has(k))))].sort()
        writeFileSync(fileURLToPath(new URL('../tests/fixtures/preview-edit-strings-pending.json', import.meta.url)), JSON.stringify({ untranslated, retired }, null, 1) + '\n')
        console.log(untranslated.length + ' awaiting translation, ' + retired.length + ' no longer shown')
    } else if (process.argv.includes('--prune')) {
        for (const f of files) { const t = read(f), keep = Object.fromEntries(Object.entries(t).filter(([k]) => known.has(k))); writeFileSync(RUN + 'locales/' + f, JSON.stringify(keep, null, 2) + '\n'); console.log(f + ': ' + (Object.keys(t).length - Object.keys(keep).length) + ' dropped') }
    } else if (process.argv.includes('--missing')) {
        for (const f of readdirSync(RUN + 'locales').filter(f => f.endsWith('.json'))) {
            const t = JSON.parse(readFileSync(RUN + 'locales/' + f, 'utf8')), miss = list.filter(s => !(s in t))
            console.log(f + ': ' + miss.length + ' missing of ' + list.length)
            for (const s of miss) console.log('  ' + s)
        }
    } else if (process.argv.includes('--json')) console.log(JSON.stringify(list, null, 1))
    else console.log(list.join('\n') + '\n\n' + list.length + ' strings')
}
