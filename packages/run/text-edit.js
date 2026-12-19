// Preview text editing (mnfst-run). A bar at the bottom switches between preview and edit; in edit mode
// clicking text edits it, Enter or clicking away saves to its source, Escape cancels.
(function () {
  var me = document.currentScript, token = me && me.dataset.token;
  if (!token || window.__manifestRender || window.__previewTextEdit) return;
  window.__previewTextEdit = true;

  var INLINE = /^(A|ABBR|B|BDI|BDO|BR|CITE|CODE|DATA|DEL|DFN|EM|I|INS|KBD|MARK|Q|S|SAMP|SMALL|SPAN|STRONG|SUB|SUP|TIME|U|VAR|WBR|LABEL)$/;
  var SKIP = /^(HTML|HEAD|BODY|SCRIPT|STYLE|TEMPLATE|TEXTAREA|INPUT|SELECT|OPTION|IFRAME|CANVAS|VIDEO|AUDIO|IMG|PRE)$/;
  var BOUND = /^(x-edit|x-text-edit)(\.|$)/;
  var MAC = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
  var ALT = MAC ? '⌥' : 'Alt+', SHIFT = MAC ? '⇧' : 'Shift+';
  var active = null, hover = null, quiet = {}, mode = false, altDown = 0, host, root, bar, menu, toastEl, toastTimer = 0;

  function store(k, v) { try { if (v === undefined) return JSON.parse(localStorage.getItem('preview-edit:' + k)); localStorage.setItem('preview-edit:' + k, JSON.stringify(v)); } catch (e) { } }
  function session(k, v) { try { if (v === undefined) return JSON.parse(sessionStorage.getItem('preview-edit:' + k)); sessionStorage.setItem('preview-edit:' + k, JSON.stringify(v)); } catch (e) { } }

  var css = document.createElement('style');
  css.textContent = '[data-preview-edit-hover]{outline:1px dashed rgba(120,120,130,.9)!important;outline-offset:2px!important;cursor:text!important}' +
    '[data-preview-edit-active]{outline:2px solid rgba(120,120,130,.95)!important;outline-offset:2px!important;cursor:text!important}';
  document.head.appendChild(css);

  // Finding editable text
  function bound(el) {
    for (var n = el; n && n.nodeType === 1; n = n.parentElement) {
      for (var i = 0; i < n.attributes.length; i++) if (BOUND.test(n.attributes[i].name)) return true;
      if (n !== el && n.isContentEditable) return true;
    }
    return false;
  }
  function texts(el) {
    var out = [], w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    while (w.nextNode()) if (!w.currentNode.parentElement.closest('svg')) out.push(w.currentNode.data);
    return out;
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
  function setHover(el) {
    if (hover === el) return;
    if (hover) hover.removeAttribute('data-preview-edit-hover');
    hover = el;
    if (hover && hover !== (active && active.el)) hover.setAttribute('data-preview-edit-hover', '');
  }

  // Editing
  function begin(el, x, y) {
    if (active) commit();
    if (bound(el)) { toast('This text belongs to an editable area already.', true); return; }
    var expr = el.getAttribute('x-text');
    if (expr && !/^\s*\$?[\w$]+(\??\.[\w$]+|\[\d+\])*\s*$/.test(expr)) { toast('This text is calculated by the page, not stored anywhere. Ask your AI to change how it\'s made.', true); return; }
    var before = texts(el), k = key(before), same = [];
    document.querySelectorAll(el.tagName).forEach(function (n) { if (key(texts(n)) === k) same.push(n); });
    active = { el: el, html: el.innerHTML, before: before, nth: same.indexOf(el), count: same.length };
    setHover(null);
    el.setAttribute('contenteditable', 'plaintext-only');
    if (el.contentEditable !== 'plaintext-only') el.setAttribute('contenteditable', 'true');
    el.setAttribute('data-preview-edit-active', '');
    el.focus({ preventScroll: true });
    var r = document.caretRangeFromPoint ? document.caretRangeFromPoint(x, y) : null;
    if (!r && document.caretPositionFromPoint) { var c = document.caretPositionFromPoint(x, y); if (c) { r = document.createRange(); r.setStart(c.offsetNode, c.offset); } }
    if (r && el.contains(r.startContainer)) { var s = getSelection(); s.removeAllRanges(); s.addRange(r); }
  }
  function end() {
    var a = active; active = null;
    a.el.removeAttribute('contenteditable');
    a.el.removeAttribute('data-preview-edit-active');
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
  function fileSave(body) {
    return fetch('/__edit/text', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Manifest-Edit': token }, body: JSON.stringify(body) })
      .then(function (r) { if (r.status === 403) throw new Error('stale'); return r.json(); }, function () { throw new Error('down'); });
  }
  function serverError(e) { return e && e.message === 'stale' ? 'Not saved: the dev server restarted. Reload the page and try again.' : e && e.message === 'down' ? 'Not saved: the dev server isn\'t running. Start it and reload the page.' : 'Not saved: ' + ((e && e.message) || 'unknown error') + '.'; }
  function remember(entry) { var h = session('history') || []; h.push(entry); session('history', h.slice(-20)); render(); }

  function commit() {
    var a = end(), after = texts(a.el);
    if (after.join('') === a.before.join('')) return;
    if (after.length !== a.before.length) { a.el.innerHTML = a.html; toast('Only text changes can be saved here, not formatting. Your change was undone.', true); return; }
    var fail = function (msg) { a.el.innerHTML = a.html; toast(msg, true); };
    var cloud = cloudTarget(a.el);
    if (cloud) {
      var oldV = a.before.join('').trim(), newV = after.join('').trim();
      cloudSave(a.el, cloud, newV).then(function () { remember({ cloud: cloud, from: oldV, to: newV, label: cloud.source + ' (cloud)' }); toast('Saved to ' + cloud.source + ' (cloud)'); }, function (e) { fail('Not saved: ' + ((e && e.message) || 'the cloud update failed') + '.'); });
      return;
    }
    var body = { page: location.pathname, tag: a.el.tagName.toLowerCase(), before: a.before, after: after, nth: a.nth, count: a.count };
    fileSave(body).then(function (res) {
      if (res.status === 'written') {
        if (a.count === 1) (res.files || [res.file]).forEach(function (f) { quiet[f] = Date.now() + 3000; });
        remember({ body: body, label: res.file });
        toast('Saved to ' + res.file);
      } else if (res.status !== 'noop') fail(res.reason || 'Not saved.');
    }, function (e) { fail(serverError(e)); });
  }

  function undo() {
    var h = session('history') || [], last = h.pop();
    if (!last) { toast('Nothing to undo.'); return; }
    var done = function () { session('history', h); render(); toast('Undid the change to ' + last.label); };
    if (last.cloud) {
      cloudSave(document.body, last.cloud, last.from).then(done, function (e) { toast('Couldn\'t undo: ' + ((e && e.message) || 'the cloud update failed') + '.', true); });
      return;
    }
    var b = last.body, rev = { page: b.page, tag: b.tag, before: b.after, after: b.before, nth: b.nth, count: b.count };
    fileSave(rev).then(function (res) {
      if (res.status !== 'written' && res.status !== 'noop') { toast('Couldn\'t undo: ' + (res.reason || 'not saved'), true); return; }
      var k = key(b.after);
      document.querySelectorAll(b.tag).forEach(function (n) {
        if (key(texts(n)) !== k) return;
        var w = document.createTreeWalker(n, NodeFilter.SHOW_TEXT), i = 0;
        while (w.nextNode()) if (!w.currentNode.parentElement.closest('svg')) w.currentNode.data = b.before[i++];
      });
      (res.files || [res.file]).forEach(function (f) { if (f && b.count === 1) quiet[f] = Date.now() + 3000; });
      done();
    }, function (e) { toast(serverError(e), true); });
  }

  // The page already shows a unique edit, so its own write doesn't need a reload.
  window.addEventListener('manifest:live-reload', function (e) {
    var files = (e.detail && e.detail.files) || [], now = Date.now();
    if (files.length && files.every(function (f) { return quiet[f.rel] > now; })) e.preventDefault();
  });

  // The bar
  var ICON = {
    eye: '<path d="M2.06 12.35a1 1 0 0 1 0-.7 10.75 10.75 0 0 1 19.88 0 1 1 0 0 1 0 .7 10.75 10.75 0 0 1-19.88 0"/><circle cx="12" cy="12" r="3"/>',
    pencil: '<path d="M21.17 6.81a1 1 0 0 0-3.99-3.99L3.84 16.17a2 2 0 0 0-.5.83l-1.32 4.35a.5.5 0 0 0 .62.62l4.35-1.32a2 2 0 0 0 .83-.5z"/><path d="m15 5 4 4"/>',
    dots: '<circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/><circle cx="5" cy="12" r="1"/>'
  };
  function svg(name) { return '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + ICON[name] + '</svg>'; }
  var STYLE = ':host{all:initial;position:fixed;left:50%;bottom:16px;transform:translateX(-50%);z-index:2147483647;font:13px/1.35 system-ui,-apple-system,"Segoe UI",sans-serif;' +
    '--bg:rgba(255,255,255,.9);--line:rgba(0,0,0,.1);--fg:#52525b;--strong:#18181b;--on:rgba(0,0,0,.08);--hover:rgba(0,0,0,.05);--mute:#71717a;--err:#b42318;--shadow:0 8px 28px rgba(0,0,0,.12),0 1px 3px rgba(0,0,0,.08)}' +
    ':host([data-scheme=dark]){--bg:rgba(30,30,33,.9);--line:rgba(255,255,255,.12);--fg:#a1a1aa;--strong:#fafafa;--on:rgba(255,255,255,.14);--hover:rgba(255,255,255,.07);--mute:#8b8b94;--err:#f97066;--shadow:0 8px 28px rgba(0,0,0,.5),0 1px 3px rgba(0,0,0,.4)}' +
    ':host([hidden]){display:none}*{box-sizing:border-box}' +
    '.bar{display:flex;align-items:center;gap:2px;padding:4px;border-radius:999px;background:var(--bg);border:1px solid var(--line);box-shadow:var(--shadow);-webkit-backdrop-filter:blur(12px);backdrop-filter:blur(12px)}' +
    'button{all:unset;display:inline-flex;align-items:center;justify-content:center;width:32px;height:32px;border-radius:999px;color:var(--fg);cursor:pointer}' +
    'button:hover{background:var(--hover);color:var(--strong)}button[aria-pressed=true]{background:var(--on);color:var(--strong)}button:focus-visible{outline:2px solid var(--mute);outline-offset:1px}' +
    '.sep{width:1px;height:18px;background:var(--line);margin:0 3px}' +
    '.menu{position:absolute;bottom:calc(100% + 8px);left:50%;transform:translateX(-50%);width:300px;padding:6px;border-radius:12px;background:var(--bg);border:1px solid var(--line);box-shadow:var(--shadow);-webkit-backdrop-filter:blur(12px);backdrop-filter:blur(12px);color:var(--fg)}' +
    '.menu[hidden]{display:none}.menu h4{all:unset;display:block;padding:6px 8px 4px;font-size:11px;font-weight:600;letter-spacing:.02em;text-transform:uppercase;color:var(--mute)}' +
    '.row{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:6px 8px;border-radius:8px;color:var(--strong)}' +
    '.menu button.row{width:100%;height:auto;justify-content:space-between}.menu button.row[disabled]{opacity:.45;cursor:default;background:none}' +
    'kbd{font:11px/1 ui-monospace,SFMono-Regular,Menlo,monospace;padding:3px 5px;border-radius:5px;border:1px solid var(--line);color:var(--fg);white-space:nowrap}' +
    '.note{padding:6px 8px 4px;font-size:12px;color:var(--mute)}.note code{font:11px ui-monospace,Menlo,monospace}' +
    '.toast{position:absolute;bottom:calc(100% + 8px);left:50%;transform:translateX(-50%);width:max-content;max-width:min(90vw,440px);padding:8px 12px;border-radius:10px;background:var(--bg);border:1px solid var(--line);box-shadow:var(--shadow);color:var(--strong);transition:opacity .2s;pointer-events:none}' +
    '.toast.err{color:var(--err)}.toast[hidden]{display:none}';

  function build() {
    host = document.createElement('preview-edit-bar');
    root = host.attachShadow({ mode: 'open' });
    root.innerHTML = '<style>' + STYLE + '</style>' +
      '<div class="toast" role="status" hidden></div>' +
      '<div class="menu" role="menu" hidden></div>' +
      '<div class="bar" role="toolbar" aria-label="Preview editing">' +
      '<button data-act="preview" aria-label="Preview" title="Preview">' + svg('eye') + '</button>' +
      '<button data-act="edit" aria-label="Edit text" title="Edit text">' + svg('pencil') + '</button>' +
      '<span class="sep"></span>' +
      '<button data-act="menu" aria-label="Options" title="Options" aria-haspopup="menu" aria-expanded="false">' + svg('dots') + '</button>' +
      '</div>';
    bar = root.querySelector('.bar'); menu = root.querySelector('.menu'); toastEl = root.querySelector('.toast');
    root.addEventListener('click', function (e) {
      var b = e.target.closest('[data-act]'); if (!b || b.disabled) return;
      var act = b.getAttribute('data-act');
      if (act === 'preview') setMode(false);
      else if (act === 'edit') setMode(true);
      else if (act === 'menu') openMenu(menu.hidden);
      else if (act === 'undo') { openMenu(false); undo(); }
      else if (act === 'hide') { openMenu(false); setHidden(true); }
      else if (act === 'start') { store('startInEdit', !store('startInEdit')); render(); }
    });
    document.documentElement.appendChild(host);
    scheme();
    new MutationObserver(function () { requestAnimationFrame(scheme); }).observe(document.documentElement, { attributes: true, subtree: false, attributeFilter: ['class', 'data-theme', 'style'] });
    if (document.body) new MutationObserver(function () { requestAnimationFrame(scheme); }).observe(document.body, { attributes: true, attributeFilter: ['class', 'style'] });
    matchMedia('(prefers-color-scheme: dark)').addEventListener('change', function () { requestAnimationFrame(scheme); });
    window.addEventListener('load', scheme);
  }
  // Match what the page shows: its background's brightness, else the color scheme it declares.
  function scheme() {
    var dark = null;
    [document.body, document.documentElement].some(function (n) {
      var m = n && getComputedStyle(n).backgroundColor.match(/[\d.]+/g);
      if (!m || (m.length > 3 && +m[3] === 0)) return false;
      dark = (0.2126 * m[0] + 0.7152 * m[1] + 0.0722 * m[2]) < 128;
      return true;
    });
    if (dark === null) {
      var cs = (getComputedStyle(document.documentElement).colorScheme || '').trim();
      dark = /^dark/.test(cs) || (/dark/.test(cs) && matchMedia('(prefers-color-scheme: dark)').matches);
    }
    host.setAttribute('data-scheme', dark ? 'dark' : 'light');
  }
  function render() {
    root.querySelector('[data-act=preview]').setAttribute('aria-pressed', String(!mode));
    root.querySelector('[data-act=edit]').setAttribute('aria-pressed', String(mode));
    if (menu.hidden) return;
    var h = session('history') || [], last = h[h.length - 1];
    menu.innerHTML =
      '<h4>Actions</h4>' +
      '<button class="row" role="menuitem" data-act="undo"' + (last ? '' : ' disabled') + '><span>' + (last ? 'Undo change to ' + esc(last.label) : 'Nothing to undo') + '</span><kbd>' + ALT + 'Z</kbd></button>' +
      '<button class="row" role="menuitemcheckbox" aria-checked="' + !!store('startInEdit') + '" data-act="start"><span>Start in edit mode</span><span>' + (store('startInEdit') ? '✓' : '') + '</span></button>' +
      '<button class="row" role="menuitem" data-act="hide"><span>Hide this bar</span><kbd>' + ALT + SHIFT + 'H</kbd></button>' +
      '<h4>Shortcuts</h4>' +
      '<div class="row"><span>Switch preview and edit</span><kbd>' + (MAC ? 'Tap ⌥' : 'Tap Alt') + '</kbd></div>' +
      '<div class="row"><span>Save the text</span><kbd>Enter</kbd></div>' +
      '<div class="row"><span>Cancel, or leave edit mode</span><kbd>Esc</kbd></div>' +
      '<div class="row"><span>Show or hide this bar</span><kbd>' + ALT + SHIFT + 'H</kbd></div>' +
      '<div class="note">Edits save to the project\'s files. To turn this off for a project, start the dev server with <code>--no-text-edit</code>.</div>';
  }
  function esc(s) { return String(s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }
  function openMenu(open) {
    menu.hidden = !open;
    root.querySelector('[data-act=menu]').setAttribute('aria-expanded', String(open));
    if (open) { toastEl.hidden = true; render(); }
  }
  function toast(msg, isError) {
    if (!menu.hidden) openMenu(false);
    toastEl.textContent = msg;
    toastEl.className = 'toast' + (isError ? ' err' : '');
    toastEl.hidden = false; toastEl.style.opacity = '1';
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { toastEl.style.opacity = '0'; setTimeout(function () { toastEl.hidden = true; }, 200); }, isError ? 6000 : 2200);
  }
  function setMode(on) {
    mode = on;
    if (!on) { if (active) commit(); setHover(null); }
    session('mode', on);
    render();
  }
  function setHidden(h) { host.hidden = h; store('hidden', h); if (h) { setMode(false); } else toast('Tap ' + (MAC ? '⌥' : 'Alt') + ' to switch preview and edit.'); }

  build();
  host.hidden = !!store('hidden');
  var saved = session('mode');
  setMode(!host.hidden && (saved != null ? saved : !!store('startInEdit')));

  // Input
  function isAlt(e) { return e.key === 'Alt' || e.code === 'AltLeft' || e.code === 'AltRight' || e.keyCode === 18; }
  document.addEventListener('keydown', function (e) {
    if (isAlt(e)) { if (!e.repeat) altDown = Date.now(); return; }
    altDown = 0;
    if (e.altKey && !e.metaKey && !e.ctrlKey && e.shiftKey && e.code === 'KeyH') { e.preventDefault(); setHidden(!host.hidden); return; }
    if (active && active.el.contains(e.target)) {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); cancel(); }
      else if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); commit(); }
      return;
    }
    if (host.hidden) return;
    if (e.altKey && !e.metaKey && !e.ctrlKey && !e.shiftKey && e.code === 'KeyZ' && !(e.target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName))) { e.preventDefault(); undo(); }
    else if (e.key === 'Escape' && !menu.hidden) openMenu(false);
    else if (e.key === 'Escape' && mode) setMode(false);
  }, true);
  document.addEventListener('keyup', function (e) {
    if (isAlt(e) && altDown && Date.now() - altDown < 600 && !e.ctrlKey && !e.metaKey && !e.shiftKey && !host.hidden) setMode(!mode);
    if (isAlt(e)) altDown = 0;
  }, true);
  window.addEventListener('blur', function () { altDown = 0; setHover(null); });

  document.addEventListener('mousedown', function (e) {
    altDown = 0;
    if (e.target === host) return;
    if (!menu.hidden) openMenu(false);
    if (active && !active.el.contains(e.target)) commit();
    if (!mode || e.button !== 0 || (active && active.el.contains(e.target))) return;
    var el = leafAt(e.target);
    if (!el) return;
    e.preventDefault(); e.stopPropagation();
    begin(el, e.clientX, e.clientY);
  }, true);
  document.addEventListener('click', function (e) {
    if (e.target === host) return;
    if ((active && active.el.contains(e.target)) || (mode && leafAt(e.target))) { e.preventDefault(); e.stopPropagation(); }
  }, true);
  document.addEventListener('mousemove', function (e) { setHover(mode && !active && e.target !== host ? leafAt(e.target) : null); }, true);
  document.addEventListener('focusout', function (e) { if (active && e.target === active.el) commit(); }, true);
})();
