// Preview text editing (mnfst-run). Tap Option/Alt to switch edit mode on or off; click text to edit it.
// Enter or clicking away saves, Escape cancels (and, with nothing being edited, leaves edit mode).
(function () {
  var me = document.currentScript, token = me && me.dataset.token;
  if (!token || window.__manifestRender || window.__previewTextEdit) return;
  window.__previewTextEdit = true;

  var INLINE = /^(A|ABBR|B|BDI|BDO|BR|CITE|CODE|DATA|DEL|DFN|EM|I|INS|KBD|MARK|Q|S|SAMP|SMALL|SPAN|STRONG|SUB|SUP|TIME|U|VAR|WBR|LABEL)$/;
  var SKIP = /^(HTML|HEAD|BODY|SCRIPT|STYLE|TEMPLATE|TEXTAREA|INPUT|SELECT|OPTION|IFRAME|CANVAS|VIDEO|AUDIO|IMG|PRE)$/;
  var BOUND = /^(x-edit|x-text-edit)(\.|$)/;
  var active = null, hover = null, toastEl = null, toastTimer = 0, quiet = {}, mode = false, pill = null, altDown = 0;

  var css = document.createElement('style');
  css.textContent = '[data-preview-edit-hover]{outline:1px dashed #3b82f6!important;outline-offset:2px!important;cursor:text!important}' +
    '[data-preview-edit-active]{outline:2px solid #3b82f6!important;outline-offset:2px!important;cursor:text!important}';
  document.head.appendChild(css);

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
    if (!el || el.nodeType !== 1 || SKIP.test(el.tagName) || el.closest('svg,[contenteditable]')) return false;
    if (!/\S/.test(el.textContent)) return false;
    var all = el.querySelectorAll('*');
    for (var i = 0; i < all.length; i++) {
      var k = all[i];
      if (k.closest('svg') && k.tagName.toLowerCase() !== 'svg') continue;
      if (k.tagName.toLowerCase() === 'svg') { if (/\S/.test(k.textContent)) return false; continue; }
      if (!INLINE.test(k.tagName)) return false;
    }
    return true;
  }
  function leafAt(t) {
    if (!t || t.nodeType !== 1) return null;
    var el = t.closest('svg') ? t.closest('svg').parentElement : t;
    while (el && el.parentElement && INLINE.test(el.tagName) && leafOk(el.parentElement)) el = el.parentElement;
    return leafOk(el) ? el : null;
  }

  function toast(msg, isError) {
    if (!toastEl) {
      toastEl = document.createElement('div');
      toastEl.setAttribute('role', 'status');
      toastEl.style.cssText = 'position:fixed;left:50%;bottom:20px;transform:translateX(-50%);z-index:2147483647;max-width:min(90vw,480px);padding:8px 14px;border-radius:8px;font:13px/1.4 system-ui,sans-serif;color:#fff;box-shadow:0 4px 16px rgba(0,0,0,.2);pointer-events:none;transition:opacity .2s';
      document.documentElement.appendChild(toastEl);
    }
    toastEl.textContent = msg;
    toastEl.style.background = isError ? '#b91c1c' : '#111827';
    toastEl.style.opacity = '1';
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { toastEl.style.opacity = '0'; }, isError ? 6000 : 2200);
  }

  function setHover(el) {
    if (hover === el) return;
    if (hover) hover.removeAttribute('data-preview-edit-hover');
    hover = el;
    if (hover && hover !== (active && active.el)) hover.setAttribute('data-preview-edit-hover', '');
  }

  function begin(el, x, y) {
    if (active) commit();
    if (bound(el)) { toast('This text belongs to an editable area already.', true); return; }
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
        if (!src || typeof src === 'string') return null;
        var rec; try { rec = Alpine.$data(el)[m[1]]; } catch (e) { return null; }
        var id = rec && (rec.$id || rec.id);
        return id ? { source: f[2], id: id, field: m[2] } : null;
      }
    }
    return null;
  }

  function commit() {
    var a = end(), after = texts(a.el);
    if (key(after) === key(a.before) && after.join('') === a.before.join('')) return;
    if (after.length !== a.before.length) { a.el.innerHTML = a.html; toast('Only text changes can be saved here, not formatting. Your change was undone.', true); return; }
    var fail = function (msg) { a.el.innerHTML = a.html; toast(msg, true); };
    var cloud = cloudTarget(a.el);
    if (cloud) {
      var value = after.join('').trim(), patch = {}; patch[cloud.field] = value;
      var x; try { x = Alpine.evaluate(a.el, '$x'); } catch (e) { }
      var ops = x && x[cloud.source];
      if (!ops || typeof ops.$update !== 'function') return fail('This cloud source can\'t be updated from here.');
      Promise.resolve(ops.$update(cloud.id, patch)).then(function () { toast('Saved to ' + cloud.source + ' (cloud)'); }, function (e) { fail('Not saved: ' + ((e && e.message) || 'the cloud update failed') + '.'); });
      return;
    }
    fetch('/__edit/text', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Manifest-Edit': token },
      body: JSON.stringify({ page: location.pathname, tag: a.el.tagName.toLowerCase(), before: a.before, after: after, nth: a.nth, count: a.count })
    }).then(function (r) { if (r.status === 403) throw new Error('stale'); return r.json(); }).then(function (res) {
      if (res.status === 'written') {
        if (a.count === 1) (res.files || [res.file]).forEach(function (f) { quiet[f] = Date.now() + 3000; });
        toast('Saved to ' + res.file);
      } else if (res.status !== 'noop') fail(res.reason || 'Not saved.');
    }).catch(function (e) { fail(e && e.message === 'stale' ? 'Not saved: the dev server restarted. Reload the page and try again.' : 'Not saved: the dev server isn\'t running. Start it and reload the page.'); });
  }

  // The page already shows a unique edit, so its own write doesn't need a reload.
  window.addEventListener('manifest:live-reload', function (e) {
    var files = (e.detail && e.detail.files) || [], now = Date.now();
    if (files.length && files.every(function (f) { return quiet[f.rel] > now; })) e.preventDefault();
  });

  function setMode(on) {
    mode = on;
    if (!on) { if (active) commit(); setHover(null); }
    if (!pill) {
      pill = document.createElement('div');
      pill.setAttribute('role', 'status');
      pill.style.cssText = 'position:fixed;right:16px;bottom:16px;z-index:2147483647;padding:6px 12px;border-radius:999px;font:12px/1.4 system-ui,sans-serif;color:#fff;background:#3b82f6;box-shadow:0 4px 16px rgba(0,0,0,.2);pointer-events:none';
      document.documentElement.appendChild(pill);
    }
    pill.textContent = 'Editing text · Option to stop';
    pill.style.display = on ? 'block' : 'none';
    try { sessionStorage.setItem('preview-text-edit', on ? '1' : ''); } catch (e) { }
  }
  try { if (sessionStorage.getItem('preview-text-edit')) setMode(true); } catch (e) { }

  function isAlt(e) { return e.key === 'Alt' || e.code === 'AltLeft' || e.code === 'AltRight' || e.keyCode === 18; }
  // A tap of Option/Alt alone (no other key or click while held) toggles edit mode.
  document.addEventListener('keydown', function (e) {
    if (isAlt(e)) { if (!e.repeat) altDown = Date.now(); return; }
    altDown = 0;
    if (active && active.el.contains(e.target)) {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); cancel(); }
      else if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); commit(); }
    } else if (mode && e.key === 'Escape') setMode(false);
  }, true);
  document.addEventListener('keyup', function (e) {
    if (isAlt(e) && altDown && Date.now() - altDown < 600 && !e.ctrlKey && !e.metaKey && !e.shiftKey) setMode(!mode);
    if (isAlt(e)) altDown = 0;
  }, true);
  window.addEventListener('blur', function () { altDown = 0; setHover(null); });

  document.addEventListener('mousedown', function (e) {
    altDown = 0;
    if (active && !active.el.contains(e.target)) commit();
    if (!mode || e.button !== 0 || (active && active.el.contains(e.target))) return;
    var el = leafAt(e.target);
    if (!el) return;
    e.preventDefault(); e.stopPropagation();
    begin(el, e.clientX, e.clientY);
  }, true);
  document.addEventListener('click', function (e) {
    if ((active && active.el.contains(e.target)) || (mode && leafAt(e.target))) { e.preventDefault(); e.stopPropagation(); }
  }, true);
  document.addEventListener('mousemove', function (e) { setHover(mode && !active ? leafAt(e.target) : null); }, true);
  document.addEventListener('focusout', function (e) { if (active && e.target === active.el) commit(); }, true);
})();
