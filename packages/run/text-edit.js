// Preview text editing (mnfst-run). A bar at the bottom switches between preview and edit; in edit mode
// clicking text edits it, Enter or clicking away saves to its source, Escape cancels.
(function () {
  var me = document.currentScript, token = me && me.dataset.token, project = me && me.dataset.project;
  if (!token || window.__manifestRender || window.__previewTextEdit) return;
  window.__previewTextEdit = true;

  var INLINE = /^(A|ABBR|B|BDI|BDO|BR|CITE|CODE|DATA|DEL|DFN|EM|I|INS|KBD|MARK|Q|S|SAMP|SMALL|SPAN|STRONG|SUB|SUP|TIME|U|VAR|WBR|LABEL)$/;
  var SKIP = /^(HTML|HEAD|BODY|SCRIPT|STYLE|TEMPLATE|TEXTAREA|INPUT|SELECT|OPTION|IFRAME|CANVAS|VIDEO|AUDIO|IMG|PRE)$/;
  var BOUND = /^(x-edit|x-text-edit)(\.|$)/;
  var SIMPLE_EXPR = /^\s*\$?[\w$]+(\??\.[\w$]+|\[\d+\])*\s*$/;
  var MAC = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
  var OPT = MAC ? '⌥' : 'Alt', ALT = MAC ? '⌥' : 'Alt+', SHIFT = MAC ? '⇧' : 'Shift+';
  var barHidden = false, active = null, hover = null, quiet = {}, mode = false, altDown = 0, passing = false, once = false, host, root, menu, toastEl, toastTimer = 0;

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
  function changed(before, after) {
    for (var i = 0; i < before.length; i++) if (before[i] !== after[i]) return { from: before[i].trim(), to: after[i].trim() };
    return { from: '', to: '' };
  }
  function remember(entry) { var h = session('history') || []; h.push(entry); session('history', h.slice(-20)); render(); }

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
        var c = changed(a.before, after);
        remember({ body: body, label: res.file, line: res.line, from: c.from, to: c.to });
        if (sourceSetting() === 'save') toast('Saved to ' + res.file, false, { label: 'Open', fn: function () { openFile(res.file, res.line); } });
      } else if (res.status !== 'noop') fail(res.reason || 'Not saved.');
    }, function (e) { fail(serverError(e)); });
  }

  function undo(index) {
    var h = session('history') || [];
    if (index == null) index = h.length - 1;
    var entry = h[index];
    if (!entry) { toast('Nothing to undo.'); return; }
    var done = function () { h.splice(index, 1); session('history', h); render(); toast('Undid the change to ' + entry.label); };
    if (entry.cloud) {
      cloudSave(document.body, entry.cloud, entry.from).then(done, function (e) { toast('Couldn\'t undo: ' + ((e && e.message) || 'the cloud update failed') + '.', true); });
      return;
    }
    var b = entry.body, rev = { page: b.page, tag: b.tag, before: b.after, after: b.before, nth: b.nth, count: b.count };
    post('/__edit/text', rev).then(function (res) {
      if (res.status !== 'written' && res.status !== 'noop') { toast('Couldn\'t undo: ' + (res.reason || 'not saved'), true); return; }
      var k = key(b.after);
      document.querySelectorAll(b.tag).forEach(function (n) { if (key(texts(n)) === k) setTexts(n, b.before); });
      if (res.status === 'written') applied(res, rev);
      done();
    }, function (e) { toast(serverError(e).replace('Not saved', 'Couldn\'t undo'), true); });
  }

  function ownWrite(e) {
    var files = (e.detail && e.detail.files) || [], now = Date.now();
    if (files.length && files.every(function (f) { return quiet[f.rel] > now; })) e.preventDefault();
  }
  window.addEventListener('manifest:live-reload', ownWrite);

  // The bar
  var LOGO = '<svg viewBox="40 90 432 334" width="18" height="14" aria-hidden="true"><g fill="none" stroke="#DFAC20" stroke-width="28" stroke-linejoin="round"><path d="M128 115H106Q84 115 84 137V226Q84 242 66 262Q84 282 84 298V387Q84 409 106 409H128"/><path d="M384 115H406Q428 115 428 137V226Q428 242 446 262Q428 282 428 298V387Q428 409 406 409H384"/></g><path fill="#DFAC20" d="M153 157H185L256 300 327 157H359V362H331V222L268 362H244L181 222V362H153Z"/></svg>';
  var DOCS = 'https://manifestx.dev/docs/platform/edit#preview';
  var DASH = 'https://dash.manifestx.dev' + (project ? '/project/' + encodeURIComponent(project) : '');
  var ICON = {
    eye: '<path d="M2.06 12.35a1 1 0 0 1 0-.7 10.75 10.75 0 0 1 19.88 0 1 1 0 0 1 0 .7 10.75 10.75 0 0 1-19.88 0"/><circle cx="12" cy="12" r="3"/>',
    pencil: '<path d="M21.17 6.81a1 1 0 0 0-3.99-3.99L3.84 16.17a2 2 0 0 0-.5.83l-1.32 4.35a.5.5 0 0 0 .62.62l4.35-1.32a2 2 0 0 0 .83-.5z"/><path d="m15 5 4 4"/>',
    dots: '<circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/><circle cx="5" cy="12" r="1"/>',
    undo: '<path d="M9 14 4 9l5-5"/><path d="M4 9h10.5a5.5 5.5 0 0 1 5.5 5.5a5.5 5.5 0 0 1-5.5 5.5H11"/>',
    open: '<path d="M15 3h6v6"/><path d="M10 14 21 3"/><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/>'
  };
  function svg(name, size) { return '<svg viewBox="0 0 24 24" width="' + (size || 16) + '" height="' + (size || 16) + '" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + ICON[name] + '</svg>'; }
  var STYLE = '.wrap{position:relative;font:13px/1.35 system-ui,-apple-system,"Segoe UI",sans-serif;color:var(--strong);text-align:left;letter-spacing:normal;text-transform:none;direction:ltr;' +
    '--bg:rgba(255,255,255,.92);--line:rgba(0,0,0,.1);--fg:#52525b;--strong:#18181b;--on:rgba(0,0,0,.08);--hover:rgba(0,0,0,.05);--mute:#71717a;--err:#b42318;--shadow:0 8px 28px rgba(0,0,0,.12),0 1px 3px rgba(0,0,0,.08)}' +
    ':host([data-scheme=dark]) .wrap{--bg:rgba(30,30,33,.92);--line:rgba(255,255,255,.12);--fg:#a1a1aa;--strong:#fafafa;--on:rgba(255,255,255,.14);--hover:rgba(255,255,255,.07);--mute:#8b8b94;--err:#f97066;--shadow:0 8px 28px rgba(0,0,0,.5),0 1px 3px rgba(0,0,0,.4)}' +
    '*{box-sizing:border-box}' +
    '.bar{display:flex;align-items:center;gap:2px;padding:4px;border-radius:999px;background:var(--bg);border:1px solid var(--line);box-shadow:var(--shadow);-webkit-backdrop-filter:blur(12px);backdrop-filter:blur(12px)}' +
    'button{all:unset;display:inline-flex;align-items:center;justify-content:center;width:32px;height:32px;border-radius:999px;color:var(--fg);cursor:pointer}' +
    'button:hover{background:var(--hover);color:var(--strong)}button[aria-pressed=true]{background:var(--on);color:var(--strong)}button:focus-visible{outline:2px solid var(--mute);outline-offset:1px}' +
    '.sep{width:1px;height:18px;background:var(--line);margin:0 3px}' +
    '.menu{position:absolute;bottom:calc(100% + 8px);left:50%;transform:translateX(-50%);width:340px;max-height:min(70vh,560px);overflow:auto;padding:6px;border-radius:12px;background:var(--bg);border:1px solid var(--line);box-shadow:var(--shadow);-webkit-backdrop-filter:blur(12px);backdrop-filter:blur(12px);color:var(--fg)}' +
    '.menu[hidden]{display:none}.menu h4{all:unset;display:block;padding:8px 8px 4px;font-size:11px;font-weight:600;letter-spacing:.02em;text-transform:uppercase;color:var(--mute)}' +
    '.row{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:6px 8px;border-radius:8px;color:var(--strong);min-height:32px}' +
    '.menu button.row{width:100%;height:auto}.menu button.row[disabled]{opacity:.45;cursor:default;background:none}' +
    '.seg{display:flex;gap:2px;padding:2px;border-radius:8px;background:var(--hover)}.seg button{width:auto;height:24px;padding:0 8px;border-radius:6px;font-size:12px}' +
    '.change{display:flex;align-items:center;gap:4px;padding:4px 4px 4px 8px;border-radius:8px}.change:hover{background:var(--hover)}' +
    '.change .what{flex:1;min-width:0}.change .file{display:block;color:var(--strong);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}' +
    '.change .diff{display:block;font-size:12px;color:var(--mute);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.change button{width:28px;height:28px;flex:none}' +
    '.empty{padding:6px 8px;color:var(--mute)}' +
    '.head{display:flex;align-items:center;gap:8px;padding:6px 6px 8px 8px;margin-bottom:2px;border-bottom:1px solid var(--line)}.head strong{flex:1;font-weight:600;color:var(--strong)}' +
    '.head a{all:unset;display:inline-flex;align-items:center;gap:3px;height:24px;padding:0 7px;border-radius:6px;font-size:12px;color:var(--fg);cursor:pointer}.head a:hover{background:var(--hover);color:var(--strong)}.head a:focus-visible{outline:2px solid var(--mute)}' +
    '.keys{display:flex;flex-wrap:wrap;gap:4px 12px;padding:2px 8px 6px;font-size:12px;color:var(--mute)}.keys span{display:inline-flex;align-items:center;gap:5px}' +
    'kbd{font:11px/1 ui-monospace,SFMono-Regular,Menlo,monospace;padding:3px 5px;border-radius:5px;border:1px solid var(--line);color:var(--fg);white-space:nowrap}' +
    '.note{padding:6px 8px 4px;font-size:12px;color:var(--mute)}.note code{font:11px ui-monospace,Menlo,monospace}' +
    '.toast{position:absolute;bottom:calc(100% + 8px);left:50%;transform:translateX(-50%);display:flex;align-items:center;gap:10px;width:max-content;max-width:min(90vw,460px);padding:6px 6px 6px 12px;border-radius:10px;background:var(--bg);border:1px solid var(--line);box-shadow:var(--shadow);color:var(--strong);transition:opacity .2s}' +
    '.toast:not(.act){padding:8px 12px;pointer-events:none}.toast button{width:auto;height:26px;padding:0 10px;border-radius:7px;background:var(--hover);color:var(--strong);font-size:12px}.toast button:hover{background:var(--on)}' +
    '.toast.err{color:var(--err)}.toast[hidden]{display:none}';

  function build() {
    host = document.createElement('preview-edit-bar');
    root = host.attachShadow({ mode: 'open' });
    root.innerHTML = '<style>' + STYLE + '</style><div class="wrap">' +
      '<div class="toast" role="status" hidden></div>' +
      '<div class="menu" role="menu" hidden></div>' +
      '<div class="bar" role="toolbar" aria-label="Preview editing">' +
      '<button data-act="preview" aria-label="Preview" title="Preview">' + svg('eye') + '</button>' +
      '<button data-act="edit" aria-label="Edit text" title="Edit text">' + svg('pencil') + '</button>' +
      '<span class="sep"></span>' +
      '<button data-act="menu" aria-label="Options" title="Options" aria-haspopup="menu" aria-expanded="false">' + svg('dots') + '</button>' +
      '</div></div>';
    menu = root.querySelector('.menu'); toastEl = root.querySelector('.toast');
    // The note's button keeps focus in the text, so the edit (and its note) stays open.
    root.addEventListener('mousedown', function (e) { if (e.target.closest('.toast button')) e.preventDefault(); });
    root.addEventListener('click', function (e) {
      var b = e.target.closest('[data-act]'); if (!b || b.disabled) return;
      var act = b.getAttribute('data-act'), i = b.hasAttribute('data-i') ? +b.getAttribute('data-i') : NaN;
      if (act === 'preview') setMode(false);
      else if (act === 'edit') setMode(true);
      else if (act === 'menu') openMenu(menu.hidden);
      else if (act === 'mode') setMode(!mode);
      else if (act === 'once') { once = true; toast(mode ? 'Your next click uses the page.' : 'Click any text to edit it.', false, null, true); }
      else if (act === 'undo') undo(isNaN(i) ? null : i);
      else if (act === 'open') { var h = session('history') || []; if (h[i]) openFile(h[i].label, h[i].line); }
      else if (act === 'hide') { openMenu(false); setHidden(true); }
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
  function clip(s, n) { s = String(s || ''); return s.length > n ? s.slice(0, n - 1) + '…' : s; }
  // The differing middle of two texts, with a word of context.
  function diffText(a, b) {
    a = String(a || ''); b = String(b || '');
    var i = 0, j = 0;
    while (i < a.length && i < b.length && a[i] === b[i]) i++;
    while (j < a.length - i && j < b.length - i && a[a.length - 1 - j] === b[b.length - 1 - j]) j++;
    var from = i > 0 ? a.lastIndexOf(' ', i - 1) + 1 : 0;
    var cut = function (s) { var end = s.length - j, k = s.indexOf(' ', end); return k < 0 ? s.length : k; };
    var part = function (s) { var e = cut(s); return (from > 0 ? '…' : '') + clip(s.slice(from, e), 26) + (e < s.length ? '…' : ''); };
    return part(a) + ' → ' + part(b);
  }
  function render() {
    root.querySelector('[data-act=preview]').setAttribute('aria-pressed', String(!mode));
    root.querySelector('[data-act=edit]').setAttribute('aria-pressed', String(mode));
    if (menu.hidden) return;
    var h = session('history') || [], src = sourceSetting(), changes = '';
    for (var i = h.length - 1; i >= 0 && i >= h.length - 10; i--) {
      var e = h[i];
      changes += '<div class="change"><span class="what"><span class="file">' + esc(e.label) + (e.line ? ':' + e.line : '') + '</span>' +
        '<span class="diff">' + esc(diffText(e.from, e.to)) + '</span></span>' +
        (e.cloud ? '' : '<button data-act="open" data-i="' + i + '" aria-label="Open in editor" title="Open in editor">' + svg('open', 14) + '</button>') +
        '<button data-act="undo" data-i="' + i + '" aria-label="Undo this change" title="Undo this change">' + svg('undo', 14) + '</button></div>';
    }
    var seg = function (v, label) { return '<button data-act="source" data-v="' + v + '" aria-pressed="' + (src === v) + '">' + label + '</button>'; };
    var head = '<div class="head">' + LOGO + '<strong>Manifest</strong>' +
      '<a href="' + DOCS + '" target="_blank" rel="noopener">Docs</a>' +
      '<a href="' + esc(DASH) + '" target="_blank" rel="noopener">Dashboard</a></div>';
    var action = function (act, label, keys, off) { return '<button class="row" role="menuitem" data-act="' + act + '"' + (off ? ' disabled' : '') + '><span>' + label + '</span><kbd>' + keys + '</kbd></button>'; };
    var key = function (keys, label) { return '<span><kbd>' + keys + '</kbd>' + label + '</span>'; };
    menu.innerHTML = head +
      '<h4>Changes this session</h4>' + (changes || '<div class="empty">No changes yet.</div>') +
      '<h4>Actions</h4>' +
      action('mode', mode ? 'Switch to preview' : 'Switch to edit', 'Tap ' + OPT) +
      action('once', mode ? 'Use the page for one click' : 'Edit one text', OPT + ' + click') +
      action('undo', 'Undo the last change', ALT + 'Z', !h.length) +
      action('hide', 'Hide this bar', ALT + SHIFT + 'H') +
      '<h4>While editing text</h4>' +
      '<div class="keys">' + key('Enter', 'Save') + key('Esc', 'Cancel') + key('Tab', 'Next') + key(SHIFT + 'Tab', 'Previous') + '</div>' +
      '<h4>Options</h4>' +
      '<div class="row"><span>Show source file</span><span class="seg" role="group" aria-label="Show source file">' + seg('none', 'Never') + seg('select', 'On select') + seg('save', 'On save') + '</span></div>' +
      '<button class="row" role="menuitemcheckbox" aria-checked="' + !!store('startInEdit') + '" data-act="start"><span>Start in edit mode</span><span>' + (store('startInEdit') ? '✓' : '') + '</span></button>' +
      '<div class="note">Edits save to the project\'s files. To turn this off for a project, start the dev server with <code>--no-text-edit</code>.</div>';
  }
  function openMenu(open) {
    menu.hidden = !open;
    root.querySelector('[data-act=menu]').setAttribute('aria-expanded', String(open));
    if (open) { hideToast(); render(); }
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
    if (once) { once = false; hideToast(); }
    if (!on) { if (active) commit(); setHover(null); }
    session('mode', on);
    render();
  }
  function setHidden(h) { barHidden = h; place(); store('hidden', h); if (h) setMode(false); else toast('Tap ' + OPT + ' to switch preview and edit.'); }

  build();
  barHidden = !!store('hidden'); place();
  var saved = session('mode');
  setMode(!barHidden && (saved != null ? saved : !!store('startInEdit')));

  // Input. Holding Option/Alt flips the mode for one click: use the page while editing, or edit once while previewing.
  function isAlt(e) { return e.key === 'Alt' || e.code === 'AltLeft' || e.code === 'AltRight' || e.keyCode === 18; }
  function flipped(e) { return e.altKey && !e.metaKey && !e.ctrlKey; }
  function editing(e) { return !barHidden && (mode !== (flipped(e) || once)); }
  function spend() { if (once) { once = false; hideToast(); } }
  function typingIn(t) { return t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName)); }

  document.addEventListener('keydown', function (e) {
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
    if (e.altKey && !e.metaKey && !e.ctrlKey && !e.shiftKey && e.code === 'KeyZ' && !typingIn(e.target)) { e.preventDefault(); undo(); }
    else if (e.key === 'Escape' && once) spend();
    else if (e.key === 'Escape' && !menu.hidden) openMenu(false);
    else if (e.key === 'Escape' && mode) setMode(false);
  }, true);
  document.addEventListener('keyup', function (e) {
    if (isAlt(e) && altDown && Date.now() - altDown < 600 && !e.ctrlKey && !e.metaKey && !e.shiftKey && !barHidden) setMode(!mode);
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
    spend();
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
    spend();
  }, true);
  document.addEventListener('mousemove', function (e) { setHover(editing(e) && !active && e.target !== host ? leafAt(e.target) : null); }, true);
  document.addEventListener('focusout', function (e) { if (active && e.target === active.el) commit(); }, true);
})();
