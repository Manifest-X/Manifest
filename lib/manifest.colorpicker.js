/* Manifest Color Picker — x-colorpicker directive + $colorpicker magic */

function initializeColorpickerPlugin() {

    // ---- Shared global: ManifestUI (universal `_ui` resolver) ----
    // Guarded so the picker can localize its default-menu chrome whether or not
    // the date picker / charts (which also define it) are loaded; byte-identical
    // across those copies. Any loaded source may carry a top-level `_ui` object
    // namespaced per element; resolve() deep-merges `_ui[component]` onto fallbacks.
    if (!window.ManifestUI) {
        window.ManifestUI = {
            // Names of loaded data sources (current locale); never force-loads others.
            // One cached evaluator per expression: each Alpine.evaluate would register a cleanup on <body>, never run
            _eval(expr) {
                const A = window.Alpine;
                // Magics registered after an evaluator was built stay invisible to it, so a registration drops the cache
                if (!A.magic.__manifestMagicCounted) {
                    const magic = A.magic;
                    A.magic = function () { window.__manifestMagicVersion = (window.__manifestMagicVersion || 0) + 1; return magic.apply(this, arguments); };
                    A.magic.__manifestMagicCounted = true;
                }
                const version = window.__manifestMagicVersion || 0;
                if (!this._evals || this._evalsVersion !== version) { this._evals = new Map(); this._evalsVersion = version; }
                let fn = this._evals.get(expr);
                if (!fn) this._evals.set(expr, fn = A.evaluateLater(document.body, expr));
                let out;
                fn(v => { out = v; });
                return out;
            },
            _loadedSourceNames() {
                try {
                    const store = window.ManifestDataStore && window.ManifestDataStore.rawDataStore;
                    if (store && typeof store.keys === 'function') return [...store.keys()];
                } catch (_) { }
                return [];
            },
            // Deep-merge every loaded source's `_ui[component]` onto `fallbacks`.
            // Read inside the caller's Alpine effect so $x/$locale stay reactive.
            resolve(component, fallbacks) {
                const merged = JSON.parse(JSON.stringify(fallbacks || {}));
                try {
                    if (!window.Alpine || typeof Alpine.evaluateLater !== 'function') return merged;
                    try { this._eval('typeof $locale !== "undefined" && $locale.current'); } catch (_) { } // dep → re-resolve on locale switch
                    for (const name of this._loadedSourceNames()) {
                        let ui;
                        try { ui = this._eval(`$x['${name}'] && $x['${name}']._ui && $x['${name}']._ui['${component}']`); } catch (_) { ui = null; }
                        if (ui && typeof ui === 'object' && !Array.isArray(ui)) this._deepOverlay(merged, ui);
                    }
                } catch (_) { }
                return merged;
            },
            _deepOverlay(target, src) {
                for (const k of Object.keys(src)) {
                    if (k.startsWith('$') || k === 'contentType' || k === 'valueOf' || k === 'toString') continue;
                    const v = src[k];
                    if (typeof v === 'function') continue;
                    if (v && typeof v === 'object' && !Array.isArray(v)) { if (!target[k] || typeof target[k] !== 'object') target[k] = {}; this._deepOverlay(target[k], v); }
                    else if (v !== undefined && v !== null && v !== '') target[k] = v;
                }
            }
        };
    }

    // ---- Parse any CSS color string via the browser ----

    const parseCtx = document.createElement('canvas').getContext('2d', { willReadFrequently: true });

    function parseCssColor(str) {
        if (!str || typeof str !== 'string') return null;
        str = str.trim();
        if (!str) return null;
        const hex8 = str.match(/^#([0-9a-f]{8})$/i);
        if (hex8) {
            const n = parseInt(hex8[1], 16);
            return { r: (n >> 24) & 255, g: (n >> 16) & 255, b: (n >> 8) & 255, a: (n & 255) / 255 };
        }
        const hex4 = str.match(/^#([0-9a-f]{4})$/i);
        if (hex4) {
            const c = hex4[1];
            return { r: parseInt(c[0]+c[0],16), g: parseInt(c[1]+c[1],16), b: parseInt(c[2]+c[2],16), a: parseInt(c[3]+c[3],16)/255 };
        }
        parseCtx.clearRect(0, 0, 1, 1);
        // An unparseable string leaves fillStyle as it was; compare with the sentinel as read back
        // (browsers serialize it their own way, e.g. rgba(0, 0, 0, 0)).
        parseCtx.fillStyle = '#00000000';
        const s1 = parseCtx.fillStyle;
        parseCtx.fillStyle = str;
        if (parseCtx.fillStyle === s1 && str !== '#00000000' && str !== 'transparent') {
            parseCtx.fillStyle = '#01010101';
            const s2 = parseCtx.fillStyle;
            parseCtx.fillStyle = str;
            if (parseCtx.fillStyle === s2) return null;
        }
        parseCtx.fillRect(0, 0, 1, 1);
        const d = parseCtx.getImageData(0, 0, 1, 1).data;
        return { r: d[0], g: d[1], b: d[2], a: +(d[3] / 255).toFixed(3) };
    }

    // ---- Color conversions ----

    function rgbToHex(r, g, b) { return '#' + [r,g,b].map(v => Math.round(v).toString(16).padStart(2,'0')).join(''); }
    function rgbToHex8(r, g, b, a) { return '#' + [r,g,b,Math.round(a*255)].map(v => Math.round(v).toString(16).padStart(2,'0')).join(''); }

    function rgbToHsv(r, g, b) {
        r/=255; g/=255; b/=255;
        const max=Math.max(r,g,b), min=Math.min(r,g,b), d=max-min;
        let h=0, s=max===0?0:d/max, v=max;
        if(d!==0){ if(max===r)h=((g-b)/d+(g<b?6:0))/6; else if(max===g)h=((b-r)/d+2)/6; else h=((r-g)/d+4)/6; }
        return {h:h*360, s:s*100, v:v*100};
    }

    function hsvToRgb(h, s, v) {
        h/=360; s/=100; v/=100;
        let r,g,b; const i=Math.floor(h*6), f=h*6-i, p=v*(1-s), q=v*(1-f*s), t=v*(1-(1-f)*s);
        switch(i%6){ case 0:r=v;g=t;b=p;break; case 1:r=q;g=v;b=p;break; case 2:r=p;g=v;b=t;break; case 3:r=p;g=q;b=v;break; case 4:r=t;g=p;b=v;break; case 5:r=v;g=p;b=q;break; }
        return {r:Math.round(r*255), g:Math.round(g*255), b:Math.round(b*255)};
    }

    function rgbToHsl(r, g, b) {
        r/=255; g/=255; b/=255;
        const max=Math.max(r,g,b), min=Math.min(r,g,b), l=(max+min)/2;
        let h=0, s=0;
        if(max!==min){ const d=max-min; s=l>0.5?d/(2-max-min):d/(max+min); if(max===r)h=((g-b)/d+(g<b?6:0))/6; else if(max===g)h=((b-r)/d+2)/6; else h=((r-g)/d+4)/6; }
        return {h:Math.round(h*360), s:Math.round(s*100), l:Math.round(l*100)};
    }

    function srgbToLinear(c){ return c<=0.04045?c/12.92:Math.pow((c+0.055)/1.055,2.4); }

    function rgbToOklch(r, g, b) {
        const lr=srgbToLinear(r/255), lg=srgbToLinear(g/255), lb=srgbToLinear(b/255);
        const l_=0.4122214708*lr+0.5363325363*lg+0.0514459929*lb, m_=0.2119034982*lr+0.6806995451*lg+0.1073969566*lb, s_=0.0883024619*lr+0.2817188376*lg+0.6299787005*lb;
        const l1=Math.cbrt(l_), m1=Math.cbrt(m_), s1=Math.cbrt(s_);
        const L=0.2104542553*l1+0.7936177850*m1-0.0040720468*s1, a=1.9779984951*l1-2.4285922050*m1+0.4505937099*s1, bk=0.0259040371*l1+0.7827717662*m1-0.8086757660*s1;
        let H=Math.atan2(bk,a)*180/Math.PI; if(H<0)H+=360;
        return {l:+(L*100).toFixed(2), c:+Math.sqrt(a*a+bk*bk).toFixed(4), h:+H.toFixed(1)};
    }

    const FORMATS = ['hex', 'rgb', 'hsl', 'oklch'];

    function roundA(a) { const v=Math.round(a*100); return v===100?'1':(v/100).toString(); }

    // Canonical dedupe key for a color/gradient — 8-digit hex for colors, the CSS
    // string for gradients. Tags library swatches with data-cp-key for active-toggle.
    function _swatchKeyOf(value) {
        if (typeof value !== 'string') return null;
        const v = value.trim();
        if (!v) return null;
        if (v.includes('gradient(')) return v;
        const c = parseCssColor(v);
        if (!c) return null;
        return rgbToHex8(c.r, c.g, c.b, c.a);
    }

    function formatColor(r, g, b, a, mode) {
        const hasA = a < 1;
        switch (mode) {
            case 'hex': return hasA ? rgbToHex8(r,g,b,a) : rgbToHex(r,g,b);
            case 'rgb': return `rgb(${r} ${g} ${b}${hasA?' / '+roundA(a):''})`;
            case 'hsl': { const c=rgbToHsl(r,g,b); return `hsl(${c.h} ${c.s}% ${c.l}%${hasA?' / '+roundA(a):''})`; }
            case 'oklch': { const c=rgbToOklch(r,g,b); return `oklch(${c.l}% ${c.c} ${c.h}${hasA?' / '+roundA(a):''})`; }
            default: return rgbToHex(r,g,b);
        }
    }

    function detectFormat(str) {
        str = (str || '').trim().toLowerCase();
        if (str.startsWith('#')) return 'hex';
        if (str.startsWith('rgb')) return 'rgb';
        if (str.startsWith('hsl')) return 'hsl';
        if (str.startsWith('oklch')) return 'oklch';
        return null;
    }

    function colorToRgba(col) {
        const {r,g,b} = hsvToRgb(col.h, col.s, col.v);
        return col.a < 1 ? `rgba(${r},${g},${b},${col.a})` : rgbToHex(r,g,b);
    }

    // ---- Canvas (SV plane) ----

    function drawSvCanvas(canvas, hue) {
        // Cached context; no willReadFrequently (write-only → GPU compositing).
        const ctx = canvas._cpCtx || (canvas._cpCtx = canvas.getContext('2d'));
        const w = canvas.width, h = canvas.height;
        const hr = hsvToRgb(hue, 100, 100);
        const hG = ctx.createLinearGradient(0,0,w,0);
        hG.addColorStop(0,'#fff'); hG.addColorStop(1,`rgb(${hr.r},${hr.g},${hr.b})`);
        ctx.fillStyle = hG; ctx.fillRect(0,0,w,h);
        const vG = ctx.createLinearGradient(0,0,0,h);
        vG.addColorStop(0,'rgba(0,0,0,0)'); vG.addColorStop(1,'#000');
        ctx.fillStyle = vG; ctx.fillRect(0,0,w,h);
    }

    // ---- Gradient string builders ----

    const GRADIENT_TYPES = ['linear', 'radial', 'conic'];

    function buildLayerString(layer) {
        const stops = layer.stops.slice().sort((a,b) => a.position - b.position)
            .map(s => `${colorToRgba(s.color)} ${s.position}%`).join(', ');
        switch (layer.type) {
            case 'linear': return `linear-gradient(${layer.angle}deg, ${stops})`;
            case 'radial': return `radial-gradient(circle at ${layer.position.x}% ${layer.position.y}%, ${stops})`;
            case 'conic':  return `conic-gradient(from ${layer.angle}deg at ${layer.position.x}% ${layer.position.y}%, ${stops})`;
            default: return `linear-gradient(${layer.angle}deg, ${stops})`;
        }
    }

    function buildFullGradientString(layers) {
        return layers.map(buildLayerString).join(', ');
    }

    // ---- Gradient parsing (reverse of the builders) ----
    // Parses a CSS gradient string back into layers/stops. Tolerant of whatever
    // the browser serializes from inline styles (rgb()/rgba() instead of hex).

    // Split a string on top-level commas (commas not inside parentheses).
    function _splitTopLevelCommas(str) {
        const out = [];
        let depth = 0, start = 0;
        for (let i = 0; i < str.length; i++) {
            const c = str[i];
            if (c === '(') depth++;
            else if (c === ')') depth--;
            else if (c === ',' && depth === 0) { out.push(str.slice(start, i).trim()); start = i + 1; }
        }
        if (start < str.length) out.push(str.slice(start).trim());
        return out;
    }

    // Split on top-level whitespace (spaces not inside parentheses).
    function _splitTopLevelSpaces(str) {
        const out = [];
        let depth = 0, cur = '';
        for (const c of str) {
            if (c === '(') depth++;
            else if (c === ')') depth--;
            if (/\s/.test(c) && depth === 0) { if (cur) out.push(cur); cur = ''; }
            else cur += c;
        }
        if (cur) out.push(cur);
        return out;
    }

    // Split into individual gradient calls; repeating-* reads as its plain form.
    function _splitGradientLayers(str) {
        const segments = _splitTopLevelCommas(str);
        return segments.filter(s => /^(repeating-)?(linear|radial|conic)-gradient\s*\(/i.test(s));
    }

    const _SIDES = { top: 0, right: 90, bottom: 180, left: 270 };
    // "to right" → 90, "to top left" → 315 (corners as 45° steps)
    function _directionAngle(str) {
        const m = str.trim().toLowerCase().match(/^to\s+(top|bottom|left|right)(?:\s+(top|bottom|left|right))?$/);
        if (!m) return null;
        if (!m[2]) return _SIDES[m[1]];
        const v = /top|bottom/.test(m[1]) ? m[1] : m[2], h = v === m[1] ? m[2] : m[1];
        if (!/top|bottom/.test(v) || !/left|right/.test(h)) return null;
        return v === 'top' ? (h === 'right' ? 45 : 315) : (h === 'right' ? 135 : 225);
    }

    function _angleDeg(str) {
        const m = String(str).trim().match(/^(-?[\d.]+)(deg|turn|rad|grad)$/i);
        if (!m) return null;
        const n = parseFloat(m[1]), u = m[2].toLowerCase();
        const d = u === 'turn' ? n * 360 : u === 'rad' ? n * 180 / Math.PI : u === 'grad' ? n * 0.9 : n;
        return Math.round(d * 100) / 100;
    }

    const _POS_KEYS = { left: 0, top: 0, center: 50, right: 100, bottom: 100 };
    // "at X% Y%" or keywords ("at top left") → { x, y }
    function _atPosition(str) {
        const m = str.match(/\bat\s+(.+)$/i);
        if (!m) return null;
        const t = m[1].trim().toLowerCase().split(/\s+/);
        let x = 50, y = 50;
        const num = v => /^-?[\d.]+%$/.test(v) ? parseFloat(v) : null;
        if (t.length === 1) {
            if (t[0] === 'top' || t[0] === 'bottom') y = _POS_KEYS[t[0]];
            else if (_POS_KEYS[t[0]] != null) x = _POS_KEYS[t[0]];
            else if (num(t[0]) != null) x = num(t[0]);
            return { x, y };
        }
        const a = t[0], b = t[1];
        if (a === 'top' || a === 'bottom' || b === 'left' || b === 'right') { y = _POS_KEYS[a] ?? num(a) ?? 50; x = _POS_KEYS[b] ?? num(b) ?? 50; }
        else { x = _POS_KEYS[a] ?? num(a) ?? 50; y = _POS_KEYS[b] ?? num(b) ?? 50; }
        return { x, y };
    }

    function _parseGradientLayer(layerStr) {
        const m = layerStr.match(/^(?:repeating-)?(linear|radial|conic)-gradient\s*\(([\s\S]*)\)\s*$/i);
        if (!m) return null;
        const type = m[1].toLowerCase();
        const parts = _splitTopLevelCommas(m[2]);

        let angle = type === 'conic' ? 0 : 90, x = 50, y = 50;
        let stopsStart = 0;
        // Interpolation ("in oklch") is dropped; the picker mixes in its own space.
        const first = (parts[0] || '').replace(/\bin\s+[a-z-]+(\s+(shorter|longer|increasing|decreasing)\s+hue)?/i, '').trim();
        const headOnly = first === '' && parts.length > 1;

        if (type === 'linear') {
            const a = _angleDeg(first), d = _directionAngle(first);
            if (a != null) { angle = a; stopsStart = 1; }
            else if (d != null) { angle = d; stopsStart = 1; }
            else if (headOnly) { angle = 180; stopsStart = 1; }
            else if (!/^to\s/i.test(first) && parts.length) { angle = 180; }
        } else if (type === 'radial') {
            const pos = _atPosition(first);
            if (pos) { x = pos.x; y = pos.y; stopsStart = 1; }
            else if (headOnly || /^(circle|ellipse|closest|farthest)/i.test(first) || /^[\d.]+(px|em|rem|%)(\s|$)/i.test(first)) stopsStart = 1;
        } else if (type === 'conic') {
            const am = first.match(/^from\s+(\S+)/i);
            const pos = _atPosition(first);
            if (am && _angleDeg(am[1]) != null) angle = _angleDeg(am[1]);
            if (pos) { x = pos.x; y = pos.y; }
            if (am || pos || headOnly) stopsStart = 1;
        }

        // `part` is the stop's index among the layer's comma parts, so callers can find its source text.
        const stops = [];
        for (let i = stopsStart; i < parts.length; i++) {
            const parsed = _parseGradientStop(parts[i]);
            if (parsed) for (const st of parsed) { st.part = i; stops.push(st); }
        }
        if (stops.length === 0) return null;
        _fillStopPositions(stops);
        return { type, angle, position: { x, y }, stops };
    }

    // Missing positions spread evenly, as CSS does: first 0%, last 100%,
    // gaps shared between neighbours; a position before an earlier one moves up to it.
    function _fillStopPositions(stops) {
        if (stops[0].position == null) stops[0].position = 0;
        if (stops.length > 1 && stops[stops.length - 1].position == null) stops[stops.length - 1].position = 100;
        let max = -Infinity;
        for (const s of stops) if (s.position != null) { if (s.position < max) s.position = max; max = s.position; }
        for (let i = 0; i < stops.length; i++) {
            if (stops[i].position != null) continue;
            let j = i;
            while (stops[j].position == null) j++;
            const a = stops[i - 1].position, b = stops[j].position, n = j - i + 1;
            for (let k = i; k < j; k++) stops[k].position = a + (b - a) * (k - i + 1) / n;
            i = j;
        }
        for (const s of stops) s.position = Math.round(s.position * 100) / 100;
    }

    // A colour the browser can compute in the page, such as var() or color-mix().
    function _resolveColor(str) {
        if (typeof document === 'undefined' || !document.body) return null;
        const host = document.createElement('span'), probe = document.createElement('span');
        host.style.cssText = 'position:absolute;visibility:hidden;pointer-events:none;color:rgb(1, 2, 3)';
        host.appendChild(probe);
        document.body.appendChild(host);
        try {
            probe.style.color = str;
            if (!probe.style.color) return null;
            const c = getComputedStyle(probe).color;
            // An unresolved var() falls back to the inherited colour
            if (!c || c === getComputedStyle(host).color) return null;
            return parseCssColor(c);
        } finally { host.remove(); }
    }

    // "<color> [<position> [<position>]]" → 1 or 2 stops (positions may be null);
    // a lone position is a colour hint and reads as nothing. `source` keeps the colour text.
    function _parseGradientStop(s) {
        const tokens = _splitTopLevelSpaces(s.trim());
        const isPos = t => /^-?[\d.]+([a-z]+|%)?$/i.test(t) || /^calc\(/i.test(t);
        const pos = [];
        while (tokens.length > 1 && pos.length < 2 && isPos(tokens[tokens.length - 1])) pos.unshift(tokens.pop());
        if (tokens.length === 1 && isPos(tokens[0]) && !pos.length) return null;
        const colour = tokens.join(' ');
        if (!colour) return null;
        const rgb = parseCssColor(colour) || _resolveColor(colour);
        if (!rgb) return null;
        const hsv = rgbToHsv(rgb.r, rgb.g, rgb.b);
        const pct = t => /^-?[\d.]+%$/.test(t) ? parseFloat(t) : /^-?0*\.?0+$/.test(t) ? 0 : null;
        const make = p => ({ color: { h: hsv.h, s: hsv.s, v: hsv.v, a: rgb.a }, position: p, format: 'hex', source: colour });
        return pos.length ? pos.map(t => make(pct(t))) : [make(null)];
    }

    function parseGradientString(str) {
        if (typeof str !== 'string') return null;
        const trimmed = str.trim();
        if (!/gradient\s*\(/i.test(trimmed)) return null;
        const layerStrs = _splitGradientLayers(trimmed);
        if (layerStrs.length === 0) return null;
        const layers = layerStrs.map(_parseGradientLayer).filter(Boolean);
        return layers.length ? layers : null;
    }

    // ---- Layer / stop factories ----

    function makeDefaultStop(hue, position) {
        return { color: { h: hue, s: 100, v: 100, a: 1 }, position, format: 'hex' };
    }

    function makeDefaultLayer() {
        return {
            type: 'linear', angle: 90, position: { x: 50, y: 50 },
            stops: [ makeDefaultStop(0, 0), makeDefaultStop(240, 100) ]
        };
    }

    // ---- Built-in preset palettes ----

    // Tailwind v4 default theme (exact OKLCH values from tailwindcss/theme.css)
    // Ref: tailwindlabs/tailwindcss — packages/tailwindcss/theme.css
    const TAILWIND_HUES = ['red','orange','amber','yellow','lime','green','emerald','teal','cyan','sky','blue','indigo','violet','purple','fuchsia','pink','rose','slate','gray','zinc','neutral','stone','mauve','olive','mist','taupe'];
    const TAILWIND_SHADES = ['50','100','200','300','400','500','600','700','800','900','950'];
    const TAILWIND_COLORS = {
        red:      ['oklch(97.1% 0.013 17.38)','oklch(93.6% 0.032 17.717)','oklch(88.5% 0.062 18.334)','oklch(80.8% 0.114 19.571)','oklch(70.4% 0.191 22.216)','oklch(63.7% 0.237 25.331)','oklch(57.7% 0.245 27.325)','oklch(50.5% 0.213 27.518)','oklch(44.4% 0.177 26.899)','oklch(39.6% 0.141 25.723)','oklch(25.8% 0.092 26.042)'],
        orange:   ['oklch(98% 0.016 73.684)','oklch(95.4% 0.038 75.164)','oklch(90.1% 0.076 70.697)','oklch(83.7% 0.128 66.29)','oklch(75% 0.183 55.934)','oklch(70.5% 0.213 47.604)','oklch(64.6% 0.222 41.116)','oklch(55.3% 0.195 38.402)','oklch(47% 0.157 37.304)','oklch(40.8% 0.123 38.172)','oklch(26.6% 0.079 36.259)'],
        amber:    ['oklch(98.7% 0.022 95.277)','oklch(96.2% 0.059 95.617)','oklch(92.4% 0.12 95.746)','oklch(87.9% 0.169 91.605)','oklch(82.8% 0.189 84.429)','oklch(76.9% 0.188 70.08)','oklch(66.6% 0.179 58.318)','oklch(55.5% 0.163 48.998)','oklch(47.3% 0.137 46.201)','oklch(41.4% 0.112 45.904)','oklch(27.9% 0.077 45.635)'],
        yellow:   ['oklch(98.7% 0.026 102.212)','oklch(97.3% 0.071 103.193)','oklch(94.5% 0.129 101.54)','oklch(90.5% 0.182 98.111)','oklch(85.2% 0.199 91.936)','oklch(79.5% 0.184 86.047)','oklch(68.1% 0.162 75.834)','oklch(55.4% 0.135 66.442)','oklch(47.6% 0.114 61.907)','oklch(42.1% 0.095 57.708)','oklch(28.6% 0.066 53.813)'],
        lime:     ['oklch(98.6% 0.031 120.757)','oklch(96.7% 0.067 122.328)','oklch(93.8% 0.127 124.321)','oklch(89.7% 0.196 126.665)','oklch(84.1% 0.238 128.85)','oklch(76.8% 0.233 130.85)','oklch(64.8% 0.2 131.684)','oklch(53.2% 0.157 131.589)','oklch(45.3% 0.124 130.933)','oklch(40.5% 0.101 131.063)','oklch(27.4% 0.072 132.109)'],
        green:    ['oklch(98.2% 0.018 155.826)','oklch(96.2% 0.044 156.743)','oklch(92.5% 0.084 155.995)','oklch(87.1% 0.15 154.449)','oklch(79.2% 0.209 151.711)','oklch(72.3% 0.219 149.579)','oklch(62.7% 0.194 149.214)','oklch(52.7% 0.154 150.069)','oklch(44.8% 0.119 151.328)','oklch(39.3% 0.095 152.535)','oklch(26.6% 0.065 152.934)'],
        emerald:  ['oklch(97.9% 0.021 166.113)','oklch(95% 0.052 163.051)','oklch(90.5% 0.093 164.15)','oklch(84.5% 0.143 164.978)','oklch(76.5% 0.177 163.223)','oklch(69.6% 0.17 162.48)','oklch(59.6% 0.145 163.225)','oklch(50.8% 0.118 165.612)','oklch(43.2% 0.095 166.913)','oklch(37.8% 0.077 168.94)','oklch(26.2% 0.051 172.552)'],
        teal:     ['oklch(98.4% 0.014 180.72)','oklch(95.3% 0.051 180.801)','oklch(91% 0.096 180.426)','oklch(85.5% 0.138 181.071)','oklch(77.7% 0.152 181.912)','oklch(70.4% 0.14 182.503)','oklch(60% 0.118 184.704)','oklch(51.1% 0.096 186.391)','oklch(43.7% 0.078 188.216)','oklch(38.6% 0.063 188.416)','oklch(27.7% 0.046 192.524)'],
        cyan:     ['oklch(98.4% 0.019 200.873)','oklch(95.6% 0.045 203.388)','oklch(91.7% 0.08 205.041)','oklch(86.5% 0.127 207.078)','oklch(78.9% 0.154 211.53)','oklch(71.5% 0.143 215.221)','oklch(60.9% 0.126 221.723)','oklch(52% 0.105 223.128)','oklch(45% 0.085 224.283)','oklch(39.8% 0.07 227.392)','oklch(30.2% 0.056 229.695)'],
        sky:      ['oklch(97.7% 0.013 236.62)','oklch(95.1% 0.026 236.824)','oklch(90.1% 0.058 230.902)','oklch(82.8% 0.111 230.318)','oklch(74.6% 0.16 232.661)','oklch(68.5% 0.169 237.323)','oklch(58.8% 0.158 241.966)','oklch(50% 0.134 242.749)','oklch(44.3% 0.11 240.79)','oklch(39.1% 0.09 240.876)','oklch(29.3% 0.066 243.157)'],
        blue:     ['oklch(97% 0.014 254.604)','oklch(93.2% 0.032 255.585)','oklch(88.2% 0.059 254.128)','oklch(80.9% 0.105 251.813)','oklch(70.7% 0.165 254.624)','oklch(62.3% 0.214 259.815)','oklch(54.6% 0.245 262.881)','oklch(48.8% 0.243 264.376)','oklch(42.4% 0.199 265.638)','oklch(37.9% 0.146 265.522)','oklch(28.2% 0.091 267.935)'],
        indigo:   ['oklch(96.2% 0.018 272.314)','oklch(93% 0.034 272.788)','oklch(87% 0.065 274.039)','oklch(78.5% 0.115 274.713)','oklch(67.3% 0.182 276.935)','oklch(58.5% 0.233 277.117)','oklch(51.1% 0.262 276.966)','oklch(45.7% 0.24 277.023)','oklch(39.8% 0.195 277.366)','oklch(35.9% 0.144 278.697)','oklch(25.7% 0.09 281.288)'],
        violet:   ['oklch(96.9% 0.016 293.756)','oklch(94.3% 0.029 294.588)','oklch(89.4% 0.057 293.283)','oklch(81.1% 0.111 293.571)','oklch(70.2% 0.183 293.541)','oklch(60.6% 0.25 292.717)','oklch(54.1% 0.281 293.009)','oklch(49.1% 0.27 292.581)','oklch(43.2% 0.232 292.759)','oklch(38% 0.189 293.745)','oklch(28.3% 0.141 291.089)'],
        purple:   ['oklch(97.7% 0.014 308.299)','oklch(94.6% 0.033 307.174)','oklch(90.2% 0.063 306.703)','oklch(82.7% 0.119 306.383)','oklch(71.4% 0.203 305.504)','oklch(62.7% 0.265 303.9)','oklch(55.8% 0.288 302.321)','oklch(49.6% 0.265 301.924)','oklch(43.8% 0.218 303.724)','oklch(38.1% 0.176 304.987)','oklch(29.1% 0.149 302.717)'],
        fuchsia:  ['oklch(97.7% 0.017 320.058)','oklch(95.2% 0.037 318.852)','oklch(90.3% 0.076 319.62)','oklch(83.3% 0.145 321.434)','oklch(74% 0.238 322.16)','oklch(66.7% 0.295 322.15)','oklch(59.1% 0.293 322.896)','oklch(51.8% 0.253 323.949)','oklch(45.2% 0.211 324.591)','oklch(40.1% 0.17 325.612)','oklch(29.3% 0.136 325.661)'],
        pink:     ['oklch(97.1% 0.014 343.198)','oklch(94.8% 0.028 342.258)','oklch(89.9% 0.061 343.231)','oklch(82.3% 0.12 346.018)','oklch(71.8% 0.202 349.761)','oklch(65.6% 0.241 354.308)','oklch(59.2% 0.249 0.584)','oklch(52.5% 0.223 3.958)','oklch(45.9% 0.187 3.815)','oklch(40.8% 0.153 2.432)','oklch(28.4% 0.109 3.907)'],
        rose:     ['oklch(96.9% 0.015 12.422)','oklch(94.1% 0.03 12.58)','oklch(89.2% 0.058 10.001)','oklch(81% 0.117 11.638)','oklch(71.2% 0.194 13.428)','oklch(64.5% 0.246 16.439)','oklch(58.6% 0.253 17.585)','oklch(51.4% 0.222 16.935)','oklch(45.5% 0.188 13.697)','oklch(41% 0.159 10.272)','oklch(27.1% 0.105 12.094)'],
        slate:    ['oklch(98.4% 0.003 247.858)','oklch(96.8% 0.007 247.896)','oklch(92.9% 0.013 255.508)','oklch(86.9% 0.022 252.894)','oklch(70.4% 0.04 256.788)','oklch(55.4% 0.046 257.417)','oklch(44.6% 0.043 257.281)','oklch(37.2% 0.044 257.287)','oklch(27.9% 0.041 260.031)','oklch(20.8% 0.042 265.755)','oklch(12.9% 0.042 264.695)'],
        gray:     ['oklch(98.5% 0.002 247.839)','oklch(96.7% 0.003 264.542)','oklch(92.8% 0.006 264.531)','oklch(87.2% 0.01 258.338)','oklch(70.7% 0.022 261.325)','oklch(55.1% 0.027 264.364)','oklch(44.6% 0.03 256.802)','oklch(37.3% 0.034 259.733)','oklch(27.8% 0.033 256.848)','oklch(21% 0.034 264.665)','oklch(13% 0.028 261.692)'],
        zinc:     ['oklch(98.5% 0 0)','oklch(96.7% 0.001 286.375)','oklch(92% 0.004 286.32)','oklch(87.1% 0.006 286.286)','oklch(70.5% 0.015 286.067)','oklch(55.2% 0.016 285.938)','oklch(44.2% 0.017 285.786)','oklch(37% 0.013 285.805)','oklch(27.4% 0.006 286.033)','oklch(21% 0.006 285.885)','oklch(14.1% 0.005 285.823)'],
        neutral:  ['oklch(98.5% 0 0)','oklch(97% 0 0)','oklch(92.2% 0 0)','oklch(87% 0 0)','oklch(70.8% 0 0)','oklch(55.6% 0 0)','oklch(43.9% 0 0)','oklch(37.1% 0 0)','oklch(26.9% 0 0)','oklch(20.5% 0 0)','oklch(14.5% 0 0)'],
        stone:    ['oklch(98.5% 0.001 106.423)','oklch(97% 0.001 106.424)','oklch(92.3% 0.003 48.717)','oklch(86.9% 0.005 56.366)','oklch(70.9% 0.01 56.259)','oklch(55.3% 0.013 58.071)','oklch(44.4% 0.011 73.639)','oklch(37.4% 0.01 67.558)','oklch(26.8% 0.007 34.298)','oklch(21.6% 0.006 56.043)','oklch(14.7% 0.004 49.25)'],
        mauve:    ['oklch(98.5% 0 0)','oklch(96% 0.003 325.6)','oklch(92.2% 0.005 325.62)','oklch(86.5% 0.012 325.68)','oklch(71.1% 0.019 323.02)','oklch(54.2% 0.034 322.5)','oklch(43.5% 0.029 321.78)','oklch(36.4% 0.029 323.89)','oklch(26.3% 0.024 320.12)','oklch(21.2% 0.019 322.12)','oklch(14.5% 0.008 326)'],
        olive:    ['oklch(98.8% 0.003 106.5)','oklch(96.6% 0.005 106.5)','oklch(93% 0.007 106.5)','oklch(88% 0.011 106.6)','oklch(73.7% 0.021 106.9)','oklch(58% 0.031 107.3)','oklch(46.6% 0.025 107.3)','oklch(39.4% 0.023 107.4)','oklch(28.6% 0.016 107.4)','oklch(22.8% 0.013 107.4)','oklch(15.3% 0.006 107.1)'],
        mist:     ['oklch(98.7% 0.002 197.1)','oklch(96.3% 0.002 197.1)','oklch(92.5% 0.005 214.3)','oklch(87.2% 0.007 219.6)','oklch(72.3% 0.014 214.4)','oklch(56% 0.021 213.5)','oklch(45% 0.017 213.2)','oklch(37.8% 0.015 216)','oklch(27.5% 0.011 216.9)','oklch(21.8% 0.008 223.9)','oklch(14.8% 0.004 228.8)'],
        taupe:    ['oklch(98.6% 0.002 67.8)','oklch(96% 0.002 17.2)','oklch(92.2% 0.005 34.3)','oklch(86.8% 0.007 39.5)','oklch(71.4% 0.014 41.2)','oklch(54.7% 0.021 43.1)','oklch(43.8% 0.017 39.3)','oklch(36.7% 0.016 35.7)','oklch(26.8% 0.011 36.5)','oklch(21.4% 0.009 43.1)','oklch(14.7% 0.004 49.3)']
    };
    function titleCase(s) {
        return s.charAt(0).toUpperCase() + s.slice(1);
    }
    // Tailwind as a single group with one sub-palette per hue.
    // `labels` (optional) localizes names: { _group, _base, _black, _white, red, orange, ... }.
    // Missing labels fall back to English title-case.
    function buildTailwindPreset(labels) {
        const L = labels || {};
        const groupName = L._group || 'Tailwind';
        const sub = {};
        for (const hue of TAILWIND_HUES) {
            const shades = TAILWIND_COLORS[hue];
            if (!shades) continue;
            const paletteLabel = L[hue] || titleCase(hue);
            sub[paletteLabel] = shades.map((value, i) => ({
                name: paletteLabel + ' ' + TAILWIND_SHADES[i],
                value
            }));
        }
        sub[L._base || 'Base'] = [
            { name: L._black || 'Black', value: '#000' },
            { name: L._white || 'White', value: '#fff' }
        ];
        return { [groupName]: sub };
    }

    // iOS system colors (light + dark, exact values from Apple HIG, iOS 15+)
    // Returns one group per color with the light/dark pair, plus a system-gray group.
    const IOS_SYSTEM_COLORS = [
        { name: 'red',     light: '#FF3B30', dark: '#FF453A' },
        { name: 'orange',  light: '#FF9500', dark: '#FF9F0A' },
        { name: 'yellow',  light: '#FFCC00', dark: '#FFD60A' },
        { name: 'green',   light: '#34C759', dark: '#30D158' },
        { name: 'mint',    light: '#00C7BE', dark: '#63E6E2' },
        { name: 'teal',    light: '#30B0C7', dark: '#40CBE0' },
        { name: 'cyan',    light: '#32ADE6', dark: '#64D2FF' },
        { name: 'blue',    light: '#007AFF', dark: '#0A84FF' },
        { name: 'indigo',  light: '#5856D6', dark: '#5E5CE6' },
        { name: 'purple',  light: '#AF52DE', dark: '#BF5AF2' },
        { name: 'pink',    light: '#FF2D55', dark: '#FF375F' },
        { name: 'brown',   light: '#A2845E', dark: '#AC8E68' }
    ];
    const IOS_SYSTEM_GRAYS = [
        { name: 'gray',  light: '#8E8E93', dark: '#8E8E93' },
        { name: 'gray2', light: '#AEAEB2', dark: '#636366' },
        { name: 'gray3', light: '#C7C7CC', dark: '#48484A' },
        { name: 'gray4', light: '#D1D1D6', dark: '#3A3A3C' },
        { name: 'gray5', light: '#E5E5EA', dark: '#2C2C2E' },
        { name: 'gray6', light: '#F2F2F7', dark: '#1C1C1E' }
    ];
    // iOS as a single group with 4 sub-palettes. `labels` localizes:
    //   { _group, _colorLight, _colorDark, _shadesLight, _shadesDark, red, orange, ..., gray, gray2, ... }
    function buildIosPreset(labels) {
        const L = labels || {};
        const groupName = L._group || 'iOS';
        // Tone prefix ("Light - " / "Dark - ") keeps swatches distinguishable in
        // Recent, where palette context is lost. `_lightPrefix`/`_darkPrefix` override.
        const lightPrefix = L._lightPrefix != null ? L._lightPrefix : 'Light - ';
        const darkPrefix  = L._darkPrefix  != null ? L._darkPrefix  : 'Dark - ';
        const baseColorName = (c) => L[c.name] || titleCase(c.name);
        const formatGray = (name) => {
            if (L[name]) return L[name];
            const m = name.match(/^(gray)(\d+)?$/);
            return m ? (titleCase(m[1]) + (m[2] ? ' ' + m[2] : '')) : titleCase(name);
        };
        // Each tone gets one palette: system colors first, then grayscale shades.
        const light = [
            ...IOS_SYSTEM_COLORS.map(c => ({ name: lightPrefix + baseColorName(c), value: c.light })),
            ...IOS_SYSTEM_GRAYS.map(g => ({ name: lightPrefix + formatGray(g.name), value: g.light }))
        ];
        const dark = [
            ...IOS_SYSTEM_COLORS.map(c => ({ name: darkPrefix + baseColorName(c), value: c.dark })),
            ...IOS_SYSTEM_GRAYS.map(g => ({ name: darkPrefix + formatGray(g.name), value: g.dark }))
        ];
        return {
            [groupName]: {
                [L._light || 'Light']: light,
                [L._dark  || 'Dark']:  dark
            }
        };
    }

    // ---- Library data normalization ----

    // Normalize into Group[] — Group = { name?, colors?|palettes? }, Palette =
    // { name?, colors }, Swatch = { name?, value }. Hierarchy is strictly
    // Group > Palette > Swatch. Filters $-magic, symbol keys, functions, and
    // Object.prototype names that leak through proxies.
    const _LIB_PROTO_NOISE = new Set(['valueOf', 'toString', 'constructor', 'hasOwnProperty', 'isPrototypeOf', 'propertyIsEnumerable', 'toLocaleString']);
    function _cleanLibraryEntries(input) {
        return Object.entries(input).filter(([k, v]) => {
            if (typeof k !== 'string') return false;
            if (k.startsWith('$')) return false;   // Manifest magic ($route, $locale, $x, ...)
            if (k.startsWith('_')) return false;   // Manifest data metadata (_loadedFrom, _locale, _sourceType, ...)
            if (k === 'contentType') return false; // Manifest fetched-resource metadata
            if (_LIB_PROTO_NOISE.has(k)) return false;
            if (v == null) return false;
            if (typeof v === 'function') return false;
            return true;
        });
    }

    function normalizeLibraryInput(input) {
        if (input == null) return [];
        if (Array.isArray(input)) {
            const firstObjChild = input.find(x => x && typeof x === 'object' && !Array.isArray(x));
            const looksLikeGroups = firstObjChild && ('colors' in firstObjChild || 'items' in firstObjChild || 'palettes' in firstObjChild || 'subgroups' in firstObjChild);
            if (looksLikeGroups) return input.map(g => normalizeGroup(g, g.name));
            return [{ colors: normalizeColorList(input) }];
        }
        if (typeof input === 'object') {
            return _cleanLibraryEntries(input).map(([k, v]) => normalizeGroup(v, k));
        }
        return [];
    }

    function normalizeGroup(input, groupName) {
        if (input == null) return { name: groupName, colors: [] };

        // Explicit metadata form
        if (!Array.isArray(input) && typeof input === 'object'
            && ('colors' in input || 'items' in input || 'palettes' in input || 'subgroups' in input)) {
            const out = { ...input, name: input._group || input.name || groupName };
            const palettesSrc = input.palettes || input.subgroups;
            if (palettesSrc) {
                out.palettes = (palettesSrc || []).map(p => normalizePalette(p, p?.name));
                delete out.subgroups;
            } else {
                out.colors = normalizeColorList(input.colors || input.items || []);
            }
            return out;
        }

        // Array → flat colors list
        if (Array.isArray(input)) {
            return { name: groupName, colors: normalizeColorList(input) };
        }

        // Object — `_group` meta overrides heading, nested values = palettes, string values = flat colors
        if (typeof input === 'object') {
            const resolvedName = (typeof input._group === 'string') ? input._group : groupName;
            const entries = _cleanLibraryEntries(input);
            const hasNestedValues = entries.some(([, v]) => v && typeof v === 'object');
            if (hasNestedValues) {
                return {
                    name: resolvedName,
                    palettes: entries.map(([k, v]) => normalizePalette(v, k))
                };
            }
            return { name: resolvedName, colors: normalizeColorList(Object.fromEntries(entries)) };
        }

        return { name: groupName, colors: [] };
    }

    // Built-in Recent + Tailwind + iOS default library. Used when
    // x-colorpicker.library has no expression and no ancestor $x data.
    function buildDefaultLibrary(labels) {
        const L = labels || {};
        return {
            [L._recent || 'Recent']: _recentStore.list.slice(0, _recentMax),
            ...buildTailwindPreset(L.tailwind),
            ...buildIosPreset(L.ios)
        };
    }

    // ---- Auto-discovery of colorpicker data sources ----
    // manifest.json flags library sources via a top-level `colorpicker` key (one
    // name or an array). Each source may carry `_tailwind` / `_ios` (all-or-nothing
    // replacements of the built-in group, last wins) plus custom named groups.
    // See colorpickers.md for the manifest shape.

    // Manifest's data proxy returns {} for any access, so `src._tailwind` always
    // looks truthy. Only treat an override as real if declared (`in`) with content.
    function _hasRealContent(v) {
        if (v == null || typeof v !== 'object') return false;
        return Object.keys(v).some(k => !k.startsWith('$')
            && k !== 'valueOf' && k !== 'toString'
            && k !== 'contentType');
    }

    // Extract _tailwind / _ios overrides + custom groups from resolved sources,
    // returning the final normalized groups array.
    function composeLibraryFromSources(sources) {
        let tailwindOverride = null;
        let iosOverride = null;
        const customGroups = [];

        for (const src of sources) {
            if (src == null || typeof src !== 'object' || Array.isArray(src)) continue;

            // Extract override blocks only if actually declared in source AND have real content.
            if ('_tailwind' in src && _hasRealContent(src._tailwind)) tailwindOverride = src._tailwind;
            if ('_ios'      in src && _hasRealContent(src._ios))      iosOverride      = src._ios;

            // All other (non-reserved, non-metadata) keys become custom groups
            for (const [k, v] of _cleanLibraryEntries(src)) {
                if (k === '_tailwind' || k === '_ios') continue;
                if (!_hasRealContent(v)) continue;
                customGroups.push(normalizeGroup(v, k));
            }
        }

        // Assemble final group order: Recent → custom → Tailwind → iOS.
        // Recent may be empty (pre-use state) — we render the group only when it has content.
        const recent = _recentStore.list.slice(0, _recentMax);
        const groups = [];
        if (recent.length) {
            const recentGroup = normalizeGroup(recent, 'Recent');
            recentGroup._isRecent = true;  // renderer picks library-recent-swatch template
            groups.push(recentGroup);
        }

        groups.push(...customGroups);

        if (tailwindOverride) {
            groups.push(normalizeGroup(tailwindOverride, tailwindOverride._group || 'Tailwind'));
        } else {
            groups.push(...normalizeLibraryInput(buildTailwindPreset()));
        }

        if (iosOverride) {
            groups.push(normalizeGroup(iosOverride, iosOverride._group || 'iOS'));
        } else {
            groups.push(...normalizeLibraryInput(buildIosPreset()));
        }

        return groups;
    }

    // Resolve a `$x.`/`$locale`/`${…}` reference string against document.body scope.
    // Recognizes bare paths and template literals; plain strings and failures pass
    // through unchanged. Alpine.evaluate inside the render effect registers the
    // locale/content dep so switches re-trigger the render.
    function _resolveRefString(val) {
        if (typeof val !== 'string' || val.length === 0) return val;
        const trimmed = val.trim();
        const isBareRef = trimmed.startsWith('$x.') || trimmed.startsWith('$locale')
            || trimmed.startsWith('$x[') || trimmed.startsWith('$locale[');
        const hasInterp = /\$\{[^}]+\}/.test(trimmed);
        if (!isBareRef && !hasInterp) return val;
        try {
            if (window.Alpine?.evaluate) {
                const expr = isBareRef && !hasInterp ? trimmed : '`' + trimmed + '`';
                const out = window.ManifestUI?._eval ? window.ManifestUI._eval(expr) : Alpine.evaluate(document.body, expr);
                if (out == null) return val;
                return typeof out === 'string' ? out : String(out);
            }
        } catch {}
        return val;
    }

    function _resolveLibraryRefs(groups) {
        if (!Array.isArray(groups) || groups.length === 0) return groups;
        const resolve = _resolveRefString;
        for (const g of groups) {
            if (g && typeof g.name === 'string') g.name = resolve(g.name);
            if (Array.isArray(g?.palettes)) {
                for (const p of g.palettes) {
                    if (p && typeof p.name === 'string') p.name = resolve(p.name);
                    if (Array.isArray(p?.colors)) {
                        for (const c of p.colors) {
                            if (c && typeof c.name === 'string') c.name = resolve(c.name);
                        }
                    }
                }
            }
            if (Array.isArray(g?.colors)) {
                for (const c of g.colors) {
                    if (c && typeof c.name === 'string') c.name = resolve(c.name);
                }
            }
        }
        return groups;
    }

    // Returns an object both callable (for localization) and spreadable (for
    // composition) — spreading exposes the default preset's top-level keys.
    function _makeCallablePreset(builder) {
        const fn = (labels) => builder(labels);
        Object.assign(fn, builder());
        return fn;
    }

    // Render a group by cloning its template and expanding nested templates in
    // place. `isRecent` threads down to pick the Recent-specific swatch template.
    function renderLibraryGroup(groupTpl, group) {
        const frag = groupTpl.content.cloneNode(true);
        const primary = frag.firstElementChild;
        if (!primary) return frag;
        primary.setAttribute('x-data', '{ group: ' + _jsonStringifyForAlpine(group) + ' }');

        const isRecent = !!group._isRecent;

        // Flat groups become a single unnamed palette so templates work uniformly.
        const palettes = (group.palettes && group.palettes.length)
            ? group.palettes
            : (group.colors && group.colors.length ? [{ name: null, colors: group.colors }] : []);

        const paletteTpl = frag.querySelector('template[x-colorpicker\\.library-palette]');
        if (paletteTpl) {
            const parent = paletteTpl.parentNode;
            for (const p of palettes) parent.insertBefore(renderLibraryPalette(paletteTpl, p, isRecent), paletteTpl);
            paletteTpl.remove();
        } else {
            // No palette template — look for a swatch template directly inside the group.
            // Prefer the Recent-specific template for Recent groups, else fall back.
            const swatchTpl = (isRecent ? frag.querySelector('template[x-colorpicker\\.library-recent-swatch]') : null)
                           || frag.querySelector('template[x-colorpicker\\.library-swatch]');
            if (swatchTpl) {
                const parent = swatchTpl.parentNode;
                const allColors = palettes.flatMap(p => p.colors || []);
                for (const sw of allColors) parent.insertBefore(renderLibrarySwatch(swatchTpl, sw), swatchTpl);
                swatchTpl.remove();
            }
        }
        return frag;
    }

    function renderLibraryPalette(paletteTpl, palette, isRecent) {
        const frag = paletteTpl.content.cloneNode(true);
        const primary = frag.firstElementChild;
        if (!primary) return frag;
        primary.setAttribute('x-data', '{ palette: ' + _jsonStringifyForAlpine(palette) + ' }');

        // Recent palettes prefer library-recent-swatch template if defined.
        const swatchTpl = (isRecent ? frag.querySelector('template[x-colorpicker\\.library-recent-swatch]') : null)
                       || frag.querySelector('template[x-colorpicker\\.library-swatch]');
        if (swatchTpl) {
            const parent = swatchTpl.parentNode;
            for (const sw of (palette.colors || [])) parent.insertBefore(renderLibrarySwatch(swatchTpl, sw), swatchTpl);
            swatchTpl.remove();
        }
        return frag;
    }

    // Per-clone counter for uniquifying nested dropdown/menu ids. Only menus
    // inside the swatch template get uniquified; library-root menus stay shared.
    let _swatchCloneCounter = 0;

    function renderLibrarySwatch(swatchTpl, swatch) {
        const frag = swatchTpl.content.cloneNode(true);
        const primary = frag.firstElementChild;
        if (!primary) return frag;
        // Swatch scope on the primary (the swatch button); nested menus read from
        // the dropdowns plugin's trigger ref instead.
        primary.setAttribute('x-data', '{ swatch: ' + _jsonStringifyForAlpine(swatch) + ' }');
        // Value + key go on both apply-color element and primary wrapper so
        // _updateActiveSwatches can toggle `.active` and dev CSS can target either.
        if (swatch && typeof swatch.value === 'string') {
            const applyEl = frag.querySelector('[x-colorpicker\\.apply-color]');
            const key = _swatchKeyOf(swatch.value);
            const targets = new Set();
            if (primary) targets.add(primary);
            if (applyEl) targets.add(applyEl);
            for (const t of targets) {
                t.setAttribute('data-cp-value', swatch.value);
                if (key) t.setAttribute('data-cp-key', key);
            }
        }
        // Uniquify nested menu ids so per-swatch context menus don't collide.
        uniquifyDropdownIdsIn(frag, 'swatch-' + (++_swatchCloneCounter));
        return frag;
    }

    // Fallback when no library template supplied: heading per group + a flex-wrap
    // row of apply-color spans.
    function renderDefaultGroup(group) {
        const root = document.createElement('div');
        root.setAttribute('data-cp-library-group', group.name || '');
        if (group.name) {
            const h = document.createElement('small');
            h.textContent = group.name;
            root.appendChild(h);
        }
        const palettes = (group.palettes && group.palettes.length)
            ? group.palettes
            : (group.colors && group.colors.length ? [{ name: null, colors: group.colors }] : []);
        for (const p of palettes) {
            if (p.name) {
                const ph = document.createElement('small');
                ph.textContent = p.name;
                root.appendChild(ph);
            }
            const row = document.createElement('div');
            row.className = 'swatches';
            for (const sw of (p.colors || [])) {
                const span = document.createElement('span');
                span.setAttribute('x-colorpicker.apply-color', '');
                span.style.background = sw.value;
                span.title = sw.name || sw.value;
                row.appendChild(span);
            }
            root.appendChild(row);
        }
        return root;
    }

    function normalizePalette(input, paletteName) {
        if (input == null) return { name: paletteName, colors: [] };
        if (Array.isArray(input)) return { name: paletteName, colors: normalizeColorList(input) };
        if (typeof input === 'object') {
            // `_name` meta overrides the display name (keeps object keys stable across locales).
            const displayName = (typeof input._name === 'string') ? input._name : (input.name || paletteName);
            // Explicit `_colors`/`colors`/`items` holds the swatch list — pairs
            // `_name` with a bare-hex array (YAML can't mix keys and sequence items).
            if ('_colors' in input || 'colors' in input || 'items' in input) {
                return {
                    ...input,
                    name: displayName,
                    colors: normalizeColorList(input._colors || input.colors || input.items || [])
                };
            }
            return { name: displayName, colors: normalizeColorList(input) };
        }
        return { name: paletteName, colors: [] };
    }

    // Accepts swatch forms:
    //   "#hex"                                → { value }
    //   { name, value }                       → plain
    //   { _name, _value }                     → meta-key form (localization-friendly)
    function _coerceSwatch(item, fallbackName) {
        if (item == null) return null;
        if (typeof item === 'string') return fallbackName ? { name: fallbackName, value: item } : { value: item };
        if (typeof item === 'object') {
            const name  = (typeof item._name  === 'string') ? item._name  : (item.name || fallbackName);
            const value = (typeof item._value === 'string') ? item._value : item.value;
            if (value == null) return null;
            return name ? { name, value } : { value };
        }
        return null;
    }

    function normalizeColorList(input) {
        if (input == null) return [];
        if (Array.isArray(input)) {
            return input.map(item => _coerceSwatch(item)).filter(Boolean);
        }
        if (typeof input === 'object') {
            // Filter `_`-prefixed meta keys so they're not mistaken for shades.
            return Object.entries(input)
                .filter(([k]) => !k.startsWith('_'))
                .map(([name, value]) => _coerceSwatch(value, name))
                .filter(Boolean);
        }
        return [];
    }

    // ---- Recent (cookie-backed, shared across all pickers) ----

    const RECENT_COOKIE = 'manifest-colorpicker-recent';
    let _recentMax = 10;
    const _recentStore = window.Alpine?.reactive ? Alpine.reactive({ list: [] }) : { list: [] };

    function loadRecent() {
        try {
            const match = document.cookie.split('; ').find(c => c.startsWith(RECENT_COOKIE + '='));
            if (!match) return [];
            const raw = decodeURIComponent(match.split('=')[1] || '');
            const parsed = JSON.parse(raw);
            return Array.isArray(parsed) ? parsed : [];
        } catch { return []; }
    }
    function saveRecent() {
        try {
            const val = encodeURIComponent(JSON.stringify(_recentStore.list));
            const exp = new Date(); exp.setFullYear(exp.getFullYear() + 1);
            document.cookie = RECENT_COOKIE + '=' + val + '; path=/; expires=' + exp.toUTCString() + '; SameSite=Lax';
        } catch {}
    }
    function pushRecent(value) {
        if (!value || typeof value !== 'string') return;
        const v = value.trim();
        if (!v) return;
        const list = _recentStore.list;
        const existingIdx = list.indexOf(v);
        if (existingIdx !== -1) list.splice(existingIdx, 1);
        list.unshift(v);
        while (list.length > _recentMax) list.pop();
        saveRecent();
    }
    function clearRecent() { _recentStore.list = []; saveRecent(); }
    function removeRecent(value) {
        const idx = _recentStore.list.indexOf(value);
        if (idx !== -1) { _recentStore.list.splice(idx, 1); saveRecent(); }
    }
    // Initial load from cookie
    _recentStore.list = loadRecent();

    // ---- Default fallback templates (used when developer doesn't supply their own) ----

    // Solid-options panel — top-level tab body and per-stop accordion content.
    const DEFAULT_SOLID_TEMPLATE_HTML = `
        <div>
            <div class="canvas-wrapper">
                <canvas x-colorpicker.set-canvas></canvas>
                <div class="color-reticle"></div>
            </div>
            <div class="solid-options-inputs">
                <input type="range" x-colorpicker.set-hue class="hue" />
                <input type="range" x-colorpicker.set-alpha class="alpha" />
                <div>
                    <button x-dropdown="color-space-menu" x-colorpicker.set-color-space class="ghost sm" aria-label="Color space"></button>
                    <menu popover id="color-space-menu">
                        <li x-colorpicker.set-color-space="hex">Hex</li>
                        <li x-colorpicker.set-color-space="rgb">RGB</li>
                        <li x-colorpicker.set-color-space="hsl">HSL</li>
                        <li x-colorpicker.set-color-space="oklch">OKLCH</li>
                        <hr>
                        <li x-colorpicker.grab-color><span x-icon class="color-icon-grab"></span><span data-cp-ui-text="grabColor">Grab color</span></li>
                    </menu>
                    <input type="text" x-colorpicker.set-color-value class="ghost sm" onClick="this.select()" />
                    <input type="number" x-colorpicker.set-alpha-value class="ghost sm no-spinner" min="0" max="100" step="1" onClick="this.select()" />
                </div>
            </div>
        </div>
    `;

    // Gradient layer template (one per layer clone) — type dropdown, angle input,
    // stops bar with context menu, and the per-stop solid-panel accordion.
    const DEFAULT_LAYER_TEMPLATE_HTML = `
        <div>
            <div class="layer-options-wrapper">
                <div class="layer-options-inputs">
                    <button class="ghost sm" x-dropdown="gradient-layer-options" aria-label="Layer options"><span :class="'gradient-layer-icon-' + layerType" x-icon></span></button>
                    <menu popover id="gradient-layer-options">
                        <li x-colorpicker.set-gradient-type="linear">
                            <span x-icon class="gradient-layer-icon-linear"></span><span data-cp-ui-text="gradientTypes.linear">Linear Gradient</span>
                        </li>
                        <li x-colorpicker.set-gradient-type="radial">
                            <span x-icon class="gradient-layer-icon-radial"></span><span data-cp-ui-text="gradientTypes.radial">Radial Gradient</span>
                        </li>
                        <li x-colorpicker.set-gradient-type="conic">
                            <span x-icon class="gradient-layer-icon-conic"></span><span data-cp-ui-text="gradientTypes.conic">Conic Gradient</span>
                        </li>
                        <hr>
                        <li x-colorpicker.rotate-layer data-cp-ui-text="layerActions.rotate">Rotate 90°</li>
                        <li x-colorpicker.flip-layer data-cp-ui-text="layerActions.flip">Flip Direction</li>
                        <hr>
                        <li x-colorpicker.add-layer-above data-cp-ui-text="layerActions.addAbove">Add Above</li>
                        <li x-colorpicker.add-layer-below data-cp-ui-text="layerActions.addBelow">Add Below</li>
                        <li x-colorpicker.duplicate-layer data-cp-ui-text="layerActions.duplicate">Duplicate</li>
                        <hr>
                        <li x-colorpicker.move-layer-up :disabled="layerIndex === 0" data-cp-ui-text="layerActions.moveUp">Move Up</li>
                        <li x-colorpicker.move-layer-down :disabled="layerIndex === layerCount - 1" data-cp-ui-text="layerActions.moveDown">Move Down</li>
                        <hr>
                        <li x-colorpicker.remove-layer :disabled="layerCount === 1" class="negative" data-cp-ui-text="layerActions.remove">Remove</li>
                    </menu>

                    <div class="layer-angle-wrapper">
                        <input type="number" x-colorpicker.set-angle class="ghost sm no-spinner" min="0" max="360" onclick="select()" />
                        <span>°</span>
                    </div>

                    <div x-colorpicker.layer-stops-bar class="gradient-layer" x-dropdown.context="stop-context-menu"></div>
                    <menu popover id="stop-context-menu" class="stop-context-menu">
                        <li x-colorpicker.duplicate-stop data-cp-ui-text="stopActions.duplicate">Duplicate</li>
                        <li x-colorpicker.delete-stop class="negative" data-cp-ui-text="stopActions.delete">Delete</li>
                        <hr>
                        <div x-colorpicker.library></div>
                    </menu>
                </div>

                <div x-colorpicker.solid></div>
            </div>
        </div>
    `;

    // Gradient panel — the entire Gradient tab body. Hosts the layer template
    // (cloned per layer), the layers container, and the editable CSS string.
    const DEFAULT_GRADIENT_TEMPLATE_HTML = `
        <div>
            <div x-colorpicker.gradient-layers></div>
            <template x-colorpicker.layer-options>
                ${DEFAULT_LAYER_TEMPLATE_HTML}
            </template>
            <div class="gradient-value-wrapper">
                <textarea x-colorpicker.set-gradient-value class="ghost sm" spellcheck="false" rows="3" onclick="select()"></textarea>
            </div>
        </div>
    `;

    // Full default UI — used when an x-colorpicker has no children and no
    // declared templates. Mirrors the canonical custom-picker structure:
    // tabs row, three tab bodies, three matching templates.
    const DEFAULT_FULL_UI_HTML = `
        <div x-data="{ tab: 'solid' }">

            <div class="tabs-wrapper" data-cp-tabs>
                <button data-cp-tab="solid" data-cp-ui-label="tabs.solid" class="ghost sm" :class="tab === 'solid' && 'selected'" @click="tab = 'solid'" x-tooltip="Solid" aria-label="Solid"><span x-icon class="color-icon-solid"></span></button>
                <button data-cp-tab="gradient" data-cp-ui-label="tabs.gradient" class="ghost sm" :class="tab === 'gradient' && 'selected'" @click="tab = 'gradient'" x-tooltip="Gradient" aria-label="Gradient"><span x-icon class="color-icon-gradient"></span></button>
                <button data-cp-tab="library" data-cp-ui-label="tabs.library" class="ghost sm" :class="tab === 'library' && 'selected'" @click="tab = 'library'" x-tooltip="Library" aria-label="Library"><span x-icon class="color-icon-library"></span></button>
            </div>

            <div data-cp-panel="solid" x-colorpicker.solid x-show="tab === 'solid'"></div>
            <div data-cp-panel="gradient" x-colorpicker.gradient x-show="tab === 'gradient'"></div>
            <div data-cp-panel="library" x-colorpicker.library x-show="tab === 'library'"></div>

            <template x-colorpicker.solid>
                ${DEFAULT_SOLID_TEMPLATE_HTML}
            </template>

            <template x-colorpicker.gradient>
                ${DEFAULT_GRADIENT_TEMPLATE_HTML}
            </template>
        </div>
    `;

    // Parse default template HTML ONCE at module load. Subsequent uses clone the
    // already-parsed DocumentFragment — avoids re-running the HTML parser per layer.
    function parseOnce(html) {
        const t = document.createElement('template');
        t.innerHTML = html.trim();
        return t;
    }
    const _defaultSolidTpl    = parseOnce(DEFAULT_SOLID_TEMPLATE_HTML);
    const _defaultLayerTpl    = parseOnce(DEFAULT_LAYER_TEMPLATE_HTML);
    const _defaultGradientTpl = parseOnce(DEFAULT_GRADIENT_TEMPLATE_HTML);
    const _defaultFullUiTpl   = parseOnce(DEFAULT_FULL_UI_HTML);

    // Default library layout — group > palette > swatch nesting. Mirrors the
    // canonical custom-picker library template. Used when no dev-provided
    // <template x-colorpicker.library> is present.
    // Recent swatches use the per-clone nested context-menu pattern (each
    // Recent swatch carries its own uniquified menu via uniquifyDropdownIdsIn,
    // matching the convention for layer dropdowns).
    const DEFAULT_LIBRARY_LAYOUT_HTML = `
        <div class="library-wrapper">

            <template x-colorpicker.library-group>
                <div class="library-group">
                    <small x-text="group.name"></small>

                    <template x-colorpicker.library-palette>
                        <div class="library-palette">

                            <template x-colorpicker.library-swatch>
                                <button x-colorpicker.apply-color :style="\`background: \${swatch.value}\`" x-tooltip="\`\${swatch.name || swatch.value}\`"></button>
                            </template>

                            <template x-colorpicker.library-recent-swatch>
                                <div>
                                    <button x-colorpicker.apply-color x-dropdown.context="recent-menu" :style="\`background: \${swatch.value}\`" x-tooltip="\`\${swatch.name || swatch.value}\`"></button>
                                    <menu popover id="recent-menu">
                                        <li x-colorpicker.remove-recent data-cp-ui-text="recent.remove">Remove</li>
                                    </menu>
                                </div>
                            </template>

                        </div>
                    </template>
                </div>
            </template>

        </div>
    `;
    const _defaultLibraryLayoutTpl = parseOnce(DEFAULT_LIBRARY_LAYOUT_HTML);

    // ---- Default-menu text (localizable via `_ui`) ----
    // English fallbacks; ManifestUI.resolve deep-overlays project `_ui` overrides.
    // The same English also lives verbatim in the templates above, so the menu
    // reads correctly even if the resolver never runs.
    const UI_FALLBACK = {
        tabs: { solid: 'Solid', gradient: 'Gradient', library: 'Library' },
        grabColor: 'Grab color',
        gradientTypes: { linear: 'Linear Gradient', radial: 'Radial Gradient', conic: 'Conic Gradient' },
        layerActions: {
            rotate: 'Rotate 90°', flip: 'Flip Direction',
            addAbove: 'Add Above', addBelow: 'Add Below', duplicate: 'Duplicate',
            moveUp: 'Move Up', moveDown: 'Move Down', remove: 'Remove'
        },
        stopActions: { duplicate: 'Duplicate', delete: 'Delete' },
        recent: { remove: 'Remove' }
    };

    function _uiByPath(obj, path) {
        let o = obj;
        for (const k of path.split('.')) { if (o == null) return undefined; o = o[k]; }
        return o;
    }

    // Deep-resolve `$x`/`$locale`/`${…}` reference strings in a resolved `_ui`
    // object (same treatment as library swatch names). Mutates in place; reading
    // via _resolveRefString inside a render effect registers the locale dep.
    function _deepResolveUiRefs(ui) {
        if (!ui || typeof ui !== 'object') return ui;
        for (const k of Object.keys(ui)) {
            const v = ui[k];
            if (v && typeof v === 'object') _deepResolveUiRefs(v);
            else if (typeof v === 'string') ui[k] = _resolveRefString(v);
        }
        return ui;
    }

    // Stamp a resolved `_ui` object onto a cloned default-template subtree via
    // data-cp-ui-text (textContent) / data-cp-ui-label (aria+tooltip) markers.
    // No-op for dev-authored templates (no markers).
    function _applyDefaultUiText(scopeEl, ui) {
        if (!scopeEl || !ui) return;
        scopeEl.querySelectorAll('[data-cp-ui-text]').forEach(el => {
            const v = _uiByPath(ui, el.getAttribute('data-cp-ui-text'));
            if (typeof v === 'string' && v) el.textContent = v;
        });
        scopeEl.querySelectorAll('[data-cp-ui-label]').forEach(el => {
            const v = _uiByPath(ui, el.getAttribute('data-cp-ui-label'));
            if (typeof v === 'string' && v) {
                el.setAttribute('aria-label', v);
                if (el.hasAttribute('x-tooltip')) el.setAttribute('x-tooltip', v);
            }
        });
    }

    // ---- Per-picker state ----

    let pickerCounter = 0;

    // Reactive registry of pickers keyed by element ID. Reads track unregistered
    // IDs too, so bindings resolve when a picker mounts later.
    const _pickerRegistry = window.Alpine?.reactive ? Alpine.reactive({}) : {};

    // Fallback API for an unregistered picker ID; coerces to empty string.
    const _nullApi = (() => {
        const noop = () => {};
        const empty = () => '';
        return {
            hex: '', formatted: '', css: '',
            h: 0, s: 0, v: 100, a: 1,
            format: 'hex', pickerMode: 'solid',
            layers: [], activeLayer: null, activeStop: null,
            activeLayerIndex: 0, activeStopIndex: 0, openStop: null,
            [Symbol.toPrimitive]: empty, toString: empty, valueOf: empty,
            addLayer: noop, duplicateLayer: noop, removeLayer: noop,
            flipLayer: noop, rotateLayer: noop,
            addStop: noop, duplicateStop: noop, deleteStop: noop,
            setGradientType: noop, applyColor: noop, grabColor: noop,
            setHue: noop, setAlpha: noop, setAlphaValue: noop,
            setColorSpace: noop, setColorValue: noop, setAngle: noop, setGradientValue: noop,
            selectStop: noop, toggleStop: noop,
            setFromString: () => false, toFormattedString: empty, toHex: empty
        };
    })();

    function createPickerState(rootEl) {
        pickerCounter++;
        const pickerUid = 'cp-' + pickerCounter;

        const state = {
            rootEl,
            _effects: [],
            _observers: [],
            pickerUid,

            // Data
            solidColor: { h: 0, s: 0, v: 100, a: 1 },
            solidFormat: 'hex',
            layers: [ makeDefaultLayer() ],
            activeLayerIndex: 0,
            activeStopIndex: 0,
            pickerMode: 'solid',
            openStop: null, // { layerIndex, stopIndex } | null

            // Panel filter from an array-literal root expression (e.g.
            // x-colorpicker="['solid','gradient']"); null = all panels.
            allowedPanels: null,

            // Live format-label elements (dropdown button text "Hex"/"RGB"/...).
            formatLabelEls: [],
            // Elements bound to a specific format value (toggle `active` on current).
            formatChoiceEls: [],

            // Element registry (populated by child directive handlers)
            hiddenInput: null,
            triggerBtn: null,
            solidTemplate: null,        // <template x-colorpicker.solid>
            gradientTemplate: null,     // <template x-colorpicker.gradient>
            layerTemplate: null,        // <template x-colorpicker.layer-options>
            solidInstances: [],         // <div x-colorpicker.solid> (not template)
            gradientInstances: [],      // <div x-colorpicker.gradient> (not template)
            layersContainer: null,      // <div x-colorpicker.gradient-layers>
            gradientValueInputs: [],    // <textarea x-colorpicker.set-gradient-value>

            // Library
            libraryContainers: [],      // <div x-colorpicker.library> — every registered target
            libraryTemplate: null,      // <template x-colorpicker.library> — dev layout
            libraryRootValue: null,     // x-colorpicker.library="..." data source expression

            // Recent-list commit tracking. Baseline = color at cycle start;
            // _lastChangeFromLibrary = preset swatch (doesn't count as recent);
            // _hasUserChange = any non-library interaction since baseline.
            _recentBaseline: null,
            _lastChangeFromLibrary: false,
            _hasUserChange: false,

            // Active solid-controls refs (Solid tab or open-stop accordion)
            activeControls: null,
            solidTabRefs: null,

            // Reactive version counter — bumped on every change; API getters read
            // it to establish a dep, then compute lazily.
            snapshot: window.Alpine?.reactive ? Alpine.reactive({ version: 0 }) : { version: 0 },

            // ---- Active target accessors ----

            get isGradient() { return this.pickerMode === 'gradient'; },
            activeLayer() { return this.layers[this.activeLayerIndex] || this.layers[0]; },
            activeStop() {
                const layer = this.activeLayer();
                return layer.stops[this.activeStopIndex] || layer.stops[0];
            },

            get h() { return this.isGradient ? this.activeStop().color.h : this.solidColor.h; },
            set h(v) { if (this.isGradient) this.activeStop().color.h = v; else this.solidColor.h = v; },
            get s() { return this.isGradient ? this.activeStop().color.s : this.solidColor.s; },
            set s(v) { if (this.isGradient) this.activeStop().color.s = v; else this.solidColor.s = v; },
            get v() { return this.isGradient ? this.activeStop().color.v : this.solidColor.v; },
            set v(val) { if (this.isGradient) this.activeStop().color.v = val; else this.solidColor.v = val; },
            get a() { return this.isGradient ? this.activeStop().color.a : this.solidColor.a; },
            set a(v) { if (this.isGradient) this.activeStop().color.a = v; else this.solidColor.a = v; },

            get format() { return this.isGradient ? (this.activeStop().format || 'hex') : this.solidFormat; },
            set format(v) {
                if (this.isGradient) this.activeStop().format = v;
                else this.solidFormat = v;
            },

            toRgb() { return hsvToRgb(this.h, this.s, this.v); },
            toHex() { const {r,g,b} = this.toRgb(); return rgbToHex(r,g,b); },
            toFormattedString() {
                if (this.isGradient) return buildFullGradientString(this.layers);
                const {r,g,b} = this.toRgb();
                return formatColor(r, g, b, this.a, this.solidFormat);
            },
            toActiveColorString() {
                const {r,g,b} = this.toRgb();
                return formatColor(r, g, b, this.a, this.format);
            },
            toSwatchColor() {
                if (this.isGradient) return buildFullGradientString(this.layers);
                const {r,g,b} = this.toRgb();
                if (this.a < 1) return `rgba(${r},${g},${b},${this.a})`;
                return this.toHex();
            },

            // ---- Mutators ----

            setFromString(str) {
                if (typeof str !== 'string') return false;
                // Gradient input → parse into layers + activate gradient mode.
                if (/gradient\s*\(/i.test(str)) {
                    const layers = parseGradientString(str);
                    if (!layers || !layers.length) return false;
                    this.layers = layers;
                    this.activeLayerIndex = 0;
                    this.activeStopIndex = 0;
                    this.openStop = null;
                    // Seed the working solid color from the first stop.
                    const firstStop = layers[0].stops[0];
                    if (firstStop) {
                        this.h = firstStop.color.h; this.s = firstStop.color.s;
                        this.v = firstStop.color.v; this.a = firstStop.color.a;
                    }
                    if (this.pickerMode !== 'gradient') this.pickerMode = 'gradient';
                    if (this.layersContainer) this.renderLayers();
                    this.updateGradientValue();
                    return true;
                }
                // Solid input → existing behavior.
                const parsed = parseCssColor(str);
                if (!parsed) return false;
                const hsv = rgbToHsv(parsed.r, parsed.g, parsed.b);
                this.h = hsv.h; this.s = hsv.s; this.v = hsv.v; this.a = parsed.a;
                const fmt = detectFormat(str);
                if (fmt) this.format = fmt;
                return true;
            },

            selectStop(layerIndex, stopIndex) {
                this.activeLayerIndex = layerIndex;
                this.activeStopIndex = stopIndex;
            },

            toggleStop(layerIndex, stopIndex) {
                const same = this.openStop && this.openStop.layerIndex === layerIndex && this.openStop.stopIndex === stopIndex;
                this.openStop = same ? null : { layerIndex, stopIndex };
                this.activeLayerIndex = layerIndex;
                this.activeStopIndex = stopIndex;
                this.renderLayers();
                // Library gradient swatches disabled while a stop is open
                // (CSS can't nest gradients as stop colors).
                this._syncStopGradientDisable();
            },

            addLayer() {
                this.layers.push(makeDefaultLayer());
                this.activeLayerIndex = this.layers.length - 1;
                this.activeStopIndex = 0;
                this.renderLayers(); this.syncToInput();
            },

            // Insert a fresh default layer relative to the given index.
            // position: 'above' inserts before `i`; 'below' (default) inserts after.
            addLayerAt(i, position) {
                if (i == null || i < 0 || i > this.layers.length) return;
                const insertAt = position === 'above' ? i : i + 1;
                this.layers.splice(insertAt, 0, makeDefaultLayer());
                this.activeLayerIndex = insertAt;
                this.activeStopIndex = 0;
                this.renderLayers(); this.syncToInput();
            },

            // Swap the layer at `i` with its neighbor. delta = -1 moves up, +1 moves down.
            // No-op at edges.
            moveLayer(i, delta) {
                const src = i;
                const dst = src + delta;
                if (src < 0 || src >= this.layers.length) return;
                if (dst < 0 || dst >= this.layers.length) return;
                const [layer] = this.layers.splice(src, 1);
                this.layers.splice(dst, 0, layer);
                // Preserve the "currently active layer" identity through the move
                if (this.activeLayerIndex === src) this.activeLayerIndex = dst;
                else if (delta > 0 && this.activeLayerIndex === dst) this.activeLayerIndex = src;
                else if (delta < 0 && this.activeLayerIndex === dst) this.activeLayerIndex = src;
                this.renderLayers(); this.syncToInput();
            },

            duplicateLayer(i) {
                const src = this.layers[i]; if (!src) return;
                this.layers.splice(i + 1, 0, {
                    type: src.type, angle: src.angle, position: { ...src.position },
                    stops: src.stops.map(s => ({ color: { ...s.color }, position: s.position, format: s.format || 'hex' }))
                });
                this.activeLayerIndex = i + 1; this.activeStopIndex = 0;
                this.renderLayers(); this.syncToInput();
            },

            removeLayer(i) {
                if (this.layers.length <= 1) return;
                this.layers.splice(i, 1);
                if (this.activeLayerIndex >= this.layers.length) this.activeLayerIndex = this.layers.length - 1;
                this.activeStopIndex = 0;
                this.renderLayers(); this.syncToInput();
            },

            flipLayer(i) {
                const layer = this.layers[i]; if (!layer) return;
                for (const stop of layer.stops) stop.position = 100 - stop.position;
                this.renderLayers(); this.syncToInput();
            },

            rotateLayer(i) {
                const layer = this.layers[i]; if (!layer) return;
                layer.angle = (layer.angle + 90) % 360;
                this.renderLayers(); this.syncToInput();
            },

            setGradientType(i, type) {
                const layer = this.layers[i]; if (!layer) return;
                if (!GRADIENT_TYPES.includes(type)) return;
                layer.type = type;
                this.renderLayers(); this.syncToInput();
            },

            addStop(layerIndex, position) {
                const layer = this.layers[layerIndex]; if (!layer) return;
                const sorted = layer.stops.slice().sort((a,b) => a.position - b.position);
                let before = sorted[0], after = sorted[sorted.length - 1];
                for (let k = 0; k < sorted.length - 1; k++) {
                    if (sorted[k].position <= position && sorted[k+1].position >= position) {
                        before = sorted[k]; after = sorted[k+1]; break;
                    }
                }
                const range = after.position - before.position;
                const t = range === 0 ? 0.5 : (position - before.position) / range;
                layer.stops.push({
                    color: {
                        h: before.color.h + (after.color.h - before.color.h) * t,
                        s: before.color.s + (after.color.s - before.color.s) * t,
                        v: before.color.v + (after.color.v - before.color.v) * t,
                        a: before.color.a + (after.color.a - before.color.a) * t,
                    },
                    position, format: before.format || 'hex'
                });
                this.activeLayerIndex = layerIndex;
                this.activeStopIndex = layer.stops.length - 1;
                this.renderLayers(); this.syncToInput();
            },

            duplicateStop(layerIndex, stopIndex) {
                const layer = this.layers[layerIndex]; if (!layer) return;
                const src = layer.stops[stopIndex]; if (!src) return;
                layer.stops.push({ color: { ...src.color }, position: Math.min(100, src.position + 5), format: src.format || 'hex' });
                this.activeLayerIndex = layerIndex;
                this.activeStopIndex = layer.stops.length - 1;
                this.renderLayers(); this.syncToInput();
            },

            deleteStop(layerIndex, stopIndex) {
                const layer = this.layers[layerIndex]; if (!layer) return;
                if (layer.stops.length <= 2) return;
                layer.stops.splice(stopIndex, 1);
                if (this.activeLayerIndex === layerIndex && this.activeStopIndex >= layer.stops.length)
                    this.activeStopIndex = layer.stops.length - 1;
                this.renderLayers(); this.syncToInput();
            },

            applyColor(str) {
                // Pure setter — Recent commits happen at the close boundary, not here.
                if (this.setFromString(str)) {
                    this.syncUI();
                    this.syncToInput();
                    if (this.isGradient) this._refreshActiveStopVisuals();
                }
            },

            // Toggle `.active` on library swatches matching the current color's key,
            // across every registered library container.
            _updateActiveSwatches() {
                if (!this.libraryContainers.length) return;
                const current = this.isGradient
                    ? this.toFormattedString()
                    : (() => {
                        const {r,g,b} = this.toRgb();
                        return rgbToHex8(r, g, b, this.a);
                    })();
                const key = _swatchKeyOf(current);
                for (const c of this.libraryContainers) {
                    if (!c.isConnected) continue;
                    const nodes = c.querySelectorAll('[data-cp-key]');
                    for (const n of nodes) n.classList.toggle('active', key != null && n.getAttribute('data-cp-key') === key);
                }
                this._syncStopGradientDisable();
            },

            // Disable gradient library swatches when a click would apply them as a
            // stop color (can't nest gradients): a stop accordion is open, or the
            // container is inside a stop-context-menu. Dev CSS styles [disabled].
            _syncStopGradientDisable() {
                const stopIsOpen = !!this.openStop;
                for (const c of this.libraryContainers) {
                    if (!c.isConnected) continue;
                    const containerInStopMenu = !!c.closest('menu[id^="stop-context-menu"]');
                    const shouldDisable = stopIsOpen || containerInStopMenu;
                    const gradNodes = c.querySelectorAll('[data-cp-key]');
                    for (const n of gradNodes) {
                        const k = n.getAttribute('data-cp-key') || '';
                        const isGradient = k.includes('gradient(');
                        if (!isGradient) continue;
                        if (shouldDisable) n.setAttribute('disabled', '');
                        else n.removeAttribute('disabled');
                    }
                }
            },

            // ---- Recent-list commit cycle ----
            // Popover commits on close, inline on focusout past rootEl. A commit
            // pushes to Recent only if a non-library user change since baseline
            // actually changed the color. Gradient mode never commits; programmatic
            // applyColor doesn't mark a user change.

            _startCommitCycle() {
                this._recentBaseline = this._currentCommitValue();
                this._lastChangeFromLibrary = false;
                this._hasUserChange = false;
            },

            _markUserChange(fromLibrary) {
                this._hasUserChange = true;
                this._lastChangeFromLibrary = !!fromLibrary;
            },

            _currentCommitValue() {
                // Solid: canonical hex (format-independent). Gradient: full CSS string.
                try { return this.isGradient ? this.toFormattedString() : this.toHex(); }
                catch { return null; }
            },

            _tryCommitRecent() {
                if (!this._hasUserChange) return;                 // no interaction since baseline
                if (this._lastChangeFromLibrary) return;          // library picks don't count
                const current = this._currentCommitValue();
                if (!current) return;
                if (current === this._recentBaseline) return;     // no actual change
                pushRecent(current);
                // Start a fresh cycle so repeated inline commits behave correctly
                this._startCommitCycle();
            },

            // Write the current color back through the trigger's x-model setter on
            // commit. Runs even for library clicks (the user meant to assign it).
            _commitToTrigger() {
                const trigger = this.triggerBtn;
                if (!trigger || typeof trigger._cpModelSetter !== 'function') return;
                if (!this._hasUserChange) return; // nothing to persist
                const value = this._currentCommitValue();
                if (value != null) trigger._cpModelSetter(value);
            },

            async grabColor() {
                if (!window.EyeDropper) return;
                try {
                    const result = await new EyeDropper().open();
                    // Single-color op — route to Solid mode, mark a non-library change.
                    this._switchToSolidMode();
                    this._markUserChange(false);
                    this.applyColor(result.sRGBHex);
                } catch (e) { /* user cancelled */ }
            },

            // Force the picker into solid mode and activate solid controls.
            // Also updates Alpine `tab` data (if the dev uses a tab-driven layout).
            _switchToSolidMode() {
                this.pickerMode = 'solid';
                this.openStop = null;
                const rootStack = this.rootEl._x_dataStack;
                const autoStack = this._autoTabScope?._x_dataStack;
                if (rootStack && rootStack[0] && 'tab' in rootStack[0]) rootStack[0].tab = 'solid';
                else if (autoStack && autoStack[0] && 'tab' in autoStack[0]) autoStack[0].tab = 'solid';
                if (this.solidTabRefs) this._activateControls(this.solidTabRefs);
                if (this.layersContainer) this.renderLayers();
            },

            // Switch mode without touching the dev's `tab` data — library-tab
            // applies shouldn't flip the user off the Library tab.
            _setPickerMode(mode) {
                if (this.pickerMode === mode) return;
                this.pickerMode = mode;
                this.openStop = null;
                if (mode === 'solid' && this.solidTabRefs) this._activateControls(this.solidTabRefs);
                if (mode === 'gradient') this._activateControls(null);
                if (this.layersContainer) this.renderLayers();
            },

            // Setter methods (mirror .set-* modifiers)
            setHue(v) {
                this.h = v;
                this.drawCanvas(); this.updateCanvasMarker();
                this.syncToInput(); this.updateColorInput();
                if (this.isGradient) this._refreshActiveStopVisuals();
            },
            setAlpha(v) {
                this.a = Math.max(0, Math.min(1, v));
                this.syncToInput(); this.updateColorInput(); this.updateAlphaInput();
                if (this.isGradient) this._refreshActiveStopVisuals();
            },
            setAlphaValue(percent) { this.setAlpha(percent / 100); },
            setColorSpace(fmt) {
                if (!FORMATS.includes(fmt)) return;
                this.format = fmt;
                this.updateColorInput();
                this._refreshFormatLabels();
            },

            // Display label for each format (e.g. button text in a custom format dropdown)
            _formatLabel(fmt) {
                switch ((fmt || '').toLowerCase()) {
                    case 'hex': return 'Hex';
                    case 'rgb': return 'RGB';
                    case 'hsl': return 'HSL';
                    case 'oklch': return 'OKLCH';
                    default: return fmt || '';
                }
            },

            // Sync registered format-label elements and toggle `active` on each
            // format-choice element for the current format.
            _refreshFormatLabels() {
                const current = this.format;
                const label = this._formatLabel(current);
                for (const el of this.formatLabelEls) {
                    if (!el || !el.isConnected) continue;
                    if (el.textContent !== label) el.textContent = label;
                }
                for (const { el, fmt } of this.formatChoiceEls) {
                    if (!el || !el.isConnected) continue;
                    el.classList.toggle('active', fmt === current);
                }
            },
            setColorValue(str) {
                if (this.setFromString(str)) {
                    this.drawCanvas(); this.updateCanvasMarker(); this.updateSliders();
                    this.updateAlphaInput(); this.syncToInput();
                    if (this.isGradient) this._refreshActiveStopVisuals();
                }
            },
            setAngle(i, degrees) {
                const layer = this.layers[i]; if (!layer) return;
                layer.angle = ((degrees % 360) + 360) % 360;
                this._refreshLayerVisuals(i);
                this.syncToInput();
            },
            setGradientValue(cssString) {
                // Edits don't parse back into layers; plugin writes the CSS var for the swatch.
                if (this.triggerBtn) this.triggerBtn.style.setProperty('--color-picker-swatch', cssString);
            },

            // ---- Sync / render ----

            syncToInput() {
                const swatchVal = this.toSwatchColor();
                if (this.hiddenInput) {
                    // Native <input type=color> only accepts #rrggbb; hidden inputs
                    // get the full CSS string so gradients/non-hex round-trip losslessly.
                    const isNativeColorInput = this.hiddenInput.type === 'color';
                    this.hiddenInput.value = isNativeColorInput ? this.toHex() : swatchVal;
                    this.hiddenInput.dispatchEvent(new Event('input', { bubbles: true }));
                    this.hiddenInput.dispatchEvent(new Event('change', { bubbles: true }));
                }
                if (this.triggerBtn) this.triggerBtn.style.setProperty('--color-picker-swatch', swatchVal);
                this.updateGradientValue();
                this._updateActiveSwatches();
                this._refreshFormatLabels();

                // Bump reactive version — $colorpicker(id).* readers re-run (lazily).
                this.snapshot.version++;
            },

            syncUI() {
                this.drawCanvas();
                this.updateSliders();
                this.updateColorInput();
                this.updateAlphaInput();
                this.updateCanvasMarker();
            },

            drawCanvas() {
                const canvas = this.activeControls?.canvas;
                if (!canvas) return;
                const rect = canvas.getBoundingClientRect();
                if (rect.width <= 0) return; // not visible; ResizeObserver redraws later
                let dimsChanged = false;
                if (canvas.width !== rect.width)  { canvas.width  = rect.width;  dimsChanged = true; }
                if (canvas.height !== rect.height) { canvas.height = rect.height; dimsChanged = true; }
                // Skip repaint if hue and dims unchanged (setting dims clears pixels).
                if (!dimsChanged && canvas._cpLastHue === this.h) return;
                drawSvCanvas(canvas, this.h);
                canvas._cpLastHue = this.h;
            },

            updateSliders() {
                const ac = this.activeControls; if (!ac) return;
                if (ac.hueSlider && document.activeElement !== ac.hueSlider) ac.hueSlider.value = this.h;
                if (ac.alphaSlider && document.activeElement !== ac.alphaSlider) {
                    ac.alphaSlider.value = Math.round(this.a * 100);
                    const {r,g,b} = this.toRgb();
                    ac.alphaSlider.style.setProperty('--color-picker-alpha', `rgb(${r},${g},${b})`);
                }
            },

            updateCanvasMarker() {
                const reticle = this.activeControls?.reticle; if (!reticle) return;
                reticle.style.left = this.s + '%';
                reticle.style.top = (100 - this.v) + '%';
            },

            updateColorInput() {
                const ac = this.activeControls; if (!ac) return;
                if (ac.colorInput && document.activeElement !== ac.colorInput) ac.colorInput.value = this.toActiveColorString();
                if (ac.formatSelect && ac.formatSelect.value !== this.format) ac.formatSelect.value = this.format;
            },

            updateAlphaInput() {
                const ac = this.activeControls; if (!ac) return;
                if (ac.alphaInput && document.activeElement !== ac.alphaInput) ac.alphaInput.value = Math.round(this.a * 100);
            },

            updateGradientValue() {
                for (const ta of this.gradientValueInputs) {
                    if (document.activeElement === ta) continue;
                    ta.value = buildFullGradientString(this.layers);
                }
            },

            // ---- Library rendering ----
            //
            // Templates nest as group > palette > swatch:
            //   <template x-colorpicker.library>
            //     <template x-colorpicker.library-group>          <!-- scope: group -->
            //       <template x-colorpicker.library-palette>     <!-- scope: palette -->
            //         <template x-colorpicker.library-swatch>    <!-- scope: swatch -->
            //         </template>
            //       </template>
            //     </template>
            //   </template>
            //
            // Each inner <template> is replaced in place by clones. Flat groups (Recent)
            // are auto-wrapped as one unnamed palette so nesting works uniformly.

            renderLibrary() {
                if (this._libraryEffectBound) return;
                this._libraryEffectBound = true;
                if (!this.libraryContainers.length) return;
                // Containers share one data source; use the first for scope eval.
                const evalHost = this.libraryContainers[0];

                if (this.libraryRootValue && window.Alpine?.effect && window.Alpine?.evaluateLater) {
                    // Explicit expression — bypass discovery, re-render on dep change.
                    const evalFn = Alpine.evaluateLater(evalHost, this.libraryRootValue);
                    this._effects.push(Alpine.effect(() => {
                        evalFn(v => { this._libraryResolvedData = v; this._doRenderLibrary(); });
                    }));
                } else if (window.Alpine?.effect) {
                    // Zero-config — scan $x.manifest.data for `colorpicker:`-flagged
                    // entries, collect their $x.<name> values, merge in declaration
                    // order. Runs synchronously in the effect so Alpine tracks all deps.
                    // Eval against document.body so $x magic is in scope (popover content
                    // may be detached).
                    const evalCtx = document.body;

                    // The data plugin REPLACES the $x.<source> proxy on load rather than
                    // mutating, which Alpine.effect can't catch by property tracking — so a
                    // short poller re-reads until loaded. Re-render only when serialized
                    // content changed (else each tick rebuilds the whole library, thrashing
                    // the DOM and invalidating x-dropdown.context id lookups mid-flight).
                    const keyOf = (names, collected) => {
                        // Recent list is in the key (and read here for reactivity) so
                        // push/removeRecent fire the effect and change the key.
                        const recentKey = _recentStore.list.slice(0, _recentMax).join(',');
                        try { return recentKey + '#' + names.join('|') + '::' + JSON.stringify(collected); }
                        catch { return recentKey + '#' + names.join('|') + '::[unserializable]'; }
                    };
                    const readSources = () => {
                        // Two discovery paths: (1) preferred top-level manifest
                        // "colorpicker" pointer naming normal data sources; (2) legacy
                        // `colorpicker` key flagged on the data entry itself (back-compat).
                        const names = [];
                        try {
                            const ptr = (window.ManifestUI?._eval ? (x) => window.ManifestUI._eval(x) : (x) => Alpine.evaluate(evalCtx, x))('$x && $x.manifest && $x.manifest.colorpicker');
                            if (typeof ptr === 'string' && ptr) names.push(ptr);
                            else if (Array.isArray(ptr)) ptr.forEach(n => { if (typeof n === 'string' && n) names.push(n); });
                        } catch {}
                        let dataMap = null;
                        try { dataMap = (window.ManifestUI?._eval ? (x) => window.ManifestUI._eval(x) : (x) => Alpine.evaluate(evalCtx, x))('$x && $x.manifest && $x.manifest.data'); } catch {}
                        if (dataMap && typeof dataMap === 'object') {
                            for (const name of Object.keys(dataMap)) {
                                if (name.startsWith('$') || name.startsWith('_')) continue;
                                if (name === 'valueOf' || name === 'toString' || name === 'contentType') continue;
                                if (names.includes(name)) continue;
                                const entry = dataMap[name];
                                if (entry && typeof entry === 'object' && !Array.isArray(entry)
                                    && entry.colorpicker !== undefined) {
                                    names.push(name);
                                }
                            }
                        }
                        const collected = names.map(name => {
                            try { return (window.ManifestUI?._eval ? (x) => window.ManifestUI._eval(x) : (x) => Alpine.evaluate(evalCtx, x))('$x.' + name); } catch { return null; }
                        });
                        const ready = names.length === 0 || collected.every(src => {
                            if (!src || typeof src !== 'object') return false;
                            return Object.keys(src).some(k => !k.startsWith('$')
                                && !k.startsWith('_')
                                && k !== 'contentType'
                                && k !== 'valueOf' && k !== 'toString');
                        });
                        return { names, collected, ready };
                    };
                    const runDiscovery = () => {
                        const { names, collected, ready } = readSources();
                        const key = keyOf(names, collected);
                        if (key !== this._libraryDiscoveredKey) {
                            this._libraryDiscoveredKey = key;
                            this._libraryDiscoveredData = collected;
                            this._doRenderLibrary();
                            // A late-loading `_ui` source won't change $locale — re-localize here.
                            this._applyUi(this.rootEl);
                        }
                        return ready;
                    };

                    // Reactive deps trigger re-runs on locale switch / manifest load.
                    this._effects.push(Alpine.effect(() => {
                        try { (window.ManifestUI?._eval ? (x) => window.ManifestUI._eval(x) : (x) => Alpine.evaluate(evalCtx, x))('typeof $locale !== "undefined" && $locale.current'); } catch {}
                        try { (window.ManifestUI?._eval ? (x) => window.ManifestUI._eval(x) : (x) => Alpine.evaluate(evalCtx, x))('$x && $x.manifest && $x.manifest._loadedFrom'); } catch {}
                        runDiscovery();
                        // Re-localize the whole picker on locale switch.
                        this._applyUi(this.rootEl);
                        // Poll (150ms) only until data is ready; skips re-render when unchanged.
                        if (!this._libraryPollTimer) {
                            let attempts = 0;
                            this._libraryPollTimer = setInterval(() => {
                                attempts++;
                                if (runDiscovery() || attempts > 80) {  // max ~12s
                                    clearInterval(this._libraryPollTimer);
                                    this._libraryPollTimer = null;
                                }
                            }, 150);
                        }
                    }));
                } else {
                    this._doRenderLibrary();
                }
            },

            _resolveLibraryGroups() {
                let groups;
                if (this.libraryRootValue) {
                    let data = this._libraryResolvedData;
                    if (data == null
                        || (Array.isArray(data) && data.length === 0)
                        || (typeof data === 'object' && !Array.isArray(data) && _cleanLibraryEntries(data).length === 0)) {
                        data = buildDefaultLibrary();
                    }
                    groups = normalizeLibraryInput(data);
                    const totalSwatches = groups.reduce((n, g) => n + (g.colors?.length || 0)
                        + (g.palettes?.reduce((m, p) => m + (p.colors?.length || 0), 0) || 0), 0);
                    if (totalSwatches === 0) groups = normalizeLibraryInput(buildDefaultLibrary());
                } else {
                    groups = composeLibraryFromSources(this._libraryDiscoveredData || []);
                }
                // Resolve $x/${...} references in group/palette/swatch names (reactive
                // reads register deps → locale switches re-render).
                return _resolveLibraryRefs(groups);
            },

            // Render ONE container (new post-mount container, e.g. a layer clone's
            // library div) without tearing down others' x-dropdown.context timers.
            _renderIntoContainer(container) {
                if (!container || !container.isConnected) return;
                // Runtime-regenerated: the prerenderer empties stamped containers
                // at serialize (this method rebuilds them from scratch at boot).
                container.setAttribute('data-mnfst-generated', '');
                const groups = this._resolveLibraryGroups();
                const layoutTpl = this.libraryTemplate || _defaultLibraryLayoutTpl;
                container.innerHTML = '';
                container.appendChild(layoutTpl.content.cloneNode(true));
                const groupTpl = container.querySelector('template[x-colorpicker\\.library-group]');
                if (groupTpl) {
                    const parent = groupTpl.parentNode;
                    for (const g of groups) parent.insertBefore(renderLibraryGroup(groupTpl, g), groupTpl);
                    groupTpl.remove();
                } else {
                    for (const g of groups) container.appendChild(renderDefaultGroup(g));
                }
                if (window.Alpine?.initTree) Alpine.initTree(container);
                // Localize default chrome inside freshly-cloned swatches (Recent's
                // "Remove" context-menu item).
                this._applyUi(container);
                // Newly-rendered swatches need active + gradient-disable state applied.
                this._updateActiveSwatches();
            },

            _doRenderLibrary() {
                if (!this.libraryContainers.length) return;
                // Prune disconnected containers (removed by gradient layer re-render etc.)
                this.libraryContainers = this.libraryContainers.filter(c => c.isConnected);
                for (const container of this.libraryContainers) this._renderIntoContainer(container);
                // Active-class pass across all rendered swatches
                this._updateActiveSwatches();
            },

            _activateControls(refs) {
                this.activeControls = refs || null;
                if (refs) this.syncUI();
            },

            _refreshLayerVisuals(li) {
                const clone = this._getLayerClone(li);
                if (!clone) return;
                const bar = findInClone(clone, 'layer-stops-bar');
                if (bar) this._updateStopBarPreview(bar, this.layers[li]);
            },

            _refreshActiveStopVisuals() {
                const clone = this._getLayerClone(this.activeLayerIndex);
                if (!clone) return;
                const bar = findInClone(clone, 'layer-stops-bar');
                if (bar) this._updateStopBarPreview(bar, this.activeLayer());
                const handle = bar?.querySelectorAll('[data-cp-stop-handle]')[this.activeStopIndex];
                if (handle) handle.style.backgroundColor = colorToRgba(this.activeStop().color);
            },

            _updateStopBarPreview(barEl, layer) {
                const preview = layer.stops.slice().sort((a,b) => a.position - b.position)
                    .map(s => `${colorToRgba(s.color)} ${s.position}%`).join(', ');
                barEl.style.background = `linear-gradient(to right, ${preview})`;
            },

            _getLayerClone(li) {
                if (!this.layersContainer) return null;
                return this.layersContainer.querySelectorAll(':scope > [data-cp-layer-clone]')[li] || null;
            },

            // Resolve default-menu chrome text (fallbacks + project `_ui` overrides)
            // and stamp onto a cloned default-template subtree. No-op for custom templates.
            _applyUi(scopeEl) {
                if (!scopeEl || !window.ManifestUI) return;
                let ui;
                try { ui = _deepResolveUiRefs(window.ManifestUI.resolve('colorpicker', UI_FALLBACK)); }
                catch { ui = UI_FALLBACK; }
                _applyDefaultUiText(scopeEl, ui);
            },

            // ---- Layer rendering ----

            renderLayers() {
                if (!this.layersContainer) return;

                // Clamp openStop
                if (this.openStop) {
                    const L = this.layers[this.openStop.layerIndex];
                    if (!L || !L.stops[this.openStop.stopIndex]) this.openStop = null;
                }

                // Clear existing clones
                this.layersContainer.querySelectorAll(':scope > [data-cp-layer-clone]').forEach(el => el.remove());

                // Get or synthesize layer template (parsed ONCE, cloned per layer)
                const layerTpl = this.layerTemplate || _defaultLayerTpl;

                let pendingActivation = null;

                this.layers.forEach((layer, li) => {
                    const frag = layerTpl.content.cloneNode(true);
                    const root = frag.firstElementChild;
                    if (!root) return;

                    root.setAttribute('data-cp-layer-clone', '');
                    root.setAttribute('data-gradient-type', layer.type);
                    root._cpLayerIndex = li;

                    // Expose layerType / layerIndex / layerCount to the clone's Alpine
                    // scope for reactive :class / :disabled bindings.
                    root.setAttribute('x-data', '{ '
                        + 'layerType: ' + JSON.stringify(layer.type) + ', '
                        + 'layerIndex: ' + li + ', '
                        + 'layerCount: ' + this.layers.length
                        + ' }');

                    // Uniquify x-dropdown IDs so per-layer dropdowns don't collide.
                    uniquifyDropdownIdsIn(root, this.pickerUid + '-layer-' + li);

                    // Render stops bar content
                    const bar = findInClone(root, 'layer-stops-bar');
                    if (bar) this._renderStopBar(bar, layer, li);

                    // Set initial angle input value
                    const angleInput = findInClone(root, 'set-angle');
                    if (angleInput) angleInput.value = layer.angle;

                    // Populate accordion solid panel if this is the open stop's layer
                    const nestedSolidInstance = findInClone(root, 'solid');
                    if (nestedSolidInstance && this.openStop && this.openStop.layerIndex === li) {
                        const refs = this._mountSolidInstance(nestedSolidInstance);
                        if (refs) pendingActivation = refs;
                    }

                    this.layersContainer.appendChild(root);

                    this._applyUi(root);

                    // Let Alpine process the clone (x-dropdown, x-icon, nested x-colorpicker).
                    if (window.Alpine?.initTree) {
                        requestAnimationFrame(() => Alpine.initTree(root));
                    }
                });

                if (pendingActivation) this._activateControls(pendingActivation);
                else if (this.isGradient) this._activateControls(null);
            },

            _renderStopBar(barEl, layer, layerIndex) {
                barEl.innerHTML = '';
                this._updateStopBarPreview(barEl, layer);

                // Drop-to-add-stop on bar click (non-handle clicks)
                barEl.onclick = (e) => {
                    if (e.target.hasAttribute('data-cp-stop-handle')) return;
                    const rect = barEl.getBoundingClientRect();
                    this.addStop(layerIndex, Math.round(((e.clientX - rect.left) / rect.width) * 100));
                };

                layer.stops.forEach((stop, si) => {
                    const handle = document.createElement('div');
                    handle.className = 'stop-handle';
                    handle.setAttribute('data-cp-stop-handle', '');
                    handle.style.left = stop.position + '%';
                    handle.style.backgroundColor = colorToRgba(stop.color);
                    // .active = this stop's accordion is open
                    if (this.openStop && this.openStop.layerIndex === layerIndex && this.openStop.stopIndex === si) {
                        handle.classList.add('active');
                    }

                    let dragging = false, startX = 0, moved = false, cachedBarRect = null;
                    const self = this;
                    const applyDrag = (e) => {
                        if (!cachedBarRect) cachedBarRect = barEl.getBoundingClientRect();
                        const rect = cachedBarRect;
                        stop.position = Math.max(0, Math.min(100, Math.round(((e.clientX - rect.left) / rect.width) * 100)));
                        handle.style.left = stop.position + '%';
                        self._updateStopBarPreview(barEl, layer);
                        self.syncToInput();
                    };
                    const throttledDrag = rafThrottle(applyDrag);
                    handle.addEventListener('pointerdown', (e) => {
                        if (e.button !== 0) return;
                        e.stopPropagation();
                        self.selectStop(layerIndex, si);
                        // .active is set by the re-render after toggleStop — don't preempt it.
                        dragging = true; moved = false; startX = e.clientX;
                        cachedBarRect = barEl.getBoundingClientRect();
                        handle.setPointerCapture(e.pointerId);
                    });
                    handle.addEventListener('pointermove', (e) => {
                        if (!dragging) return;
                        if (Math.abs(e.clientX - startX) > 3) moved = true;
                        if (moved) throttledDrag(e);
                    });
                    handle.addEventListener('pointerup', () => {
                        // Only act on a real left-drag session. Right-click never sets
                        // dragging, so bailing here keeps its context menu from being
                        // destroyed by a stray toggleStop() re-render.
                        if (!dragging) return;
                        const wasMoved = moved;
                        dragging = false; moved = false; cachedBarRect = null;
                        if (!wasMoved) self.toggleStop(layerIndex, si);
                    });
                    barEl.appendChild(handle);
                });
            },

            // ---- Solid instance mounting ----

            _mountSolidInstance(containerEl) {
                if (!containerEl) return null;
                containerEl.innerHTML = '';
                const source = this.solidTemplate || _defaultSolidTpl;
                const frag = source.content.cloneNode(true);
                // Uniquify x-dropdown menu ids so two pickers don't share a popover.
                uniquifyDropdownIdsIn(frag, this.pickerUid + '-solid');
                containerEl.appendChild(frag);

                this._applyUi(containerEl);

                const refs = this._collectSolidRefs(containerEl);
                this._wireSolidControls(refs);

                // Let Alpine process any x-* directives in the mounted content
                if (window.Alpine?.initTree) {
                    requestAnimationFrame(() => Alpine.initTree(containerEl));
                }

                return refs;
            },

            // Mount the full gradient panel (dev template or default) into a container.
            _mountGradientInstance(containerEl) {
                if (!containerEl) return;
                containerEl.innerHTML = '';
                const source = this.gradientTemplate || _defaultGradientTpl;
                const frag = source.content.cloneNode(true);
                containerEl.appendChild(frag);

                // Alpine processes the inner x-colorpicker.* directives, which register
                // with THIS state via ancestor traversal.
                if (window.Alpine?.initTree) Alpine.initTree(containerEl);
            },

            _collectSolidRefs(containerEl) {
                return {
                    wrapper: containerEl.querySelector('.canvas-wrapper')
                             || findInClone(containerEl, 'set-canvas')?.parentElement,
                    canvas: findInClone(containerEl, 'set-canvas'),
                    reticle: containerEl.querySelector('.color-reticle'),
                    hueSlider: findInClone(containerEl, 'set-hue'),
                    alphaSlider: findInClone(containerEl, 'set-alpha'),
                    colorInput: findInClone(containerEl, 'set-color-value'),
                    alphaInput: findInClone(containerEl, 'set-alpha-value'),
                    formatSelect: findInClone(containerEl, 'set-color-space'),
                };
            },

            _wireSolidControls(refs) {
                const self = this;

                // Canvas pointer + resize-driven redraw
                if (refs.canvas && refs.wrapper) {
                    let dragging = false;
                    let cachedRect = null;
                    const pick = (e) => {
                        // Rect cached during drag, invalidated on pointerdown.
                        if (!cachedRect) cachedRect = refs.canvas.getBoundingClientRect();
                        const rect = cachedRect;
                        self.s = Math.max(0, Math.min(100, ((e.clientX - rect.left) / rect.width) * 100));
                        self.v = Math.max(0, Math.min(100, (1 - (e.clientY - rect.top) / rect.height) * 100));
                        self.syncToInput(); self.updateSliders(); self.updateColorInput(); self.updateCanvasMarker();
                        if (self.isGradient) self._refreshActiveStopVisuals();
                    };
                    const throttledPick = rafThrottle(pick);
                    refs.wrapper.addEventListener('pointerdown', (e) => {
                        dragging = true;
                        cachedRect = refs.canvas.getBoundingClientRect();
                        refs.wrapper.setPointerCapture(e.pointerId);
                        self._markUserChange(false);
                        pick(e); // immediate on first click
                    });
                    refs.wrapper.addEventListener('pointermove', (e) => { if (dragging) throttledPick(e); });
                    refs.wrapper.addEventListener('pointerup', () => { dragging = false; cachedRect = null; });

                    const ro = new ResizeObserver(() => {
                        if (self.activeControls?.canvas !== refs.canvas) return;
                        const r = refs.canvas.getBoundingClientRect();
                        if (r.width > 0 && r.height > 0) { self.drawCanvas(); self.updateCanvasMarker(); }
                    });
                    ro.observe(refs.canvas);
                    self._observers.push(ro);
                }

                if (refs.hueSlider) {
                    refs.hueSlider.min = 0; refs.hueSlider.max = 360; refs.hueSlider.step = 1;
                    refs.hueSlider.addEventListener('input', () => {
                        self._markUserChange(false);
                        self.setHue(parseFloat(refs.hueSlider.value));
                    });
                }

                if (refs.alphaSlider) {
                    refs.alphaSlider.min = 0; refs.alphaSlider.max = 100; refs.alphaSlider.step = 1;
                    refs.alphaSlider.addEventListener('input', () => {
                        self._markUserChange(false);
                        self.setAlpha(parseFloat(refs.alphaSlider.value) / 100);
                    });
                }

                if (refs.colorInput) {
                    refs.colorInput.addEventListener('input', () => {
                        self._markUserChange(false);
                        self.setColorValue(refs.colorInput.value);
                    });
                    refs.colorInput.addEventListener('blur', () => { refs.colorInput.value = self.toActiveColorString(); });
                }

                if (refs.alphaInput) {
                    refs.alphaInput.addEventListener('input', () => {
                        const v = parseFloat(refs.alphaInput.value);
                        if (!isNaN(v)) {
                            self._markUserChange(false);
                            self.setAlphaValue(v);
                        }
                    });
                }

                if (refs.formatSelect) {
                    refs.formatSelect.addEventListener('change', () => self.setColorSpace(refs.formatSelect.value));
                }
            },

            // ---- Picker mount (after all children registered) ----

            mount() {
                // No declared UI (templates alone don't count) → inject the default UI.
                const noDeclared = !this.solidTemplate && !this.layerTemplate && !this.gradientTemplate
                    && this.solidInstances.length === 0 && this.gradientInstances.length === 0
                    && !this.layersContainer && this.gradientValueInputs.length === 0
                    && !this.libraryContainers.length;
                const hasNonTemplateChildren = [...this.rootEl.children].some(c => c.tagName !== 'TEMPLATE');
                if (noDeclared && !hasNonTemplateChildren) {
                    this._injectDefaultUI();
                }

                // Auto-popovers register before the swatch hook sets x-dropdown on the
                // trigger, so the early lookup misses. Re-query now that wiring's done.
                if (!this.triggerBtn && this.rootEl.id) {
                    this.triggerBtn = document.querySelector(`[x-dropdown="${this.rootEl.id}"]`);
                }

                // Init from the first source with a real value (matches the swatch-click
                // retarget priority so value reads are correct from first paint):
                //   1. trigger x-model getter  2. trigger's hidden input
                //   3. trigger `value` attr    4. container hidden input  5. '#000000'
                let initVal = '';
                const tb = this.triggerBtn;
                if (tb) {
                    if (tb._cpModelGetter) {
                        tb._cpModelGetter(v => { if (typeof v === 'string' && v.length) initVal = v; });
                    }
                    if (!initVal && tb._cpHiddenInput && tb._cpHiddenInput.value) initVal = tb._cpHiddenInput.value;
                    if (!initVal && tb.getAttribute('value')) initVal = tb.getAttribute('value');
                }
                if (!initVal && this.hiddenInput) initVal = this.hiddenInput.value;
                this.setFromString(initVal || '#000000');

                // Seed trigger swatch CSS var so border-color paints before interaction.
                if (this.triggerBtn) this.triggerBtn.style.setProperty('--color-picker-swatch', this.toSwatchColor());

                // Mount all solid-panel instances (Solid tab + any others)
                let firstSolidRefs = null;
                for (const inst of this.solidInstances) {
                    const refs = this._mountSolidInstance(inst);
                    if (refs && !firstSolidRefs) firstSolidRefs = refs;
                }
                this.solidTabRefs = firstSolidRefs;

                // Mount gradient-panel instances (registers gradient-layers /
                // layer-options / set-gradient-value with this state).
                for (const inst of this.gradientInstances) this._mountGradientInstance(inst);

                // Render gradient layers (only if a container is declared)
                if (this.layersContainer) this.renderLayers();

                // Initial mode based on Alpine `tab` data, if present
                this._syncPickerModeFromTab();

                // Activate controls based on mode
                if (!this.isGradient) this._activateControls(this.solidTabRefs);

                // Wire click-based tab watcher (root + auto-injected wrapper)
                this.rootEl.addEventListener('click', () => {
                    requestAnimationFrame(() => this._syncPickerModeFromTab());
                });

                // Initial sync
                this.syncToInput();

                if (this.libraryContainers.length) this.renderLibrary();

                // ---- Recent-list commit wiring ----
                // Seed the baseline; popover pickers re-seed on toggle→open.
                this._startCommitCycle();

                // Broad user-interaction detector — any pointerdown/input marks the cycle
                // touched (covers all controls). Library picks flagged by scope ancestry.
                this.rootEl.addEventListener('pointerdown', (e) => {
                    const fromLibrary = !!e.target.closest('[x-data*="swatch:"]');
                    this._markUserChange(fromLibrary);
                });
                this.rootEl.addEventListener('input', () => {
                    this._markUserChange(false);
                });

                if (this.rootEl.hasAttribute('popover')) {
                    // Popover: open/close are the commit boundaries
                    this.rootEl.addEventListener('toggle', (e) => {
                        if (e.newState === 'open')  this._startCommitCycle();
                        if (e.newState === 'closed') {
                            // Commit to trigger FIRST — _tryCommitRecent resets the
                            // user-change flag, which would short-circuit _commitToTrigger.
                            this._commitToTrigger();
                            this._tryCommitRecent();
                        }
                    });
                } else {
                    // Inline: commit when focus leaves the picker
                    this.rootEl.addEventListener('focusout', (e) => {
                        const moved = e.relatedTarget;
                        if (!moved || !this.rootEl.contains(moved)) {
                            this._commitToTrigger();
                            this._tryCommitRecent();
                        }
                    });
                }

                // Register in the global registry so $colorpicker(id) bindings resolve
                if (this.rootEl.id) _pickerRegistry[this.rootEl.id] = this.api;

                // Mark complete so the `library` directive handler knows to render into
                // any newly-registered containers (e.g., gradient layer library menus).
                this._mounted = true;
            },

            _injectDefaultUI() {
                this.rootEl.innerHTML = '';
                this.rootEl.appendChild(_defaultFullUiTpl.content.cloneNode(true));

                // Filter / reorder tabs and panels per `allowedPanels` (set on the
                // root state when the directive expression is a panel-list array).
                // No allowedPanels → render all three in their default order.
                const allowed = this.allowedPanels;
                if (allowed && allowed.length) {
                    const wrapper = this.rootEl.firstElementChild;
                    const tabBar = wrapper?.querySelector('[data-cp-tabs]');
                    // Remove tab buttons not in allowed; reorder the rest in `allowed` order
                    if (tabBar) {
                        const tabBtns = Array.from(tabBar.querySelectorAll('[data-cp-tab]'));
                        for (const b of tabBtns) {
                            if (!allowed.includes(b.getAttribute('data-cp-tab'))) b.remove();
                        }
                        for (const name of allowed) {
                            const b = tabBar.querySelector(`[data-cp-tab="${name}"]`);
                            if (b) tabBar.appendChild(b);
                        }
                        // Single panel → no tabs needed, drop the bar entirely
                        if (allowed.length === 1) tabBar.remove();
                    }
                    // Remove panel containers not in allowed; reorder the rest
                    const panels = Array.from(wrapper?.querySelectorAll('[data-cp-panel]') || []);
                    for (const p of panels) {
                        if (!allowed.includes(p.getAttribute('data-cp-panel'))) p.remove();
                    }
                    // Reset the initial `tab` x-data to the first allowed panel and
                    // strip x-show so the lone panel always renders when there's no tab bar.
                    if (wrapper.hasAttribute('x-data')) {
                        wrapper.setAttribute('x-data', `{ tab: '${allowed[0]}' }`);
                    }
                    if (allowed.length === 1) {
                        const lone = wrapper.querySelector(`[data-cp-panel="${allowed[0]}"]`);
                        if (lone) lone.removeAttribute('x-show');
                    }
                }

                // Localize before initTree so x-tooltip caches the resolved label.
                this._applyUi(this.rootEl);

                // initTree fires the injected x-* directives, registering the templates
                // and instances against THIS state via ancestor traversal.
                if (window.Alpine?.initTree) {
                    Alpine.initTree(this.rootEl);
                }
                // Stash the auto-injected tab wrapper for _syncPickerModeFromTab.
                this._autoTabScope = this.rootEl.firstElementChild;
            },

            _syncPickerModeFromTab() {
                const rootTab = this.rootEl._x_dataStack?.[0]?.tab;
                const autoTab = this._autoTabScope?._x_dataStack?.[0]?.tab;
                const tab = rootTab || autoTab;
                if (!tab) return;
                // Only Solid/Gradient tabs drive edit mode; Library preserves it (else
                // opening Library mid-gradient would demote to solid).
                let newMode = null;
                if (tab === 'gradient') newMode = 'gradient';
                else if (tab === 'solid') newMode = 'solid';
                if (!newMode || newMode === this.pickerMode) return;
                this.pickerMode = newMode;
                if (this.isGradient) {
                    this.renderLayers();
                    if (!this.openStop) this._activateControls(null);
                } else {
                    this.openStop = null;
                    this._activateControls(this.solidTabRefs);
                }
                this.syncToInput();
            },
        };

        // ---- Public API exposed via $colorpicker magic ----

        // track() reads snapshot.version to register a reactive dep; syncToInput
        // bumps it, re-running bound effects. Zero computation if nothing is bound.
        const track = () => state.snapshot.version;
        state.api = {
            // Reactive reads — lazily computed on demand
            get hex()        { track(); return state.toHex(); },
            get formatted()  { track(); return state.toActiveColorString(); },
            get css()        { track(); return state.toFormattedString(); },
            get h()          { track(); return state.h; },
            get s()          { track(); return state.s; },
            get v()          { track(); return state.v; },
            get a()          { track(); return state.a; },
            get format()     { track(); return state.format; },
            get pickerMode() { track(); return state.pickerMode; },

            // Default string coercion → current CSS value (e.g. x-text or :style
            // interpolation of $colorpicker('id') without naming a property).
            [Symbol.toPrimitive]() { track(); return state.toFormattedString(); },
            toString()             { track(); return state.toFormattedString(); },
            valueOf()              { track(); return state.toFormattedString(); },

            // Non-reactive references (direct state)
            get layers() { return state.layers; },
            get activeLayer() { return state.activeLayer(); },
            get activeStop() { return state.activeStop(); },
            get activeLayerIndex() { return state.activeLayerIndex; },
            get activeStopIndex() { return state.activeStopIndex; },
            get openStop() { return state.openStop; },

            // Actions (mirror `.action` modifiers)
            addLayer: () => state.addLayer(),
            addLayerAbove: (i) => state.addLayerAt(i ?? state.activeLayerIndex, 'above'),
            addLayerBelow: (i) => state.addLayerAt(i ?? state.activeLayerIndex, 'below'),
            moveLayerUp: (i) => state.moveLayer(i ?? state.activeLayerIndex, -1),
            moveLayerDown: (i) => state.moveLayer(i ?? state.activeLayerIndex, +1),
            duplicateLayer: (i) => state.duplicateLayer(i ?? state.activeLayerIndex),
            removeLayer: (i) => state.removeLayer(i ?? state.activeLayerIndex),
            flipLayer: (i) => state.flipLayer(i ?? state.activeLayerIndex),
            rotateLayer: (i) => state.rotateLayer(i ?? state.activeLayerIndex),
            duplicateStop: (li, si) => state.duplicateStop(li ?? state.activeLayerIndex, si ?? state.activeStopIndex),
            deleteStop: (li, si) => state.deleteStop(li ?? state.activeLayerIndex, si ?? state.activeStopIndex),
            addStop: (li, pos) => state.addStop(li ?? state.activeLayerIndex, pos),
            setGradientType: (i, type) => state.setGradientType(i ?? state.activeLayerIndex, type),
            applyColor: (str) => state.applyColor(str),
            grabColor: () => state.grabColor(),

            // Setters (mirror `.set-*` modifiers)
            setHue: (v) => state.setHue(v),
            setAlpha: (v) => state.setAlpha(v),
            setAlphaValue: (percent) => state.setAlphaValue(percent),
            setColorSpace: (fmt) => state.setColorSpace(fmt),
            setColorValue: (str) => state.setColorValue(str),
            setAngle: (i, deg) => state.setAngle(i ?? state.activeLayerIndex, deg),
            setGradientValue: (str) => state.setGradientValue(str),

            // Selection / state helpers
            selectStop: (li, si) => state.selectStop(li, si),
            toggleStop: (li, si) => state.toggleStop(li, si),
            setFromString: (str) => state.setFromString(str),
            toFormattedString: () => state.toFormattedString(),
            toHex: () => state.toHex(),

            // Library helpers (global to the plugin; same for every picker)
            get recent() { return _recentStore.list; },
            clearRecent: () => clearRecent(),
            removeRecent: (v) => removeRecent(v),
            pushRecent: (v) => pushRecent(v),
            get presets() { return { tailwind: buildTailwindPreset(), ios: buildIosPreset() }; },
        };

        return state;
    }

    // ---- Helpers for finding in-clone elements ----

    function findInClone(root, modifier) {
        // Match any `x-colorpicker.<modifier>` (possibly with additional modifiers or a value)
        const attrName = 'x-colorpicker.' + modifier;
        if (root.hasAttribute && root.hasAttribute(attrName)) return root;
        return root.querySelector(`[${cssEscapeAttr(attrName)}]`);
    }

    function cssEscapeAttr(name) {
        return name.replace(/\./g, '\\.');
    }

    // Rewrite x-dropdown* triggers + matching <menu id> in a clone so clones don't
    // share popover IDs.
    function uniquifyDropdownIdsIn(root, suffix) {
        const attrs = ['x-dropdown', 'x-dropdown.context', 'x-dropdown.hover'];
        for (const attr of attrs) {
            const selector = '[' + attr.replace(/\./g, '\\.') + ']';
            const triggers = root.querySelectorAll(selector);
            for (const trigger of triggers) {
                const original = trigger.getAttribute(attr);
                if (!original || /[`${}]/.test(original)) continue; // skip Alpine template literals
                // Only rewrite if we can find the target menu INSIDE this clone
                let menu = null;
                try { menu = root.querySelector('#' + CSS.escape(original)); } catch {}
                if (!menu) continue;
                const newId = original + '--' + suffix;
                trigger.setAttribute(attr, newId);
                menu.id = newId;
            }
        }
    }

    // Coalesce rapid-fire calls into at most one per animation frame; latest args win.
    function rafThrottle(fn) {
        let scheduled = false;
        let lastArgs;
        let lastThis;
        return function throttled(...args) {
            lastArgs = args;
            lastThis = this;
            if (scheduled) return;
            scheduled = true;
            requestAnimationFrame(() => {
                scheduled = false;
                fn.apply(lastThis, lastArgs);
            });
        };
    }

    // JSON-serialize for an Alpine x-data attribute — setAttribute doesn't decode
    // entities, so JSON is directly parseable, no escaping needed.
    function _jsonStringifyForAlpine(v) {
        try { return JSON.stringify(v); } catch { return '{}'; }
    }

    // Evaluate an expression in the scope of a given element, outside a directive context
    function evaluateLaterShim(el, expression) {
        if (!window.Alpine?.evaluateLater) {
            return (cb) => { try { cb(new Function('return ' + expression)()); } catch { cb(null); } };
        }
        return Alpine.evaluateLater(el, expression);
    }

    function findAncestorState(el) {
        let n = el;
        while (n) {
            if (n._colorpickerState) return n._colorpickerState;
            n = n.parentElement;
        }
        return null;
    }

    function findLayerContext(el) {
        let n = el;
        while (n) {
            if (n.hasAttribute && n.hasAttribute('data-cp-layer-clone')) {
                return { layerIndex: n._cpLayerIndex, cloneRoot: n };
            }
            n = n.parentElement;
        }
        return null;
    }

    // ---- Directive registration ----

    function registerPlugin() {
        if (!window.Alpine || typeof Alpine.directive !== 'function') return;

        Alpine.directive('colorpicker', (el, { modifiers, expression }, { cleanup, evaluateLater }) => {
            // Root: no modifiers
            if (!modifiers || modifiers.length === 0) {
                // <template x-colorpicker> → page-wide default; bare swatches clone
                // from it instead of auto-creating an empty popover. First wins.
                if (el.tagName === 'TEMPLATE') {
                    if (expression || el.id) {
                        // Id-keyed templates no longer supported — use an inline element
                        // with the same id, or an HTML component.
                        try { console.warn('[colorpicker] Id-keyed <template x-colorpicker> is no longer supported. Use a live inline element with the same id, or wrap the picker in an HTML component.'); } catch {}
                        return;
                    }
                    registerDefaultColorpickerTemplate(el);
                    return;
                }

                const state = createPickerState(el);
                el._colorpickerState = state;

                // Panel-list expression x-colorpicker="['solid','gradient']" —
                // filters + reorders the default UI's tabs/panels.
                state.allowedPanels = parsePanelsExpression(expression);

                // Find the form-participation input
                state.hiddenInput = el.querySelector('input[type=color], input[type=hidden]');

                // Find trigger button (x-dropdown pointing at this element's ID)
                const id = el.id;
                state.triggerBtn = id ? document.querySelector(`[x-dropdown="${id}"]`) : null;
                if (state.triggerBtn) {
                    state.triggerBtn.addEventListener('click', () => {
                        requestAnimationFrame(() => state.syncUI());
                    });
                }

                // Defer mount so child directives register first. setTimeout (not rAF)
                // so it still fires when backgrounded.
                setTimeout(() => { if (!state._destroyed) state.mount(); }, 0);

                cleanup(() => {
                    if (el.id) delete _pickerRegistry[el.id];
                    state._destroyed = true;
                    state._effects.forEach((fx) => Alpine.release(fx));
                    state._effects.length = 0;
                    state._observers.forEach((ro) => ro.disconnect());
                    state._observers.length = 0;
                    clearInterval(state._libraryPollTimer);
                    state._libraryPollTimer = null;
                    delete el._colorpickerState;
                });
                return;
            }

            // Child hook
            const role = modifiers[0];

            // Swatches trigger OUTSIDE any picker — handle before the ancestor check.
            // We assign IDs + the popover tag; x-dropdown owns popover mechanics.
            if (role === 'swatch') {
                const modelExpr = el.getAttribute('x-model');
                if (modelExpr && window.Alpine?.evaluateLater && window.Alpine?.effect) {
                    try {
                        const readFn = Alpine.evaluateLater(el, modelExpr);
                        // Reactive background preview
                        const modelEffect = Alpine.effect(() => {
                            readFn(v => {
                                if (typeof v === 'string' && v.length) {
                                    el.style.setProperty('--color-picker-swatch', v);
                                    el.setAttribute('data-cp-model-value', v);
                                }
                            });
                        });
                        cleanup(() => Alpine.release(modelEffect));
                        el._cpModelGetter = (cb) => readFn(cb);
                        // Writer: `<modelExpr> = <JSON value>` (color/gradient strings are JSON-safe).
                        el._cpModelSetter = (v) => {
                            try { Alpine.evaluate(el, `${modelExpr} = ${JSON.stringify(v)}`); } catch {}
                        };
                    } catch {}
                }

                if (el._cpSwatchWired) return; // guard against re-firing via initTree
                el._cpSwatchWired = true;

                // ---- Optional x-model binding ----
                // x-model is the swatch's source of truth: reactive background preview,
                // plus read (open) / write (close) accessors the picker uses.
                // ---- Initial color via `value` attribute ----
                // Mirrors native <input type=color>: seeds the picker on first open and
                // the swatch CSS var so border-color paints before interaction.
                const valueAttr = el.getAttribute('value');
                if (valueAttr && !el.style.getPropertyValue('--color-picker-swatch')) {
                    el.style.setProperty('--color-picker-swatch', valueAttr);
                }

                // ---- Form participation via `name` attribute ----
                // With `name=`, synthesize (or adopt) a sibling <input type=hidden>;
                // syncToInput writes the value + dispatches input/change. No name → decorative.
                const nameAttr = el.getAttribute('name');
                if (nameAttr) {
                    let hidden = el.parentElement?.querySelector?.(
                        `:scope > input[type=hidden][name="${nameAttr.replace(/"/g, '\\"')}"]`
                    );
                    if (!hidden) {
                        hidden = document.createElement('input');
                        hidden.type = 'hidden';
                        hidden.name = nameAttr;
                        hidden.value = valueAttr || '';
                        el.after(hidden);
                        el._cpSynthesizedHidden = hidden;
                    }
                    el._cpHiddenInput = hidden;
                    // Drop `name` from the button so the form doesn't submit it too.
                    if (el.tagName === 'BUTTON') el.removeAttribute('name');
                }

                cleanup(() => {
                    if (el._cpSynthesizedHidden && el._cpSynthesizedHidden.isConnected) {
                        el._cpSynthesizedHidden.remove();
                    }
                });

                const wireSwatchTo = (target) => {
                    if (!target) return;

                    // Alias the api under the swatch's id so $colorpicker('<swatch-id>')
                    // tracks the right key (auto-popover otherwise registers under
                    // colorpicker-swatch-N). Runs after mount so the api exists.
                    const aliasToSwatchId = () => {
                        if (!el.id) return;
                        const st = target._colorpickerState
                            || target.querySelector?.('[x-colorpicker]')?._colorpickerState;
                        if (st && st.api) _pickerRegistry[el.id] = st.api;
                        else setTimeout(aliasToSwatchId, 0);
                    };
                    aliasToSwatchId();

                    const isDialog = target.tagName === 'DIALOG';

                    // A generated panel is appended to <body>, so manifest.dialog.css can't
                    // tell from DOM position that it belongs to a swatch inside a dialog
                    // rather than to the page behind it, and fades it out. Say so here.
                    if (el.closest('[popover]')) target.setAttribute('data-popover-nested', '');

                    // Non-dialog popover targets route through x-dropdown (anchored like
                    // a dropdown). <dialog> targets open imperatively on click instead
                    // (modal/centered, not trigger-anchored).
                    if (!isDialog
                        && target.hasAttribute('popover')
                        && !el.hasAttribute('popovertarget')
                        && !el.hasAttribute('x-dropdown')) {
                        el.setAttribute('x-dropdown', target.id);
                        if (window.Alpine?.initTree) Alpine.initTree(el);
                    }

                    // Retarget the picker to this swatch on click (load its color + point writes here)
                    el.addEventListener('click', (e) => {
                        // Open dialogs imperatively. Prefer popover semantics when the
                        // dialog has a `popover` attribute (light-dismiss); otherwise
                        // open as a true modal with backdrop and focus trap.
                        if (isDialog) {
                            // Popover-attr dialogs light-dismiss; others open as true modals.
                            e.preventDefault();
                            try {
                                if (target.hasAttribute('popover')) {
                                    // `source` names the swatch as the invoker, so opening the
                                    // panel can't light-dismiss a dialog or menu it sits inside.
                                    if (!target.matches(':popover-open')) target.showPopover({ source: el });
                                } else {
                                    if (!target.open) target.showModal();
                                }
                            } catch {}
                        }

                        const retarget = () => {
                            // State lives on `target` or a descendant (e.g. <dialog> wrapping
                            // <div x-colorpicker>).
                            let st = target._colorpickerState;
                            if (!st) {
                                const inner = target.querySelector?.('[x-colorpicker]');
                                if (inner && inner._colorpickerState) st = inner._colorpickerState;
                            }
                            if (!st) { setTimeout(retarget, 0); return; }
                            st.triggerBtn = el;
                            // Route form writes to this swatch's hidden input if it has one.
                            if (el._cpHiddenInput) st.hiddenInput = el._cpHiddenInput;
                            // Load trigger value by priority: x-model getter, hidden input,
                            // `value` attr, --color-picker-swatch var, then '#000000'.
                            if (el._cpModelGetter) {
                                el._cpModelGetter(v => { if (typeof v === 'string' && v.length) st.setFromString(v); });
                            } else {
                                const current = (el._cpHiddenInput && el._cpHiddenInput.value)
                                    || el.getAttribute('value')
                                    || el.style.getPropertyValue('--color-picker-swatch')
                                    || getComputedStyle(el).getPropertyValue('--color-picker-swatch').trim()
                                    || '#000000';
                                if (current) st.setFromString(current);
                            }
                            // Defer UI sync so the popover's entry transition runs unimpeded.
                            setTimeout(() => { st.syncUI(); st._updateActiveSwatches?.(); }, 0);
                        };
                        retarget();
                    });
                };

                // Panel-list expression on a swatch (`x-colorpicker.swatch="['solid']"`)
                // → not an id, not a template literal — auto-create a popover and pass
                // the panels through so its picker UI is filtered to that subset.
                const panelsExpr = parsePanelsExpression(expression);

                if (!expression) {
                    // Bare swatch → auto-create popover with generated ID
                    wireSwatchTo(createSwatchPopover());
                } else if (panelsExpr) {
                    // Panel list → auto-create popover with the expression preserved
                    wireSwatchTo(createSwatchPopover(undefined, expression));
                } else if (expression.includes('${') || expression.includes('`')) {
                    // Alpine template literal → resolve, then look up or auto-create
                    const evaluator = evaluateLater(expression);
                    evaluator(val => {
                        if (!val) return;
                        const t = resolvePickerById(val) || createSwatchPopover(val);
                        wireSwatchTo(t);
                    });
                } else {
                    // Static ID → resolve via inline / template / auto
                    const t = resolvePickerById(expression) || createSwatchPopover(expression);
                    wireSwatchTo(t);
                }
                return;
            }

            // All other child hooks require an ancestor picker state
            const state = findAncestorState(el);
            if (!state) return;

            switch (role) {
                case 'solid':
                    if (el.tagName === 'TEMPLATE') {
                        state.solidTemplate = el;
                    } else if (!findLayerContext(el)) {
                        // Top-level instance (e.g. Solid tab). Accordion instances
                        // inside a layer clone are handled by renderLayers directly.
                        state.solidInstances.push(el);
                    }
                    return;

                case 'layer-options':
                    if (el.tagName === 'TEMPLATE') state.layerTemplate = el;
                    return;

                case 'gradient':
                    if (el.tagName === 'TEMPLATE') state.gradientTemplate = el;
                    else state.gradientInstances.push(el);
                    return;

                case 'gradient-layers':
                    state.layersContainer = el;
                    return;

                case 'layer-stops-bar':
                    // Handled per-clone in _renderStopBar
                    return;

                // Actions
                case 'add-layer':
                    el.addEventListener('click', () => state.addLayer());
                    return;

                case 'grab-color':
                    el.addEventListener('click', () => state.grabColor());
                    return;

                case 'apply-color': {
                    el.addEventListener('click', () => {
                        // Disabled = gradient swatch while editing a stop (can't nest gradients).
                        if (el.hasAttribute('disabled')) return;
                        const cs = window.getComputedStyle(el);
                        const raw = el.style.background || el.style.backgroundColor || cs.backgroundColor;
                        if (!raw) return;
                        // Mark library clicks so the commit cycle won't record them as recent.
                        const fromLibrary = !!el.closest('[x-data*="swatch:"]');
                        const fromStopMenu = !!el.closest('menu[id^="stop-context-menu"]');
                        state._markUserChange(fromLibrary);

                        // Top-level library picks replace the whole field — switch mode to
                        // match the swatch's value type. Stop-menu picks stay in gradient
                        // mode (they target the right-clicked stop). _setPickerMode keeps
                        // the user on their current tab.
                        const valueIsGradient = raw.includes('gradient(');
                        if (fromLibrary && !fromStopMenu) {
                            state._setPickerMode(valueIsGradient ? 'gradient' : 'solid');
                        }

                        state.applyColor(raw);
                    });
                    return;
                }

                case 'remove-recent': {
                    // Menu item in a Recent swatch's context menu. The dropdowns plugin
                    // stashes the trigger on menu._triggerEl; read its data-cp-value to remove.
                    el.addEventListener('click', () => {
                        const menu = el.closest('[popover]');
                        const trigger = menu?._triggerEl || menu?._triggerHost;
                        const value = trigger?.getAttribute?.('data-cp-value');
                        if (value) removeRecent(value);
                    });
                    return;
                }

                case 'duplicate-layer':
                case 'remove-layer':
                case 'flip-layer':
                case 'rotate-layer':
                case 'add-layer-above':
                case 'add-layer-below':
                case 'move-layer-up':
                case 'move-layer-down':
                case 'duplicate-stop':
                case 'delete-stop':
                case 'set-gradient-type': {
                    el.addEventListener('click', () => {
                        if (el.hasAttribute('disabled')) return; // respect :disabled bindings
                        const ctx = findLayerContext(el);
                        const li = ctx ? ctx.layerIndex : state.activeLayerIndex;
                        switch (role) {
                            case 'duplicate-layer': state.duplicateLayer(li); break;
                            case 'remove-layer': state.removeLayer(li); break;
                            case 'flip-layer': state.flipLayer(li); break;
                            case 'rotate-layer': state.rotateLayer(li); break;
                            case 'add-layer-above': state.addLayerAt(li, 'above'); break;
                            case 'add-layer-below': state.addLayerAt(li, 'below'); break;
                            case 'move-layer-up':   state.moveLayer(li, -1); break;
                            case 'move-layer-down': state.moveLayer(li, +1); break;
                            case 'duplicate-stop': state.duplicateStop(li, state.activeStopIndex); break;
                            case 'delete-stop': state.deleteStop(li, state.activeStopIndex); break;
                            case 'set-gradient-type': {
                                const type = expression || el.getAttribute('x-colorpicker.set-gradient-type');
                                state.setGradientType(li, (type || '').replace(/['"]/g, ''));
                                break;
                            }
                        }
                    });
                    return;
                }

                // Inputs inside layer (angle)
                case 'set-angle': {
                    // Input listener
                    el.addEventListener('input', () => {
                        const ctx = findLayerContext(el);
                        const li = ctx ? ctx.layerIndex : state.activeLayerIndex;
                        state.setAngle(li, parseFloat(el.value) || 0);
                    });
                    // Drag-scrub
                    let scrubbing = false, scrubStartX = 0, scrubStartAngle = 0, scrubLi = 0;
                    el.addEventListener('pointerdown', (e) => {
                        if (document.activeElement === el) return;
                        e.preventDefault();
                        const ctx = findLayerContext(el);
                        scrubLi = ctx ? ctx.layerIndex : state.activeLayerIndex;
                        scrubbing = true;
                        scrubStartX = e.clientX;
                        scrubStartAngle = state.layers[scrubLi]?.angle || 0;
                        el.setPointerCapture(e.pointerId);
                    });
                    const applyScrub = (e) => {
                        const newAngle = scrubStartAngle + (e.clientX - scrubStartX);
                        state.setAngle(scrubLi, Math.round(newAngle));
                        el.value = state.layers[scrubLi]?.angle || 0;
                    };
                    const throttledScrub = rafThrottle(applyScrub);
                    el.addEventListener('pointermove', (e) => {
                        if (!scrubbing) return;
                        throttledScrub(e);
                    });
                    el.addEventListener('pointerup', (e) => {
                        if (scrubbing) {
                            scrubbing = false;
                            if (Math.abs(e.clientX - scrubStartX) < 3) { el.focus(); el.select(); }
                        }
                    });
                    return;
                }

                // Gradient CSS textarea
                case 'set-gradient-value':
                    state.gradientValueInputs.push(el);
                    el.addEventListener('input', () => {
                        state.setGradientValue(el.value);
                    });
                    return;

                // Solid-tab controls — normally handled inside _mountSolidInstance.
                case 'set-canvas':
                case 'set-hue':
                case 'set-alpha':
                case 'set-alpha-value':
                case 'set-color-value': {
                    return;
                }

                // set-color-space: with expression = format choice (click sets + tracks
                // for .active); without = reactive label; <select> uses the legacy flow.
                case 'set-color-space': {
                    if (el.tagName === 'SELECT') return; // legacy flow handles it
                    const raw = (expression || '').replace(/['"`]/g, '').trim().toLowerCase();
                    if (raw) {
                        // Choice element — click selects this format
                        state.formatChoiceEls.push({ el, fmt: raw });
                        el.addEventListener('click', () => {
                            if (el.hasAttribute('disabled')) return;
                            state.setColorSpace(raw);
                        });
                    } else {
                        // Label element — text reflects current format
                        state.formatLabelEls.push(el);
                    }
                    state._refreshFormatLabels();
                    return;
                }

                // ---- Library ----

                case 'library': {
                    if (el.tagName === 'TEMPLATE') {
                        // Dev-defined library layout, cloned into the container at render time.
                        state.libraryTemplate = el;
                    } else {
                        // Render container. Multiple are supported (tab + inline stop menus);
                        // each gets its own clone. The first container's expression is the
                        // data source; others reuse it.
                        if (!state.libraryContainers.includes(el)) {
                            state.libraryContainers.push(el);
                            // Post-mount: render only this new container so others' in-flight
                            // directive inits aren't torn down mid-init.
                            if (state._mounted) state._renderIntoContainer(el);
                        }
                        if (expression && !state.libraryRootValue) state.libraryRootValue = expression;
                    }
                    return;
                }

                case 'library-group':
                case 'library-palette':
                case 'library-swatch':
                case 'library-recent-swatch': {
                    // Nested templates — resolved via querySelector at render time, no
                    // registration. library-recent-swatch is an optional Recent-only variant.
                    return;
                }

            }
        });

        // $colorpicker — callable ($colorpicker('id')) and property-readable
        // ($colorpicker.hex, nearest ancestor picker).
        Alpine.magic('colorpicker', (el) => {
            const localState = findAncestorState(el);
            const localApi = localState?.api || null;

            // $colorpicker('id') → that picker's API. Reactive registry read so it
            // resolves even when the picker is declared after its consumer.
            const byId = (id) => {
                if (!id) return localApi;
                const api = _pickerRegistry[id];
                if (api) return api;
                // Allow lookup by swatch button ID (resolve through its popovertarget)
                const el2 = document.getElementById(id);
                if (el2 && el2.hasAttribute('popovertarget')) {
                    const popoverId = el2.getAttribute('popovertarget');
                    const api2 = _pickerRegistry[popoverId];
                    if (api2) return api2;
                }
                return _nullApi;
            };

            return new Proxy(byId, {
                get(fn, prop) {
                    // Coerce `${$colorpicker}` (no call) to the local CSS string.
                    if (prop === Symbol.toPrimitive || prop === 'toString' || prop === 'valueOf') {
                        return () => (localApi ? localApi.css : '');
                    }
                    // Global preset helpers — each both callable (localized) and spreadable.
                    if (prop === 'presets')  return _makeCallablePreset(buildDefaultLibrary);
                    if (prop === 'tailwind') return _makeCallablePreset(buildTailwindPreset);
                    if (prop === 'ios')      return _makeCallablePreset(buildIosPreset);
                    if (prop === 'recent')   return _recentStore.list.slice(0, _recentMax);
                    if (localApi && prop in localApi) return localApi[prop];
                    return fn[prop];
                },
                has(fn, prop) {
                    if (prop === 'presets' || prop === 'tailwind' || prop === 'ios' || prop === 'recent') return true;
                    return (localApi && prop in localApi) || prop in fn;
                }
            });
        });
    }

    // ---- Picker resolution: inline / default-template / auto-generated ----
    //
    // Two ways to declare a picker: (1) a live inline element with x-colorpicker;
    // (2) a bare <button x-colorpicker.swatch> that auto-creates its own popover
    // (fallback UI, or a clone of the page-wide <template x-colorpicker> if present).
    // For reuse, wrap the picker in a Manifest HTML component.

    let _defaultColorpickerTemplate = null; // <template x-colorpicker> (no id)

    function registerDefaultColorpickerTemplate(tpl) {
        if (!tpl || _defaultColorpickerTemplate) return; // first wins
        _defaultColorpickerTemplate = tpl;
    }

    // Resolve a swatch's target by id — inline elements only, never templates.
    function resolvePickerById(id) {
        if (!id) return null;
        const live = document.getElementById(id);
        if (live && live.tagName !== 'TEMPLATE') return live;
        return null;
    }

    // ---- Auto-created fallback popover per swatch ----

    let _swatchPopoverCounter = 0;
    function nextAutoSwatchId() {
        _swatchPopoverCounter++;
        while (document.getElementById('colorpicker-swatch-' + _swatchPopoverCounter)) _swatchPopoverCounter++;
        return 'colorpicker-swatch-' + _swatchPopoverCounter;
    }

    function createSwatchPopover(customId, panelsExpr) {
        const id = customId || nextAutoSwatchId();

        // Clone the default <template x-colorpicker> if registered (preserves the
        // dev's wrapper + content; mount skips _injectDefaultUI when it sees real
        // children). Scan for it now in case its directive hasn't fired yet (race).
        if (!_defaultColorpickerTemplate) {
            const candidates = document.querySelectorAll('template[x-colorpicker]');
            for (const t of candidates) {
                if (!t.id && !t.getAttribute('x-colorpicker')) {
                    registerDefaultColorpickerTemplate(t);
                    break;
                }
            }
        }
        let root = null;
        if (_defaultColorpickerTemplate) {
            const frag = _defaultColorpickerTemplate.content.cloneNode(true);
            root = frag.firstElementChild;
        }
        if (root) {
            if (!root.hasAttribute('x-colorpicker')) root.setAttribute('x-colorpicker', panelsExpr || '');
            else if (panelsExpr) root.setAttribute('x-colorpicker', panelsExpr);
            if (root.tagName !== 'DIALOG' && !root.hasAttribute('popover')) root.setAttribute('popover', '');
            root.id = id;
            document.body.appendChild(root);
            if (window.Alpine?.initTree) Alpine.initTree(root);
            return root;
        }

        // No default template → empty <menu> populated by _injectDefaultUI on mount.
        const menu = document.createElement('menu');
        menu.setAttribute('popover', '');
        // Pass the panel-list expression through so the popover shows only requested panels.
        menu.setAttribute('x-colorpicker', panelsExpr || '');
        menu.id = id;
        menu.className = 'colorpicker dropdown-menu';
        document.body.appendChild(menu);
        if (window.Alpine?.initTree) Alpine.initTree(menu);
        return menu;
    }

    // Parse a directive expression as a panel list. Accepts JS array literals like
    // "['solid', 'gradient']" or "[\"library\"]". Returns a normalized array of
    // recognized panel names, or null if the expression isn't a panel list.
    const _validPanels = ['solid', 'gradient', 'library'];
    function parsePanelsExpression(expr) {
        if (!expr || typeof expr !== 'string') return null;
        const trimmed = expr.trim();
        if (!trimmed.startsWith('[') || !trimmed.endsWith(']')) return null;
        try {
            // Simple string-array literals only, so a quote swap before JSON.parse is safe.
            const arr = JSON.parse(trimmed.replace(/'/g, '"'));
            if (!Array.isArray(arr)) return null;
            const out = arr
                .map(s => typeof s === 'string' ? s.trim().toLowerCase() : null)
                .filter(s => s && _validPanels.includes(s));
            return out.length ? out : null;
        } catch {
            return null;
        }
    }

    registerPlugin();
}

// Track initialization
let colorpickerPluginInitialized = false;

// True once Alpine finished its initial DOM walk; listener bound at module load.
let colorpickerAlpineHasWalked = false;
document.addEventListener('alpine:initialized', () => { colorpickerAlpineHasWalked = true; });

function ensureColorpickerPluginInitialized() {
    if (colorpickerPluginInitialized) return;
    if (!window.Alpine || typeof window.Alpine.directive !== 'function') return;
    colorpickerPluginInitialized = true;
    initializeColorpickerPlugin();
    // Only walk existing subtrees ourselves when Alpine already finished its boot
    // walk (late load). Walking during boot would drop nested plugin content.
    if (colorpickerAlpineHasWalked && typeof window.Alpine.initTree === 'function') {
        document.querySelectorAll('[x-colorpicker]').forEach(el => { if (!el.__x) window.Alpine.initTree(el); });
    }
}
window.ensureColorpickerPluginInitialized = ensureColorpickerPluginInitialized;

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', ensureColorpickerPluginInitialized);
document.addEventListener('alpine:init', ensureColorpickerPluginInitialized);
if (window.Alpine && typeof window.Alpine.directive === 'function') setTimeout(ensureColorpickerPluginInitialized, 0);
else {
    const check = setInterval(() => { if (window.Alpine && typeof window.Alpine.directive === 'function') { clearInterval(check); ensureColorpickerPluginInitialized(); } }, 10);
    setTimeout(() => clearInterval(check), 5000);
}
