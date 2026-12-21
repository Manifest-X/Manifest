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
  var OPT = MAC ? '⌥' : 'Alt', ALT = MAC ? '⌥' : 'Alt+', SHIFT = MAC ? '⇧' : 'Shift+', MOD = MAC ? '⌘' : 'Ctrl+', RET = MAC ? '↵' : 'Enter';
  var barHidden = false, active = null, hover = null, quiet = {}, mode = false, altDown = 0, passing = false, info = null, host, root, menu, help, toastEl, toastTimer = 0;
  var sel = null, target = null, chip, chipEl = null, chipTimer = 0, panel, popState = null;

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
    var t = el.tagName, c = el._manifestComponent;
    if (c) { c = String(c).split('/').pop().replace(/-/g, ' '); return c.charAt(0).toUpperCase() + c.slice(1); }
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
  // Attributes Manifest adds while the page runs; never in the source.
  var RUNTIME_ATTR = /^(contenteditable|data-component|data-processed|data-pre-rendered|data-original-placeholder|data-order)$/;
  function attrsOf(el) {
    var o = {};
    for (var i = 0; i < el.attributes.length; i++) { var a = el.attributes[i]; if (!/^data-preview-edit/.test(a.name) && !RUNTIME_ATTR.test(a.name)) o[a.name] = a.value; }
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
    sel = el; if (panel && panelEl && panelEl !== el) closePanel();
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
    document.querySelectorAll(body.tag).forEach(function (n) { if (n !== except && attrsMatch(n, body.match)) applyTo(n, body); });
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
    if (entry.kind === 'struct') {
      post('/__edit/restore', { id: entry.id, back: back }).then(function (res) {
        if (res.status !== 'written') { failed(res.reason || 'not saved.'); return; }
        done(); session('notice', (back ? 'Undid' : 'Redid') + ' the change to ' + entry.label); location.reload();
      }, function (e) { toast(serverError(e).replace('Not saved', 'Couldn\'t ' + verb), true); });
      return;
    }
    if (entry.kind === 'attr') {
      var ab = entry.body, now = Object.assign({}, ab.match), prev = {};
      for (var n in ab.set || {}) { prev[n] = n in ab.match ? ab.match[n] : null; if (ab.set[n] == null) delete now[n]; else now[n] = ab.set[n]; }
      if (ab.classes) {
        var cl = (now['class'] || '').split(/\s+/).filter(function (c) { return c && ab.classes.remove.indexOf(c) < 0; });
        ab.classes.add.forEach(function (c) { if (cl.indexOf(c) < 0) cl.push(c); });
        if (cl.length) now['class'] = cl.join(' '); else delete now['class'];
      }
      var areq = back ? { page: ab.page, tag: ab.tag, match: now, before: ab.before, nth: ab.nth, count: ab.count, set: prev, classes: ab.classes && { add: ab.classes.remove, remove: ab.classes.add } } : ab;
      post('/__edit/attr', areq).then(function (res) {
        if (res.status !== 'written' && res.status !== 'noop') { failed(res.reason || 'not saved.'); return; }
        attrApplied(res.status === 'written' ? res : { file: null }, areq, null);
        if (sel) showChip(sel);
        if (panelEl && panelTab === 'styles') fillStyles(qValue());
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
    '.chip[hidden],.panel[hidden]{display:none}.chip .lbl{padding:0 6px;font-weight:600;color:var(--strong)}' +
    '.chip button{width:22px;height:22px;border-radius:5px;color:var(--fg)}' +
    '.panel{position:fixed;display:flex;flex-direction:column;width:340px;max-height:min(72vh,540px);border-radius:12px;background:var(--bg);border:1px solid var(--line);box-shadow:var(--shadow);-webkit-backdrop-filter:blur(16px);backdrop-filter:blur(16px);color:var(--fg)}' +
    '.ptop{flex:none;display:flex;align-items:center;gap:8px;padding:6px 6px 6px 12px;border-bottom:1px solid var(--line)}.ptop .lbl{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-weight:600;color:var(--strong)}' +
    '.tabs{display:flex;gap:2px;padding:2px;border-radius:8px;background:var(--hover)}.tabs button{width:auto;height:24px;padding:0 9px;border-radius:6px;font-size:12px}' +
    '.tabs button[aria-selected=true]{background:var(--inv);color:var(--strong);box-shadow:0 1px 2px rgba(0,0,0,.15)}' +
    '.pbody{flex:1;min-height:0;overflow:auto;padding:4px}.pbody hr{border:0;border-top:1px solid var(--line);margin:4px 2px}' +
    '.it{display:flex;width:100%;height:30px;justify-content:space-between;gap:12px;padding:0 10px;border-radius:6px;color:var(--strong)}.it:focus{background:var(--hover);outline:none}' +
    '.it[disabled]{opacity:.4;cursor:default;background:none}.it kbd{border:0;padding:0;color:var(--mute);font:12px system-ui,-apple-system,sans-serif}.it.danger{color:var(--err)}' +
    '.sh{position:sticky;top:-4px;margin:-4px -4px 0;padding:8px 8px 4px;background:var(--bg);z-index:1}.have{display:flex;flex-wrap:wrap;gap:4px;padding:8px 0 4px}.none{padding:2px;font-size:12px;color:var(--mute)}.list .none{padding:10px}' +
    '.tag{width:auto;height:22px;gap:4px;padding:0 5px 0 7px;border-radius:5px;background:var(--hover);color:var(--strong);font:11px ui-monospace,SFMono-Regular,Menlo,monospace}.tag svg{color:var(--mute)}' +
    '.st{justify-content:flex-start;gap:8px}.st .nm{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.st code{flex:0 1 auto;max-width:48%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font:11px ui-monospace,SFMono-Regular,Menlo,monospace;color:var(--mute)}.st .ck{flex:none;width:12px;text-align:center;color:var(--strong)}' +
    '.st[aria-pressed=true]{background:var(--on)}' +
    '.ic{flex:none;width:12px;height:12px;border-radius:3px;box-shadow:inset 0 0 0 1px var(--line)}.ic.dot{width:6px;height:6px;margin:0 3px;border-radius:50%;box-shadow:none;background:var(--c,var(--mute))}' +
    '.grp{padding:10px 10px 4px;font-size:11px;font-weight:600;letter-spacing:.02em;text-transform:uppercase;color:var(--mute)}.set .grp{padding:4px 0 0}' +
    '.set{display:flex;flex-direction:column;gap:12px;padding:10px}' +
    '.fld{display:flex;flex-direction:column;gap:5px;font-size:12px;color:var(--mute)}.fld[hidden]{display:none}' +
    '.panel input[type=text],.panel input[type=search],.panel select{-webkit-appearance:none;appearance:none;box-sizing:border-box;width:100%;height:32px;margin:0;padding:0 9px;border-radius:7px;border:1px solid var(--line);background:var(--field);color:var(--strong);font:13px system-ui,-apple-system,"Segoe UI",sans-serif}' +
    '.panel select{padding-right:24px;background-image:linear-gradient(45deg,transparent 50%,currentColor 50%),linear-gradient(135deg,currentColor 50%,transparent 50%);background-position:calc(100% - 13px) 14px,calc(100% - 9px) 14px;background-size:4px 4px;background-repeat:no-repeat}' +
    '.panel input:focus,.panel select:focus{outline:2px solid var(--mute);outline-offset:-1px}' +
    '.arow{display:flex;align-items:flex-end;gap:4px}.arow .fld{flex:1;min-width:0}.arow button{width:28px;height:32px;border-radius:7px}' +
    '.addattr{display:flex;gap:4px}.addattr input{flex:1;min-width:0}.addattr button{width:auto;height:32px;padding:0 10px;border-radius:7px;font-size:12px}' +
    '.ro{display:flex;gap:8px;font-size:12px;min-width:0}.ro code{flex:none;font:11px ui-monospace,SFMono-Regular,Menlo,monospace;color:var(--strong)}.ro span{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--mute)}' +
    '.chk{display:flex;align-items:center;gap:8px;color:var(--strong);cursor:pointer}.chk input{margin:0;accent-color:var(--strong)}' +
    '.hint{margin-top:-6px;font-size:11px;color:var(--mute)}' +
    '.acts{display:flex;align-items:center;gap:6px}.grow{flex:1}.acts button,.ghost,.primary{width:auto;height:30px;padding:0 12px;border-radius:7px;font-size:12px;gap:5px}' +
    '.ghost{color:var(--strong)}.ghost:hover{background:var(--hover)}.primary{background:var(--strong);color:var(--inv)}.primary:hover{background:var(--strong);opacity:.9;color:var(--inv)}' +
    '.drop{display:flex;align-items:center;gap:12px;padding:8px;border-radius:9px;border:1px dashed var(--line)}.drop.over{border-color:var(--strong);background:var(--hover)}' +
    '.thumb{width:56px;height:56px;flex:none;object-fit:cover;border-radius:6px;background:repeating-conic-gradient(var(--hover) 0 25%,transparent 0 50%) 0 0/12px 12px}' +
    '.dz{display:flex;flex-direction:column;align-items:flex-start;gap:3px}.dz button{width:auto;height:28px;padding:0 10px;border-radius:7px;font-size:12px;background:var(--hover);color:var(--strong)}.dz small{font-size:11px;color:var(--mute)}';

  function build() {
    host = document.createElement('preview-edit-bar');
    root = host.attachShadow({ mode: 'open' });
    root.innerHTML = '<style>' + STYLE + '</style>' +
      '<div class="ui chip" hidden></div><div class="ui panel" role="dialog" aria-label="Element" hidden></div>' +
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
    chip = root.querySelector('.chip'); panel = root.querySelector('.panel');
    root.addEventListener('input', popInput); root.addEventListener('change', function (e) { if (e.target.name === 'file') chooseFile(e.target.files[0]); else popInput(e); });
    root.addEventListener('dragover', function (e) { var d = e.target.closest && e.target.closest('.drop'); if (d && e.dataTransfer.types.indexOf('Files') >= 0) { e.preventDefault(); d.classList.add('over'); } });
    root.addEventListener('dragleave', function (e) { var d = e.target.closest && e.target.closest('.drop'); if (d) d.classList.remove('over'); });
    root.addEventListener('drop', function (e) { var d = e.target.closest && e.target.closest('.drop'); if (d) { e.preventDefault(); d.classList.remove('over'); chooseFile(e.dataTransfer.files[0]); } });
    // The note's button keeps focus in the text, so the edit (and its note) stays open.
    root.addEventListener('mousedown', function (e) { if (e.target.closest('.toast button')) e.preventDefault(); });
    root.addEventListener('click', function (e) {
      if (e.target === help) { help.close(); return; }
      if (e.target.closest('.menu a')) { openMenu(false); return; }
      if (e.target.closest('.panel') && !e.target.closest('[data-act]')) return;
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
      else if (act === 'source' && !e.target.closest('.panel')) { store('source', b.getAttribute('data-v')); render(); }
      else if (act === 'toast' && toastEl._action) { var fn = toastEl._action; hideToast(); fn(); }
      else if (e.target.closest('.panel')) panelAct(act, b);
      else if (act === 'panel') { var el = chipEl || sel; if (el) { if (!panel.hidden && panelEl === el) closePanel(); else openPanel(el, null, 'element'); } }
      else if (act === 'parent') selectParent();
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
      '<li>Click anything that isn\'t text to select it. Its label has ↑ to select what contains it, and ⋯ for its menu. Right-click opens the same menu.</li>' +
      '<li>The menu has three tabs. Element: duplicate, copy, move, delete or make a component. Styles: search the theme\'s styles by name. Settings: addresses, descriptions and other attributes.</li>' +
      '<li>Replace an image by dropping a file on it, or from its Settings tab.</li>' +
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
      key(['Right-click'], 'Menu for what\'s under the pointer') + key([SHIFT + RET], 'Select the parent') +
      key([MOD + 'D'], 'Duplicate') + key([MOD + 'C', MOD + 'X', MOD + 'V'], 'Copy, cut, paste after') + key([MAC ? '⌫' : 'Delete'], 'Delete') + key(['Enter'], 'Save') + key(['Esc'], 'Cancel, or deselect') + key(['Tab', SHIFT + 'Tab'], 'Next or previous text') +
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

  // The element label and its panel (Element, Styles and Settings tabs): one template for ⋯ and right-click
  function box(el, rect, gap, floor) {
    var w = el.offsetWidth, h = el.offsetHeight, vw = innerWidth, vh = innerHeight - (floor || 0);
    var top = rect.bottom + gap;
    if (top + h > vh - 8) top = rect.top - gap - h;
    if (top < 8) top = Math.max(8, vh - h - 8);
    el.style.left = Math.min(Math.max(8, rect.left), vw - w - 8) + 'px'; el.style.top = top + 'px';
  }
  function btn(act, label, title, v) { return '<button data-act="' + act + '"' + (v != null ? ' data-v="' + esc(v) + '"' : '') + (title ? ' title="' + esc(title) + '" aria-label="' + esc(title) + '"' : '') + '>' + label + '</button>'; }
  function showChip(el) {
    clearTimeout(chipTimer); chipEl = el;
    var par = el === sel && parentOf(el);
    chip.innerHTML = (par ? btn('parent', svg('up', 14), 'Select parent: ' + labelOf(par) + ' (' + SHIFT + RET + ')') : '') +
      '<span class="lbl">' + esc(labelOf(el)) + '</span>' + btn('panel', svg('dots', 14), 'More options');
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
  function selectParent() { var p = sel && parentOf(sel); if (!p) return; var open = !panel.hidden, tab = panelTab; select(p); if (open) openPanel(p, null, tab); }

  var panelEl = null, panelTab = 'element', panelAt = null, panelForm = null, TABS = [['element', 'Element'], ['styles', 'Styles'], ['settings', 'Settings']];
  // Opens at a point (right-click), under the label (⋯), or where it was.
  function openPanel(el, at, tab, focus) {
    if (panelEl && panelEl !== el) closePanel();
    if (sel !== el) select(el);
    var r = el.getBoundingClientRect();
    if (!at) { var c = chip.getBoundingClientRect(); at = chip.hidden ? { x: r.left, y: r.bottom + 4 } : { x: c.left, y: c.bottom + 4 }; }
    panelEl = el; panelForm = null; panelAt = { dx: at.x - r.left, dy: at.y - r.top };
    showTab(tab || panelTab, focus);
  }
  function placePanel() {
    if (!panelEl || panel.hidden) return;
    if (!panelEl.isConnected) { closePanel(); return; }
    var r = panelEl.getBoundingClientRect(), x = r.left + panelAt.dx, y = r.top + panelAt.dy;
    box(panel, { left: x, right: x, top: y, bottom: y }, 2, barHidden ? 0 : 60);
  }
  function showTab(tab, focus) {
    if (tab !== 'settings' && popState) savePop();
    if (tab !== 'element') panelForm = null;
    panelTab = tab;
    var el = panelEl, body = tab === 'element' ? elementTab(el) : tab === 'styles' ? stylesTab(el) : settingsTab(el);
    panel.innerHTML = '<div class="ptop"><span class="lbl">' + esc(labelOf(el)) + '</span><span class="tabs" role="tablist">' +
      TABS.map(function (t) { return '<button role="tab" data-act="tab" data-v="' + t[0] + '" aria-selected="' + (t[0] === tab) + '">' + t[1] + '</button>'; }).join('') +
      '</span></div><div class="pbody" data-tab="' + tab + '">' + body + '</div>';
    panel.hidden = false;
    if (tab === 'styles') fillStyles('');
    if (tab === 'settings') afterSettings();
    placePanel();
    var f = (focus && panel.querySelector(focus)) || (tab === 'styles' ? panel.querySelector('[name=q]') : tab === 'element' ? panel.querySelector('.it:not([disabled])') : panel.querySelector('[aria-selected=true]'));
    if (f) { f.focus(); if (f.select && f.type === 'text') f.select(); }
  }
  function closePanel(revert) {
    if (popState) { if (revert) closePop(true); else savePop(); }
    panel.hidden = true; panelEl = null; panelForm = null;
  }
  function panelMove(dir) {
    var bs = Array.prototype.slice.call(panel.querySelectorAll('.pbody .it:not([disabled])')), i = bs.indexOf(root.activeElement);
    if (bs.length) bs[(i + dir + bs.length) % bs.length].focus();
  }
  function tabMove(dir) { var i = TABS.map(function (t) { return t[0]; }).indexOf(panelTab); showTab(TABS[(i + dir + TABS.length) % TABS.length][0], '[aria-selected=true]'); }

  // Element tab
  function compName(el) { var c = el && el._manifestComponent; return c ? String(c).split('/').pop() : null; }
  function instanceOf(el) {
    var name = compName(el); if (!name) return null;
    var ids = [], mine = el.getAttribute('data-component');
    document.querySelectorAll('[data-component]').forEach(function (n) { var id = n.getAttribute('data-component'); if (compName(n) === name && ids.indexOf(id) < 0) ids.push(id); });
    return { name: name, nth: ids.indexOf(mine), count: ids.length };
  }
  function item(act, label, keys, off, cls) { return '<button class="it' + (cls ? ' ' + cls : '') + '" role="menuitem" data-act="' + act + '"' + (off ? ' disabled' : '') + '><span>' + esc(label) + '</span>' + (keys ? '<kbd>' + keys + '</kbd>' : '') + '</button>'; }
  function slug(s) { return String(s).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'block'; }
  function elementTab(el) {
    if (panelForm === 'component') {
      return '<div class="set">' + field('cname', 'Component name', slug(labelOf(el))) +
        '<small class="hint">Saved as its own file in components/. Copies you place later all share it.</small>' +
        '<div class="acts"><span class="grow"></span><button data-act="form-cancel" class="ghost">Cancel</button><button data-act="make" class="primary">Make component</button></div></div>';
    }
    var par = parentOf(el), inst = instanceOf(el);
    return item('parent', par ? 'Select parent: ' + labelOf(par) : 'Select parent', SHIFT + RET, !par) +
      item('source', inst ? 'Open component file' : 'Open source file') +
      item('chat', 'Copy for chat') + '<hr>' +
      item('duplicate', 'Duplicate', MOD + 'D') + item('copy', 'Copy', MOD + 'C') + item('cut', 'Cut', MOD + 'X') +
      item('paste', 'Paste after', MOD + 'V', !session('clip')) +
      item('up', 'Move up') + item('down', 'Move down') + '<hr>' +
      (inst ? item('detach', 'Detach this copy') : item('component', 'Make component…')) + '<hr>' +
      item('delete', 'Delete', MAC ? '⌫' : 'Del', false, 'danger');
  }

  // Structural edits change the files, then the page reloads (undo history and the mode survive it).
  var DONE = { duplicate: 'Duplicated in ', delete: 'Deleted from ', cut: 'Cut from ', paste: 'Pasted in ', up: 'Moved up in ', down: 'Moved down in ', component: 'Made a component from it in ', detach: 'Detached the copy in ' };
  function structure(op, el, extra) {
    el = el || sel; if (!el) return;
    if (active) commit();
    if (popState) savePop();
    var inst = instanceOf(el), body = Object.assign(identity(el), { op: op }, extra || {});
    if (inst && op !== 'component') body.instance = inst;
    if (op === 'paste') { body.clip = session('clip'); if (!body.clip) { toast('Nothing to paste. Copy or cut something first.'); return; } }
    var clip = function (res) { if (!res.clip) return; session('clip', res.clip); if (navigator.clipboard) navigator.clipboard.writeText(res.markup).catch(function () { }); };
    post('/__edit/structure', body).then(function (res) {
      if (res.status === 'ok') { clip(res); closePanel(); toast('Copied. Select something and press ' + MOD + 'V to paste after it.'); return; }
      if (res.status !== 'written') { toast(res.reason || 'Not changed.', true); return; }
      clip(res);
      remember({ kind: 'struct', id: res.undo, label: res.created || res.file });
      session('notice', { text: DONE[op] + (res.created || res.file) + (op === 'cut' ? '. Select something and press ' + MOD + 'V to paste after it.' : ''), undo: true });
      location.reload();
    }, function (e) { toast(serverError(e).replace('Not saved', 'Not changed'), true); });
  }

  // Styles tab: the theme's utility classes by plain name, class name trailing
  var catalog = null, GROUPS = { layout: ['Layout', '#3b82f6'], align: ['Alignment', '#0ea5e9'], space: ['Spacing', '#10b981'], size: ['Size', '#14b8a6'], type: ['Text', '#8b5cf6'], color: ['Color', ''], border: ['Border and corners', '#f97316'], effects: ['Effects', '#ec4899'], manifest: ['Manifest', '#DFAC20'] };
  function themeVars() {
    var out = {};
    var walk = function (rules) {
      for (var i = 0; i < rules.length; i++) {
        var r = rules[i];
        if (r.style && r.selectorText && /:root|:host|^html\b/.test(r.selectorText)) for (var j = 0; j < r.style.length; j++) if (r.style[j].indexOf('--') === 0) out[r.style[j]] = 1;
        if (r.cssRules) walk(r.cssRules);
      }
    };
    for (var s = 0; s < document.styleSheets.length; s++) { try { walk(document.styleSheets[s].cssRules); } catch (e) { } }
    return Object.keys(out);
  }
  function nice(s) { s = s.replace(/-/g, ' '); return s.charAt(0).toUpperCase() + s.slice(1); }
  function buildCatalog() {
    var L = [], vars = themeVars(), add = function (k, g, c, n, sw) { L.push({ k: k, g: g, c: c, n: n, sw: sw }); };
    var named = function (prefix) { return vars.filter(function (v) { return v.indexOf(prefix) === 0 && v.length > prefix.length; }).map(function (v) { return v.slice(prefix.length); }); };
    [['row', 'Row: side by side'], ['col', 'Column: stacked'], ['row-wrap', 'Row that wraps'], ['col-wrap', 'Column that wraps'], ['flex', 'Flexible box'], ['grid', 'Grid'], ['block', 'Block'], ['inline-block', 'Inline block'], ['hidden', 'Hidden']].forEach(function (a) { add('layout', 'display', a[0], a[1]); });
    add('layout', 'center', 'center', 'Center contents');
    [2, 3, 4, 6].forEach(function (n) { add('layout', 'cols', 'grid-cols-' + n, n + ' grid columns'); });
    [['start', 'Start'], ['center', 'Center'], ['end', 'End'], ['stretch', 'Stretch']].forEach(function (a) { add('align', 'items', 'items-' + a[0], 'Align items: ' + a[1]); });
    [['start', 'Start'], ['center', 'Center'], ['end', 'End'], ['between', 'Space between'], ['around', 'Space around']].forEach(function (a) { add('align', 'justify', 'justify-' + a[0], 'Justify: ' + a[1]); });
    [['left', 'Left'], ['center', 'Center'], ['right', 'Right']].forEach(function (a) { add('align', 'talign', 'text-' + a[0], 'Text align: ' + a[1]); });
    add('align', 'mx', 'mx-auto', 'Center horizontally');
    var steps = [0, 1, 2, 3, 4, 6, 8, 10, 12, 16, 20, 24];
    [['gap', 'Gap'], ['p', 'Padding'], ['px', 'Padding left and right'], ['py', 'Padding top and bottom'], ['m', 'Margin'], ['mx', 'Margin left and right'], ['my', 'Margin top and bottom'], ['mt', 'Margin top'], ['mb', 'Margin bottom']].forEach(function (s) {
      steps.forEach(function (n) { add('space', s[0], s[0] + '-' + n, s[1] + ' ' + n); });
    });
    named('--spacing-').forEach(function (n) { if (/width/.test(n)) add('size', 'maxw', 'max-w-' + n, 'Max width: ' + nice(n)); else { add('space', 'p', 'p-' + n, 'Padding: ' + nice(n)); add('space', 'gap', 'gap-' + n, 'Gap: ' + nice(n)); } });
    named('--container-').forEach(function (n) { add('size', 'maxw', 'max-w-' + n, 'Max width: ' + n); });
    [['w-full', 'Full width', 'w'], ['w-fit', 'Fit width to content', 'w'], ['w-auto', 'Automatic width', 'w'], ['h-full', 'Full height', 'h'], ['min-h-dvh', 'At least the screen\'s height', 'minh']].forEach(function (a) { add('size', a[2], a[0], a[1]); });
    var sizes = named('--text-').filter(function (n) { return n.indexOf('-') < 0 || !/--/.test(n); });
    (sizes.length ? sizes : ['xs', 'sm', 'base', 'lg', 'xl', '2xl', '3xl', '4xl', '5xl']).forEach(function (n) { add('type', 'tsize', 'text-' + n, 'Text size: ' + n); });
    [['normal', 'Normal'], ['medium', 'Medium'], ['semibold', 'Semibold'], ['bold', 'Bold']].forEach(function (a) { add('type', 'weight', 'font-' + a[0], 'Weight: ' + a[1]); });
    named('--font-').filter(function (n) { return !/^weight-/.test(n); }).forEach(function (n) { add('type', 'family', 'font-' + n, 'Font: ' + nice(n)); });
    [['italic', 'Italic', 'italic'], ['uppercase', 'Uppercase', 'case'], ['capitalize', 'Capitalize words', 'case'], ['underline', 'Underline', 'deco'], ['no-underline', 'No underline', 'deco'], ['truncate', 'Cut off with …', 'trunc'],
      ['leading-tight', 'Line height: tight', 'leading'], ['leading-normal', 'Line height: normal', 'leading'], ['leading-relaxed', 'Line height: relaxed', 'leading']].forEach(function (a) { add('type', a[2], a[0], a[1]); });
    named('--color-').forEach(function (n) {
      var sw = 'var(--color-' + n + ')';
      add('color', 'tcolor', 'text-' + n, 'Text color: ' + nice(n), sw); add('color', 'bg', 'bg-' + n, 'Background: ' + nice(n), sw); add('color', 'bcolor', 'border-' + n, 'Border color: ' + nice(n), sw);
    });
    [['border', 'Border'], ['border-2', 'Thick border'], ['border-0', 'No border']].forEach(function (a) { add('border', 'bw', a[0], a[1]); });
    add('border', 'radius', 'rounded', 'Rounded corners');
    named('--radius-').forEach(function (n) { add('border', 'radius', 'rounded-' + n, 'Rounded corners: ' + n); });
    add('border', 'radius', 'rounded-none', 'Square corners'); add('border', 'radius', 'rounded-full', 'Pill or circle');
    named('--shadow-').forEach(function (n) { add('effects', 'shadow', 'shadow-' + n, 'Shadow: ' + n); });
    add('effects', 'shadow', 'shadow-none', 'No shadow');
    [50, 75].forEach(function (n) { add('effects', 'opacity', 'opacity-' + n, 'Opacity: ' + n + '%'); });
    ['brand', 'accent', 'positive', 'negative'].forEach(function (n) { add('manifest', 'tone', n, nice(n) + ' colors', vars.indexOf('--color-' + n + '-surface') >= 0 ? 'var(--color-' + n + '-surface)' : null); });
    [['ghost', 'Ghost'], ['outlined', 'Outlined'], ['transparent', 'Transparent']].forEach(function (a) { add('manifest', 'look', a[0], a[1] + ' style'); });
    add('manifest', 'msize', 'sm', 'Small'); add('manifest', 'msize', 'lg', 'Large'); add('manifest', 'prose', 'prose', 'Article text (prose)');
    return L;
  }
  function classesOf(el) { return (el.getAttribute('class') || '').split(/\s+/).filter(function (c) { return c && !/^preview-edit/.test(c); }); }
  function stylesTab(el) {
    if (!catalog) catalog = buildCatalog();
    return '<div class="sh"><input type="search" name="q" placeholder="Search styles, like padding or brand" spellcheck="false" autocomplete="off"><div class="have"></div></div><div class="list" role="listbox"></div>';
  }
  var CLASS_OK = /^[^\s"'<>`]{1,120}$/;
  function fillStyles(q) {
    var el = panelEl, list = panel.querySelector('.list'), have = panel.querySelector('.have'); if (!el || !list) return;
    var on = classesOf(el), words = q.toLowerCase().split(/\s+/).filter(Boolean);
    have.innerHTML = on.length ? on.map(function (c) { return '<button class="tag" data-act="cls" data-v="' + esc(c) + '" title="Remove ' + esc(c) + '">' + esc(c) + svg('close', 11) + '</button>'; }).join('') : '<span class="none">No styles yet</span>';
    var hits = catalog.filter(function (e) { var s = (e.n + ' ' + e.c + ' ' + GROUPS[e.k][0]).toLowerCase(); return words.every(function (w) { return s.indexOf(w) >= 0; }); });
    var row = function (e) {
      var dot = e.sw ? '<span class="ic" style="background:' + esc(e.sw) + '"></span>' : '<span class="ic dot" style="--c:' + GROUPS[e.k][1] + '"></span>';
      return '<button class="it st" role="option" data-act="cls" data-v="' + esc(e.c) + '" aria-pressed="' + (on.indexOf(e.c) >= 0) + '">' + dot + '<span class="nm">' + esc(e.n) + '</span><code>' + esc(e.c) + '</code><span class="ck">' + (on.indexOf(e.c) >= 0 ? '✓' : '') + '</span></button>';
    };
    var html = '', raw = q.trim();
    if (raw && CLASS_OK.test(raw) && on.indexOf(raw) < 0 && !catalog.some(function (e) { return e.c === raw; })) html += '<button class="it st" data-act="cls" data-v="' + esc(raw) + '"><span class="ic dot"></span><span class="nm">Add class</span><code>' + esc(raw) + '</code><span class="ck"></span></button>';
    if (words.length) html += hits.slice(0, 120).map(row).join('');
    else { var last = null; hits.forEach(function (e) { if (e.k !== last) { html += '<div class="grp">' + GROUPS[e.k][0] + '</div>'; last = e.k; } html += row(e); }); }
    list.innerHTML = html || '<div class="none">No styles match. Ask in chat for anything custom.</div>';
  }
  function toggleClass(c) {
    var el = panelEl; if (!el || !CLASS_OK.test(c)) return;
    var on = classesOf(el), entry = catalog && catalog.filter(function (e) { return e.c === c; })[0], add = [], remove = [];
    if (on.indexOf(c) >= 0) remove.push(c);
    else {
      add.push(c);
      if (entry) on.forEach(function (x) { if (catalog.some(function (e) { return e.c === x && e.g === entry.g && e.k === entry.k; })) remove.push(x); });
    }
    saveClasses(el, add, remove);
  }
  function applyTo(n, body) {
    if (body.set) setAttrs(n, body.set);
    if (body.classes) {
      (body.classes.remove || []).forEach(function (c) { n.classList.remove(c); });
      (body.classes.add || []).forEach(function (c) { n.classList.add(c); });
      if (!n.classList.length) n.removeAttribute('class');
    }
  }
  function saveClasses(el, add, remove) {
    var body = Object.assign(identity(el), { set: {}, classes: { add: add, remove: remove } }), back = { classes: { add: remove, remove: add } };
    applyTo(el, body); fillStyles(qValue());
    post('/__edit/attr', body).then(function (res) {
      if (res.status === 'written') { attrApplied(res, body, el); remember({ kind: 'attr', body: body, label: res.file }); return; }
      if (res.status === 'noop') return;
      applyTo(el, back); fillStyles(qValue()); toast(res.reason || 'Not saved.', true);
    }, function (e) { applyTo(el, back); fillStyles(qValue()); toast(serverError(e), true); });
  }
  function qValue() { var q = panel.querySelector('[name=q]'); return q ? q.value : ''; }

  // Settings tab: every attribute but class. Changes show as you type and save on Save, Enter or closing the panel.
  var RUNTIME = /^(x-cloak|class)$/, CODE = /^(x-|:|@|v-)/;
  function field(name, label, value, extra) { return '<label class="fld"><span>' + esc(label) + '</span><input type="text" name="' + esc(name) + '" value="' + esc(value == null ? '' : value) + '" spellcheck="false" autocomplete="off"' + (extra || '') + '></label>'; }
  function settingsTab(el) {
    if (!popState || popState.el !== el) popState = { el: el, ident: identity(el), orig: attrsOf(el), set: {} };
    var st = popState, a = attrsOf(el), k = kindOf(el), shown = {}, html = '<div class="set">';
    if (k === 'image') {
      shown.src = shown.alt = shown.srcset = 1;
      html += '<div class="drop"><img class="thumb" alt=""><div class="dz"><button data-act="pop-choose" class="ghost">Replace image…</button><small>or drop one here</small></div></div>' +
        '<input type="file" name="file" accept="image/png,image/jpeg,image/gif,image/webp,image/avif,image/svg+xml,image/x-icon" hidden>' +
        '<label class="fld up"' + (st.file ? '' : ' hidden') + '><span>Save to</span><select name="folder"></select></label>' +
        '<label class="fld nf" hidden><span>New folder</span><input type="text" name="newfolder" placeholder="assets/images" spellcheck="false" autocomplete="off"></label>' +
        (st.file ? '' : field('src', 'Address', a.src)) +
        field('alt', 'Description', a.alt) + '<small class="hint">Read aloud by screen readers and used by search engines.</small>';
    }
    if (k === 'link') {
      shown.href = shown.target = 1;
      var links = {};
      document.querySelectorAll('a[href]').forEach(function (n) { var h = n.getAttribute('href'); if (/^\/(?!\/)/.test(h)) links[h] = 1; });
      html += field('href', 'Link to', a.href, ' list="pe-links"') +
        '<datalist id="pe-links">' + Object.keys(links).sort().map(function (h) { return '<option value="' + esc(h) + '">'; }).join('') + '</datalist>' +
        '<div class="acts"><label class="chk"><input type="checkbox" name="blank"' + (a.target === '_blank' ? ' checked' : '') + '> Open in a new tab</label><span class="grow"></span><button data-act="pop-test" class="ghost">Test link ' + svg('open', 12) + '</button></div>';
    }
    var rest = Object.keys(a).filter(function (n) { return !shown[n] && !RUNTIME.test(n); });
    var plain = rest.filter(function (n) { return !CODE.test(n); }), code = rest.filter(function (n) { return CODE.test(n); });
    html += '<div class="grp">' + (k ? 'Other attributes' : 'Attributes') + '</div>' +
      plain.map(function (n) { return '<div class="arow">' + field('a:' + n, n, a[n]) + btn('attr-rm', svg('close', 12), 'Remove ' + n, n) + '</div>'; }).join('') +
      '<div class="addattr"><input type="text" name="newname" placeholder="Name" spellcheck="false" autocomplete="off"><input type="text" name="newval" placeholder="Value" spellcheck="false" autocomplete="off"><button data-act="attr-add" class="ghost">Add</button></div>';
    if (code.length) html += '<div class="grp">Set by code</div>' + code.map(function (n) { return '<div class="ro" title="Ask in chat to change this"><code>' + esc(n) + '</code><span>' + esc(a[n]) + '</span></div>'; }).join('');
    return html + '<div class="acts"><span class="grow"></span><button data-act="pop-cancel" class="ghost">Cancel</button><button data-act="pop-save" class="primary">Save</button></div></div>';
  }
  function afterSettings() {
    var st = popState; if (!st || kindOf(st.el) !== 'image') return;
    panel.querySelector('.thumb').src = st.url || st.el.currentSrc || st.el.src;
    if (st.folders) fillFolders(st, st.folders);
    else post('/__edit/folders', {}).then(function (r) { st.folders = (r && r.folders) || []; if (popState === st && panelTab === 'settings') fillFolders(st, st.folders); }, function () { st.folders = []; if (popState === st) fillFolders(st, []); });
  }
  function fillFolders(st, folders) {
    var dd = panel.querySelector('[name=folder]'); if (!dd) return;
    var cur = null;
    try { var u = new URL(st.orig.src || '', location.href); if (u.origin === location.origin) cur = decodeURIComponent(u.pathname).replace(/^\/+/, '').split('/').slice(0, -1).join('/'); } catch (e) { }
    var paths = folders.map(function (f) { return f.path; }), pick = st.folder || (cur && paths.indexOf(cur) >= 0 ? cur : paths.indexOf(store('folder')) >= 0 ? store('folder') : paths.filter(function (p) { return /^assets(\/|$)/.test(p); })[0] || paths[0] || 'assets');
    if (paths.indexOf(pick) < 0) paths.unshift(pick);
    dd.innerHTML = paths.map(function (p) { return '<option value="' + esc(p) + '"' + (p === pick ? ' selected' : '') + '>' + esc(p) + '</option>'; }).join('') + '<option value="">New folder…</option>';
  }
  function liveSet(n, v) { var st = popState; if (!st) return; st.set[n] = v; try { setAttrs(st.el, (function () { var o = {}; o[n] = v; return o; })()); } catch (e) { } }
  function chooseFile(file) {
    var st = popState; if (!st || kindOf(st.el) !== 'image' || !file) return;
    if (!/^image\//.test(file.type)) { toast('That isn\'t an image.', true); return; }
    st.file = file;
    if (st.url) URL.revokeObjectURL(st.url);
    st.url = URL.createObjectURL(file);
    st.el.removeAttribute('srcset'); st.el.src = st.url;
    delete st.set.src;
    showTab('settings', '[name=folder]');
  }
  function popInput(e) {
    var t = e.target;
    if (t.name === 'q') { fillStyles(t.value); return; }
    var st = popState; if (!st) return;
    if (t.name === 'href' || t.name === 'alt') liveSet(t.name, t.value);
    else if (t.name === 'blank') liveSet('target', t.checked ? '_blank' : st.orig.target === '_blank' ? null : st.orig.target == null ? null : st.orig.target);
    else if (t.name === 'src') { if (st.orig.srcset != null) liveSet('srcset', null); liveSet('src', t.value); }
    else if (t.name && t.name.indexOf('a:') === 0) liveSet(t.name.slice(2), t.value);
    else if (t.name === 'folder') { st.folder = t.value; panel.querySelector('.nf').hidden = t.value !== ''; if (!t.value) panel.querySelector('[name=newfolder]').focus(); }
  }
  var ATTR_NAME = /^[a-zA-Z_][\w.-]*(:[\w.-]+)?$/;
  function addAttr() {
    var n = panel.querySelector('[name=newname]').value.trim(), v = panel.querySelector('[name=newval]').value;
    if (!n) { panel.querySelector('[name=newname]').focus(); return; }
    if (!ATTR_NAME.test(n) || CODE.test(n) || /^on/i.test(n) || n.toLowerCase() === 'class') { toast(/^on/i.test(n) || CODE.test(n) ? 'Scripts and code can\'t be added here. Ask in chat.' : n.toLowerCase() === 'class' ? 'Use the Styles tab for classes.' : 'That isn\'t a valid attribute name.', true); return; }
    liveSet(n.toLowerCase(), v);
    showTab('settings', '[name=newname]');
  }
  function closePop(revert) {
    var st = popState; if (!st) return;
    popState = null;
    if (revert) { var back = {}; Object.keys(attrsOf(st.el)).concat(Object.keys(st.orig)).forEach(function (n) { if (!RUNTIME.test(n)) back[n] = n in st.orig ? st.orig[n] : null; }); setAttrs(st.el, back); }
    if (st.url) setTimeout(function () { URL.revokeObjectURL(st.url); }, 5000);
  }
  // A new image's address, written the way the old one was: root-relative unless it was relative.
  function srcLike(old, rel) { return old && !/^(\/|[a-z][\w+.-]*:)/i.test(old) ? rel : '/' + rel; }
  function savePop() {
    var st = popState; if (!st) return true;
    var set = Object.assign({}, st.set), v = function (n) { var i = panel.querySelector('[name=' + n + ']'); return i ? i.value : ''; };
    if ('href' in set && !String(set.href).trim()) { toast('Add an address for the link.', true); return false; }
    if (st.file) {
      var folder = (st.folder != null ? st.folder : v('folder')) || v('newfolder');
      folder = String(folder || '').trim().replace(/^\/+|\/+$/g, '');
      if (!folder) { toast('Choose a folder for the image.', true); return false; }
      closePop(false);
      store('folder', folder);
      fetch('/__edit/upload', { method: 'POST', headers: { 'X-Manifest-Edit': token, 'X-File-Name': encodeURIComponent(st.file.name), 'X-Folder': encodeURIComponent(folder) }, body: st.file })
        .then(function (r) { if (r.status === 403) throw new Error('stale'); return r.json(); }, function () { throw new Error('down'); })
        .then(function (r) {
          if (r.status !== 'ok') throw new Error(r.reason);
          set.src = srcLike(st.orig.src, r.path.split('/').map(encodeURIComponent).join('/'));
          if (st.orig.srcset != null) set.srcset = null;
          st.el.setAttribute('src', set.src);
          return saveAttrs(st.el, st.ident, set);
        })
        .catch(function (e) { setAttrs(st.el, { src: st.orig.src == null ? null : st.orig.src, srcset: st.orig.srcset == null ? null : st.orig.srcset }); toast(e.message === 'stale' || e.message === 'down' ? serverError(e) : 'Not saved: ' + e.message, true); });
      return true;
    }
    closePop(false);
    if (Object.keys(set).length) saveAttrs(st.el, st.ident, set);
    return true;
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
  function panelAct(act, b) {
    var el = panelEl || sel; if (!el) return;
    var v = b.getAttribute('data-v');
    if (act === 'tab') showTab(v);
    else if (act === 'parent') selectParent();
    else if (act === 'source') { closePanel(); openSource(el); }
    else if (act === 'chat') { closePanel(); copyForChat(el); }
    else if (act === 'component') { panelForm = 'component'; showTab('element', '[name=cname]'); }
    else if (act === 'form-cancel') { panelForm = null; showTab('element'); }
    else if (act === 'make') { var n = panel.querySelector('[name=cname]').value.trim(); structure('component', el, { name: n }); }
    else if (/^(duplicate|copy|cut|paste|up|down|detach|delete)$/.test(act)) structure(act, el);
    else if (act === 'cls') toggleClass(v);
    else if (act === 'attr-rm') { liveSet(v, null); showTab('settings'); }
    else if (act === 'attr-add') addAttr();
    else if (act === 'pop-save') { if (savePop()) closePanel(); }
    else if (act === 'pop-cancel') closePanel(true);
    else if (act === 'pop-choose') panel.querySelector('[name=file]').click();
    else if (act === 'pop-test') { var h = panel.querySelector('[name=href]').value.trim(); if (h) window.open(h, '_blank', 'noopener'); }
  }

  function setMode(on) {
    mode = on;
    if (!on) { if (active) commit(); setHover(null); closePanel(); select(null); setTarget(null); hideChip(); }
    session('mode', on);
    render();
  }
  function setHidden(h) { barHidden = h; place(); store('hidden', h); if (h) setMode(false); else toast('Tap ' + OPT + ' to switch preview and edit.'); }

  build();
  loadInfo();
  barHidden = !!store('hidden'); place();
  var saved = session('mode');
  setMode(!barHidden && (saved != null ? saved : !!store('startInEdit')));
  var notice = session('notice');
  if (notice) { session('notice', null); toast(notice.text || notice, false, notice.undo ? { label: 'Undo', fn: function () { step(true); } } : null); }

  // Input. Holding Option/Alt flips the mode for one click: use the page while editing, or edit once while previewing.
  function isAlt(e) { return e.key === 'Alt' || e.code === 'AltLeft' || e.code === 'AltRight' || e.keyCode === 18; }
  function flipped(e) { return e.altKey && !e.metaKey && !e.ctrlKey; }
  function editing(e) { return !barHidden && (mode !== flipped(e)); }
  function typingIn(t) { return t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName)); }

  document.addEventListener('keydown', function (e) {
    if (help.open) return;
    var inner = e.composedPath()[0];
    if (e.target === host && inner && /^(INPUT|SELECT|TEXTAREA)$/.test(inner.tagName)) {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); if (inner.name === 'q' && inner.value) { inner.value = ''; fillStyles(''); } else closePanel(true); }
      else if (e.key === 'Enter' && inner.tagName === 'INPUT' && !e.isComposing) {
        e.preventDefault(); e.stopPropagation();
        if (inner.name === 'q') { var first = panel.querySelector('.list .it'); if (first) first.click(); }
        else if (inner.name === 'cname') panelAct('make', inner);
        else if (inner.name === 'newname' || inner.name === 'newval') addAttr();
        else if (savePop()) closePanel();
      }
      else if (e.key === 'ArrowDown' && inner.name === 'q') { e.preventDefault(); panelMove(1); }
      return;
    }
    if (!panel.hidden && e.target === host) {
      var onTab = inner && inner.getAttribute && inner.getAttribute('role') === 'tab';
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closePanel(true); return; }
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); e.stopPropagation(); panelMove(e.key === 'ArrowUp' ? -1 : 1); return; }
      if (onTab && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) { e.preventDefault(); e.stopPropagation(); tabMove(e.key === 'ArrowLeft' ? -1 : 1); return; }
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
    if (sel && mode && !typingIn(e.target) && shortcut(e)) { e.preventDefault(); e.stopPropagation(); return; }
    if (e.altKey && !e.metaKey && !e.ctrlKey && !e.shiftKey && e.code === 'KeyZ' && !typingIn(e.target)) { e.preventDefault(); step(true); }
    else if (e.altKey && !e.metaKey && !e.ctrlKey && e.shiftKey && e.code === 'KeyZ' && !typingIn(e.target)) { e.preventDefault(); step(false); }
    else if (e.key === '?' && !e.altKey && !e.metaKey && !e.ctrlKey && !typingIn(e.target)) { e.preventDefault(); openHelp(); }
    else if (e.key === 'Escape' && !panel.hidden) closePanel(true);
    else if (e.key === 'Escape' && !menu.hidden) openMenu(false);
    else if (e.key === 'Escape' && sel) select(null);
    else if (e.key === 'Escape' && mode) setMode(false);
  }, true);
  // Keys for the selected element. Copy leaves selected page text to the browser.
  function shortcut(e) {
    var mod = MAC ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey;
    if (e.key === 'Enter' && e.shiftKey && !e.altKey && !e.metaKey && !e.ctrlKey) { selectParent(); return true; }
    if ((e.key === 'Backspace' || e.key === 'Delete') && !e.altKey && !e.metaKey && !e.ctrlKey && !e.shiftKey) { structure('delete'); return true; }
    if (!mod || e.altKey || e.shiftKey) return false;
    var k = /^Key[A-Z]$/.test(e.code) ? e.code.slice(3).toLowerCase() : String(e.key || '').toLowerCase();
    if (k === 'd') { structure('duplicate'); return true; }
    if (k === 'c') { if (String(getSelection() || '')) return false; structure('copy'); return true; }
    if (k === 'x') { structure('cut'); return true; }
    if (k === 'v' && session('clip')) { structure('paste'); return true; }
    return false;
  }
  document.addEventListener('keyup', function (e) {
    if (isAlt(e) && altDown && Date.now() - altDown < 600 && !e.ctrlKey && !e.metaKey && !e.shiftKey && !barHidden && !help.open) setMode(!mode);
    if (isAlt(e)) { altDown = 0; if (hover && !mode) setHover(null); }
  }, true);
  window.addEventListener('blur', function () { altDown = 0; setHover(null); });

  document.addEventListener('mousedown', function (e) {
    altDown = 0;
    if (passing || e.target === host) return;
    if (!menu.hidden) openMenu(false);
    if (!panel.hidden) closePanel();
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
    if (sel || !panel.hidden) return;
    if (p) { if (p !== chipEl) showChip(p); else clearTimeout(chipTimer); } else if (chipEl) hideChipSoon();
  }, true);
  document.addEventListener('contextmenu', function (e) {
    if (e.target === host || !editing(e) || (active && active.el.contains(e.target))) return;
    var el = pickAt(e.target); if (!el) return;
    e.preventDefault(); e.stopPropagation();
    if (active) commit();
    if (!panel.hidden) closePanel();
    openPanel(el, { x: e.clientX, y: e.clientY }, 'element');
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
    openPanel(p, null, 'settings'); chooseFile(e.dataTransfer.files[0]);
  }, true);
  var reflowing = 0;
  function reflow() {
    if (reflowing) return;
    reflowing = requestAnimationFrame(function () { reflowing = 0; placeChip(); placePanel(); });
  }
  window.addEventListener('scroll', reflow, true);
  window.addEventListener('resize', reflow);
  document.addEventListener('focusout', function (e) { if (active && e.target === active.el) commit(); }, true);
})();
