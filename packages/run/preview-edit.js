// Preview editing (mnfst-run). A bar at the bottom switches between preview and edit. In edit mode,
// clicking text edits it; clicking anything else selects it, with a label and menu for its attributes.
(function () {
  var me = document.currentScript, token = me && me.dataset.token;
  if (!token || window.__manifestRender || window.__previewTextEdit) return;
  window.__previewTextEdit = true;

  var INLINE = /^(A|ABBR|B|BDI|BDO|BR|CITE|CODE|DATA|DEL|DFN|EM|I|INS|KBD|MARK|Q|S|SAMP|SMALL|SPAN|STRONG|SUB|SUP|TIME|U|VAR|WBR|LABEL)$/;
  var SKIP = /^(HTML|HEAD|BODY|SCRIPT|STYLE|TEMPLATE|TEXTAREA|INPUT|SELECT|OPTION|IFRAME|CANVAS|VIDEO|AUDIO|IMG|PRE)$/;
  var BOUND = /^(x-edit|x-text-edit)(\.|$)/;
  var SIMPLE_EXPR = /^\s*\$?[\w$]+(\??\.[\w$]+|\[\d+\])*\s*$/;
  var MAC = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
  var OPT = MAC ? '⌥' : 'Alt', ALT = MAC ? '⌥' : 'Alt+', SHIFT = MAC ? '⇧' : 'Shift+';
  var barHidden = false, active = null, hover = null, quiet = {}, mode = false, altDown = 0, passing = false, info = null, host, root, menu, help, toastEl, toastTimer = 0;
  var sel = null, target = null, chip, chipEl = null, chipTimer = 0, ctx, pop, popState = null;

  function store(k, v) { try { if (v === undefined) return JSON.parse(localStorage.getItem('preview-edit:' + k)); localStorage.setItem('preview-edit:' + k, JSON.stringify(v)); } catch (e) { } }
  function session(k, v) { try { if (v === undefined) return JSON.parse(sessionStorage.getItem('preview-edit:' + k)); sessionStorage.setItem('preview-edit:' + k, JSON.stringify(v)); } catch (e) { } }
  function sourceSetting() { var s = store('source'); return s === 'select' || s === 'save' ? s : 'none'; }

  // Outlines in the first-declared cascade layer: its !important rules outrank the page's own.
  var css = document.createElement('style');
  css.textContent = '@layer preview-edit{' +
    '[data-preview-edit-hover]{outline:1px dashed rgba(120,120,130,.9)!important;outline-offset:2px!important;cursor:text!important}' +
    '[data-preview-edit-active]{outline:2px solid rgba(120,120,130,.95)!important;outline-offset:2px!important;cursor:text!important;-webkit-user-select:text!important;user-select:text!important;-webkit-user-modify:read-write-plaintext-only!important}' +
    '[data-preview-edit-target]{outline:1px dashed rgba(120,120,130,.9)!important;outline-offset:2px!important}' +
    '[data-preview-edit-selected]{outline:2px solid rgb(37,99,235)!important;outline-offset:2px!important}}';
  document.head.insertBefore(css, document.head.firstChild);

  // Finding editable text
  function bound(el) {
    for (var n = el; n && n.nodeType === 1; n = n.parentElement) {
      for (var i = 0; i < n.attributes.length; i++) if (BOUND.test(n.attributes[i].name)) return true;
      if (n !== el && n.isContentEditable) return true;
    }
    return false;
  }
  function calculated(el) { var e = el.getAttribute('x-text'); return !!e && !SIMPLE_EXPR.test(e); }
  function texts(el) {
    var out = [], w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    while (w.nextNode()) if (!w.currentNode.parentElement.closest('svg')) out.push(w.currentNode.data);
    return out;
  }
  function setTexts(el, list) {
    var w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT), i = 0;
    while (w.nextNode()) if (!w.currentNode.parentElement.closest('svg') && i < list.length) w.currentNode.data = list[i++];
  }
  function runOf(el, node) {
    var w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT), i = 0;
    while (w.nextNode()) { if (w.currentNode.parentElement.closest('svg')) continue; if (w.currentNode === node) return i; i++; }
    return null;
  }
  function key(list) { return list.map(function (t) { return t.replace(/\s+/g, ' '); }).join('\u0001'); }
  function leafOk(el) {
    if (!el || el.nodeType !== 1 || el === host || SKIP.test(el.tagName) || el.closest('svg,[contenteditable]')) return false;
    if (!/\S/.test(el.textContent)) return false;
    var all = el.querySelectorAll('*');
    for (var i = 0; i < all.length; i++) {
      var k = all[i], tag = k.tagName.toLowerCase();
      if (k.closest('svg') && tag !== 'svg') continue;
      if (tag === 'svg') { if (/\S/.test(k.textContent)) return false; continue; }
      if (!INLINE.test(k.tagName)) return false;
    }
    return true;
  }
  function leafAt(t) {
    if (!t || t.nodeType !== 1 || t === host) return null;
    var el = t.closest('svg') ? t.closest('svg').parentElement : t;
    while (el && el.parentElement && INLINE.test(el.tagName) && leafOk(el.parentElement)) el = el.parentElement;
    return leafOk(el) ? el : null;
  }
  function visible(el) { return el.getClientRects().length > 0 && (!el.checkVisibility || el.checkVisibility({ visibilityProperty: true })); }
  // The next editable text after (or before) an element, in page order.
  function nextLeaf(from, dir) {
    var all = Array.prototype.slice.call(document.body.querySelectorAll('*')), i = all.indexOf(from);
    for (var j = i + dir; j >= 0 && j < all.length; j += dir) {
      var el = all[j];
      if (from.contains(el) || el.contains(from)) continue;
      if (leafAt(el) === el && visible(el) && !bound(el) && !calculated(el)) return el;
    }
    return null;
  }
  function setHover(el) {
    if (hover === el) return;
    if (hover) hover.removeAttribute('data-preview-edit-hover');
    hover = el;
    if (hover && hover !== (active && active.el)) hover.setAttribute('data-preview-edit-hover', '');
  }


  // Elements: selecting, describing and identifying them
  var NAMES = { IMG: 'Image', PICTURE: 'Image', A: 'Link', BUTTON: 'Button', P: 'Paragraph', UL: 'List', OL: 'List', LI: 'List item', NAV: 'Navigation', HEADER: 'Header', FOOTER: 'Footer',
    MAIN: 'Main', SECTION: 'Section', ARTICLE: 'Article', ASIDE: 'Sidebar', FORM: 'Form', INPUT: 'Field', TEXTAREA: 'Field', SELECT: 'Dropdown', LABEL: 'Label', FIGURE: 'Figure',
    FIGCAPTION: 'Caption', VIDEO: 'Video', AUDIO: 'Audio', IFRAME: 'Embed', TABLE: 'Table', TR: 'Row', TD: 'Cell', TH: 'Cell', BLOCKQUOTE: 'Quote', SPAN: 'Text', svg: 'Icon', SVG: 'Icon',
    DIALOG: 'Dialog', DETAILS: 'Disclosure', SUMMARY: 'Summary', HR: 'Divider', DIV: 'Box', SMALL: 'Text', B: 'Text', STRONG: 'Text', EM: 'Text', I: 'Text' };
  function labelOf(el) {
    var t = el.tagName;
    if (/^H[1-6]$/.test(t)) return 'Heading';
    if (t.indexOf('-') > 0) { var n = t.toLowerCase().replace(/^x-/, '').replace(/-/g, ' '); return n.charAt(0).toUpperCase() + n.slice(1); }
    return NAMES[t] || t.charAt(0) + t.slice(1).toLowerCase();
  }
  function kindOf(el) { return el.tagName === 'IMG' ? 'image' : el.tagName === 'A' && el.hasAttribute('href') ? 'link' : null; }
  function pickAt(t) {
    if (!t || t.nodeType !== 1 || t === host) return null;
    var s = t.closest('svg'); if (s) t = s;
    return t === document.body || t === document.documentElement ? null : t;
  }
  function propAt(t) { var el = pickAt(t); return el && el.closest('img,a[href]'); }
  function parentOf(el) { var p = el.parentElement; return p && p !== document.body && p !== document.documentElement ? p : null; }
  function attrsOf(el) {
    var o = {};
    for (var i = 0; i < el.attributes.length; i++) { var a = el.attributes[i]; if (!/^data-preview-edit/.test(a.name) && a.name !== 'contenteditable') o[a.name] = a.value; }
    return o;
  }
  function sig(el, attrs) { var a = attrs || attrsOf(el); return el.tagName + JSON.stringify(Object.keys(a).sort().map(function (k) { return [k, a[k]]; })) + key(texts(el)); }
  // What the server needs to find the element in the source: taken before any live change.
  function identity(el) {
    var s = sig(el), same = [];
    document.querySelectorAll(el.tagName).forEach(function (n) { if (sig(n) === s) same.push(n); });
    return { page: location.pathname, tag: el.tagName.toLowerCase(), match: attrsOf(el), before: texts(el), nth: same.indexOf(el), count: same.length };
  }
  function setAttrs(el, set) { for (var n in set) { if (set[n] == null) el.removeAttribute(n); else el.setAttribute(n, set[n]); } }
  function setTarget(el) {
    if (target === el) return;
    if (target) target.removeAttribute('data-preview-edit-target');
    target = el;
    if (target && target !== sel) target.setAttribute('data-preview-edit-target', '');
  }
  function select(el) {
    if (sel === el) return;
    if (sel) sel.removeAttribute('data-preview-edit-selected');
    sel = el; closeCtx();
    if (el) { setTarget(null); el.setAttribute('data-preview-edit-selected', ''); showChip(el); }
    else hideChip();
  }

  // Talking to the dev server
  function post(path, body) {
    return fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Manifest-Edit': token }, body: JSON.stringify(body) })
      .then(function (r) { if (r.status === 403) throw new Error('stale'); return r.json(); }, function () { throw new Error('down'); });
  }
  function serverError(e) { return e && e.message === 'stale' ? 'Not saved: the dev server restarted. Reload the page and try again.' : e && e.message === 'down' ? 'Not saved: the dev server isn\'t running. Start it and reload the page.' : 'Not saved: ' + ((e && e.message) || 'unknown error') + '.'; }
  function openFile(file, line) {
    post('/__edit/open', { file: file, line: line }).then(function (r) { if (r.status !== 'ok') toast(r.reason || 'Couldn\'t open the file.', true); else toast('Opened ' + file.split('/').pop() + ' in ' + r.editor); }, function (e) { toast(serverError(e).replace('Not saved', 'Couldn\'t open the file'), true); });
  }

  // Editing
  function begin(el, x, y) {
    if (active) commit();
    if (bound(el)) { toast('This text belongs to an editable area already.', true); return; }
    if (calculated(el)) { toast('This text is calculated by the page, not stored anywhere. Ask your AI to change how it\'s made.', true); return; }
    var before = texts(el), k = key(before), same = [];
    document.querySelectorAll(el.tagName).forEach(function (n) { if (key(texts(n)) === k) same.push(n); });
    var a = active = { el: el, html: el.innerHTML, before: before, nth: same.indexOf(el), count: same.length };
    setHover(null);
    el.setAttribute('contenteditable', 'plaintext-only');
    if (el.contentEditable !== 'plaintext-only') el.setAttribute('contenteditable', 'true');
    el.setAttribute('data-preview-edit-active', '');
    el.focus({ preventScroll: x == null });
    var r = null;
    if (x != null) {
      r = document.caretRangeFromPoint ? document.caretRangeFromPoint(x, y) : null;
      if (!r && document.caretPositionFromPoint) { var c = document.caretPositionFromPoint(x, y); if (c) { r = document.createRange(); r.setStart(c.offsetNode, c.offset); } }
    }
    if (!r || !el.contains(r.startContainer)) { r = document.createRange(); r.selectNodeContents(el); r.collapse(false); }
    var s = getSelection(); s.removeAllRanges(); s.addRange(r);
    if (x == null) el.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    if (cloudTarget(el)) { if (sourceSetting() === 'select') toast('Editing a cloud record', false, null, true); return; }
    // Where it saves, or why it can't, before anything is typed.
    post('/__edit/locate', { page: location.pathname, tag: el.tagName.toLowerCase(), before: before, nth: a.nth, count: a.count, run: runOf(el, r.startContainer) }).then(function (res) {
      if (active !== a) return;
      if (res.status === 'error') {
        if (texts(el).join('') === before.join('')) { cancel(); toast(res.reason, true); }
        return;
      }
      a.files = res.files; a.line = res.line;
      if (sourceSetting() === 'select') toast('Editing ' + res.files.join(', '), false, { label: 'Open', fn: function () { openFile(res.files[0], res.line); } }, true);
    }, function () { });
  }
  function end() {
    var a = active; active = null;
    a.el.removeAttribute('contenteditable');
    a.el.removeAttribute('data-preview-edit-active');
    if (toastEl.dataset.sticky) hideToast();
    return a;
  }
  function cancel() { var a = end(); a.el.innerHTML = a.html; }

  // A record field from a cloud $x source (x-text="item.field" inside x-for="item in $x.source").
  function cloudTarget(el) {
    var m = (el.getAttribute('x-text') || '').match(/^\s*([A-Za-z_$][\w$]*)\.([A-Za-z_$][\w$]*)\s*$/);
    if (!m || !window.Alpine) return null;
    for (var n = el; n; n = n.parentElement) {
      for (var t = n.previousElementSibling; t; t = t.previousElementSibling) {
        var f = t.tagName === 'TEMPLATE' && (t.getAttribute('x-for') || '').match(/^\s*\(?\s*([A-Za-z_$][\w$]*)[^)]*\)?\s+(?:in|of)\s+\$x\.([\w$]+)/);
        if (!f || f[1] !== m[1]) continue;
        var mf = window.ManifestComponentsRegistry && window.ManifestComponentsRegistry.manifest, src = mf && mf.data && mf.data[f[2]];
        if (!src || typeof src === 'string' || src.locales) return null;
        var rec; try { rec = Alpine.$data(el)[m[1]]; } catch (e) { return null; }
        var id = rec && (rec.$id || rec.id);
        return id ? { source: f[2], id: id, field: m[2] } : null;
      }
    }
    return null;
  }
  function cloudSave(el, c, value) {
    var x; try { x = Alpine.evaluate(el, '$x'); } catch (e) { }
    var ops = x && x[c.source], patch = {}; patch[c.field] = value;
    if (!ops || typeof ops.$update !== 'function') return Promise.reject(new Error('This cloud source can\'t be updated from here'));
    return Promise.resolve(ops.$update(c.id, patch));
  }

  // The page already shows the edit: copy it to every other copy of a component, drop the
  // component's cached markup, and skip the reload the file change would trigger.
  function applied(res, body) {
    var files = res.files || [res.file], until = Date.now() + 4000;
    files.forEach(function (f) { if (f) quiet[f] = until; });
    if (res.component) {
      var k = key(body.before);
      document.querySelectorAll(body.tag).forEach(function (n) { if (n !== (active && active.el) && key(texts(n)) === k) setTexts(n, body.after); });
      var L = window.ManifestComponentsLoader;
      if (L) { if (L.cache) delete L.cache[res.component]; if (L._raw) delete L._raw[res.component]; }
    }
  }
  function remember(entry) { var h = session('history') || []; h.push(entry); session('history', h.slice(-20)); session('redo', []); render(); }

  function commit() {
    var a = end(), after = texts(a.el);
    if (after.join('') === a.before.join('')) return;
    if (after.length !== a.before.length) { a.el.innerHTML = a.html; toast('Only text changes can be saved here, not formatting. Your change was undone.', true); return; }
    var fail = function (msg) { a.el.innerHTML = a.html; toast(msg, true); };
    var cloud = cloudTarget(a.el);
    if (cloud) {
      var oldV = a.before.join('').trim(), newV = after.join('').trim();
      cloudSave(a.el, cloud, newV).then(function () {
        remember({ cloud: cloud, from: oldV, to: newV, label: cloud.source + ' (cloud)' });
        if (sourceSetting() === 'save') toast('Saved to ' + cloud.source + ' (cloud)');
      }, function (e) { fail('Not saved: ' + ((e && e.message) || 'the cloud update failed') + '.'); });
      return;
    }
    var body = { page: location.pathname, tag: a.el.tagName.toLowerCase(), before: a.before, after: after, nth: a.nth, count: a.count };
    post('/__edit/text', body).then(function (res) {
      if (res.status === 'written') {
        applied(res, body);
        remember({ body: body, label: res.file });
        if (sourceSetting() === 'save') toast('Saved to ' + res.file, false, { label: 'Open', fn: function () { openFile(res.file, res.line); } });
      } else if (res.status !== 'noop') fail(res.reason || 'Not saved.');
    }, function (e) { fail(serverError(e)); });
  }


  // Attribute edits: the page already shows them; save, copy to the component's other copies, remember for undo.
  function attrsMatch(n, match) { var a = attrsOf(n), ks = Object.keys(match); return ks.length === Object.keys(a).length && ks.every(function (k) { return a[k] === match[k]; }); }
  function saveAttrs(el, ident, set) {
    var names = Object.keys(set).filter(function (n) { return (ident.match[n] == null ? null : ident.match[n]) !== set[n]; }), changed = {};
    names.forEach(function (n) { changed[n] = set[n]; });
    if (!names.length) return Promise.resolve(true);
    var body = Object.assign({}, ident, { set: changed });
    var revert = function () { var back = {}; names.forEach(function (n) { back[n] = n in ident.match ? ident.match[n] : null; }); setAttrs(el, back); };
    return post('/__edit/attr', body).then(function (res) {
      if (res.status === 'written') {
        setAttrs(el, changed);
        attrApplied(res, body, el);
        remember({ kind: 'attr', body: body, label: res.file });
        if (sourceSetting() === 'save') toast('Saved to ' + res.file, false, { label: 'Open', fn: function () { openFile(res.file, res.line); } });
        return true;
      }
      if (res.status === 'noop') return true;
      revert(); toast(res.reason || 'Not saved.', true); return false;
    }, function (e) { revert(); toast(serverError(e), true); return false; });
  }
  function attrApplied(res, body, except) {
    var files = res.files || [res.file], until = Date.now() + 4000;
    files.forEach(function (f) { if (f) quiet[f] = until; });
    document.querySelectorAll(body.tag).forEach(function (n) { if (n !== except && attrsMatch(n, body.match)) setAttrs(n, body.set); });
    if (res.component) { var L = window.ManifestComponentsLoader; if (L) { if (L.cache) delete L.cache[res.component]; if (L._raw) delete L._raw[res.component]; } }
  }

  // Undo (back) or redo the latest change, moving it to the other stack.
  function step(back) {
    var from = session(back ? 'history' : 'redo') || [], entry = from[from.length - 1], verb = back ? 'undo' : 'redo';
    if (!entry) { toast('Nothing to ' + verb + '.'); return; }
    var done = function () {
      from.pop(); session(back ? 'history' : 'redo', from);
      var to = session(back ? 'redo' : 'history') || []; to.push(entry); session(back ? 'redo' : 'history', to.slice(-20));
      if (menu.hidden) toast((back ? 'Undid' : 'Redid') + ' the change to ' + entry.label); else render();
    };
    var failed = function (why) { toast('Couldn\'t ' + verb + ': ' + why, true); };
    if (entry.cloud) {
      cloudSave(document.body, entry.cloud, back ? entry.from : entry.to).then(done, function (e) { failed((e && e.message) || 'the cloud update failed.'); });
      return;
    }
    if (entry.kind === 'attr') {
      var ab = entry.body, now = Object.assign({}, ab.match), prev = {};
      for (var n in ab.set) { prev[n] = n in ab.match ? ab.match[n] : null; if (ab.set[n] == null) delete now[n]; else now[n] = ab.set[n]; }
      var areq = back ? { page: ab.page, tag: ab.tag, match: now, before: ab.before, nth: ab.nth, count: ab.count, set: prev } : ab;
      post('/__edit/attr', areq).then(function (res) {
        if (res.status !== 'written' && res.status !== 'noop') { failed(res.reason || 'not saved.'); return; }
        attrApplied(res.status === 'written' ? res : { file: null }, areq, null);
        if (sel) showChip(sel);
        done();
      }, function (e) { toast(serverError(e).replace('Not saved', 'Couldn\'t ' + verb), true); });
      return;
    }
    var b = entry.body, req = back ? { page: b.page, tag: b.tag, before: b.after, after: b.before, nth: b.nth, count: b.count } : b;
    post('/__edit/text', req).then(function (res) {
      if (res.status !== 'written' && res.status !== 'noop') { failed(res.reason || 'not saved.'); return; }
      var k = key(req.before);
      document.querySelectorAll(req.tag).forEach(function (n) { if (key(texts(n)) === k) setTexts(n, req.after); });
      if (res.status === 'written') applied(res, req);
      done();
    }, function (e) { toast(serverError(e).replace('Not saved', 'Couldn\'t ' + verb), true); });
  }

  function ownWrite(e) {
    var files = (e.detail && e.detail.files) || [], now = Date.now();
    if (files.length && files.every(function (f) { return quiet[f.rel] > now; })) e.preventDefault();
  }
  window.addEventListener('manifest:live-reload', ownWrite);

  // The bar
  var LOGO = '<svg viewBox="40 90 432 334" width="18" height="14" aria-hidden="true"><g fill="none" stroke="#DFAC20" stroke-width="28" stroke-linejoin="round"><path d="M128 115H106Q84 115 84 137V226Q84 242 66 262Q84 282 84 298V387Q84 409 106 409H128"/><path d="M384 115H406Q428 115 428 137V226Q428 242 446 262Q428 282 428 298V387Q428 409 406 409H384"/></g><path fill="#DFAC20" d="M153 157H185L256 300 327 157H359V362H331V222L268 362H244L181 222V362H153Z"/></svg>';
  var DOCS = 'https://manifestx.dev/docs/platform/edit#preview';
  var DASH = 'https://dash.manifestx.dev';
  var PUBLISH = 'https://manifestx.dev/docs/platform/publish#put-it-online';
  var ICON = {
    eye: '<path d="M2.06 12.35a1 1 0 0 1 0-.7 10.75 10.75 0 0 1 19.88 0 1 1 0 0 1 0 .7 10.75 10.75 0 0 1-19.88 0"/><circle cx="12" cy="12" r="3"/>',
    pencil: '<path d="M21.17 6.81a1 1 0 0 0-3.99-3.99L3.84 16.17a2 2 0 0 0-.5.83l-1.32 4.35a.5.5 0 0 0 .62.62l4.35-1.32a2 2 0 0 0 .83-.5z"/><path d="m15 5 4 4"/>',
    dots: '<circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/><circle cx="5" cy="12" r="1"/>',
    undo: '<path d="M9 14 4 9l5-5"/><path d="M4 9h10.5a5.5 5.5 0 0 1 5.5 5.5a5.5 5.5 0 0 1-5.5 5.5H11"/>',
    redo: '<path d="m15 14 5-5-5-5"/><path d="M20 9H9.5A5.5 5.5 0 0 0 4 14.5A5.5 5.5 0 0 0 9.5 20H13"/>',
    up: '<path d="m5 12 7-7 7 7"/><path d="M12 19V5"/>',
    close: '<path d="M18 6 6 18"/><path d="m6 6 12 12"/>',
    open: '<path d="M15 3h6v6"/><path d="M10 14 21 3"/><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/>'
  };
  function svg(name, size) { return '<svg viewBox="0 0 24 24" width="' + (size || 16) + '" height="' + (size || 16) + '" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + ICON[name] + '</svg>'; }
  var STYLE = '.ui{font:13px/1.35 system-ui,-apple-system,"Segoe UI",sans-serif;color:var(--strong);text-align:left;letter-spacing:normal;text-transform:none;direction:ltr}' +
    '.wrap{position:fixed;left:50%;bottom:16px;transform:translateX(-50%)}' +
    ':host{--field:rgba(255,255,255,.7);--inv:#fff;--bg:rgba(255,255,255,.92);--line:rgba(0,0,0,.1);--fg:#52525b;--strong:#18181b;--on:rgba(0,0,0,.08);--hover:rgba(0,0,0,.05);--mute:#71717a;--err:#b42318;--shadow:0 8px 28px rgba(0,0,0,.12),0 1px 3px rgba(0,0,0,.08)}' +
    ':host([data-scheme=dark]){--field:rgba(0,0,0,.25);--inv:#18181b;--bg:rgba(30,30,33,.92);--line:rgba(255,255,255,.12);--fg:#a1a1aa;--strong:#fafafa;--on:rgba(255,255,255,.14);--hover:rgba(255,255,255,.07);--mute:#8b8b94;--err:#f97066;--shadow:0 8px 28px rgba(0,0,0,.5),0 1px 3px rgba(0,0,0,.4)}' +
    '*{box-sizing:border-box}' +
    '.bar{display:flex;align-items:center;gap:2px;padding:4px;border-radius:999px;background:var(--bg);border:1px solid var(--line);box-shadow:var(--shadow);-webkit-backdrop-filter:blur(12px);backdrop-filter:blur(12px)}' +
    'button{all:unset;box-sizing:border-box;display:inline-flex;align-items:center;justify-content:center;width:32px;height:32px;border-radius:999px;color:var(--fg);cursor:pointer}' +
    'button:hover{background:var(--hover);color:var(--strong)}button[aria-pressed=true]{background:var(--on);color:var(--strong)}button:focus-visible{outline:2px solid var(--mute);outline-offset:1px}' +
    '.sep{width:1px;height:18px;background:var(--line);margin:0 3px}' +
    '.menu{position:absolute;bottom:calc(100% + 8px);left:50%;transform:translateX(-50%);width:340px;max-height:min(70vh,560px);overflow:auto;padding:6px;border-radius:12px;background:var(--bg);border:1px solid var(--line);box-shadow:var(--shadow);-webkit-backdrop-filter:blur(12px);backdrop-filter:blur(12px);color:var(--fg)}' +
    '.menu[hidden]{display:none}.menu h4{all:unset;display:block;padding:8px 8px 4px;font-size:11px;font-weight:600;letter-spacing:.02em;text-transform:uppercase;color:var(--mute)}' +
    '.row{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:6px 8px;border-radius:8px;color:var(--strong);min-height:32px}' +
    '.menu button.row{width:100%;height:auto}.menu a.row{all:unset;display:flex;align-items:center;justify-content:space-between;gap:12px;padding:6px 8px;border-radius:8px;color:var(--strong);min-height:32px;box-sizing:border-box;cursor:pointer}.menu a.row svg{color:var(--mute)}.menu a.row:hover{background:var(--hover)}.menu a.row:focus-visible{outline:2px solid var(--mute)}' +
    '.seg{display:flex;gap:2px;padding:2px;border-radius:8px;background:var(--hover)}.seg button{width:auto;height:24px;padding:0 8px;border-radius:6px;font-size:12px}' +
    '.empty{padding:6px 8px;color:var(--mute)}' +
    '.head{display:flex;align-items:center;gap:8px;padding:6px 6px 8px 8px;margin-bottom:2px;border-bottom:1px solid var(--line)}.head strong{font-weight:600;color:var(--strong)}.head .grow{flex:1}.head button{width:26px;height:26px;border-radius:6px}.head button[disabled]{opacity:.35;cursor:default;background:none;color:var(--fg)}' +
    '.foot{margin-top:4px;padding-top:4px;border-top:1px solid var(--line)}' +
    '.help{padding:0;margin:auto;border:1px solid var(--line);border-radius:14px;background:var(--bg);color:var(--fg);box-shadow:var(--shadow);-webkit-backdrop-filter:blur(16px);backdrop-filter:blur(16px);width:min(540px,calc(100vw - 32px));max-height:min(85vh,760px);font:inherit;overflow:hidden}' +
    '.help[open]{display:flex;flex-direction:column}.help::backdrop{background:rgba(0,0,0,.3)}.help:focus{outline:none}' +
    '.dlg{display:flex;flex-direction:column;flex:1;min-height:0}.dlg .head{flex:none;padding:14px 16px 12px 22px;margin:0}.dlg .head strong{font-size:14px}' +
    '.dlg .body{flex:1;min-height:0;overflow:auto;padding:6px 22px 22px;line-height:1.5}' +
    '.dlg h4{all:unset;display:block;margin:22px 0 10px;font-size:11px;font-weight:600;letter-spacing:.02em;text-transform:uppercase;color:var(--mute)}.dlg h4:first-child{margin-top:12px}' +
    '.dlg ul{margin:0;padding:0 0 0 18px}.dlg li{margin:0 0 9px;color:var(--strong)}.dlg li:last-child{margin-bottom:0}.dlg li::marker{color:var(--mute)}' +
    '.keys{display:grid;grid-template-columns:max-content 1fr;gap:10px 18px;align-items:center;margin:0}.keys dt{display:flex;gap:4px;margin:0}.keys dd{margin:0;color:var(--strong)}' +
    '.links{display:flex;flex-wrap:wrap;gap:8px;margin-top:26px}.links a{all:unset;display:inline-flex;align-items:center;gap:6px;height:28px;padding:0 10px;border-radius:7px;background:var(--hover);color:var(--strong);font-size:12px;cursor:pointer}.links a:hover{background:var(--on)}.links a:focus-visible{outline:2px solid var(--mute)}' +
    'kbd{font:11px/1 ui-monospace,SFMono-Regular,Menlo,monospace;padding:3px 5px;border-radius:5px;border:1px solid var(--line);color:var(--fg);white-space:nowrap}' +
    '.note{padding:6px 8px 4px;font-size:12px;color:var(--mute)}.dlg .note{margin:0;padding:18px 0 0}.note code{font:11px ui-monospace,Menlo,monospace}' +
    '.toast{position:absolute;bottom:calc(100% + 8px);left:50%;transform:translateX(-50%);display:flex;align-items:center;gap:10px;width:max-content;max-width:min(90vw,460px);padding:6px 6px 6px 12px;border-radius:10px;background:var(--bg);border:1px solid var(--line);box-shadow:var(--shadow);color:var(--strong);transition:opacity .2s}' +
    '.toast:not(.act){padding:8px 12px;pointer-events:none}.toast button{width:auto;height:26px;padding:0 10px;border-radius:7px;background:var(--hover);color:var(--strong);font-size:12px}.toast button:hover{background:var(--on)}' +
    '.toast.err{color:var(--err)}.toast[hidden]{display:none}' +
    '.chip{position:fixed;display:flex;align-items:center;gap:1px;height:28px;padding:0 2px 0 3px;border-radius:8px;background:var(--bg);border:1px solid var(--line);box-shadow:var(--shadow);-webkit-backdrop-filter:blur(12px);backdrop-filter:blur(12px);font-size:12px;white-space:nowrap}' +
    '.chip[hidden],.ctx[hidden],.pop[hidden]{display:none}.chip .lbl{padding:0 6px;font-weight:600;color:var(--strong)}' +
    '.chip button{width:auto;min-width:22px;height:22px;padding:0 6px;border-radius:5px;font-size:12px;color:var(--fg)}.chip button:has(svg){padding:0 4px}' +
    '.ctx{position:fixed;min-width:210px;padding:4px;border-radius:10px;background:var(--bg);border:1px solid var(--line);box-shadow:var(--shadow);-webkit-backdrop-filter:blur(12px);backdrop-filter:blur(12px)}' +
    '.ctx button{display:flex;width:100%;height:30px;justify-content:flex-start;padding:0 10px;border-radius:6px;color:var(--strong)}.ctx button:focus{background:var(--hover);outline:none}.ctx hr{border:0;border-top:1px solid var(--line);margin:4px 2px}' +
    '.pop{position:fixed;display:flex;flex-direction:column;gap:12px;width:320px;padding:14px;border-radius:12px;background:var(--bg);border:1px solid var(--line);box-shadow:var(--shadow);-webkit-backdrop-filter:blur(16px);backdrop-filter:blur(16px);color:var(--fg)}' +
    '.pop .ph{font-weight:600;color:var(--strong)}.pop .fld{display:flex;flex-direction:column;gap:5px;font-size:12px;color:var(--mute)}.pop .fld[hidden]{display:none}' +
    '.pop input[type=text],.pop select{-webkit-appearance:none;appearance:none;box-sizing:border-box;width:100%;height:32px;margin:0;padding:0 9px;border-radius:7px;border:1px solid var(--line);background:var(--field);color:var(--strong);font:13px system-ui,-apple-system,"Segoe UI",sans-serif}' +
    '.pop select{padding-right:24px;background-image:linear-gradient(45deg,transparent 50%,currentColor 50%),linear-gradient(135deg,currentColor 50%,transparent 50%);background-position:calc(100% - 13px) 14px,calc(100% - 9px) 14px;background-size:4px 4px;background-repeat:no-repeat}' +
    '.pop input:focus,.pop select:focus{outline:2px solid var(--mute);outline-offset:-1px}' +
    '.pop .chk{display:flex;align-items:center;gap:8px;color:var(--strong);cursor:pointer}.pop .chk input{margin:0;accent-color:var(--strong)}' +
    '.pop .hint{margin-top:-6px;font-size:11px;color:var(--mute)}' +
    '.pop .acts{display:flex;align-items:center;gap:6px}.pop .grow{flex:1}.pop .acts button{width:auto;height:30px;padding:0 12px;border-radius:7px;font-size:12px;gap:5px}' +
    '.pop .ghost{color:var(--strong)}.pop .ghost:hover{background:var(--hover)}.pop .primary{background:var(--strong);color:var(--inv)}.pop .primary:hover{background:var(--strong);opacity:.9;color:var(--inv)}' +
    '.drop{display:flex;align-items:center;gap:12px;padding:8px;border-radius:9px;border:1px dashed var(--line)}.drop.over{border-color:var(--strong);background:var(--hover)}' +
    '.thumb{width:56px;height:56px;flex:none;object-fit:cover;border-radius:6px;background:repeating-conic-gradient(var(--hover) 0 25%,transparent 0 50%) 0 0/12px 12px}' +
    '.dz{display:flex;flex-direction:column;align-items:flex-start;gap:3px}.dz button{width:auto;height:28px;padding:0 10px;border-radius:7px;font-size:12px;background:var(--hover);color:var(--strong)}.dz small{font-size:11px;color:var(--mute)}';

  function build() {
    host = document.createElement('preview-edit-bar');
    root = host.attachShadow({ mode: 'open' });
    root.innerHTML = '<style>' + STYLE + '</style>' +
      '<div class="ui chip" hidden></div><div class="ui ctx" role="menu" hidden></div><div class="ui pop" role="dialog" aria-label="Edit" hidden></div>' +
      '<div class="ui wrap">' +
      '<div class="toast" role="status" hidden></div>' +
      '<div class="menu" role="menu" hidden></div>' +
      '<dialog class="help" aria-labelledby="help-title" tabindex="-1">' + helpHtml() + '</dialog>' +
      '<div class="bar" role="toolbar" aria-label="Preview editing">' +
      '<button data-act="preview" aria-label="Preview" title="Preview">' + svg('eye') + '</button>' +
      '<button data-act="edit" aria-label="Edit" title="Edit">' + svg('pencil') + '</button>' +
      '<span class="sep"></span>' +
      '<button data-act="menu" aria-label="Options" title="Options" aria-haspopup="menu" aria-expanded="false">' + svg('dots') + '</button>' +
      '</div></div>';
    menu = root.querySelector('.menu'); help = root.querySelector('.help'); toastEl = root.querySelector('.toast');
    chip = root.querySelector('.chip'); ctx = root.querySelector('.ctx'); pop = root.querySelector('.pop');
    root.addEventListener('input', popInput); root.addEventListener('change', function (e) { if (e.target.name === 'file') chooseFile(e.target.files[0]); else popInput(e); });
    root.addEventListener('dragover', function (e) { var d = e.target.closest && e.target.closest('.drop'); if (d && e.dataTransfer.types.indexOf('Files') >= 0) { e.preventDefault(); d.classList.add('over'); } });
    root.addEventListener('dragleave', function (e) { var d = e.target.closest && e.target.closest('.drop'); if (d) d.classList.remove('over'); });
    root.addEventListener('drop', function (e) { var d = e.target.closest && e.target.closest('.drop'); if (d) { e.preventDefault(); d.classList.remove('over'); chooseFile(e.dataTransfer.files[0]); } });
    // The note's button keeps focus in the text, so the edit (and its note) stays open.
    root.addEventListener('mousedown', function (e) { if (e.target.closest('.toast button')) e.preventDefault(); });
    root.addEventListener('click', function (e) {
      if (e.target === help) { help.close(); return; }
      if (e.target.closest('.menu a')) { openMenu(false); return; }
      if (e.target.closest('.pop') && !e.target.closest('[data-act]')) return;
      var b = e.target.closest('[data-act]'); if (!b || b.disabled) return;
      var act = b.getAttribute('data-act');
      if (act === 'preview') setMode(false);
      else if (act === 'edit') setMode(true);
      else if (act === 'menu') openMenu(menu.hidden);
      else if (act === 'mode') setMode(!mode);
      else if (act === 'undo') step(true);
      else if (act === 'redo') step(false);
      else if (act === 'hide') { openMenu(false); setHidden(true); }
      else if (act === 'help') openHelp();
      else if (act === 'close') help.close();
      else if (act === 'start') { store('startInEdit', !store('startInEdit')); render(); }
      else if (act === 'source') { store('source', b.getAttribute('data-v')); render(); }
      else if (act === 'toast' && toastEl._action) { var fn = toastEl._action; hideToast(); fn(); }
      else if (/^pop-(save|cancel|choose|test)$/.test(act)) popAct(act);
      else {
        var el = chipEl || sel; if (!el) return;
        if (act === 'ctx') { var r = chip.getBoundingClientRect(); openCtx(el, r.left, r.bottom + 4); }
        else if (act === 'parent') { var par = parentOf(el); if (par) select(par); }
        else if (act === 'pop-image' || act === 'pop-alt' || act === 'pop-link') { closeCtx(); select(el); openPop(act === 'pop-link' ? 'link' : 'image', el, act === 'pop-alt'); }
        else if (act === 'source') { closeCtx(); openSource(el); }
        else if (act === 'copy') { closeCtx(); copyForChat(el); }
      }
    });
    document.documentElement.appendChild(host);
    place();
    // Put back if the page's scripts remove it.
    new MutationObserver(function () { if (!host.isConnected) { document.documentElement.appendChild(host); place(); } }).observe(document.documentElement, { childList: true });
    scheme();
    var later = function () { requestAnimationFrame(scheme); };
    new MutationObserver(later).observe(document.documentElement, { attributes: true, attributeFilter: ['class', 'data-theme', 'style'] });
    if (document.body) new MutationObserver(later).observe(document.body, { attributes: true, attributeFilter: ['class', 'style'] });
    matchMedia('(prefers-color-scheme: dark)').addEventListener('change', later);
    window.addEventListener('load', scheme);
  }
  // The host's box, inline and !important: page rules on the element itself can't move, resize or hide it.
  // A 0×0 box at the viewport's corner, so the bar, label, menu and boxes inside place themselves against the viewport.
  var HOST = { all: 'initial', display: 'block', position: 'fixed', left: '0', right: 'auto', top: '0', bottom: 'auto', width: '0', height: '0', overflow: 'visible',
    margin: '0', padding: '0', transform: 'none', filter: 'none', 'z-index': '2147483647', visibility: 'visible', opacity: '1', 'pointer-events': 'auto', contain: 'none' };
  function place() {
    for (var k in HOST) host.style.setProperty(k, k === 'display' && barHidden ? 'none' : HOST[k], 'important');
  }
  // Match what the page shows: its background's brightness, else the color scheme it declares.
  function scheme() {
    var dark = null;
    [document.body, document.documentElement].some(function (n) {
      var m = n && rgba(getComputedStyle(n).backgroundColor);
      if (!m || m[3] === 0) return false;
      dark = (0.2126 * m[0] + 0.7152 * m[1] + 0.0722 * m[2]) < 128;
      return true;
    });
    if (dark === null) {
      var cs = (getComputedStyle(document.documentElement).colorScheme || '').trim();
      dark = /^dark/.test(cs) || (/dark/.test(cs) && matchMedia('(prefers-color-scheme: dark)').matches);
    }
    host.setAttribute('data-scheme', dark ? 'dark' : 'light');
  }
  // Any CSS color (oklch, lab, color-mix…) as sRGB bytes, via the browser's own conversion.
  var paint;
  function rgba(c) {
    if (!c) return null;
    if (!paint) { var cv = document.createElement('canvas'); cv.width = cv.height = 1; paint = cv.getContext('2d', { willReadFrequently: true }); }
    if (!paint) return null;
    paint.clearRect(0, 0, 1, 1);
    paint.fillStyle = '#000'; paint.fillStyle = c;
    paint.fillRect(0, 0, 1, 1);
    return paint.getImageData(0, 0, 1, 1).data;
  }
  function esc(s) { return String(s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }
  function render() {
    root.querySelector('[data-act=preview]').setAttribute('aria-pressed', String(!mode));
    root.querySelector('[data-act=edit]').setAttribute('aria-pressed', String(mode));
    if (menu.hidden) return;
    var src = sourceSetting(), canUndo = (session('history') || []).length, canRedo = (session('redo') || []).length;
    var seg = function (v, label) { return '<button data-act="source" data-v="' + v + '" aria-pressed="' + (src === v) + '">' + label + '</button>'; };
    var link = function (href, label) { return '<a class="row" role="menuitem" href="' + esc(href) + '" target="_blank" rel="noopener"><span>' + label + '</span>' + svg('open', 14) + '</a>'; };
    var p = info || {}, project = '';
    if (p.staging) project += link(p.staging, 'Open staging site');
    if (p.live) project += link(p.live, 'Open live site');
    if (p.project || p.hosting === 'Manifest managed') project += link(DASH + (p.project ? '/project/' + encodeURIComponent(p.project) : ''), 'Dashboard');
    if (!project && info && !p.hosting) project = link(PUBLISH, 'Put this online');
    menu.innerHTML =
      '<div class="head">' + LOGO + '<strong>Manifest</strong><span class="grow"></span>' +
      '<button data-act="undo" aria-label="Undo" title="Undo (' + ALT + 'Z)"' + (canUndo ? '' : ' disabled') + '>' + svg('undo', 15) + '</button>' +
      '<button data-act="redo" aria-label="Redo" title="Redo (' + ALT + SHIFT + 'Z)"' + (canRedo ? '' : ' disabled') + '>' + svg('redo', 15) + '</button></div>' +
      (project ? '<h4>Project</h4>' + project : '') +
      '<h4>Options</h4>' +
      '<div class="row"><span>Show source file</span><span class="seg" role="group" aria-label="Show source file">' + seg('none', 'Never') + seg('select', 'On select') + seg('save', 'On save') + '</span></div>' +
      '<button class="row" role="menuitemcheckbox" aria-checked="' + !!store('startInEdit') + '" data-act="start"><span>Start in edit mode</span><span>' + (store('startInEdit') ? '✓' : '') + '</span></button>' +
      '<button class="row" role="menuitem" data-act="hide"><span>Hide this bar</span><kbd>' + ALT + SHIFT + 'H</kbd></button>' +
      '<div class="foot"><button class="row" role="menuitem" data-act="help"><span>Help and shortcuts</span><kbd>?</kbd></button></div>';
  }
  function helpHtml() {
    var key = function (keys, label) { return '<dt>' + keys.map(function (k) { return '<kbd>' + k + '</kbd>'; }).join(' ') + '</dt><dd>' + label + '</dd>'; };
    return '<div class="dlg"><div class="head">' + LOGO + '<strong id="help-title">Editing in the preview</strong><span class="grow"></span>' +
      '<button data-act="close" aria-label="Close" title="Close (Esc)">' + svg('close', 15) + '</button></div><div class="body">' +
      '<h4>Editing</h4><ul>' +
      '<li>In edit mode, click any text to change it. Enter or clicking away saves it, and Esc cancels.</li>' +
      '<li>Click an image, a link or anything else to select it. Its label has quick actions; right-click, or use ⋯ on the label, for everything else.</li>' +
      '<li>Change where a link goes or open it in a new tab. Replace an image by choosing a file or dropping one on it, and describe it for people who can\'t see it.</li>' +
      '<li>Each change saves where the text comes from: the page, a component, a markdown or data file, or a translation.</li>' +
      '<li>Text from a cloud record saves to the record, so it changes everywhere that record shows, published sites included.</li>' +
      '<li>Text edits change only the words. Formatting and layout stay as they are.</li>' +
      '<li>Text a script works out, like a total or a date, can\'t be edited here and shows no outline.</li></ul>' +
      '<h4>Everything else</h4><ul>' +
      '<li>For layout, styling, new pages and features, ask in chat. The preview updates as the files change.</li>' +
      '<li>Changes stay on your computer until they\'re published. Staging is for checking them, and the live site is what everyone sees.</li>' +
      '<li>To publish, ask in chat to put it on staging or take it live.</li></ul>' +
      '<h4>Shortcuts</h4><dl class="keys">' +
      key(['Tap ' + OPT], 'Switch between preview and edit') + key([OPT + ' click'], 'Use the page while editing') +
      key(['Right-click'], 'Menu for what\'s under the pointer') + key(['Enter'], 'Save') + key(['Esc'], 'Cancel, or deselect') + key(['Tab', SHIFT + 'Tab'], 'Next or previous text') +
      key([ALT + 'Z'], 'Undo') + key([ALT + SHIFT + 'Z'], 'Redo') + key([ALT + SHIFT + 'H'], 'Hide or show the bar') + key(['?'], 'This help') + '</dl>' +
      '<div class="links"><a href="' + DOCS + '" target="_blank" rel="noopener">Preview editing docs' + svg('open', 13) + '</a>' +
      '<a href="https://manifestx.dev/docs" target="_blank" rel="noopener">Manifest docs' + svg('open', 13) + '</a></div>' +
      '<p class="note">Editing is on because this preview was started with <code>--edit</code>. Without it, the preview is view-only.</p></div></div>';
  }
  function openHelp() { openMenu(false); hideToast(); if (!help.open) { help.showModal(); help.focus(); } }
  function loadInfo() {
    post('/__edit/project', {}).then(function (r) { var same = JSON.stringify(r) === JSON.stringify(info); info = r; if (!same) render(); }, function () { });
  }
  function openMenu(open) {
    menu.hidden = !open;
    root.querySelector('[data-act=menu]').setAttribute('aria-expanded', String(open));
    if (open) { hideToast(); render(); loadInfo(); }
  }
  function hideToast() { clearTimeout(toastTimer); toastEl.hidden = true; delete toastEl.dataset.sticky; toastEl._action = null; }
  // A note above the bar; errors stay longer, sticky notes stay until the edit ends.
  function toast(msg, isError, action, sticky) {
    if (!menu.hidden) openMenu(false);
    toastEl.innerHTML = '<span>' + esc(msg) + '</span>' + (action ? '<button data-act="toast">' + esc(action.label) + '</button>' : '');
    toastEl._action = action ? action.fn : null;
    toastEl.className = 'toast' + (isError ? ' err' : '') + (action ? ' act' : '');
    if (sticky) toastEl.dataset.sticky = '1'; else delete toastEl.dataset.sticky;
    toastEl.hidden = false; toastEl.style.opacity = '1';
    clearTimeout(toastTimer);
    if (!sticky) toastTimer = setTimeout(function () { toastEl.style.opacity = '0'; setTimeout(function () { if (toastEl.style.opacity === '0') toastEl.hidden = true; }, 200); }, isError ? 6000 : action ? 4000 : 2200);
  }

  // The element label, menu and edit boxes
  function box(el, rect, gap) {
    var w = el.offsetWidth, h = el.offsetHeight, vw = innerWidth, vh = innerHeight;
    var top = rect.bottom + gap;
    if (top + h > vh - 8) top = rect.top - gap - h;
    if (top < 8) top = Math.max(8, Math.min(vh - h - 8, rect.top + 8));
    el.style.left = Math.min(Math.max(8, rect.left), vw - w - 8) + 'px'; el.style.top = top + 'px';
  }
  function showChip(el) {
    clearTimeout(chipTimer); chipEl = el;
    var selected = el === sel, k = kindOf(el), par = parentOf(el), b = function (act, label, title) { return '<button data-act="' + act + '"' + (title ? ' title="' + esc(title) + '" aria-label="' + esc(title) + '"' : '') + '>' + label + '</button>'; };
    chip.innerHTML = (selected && par ? b('parent', svg('up', 14), 'Select parent: ' + labelOf(par)) : '') + '<span class="lbl">' + esc(labelOf(el)) + '</span>' +
      (selected && k === 'image' ? b('pop-image', 'Replace') + b('pop-alt', 'Describe') : '') + (selected && k === 'link' ? b('pop-link', 'Change link') : '') +
      b('ctx', svg('dots', 14), 'More');
    chip.hidden = false; placeChip();
  }
  function placeChip() {
    if (!chipEl || chip.hidden) return;
    if (!chipEl.isConnected) { if (chipEl === sel) select(null); else hideChip(); return; }
    var r = chipEl.getBoundingClientRect(), h = chip.offsetHeight, top = r.top - h - 6;
    if (top < 4) top = r.top + 4 > innerHeight - h - 4 ? r.bottom + 6 : Math.max(4, r.top + 4);
    chip.style.left = Math.min(Math.max(4, r.left), innerWidth - chip.offsetWidth - 4) + 'px'; chip.style.top = top + 'px';
  }
  function hideChip() { clearTimeout(chipTimer); chip.hidden = true; chipEl = null; }
  function hideChipSoon() { clearTimeout(chipTimer); chipTimer = setTimeout(function () { if (chipEl !== sel) hideChip(); }, 350); }

  function openCtx(el, x, y) {
    select(el);
    var k = kindOf(el), link = el.closest('a[href]'), par = parentOf(el), items = [];
    if (k === 'image') items.push(['pop-image', 'Replace image…'], ['pop-alt', 'Describe image…']);
    if (link) items.push(['pop-link', 'Change link…']);
    if (items.length) items.push(null);
    if (par) items.push(['parent', 'Select parent: ' + labelOf(par)]);
    items.push(['source', 'Open source file'], ['copy', 'Copy for chat']);
    ctx.innerHTML = items.map(function (i) { return i ? '<button role="menuitem" data-act="' + i[0] + '">' + esc(i[1]) + '</button>' : '<hr>'; }).join('');
    ctx.hidden = false;
    box(ctx, { left: x, right: x, top: y, bottom: y }, 2);
    var first = ctx.querySelector('button'); if (first) first.focus();
  }
  function closeCtx() { if (ctx) ctx.hidden = true; }
  function ctxMove(dir) {
    var bs = Array.prototype.slice.call(ctx.querySelectorAll('button')), i = bs.indexOf(root.activeElement);
    bs[(i + dir + bs.length) % bs.length].focus();
  }

  function whereIs(el) { return post('/__edit/element', identity(el)); }
  function openSource(el) {
    whereIs(el).then(function (r) { if (r.status === 'ok') openFile(r.file, r.line); else toast(r.reason, true); }, function (e) { toast(serverError(e).replace('Not saved', 'Couldn\'t find it'), true); });
  }
  function openTag(el) { var a = attrsOf(el), t = el.tagName.toLowerCase(); return '<' + t + Object.keys(a).map(function (k) { return a[k] === '' ? ' ' + k : ' ' + k + '="' + a[k].replace(/"/g, '&quot;') + '"'; }).join('') + '>'; }
  function copyForChat(el) {
    var done = function (where) {
      var txt = labelOf(el) + ' ' + where + ': ' + openTag(el).slice(0, 400);
      navigator.clipboard.writeText(txt).then(function () { toast('Copied. Paste it in chat to ask about this ' + labelOf(el).toLowerCase() + '.'); }, function () { toast('Couldn\'t copy to the clipboard.', true); });
    };
    whereIs(el).then(function (r) { done(r.status === 'ok' ? 'in ' + r.file + ' (line ' + r.line + ')' : 'on the page ' + location.pathname); }, function () { done('on the page ' + location.pathname); });
  }

  // Edit boxes. Changes show on the page as you type and save on Save, Enter or clicking away.
  function field(name, label, value, extra) { return '<label class="fld"><span>' + label + '</span><input type="text" name="' + name + '" value="' + esc(value || '') + '" spellcheck="false" autocomplete="off"' + (extra || '') + '></label>'; }
  function openPop(kind, el, focusAlt) {
    closeCtx(); if (popState) savePop();
    var t = kind === 'link' ? el.closest('a[href]') : el;
    if (!t) return;
    var st = popState = { kind: kind, el: t, ident: identity(t), orig: attrsOf(t) }, html;
    if (kind === 'link') {
      var links = {};
      document.querySelectorAll('a[href]').forEach(function (a) { var h = a.getAttribute('href'); if (/^\/(?!\/)/.test(h)) links[h] = 1; });
      html = '<div class="ph">Link</div>' + field('href', 'Link to', st.orig.href, ' list="pe-links"') +
        '<datalist id="pe-links">' + Object.keys(links).sort().map(function (h) { return '<option value="' + esc(h) + '">'; }).join('') + '</datalist>' +
        '<label class="chk"><input type="checkbox" name="blank"' + (st.orig.target === '_blank' ? ' checked' : '') + '> Open in a new tab</label>' +
        '<div class="acts"><button data-act="pop-test" class="ghost">Test link ' + svg('open', 12) + '</button><span class="grow"></span><button data-act="pop-cancel" class="ghost">Cancel</button><button data-act="pop-save" class="primary">Save</button></div>';
    } else {
      html = '<div class="ph">Image</div>' +
        '<div class="drop"><img class="thumb" alt=""><div class="dz"><button data-act="pop-choose" class="ghost">Choose image…</button><small>or drop one here</small></div></div>' +
        '<input type="file" name="file" accept="image/png,image/jpeg,image/gif,image/webp,image/avif,image/svg+xml,image/x-icon" hidden>' +
        '<label class="fld up" hidden><span>Save to</span><select name="folder"></select></label>' +
        '<label class="fld nf" hidden><span>New folder</span><input type="text" name="newfolder" placeholder="assets/images" spellcheck="false" autocomplete="off"></label>' +
        field('src', 'Or use an address', st.orig.src, ' class="addr"') +
        field('alt', 'Describe this image', st.orig.alt) + '<small class="hint">Read aloud by screen readers and used by search engines.</small>' +
        '<div class="acts"><span class="grow"></span><button data-act="pop-cancel" class="ghost">Cancel</button><button data-act="pop-save" class="primary">Save</button></div>';
    }
    pop.innerHTML = html; pop.hidden = false;
    if (kind === 'image') {
      pop.querySelector('.thumb').src = t.currentSrc || t.src;
      post('/__edit/folders', {}).then(function (r) { if (popState === st) fillFolders(st, (r && r.folders) || []); }, function () { if (popState === st) fillFolders(st, []); });
    }
    box(pop, t.getBoundingClientRect(), 8);
    var f = pop.querySelector(kind === 'link' ? '[name=href]' : focusAlt ? '[name=alt]' : '[data-act=pop-choose]');
    if (f) { f.focus(); if (f.select) f.select(); }
  }
  function fillFolders(st, folders) {
    var cur = null;
    try { var u = new URL(st.orig.src || '', location.href); if (u.origin === location.origin) cur = decodeURIComponent(u.pathname).replace(/^\/+/, '').split('/').slice(0, -1).join('/'); } catch (e) { }
    var paths = folders.map(function (f) { return f.path; }), pick = cur && paths.indexOf(cur) >= 0 ? cur : paths.indexOf(store('folder')) >= 0 ? store('folder') : paths.filter(function (p) { return /^assets(\/|$)/.test(p); })[0] || paths[0] || 'assets';
    if (paths.indexOf(pick) < 0) paths.unshift(pick);
    var dd = pop.querySelector('[name=folder]');
    dd.innerHTML = paths.map(function (p) { return '<option value="' + esc(p) + '"' + (p === pick ? ' selected' : '') + '>' + esc(p) + '</option>'; }).join('') + '<option value="">New folder…</option>';
  }
  function chooseFile(file) {
    var st = popState; if (!st || st.kind !== 'image' || !file) return;
    if (!/^image\//.test(file.type)) { toast('That isn\'t an image.', true); return; }
    st.file = file;
    if (st.url) URL.revokeObjectURL(st.url);
    st.url = URL.createObjectURL(file);
    pop.querySelector('.thumb').src = st.url;
    st.el.removeAttribute('srcset'); st.el.src = st.url;
    pop.querySelector('.up').hidden = false; pop.querySelector('[name=src]').closest('.fld').hidden = true;
    box(pop, st.el.getBoundingClientRect(), 8);
  }
  function popInput(e) {
    var st = popState, t = e.target; if (!st) return;
    if (st.kind === 'link') {
      if (t.name === 'href') st.el.setAttribute('href', t.value);
      if (t.name === 'blank') setAttrs(st.el, { target: t.checked ? '_blank' : st.orig.target === '_blank' ? null : st.orig.target || null });
    } else {
      if (t.name === 'alt') st.el.setAttribute('alt', t.value);
      if (t.name === 'src') { st.el.removeAttribute('srcset'); st.el.setAttribute('src', t.value); }
      if (t.name === 'folder') { pop.querySelector('.nf').hidden = t.value !== ''; if (!t.value) pop.querySelector('[name=newfolder]').focus(); }
    }
  }
  function closePop(revert) {
    var st = popState; if (!st) return;
    popState = null; pop.hidden = true;
    if (revert) { var back = {}; Object.keys(attrsOf(st.el)).concat(Object.keys(st.orig)).forEach(function (n) { back[n] = n in st.orig ? st.orig[n] : null; }); setAttrs(st.el, back); }
    if (st.url) setTimeout(function () { URL.revokeObjectURL(st.url); }, 5000);
  }
  // A new image's address, written the way the old one was: root-relative unless it was relative.
  function srcLike(old, rel) { return old && !/^(\/|[a-z][\w+.-]*:)/i.test(old) ? rel : '/' + rel; }
  function savePop() {
    var st = popState; if (!st) return;
    var v = function (n) { var i = pop.querySelector('[name=' + n + ']'); return i ? i.value : ''; };
    if (st.kind === 'link') {
      var href = v('href').trim(), blank = pop.querySelector('[name=blank]').checked;
      if (!href) { toast('Add an address for the link.', true); return; }
      var set = { href: href, target: blank ? '_blank' : st.orig.target === '_blank' ? null : (st.orig.target == null ? null : st.orig.target) };
      closePop(false); saveAttrs(st.el, st.ident, set);
      return;
    }
    var alt = v('alt'), aset = {};
    if (!(st.orig.alt == null && alt === '')) aset.alt = alt;
    if (st.file) {
      var folder = (v('folder') || v('newfolder')).trim().replace(/^\/+|\/+$/g, '');
      if (!folder) { toast('Choose a folder for the image.', true); return; }
      closePop(false);
      store('folder', folder);
      fetch('/__edit/upload', { method: 'POST', headers: { 'X-Manifest-Edit': token, 'X-File-Name': encodeURIComponent(st.file.name), 'X-Folder': encodeURIComponent(folder) }, body: st.file })
        .then(function (r) { if (r.status === 403) throw new Error('stale'); return r.json(); }, function () { throw new Error('down'); })
        .then(function (r) {
          if (r.status !== 'ok') throw new Error(r.reason);
          aset.src = srcLike(st.orig.src, r.path.split('/').map(encodeURIComponent).join('/'));
          if (st.orig.srcset != null) aset.srcset = null;
          st.el.setAttribute('src', aset.src);
          return saveAttrs(st.el, st.ident, aset);
        })
        .catch(function (e) { setAttrs(st.el, { src: st.orig.src == null ? null : st.orig.src, srcset: st.orig.srcset == null ? null : st.orig.srcset }); toast(e.message === 'stale' || e.message === 'down' ? serverError(e) : 'Not saved: ' + e.message, true); });
      return;
    }
    var src = v('src').trim();
    if (src && src !== st.orig.src) { aset.src = src; if (st.orig.srcset != null) aset.srcset = null; }
    closePop(false); saveAttrs(st.el, st.ident, aset);
  }
  function popAct(act) {
    if (act === 'pop-save') savePop();
    else if (act === 'pop-cancel') closePop(true);
    else if (act === 'pop-choose') pop.querySelector('[name=file]').click();
    else if (act === 'pop-test') { var h = pop.querySelector('[name=href]').value.trim(); if (h) window.open(h, '_blank', 'noopener'); }
  }

  function setMode(on) {
    mode = on;
    if (!on) { if (active) commit(); setHover(null); if (popState) savePop(); select(null); setTarget(null); hideChip(); }
    session('mode', on);
    render();
  }
  function setHidden(h) { barHidden = h; place(); store('hidden', h); if (h) setMode(false); else toast('Tap ' + OPT + ' to switch preview and edit.'); }

  build();
  loadInfo();
  barHidden = !!store('hidden'); place();
  var saved = session('mode');
  setMode(!barHidden && (saved != null ? saved : !!store('startInEdit')));

  // Input. Holding Option/Alt flips the mode for one click: use the page while editing, or edit once while previewing.
  function isAlt(e) { return e.key === 'Alt' || e.code === 'AltLeft' || e.code === 'AltRight' || e.keyCode === 18; }
  function flipped(e) { return e.altKey && !e.metaKey && !e.ctrlKey; }
  function editing(e) { return !barHidden && (mode !== flipped(e)); }
  function typingIn(t) { return t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName)); }

  document.addEventListener('keydown', function (e) {
    if (help.open) return;
    var inner = e.composedPath()[0];
    if (e.target === host && inner && /^(INPUT|SELECT|TEXTAREA)$/.test(inner.tagName)) {
      if (e.key === 'Escape') { e.preventDefault(); closePop(true); }
      else if (e.key === 'Enter' && inner.tagName === 'INPUT' && !e.isComposing) { e.preventDefault(); savePop(); }
      return;
    }
    if (!ctx.hidden && (e.key === 'ArrowDown' || e.key === 'ArrowUp' || e.key === 'Escape' || e.key === 'Tab')) {
      e.preventDefault(); e.stopPropagation();
      if (e.key === 'Escape') closeCtx(); else ctxMove(e.key === 'ArrowUp' || (e.key === 'Tab' && e.shiftKey) ? -1 : 1);
      return;
    }
    if (isAlt(e)) { if (!e.repeat) altDown = Date.now(); return; }
    altDown = 0;
    if (e.altKey && !e.metaKey && !e.ctrlKey && e.shiftKey && e.code === 'KeyH') { e.preventDefault(); setHidden(!barHidden); return; }
    if (active && active.el.contains(e.target)) {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); cancel(); }
      else if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); commit(); }
      else if (e.key === 'Tab') {
        e.preventDefault(); e.stopPropagation();
        var next = nextLeaf(active.el, e.shiftKey ? -1 : 1);
        commit();
        if (next) begin(next);
      }
      return;
    }
    if (barHidden) return;
    if (e.altKey && !e.metaKey && !e.ctrlKey && !e.shiftKey && e.code === 'KeyZ' && !typingIn(e.target)) { e.preventDefault(); step(true); }
    else if (e.altKey && !e.metaKey && !e.ctrlKey && e.shiftKey && e.code === 'KeyZ' && !typingIn(e.target)) { e.preventDefault(); step(false); }
    else if (e.key === '?' && !e.altKey && !e.metaKey && !e.ctrlKey && !typingIn(e.target)) { e.preventDefault(); openHelp(); }
    else if (e.key === 'Escape' && popState) closePop(true);
    else if (e.key === 'Escape' && !menu.hidden) openMenu(false);
    else if (e.key === 'Escape' && sel) select(null);
    else if (e.key === 'Escape' && mode) setMode(false);
  }, true);
  document.addEventListener('keyup', function (e) {
    if (isAlt(e) && altDown && Date.now() - altDown < 600 && !e.ctrlKey && !e.metaKey && !e.shiftKey && !barHidden && !help.open) setMode(!mode);
    if (isAlt(e)) { altDown = 0; if (hover && !mode) setHover(null); }
  }, true);
  window.addEventListener('blur', function () { altDown = 0; setHover(null); });

  document.addEventListener('mousedown', function (e) {
    altDown = 0;
    if (passing || e.target === host) return;
    if (!menu.hidden) openMenu(false);
    closeCtx();
    if (popState) savePop();
    if (active && !active.el.contains(e.target)) commit();
    if (e.button !== 0 || !editing(e) || (active && active.el.contains(e.target))) return;
    e.preventDefault(); e.stopPropagation();
    var el = leafAt(e.target);
    if (el) { select(null); begin(el, e.clientX, e.clientY); }
    else select(pickAt(e.target));
  }, true);
  document.addEventListener('click', function (e) {
    if (passing || e.target === host) return;
    if (active && active.el.contains(e.target)) { e.preventDefault(); e.stopPropagation(); return; }
    if (editing(e)) { e.preventDefault(); e.stopPropagation(); return; }
    // Option-click while editing: a plain click, so links follow instead of downloading.
    if (mode && flipped(e) && !barHidden) {
      e.preventDefault(); e.stopPropagation();
      passing = true;
      try { e.target.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, composed: true, view: window, clientX: e.clientX, clientY: e.clientY, screenX: e.screenX, screenY: e.screenY, button: 0 })); }
      finally { passing = false; }
    }
  }, true);
  document.addEventListener('mousemove', function (e) {
    setHover(editing(e) && !active && e.target !== host ? leafAt(e.target) : null);
    if (e.target === host) { clearTimeout(chipTimer); return; }
    var p = editing(e) ? propAt(e.target) : null;
    setTarget(p === sel ? null : p);
    if (sel || popState || !ctx.hidden) return;
    if (p) { if (p !== chipEl) showChip(p); else clearTimeout(chipTimer); } else if (chipEl) hideChipSoon();
  }, true);
  document.addEventListener('contextmenu', function (e) {
    if (e.target === host || !editing(e)) return;
    var el = pickAt(e.target); if (!el) return;
    e.preventDefault(); e.stopPropagation();
    if (active && !active.el.contains(e.target)) commit();
    if (popState) savePop();
    openCtx(el, e.clientX, e.clientY);
  }, true);
  // Dropping an image file on an image in edit mode opens its box with the file chosen.
  document.addEventListener('dragover', function (e) {
    if (!mode || barHidden || e.target === host || !e.dataTransfer || e.dataTransfer.types.indexOf('Files') < 0) return;
    var p = pickAt(e.target); if (p && p.tagName === 'IMG') { e.preventDefault(); setTarget(p); }
  }, true);
  document.addEventListener('drop', function (e) {
    if (!mode || barHidden || e.target === host || !e.dataTransfer || !e.dataTransfer.files.length) return;
    var p = pickAt(e.target); if (!p || p.tagName !== 'IMG') return;
    e.preventDefault(); e.stopPropagation();
    select(p); openPop('image', p); chooseFile(e.dataTransfer.files[0]);
  }, true);
  var reflowing = 0;
  function reflow() {
    if (reflowing) return;
    reflowing = requestAnimationFrame(function () { reflowing = 0; placeChip(); if (popState) { if (popState.el.isConnected) box(pop, popState.el.getBoundingClientRect(), 8); else closePop(false); } });
  }
  window.addEventListener('scroll', function () { closeCtx(); reflow(); }, true);
  window.addEventListener('resize', reflow);
  document.addEventListener('focusout', function (e) { if (active && e.target === active.el) commit(); }, true);
})();
