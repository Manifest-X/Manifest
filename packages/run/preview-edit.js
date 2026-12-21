// Preview editing (mnfst-run). A bar at the bottom switches between preview and edit; in edit mode
// clicking text edits it, Enter or clicking away saves to its source, Escape cancels.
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

  function store(k, v) { try { if (v === undefined) return JSON.parse(localStorage.getItem('preview-edit:' + k)); localStorage.setItem('preview-edit:' + k, JSON.stringify(v)); } catch (e) { } }
  function session(k, v) { try { if (v === undefined) return JSON.parse(sessionStorage.getItem('preview-edit:' + k)); sessionStorage.setItem('preview-edit:' + k, JSON.stringify(v)); } catch (e) { } }
  function sourceSetting() { var s = store('source'); return s === 'select' || s === 'save' ? s : 'none'; }

  // Outlines in the first-declared cascade layer: its !important rules outrank the page's own.
  var css = document.createElement('style');
  css.textContent = '@layer preview-edit{' +
    '[data-preview-edit-hover]{outline:1px dashed rgba(120,120,130,.9)!important;outline-offset:2px!important;cursor:text!important}' +
    '[data-preview-edit-active]{outline:2px solid rgba(120,120,130,.95)!important;outline-offset:2px!important;cursor:text!important;-webkit-user-select:text!important;user-select:text!important;-webkit-user-modify:read-write-plaintext-only!important}}';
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
    close: '<path d="M18 6 6 18"/><path d="m6 6 12 12"/>',
    open: '<path d="M15 3h6v6"/><path d="M10 14 21 3"/><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/>'
  };
  function svg(name, size) { return '<svg viewBox="0 0 24 24" width="' + (size || 16) + '" height="' + (size || 16) + '" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + ICON[name] + '</svg>'; }
  var STYLE = '.wrap{position:relative;font:13px/1.35 system-ui,-apple-system,"Segoe UI",sans-serif;color:var(--strong);text-align:left;letter-spacing:normal;text-transform:none;direction:ltr;' +
    '--bg:rgba(255,255,255,.92);--line:rgba(0,0,0,.1);--fg:#52525b;--strong:#18181b;--on:rgba(0,0,0,.08);--hover:rgba(0,0,0,.05);--mute:#71717a;--err:#b42318;--shadow:0 8px 28px rgba(0,0,0,.12),0 1px 3px rgba(0,0,0,.08)}' +
    ':host([data-scheme=dark]) .wrap{--bg:rgba(30,30,33,.92);--line:rgba(255,255,255,.12);--fg:#a1a1aa;--strong:#fafafa;--on:rgba(255,255,255,.14);--hover:rgba(255,255,255,.07);--mute:#8b8b94;--err:#f97066;--shadow:0 8px 28px rgba(0,0,0,.5),0 1px 3px rgba(0,0,0,.4)}' +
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
    '.toast.err{color:var(--err)}.toast[hidden]{display:none}';

  function build() {
    host = document.createElement('preview-edit-bar');
    root = host.attachShadow({ mode: 'open' });
    root.innerHTML = '<style>' + STYLE + '</style><div class="wrap">' +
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
    // The note's button keeps focus in the text, so the edit (and its note) stays open.
    root.addEventListener('mousedown', function (e) { if (e.target.closest('.toast button')) e.preventDefault(); });
    root.addEventListener('click', function (e) {
      if (e.target === help) { help.close(); return; }
      if (e.target.closest('.menu a')) { openMenu(false); return; }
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
  var HOST = { all: 'initial', display: 'block', position: 'fixed', left: '50%', right: 'auto', top: 'auto', bottom: '16px', width: 'auto', height: 'auto',
    margin: '0', padding: '0', transform: 'translateX(-50%)', 'z-index': '2147483647', visibility: 'visible', opacity: '1', 'pointer-events': 'auto', contain: 'layout style' };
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
      '<li>Each change saves where the text comes from: the page, a component, a markdown or data file, or a translation.</li>' +
      '<li>Text from a cloud record saves to the record, so it changes everywhere that record shows, published sites included.</li>' +
      '<li>Only the words change. Formatting, links and layout stay as they are.</li>' +
      '<li>Text a script works out, like a total or a date, can\'t be edited here and shows no outline.</li></ul>' +
      '<h4>Everything else</h4><ul>' +
      '<li>For layout, styling, new pages and features, ask in chat. The preview updates as the files change.</li>' +
      '<li>Changes stay on your computer until they\'re published. Staging is for checking them, and the live site is what everyone sees.</li>' +
      '<li>To publish, ask in chat to put it on staging or take it live.</li></ul>' +
      '<h4>Shortcuts</h4><dl class="keys">' +
      key(['Tap ' + OPT], 'Switch between preview and edit') + key([OPT + ' click'], 'Use the page while editing') +
      key(['Enter'], 'Save') + key(['Esc'], 'Cancel') + key(['Tab', SHIFT + 'Tab'], 'Next or previous text') +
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
  function setMode(on) {
    mode = on;
    if (!on) { if (active) commit(); setHover(null); }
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
    else if (e.key === 'Escape' && !menu.hidden) openMenu(false);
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
    if (active && !active.el.contains(e.target)) commit();
    if (e.button !== 0 || !editing(e) || (active && active.el.contains(e.target))) return;
    var el = leafAt(e.target);
    if (!el) return;
    e.preventDefault(); e.stopPropagation();
    begin(el, e.clientX, e.clientY);
  }, true);
  document.addEventListener('click', function (e) {
    if (passing || e.target === host) return;
    if (active && active.el.contains(e.target)) { e.preventDefault(); e.stopPropagation(); return; }
    if (editing(e) && leafAt(e.target)) { e.preventDefault(); e.stopPropagation(); return; }
    // Option-click while editing: a plain click, so links follow instead of downloading.
    if (mode && flipped(e) && !barHidden) {
      e.preventDefault(); e.stopPropagation();
      passing = true;
      try { e.target.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, composed: true, view: window, clientX: e.clientX, clientY: e.clientY, screenX: e.screenX, screenY: e.screenY, button: 0 })); }
      finally { passing = false; }
    }
  }, true);
  document.addEventListener('mousemove', function (e) { setHover(editing(e) && !active && e.target !== host ? leafAt(e.target) : null); }, true);
  document.addEventListener('focusout', function (e) { if (active && e.target === active.el) commit(); }, true);
})();
