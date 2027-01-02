// Appwrite's redirect: the url's query read with PHP parse_str, its own params set over it, then http_build_query
function phpName(raw) {
    const name = raw.replace(/^ +/, '').split('\0')[0]
    const open = name.indexOf('[')
    const isArray = open > 0 && name.indexOf(']', open) > 0
    const base = (isArray ? name.slice(0, open) : name).replace(/[ .[]/g, '_')
    return { base, rest: isArray ? name.slice(open) : '' }
}

export function phpReturn(href, params) {
    const url = new URL(href)
    const vars = new Map()
    for (const [raw, value] of [...url.searchParams].slice(0, 1000)) { // max_input_vars
        const { base, rest } = phpName(raw)
        if (!base) continue
        if (!rest) { vars.set(base, value); continue }
        // One array level is enough here: the name never comes back as a plain one
        const items = vars.get(base) instanceof Map ? vars.get(base) : new Map()
        const key = rest.slice(1, rest.indexOf(']'))
        items.set(key || String(items.size), value)
        vars.set(base, items)
    }
    for (const name in params) vars.set(name, params[name])
    const query = new URLSearchParams()
    for (const [name, value] of vars) {
        if (value instanceof Map) value.forEach((v, key) => query.append(`${name}[${key}]`, v))
        else query.append(name, value)
    }
    url.search = query.toString()
    return url.href
}
