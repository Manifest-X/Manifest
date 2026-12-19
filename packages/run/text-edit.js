// Preview text editing (mnfst-run). Option/Alt-click text to edit it; Enter or clicking away saves, Escape cancels.
(function () {
  var me = document.currentScript, token = me && me.dataset.token;
  if (!token || window.__manifestRender || window.__previewTextEdit) return;
  window.__previewTextEdit = true;

  var INLINE = /^(A|ABBR|B|BDI|BDO|BR|CITE|CODE|DATA|DEL|DFN|EM|I|INS|KBD|MARK|Q|S|SAMP|SMALL|SPAN|STRONG|SUB|SUP|TIME|U|VAR|WBR|LABEL)$/;
  var SKIP = /^(HTML|HEAD|BODY|SCRIPT|STYLE|TEMPLATE|TEXTAREA|INPUT|SELECT|OPTION|IFRAME|CANVAS|VIDEO|AUDIO|IMG|PRE)$/;
  var BOUND = /^(x-text|x-html|x-markdown|x-edit|x-text-edit)(\.|$)/;
  var active = null, hover = null, toastEl = null, toastTimer = 0, quiet = {};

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
    if (bound(el)) { toast('This text comes from data, a translation or markdown. Ask your AI to change it there.', true); return; }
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

  function commit() {
    var a = end(), after = texts(a.el);
    if (key(after) === key(a.before) && after.join('') === a.before.join('')) return;
    if (after.length !== a.before.length) { a.el.innerHTML = a.html; toast('Only text changes can be saved here, not formatting. Your change was undone.', true); return; }
    fetch('/__edit/text', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Manifest-Edit': token },
      body: JSON.stringify({ page: location.pathname, tag: a.el.tagName.toLowerCase(), before: a.before, after: after, nth: a.nth, count: a.count })
    }).then(function (r) { return r.json(); }).then(function (res) {
      if (res.status === 'written') {
        if (a.count === 1) quiet[res.file] = Date.now() + 3000;
        toast('Saved to ' + res.file);
      } else if (res.status !== 'noop') { a.el.innerHTML = a.html; toast(res.reason || 'Not saved.', true); }
    }).catch(function () { a.el.innerHTML = a.html; toast('Not saved: the dev server didn\'t answer.', true); });
  }

  // The page already shows a unique edit, so its own write doesn't need a reload.
  window.addEventListener('manifest:live-reload', function (e) {
    var files = (e.detail && e.detail.files) || [], now = Date.now();
    if (files.length && files.every(function (f) { return quiet[f.rel] > now; })) e.preventDefault();
  });

  function altClick(e) { return e.altKey && !e.metaKey && !e.ctrlKey && e.button === 0; }
  document.addEventListener('mousedown', function (e) {
    if (active && !active.el.contains(e.target)) commit();
    if (!altClick(e)) return;
    var el = leafAt(e.target);
    if (!el) return;
    e.preventDefault(); e.stopPropagation();
    if (!active || active.el !== el) begin(el, e.clientX, e.clientY);
  }, true);
  document.addEventListener('click', function (e) {
    if (altClick(e) && (leafAt(e.target) || (active && active.el.contains(e.target)))) { e.preventDefault(); e.stopPropagation(); }
    else if (active && active.el.contains(e.target)) { e.preventDefault(); e.stopPropagation(); }
  }, true);
  document.addEventListener('mousemove', function (e) { setHover(e.altKey && !active ? leafAt(e.target) : null); }, true);
  document.addEventListener('keyup', function (e) { if (e.key === 'Alt') setHover(null); }, true);
  window.addEventListener('blur', function () { setHover(null); });
  document.addEventListener('keydown', function (e) {
    if (!active || !active.el.contains(e.target)) return;
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); cancel(); }
    else if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); commit(); }
  }, true);
  document.addEventListener('focusout', function (e) { if (active && e.target === active.el) commit(); }, true);
})();
