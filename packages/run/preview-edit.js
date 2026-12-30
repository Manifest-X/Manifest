// Preview editing (mnfst-run). A bar at the bottom switches between preview and edit. In edit mode,
// clicking selects any element (label, panel, shortcuts); clicking selected text again edits its words.
(function () {
  var me = document.currentScript, token = me && me.dataset.token;
  if (!token || window.__manifestRender || window.__previewTextEdit) return;
  window.__previewTextEdit = true;

  var INLINE = /^(A|ABBR|B|BDI|BDO|BR|CITE|CODE|DATA|DEL|DFN|EM|I|INS|KBD|MARK|Q|S|SAMP|SMALL|SPAN|STRONG|SUB|SUP|TIME|U|VAR|WBR|LABEL)$/;
  var SKIP = /^(HTML|HEAD|BODY|SCRIPT|STYLE|TEMPLATE|TEXTAREA|INPUT|SELECT|OPTION|IFRAME|CANVAS|VIDEO|AUDIO|IMG|PRE)$/;
  var BOUND = /^(x-edit|x-text-edit)(\.|$)/;
  var SIMPLE_EXPR = /^\s*\$?[\w$]+(\??\.[\w$]+|\[\d+\])*\s*$/;
  var MAC = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
  var OPT = MAC ? '⌥' : 'Alt', ALT = MAC ? '⌥' : 'Alt+', SHIFT = MAC ? '⇧' : 'Shift+', MOD = MAC ? '⌘' : 'Ctrl+', RET = MAC ? '↵' : 'Enter', HIDE_KEY = ALT + 'H', THEME_KEY = ALT + 'T', LAYERS_KEY = ALT + 'L', OPTIONS_KEY = ALT + 'O', PAGES_KEY = ALT + 'P';
  var barHidden = false, active = null, hover = null, quiet = {}, mode = false, altDown = 0, passing = false, info = null, host, root, menu, help, toastEl, toastTimer = 0;
  var sel = null, target = null, chip, chipEl = null, fmenu, panel, popState = null, themeDlg, pageFrame, intoBox, gapLine, plusBtn, adding = false, gap = null, pageH = {}, layers, ltree, lpages, pagesList = null, pform = null, layersOn = false, tipEl, tipFor = null, tipTimer = 0, tipWarm = 0, insEl, inserting = null, emojiData = null, insTimer = 0;

  function store(k, v) { try { if (v === undefined) return JSON.parse(localStorage.getItem('preview-edit:' + k)); localStorage.setItem('preview-edit:' + k, JSON.stringify(v)); } catch (e) { } }
  function session(k, v) { try { if (v === undefined) return JSON.parse(sessionStorage.getItem('preview-edit:' + k)); sessionStorage.setItem('preview-edit:' + k, JSON.stringify(v)); } catch (e) { } }

  // Outlines in the first-declared cascade layer: its !important rules outrank the page's own.
  var css = document.createElement('style');
  css.textContent = '@layer preview-edit{' +
    'html{--preview-edit-line:82 82 91}html[data-preview-dark]{--preview-edit-line:212 212 216}' +
    'html[data-preview-editing] body *{cursor:default!important}' +
    '[data-preview-edit-hover]{outline:1px solid rgb(var(--preview-edit-line) / .55)!important;outline-offset:1px!important}' +
    '[data-preview-edit-member]{outline:1px solid rgb(var(--preview-edit-line) / .3)!important;outline-offset:1px!important}' +
    '[data-preview-edit-hover][data-locked]{outline-style:dashed!important}' +
    '[data-preview-edit-hidden]{display:none!important}' +
    '[data-preview-edit-target]{outline:2px dashed rgb(var(--preview-edit-line))!important;outline-offset:1px!important}' +
    '[data-preview-edit-selected]{outline:2px solid rgb(var(--preview-edit-line))!important;outline-offset:1px!important}' +
    '[data-preview-edit-selected][data-locked]{outline-style:dashed!important}' +
    'body[data-preview-edit-selected]{outline:none!important}' +
    '[data-preview-edit-dragging]{opacity:.4!important}' +
    'html[data-preview-editing] [data-preview-edit-selected=text]{cursor:text!important}' +
    'html[data-preview-editing]:not([data-preview-frames]) iframe{pointer-events:none!important}html[data-preview-editing] iframe:not([src]):not([srcdoc]),html[data-preview-editing] iframe[src=""],html[data-preview-editing] iframe[src="about:blank"]{min-height:4rem;background-image:linear-gradient(rgb(var(--preview-edit-line) / .03),rgb(var(--preview-edit-line) / .03));outline:1px dashed rgb(var(--preview-edit-line) / .35);outline-offset:-1px}' +
    'html[data-preview-dragging],html[data-preview-dragging][data-preview-dragging] body *{cursor:grabbing!important;-webkit-user-select:none!important;user-select:none!important}' +
    'html[data-preview-editing] [data-preview-edit-active],html[data-preview-editing] [data-preview-edit-active] *{cursor:text!important}' +
    '[data-preview-edit-active]{outline:2px solid rgb(var(--preview-edit-line))!important;outline-offset:1px!important;-webkit-user-select:text!important;user-select:text!important}' +
    '[data-preview-edit-list]{outline:2px solid rgb(var(--preview-edit-line))!important;outline-offset:2px!important}' +
    '[data-preview-edit-active]:focus-visible,[data-preview-edit-list] li:focus-visible{box-shadow:none!important}' +
    '[data-preview-edit-list] li[data-preview-edit-active],[data-preview-edit-list] li[data-preview-edit-selected],[data-preview-edit-list] li[data-preview-edit-hover]{outline:none!important}' +
    '[data-preview-edit-active] [contenteditable=false]{-webkit-user-select:text;user-select:text}' +
    '[data-preview-edit-inset]:is([data-preview-edit-hover],[data-preview-edit-selected],[data-preview-edit-active]){outline:none!important}[data-preview-edit-inset][data-preview-edit-target]{outline-offset:-2px!important}' +
    'html[data-preview-editing] [data-preview-edit-empty]:empty{min-height:4rem;min-width:4rem;background-image:linear-gradient(rgb(var(--preview-edit-line) / .03),rgb(var(--preview-edit-line) / .03));outline:1px dashed rgb(var(--preview-edit-line) / .35);outline-offset:-1px}' +
    'html[data-preview-editing] :is(td,th,li)[data-preview-edit-empty]:empty{min-width:0;min-height:1.5em}}';
  document.head.insertBefore(css, document.head.firstChild);
  // Empty containers with no size of their own get a placeholder box.
  var EMPTY = ':is(div,section,article,header,footer,main,aside,nav,form,fieldset,figure,blockquote,li,td,th):not([x-svg],[x-icon],[x-chart],.avatar,.avatar>figure,.divider,.chart,[role=tablist],[style],[class*=bg-],[class*=from-],[class*=h-],[class*=w-],[class*=size-],[class*=border],[class*=absolute],[class*=fixed],[class*=inset-]):empty:not([data-preview-edit-empty])', emptyObs = null, emptyRaf = 0;
  function markEmpties() {
    emptyRaf = 0; if (!document.body) return;
    Array.prototype.forEach.call(document.body.querySelectorAll(EMPTY), function (el) { if (!el.offsetHeight || !el.offsetWidth) el.setAttribute('data-preview-edit-empty', ''); });
  }
  function watchEmpties(on) {
    if (emptyObs) emptyObs.disconnect();
    if (!on || !document.body) return;
    if (!emptyObs) emptyObs = new MutationObserver(function () { if (!emptyRaf) emptyRaf = requestAnimationFrame(markEmpties); });
    emptyObs.observe(document.body, { childList: true, subtree: true }); markEmpties();
  }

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
    if (!el || el.nodeType !== 1 || el === host || SKIP.test(el.tagName) || el.closest('svg')) return false;
    var ce = el.closest('[contenteditable]'); if (ce && !(active && ce === active.el) && !(active && active.el.contains(el) && ce !== el)) return false;
    var subs = subLists(el);
    if (!/\S/.test(el.textContent)) return EMPTY_TEXT.test(el.tagName) && !el.querySelector(':not(br)');
    var all = el.querySelectorAll('*');
    for (var i = 0; i < all.length; i++) {
      var k = all[i], tag = k.tagName.toLowerCase();
      if (subs.length && subs.some(function (u) { return u.contains(k); })) continue;
      if (k.closest('svg') && tag !== 'svg') continue;
      if (tag === 'svg') { if (/\S/.test(k.textContent)) return false; continue; }
      if (tag === 'input' && el.tagName === 'LABEL' && k.parentElement === el) continue;   // a label's words, around its field
      if (!INLINE.test(k.tagName)) return false;
    }
    return true;
  }
  var EMPTY_TEXT = /^(P|LI|H[1-6]|BLOCKQUOTE|FIGCAPTION|DT|DD)$/;
  // The lists a list item ends with: its own words come before them.
  function subLists(el) {
    if (!proseItem(el)) return [];
    var out = [], k = el.lastChild;
    for (; k; k = k.previousSibling) { if (k.nodeType === 3 && !k.data.trim() || k.nodeType === 8) continue; if (k.nodeType === 1 && /^(UL|OL)$/.test(k.tagName)) out.unshift(k); else break; }
    return out;
  }
  function ownText(el, stop) { var r = document.createRange(); r.setStart(el, 0); r.setEndBefore(stop); return r.toString(); }
  function outerList(li) { var o = li.parentElement; while (o.parentElement && o.parentElement.tagName === 'LI' && /^(UL|OL)$/.test(o.parentElement.parentElement && o.parentElement.parentElement.tagName)) o = o.parentElement.parentElement; return o; }
  // A list in running text is framed as a whole while one of its items is selected or edited.
  function proseItem(el) { return !!el && el.tagName === 'LI' && /^(UL|OL)$/.test(el.parentElement && el.parentElement.tagName) && !el.closest('nav,menu,[role=menu],[role=menubar],[role=navigation],[role=tablist]'); }
  function listFrame() {
    document.querySelectorAll('[data-preview-edit-list]').forEach(function (n) { n.removeAttribute('data-preview-edit-list'); });
    var t = active ? active.el : sel; if (proseItem(t)) outerList(t).setAttribute('data-preview-edit-list', '');
  }
  // Text that does something when clicked, so a click picks it before typing in it.
  function clicky(t, leaf) {
    if (leaf.closest('a,button,label,summary,legend,option,[role=button],[role=tab],[popovertarget]')) return true;
    for (var n = t; n && n.nodeType === 1 && n !== document.body; n = n.parentElement) {
      var mine = leaf.contains(n);
      if (mine && typeof n.onclick === 'function') return true;
      for (var i = 0; i < n.attributes.length; i++) {
        var a = n.attributes[i].name;
        if (mine ? /^(@|x-on:|onclick$|x-toast|x-dropdown|x-tab|x-code)/.test(a) : /^((@|x-on:)click(\.(?!outside)|$)|onclick$)/.test(a)) return true;
      }
    }
    return false;
  }
  // Parts of text a click picks on their own.
  function ownPick(t) { return t.closest('a,input,select,textarea,button,svg,img,picture,video,audio,iframe,[x-icon],[x-svg]'); }
  // The text a plain click types in: not a list's, not locked, bound, calculated, or clickable.
  function textAt(t, el) {
    if (!el || lockedRoot(el) || ownPick(t) || listOf(el)) return null;
    var leaf = leafAt(t);
    return leaf && leaf.contains(el) && !clicky(t, leaf) && !bound(leaf) && !calculated(leaf) ? leaf : null;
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
      if (leafAt(el) === el && visible(el) && !bound(el) && !calculated(el) && !lockedRoot(el)) return el;
    }
    return null;
  }
  function setHover(el) {
    if (el === sel || (active && el === active.el)) el = null;
    if (hover === el) return;
    if (hover) hover.removeAttribute('data-preview-edit-hover');
    hover = el;
    if (hover) { inset(hover); hover.setAttribute('data-preview-edit-hover', ''); }
    setRing('hv', hover);
  }


  // Elements: selecting, describing and identifying them
  // What an element is: one answer for its name, its settings and its common styles. Attributes are read as written, never as properties.
  var NAMES = { IMG: 'Image', PICTURE: 'Image', A: 'Link', BUTTON: 'Button', P: 'Paragraph', UL: 'Bulleted list', OL: 'Numbered list', LI: 'List item', NAV: 'Navigation', HEADER: 'Header', FOOTER: 'Footer',
    MAIN: 'Main', SECTION: 'Section', ARTICLE: 'Article', ASIDE: 'Callout', FORM: 'Form', TEXTAREA: 'Textarea', SELECT: 'Select', LABEL: 'Label', FIGURE: 'Figure', LEGEND: 'Group title', OPTION: 'Option',
    FIGCAPTION: 'Caption', VIDEO: 'Video', AUDIO: 'Audio', IFRAME: 'Embedded page', TABLE: 'Table', THEAD: 'Table header', TBODY: 'Table body', TR: 'Table row', TD: 'Cell', TH: 'Header cell', BLOCKQUOTE: 'Quote', SPAN: 'Text', svg: 'SVG', SVG: 'SVG',
    DIALOG: 'Dialog box', DETAILS: 'Accordion', SUMMARY: 'Accordion title', HR: 'Divider', DIV: 'Box', SMALL: 'Small text', B: 'Text', STRONG: 'Text', EM: 'Text', I: 'Text', PRE: 'Code', CODE: 'Code', DATA: 'Label text' };
  var INPUT_KINDS = { checkbox: ['checkbox', 'Checkbox'], radio: ['radio', 'Radio button'], range: ['range', 'Range'], search: ['search', 'Search box'], file: ['file', 'File upload'], color: ['colour', 'Colour picker'], hidden: ['hidden', 'Hidden field'] };
  function directive(el, re) { for (var i = 0; i < el.attributes.length; i++) if (re.test(el.attributes[i].name)) return el.attributes[i].name; return null; }
  function whatIs(el) {
    var T = el.tagName, cl = el.classList, at = function (n) { return el.getAttribute(n); }, pr = el.parentElement;
    var is = function (k, n) { return { k: k, n: n }; };
    if (directive(el, /^x-chart(\.|$)/) || cl.contains('chart')) return is('chart', 'Chart');
    if (directive(el, /^x-code(\.|$)/) || (T === 'PRE' && el.querySelector('code'))) return is('code', 'Code');
    if (directive(el, /^x-date(\.|$)/)) return is('datepicker', { time: 'Time picker', 'datetime-local': 'Date and time picker' }[at('type')] || 'Date picker');
    if (directive(el, /^x-combobox(\.|$)/) || (T === 'DIV' && cl.contains('combobox'))) return is('combobox', 'Combobox');
    if (directive(el, /^x-colorpicker(\.|$)/)) return is('colour', 'Colour picker');
    if (at('x-svg') != null || T.toLowerCase() === 'svg') return is('svg', 'SVG');
    if (cl.contains('avatar')) return is('avatar', 'Avatar');
    if (cl.contains('avatar-wide')) return is('avatarwide', 'Avatar with text');
    if (at('x-icon') != null && /^(SPAN|I)$/.test(T)) return is('icon', 'Icon');
    if (cl.contains('badge')) return is('badge', 'Badge');
    if (cl.contains('divider') || T === 'HR') return is('divider', 'Divider');
    if (at('role') === 'tablist') return is('tabbar', 'Tab bar');
    if (pr && pr.getAttribute('role') === 'tablist' || at('role') === 'tab') return is('tab', 'Tab');
    if (at('role') === 'tabpanel' || at('x-tabpanel') != null) return is('tabpanel', 'Tab panel');
    if (T === 'DIV' && tabsBar(el)) return is('tabs', 'Tabs');
    if (T === 'DIV' && el.children.length === 2 && el.children[1].hasAttribute('popover')) { var pop = el.children[1].tagName; return is('popwrap', pop === 'MENU' ? 'Dropdown' : pop === 'NAV' ? 'Sidebar' : 'Dialog'); }
    if (T === 'MENU' && el.hasAttribute('popover')) return is('menu', 'Menu');
    if (T === 'NAV' && el.hasAttribute('popover')) return is('sidebar', 'Sidebar panel');
    if (T === 'DIALOG') return is('dialog', 'Dialog box');
    if (at('role') === 'group') return is('group', 'Group');
    if (T === 'BUTTON' || (T === 'A' && at('role') === 'button')) return is('button', 'Button');
    if (T === 'A') return is('link', 'Link');
    if (T === 'INPUT') {
      var ty = (at('type') || 'text').toLowerCase();
      if (ty === 'checkbox' && at('role') === 'switch') return is('switch', 'Switch');
      if (INPUT_KINDS[ty]) return is(INPUT_KINDS[ty][0], INPUT_KINDS[ty][1]);
      return is('input', 'Input');
    }
    if (T === 'FIELDSET') { var has = function (q) { return !!el.querySelector(q); }; return is('fieldset', has('[type=radio]') ? 'Radio group' : has('[role=switch]') ? 'Switch group' : has('[type=checkbox]') ? 'Checkbox group' : 'Group'); }
    if (T === 'DIV') {
      if (cl.contains('row') || cl.contains('row-wrap') || (cl.contains('flex') && !cl.contains('flex-col'))) return is('row', 'Row');
      if (cl.contains('col') || cl.contains('col-wrap') || cl.contains('flex-col')) return is('column', 'Column');
      if (cl.contains('grid-table')) return is('table', 'Table');
      if (cl.contains('grid')) return is('grid', 'Grid');
      return is('box', 'Box');
    }
    if (T === 'P' && cl.contains('caption')) return is('text', 'Caption');
    if (/^H[1-6]$/.test(T)) return is('text', 'Heading ' + T.charAt(1));
    var name = NAMES[T] || T.charAt(0) + T.slice(1).toLowerCase();
    return is({ TEXTAREA: 'textarea', SELECT: 'select', FORM: 'form', LABEL: 'label', IMG: 'image', PICTURE: 'image', VIDEO: 'video', AUDIO: 'audio', IFRAME: 'frame', FIGURE: 'figure', TABLE: 'table', UL: 'ul', OL: 'ol', DETAILS: 'accordion', SECTION: 'section', ARTICLE: 'article', HEADER: 'header', FOOTER: 'footer', MAIN: 'section' }[T] || (/^(P|SPAN|SMALL|LI|BLOCKQUOTE|FIGCAPTION|STRONG|B|EM|I|U|CODE|DT|DD|SUMMARY|CAPTION|TH|TD|Q|CITE|TIME|MARK|DATA)$/.test(T) ? 'text' : 'other'), name);
  }
  function labelOf(el) {
    var t = el.tagName, c = el._manifestComponent, lf = t === 'LABEL' && labelled(el);
    if (lf) return labelOf(lf);
    if (c) { c = String(c).split('/').pop().replace(/-/g, ' '); return c.charAt(0).toUpperCase() + c.slice(1); }
    if (t.indexOf('-') > 0) { var n = t.toLowerCase().replace(/^x-/, '').replace(/-/g, ' '); return n.charAt(0).toUpperCase() + n.slice(1); }
    return whatIs(el).n;
  }
  function kindOf(el) { return { IMG: 'image', VIDEO: 'video', AUDIO: 'audio', IFRAME: 'frame' }[el.tagName] || (el.tagName === 'A' && el.hasAttribute('href') ? 'link' : null); }
  // A media element's kind, counting an SVG whose x-svg names one file.
  function mediaKind(el) { var k = kindOf(el); if (MEDIA[k]) return k; var v = el.getAttribute && el.getAttribute('x-svg'); return v != null && SVG_FILE.test(v.trim()) ? 'svg' : null; }
  var SVG_FILE = /^'\/?(?![\/\\])[\w%.-][^'\\\s"<>`:]*'$/;
  // Files the page can show, by kind: what the chooser offers.
  var MEDIA = {
    image: 'image/png,image/jpeg,image/gif,image/webp,image/avif,image/svg+xml,image/x-icon',
    video: 'video/mp4,video/webm,video/ogg,video/quicktime',
    audio: 'audio/mpeg,audio/wav,audio/ogg,audio/mp4,audio/aac,audio/webm,audio/flac',
    svg: 'image/svg+xml'
  };
  // Elements that start from a file: added once one is chosen.
  var FROM_FILE = { img: 'image', figure: 'image', video: 'video', audio: 'audio' };
  function fileFits(kind, file) { return !!file && (kind === 'svg' ? /svg/.test(file.type) || /\.svg$/i.test(file.name) : file.type.indexOf(kind === 'image' ? 'image/' : kind + '/') === 0); }
  var NOT_FILE = { image: 'That isn\'t an image.', svg: 'That isn\'t an SVG file.', video: 'That isn\'t a video.', audio: 'That isn\'t an audio file.' };
  // The element under the pointer; inside something locked, the outermost locked element.
  // Embedded pages take no pointer while editing, so the one under the pointer is found by position.
  var ptr = { x: -1, y: -1 };
  ['mousemove', 'mousedown', 'contextmenu', 'dragover'].forEach(function (k) { document.addEventListener(k, function (e) { ptr.x = e.clientX; ptr.y = e.clientY; }, true); });
  function frameUnder(t) {
    if (ptr.x < 0 || !t.querySelector || !t.querySelector('iframe')) return null;
    var de = document.documentElement; de.setAttribute('data-preview-frames', '');
    var hit = document.elementFromPoint(ptr.x, ptr.y); de.removeAttribute('data-preview-frames');
    return hit && hit.tagName === 'IFRAME' && t.contains(hit) ? hit : null;
  }
  // A label that wraps its field is one unit, picked whole; clicking it again goes inside to its parts.
  function labelled(lb) {
    var c = lb && lb.tagName === 'LABEL' && lb.control;
    return c && /^(INPUT|SELECT|TEXTAREA)$/.test(c.tagName) && c.type !== 'hidden' && lb.contains(c) && !lockedRoot(lb) && visible(c) ? c : null;
  }
  function wrapOf(el) { var lb = el && el.parentElement && el.closest('label'); return lb && labelled(lb) === el ? lb : null; }
  // Whether a point is on a label's own words, not its padding.
  function onWords(el, x, y, deep) {
    return Array.prototype.some.call(el.childNodes, function (n) {
      if (deep && n.nodeType === 1 && !/^(INPUT|SELECT|TEXTAREA)$/.test(n.tagName)) return onWords(n, x, y, true);
      if (n.nodeType !== 3 || !n.data.trim()) return false;
      var r = document.createRange(); r.selectNodeContents(n);
      return Array.prototype.some.call(r.getClientRects(), function (q) { return x >= q.left && x <= q.right && y >= q.top && y <= q.bottom; });
    });
  }
  // A field whose unit is selected stays the unit, unless the click goes inside.
  function keepUnit(el) { var w = el && sel && sel !== el && sel.tagName === 'LABEL' && wrapOf(el); return w && (w === sel || !sel.isConnected) ? w : el; }
  function pickAt(t) {
    if (!t || t.nodeType !== 1 || t === host) return null;
    var lb = t.closest('label'); if (labelled(lb) && !(sel && lb.contains(sel))) t = lb;
    var fu = frameUnder(t); if (fu) return lockedRoot(fu) || fu;
    var s = t.closest('svg'); if (s) t = s;
    var xs = t.closest('[x-svg],[x-icon],.chart'); if (xs) t = xs;
    var av = t.parentElement && t.parentElement.classList.contains('avatar') ? t.parentElement : null; if (av) t = av;
    var cb = codeBlock(t); if (cb) t = cb;
    if (t === document.body || t === document.documentElement || !document.body.contains(t)) return null;
    return lockedRoot(t) || t;
  }
  // A code block (x-code): its words are edited as plain text, then the page shows them highlighted again.
  function codeBlock(el) { for (var n = el; n && n !== document.body && n.nodeType === 1; n = n.parentElement) if (Array.prototype.some.call(n.attributes, function (a) { return /^x-code(\.|$)/.test(a.name); })) return n; return null; }
  var coding = null;
  function beginCode(el) {
    if (active) commit();
    if (lockedRoot(el)) { toast('This is locked. Unlock it to change it.'); return; }
    if (copyFor(el) || instanceOf(el)) { toast('This code is part of a component. Ask your AI to change it.', true); return; }
    var box = el.querySelector('code') || el, code = box.textContent;
    coding = { el: el, html: el.innerHTML, code: code, ident: identity(el) };
    el.textContent = code;
    el.setAttribute('contenteditable', 'plaintext-only'); el.setAttribute('spellcheck', 'false');
    el.focus();
  }
  function endCode(save) {
    var c = coding; if (!c) return; coding = null;
    var now = c.el.innerText.replace(/\u00a0/g, ' ');
    c.el.removeAttribute('contenteditable'); c.el.removeAttribute('spellcheck');
    c.el.innerHTML = c.html;
    if (!save || now === c.code) return;
    // A failed save puts what was typed back, open for editing.
    var again = function (msg) {
      toast(msg, true);
      if (coding || active || !c.el.isConnected || c.el.innerHTML !== c.html) return;
      beginCode(c.el); if (coding && coding.el === c.el) c.el.textContent = now;
    };
    post('/__edit/structure', Object.assign({}, c.ident, { op: 'code', text: now })).then(function (res) {
      if (res.status === 'noop') return;
      if (res.status !== 'written') { again(res.reason || 'Not saved.'); return; }
      remember({ kind: 'struct', id: res.undo, label: res.file });
      if (res.templated || res.component) { location.reload(); return; }
      var cur = swapIn(c.el, res.region, res.file);
      if (cur && res.was) domUndo[res.undo] = { back: function () { cur = swapIn(cur, res.was) || cur; }, fwd: function () { cur = swapIn(cur, res.region) || cur; } };
    }, function (e) { again(serverError(e)); });
  }
  // Draw a module element again from its saved markup, in place; a reload where the page builds it from a list or copy.
  function swapIn(el, markup, file) {
    var n = markup ? fresh(markup) : null;
    if (!n || !el.isConnected || el.closest('template,[x-for],[x-code-group]') || instanceOf(el)) { location.reload(); return null; }
    if (file) hush([file]);
    if (window.Alpine && Alpine.destroyTree) try { Alpine.destroyTree(el); } catch (e) { }
    el.parentNode.replaceChild(n, el);
    if (window.Alpine && Alpine.initTree) Alpine.initTree(n);
    if (sel === el) select(n);
    return n;
  }
  // Outlines go inside an element whose outside edge a clipping ancestor would cut off, like a table cell.
  function inset(el) {
    if (!el || el === document.body) return;
    var r = el.getBoundingClientRect(), on = false;
    for (var n = el.parentElement; n && n !== document.body && !on; n = n.parentElement) {
      if (getComputedStyle(n).overflow === 'visible') continue;
      var q = n.getBoundingClientRect(); on = r.left - q.left < 4 || r.top - q.top < 4 || q.right - r.right < 4 || q.bottom - r.bottom < 4;
    }
    if (on || getComputedStyle(el).display === 'table-cell') el.setAttribute('data-preview-edit-inset', ''); else el.removeAttribute('data-preview-edit-inset');
  }
  // An outline a clipping ancestor would cut off is drawn above the page instead, as a ring over the element.
  var ringFor = {}, ringRaf = 0;
  function setRing(k, el) { ringFor[k] = el && el.hasAttribute('data-preview-edit-inset') ? el : null; queueRings(); }
  function queueRings() { if (!ringRaf && (ringFor.hv || ringFor.sl || (root && root.querySelector('.ring:not([hidden])')))) ringRaf = requestAnimationFrame(drawRings); }
  addEventListener('scroll', queueRings, true); addEventListener('resize', queueRings); document.addEventListener('input', queueRings, true);
  function drawRings() {
    ringRaf = 0;
    [['hv', /hover/], ['sl', /selected|active/]].forEach(function (k) {
      var el = ringFor[k[0]], d = root && root.querySelector('.ring.' + k[0]); if (!d) return;
      var on = el && el.isConnected && Array.prototype.some.call(el.attributes, function (a) { return /^data-preview-edit-/.test(a.name) && k[1].test(a.name); });
      if (!on) { d.hidden = true; ringFor[k[0]] = null; return; }
      var r = el.getBoundingClientRect(); d.hidden = false;
      d.style.left = r.left + 'px'; d.style.top = r.top + 'px'; d.style.width = r.width + 'px'; d.style.height = r.height + 'px';
    });
  }
  function lockedRoot(el) { var r = null; for (var n = el; n && n !== document.body && n.nodeType === 1; n = n.parentElement) if (n.hasAttribute('data-locked')) r = n; return r; }
  function isText(el) { return !!el && leafAt(el) === el && !lockedRoot(el); }
  function firstChild(el) { for (var c = el.firstElementChild; c; c = c.nextElementSibling) if (visible(c) && !/^(SCRIPT|STYLE|TEMPLATE)$/.test(c.tagName)) return c; return null; }
  function parentOf(el) { var p = el.parentElement; return p && p !== document.body && p !== document.documentElement ? p : null; }
  // What selecting the parent reaches: an element's parent, then the page.
  function upOf(el) { if (el === document.body) return null; return parentOf(el) || (el.parentElement === document.body ? document.body : null); }
  function isPage(el) { return el === document.body; }
  // Attributes Manifest adds while the page runs; never in the source.
  var RUNTIME_ATTR = /^(contenteditable|data-component|data-processed|data-pre-rendered|data-original-placeholder|data-order)$/;
  function attrsOf(el) {
    var o = {};
    for (var i = 0; i < el.attributes.length; i++) { var a = el.attributes[i]; if (!/^data-preview-edit/.test(a.name) && !RUNTIME_ATTR.test(a.name)) o[a.name] = a.name === 'popover' && el._pePopover != null ? el._pePopover : a.value; }
    return o;
  }
  // A wrapper Manifest adds around a written element (a combobox's field) stands for that element.
  function sourceOf(el) {
    if (el.tagName !== 'DIV' || !el.classList.contains('combobox')) return el;
    for (var c = el.firstElementChild; c; c = c.nextElementSibling) if (Array.prototype.some.call(c.attributes, function (a) { return /^x-combobox(\.|$)/.test(a.name); })) return c;
    return el;
  }
  function asig(el) { var a = attrsOf(el); return JSON.stringify(Object.keys(a).sort().map(function (k) { return [k, a[k]]; })); }
  function sig(el, attrs) { var a = attrs || attrsOf(el); return el.tagName + JSON.stringify(Object.keys(a).sort().map(function (k) { return [k, a[k]]; })) + key(texts(el)); }
  // What the server needs to find the element in the source: taken before any live change.
  function identity(el) {
    if (isPage(el)) return { page: location.pathname, tag: 'body', match: attrsOf(el), before: [], nth: 0, count: 1, scope: '', snth: 0, scount: 1 };
    el = sourceOf(el);
    if (coding && el === coding.el) return Object.assign({}, coding.ident);
    var as = asig(el), ts = key(texts(el)), same = [];
    document.querySelectorAll(el.tagName).forEach(function (n) { if (asig(n) === as && key(texts(n)) === ts) same.push(n); });
    return withScope({ page: location.pathname, tag: el.tagName.toLowerCase(), match: attrsOf(el), before: texts(el), nth: same.indexOf(el), count: same.length, near: nearOf(el) }, el, same);
  }
  // What sits around an element, so the server can tell identical ones apart.
  function nearOf(el) {
    var k = function (n) { return n ? n.tagName.toLowerCase() + ':' + n.textContent.replace(/\s+/g, '').slice(0, 200) : ''; };
    var sib = function (n, d) { do n = d > 0 ? n.nextElementSibling : n.previousElementSibling; while (n && n.hasAttribute('data-preview-edit-ui')); return n; };
    return { prev: k(sib(el, -1)), next: k(sib(el, 1)), parent: el.parentElement ? el.parentElement.tagName.toLowerCase() : '' };
  }
  // Which file the element is written in (its component, or the page), and its place among look-alikes there.
  function ownerRoot(n) { for (var p = n; p && p !== document.body; p = p.parentElement) if (p._manifestComponent) return p; return null; }
  // An element inside a component copy (not the copy's own tag): where it sits among the component's elements of its kind.
  function copyFor(el) {
    var r = ownerRoot(el); if (!r || !r.getAttribute('data-component')) return null;
    var inst = instanceOf(r); if (!inst || inst.nth < 0) return null;
    var roots = (r._manifestHost && r._manifestHost.roots) || [r], T = el.tagName, all = [];
    roots.forEach(function (x) { if (x.tagName === T) all.push(x); Array.prototype.forEach.call(x.querySelectorAll(T.toLowerCase()), function (n) { if (ownerRoot(n) === x || roots.indexOf(ownerRoot(n)) >= 0) all.push(n); }); });
    return { instance: inst, page: location.pathname, tag: T.toLowerCase(), tnth: all.indexOf(el), tcount: all.length };
  }
  function copySet(el, c, kind, value, back) {
    var body = Object.assign({ op: 'set', kind: kind, value: value }, c);
    return copyPending = post('/__edit/copy', body).then(function (res) {
      if (res.status === 'noop') return true;
      if (res.status !== 'written') { if (back) back(); toast(res.reason || 'Not saved.', true); return false; }
      hush(res.files); dropComponentCache(res.component);
      remember({ kind: 'copy', instance: c.instance, page: c.page, prop: res.prop, from: res.from, to: res.value, label: res.file });
      return true;
    }, function (e) { if (back) back(); toast(serverError(e), true); return false; });
  }
  var copyPending = null;
  function dropComponentCache(name) { var L = window.ManifestComponentsLoader; if (name && L) { if (L.cache) delete L.cache[name]; if (L._raw) delete L._raw[name]; } }
  function withScope(o, el, same) {
    var r = ownerRoot(el), mine = same.filter(function (n) { return ownerRoot(n) === r; });
    o.scope = r ? compName(r) : ''; o.snth = mine.indexOf(el); o.scount = mine.length;
    return o;
  }
  function setAttrs(el, set) { for (var n in set) { if (set[n] == null) el.removeAttribute(n); else el.setAttribute(n, set[n]); } }
  function setTarget(el) {
    if (target === el) return;
    if (target) target.removeAttribute('data-preview-edit-target');
    target = el;
    if (target && target !== sel) inset(target), target.setAttribute('data-preview-edit-target', '');
  }
  // Several elements selected together: shift-click adds or takes one out, shift-drag draws a box around some.
  var multi = null, panelGroup = false, box = null, gFrame = null, boxEl = null;
  function memberOf(n) { if (!multi || !n) return null; var m = null; for (var i = 0; i < multi.length; i++) if (multi[i].contains(n) && (!m || m.contains(multi[i]))) m = multi[i]; return m; }
  // Moving, copying or removing takes the outermost ones; what's inside goes with them.
  // Locked by an element around it that isn't selected too.
  function heldLock(m) { var l = lockedRoot(m); return !!l && l !== m && multi.indexOf(l) < 0; }
  function outer(list) { return list.filter(function (m) { return !list.some(function (o) { return o !== m && o.contains(m); }); }); }
  function docOrder(a, b) { return a === b ? 0 : a.compareDocumentPosition(b) & 4 ? -1 : 1; }
  function mark(list, on) { (list || []).forEach(function (m) { if (on) m.setAttribute('data-preview-edit-member', ''); else m.removeAttribute('data-preview-edit-member'); }); }
  function endGroup() { var was = multi; multi = null; mark(was, false); if (gFrame) gFrame.hidden = true; if (panelGroup) closePanel(); hideChip(); }
  function setMulti(list) {
    list = (list || []).filter(function (m, i, a) { return m && m.isConnected && !isPage(m) && a.indexOf(m) === i; });
    list.sort(docOrder);
    if (list.length < 2) { select(list[0] || null); return; }
    select(null);
    multi = list; mark(list, true); setRing('sl', null);
    if (layers && !layers.hidden) queueLayers(true);
    groupChip();
  }
  function groupBase() { return multi ? multi.slice() : sel && !isPage(sel) ? [sel] : []; }
  function toggleMember(el) {
    track('select.shift');
    var base = groupBase();
    if (base.indexOf(el) >= 0) base.splice(base.indexOf(el), 1);
    else base.push(el);
    setMulti(base);
  }
  function groupChip() {
    if (!multi) return;
    chipEl = multi[0]; openFmt(false);
    chip.innerHTML = '<span class="ename">' + esc(multi.length + ' elements') + '</span><span class="sep"></span>' + btn('panel', svg('dots', 14), 'More options');
    chip.hidden = false; placeChip(); requestAnimationFrame(function () { if (multi) placeChip(); });
  }
  function groupRect() {
    var l = Infinity, t = Infinity, r = -Infinity, b = -Infinity;
    multi.forEach(function (m) { var x = m.getBoundingClientRect(); l = Math.min(l, x.left); t = Math.min(t, x.top); r = Math.max(r, x.right); b = Math.max(b, x.bottom); });
    return { left: l, top: t, right: r, bottom: b, width: r - l, height: b - t };
  }
  function placeGroup() {
    if (!multi.every(function (m) { return m.isConnected; })) { setMulti(multi); return; }
    var u = groupRect(), h = chip.offsetHeight, top = u.top - h - 6;
    gFrame.style.left = u.left - 3 + 'px'; gFrame.style.top = u.top - 3 + 'px'; gFrame.style.width = u.width + 6 + 'px'; gFrame.style.height = u.height + 6 + 'px'; gFrame.hidden = false;
    if (top < 4) top = u.bottom + 6 + h <= innerHeight - floor() - 4 ? u.bottom + 6 : Math.max(4, u.top + 4);
    chip.style.left = Math.min(Math.max(4, u.left), innerWidth - chip.offsetWidth - 4) + 'px'; chip.style.top = top + 'px';
  }
  // The box picks what it touches at the level it's drawn in: the children of the deepest element holding all of it.
  function startBox(p) {
    if (active) commit();
    closePanel(); hideChip(); showGap(null); setHover(null); openMenu(false);
    if (sel && !multi && !isPage(sel)) { sel.removeAttribute('data-preview-edit-selected'); mark([sel], true); }
    var cands = [];
    Array.prototype.forEach.call(document.body.querySelectorAll('*'), function (n) {
      if (/^(SCRIPT|STYLE|TEMPLATE|LINK|META)$/.test(n.tagName) || n === host || n.closest('[data-preview-edit-ui]')) return;
      var r = n.getBoundingClientRect(); if (r.width && r.height) cands.push({ n: n, r: r });
    });
    box = { x: p.x, y: p.y, base: groupBase(), cands: cands, hits: [], pick: new Map() };
    if (gFrame) gFrame.hidden = true;
  }
  function moveBox(x, y) {
    var l = Math.min(x, box.x), t = Math.min(y, box.y), r = Math.max(x, box.x), b = Math.max(y, box.y);
    boxEl.style.left = l + 'px'; boxEl.style.top = t + 'px'; boxEl.style.width = r - l + 'px'; boxEl.style.height = b - t + 'px'; boxEl.hidden = false;
    var pk = function (n) { if (!box.pick.has(n)) { var k = pickAt(n); box.pick.set(n, k === n && !isPage(k)); } return box.pick.get(n); };
    // Everything it touches, at every level, except what holds the whole box.
    var holds = function (c) { return c.r.left <= l && c.r.right >= r && c.r.top <= t && c.r.bottom >= b; }, ctx = null;
    box.cands.forEach(function (c) { if (holds(c) && pk(c.n) && (!ctx || ctx.contains(c.n))) ctx = c.n; });
    var hits = box.cands.filter(function (c) { return !holds(c) && c.r.left < r && c.r.right > l && c.r.top < b && c.r.bottom > t && pk(c.n); }).map(function (c) { return c.n; });
    if (!hits.length && ctx) hits = [ctx];
    mark(box.hits.filter(function (n) { return hits.indexOf(n) < 0 && box.base.indexOf(n) < 0; }), false);
    mark(hits, true); box.hits = hits;
  }
  function endBox(keep) {
    var b = box; box = null; boxEl.hidden = true; if (!b) return;
    mark(b.hits.filter(function (n) { return b.base.indexOf(n) < 0; }), false);
    if (!keep) { if (multi) groupChip(); else if (sel) { mark([sel], false); var was = sel; sel = null; select(was); } return; }
    var hits = b.hits, base = b.base;
    mark(b.base, false); multi = null; if (sel) { mark([sel], false); sel = null; } setMulti(base.concat(hits)); track('select.box');
  }
  function groupItems(list) { return list.map(function (m) { var b = identity(m), inst = instanceOf(m); if (inst) b.instance = inst; return b; }); }
  function groupOp(op, extra) {
    if (!multi) return;
    if (op !== 'copy' && multi.some(function (m) { return op === 'lock' ? heldLock(m) : lockedRoot(m); })) { toast(op === 'lock' ? 'Something around one of these is locked. Select it to unlock.' : 'One of these is locked. Unlock it to change it.'); return; }
    var list = op === 'lock' ? multi.slice() : outer(multi);
    if (list.length < 2) { var one = list[0]; select(one); return structure(op, one); }
    if (active) commit();
    if (popState) savePop();
    var body = Object.assign({ op: op, group: true, items: groupItems(list) }, extra || {}); delete body.at;
    if (op !== 'copy') busyUntil = Date.now() + 5000;
    return post('/__edit/structure', body).then(function (res) {
      busyUntil = 0;
      if (res.clip) { session('clip', res.clip); if (navigator.clipboard) navigator.clipboard.writeText(res.markup).catch(function () { }); }
      if (res.status === 'ok') { closePanel(); toast('Copied. Select something and press ' + MOD + 'V to paste after it.'); return; }
      if (res.status === 'noop') { if (multi) groupChip(); return; }
      if (res.status !== 'written') { if (multi) groupChip(); toast(res.reason || 'Not changed.', true); return; }
      remember({ kind: 'struct', id: res.undo, label: res.file });
      hush(res.files);
      var du = groupInPlace(op, list, extra || {});
      if (du) { domUndo[res.undo] = du; if (op === 'cut') toast('Cut. Select something and press ' + MOD + 'V to paste it after.'); return; }
      if (op === 'cut') session('notice', { text: 'Cut. Select something and press ' + MOD + 'V to paste it after.' });
      location.reload();
    }, function (e) { busyUntil = 0; if (multi) groupChip(); toast(serverError(e).replace('Not saved', 'Not changed'), true); });
  }
  // Plain page elements change in place; anything in a component, a condition, or a list reloads.
  function groupInPlace(op, list, extra) {
    if (!list.every(function (m) { return !ownerRoot(m) && !m.closest('template') && !multiRoot(m) && !(m.parentElement && Array.prototype.some.call(m.parentElement.children, function (c) { return c.tagName === 'TEMPLATE'; })); })) return null;
    var keep = function () { if (list.every(function (m) { return m.isConnected; })) setMulti(list); else select(null); };
    if (op === 'lock') {
      var lk = function (v) { list.forEach(function (m) { setAttrs(m, { 'data-locked': v ? '' : null }); }); keep(); };
      lk(!!extra.locked);
      return { back: function () { lk(!extra.locked); }, fwd: function () { lk(!!extra.locked); } };
    }
    var spots = list.map(function (m) { return { m: m, p: m.parentNode, n: m.nextSibling }; });
    var putBack = function () { for (var i = spots.length - 1; i >= 0; i--) { var s = spots[i]; s.p.insertBefore(s.m, s.n && s.n.parentNode === s.p ? s.n : null); } };
    if (op === 'delete' || op === 'cut') {
      var gone = function () { closePanel(); select(null); list.forEach(function (m) { m.remove(); }); };
      gone();
      return { back: function () { putBack(); keep(); }, fwd: gone };
    }
    if (op === 'move') {
      var t = extra.at, where = extra.where;
      if (!t || !t.isConnected || where !== 'inside' && multiRoot(t) || where === 'inside' && Array.prototype.some.call(t.children, function (c) { return c.tagName === 'SCRIPT'; })) return null;
      var go = function () {
        list.forEach(function (m, i) {
          if (i) list[i - 1].parentNode.insertBefore(m, list[i - 1].nextSibling);
          else if (where === 'inside') t.appendChild(m);
          else t.parentNode.insertBefore(m, where === 'before' ? t : t.nextSibling);
        });
        keep();
      };
      go();
      return { back: function () { putBack(); keep(); }, fwd: go };
    }
    return null;
  }
  function groupClasses(add, remove) {
    if (multi.some(function (m) { return lockedRoot(m); })) { toast('One of these is locked. Unlock it to change it.'); return; }
    var list = multi.slice(), items = groupItems(list), was = list.map(function (m) { return m.getAttribute('class'); });
    var put = function (vals) { list.forEach(function (m, i) { if (vals[i] == null) m.removeAttribute('class'); else m.setAttribute('class', vals[i]); }); if (panelGroup && panel && !panel.hidden) fillStyles(qValue()); };
    list.forEach(function (m) { applyTo(m, { classes: { add: add, remove: remove } }); });
    var now = list.map(function (m) { return m.getAttribute('class'); });
    if (panelGroup) fillStyles(qValue());
    post('/__edit/structure', { op: 'classes', group: true, items: items, classes: { add: add, remove: remove } }).then(function (res) {
      if (res.status === 'noop') return;
      if (res.status !== 'written') { put(was); toast(res.reason || 'Not saved.', true); return; }
      hush(res.files);
      remember({ kind: 'struct', id: res.undo, label: res.file });
      if (list.some(ownerRoot)) { location.reload(); return; }
      domUndo[res.undo] = { back: function () { put(was); }, fwd: function () { put(now); } };
    }, function (e) { put(was); toast(serverError(e), true); });
  }
  // Styles every member has; the ones any member has, for swapping a style for another of its kind.
  function commonClasses() { var lists = multi.map(ownClasses); return lists[0].filter(function (c) { return lists.every(function (l) { return l.indexOf(c) >= 0; }); }); }
  function anyClasses() { var out = []; multi.forEach(function (m) { ownClasses(m).forEach(function (c) { if (out.indexOf(c) < 0) out.push(c); }); }); return out; }
  function groupTab() {
    var locks = multi.filter(function (m) { return lockedRoot(m) === m; }).length, held = multi.some(heldLock), anyLock = multi.some(function (m) { return lockedRoot(m); });
    return item('gunselect', 'Unselect', 'Esc') + '<hr>' +
      item('gduplicate', 'Duplicate', MOD + 'D', anyLock) + item('gcopy', 'Copy', MOD + 'C') + item('gcut', 'Cut', MOD + 'X', anyLock) +
      item('gpaste', 'Paste after', MOD + 'V', anyLock || !session('clip')) + '<hr>' +
      item('glock', locks === multi.length ? 'Unlock' : 'Lock', SHIFT + MOD + 'L', held) + '<hr>' +
      item('gdelete', 'Delete', MAC ? '⌫' : 'Del', anyLock, 'danger');
  }
  function groupAct(act) {
    if (act === 'gunselect') { closePanel(); select(null); }
    else if (act === 'gduplicate') groupOp('duplicate');
    else if (act === 'gcopy') groupOp('copy');
    else if (act === 'gcut') groupOp('cut');
    else if (act === 'gdelete') groupOp('delete');
    else if (act === 'gunlock') groupOp('lock', { locked: false });
    else if (act === 'glock') groupOp('lock', { locked: !multi.every(function (m) { return lockedRoot(m) === m; }) });
    else if (act === 'gpaste') { var gout = outer(multi), last = gout[gout.length - 1]; select(last); structure('paste', last); }
  }
  function openGroupPanel(at, tab) {
    if (!multi) return;
    if (panelEl) closePanel();
    if (layers && !layers.hidden && !(at && at.fixed)) hub(null);
    adding = false; openMenu(false); openFmt(false);
    panelGroup = true; panelEl = multi[0]; panelForm = null; styleLabel = false;
    panel.style.height = ''; panel.hidden = false;
    panelH = Math.max.apply(null, [groupTab(), stylesTab(panelEl)].map(function (b) { panel.innerHTML = panelTop('element') + '<div class="pbody">' + b + '</div>'; return panel.offsetHeight; }));
    var u = groupRect(), w = 360, h = panelHeight(), vw = innerWidth, vh = innerHeight - floor(), g = 10;
    if (at && at.fixed) panelSide = { fixed: true, dx: at.x + 2, dy: at.y + 2 };
    else {
      var r = multi[0].getBoundingClientRect();
      panelSide = vw - u.right >= w + g + 8 ? 'right' : u.left >= w + g + 8 ? 'left' : vh - r.bottom >= h + g + 8 ? 'below' : r.top >= h + g + 8 ? 'above' : null;
      if (!panelSide) { var c = chip.getBoundingClientRect(); panelSide = { dx: c.left - r.left, dy: c.bottom + 4 - r.top }; }
    }
    showTab(tab === 'styles' ? 'styles' : 'element');
  }
  function groupKey(e) {
    var mod = MAC ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey, plain = !e.altKey && !e.metaKey && !e.ctrlKey;
    var k = letterOf(e);
    if (mod && e.shiftKey && !e.altKey && k === 'l') { groupAct('glock'); return true; }
    if ((e.key === 'Backspace' || e.key === 'Delete') && ((plain && !e.shiftKey) || (mod && e.shiftKey && !e.altKey))) { groupOp('delete'); return true; }
    if (!mod || e.altKey || e.shiftKey) return false;
    if (k === 'd') { groupOp('duplicate'); return true; }
    if (k === 'c') { if (String(getSelection() || '')) return false; groupOp('copy'); return true; }
    if (k === 'x') { groupOp('cut'); return true; }
    if (k === 'v' && session('clip')) { groupAct('gpaste'); return true; }
    return false;
  }
  function select(el, into) {
    if (multi) endGroup();
    if (!into) el = keepUnit(el);
    if (sel === el) { if (el && chip.hidden && !drag) showChip(el); return; }
    if (coding && el !== coding.el) endCode(true);
    if (sel) sel.removeAttribute('data-preview-edit-selected');
    sel = el; if (panel && panelEl && panelEl !== el) closePanel();
    if (pageFrame) pageFrame.hidden = !isPage(el);
    if (el) { setTarget(null); setHover(null); inset(el); el.setAttribute('data-preview-edit-selected', !isPage(el) && !labelled(el) && isText(el) ? 'text' : ''); showChip(el); }
    else hideChip();
    setRing('sl', el);
    listFrame();
    if (layers && !layers.hidden) queueLayers(true);
  }

  // Talking to the dev server
  var USAGE_PATHS = {
    '/__edit/text': 'edit.text', '/__edit/attr': function (b) { return b.classes ? 'edit.styles' : 'edit.settings'; },
    '/__edit/structure': function (b) { return (b.group ? 'edit.group.' : 'edit.') + b.op; }, '/__edit/pages': function (b) { return 'edit.pages.' + (b.op || 'change'); },
    '/__edit/restore': function (b) { return b.back ? 'edit.undo' : 'edit.redo'; }, '/__edit/theme': 'edit.theme', '/__edit/font': 'edit.font', '/__edit/copy': 'edit.component-copy',
    '/__edit/open': 'ui.open-file', '/__edit/reveal': 'ui.open-folder'
  };
  var posting = 0, leaving = false, wrote = {}, stepWait = 0, saving = 0, saves = 0, WRITES = /^\/__edit\/(text|attr|structure|restore|pages|theme|copy|component)$/;
  // Own writes, carried over a reload.
  (function () { var own = session('own'); if (own && Date.now() - own.at < 4000) { quiet = own.quiet || {}; wrote = own.wrote || {}; } if (own) session('own', null); })();
  function post(path, body) {
    var tk = USAGE_PATHS && USAGE_PATHS[path]; if (tk) track(typeof tk === 'function' ? tk(body || {}) : tk);
    var write = WRITES.test(path); if (write) { saving++; saves++; }
    posting++;
    return fetch(path, { method: 'POST', keepalive: leaving, headers: { 'Content-Type': 'application/json', 'X-Manifest-Edit': token }, body: JSON.stringify(body) })
      .then(function (r) { if (r.status === 403) throw new Error('stale'); return r.json().catch(function () { throw new Error('reply'); }); }, function () { throw new Error('down'); })
      .then(function (res) { posting--; if (write) saving--; ownHashes(res); if (res && res.status === 'written') savedNote(); return res; }, function (e) { posting--; if (write) saving--; throw e; });
  }
  // What the bar's own writes left in each file.
  function ownHashes(res) {
    var h = (res && res.hashes) || {};
    for (var f in h) { var l = wrote[f] = wrote[f] || []; l.push(h[f]); if (l.length > 8) l.shift(); }
  }
  // A quiet word by the bar after each write.
  var savedEl, savedTimer = 0;
  function savedNote() { if (!savedEl) return; savedEl.textContent = 'Saved'; clearTimeout(savedTimer); savedTimer = setTimeout(function () { savedEl.textContent = ''; }, 1800); }
  function serverError(e) { return e && e.message === 'stale' ? 'Not saved: the dev server restarted. Reload the page and try again.' : e && e.message === 'down' ? 'Not saved: the dev server isn\'t running. Start it and reload the page.' : e && e.message === 'reply' ? 'Not saved: the dev server sent a reply the editor couldn\'t read. Restart it and reload the page.' : 'Not saved: ' + ((e && e.message) || 'unknown error') + '.'; }
  function openFile(file, line) {
    post('/__edit/open', { file: file, line: line }).then(function (r) { if (r.status !== 'ok') toast(r.reason || 'Couldn\'t open the file.', true); else toast('Opened ' + file.split('/').pop() + ' in ' + r.editor); }, function (e) { toast(serverError(e).replace('Not saved', 'Couldn\'t open the file'), true); });
  }

  // Editing
  function begin(el, x, y) {
    var cb = codeBlock(el); if (cb) { if (sel !== cb) select(cb); beginCode(cb); return; }
    if (active) commit();
    if (sel !== el && !(sel && labelled(el) === sel)) select(el);
    if (bound(el)) { toast('This text belongs to an editable area already.', true); return; }
    if (calculated(el)) { toast('This text is calculated by the page, not stored anywhere. Ask your AI to change how it\'s made.', true); return; }
    var before = texts(el), k = key(before), same = [];
    document.querySelectorAll(el.tagName).forEach(function (n) { if (key(texts(n)) === k) same.push(n); });
    var a = active = withScope({ el: el, html: el.innerHTML, own: subLists(el).length ? ownText(el, subLists(el)[0]) : null, before: before, nth: same.indexOf(el), count: same.length, ident: identity(el), shape: shape(el) }, el, same);
    setHover(null);
    el.setAttribute('contenteditable', 'true');
    Array.prototype.forEach.call(el.querySelectorAll('input'), function (i) { i.setAttribute('contenteditable', 'false'); });
    subLists(el).forEach(function (u) { u.setAttribute('contenteditable', 'false'); });
    inset(el); el.setAttribute('data-preview-edit-active', ''); setRing('sl', el); listFrame();
    el.focus({ preventScroll: x == null });
    var r = null;
    if (x != null) {
      r = document.caretRangeFromPoint ? document.caretRangeFromPoint(x, y) : null;
      if (!r && document.caretPositionFromPoint) { var c = document.caretPositionFromPoint(x, y); if (c) { r = document.createRange(); r.setStart(c.offsetNode, c.offset); } }
    }
    var subs0 = subLists(el), ph = null;
    // An item with only sub-lists gets a line to type on while it's edited.
    if (subs0.length && !a.own.trim()) { ph = document.createElement('br'); ph.setAttribute('data-preview-edit-ph', ''); el.insertBefore(ph, subs0[0]); r = null; }
    if (r && subs0.some(function (u) { return u.contains(r.startContainer); })) r = null;
    if (!r || !el.contains(r.startContainer)) { r = document.createRange(); if (subs0.length) { r.setStartBefore(ph || subs0[0]); r.collapse(true); } else { r.selectNodeContents(el); r.collapse(false); } }
    var s = getSelection(); s.removeAllRanges(); s.addRange(r);
    if (x == null) el.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    if (cloudTarget(el)) return;
    // Empty text (a new list item) has nothing to look up; its first words save as its contents.
    if (!before.join('').trim()) return;
    // Where it saves, or why it can't, before anything is typed.
    post('/__edit/locate', { page: location.pathname, tag: el.tagName.toLowerCase(), before: before, nth: a.nth, count: a.count, scope: a.scope, snth: a.snth, scount: a.scount, run: runOf(el, r.startContainer) }).then(function (res) {
      if (active !== a) return;
      if (res.status === 'error') {
        if (texts(el).join('') === before.join('')) { cancel(); toast(res.reason, true); }
        return;
      }
      a.files = res.files; a.line = res.line;
    }, function () { });
  }
  function end() {
    var a = active; active = null; linking = null; linkMark(null);
    Array.prototype.forEach.call(a.el.querySelectorAll('br[data-preview-edit-ph]'), function (b) { b.remove(); });
    var gs = getSelection(); if (gs.rangeCount && a.el.contains(gs.anchorNode)) gs.removeAllRanges();
    a.el.removeAttribute('contenteditable');
    Array.prototype.forEach.call(a.el.querySelectorAll('input[contenteditable],ul[contenteditable],ol[contenteditable]'), function (i) { i.removeAttribute('contenteditable'); });
    a.el.removeAttribute('data-preview-edit-active'); listFrame();
    if (toastEl.dataset.sticky) hideToast();
    return a;
  }
  function lines(el) { return !(cloudTarget(el) || bound(el) || copyFor(el) || filled(el)); }
  // The directive that fills this text in from a file or data, if any.
  function filled(el) {
    for (var n = el; n && n !== document.body; n = n.parentElement) for (var i = 0; i < FILLS.length; i++) if (n.hasAttribute(FILLS[i])) return FILLS[i].replace('.safe', '');
    return '';
  }
  var FILLS = ['x-markdown', 'x-markdown.safe', 'x-text', 'x-html', ':innerhtml'];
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
  function applied(res, body, except, comp) {
    hush(res.files || [res.file]);
    comp = res.component || comp;
    var k = key(body.before), like = [];
    document.querySelectorAll(body.tag).forEach(function (n) { if (n !== except && n !== (active && active.el) && key(texts(n)) === k) like.push(n); });
    var hits = placed(like, body, comp, except);
    hits.forEach(function (n) { setTexts(n, body.after); });
    dropComponentCache(comp);
    return hits[0] || (except || comp ? true : null);
  }
  // Look-alikes, by recorded place.
  function placed(like, at, comp, except) {
    if (!comp) {
      if (except) return [];
      if (like.length === at.count && like[at.nth]) return [like[at.nth]];
      var mine = like.filter(function (n) { var r = ownerRoot(n); return (r ? compName(r) : '') === (at.scope || ''); });
      return mine.length === at.scount && mine[at.snth] ? [mine[at.snth]] : like.length === 1 ? like : [];
    }
    var skip = except && ownerRoot(except), roots = [], out = [];
    like.forEach(function (n) { var r = ownerRoot(n); if (r && r !== skip && compName(r) === comp && roots.indexOf(r) < 0) roots.push(r); });
    roots.forEach(function (r) {
      var m = like.filter(function (n) { return ownerRoot(n) === r; });
      out = out.concat(at.scount == null ? m : m.length === at.scount && m[at.snth] ? [m[at.snth]] : m.length === 1 ? m : []);
    });
    return out;
  }
  function remember(entry) {
    if (!entry.page) entry.page = routeHere();
    var h = session('history') || []; h.push(entry);
    h.slice(0, -100).concat(session('redo') || []).forEach(function (e) { if (e && e.id) delete domUndo[e.id]; });
    session('history', h.slice(-100)); session('redo', []); render();
  }
  // Changes a restarted server can't undo.
  if (session('server') !== token) {
    ['history', 'redo'].forEach(function (k) { session(k, (session(k) || []).filter(function (e) { return e.kind !== 'struct'; }).map(function (e) { delete e.snap; return e; })); });
    session('server', token);
  }
  // Late save failures.
  function untype(a, shown) {
    if (active && active.el === a.el) { ['html', 'own', 'before', 'nth', 'count', 'scope', 'snth', 'scount', 'ident', 'shape'].forEach(function (k) { active[k] = a[k]; }); return; }
    if (a.el.innerHTML === shown) a.el.innerHTML = a.html;
  }

  function commit() {
    var a = end(); tidy(a.el); dropTypedBreaks(a.el, a.html); dropFieldBreaks(a.el, a.html);
    var after = texts(a.el);
    var subs = subLists(a.el), filledOwn = a.own != null && subs.length && !a.own.trim() && ownText(a.el, subs[0]).trim();
    if (shape(a.el) !== a.shape || filledOwn || !a.before.join('').trim() && after.join('').trim() && !cloudTarget(a.el)) { saveInner(a); return; }
    if (after.join('') === a.before.join('')) return;
    if (after.length !== a.before.length) { a.el.innerHTML = a.html; toast('Only text changes can be saved here, not formatting. Your change was undone.', true); return; }
    var shown = a.el.innerHTML, fail = function (msg) { untype(a, shown); toast(msg, true); };
    var cloud = cloudTarget(a.el);
    if (cloud) {
      var oldV = a.before.join('').trim(), newV = after.join('').trim();
      cloudSave(a.el, cloud, newV).then(function () {
        remember({ cloud: cloud, from: oldV, to: newV, label: cloud.source + ' (cloud)' });
      }, function (e) { fail('Not saved: ' + ((e && e.message) || 'the cloud update failed') + '.'); });
      return;
    }
    var cc = copyFor(a.el);
    if (cc) { var mk = innerMarkup(a.el); if (mk == null) { fail('This copy\'s text couldn\'t be read, so it wasn\'t saved.'); return; } copySet(a.el, cc, 'text', mk.trim(), function () { untype(a, shown); }); return; }
    var body = { page: location.pathname, tag: a.el.tagName.toLowerCase(), before: a.before, after: after, nth: a.nth, count: a.count, scope: a.scope, snth: a.snth, scount: a.scount };
    var ka = key(after), like = [];
    document.querySelectorAll(a.el.tagName).forEach(function (n) { if (key(texts(n)) === ka) like.push(n); });
    var place = withScope({ nth: like.indexOf(a.el), count: like.length }, a.el, like);
    post('/__edit/text', body).then(function (res) {
      if (res.status === 'written') {
        applied(res, body, a.el);
        remember({ body: body, snap: res.snap, after: place, component: res.component, label: res.file });
      } else if (res.status !== 'noop') fail(res.reason || 'Not saved.');
    }, function (e) { fail(serverError(e)); });
  }


  // Formatting: bold, italic and links. A change in formatting saves the text's markup as a whole.
  var FMT = { strong: /^(STRONG|B)$/, em: /^(EM|I)$/, a: /^A$/, u: /^U$/, s: /^(S|DEL)$/, mark: /^MARK$/, code: /^CODE$/, sup: /^SUP$/, sub: /^SUB$/, small: /^SMALL$/ }, FMT_OK = /^(A|ABBR|B|BDI|BDO|BR|CITE|CODE|DATA|DEL|DFN|EM|I|INS|KBD|MARK|Q|S|SAMP|SMALL|SPAN|STRONG|SUB|SUP|TIME|U|VAR|WBR)$/;
  var linking = null;
  function shape(el) {
    var out = '';
    for (var c = el.firstChild; c; c = c.nextSibling) if (c.nodeType === 1) { var at = attrsOf(c); out += '<' + c.tagName + JSON.stringify(Object.keys(at).sort().map(function (k) { return [k, at[k]]; })) + '>' + shape(c) + '</>'; }
    return out;
  }
  // Formatting left empty by an edit goes.
  function tidy(el) {
    el.querySelectorAll('strong,b,em,i,a,span,u,s,del,mark,code,small,sup,sub').forEach(function (n) { if (!n.textContent && !n.querySelector('img,svg,br')) n.remove(); });
  }
  // Line breaks typed at the very end show nothing once saved; ones the source already had stay.
  function trailingBreaks(el) { var n = 0; for (var c = el.lastChild; c; c = c.previousSibling) { if (c.nodeType === 3 && !c.data.trim()) continue; if (c.nodeName !== 'BR') break; n++; } return n; }
  // The browser puts a line break before a label's field when its words are replaced.
  function dropFieldBreaks(el, html) {
    if (/<br/i.test(html)) return;
    Array.prototype.forEach.call(el.querySelectorAll('input'), function (i) { var b = i.previousSibling; if (b && b.nodeName === 'BR') b.remove(); });
  }
  function dropTypedBreaks(el, html) {
    var was = document.createElement('div'); was.innerHTML = html;
    for (var extra = trailingBreaks(el) - trailingBreaks(was); extra > 0; extra--) {
      var c = el.lastChild; while (c && c.nodeType === 3 && !c.data.trim()) c = c.previousSibling;
      while (el.lastChild !== c) el.removeChild(el.lastChild);
      el.removeChild(c);
    }
  }
  var ICON_NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*:[a-z0-9]+(?:-[a-z0-9]+)*$/;
  function innerMarkup(el) {
    var out = '', stop = subLists(el)[0] || null;
    for (var c = el.firstChild; c && c !== stop; c = c.nextSibling) {
      if (c.nodeType === 3) out += c.data.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/ /g, '&nbsp;');
      else if (c.nodeType === 1) {
        if (/^(SPAN|I)$/.test(c.tagName) && ICON_NAME.test(c.getAttribute('x-icon') || '')) {
          if (c.parentElement && c.parentElement.hasAttribute('x-icon')) return null;
          var it = c.tagName.toLowerCase(), ia = '';
          for (var ai = 0; ai < c.attributes.length; ai++) { var at = c.attributes[ai]; if (at.name === 'x-icon' || at.name === 'contenteditable' || at.name === 'data-icon-processed') continue; if (!/^(class|id|title|lang|dir)$/.test(at.name)) return null; ia += ' ' + at.name + '="' + esc(at.value) + '"'; }
          out += '<' + it + ' x-icon="' + c.getAttribute('x-icon') + '"' + ia + '></' + it + '>'; continue;
        }
        if (!FMT_OK.test(c.tagName)) return null;
        var t = c.tagName.toLowerCase(), at = attrsOf(c), inner = innerMarkup(c);
        if (inner == null) return null;
        out += '<' + t + Object.keys(at).map(function (k) { return at[k] === '' ? ' ' + k : ' ' + k + '="' + at[k].replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;') + '"'; }).join('') + '>' + (/^(BR|WBR)$/.test(c.tagName) ? '' : inner + '</' + t + '>');
      }
    }
    return out;
  }
  function saveInner(a) {
    a.el.normalize();
    var shown = a.el.innerHTML, fail = function (msg) { untype(a, shown); if (sel === a.el) showChip(a.el); toast(msg, true); };
    var inner = innerMarkup(a.el);
    if (inner == null) { fail('This text has parts the page adds, so its formatting can\'t be changed here. Ask in chat.'); return; }
    var cc = copyFor(a.el);
    if (cc) { copySet(a.el, cc, 'text', inner.trim(), function () { untype(a, shown); }).then(function () { if (sel === a.el) showChip(a.el); }); return; }
    if (filled(a.el)) { fail(filled(a.el) === 'x-markdown' ? 'This text comes from a markdown file, where only words can be changed here, not formatting. Your change was undone.' : 'This text comes from a data file, where only words can be changed here, not formatting. Your change was undone.'); return; }
    var inst = instanceOf(a.el), body = Object.assign({}, a.ident, { op: 'inner', inner: inner.trim() });
    if (inst && body.tag.indexOf('x-') === 0) body.instance = inst;
    post('/__edit/structure', body).then(function (res) {
      if (res.status === 'noop') return;
      if (res.status !== 'written') { fail(res.reason || 'Not saved.'); return; }
      hush([res.file]);
      if (res.component && a.before.join('').trim()) {
        var k = key(a.before), like = [];
        document.querySelectorAll(body.tag).forEach(function (n) { if (n !== a.el && key(texts(n)) === k) like.push(n); });
        placed(like, a, res.component, a.el).forEach(function (n) { n.innerHTML = shown; });
        dropComponentCache(res.component);
      }
      if (!res.component) { var was = a.html, put = function (h) { if (a.el.isConnected) a.el.innerHTML = h; else location.reload(); }; domUndo[res.undo] = { back: function () { put(was); }, fwd: function () { put(shown); } }; }
      remember({ kind: 'struct', id: res.undo, label: res.file });
      if (sel === a.el) showChip(a.el);
    }, function (e) { fail(serverError(e)); });
  }
  function wrapperOf(node, re, stop) { for (var n = node.nodeType === 1 ? node : node.parentElement; n && n !== stop; n = n.parentElement) if (re.test(n.tagName)) return n; return null; }
  function unwrap(n) { var p = n.parentNode; while (n.firstChild) p.insertBefore(n.firstChild, n); p.removeChild(n); }
  function selectNodes(first, last) { var r = document.createRange(); r.setStartBefore(first); r.setEndAfter(last); var s = getSelection(); s.removeAllRanges(); s.addRange(r); }
  // The text to format: what's selected in the text being edited, else all of it (starting the edit if needed).
  function fmtRange() {
    var el = sel; if (!el || !(active && active.el === el) && (!isText(el) || labelled(el))) return null;
    if (!active || active.el !== el) { begin(el); if (!active) return null; var all = document.createRange(); all.selectNodeContents(el); var s0 = getSelection(); s0.removeAllRanges(); s0.addRange(all); }
    var s = getSelection(); if (!s.rangeCount) return null;
    var r = s.getRangeAt(0);
    if (!active.el.contains(r.commonAncestorContainer)) { r = document.createRange(); r.selectNodeContents(active.el); }
    if (r.collapsed || !String(r).trim()) { r = document.createRange(); r.selectNodeContents(active.el); }
    if (Array.prototype.some.call(active.el.querySelectorAll('input,select,textarea'), function (f) { return r.intersectsNode(f); })) return null;
    // Spaces at either end stay outside the formatting.
    while (r.startContainer.nodeType === 3 && r.startOffset < r.startContainer.length && /\s/.test(r.startContainer.data[r.startOffset])) r.setStart(r.startContainer, r.startOffset + 1);
    while (r.endContainer.nodeType === 3 && r.endOffset > 0 && /\s/.test(r.endContainer.data[r.endOffset - 1])) r.setEnd(r.endContainer, r.endOffset - 1);
    return r;
  }
  function wrap(r, tag, attrs) {
    var frag = r.extractContents(), box = document.createElement(tag), re = FMT[tag];
    Array.prototype.slice.call(frag.querySelectorAll('*')).forEach(function (n) { if (re.test(n.tagName)) unwrap(n); });
    for (var k in attrs || {}) box.setAttribute(k, attrs[k]);
    box.appendChild(frag); r.insertNode(box);
    tidy(active.el);
    selectNodes(box, box);
    return box;
  }
  // Formatting toggles: off where every selected letter already has it, else on.
  function picked(r, el) {
    var out = [], w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT), n;
    while ((n = w.nextNode())) if (r.intersectsNode(n) && n.data.trim() && !(n === r.endContainer && r.endOffset === 0) && !(n === r.startContainer && r.startOffset === n.data.length)) out.push(n);
    return out;
  }
  function isOn(tag, r, el) {
    var ns = picked(r, el);
    return ns.length ? ns.every(function (n) { return !!wrapperOf(n, FMT[tag], el); }) : !!wrapperOf(r.startContainer, FMT[tag], el);
  }
  function charAt(el, node, off) { var w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT), n, at = 0; if (node.nodeType !== 3) { var p = document.createRange(); p.setStart(el, 0); p.setEnd(node, off); return p.toString().length; } while ((n = w.nextNode()) && n !== node) at += n.data.length; return at + off; }
  function rangeAt(el, a, b) {
    var w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT), n, at = 0, r = document.createRange(), started = false;
    r.selectNodeContents(el);
    while ((n = w.nextNode())) {
      var len = n.data.length;
      if (!started && a <= at + len) { r.setStart(n, a - at); started = true; }
      if (started && b <= at + len) { r.setEnd(n, b - at); break; }
      at += len;
    }
    var s = getSelection(); s.removeAllRanges(); s.addRange(r); return r;
  }
  function format(tag) {
    var r = fmtRange(); if (!r) return;
    var el = active.el;
    if (!isOn(tag, r, el)) { var bx = wrap(r, tag), a0 = charAt(el, bx, 0), b0 = a0 + bx.textContent.length; merge(el); el.normalize(); rangeAt(el, a0, b0); fmtState(); return; }
    var a = charAt(el, r.startContainer, r.startOffset), b = charAt(el, r.endContainer, r.endOffset), ws = [];
    picked(r, el).forEach(function (n) { for (var x = n.parentElement; x && x !== el; x = x.parentElement) if (FMT[tag].test(x.tagName) && ws.indexOf(x) < 0) ws.push(x); });
    if (!ws.length) { var w0 = wrapperOf(r.startContainer, FMT[tag], el); if (w0) ws.push(w0); }
    ws.forEach(function (W) {
      var cut = function (from, to, before) {
        var x = document.createRange(); x.setStart(from[0], from[1]); x.setEnd(to[0], to[1]);
        var frag = x.extractContents(); if (!frag.textContent && !frag.querySelector('br,wbr,img,svg')) return;
        var c = W.cloneNode(false); c.appendChild(frag); W.parentNode.insertBefore(c, before ? W : W.nextSibling);
      };
      var x0 = rangeAt(el, a, b);
      if (W.contains(x0.startContainer) && !(x0.startContainer === W && x0.startOffset === 0)) cut([W, 0], [x0.startContainer, x0.startOffset], true);
      var x1 = rangeAt(el, a, b);
      if (W.contains(x1.endContainer)) cut([x1.endContainer, x1.endOffset], [W, W.childNodes.length], false);
      unwrap(W);
    });
    merge(el); tidy(el); el.normalize();
    rangeAt(el, a, b);
    fmtState();
  }
  function kindOfFmt(n) { for (var k in FMT) if (FMT[k].test(n.tagName)) return k; return null; }
  // Neighbouring plain wrappers of one kind become one.
  function merge(el) {
    el.normalize();
    el.querySelectorAll('strong,b,em,i,u,s,del,mark,code,sup,sub,small').forEach(function (n) {
      var p = n.previousSibling;
      if (n.isConnected && p && p.nodeType === 1 && kindOfFmt(p) && kindOfFmt(p) === kindOfFmt(n) && !p.attributes.length && !n.attributes.length) { while (n.firstChild) p.appendChild(n.firstChild); n.remove(); }
    });
  }
  // Pressed buttons show the formatting the selection already has.
  function fmtState() {
    if (!active) return;
    var s = getSelection(), el = active.el; if (!s.rangeCount || !el.contains(s.getRangeAt(0).commonAncestorContainer)) return;
    var r = s.getRangeAt(0);
    if (r.collapsed || !String(r).trim()) { r = document.createRange(); r.selectNodeContents(el); }
    [chip, fmenu].forEach(function (box) { box.querySelectorAll('[data-act=fmt]').forEach(function (b) { b.setAttribute(box === fmenu ? 'aria-checked' : 'aria-pressed', String(isOn(b.getAttribute('data-v'), r, el))); }); });
    var lb = chip.querySelector('[data-act=linkfmt]'); if (lb) lb.setAttribute('aria-pressed', String(!!wrapperOf(r.startContainer, FMT.a, el)));
  }
  document.addEventListener('selectionchange', function () { if (chip.hidden) return; if (active) fmtState(); else chip.querySelectorAll('[aria-pressed]').forEach(function (b) { b.removeAttribute('aria-pressed'); }); });
  // More formatting: a short menu under the label.
  var MORE_FMT = [['u', 'Underline', 'underline'], ['s', 'Strikethrough', 'strike'], ['mark', 'Highlight', 'mark'], ['code', 'Code', 'code'], ['sup', 'Superscript', 'sup'], ['sub', 'Subscript', 'sub']];
  function openFmt(on) {
    fmenu._font = null; fmenu._pickFor = null;
    if (!on) { fmenu.hidden = true; return; }
    closePanel(); openMenu(false);
    fmenu.innerHTML = MORE_FMT.map(function (f) { return '<button class="it" role="menuitemcheckbox" aria-checked="false" data-act="fmt" data-v="' + f[0] + '"><span class="ico">' + svg(f[2], 14) + esc(f[1]) + '</span>' + (f[0] === 'u' ? '<kbd>' + MOD + 'U</kbd>' : '') + '</button>'; }).join('') +
      '<hr><button class="it" role="menuitem" data-act="fmtclear"><span class="ico">' + svg('clear', 14) + 'Clear formatting</span></button>';
    fmenu.hidden = false; fmtState();
    var c = chip.getBoundingClientRect(), w = fmenu.offsetWidth, h = fmenu.offsetHeight, top = c.bottom + 4;
    if (top + h > innerHeight - 8) top = Math.max(8, c.top - h - 4);
    fmenu.style.left = Math.min(Math.max(8, c.left), innerWidth - w - 8) + 'px'; fmenu.style.top = top + 'px';
  }
  // Lists, as in a document: "- " or "1. " at the start of a line starts one; Enter in an item adds the next, and on an empty last item leaves the list.
  function partMarkup(a, b) {
    var r = document.createRange(); r.setStart(a[0], a[1]); r.setEnd(b[0], b[1]);
    var d = document.createElement('div'); d.appendChild(r.cloneContents());
    Array.prototype.forEach.call(d.querySelectorAll('br'), function (x) { if (!x.nextSibling || x === d.lastChild) x.remove(); });
    var m = innerMarkup(d); return m == null ? null : m.trim();
  }
  function caretAt() { var s = getSelection(); if (!s.rangeCount) return null; var r = s.getRangeAt(0); return r.collapsed && active.el.contains(r.startContainer) ? r : null; }
  function blocksThen(el, blocks, extra, pick) {
    var a = end(), typed = a.el.innerHTML; a.el.innerHTML = a.html;
    holdKeys();
    var back = function () {
      if (!el.isConnected || active) return releaseKeys(false);
      begin(el); if (!active || active.el !== el) return releaseKeys(false);
      el.innerHTML = typed; var r = document.createRange(); r.selectNodeContents(el); r.collapse(false); var s = getSelection(); s.removeAllRanges(); s.addRange(r);
      releaseKeys(true);
    };
    var p = structure('blocks', el, Object.assign({ blocks: blocks }, extra || {}), { then: function (shown) {
      var t = shown && pick(shown); if (!t || !t.isConnected) return releaseKeys(false);
      begin(t); if (!active) return releaseKeys(false);
      var r = document.createRange(); r.selectNodeContents(t); r.collapse(true); var s = getSelection(); s.removeAllRanges(); s.addRange(r);
      releaseKeys(true);
    } });
    if (!p || !p.then) back(); else p.then(function (ok) { if (ok === false) back(); });
    return true;
  }
  // Text the server can turn into list items: written in the page, no behaviour of its own, not repeated from data.
  function listable(el) {
    if (instanceOf(el) || rendered(el) || inData(el) || copyFor(el) || lockedRoot(el)) return false;
    var acts = function (n) { return Array.prototype.some.call(n.attributes, function (x) { return /^(x-|:|@)/.test(x.name); }); };
    return !acts(el) && !(el.tagName === 'LI' && acts(el.parentElement));
  }
  // Any block of text can start a list. Where HTML allows a list inside it (captions, quotes, cells), the list goes inside; otherwise the text splits around it.
  var LIST_HOST = /^(P|H[1-6]|SMALL|FIGCAPTION|BLOCKQUOTE|DD|TD|TH)$/, LIST_IN = /^(FIGCAPTION|BLOCKQUOTE|DD|TD|TH)$/;
  function startList(typed) {
    var el = active.el; if (!LIST_HOST.test(el.tagName) || !lines(el) || !listable(el)) return false;
    var inside = LIST_IN.test(el.tagName), tag = inside ? 'p' : el.tagName.toLowerCase();
    var r = caretAt(); if (!r) return false;
    var w = document.createTreeWalker(el, NodeFilter.SHOW_ALL), n, br = null, cut = document.createRange(); cut.setStart(r.startContainer, r.startOffset);
    while ((n = w.nextNode())) { if (n.nodeName === 'BR') { var q = document.createRange(); q.setStartAfter(n); if (q.compareBoundaryPoints(Range.START_TO_START, cut) <= 0) br = n; else break; } }
    var head = document.createRange(); if (br) head.setStartAfter(br); else head.setStart(el, 0); head.setEnd(r.startContainer, r.startOffset);
    var mk = (head.toString() + typed).match(/^\s*([-*+]|\d{1,3}[.)]|[aAiI][.)])$/); if (!mk) return false;
    var nbr = null; w = document.createTreeWalker(el, NodeFilter.SHOW_ELEMENT);
    while ((n = w.nextNode())) if (n.nodeName === 'BR') { var q2 = document.createRange(); q2.setStartBefore(n); if (q2.compareBoundaryPoints(Range.START_TO_START, cut) >= 0) { nbr = n; break; } }
    var start = [el, 0], last = [el, el.childNodes.length], pos = function (node, after) { var p = node.parentNode, i = Array.prototype.indexOf.call(p.childNodes, node); return [p, after ? i + 1 : i]; };
    var before = br ? partMarkup(start, pos(br, false)) : '', item = partMarkup([r.startContainer, r.startOffset], nbr ? pos(nbr, false) : last), after = nbr ? partMarkup(pos(nbr, true), last) : '';
    if (before == null || item == null || after == null) return false;
    var blocks = []; if (before) blocks.push({ tag: tag, inner: before });
    var num = parseInt(mk[1], 10), list = { tag: /[\daAiI]/.test(mk[1]) ? 'ol' : 'ul', items: [item] }; if (num > 1) list.start = num;
    if (/^[aAiI]/.test(mk[1])) list.type = mk[1][0];
    blocks.push(list);
    if (after) blocks.push({ tag: tag, inner: after });
    return blocksThen(el, blocks, inside ? { inside: true } : null, function (sh) { var l = inside ? sh.nodes[0] && sh.nodes[0].querySelector(':scope > ul, :scope > ol') : sh.nodes[before ? 1 : 0]; return l && l.firstElementChild; });
  }
  function splitItem() {
    var el = active.el, r = caretAt(); if (!r || !listable(el)) return false;
    var stop = subLists(el)[0], endAt = stop ? [el, Array.prototype.indexOf.call(el.childNodes, stop)] : [el, el.childNodes.length];
    var empty = !(stop ? ownText(el, stop) : el.textContent).trim() && !el.querySelector('[x-icon],img');
    if (empty) return listMove('outdent');
    var b = partMarkup([el, 0], [r.startContainer, r.startOffset]), a = partMarkup([r.startContainer, r.startOffset], endAt);
    if (b == null || a == null) return false;
    return blocksThen(el, [{ tag: 'li', inner: b }, { tag: 'li', inner: a }], null, function (sh) { return sh.nodes[1]; });
  }
  // Tab and Shift-Tab in a list: the item nests under the one before it, or moves out a level (out of the list, a paragraph).
  function listMove(op) {
    var el = active.el; if (!proseItem(el) || !lines(el) || !listable(el)) return false;
    var list = el.parentElement, outer = outerList(el), prev = el.previousElementSibling;
    if (op === 'indent' && !(prev && prev.tagName === 'LI')) return true;
    var inner = innerMarkup(el); if (inner == null) return false;
    var r = caretAt(), off = r ? charAt(el, r.startContainer, r.startOffset) : 0;
    var pathOf = function (n) { var p = []; for (; n !== outer; n = n.parentElement) p.unshift(Array.prototype.indexOf.call(n.parentElement.children, n)); return p; };
    var at = function (n, p) { for (var i = 0; n && i < p.length; i++) n = n.children[p[i]]; return n; };
    var i = Array.prototype.indexOf.call(list.children, el), pick;
    if (op === 'join') {
      if (prev) { var tg = prev; for (;;) { var lc = tg.lastElementChild; if (lc && /^(UL|OL)$/.test(lc.tagName) && lc.lastElementChild) tg = lc.lastElementChild; else break; } var tp = pathOf(tg), tt = tg.textContent; off = charAt(tg, tg, tg.childNodes.length) - (tt.length - tt.replace(/\s+$/, '').length); pick = function (ns) { return at(ns[0], tp); }; }
      else { off = 0; pick = function (ns) { return ns[0] && ns[0].firstElementChild; }; }
    } else if (op === 'indent') { var pp = pathOf(prev); pick = function (ns) { var pv = at(ns[0], pp), sub = pv && pv.lastElementChild; return sub && /^(UL|OL)$/.test(sub.tagName) ? sub.lastElementChild : null; }; }
    else if (list !== outer) { var lp = pathOf(list.parentElement); pick = function (ns) { var x = at(ns[0], lp); return x && x.nextElementSibling; }; }
    else pick = function (ns) { return ns[i ? 1 : 0]; };
    var a = end(), typed = a.el.innerHTML; a.el.innerHTML = a.html;
    var back = function () {
      if (!el.isConnected || active) return releaseKeys(false);
      begin(el); if (!active || active.el !== el) return releaseKeys(false);
      el.innerHTML = typed; var rr = document.createRange(); rr.selectNodeContents(el); rr.collapse(false); var s = getSelection(); s.removeAllRanges(); s.addRange(rr);
      releaseKeys(true);
    };
    var p = structure(op, el, { inner: inner.trim() }, { outer: outer, then: function (shown) {
      var t = shown && pick(shown.nodes); if (!t || !t.isConnected) return releaseKeys(false);
      select(t); begin(t); if (!active) return releaseKeys(false);
      var rr = rangeAt(t, off, off); rr.collapse(true); var s = getSelection(); s.removeAllRanges(); s.addRange(rr);
      releaseKeys(true);
    } });
    holdKeys();
    if (!p || !p.then) back(); else p.then(function (ok) { if (ok === false) back(); });
    return true;
  }
  // Backspace at an item's start: a nested item moves out a level; otherwise it joins the line above, or goes if it's empty.
  function listBack() {
    var el = active.el, list = el.parentElement, outer = outerList(el);
    if (list !== outer) return listMove('outdent');
    if (subLists(el).length) return true;
    var items = Array.prototype.filter.call(list.children, function (n) { return n.tagName === 'LI'; }), empty = !el.textContent.trim() && !el.querySelector('[x-icon],img,svg');
    if (items[0] === el) {
      if (!empty) return true;
      if (items.length === 1) { var a = end(); a.el.innerHTML = a.html; select(outer); structure('delete', outer); return true; }
    }
    return listMove('join');
  }
  // Keys typed while a split or move is saving go into the item that takes the caret next.
  var held = null, heldTimer = 0;
  function holdKeys() { held = ''; clearTimeout(heldTimer); heldTimer = setTimeout(function () { held = null; }, 15000); }
  function releaseKeys(put) { var h = held; held = null; clearTimeout(heldTimer); if (put && h && active) document.execCommand('insertText', false, h); }
  function caretRect() {
    var r = caretAt(); if (!r) return null;
    var rs = r.getClientRects(); if (rs.length) return rs[0];
    var m = document.createElement('span'); m.textContent = '\u200b'; r.insertNode(m); var b = m.getBoundingClientRect(); var pa = m.parentNode; m.remove(); if (pa) pa.normalize(); return b;
  }
  // The text the arrow keys move into from the first or last line: the next item of the same list, or the next text beside it.
  function hopTo(el, dir) {
    if (proseItem(el)) {
      var all = Array.prototype.slice.call(outerList(el).querySelectorAll('li')).filter(function (n) { return leafAt(n) === n; }), i = all.indexOf(el);
      return all[i + dir] || null;
    }
    var n = dir > 0 ? el.nextElementSibling : el.previousElementSibling;
    return n && leafAt(n) === n && visible(n) && !bound(n) && !calculated(n) && !lockedRoot(n) ? n : null;
  }
  function arrowHop(dir) {
    var el = active.el, next = hopTo(el, dir); if (!next) return false;
    var c = caretRect(); if (!c) return false;
    var stop = subLists(el)[0], box = el.getBoundingClientRect(), edge = stop ? stop.getBoundingClientRect().top : box.bottom;
    var lh = parseFloat(getComputedStyle(el).lineHeight) || c.height || 16;
    if (dir > 0 ? c.bottom + lh / 2 < edge : c.top - lh / 2 > box.top) return false;
    var x = c.left; commit();
    var nb = next.getBoundingClientRect(), ns = subLists(next)[0], nbottom = ns ? ns.getBoundingClientRect().top : nb.bottom;
    select(next); begin(next, Math.min(Math.max(x, nb.left + 1), nb.right - 1), dir > 0 ? nb.top + Math.min(lh / 2, (nbottom - nb.top) / 2) : nbottom - Math.min(lh / 2, (nbottom - nb.top) / 2));
    return true;
  }
  // Emoji and Iconify icons, typed into the text where the cursor was. Icons only in text written in the page itself.
  function openIns() {
    var el = sel; if (!el || !isText(el)) return;
    openFmt(false); loadEmoji().catch(function () {});
    if (!active || active.el !== el) { begin(el); if (!active) return; var end = document.createRange(); end.selectNodeContents(el); end.collapse(false); var s0 = getSelection(); s0.removeAllRanges(); s0.addRange(end); }
    var s = getSelection(), r = s.rangeCount && active.el.contains(s.getRangeAt(0).commonAncestorContainer) ? s.getRangeAt(0).cloneRange() : null;
    if (!r) { r = document.createRange(); r.selectNodeContents(active.el); r.collapse(false); }
    inserting = { el: active.el, range: r.cloneRange(), tab: inserting ? inserting.tab : 'emoji', icons: lines(active.el) };
    if (!inserting.icons) inserting.tab = 'emoji';
    drawIns();
  }
  function drawIns() {
    var t = inserting.tab, seg = function (v, icon, label) { return '<button data-act="instab" data-v="' + v + '" aria-pressed="' + (t === v) + '" data-tip="' + label + '" aria-label="' + label + '">' + svg(icon, 14) + '</button>'; };
    insEl.innerHTML = '<div class="sh"><label class="cbx">' + svg('search', 14) +
      '<input type="search" name="insq" placeholder="' + (t === 'icons' ? 'Search over 200,000 Iconify icons…' : 'Search emojis…') + '" spellcheck="false" autocomplete="off" aria-label="Search">' +
      (inserting.icons && !inserting.add ? '<span class="seg">' + seg('emoji', 'smile', 'Emoji') + seg('icons', 'shapes', 'Icons') + '</span>' : '') + '</label></div><div class="grid"></div>';
    insEl.hidden = false;
    var c = (inserting.anchor || chip).getBoundingClientRect(), w = insEl.offsetWidth, h = insEl.offsetHeight, top = c.bottom + 4;
    if (top + h > innerHeight - 8) top = Math.max(8, c.top - h - 4);
    insEl.style.left = Math.min(Math.max(8, c.left), innerWidth - w - 8) + 'px'; insEl.style.top = top + 'px';
    insEl.querySelector('input').focus();
    fillIns('');
  }
  function fillIns(q) {
    var grid = insEl.querySelector('.grid'); if (!grid || !inserting) return;
    inserting.typing = false;
    q = String(q || '').trim().toLowerCase();
    if (inserting.tab === 'emoji') {
      if (!emojiData) {
        grid.innerHTML = '<div class="note">Loading…</div>';
        loadEmoji().then(function () { if (inserting && inserting.tab === 'emoji') fillIns(insEl.querySelector('[name=insq]').value); }, function () { grid.innerHTML = '<div class="note">Couldn\'t load emoji. Your system\'s emoji picker still works (' + (MAC ? 'Control-Command-Space' : 'Windows-period') + ').</div>'; });
        return;
      }
      var words = q.split(/\s+/).filter(Boolean), html = '';
      emojiData.forEach(function (g) {
        var list = g.emojis.filter(function (e) { return words.every(function (w) { return e.name.indexOf(w) >= 0 || e.slug.indexOf(w) >= 0; }); });
        if (list.length) html += (words.length ? '' : '<h5>' + esc(g.name) + '</h5>') + list.map(function (e) { return '<button data-act="emoji" data-v="' + esc(e.emoji) + '" title="' + esc(e.name) + '">' + esc(e.emoji) + '</button>'; }).join('');
      });
      grid.innerHTML = html || '<div class="note">No emoji match.</div>';
      takeEnter();
      return;
    }
    var iconBtn = function (n) { return '<button data-act="icon" data-v="' + esc(n) + '" title="' + esc(n) + '"><img alt="" data-icon="' + esc(n) + '"></button>'; };
    if (!q) {
      if (!lucide) grid.innerHTML = '<div class="note">Loading…</div>';
      loadLucide().then(function (groups) {
        if (!inserting || inserting.tab !== 'icons' || insEl.querySelector('[name=insq]').value.trim()) return;
        grid.innerHTML = groups.map(function (g) { return (g[0] ? '<h5>' + esc(g[0]) + '</h5>' : '') + g[1].map(function (n) { return iconBtn('lucide:' + n); }).join(''); }).join('');
        iconImages(grid); takeEnter();
      }, function () { grid.innerHTML = '<div class="note">Couldn\'t reach Iconify. Check your connection.</div>'; });
      return;
    }
    grid.innerHTML = '<div class="note">Searching…</div>';
    fetch('https://api.iconify.design/search?limit=96&query=' + encodeURIComponent(q)).then(function (r) { return r.json(); }).then(function (d) {
      if (!inserting || inserting.tab !== 'icons' || insEl.querySelector('[name=insq]').value.trim().toLowerCase() !== q) return;
      var names = (d.icons || []).filter(function (n) { return ICON_NAME.test(n); });
      grid.innerHTML = names.map(iconBtn).join('') || '<div class="note">No icons match.</div>';
      iconImages(grid); takeEnter();
    }, function () { grid.innerHTML = '<div class="note">Couldn\'t reach Iconify. Check your connection.</div>'; });
  }
  // Return pressed before results arrived picks the first one once they do.
  var emojiLoad = null;
  function loadEmoji() { return emojiLoad || (emojiLoad = fetch('https://cdn.jsdelivr.net/npm/unicode-emoji-json@0.8.0/data-by-group.json').then(function (r) { if (!r.ok) throw r; return r.json(); }).then(function (d) { emojiData = d; }, function (e) { emojiLoad = null; throw e; })); }
  // Icon pictures come in batches as they scroll into view: one request per set and batch, not one per icon.
  var iconSrc = {}, iconWant = {}, iconTimer = 0;
  function iconImages(grid) {
    if (grid._io) grid._io.disconnect();
    var color = getComputedStyle(host).getPropertyValue('--strong').trim() || '#18181b';
    var io = grid._io = new IntersectionObserver(function (es) {
      es.forEach(function (e) {
        if (!e.isIntersecting) return; io.unobserve(e.target);
        var n = e.target.getAttribute('data-icon'); if (iconSrc[color + n]) { e.target.src = iconSrc[color + n]; return; }
        (iconWant[n] = iconWant[n] || []).push(e.target);
      });
      clearTimeout(iconTimer); iconTimer = setTimeout(function () { iconFetch(color); }, 40);
    }, { root: grid, rootMargin: '120px' });
    Array.prototype.forEach.call(grid.querySelectorAll('img[data-icon]'), function (i) { io.observe(i); });
  }
  function iconFetch(color) {
    var by = {};
    Object.keys(iconWant).forEach(function (n) { if (iconWant[n].fetching) return; var p = n.split(':'); (by[p[0]] = by[p[0]] || []).push(p[1]); iconWant[n].fetching = true; });
    Object.keys(by).forEach(function (pre) {
      for (var i = 0; i < by[pre].length; i += 150) (function (names) {
        fetch('https://api.iconify.design/' + encodeURIComponent(pre) + '.json?icons=' + names.map(encodeURIComponent).join(',')).then(function (r) { if (!r.ok) throw r; return r.json(); }).then(function (d) {
          names.forEach(function (nm) {
            var full = pre + ':' + nm, ic = d.icons && d.icons[nm], fx = {};
            for (var hop = 0, an = nm; !ic && hop < 4 && d.aliases && d.aliases[an]; hop++) { var al = d.aliases[an]; ['hFlip', 'vFlip'].forEach(function (k) { if (al[k]) fx[k] = !fx[k]; }); fx.rotate = ((fx.rotate || 0) + (al.rotate || 0)) % 4; ['width', 'height', 'left', 'top'].forEach(function (k) { if (al[k] != null && fx[k] == null) fx[k] = al[k]; }); an = al.parent; ic = d.icons && d.icons[an]; }
            var imgs = iconWant[full] || []; delete iconWant[full];
            if (!ic || typeof ic.body !== 'string') { imgs.forEach(function (im) { var b = im.closest('button'); if (b) b.hidden = true; }); return; }
            var w = fx.width || ic.width || d.width || 24, h = fx.height || ic.height || d.height || 24, l = fx.left != null ? fx.left : ic.left || 0, tp = fx.top != null ? fx.top : ic.top || 0;
            var hf = !!ic.hFlip !== !!fx.hFlip, vf = !!ic.vFlip !== !!fx.vFlip, rot = ((ic.rotate || 0) + (fx.rotate || 0)) % 4, cx = l + w / 2, cy = tp + h / 2;
            var tf = (rot ? 'rotate(' + rot * 90 + ' ' + cx + ' ' + cy + ') ' : '') + (hf || vf ? 'translate(' + (hf ? 2 * cx : 0) + ' ' + (vf ? 2 * cy : 0) + ') scale(' + (hf ? -1 : 1) + ' ' + (vf ? -1 : 1) + ')' : '');
            var body = ic.body.replace(/currentColor/g, color), svgText = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="' + l + ' ' + tp + ' ' + w + ' ' + h + '" width="20" height="20">' + (tf ? '<g transform="' + tf.trim() + '">' + body + '</g>' : body) + '</svg>';
            iconSrc[color + full] = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svgText);
            imgs.forEach(function (im) { im.src = iconSrc[color + full]; });
          });
        }, function () { names.forEach(function (nm) { var w = iconWant[pre + ':' + nm]; if (w) w.fetching = false; }); });
      })(by[pre].slice(i, i + 150));
    });
  }
  // Lucide, the default set; loaded once.
  var lucide = null;
  function loadLucide() {
    return lucide || (lucide = fetch('https://api.iconify.design/collection?prefix=lucide').then(function (r) { if (!r.ok) throw r; return r.json(); }).then(function (d) {
      var seen = {}, keep = function (l) { return (l || []).filter(function (n) { if (seen[n] || !/^[a-z0-9-]+$/.test(n)) return false; seen[n] = 1; return true; }); };
      var groups = Object.keys(d.categories || {}).map(function (k) { return [k, keep(d.categories[k])]; });
      groups.push(['', keep(d.uncategorized)]);
      return groups.filter(function (g) { return g[1].length; });
    }, function (e) { lucide = null; throw e; }));
  }
  function takeEnter() { if (!inserting || !inserting.enter) return; inserting.enter = false; var b = insEl.querySelector('.grid button'); if (b) b.click(); }
  function putIns(v, icon) {
    var ins = inserting;
    if (ins && ins.swap) { inserting = null; insEl.hidden = true; if (icon && ins.swap.isConnected) swapIcon(ins.swap, v); return; }
    if (ins && ins.add) { inserting = null; insEl.hidden = true; if (icon && ins.add.el.isConnected) structure('insert', ins.add.el, { kind: 'icon', icon: v, where: ins.add.where }, { then: function (n) { if (n && n.nodeType === 1 && n.isConnected) select(n); } }); return; }
    if (!ins || !ins.el.isConnected) { closeIns(false); return; }
    if (!active || active.el !== ins.el) begin(ins.el);
    ins.el.focus({ preventScroll: true });
    var s = getSelection(), r = ins.range && ins.el.contains(ins.range.startContainer) ? ins.range : null;
    if (!r) { r = document.createRange(); r.selectNodeContents(ins.el); r.collapse(false); }
    s.removeAllRanges(); s.addRange(r);
    // At the very end of a link or other formatting, new content goes after it.
    if (r.collapsed && r.startContainer.nodeType === 3 && r.startOffset === r.startContainer.length) {
      var n = r.startContainer, out = null;
      while (n.parentElement && n.parentElement !== ins.el && n === n.parentElement.lastChild) { n = n.parentElement; out = n; }
      if (out) { r.setStartAfter(out); r.collapse(true); s.removeAllRanges(); s.addRange(r); }
    }
    if (icon) {
      var p = v.split(':');
      document.execCommand('insertHTML', false, '<span x-icon="' + v + '" contenteditable="false"><img alt="" style="width:1em;height:1em;vertical-align:-.125em" src="https://api.iconify.design/' + p[0] + '/' + p[1] + '.svg"></span>');
      var made = Array.prototype.filter.call(ins.el.querySelectorAll('[x-icon]'), function (x) { return x.getAttribute('x-icon') === v && x.querySelector('img'); })[0];
      if (made) { var after = document.createRange(); after.setStartAfter(made); after.collapse(true); s.removeAllRanges(); s.addRange(after); }
      if (made) setTimeout(function () { if (made.querySelector('img') && window.Alpine && Alpine.initTree) Alpine.initTree(made); }, 150);
    } else document.execCommand('insertText', false, v);
    // The browser keeps spaces next to new content as non-breaking ones; plain spaces read the same.
    var c = s.rangeCount && s.getRangeAt(0), cn = c && c.startContainer, co = c && c.startOffset;
    [cn && cn.previousSibling, cn, cn && cn.nextSibling].forEach(function (tn) {
      if (!tn || tn.nodeType !== 3 || tn.data.indexOf('\u00a0') < 0) return;
      var d = tn.data.replace(/(\S|^)\u00a0(?=\S|$)/g, '$1 '); if (d === tn.data) return;
      tn.data = d; if (tn === cn) { var k = document.createRange(); k.setStart(cn, co); k.collapse(true); s.removeAllRanges(); s.addRange(k); }
    });
    inserting = null; insEl.hidden = true;
  }
  function closeIns(back) {
    var ins = inserting; inserting = null; if (insEl) insEl.hidden = true;
    if (!ins) return;
    if (ins.add) return;
    if (back && active && active.el === ins.el) { ins.el.focus({ preventScroll: true }); if (ins.el.contains(ins.range.startContainer)) { var s = getSelection(); s.removeAllRanges(); s.addRange(ins.range); } }
    else if (active && active.el === ins.el && document.activeElement !== ins.el) commit();
  }
  function clearFmt() {
    var r = fmtRange(); if (!r) return;
    var hit = Array.prototype.slice.call(active.el.querySelectorAll('*')).filter(function (n) { return /^(B|STRONG|I|EM|U|S|DEL|MARK|CODE|SUP|SUB|SMALL)$/.test(n.tagName) && !n.attributes.length && r.intersectsNode(n); });
    hit.reverse().forEach(unwrap);
    var all = document.createRange(); all.selectNodeContents(active.el); var s = getSelection(); s.removeAllRanges(); s.addRange(all);
  }
  // Links: the label turns into an address field for the selected words.
  function linkForm() {
    // A link's own text is never linked again: its button edits where it goes.
    var own = (active ? active.el : sel) && (active ? active.el : sel).closest('a[href]');
    if (own && own !== document.body) { if (active) { if (dirty()) commit(); else cancel(); } openPanel(own, null, 'settings', '[name=href]'); return; }
    var r = fmtRange(); if (!r) return;
    var w = wrapperOf(r.commonAncestorContainer, FMT.a, active.el);
    linking = { range: r.cloneRange(), a: w, el: active.el, blank: !!w && w.getAttribute('target') === '_blank', touched: !!w };
    chip.innerHTML = '<input type="text" name="linkurl" placeholder="Paste or type a link" spellcheck="false" autocomplete="off" value="' + esc(w ? w.getAttribute('href') || '' : '') + '">' +
      '<button data-act="link-blank" title="Open in a new tab" aria-label="Open in a new tab" aria-pressed="' + linking.blank + '">' + svg('open', 14) + '</button>' +
      btn('link-ok', svg('check', 14), 'Apply (' + RET + ')') + (w ? btn('link-rm', svg('unlink', 14), 'Remove link') : '');
    placeChip();
    var i = chip.querySelector('input'); i.focus(); i.select();
    linkMark(linking.range);
  }
  // The words being linked stay marked while the address is typed.
  var linkStyle = null;
  function linkMark(r) {
    if (!window.Highlight || !window.CSS || !CSS.highlights) return;
    if (!r) { CSS.highlights.delete('preview-edit-link'); return; }
    if (!linkStyle) { linkStyle = document.createElement('style'); linkStyle.setAttribute('data-preview-edit-ui', ''); linkStyle.textContent = '::highlight(preview-edit-link){background-color:Highlight;color:HighlightText}'; document.head.appendChild(linkStyle); }
    CSS.highlights.set('preview-edit-link', new Highlight(r));
  }
  function applyLink(on) {
    var L = linking; if (!L) return;
    linking = null; linkMark(null);
    var url = on ? (chip.querySelector('[name=linkurl]') || {}).value : '';
    url = linkAddress(String(url || '').trim());
    if (on && !L.touched) L.blank = external(url);
    if (on && /^\s*javascript:/i.test(url)) { toast('That link can\'t be used.', true); on = false; url = ''; }
    if (!active || active.el !== L.el) { showChip(sel); return; }
    active.el.focus({ preventScroll: true });
    var s = getSelection(); s.removeAllRanges(); s.addRange(L.range);
    if (L.a) {
      if (on && url) {
        var rel = (L.a.getAttribute('rel') || '').split(/\s+/).filter(Boolean);
        L.a.setAttribute('href', url);
        if (L.blank) { L.a.setAttribute('target', '_blank'); if (rel.indexOf('noopener') < 0) L.a.setAttribute('rel', rel.concat('noopener').join(' ')); }
        else if (L.a.getAttribute('target') === '_blank') { L.a.removeAttribute('target'); rel = rel.filter(function (r) { return r !== 'noopener'; }); if (rel.length) L.a.setAttribute('rel', rel.join(' ')); else L.a.removeAttribute('rel'); }
      }
      else if (!on) { var f = L.a.firstChild, l = L.a.lastChild; unwrap(L.a); if (f) selectNodes(f, l); }
    }
    else if (on && url) wrap(L.range, 'a', L.blank ? { href: url, target: '_blank', rel: 'noopener' } : { href: url });
    showChip(sel);
  }
  // Typed addresses: bare domains and emails get a scheme.
  var LINK_FILE = /\.(html?|php|pdf|md|txt|png|jpe?g|gif|svg|webp|avif|css|js|json|xml|csv|zip|mp[34]|webm)$/i;
  function linkAddress(url) {
    if (!url || /^[\/#?.]/.test(url) || /^[a-z][a-z0-9+.-]*:(?!\d)/i.test(url) || /\s/.test(url)) return url;
    if (/^[^@\/:?#]+@([a-z0-9-]+\.)+[a-z]{2,}$/i.test(url)) return 'mailto:' + url;
    var m = url.match(/^(([a-z0-9-]+\.)+[a-z]{2,}|localhost)(:\d+)?([\/?#].*)?$/i);
    if (!m || (!m[3] && !/^\//.test(m[4] || '') && !/^www\./i.test(url) && LINK_FILE.test(m[1]))) return url;
    return (m[1].toLowerCase() === 'localhost' ? 'http://' : 'https://') + url;
  }
  function external(url) { return /^https?:\/\//i.test(url) && url.indexOf(location.origin) !== 0; }
  function linkBlank(b, on) { var L = linking; if (!L) return; L.blank = on; if (b) b.setAttribute('aria-pressed', String(on)); }
  function cancelLink() { var L = linking; linking = null; linkMark(null); if (L && active && active.el === L.el) { active.el.focus({ preventScroll: true }); var s = getSelection(); s.removeAllRanges(); s.addRange(L.range); } showChip(sel); }

  // Attribute edits: the page already shows them; save, copy to the component's other copies, remember for undo.
  function attrsMatch(n, match) { var a = attrsOf(n), ks = Object.keys(match); return ks.length === Object.keys(a).length && ks.every(function (k) { return a[k] === match[k]; }); }
  function saveAttrs(el, ident, set) {
    var names = Object.keys(set).filter(function (n) { return (ident.match[n] == null ? null : ident.match[n]) !== set[n]; }), changed = {};
    names.forEach(function (n) { changed[n] = set[n]; });
    if (!names.length) return Promise.resolve(true);
    var inst = instanceOf(el), cc = !inst && copyFor(el);
    var revert = function () { var back = {}; names.forEach(function (n) { back[n] = n in ident.match ? ident.match[n] : null; }); setAttrs(el, back); };
    if (cc && names.every(function (n) { return n === 'href' || n === 'src' || n === 'alt'; })) {
      if (names.some(function (n) { return changed[n] == null; })) { revert(); toast('This copy can change the value, not remove it. Edit the component to remove it.', true); return Promise.resolve(false); }
      return names.reduce(function (pr, n) { return pr.then(function (ok) { return ok && copySet(el, cc, n, changed[n], revert); }); }, Promise.resolve(true)).then(function (ok) { if (ok) setAttrs(el, changed); return ok; });
    }
    var body = Object.assign({}, ident, { set: changed });
    if (inst) { body.instance = inst; if (copyScope() === 'component') body.copies = 'every'; }
    return post('/__edit/attr', body).then(function (res) {
      if (res.status === 'written' && res.undo) { setAttrs(el, changed); everyCopy(res, body, el); return true; }
      if (res.status === 'written') {
        setAttrs(el, changed);
        attrApplied(res, body, el);
        rememberAttr(res, body, el);
        return true;
      }
      if (res.status === 'noop') return true;
      revert(); toast(res.reason || 'Not saved.', true); return false;
    }, function (e) { revert(); toast(serverError(e), true); return false; });
  }
  // A change made to the component: shown on every copy, undone from the server's snapshot.
  function everyCopy(res, body, el) {
    hush(res.files); dropComponentCache(res.component);
    var was = body.match || {};
    document.querySelectorAll('[data-component]').forEach(function (n) {
      var i = instanceOf(n); if (n === el || !i || i.name !== body.instance.name || i.nth < 0 || n.tagName.toLowerCase() !== body.tag) return;
      // A copy with its own value for an attribute keeps it.
      var set = {}; for (var k in body.set || {}) if (n.getAttribute(k) === (k in was ? was[k] : null)) set[k] = body.set[k];
      applyTo(n, { set: set, classes: body.classes });
    });
    remember({ kind: 'struct', id: res.undo, label: res.file });
  }
  // The element's identity after the change.
  function attrsAfter(body) {
    var now = Object.assign({}, body.match);
    for (var n in body.set || {}) { if (body.set[n] == null) delete now[n]; else now[n] = body.set[n]; }
    if (body.classes) {
      var cl = (now['class'] || '').split(/\s+/).filter(function (c) { return c && body.classes.remove.indexOf(c) < 0; });
      body.classes.add.forEach(function (c) { if (cl.indexOf(c) < 0) cl.push(c); });
      if (cl.length) now['class'] = cl.join(' '); else delete now['class'];
    }
    return now;
  }
  function rememberAttr(res, body, el) {
    var src = sourceOf(el), sg = sig(src, attrsAfter(body)), same = [];
    document.querySelectorAll(src.tagName).forEach(function (n) { if (n === src || sig(n) === sg) same.push(n); });
    var place = withScope({ nth: same.indexOf(src), count: same.length, near: nearOf(src) }, src, same);
    remember({ kind: 'attr', body: body, snap: res.snap, after: place, component: res.component, label: res.file });
  }
  // Shown on the component's other copies.
  function attrApplied(res, body, except, comp) {
    hush(res.files || [res.file]);
    if (body.instance) { if (!except) document.querySelectorAll('[data-component]').forEach(function (n) { var i = instanceOf(n); if (i && i.name === body.instance.name && i.nth === body.instance.nth && n.tagName.toLowerCase() === body.tag) applyTo(n, body); }); return true; }
    comp = res.component || comp;
    var like = [];
    document.querySelectorAll(body.tag).forEach(function (n) { if (n !== except && attrsMatch(n, body.match)) like.push(n); });
    var hits = placed(like, body, comp, except);
    hits.forEach(function (n) { applyTo(n, body); });
    dropComponentCache(comp);
    return hits[0] || (except || comp ? true : null);
  }

  // Undo (back) or redo the latest change, moving it to the other stack.
  var stepping = false;
  function unstack(k, entry) {
    var list = session(k) || [], j = JSON.stringify(entry);
    for (var i = list.length - 1; i >= 0; i--) if (JSON.stringify(list[i]) === j) { list.splice(i, 1); break; }
    session(k, list);
  }
  function step(back, since) {
    if (stepping) return;
    // Saves under way when the key was pressed finish first; a newer save drops the step.
    if (since && since.saves !== saves) return;
    if (saving > 0) {
      since = since || { at: Date.now(), saves: saves };
      clearTimeout(stepWait);
      if (Date.now() - since.at > 3000) { toast(back ? 'Couldn\'t undo: a save is still in progress.' : 'Couldn\'t redo: a save is still in progress.', true); return; }
      stepWait = setTimeout(function () { step(back, since); }, 50); return;
    }
    var from = back ? 'history' : 'redo', to = back ? 'redo' : 'history', entry = (session(from) || []).pop(), verb = back ? 'undo' : 'redo';
    if (!entry) { toast(back ? 'Nothing to undo.' : 'Nothing to redo.'); return; }
    stepping = true;
    var away = !!entry.page && entry.page !== routeHere();
    var done = function () {
      stepping = false;
      unstack(from, entry);
      var t = session(to) || []; t.push(entry); session(to, t.slice(-100));
      render();
    };
    // Unrestorable changes leave the list.
    var drop = function (why) { stepping = false; unstack(from, entry); if (entry.id) delete domUndo[entry.id]; render(); toast('Couldn\'t ' + verb + ': ' + why, true); };
    var failed = function (why) { stepping = false; toast('Couldn\'t ' + verb + ': ' + why, true); };
    var down = function (e) { busyUntil = 0; stepping = false; toast(serverError(e).replace('Not saved', 'Couldn\'t ' + verb), true); };
    // What changed, when it can't be seen.
    var said = function () { return (back ? 'Undid a change' : 'Redid a change') + (away ? ' on another page (' + entry.page + ').' : entry.label ? ' in ' + entry.label + '.' : '.'); };
    var tell = function (el) {
      if (!away && el && el.isConnected) {
        var r = el.getBoundingClientRect();
        if ((r.width || r.height) && r.bottom > 0 && r.top < innerHeight) return;
        el.scrollIntoView({ block: 'center', behavior: 'smooth' });
      }
      toast(said());
    };
    var reload = function (to) { session('notice', { text: said() }); if (to && to !== routeHere()) location.assign(to); else location.reload(); };
    // A step that breaks after its write.
    var run = function (p, ok) { p.then(function (res) { try { ok(res); } catch (e) { busyUntil = 0; if (stepping) done(); reload(); } }, down); };
    // By snapshot, else the opposite change.
    var exact = function (alt, ok) {
      var again = function () { run(alt(), function (res) { if (res.status !== 'written' && res.status !== 'noop') drop(res.reason || 'not saved.'); else ok(res); }); };
      if (!entry.snap) return again();
      run(post('/__edit/restore', { id: entry.snap, back: back }), function (res) { if (res.status === 'written') ok({ status: 'written', files: res.files }); else again(); });
    };
    if (entry.cloud) {
      cloudSave(document.body, entry.cloud, back ? entry.from : entry.to).then(done, function (e) { failed((e && e.message) || 'the cloud update failed.'); });
      return;
    }
    if (entry.kind === 'theme') {
      // A font added with this change leaves on undo and comes back on redo.
      (!back && entry.font ? post('/__edit/font', { family: entry.font }) : Promise.resolve({ status: 'noop' })).then(function (fr) {
        if (fr.status !== 'written' && fr.status !== 'noop') throw new Error(fr.reason || 'the font wasn\'t added.');
        return setTheme(entry.name, entry.scope, back ? entry.from : entry.to);
      }).then(function (res) {
        if (res.status !== 'written' && res.status !== 'noop') { drop(res.reason || 'not saved.'); return; }
        var then = back && entry.font ? post('/__edit/font', { op: 'remove', family: entry.font }) : Promise.resolve();
        then.then(function () { }, function () { }).then(function () { if (themeOpen()) fillTheme(); done(); });
      }, down);
      return;
    }
    if (entry.kind === 'struct') {
      var du = !away && domUndo[entry.id];
      if (du) { busyUntil = Date.now() + 5000; if (active) commit(); }
      run(post('/__edit/restore', { id: entry.id, back: back }), function (res) {
        busyUntil = 0;
        if (res.status !== 'written') { (res.gone ? drop : failed)(res.reason || 'not saved.'); return; }
        if (du) { var wasUnit = !!(sel && labelled(sel)); hush(res.files); select(null); (back ? du.back : du.fwd)(); if (wasUnit && sel && wrapOf(sel)) select(wrapOf(sel), true); done(); tell(sel); return; }
        done(); reload(entry.go && (back ? entry.go.back : entry.go.fwd));
      });
      return;
    }
    if (entry.kind === 'copy') {
      run(post('/__edit/copy', { op: 'prop', instance: entry.instance, page: entry.page, prop: entry.prop, value: back ? entry.from : entry.to }), function (res) {
        if (res.status !== 'written' && res.status !== 'noop') { drop(res.reason || 'not saved.'); return; }
        hush(res.files); done(); reload();
      });
      return;
    }
    if (entry.kind === 'datatext') {
      var db = entry.body, dreq = { page: db.page, tag: db.tag, data: true, before: back ? db.after : db.before, after: back ? db.before : db.after };
      run(post('/__edit/text', dreq), function (res) {
        if (res.status !== 'written' && res.status !== 'noop') { drop(res.reason || 'not saved.'); return; }
        var dt = panel.querySelector('[name=datatip]'); if (dt && dt.getAttribute('data-was') === dreq.before[0]) { dt.value = dreq.after[0]; dt.setAttribute('data-was', dreq.after[0]); }
        done();
      });
      return;
    }
    var b = entry.body, at = back ? entry.after || b : b, spot = { nth: at.nth, count: at.count, scope: at.scope, snth: at.snth, scount: at.scount };
    if (entry.kind === 'attr') {
      var prev = {};
      for (var n in b.set || {}) prev[n] = n in b.match ? b.match[n] : null;
      var areq = back ? Object.assign({ page: b.page, tag: b.tag, match: attrsAfter(b), before: b.before, near: at.near, instance: b.instance, set: prev, classes: b.classes && { add: b.classes.remove, remove: b.classes.add } }, spot) : b;
      exact(function () { return post('/__edit/attr', areq); }, function (res) {
        var hit = attrApplied(res.status === 'written' ? res : { file: null }, areq, null, entry.component);
        done();
        if (!hit && !away) { reload(); return; }
        if (sel) showChip(sel);
        if (panelEl && panelTab === 'styles') fillStyles(qValue());
        if (panelEl && panelTab === 'settings' && popState && !Object.keys(popState.set).length) { closePop(false); showTab('settings'); }
        tell(hit === true ? null : hit);
      });
      return;
    }
    var req = back ? Object.assign({ page: b.page, tag: b.tag, before: b.after, after: b.before }, spot) : b;
    exact(function () { return post('/__edit/text', req); }, function (res) {
      var hit = applied(res, req, null, entry.component);
      done();
      if (!hit && !away) { reload(); return; }
      tell(hit === true ? null : hit);
    });
  }

  // Live reload: own writes are skipped, others wait for typing.
  var busyUntil = 0, domUndo = {}, stale = null, staleTimer = 0, staleSaid = false;
  function ours(files) { var now = Date.now(); return files.length > 0 && files.every(function (f) { return quiet[f.rel] > now && (!wrote[f.rel] || wrote[f.rel].indexOf(f.hash) >= 0); }); }
  // The Edit module's pages take the reload.
  function moduleOwns(files) {
    var st = null; try { st = window.Alpine && Alpine.store && Alpine.store('edit'); } catch (e) { }
    return !!st && files.some(function (f) { return /\.html?$/i.test(f.rel || ''); });
  }
  function typing() { return dirty() || !!(coding && coding.el.innerText.replace(/\u00a0/g, ' ') !== coding.code) || !!(popState && Object.keys(popState.set).length); }
  function ownWrite(e) {
    var files = (e.detail && e.detail.files) || [], busy = posting > 0 || busyUntil > Date.now();
    if (!busy && ours(files)) { if (!moduleOwns(files)) e.preventDefault(); return; }
    if (!busy && !typing()) return;
    e.preventDefault();
    if (stale !== true) stale = (stale || []).concat(files);
    if (!staleTimer) staleTimer = setInterval(takeStale, 150);
  }
  function takeStale() {
    if (posting > 0 || busyUntil > Date.now()) return;
    if (stale !== true) stale = ours(stale) ? null : true;
    if (stale && typing()) { if (!staleSaid) { staleSaid = true; toast('This page changed in its files. It reloads when you finish typing.', false, null, true); } return; }
    if (stale && !toastEl.hidden && /\berr\b/.test(toastEl.className)) return;
    clearInterval(staleTimer); staleTimer = 0; staleSaid = false;
    if (stale) location.reload();
  }
  function hush(files) { var until = Date.now() + 4000; (files || []).forEach(function (f) { if (f) quiet[f] = until; }); }
  window.addEventListener('manifest:live-reload', ownWrite);
  // Typing still open when the page leaves is saved on the way out.
  function saveLeaving() {
    leaving = true; setTimeout(function () { leaving = false; }, 1000);
    var last = {}; for (var f in wrote) last[f] = wrote[f].slice(-1); session('own', { at: Date.now(), quiet: quiet, wrote: last });
    try { if (active) commit(); if (coding) endCode(true); if (popState) savePop(); } catch (e) { }
  }
  addEventListener('beforeunload', saveLeaving);
  addEventListener('pagehide', saveLeaving);

  // The bar
  var LOGO = '<svg viewBox="40 90 432 334" width="18" height="14" aria-hidden="true"><g fill="none" stroke="#DFAC20" stroke-width="28" stroke-linejoin="round"><path d="M128 115H106Q84 115 84 137V226Q84 242 66 262Q84 282 84 298V387Q84 409 106 409H128"/><path d="M384 115H406Q428 115 428 137V226Q428 242 446 262Q428 282 428 298V387Q428 409 406 409H384"/></g><path fill="#DFAC20" d="M153 157H185L256 300 327 157H359V362H331V222L268 362H244L181 222V362H153Z"/></svg>';
  var DOCS = 'https://manifestx.dev/docs/platform/introduction';
  var DASH = 'https://dash.manifestx.dev';
  var ICON = {
    folderOpen: '<path d="m6 14 1.5-2.9A2 2 0 0 1 9.24 10H20a2 2 0 0 1 1.94 2.5l-1.54 6a2 2 0 0 1-1.95 1.5H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h3.9a2 2 0 0 1 1.69.9l.81 1.2a2 2 0 0 0 1.67.9H18a2 2 0 0 1 2 2v2"/>',
    eye: '<path d="M2.06 12.35a1 1 0 0 1 0-.7 10.75 10.75 0 0 1 19.88 0 1 1 0 0 1 0 .7 10.75 10.75 0 0 1-19.88 0"/><circle cx="12" cy="12" r="3"/>',
    pencil: '<path d="M21.17 6.81a1 1 0 0 0-3.99-3.99L3.84 16.17a2 2 0 0 0-.5.83l-1.32 4.35a.5.5 0 0 0 .62.62l4.35-1.32a2 2 0 0 0 .83-.5z"/><path d="m15 5 4 4"/>',
    pinTop: '<rect width="18" height="18" x="3" y="3" rx="2"/><path d="M7 7h10"/>',
    pinBottom: '<rect width="18" height="18" x="3" y="3" rx="2"/><path d="M7 17h10"/>',
    pinLeft: '<rect width="18" height="18" x="3" y="3" rx="2"/><path d="M7 7v10"/>',
    pinRight: '<rect width="18" height="18" x="3" y="3" rx="2"/><path d="M17 7v10"/>',
    info: '<circle cx="12" cy="12" r="10"/><path d="M12 16v-4"/><path d="M12 8h.01"/>',
    sparkles: '<path d="M11.017 2.814a1 1 0 0 1 1.966 0l1.051 5.558a2 2 0 0 0 1.594 1.594l5.558 1.051a1 1 0 0 1 0 1.966l-5.558 1.051a2 2 0 0 0-1.594 1.594l-1.051 5.558a1 1 0 0 1-1.966 0l-1.051-5.558a2 2 0 0 0-1.594-1.594l-5.558-1.051a1 1 0 0 1 0-1.966l5.558-1.051a2 2 0 0 0 1.594-1.594z"/><path d="M20 2v4"/><path d="M22 4h-4"/><circle cx="4" cy="20" r="2"/>',
    menu: '<path d="M4 5h16"/><path d="M4 12h16"/><path d="M4 19h16"/>',
    dots: '<circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/><circle cx="5" cy="12" r="1"/>',
    undo: '<path d="M9 14 4 9l5-5"/><path d="M4 9h10.5a5.5 5.5 0 0 1 5.5 5.5a5.5 5.5 0 0 1-5.5 5.5H11"/>',
    redo: '<path d="m15 14 5-5-5-5"/><path d="M20 9H9.5A5.5 5.5 0 0 0 4 14.5A5.5 5.5 0 0 0 9.5 20H13"/>',
    up: '<path d="m5 12 7-7 7 7"/><path d="M12 19V5"/>',
    close: '<path d="M18 6 6 18"/><path d="m6 6 12 12"/>',
    lock: '<rect width="18" height="11" x="3" y="11" rx="2" ry="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/>',
    bold: '<path d="M6 12h9a4 4 0 0 1 0 8H7a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1h7a4 4 0 0 1 0 8"/>',
    italic: '<line x1="19" x2="10" y1="4" y2="4"/><line x1="14" x2="5" y1="20" y2="20"/><line x1="15" x2="9" y1="4" y2="20"/>',
    link: '<path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/>',
    plus: '<path d="M5 12h14"/><path d="M12 5v14"/>',
    penLine: '<path d="M13 21h8"/><path d="M21.174 6.812a1 1 0 0 0-3.986-3.987L3.842 16.174a2 2 0 0 0-.5.83l-1.321 4.352a.5.5 0 0 0 .623.622l4.353-1.32a2 2 0 0 0 .83-.497z"/>',
    smile: '<path d="M22 11v1a10 10 0 1 1-9-10"/><path d="M8 14s1.5 2 4 2 4-2 4-2"/><line x1="9" x2="9.01" y1="9" y2="9"/><line x1="15" x2="15.01" y1="9" y2="9"/><path d="M16 5h6"/><path d="M19 2v6"/>',
    shapes: '<path d="M8.3 10a.7.7 0 0 1-.626-1.079L11.4 3a.7.7 0 0 1 1.198-.043L16.3 8.9a.7.7 0 0 1-.572 1.1Z"/><rect x="3" y="14" width="7" height="7" rx="1"/><circle cx="17.5" cy="17.5" r="3.5"/>',
    home: '<path d="M15 21v-8a1 1 0 0 0-1-1h-4a1 1 0 0 0-1 1v8"/><path d="M3 10a2 2 0 0 1 .709-1.528l7-5.999a2 2 0 0 1 2.582 0l7 5.999A2 2 0 0 1 21 10v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>',
    copy: '<rect width="14" height="14" x="8" y="8" rx="2" ry="2"/><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"/>',
    trash: '<path d="M3 6h18"/><path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6"/><path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2"/>',
    pattern: '<path d="M4 7V4h16v3"/><path d="M9 20h6"/><path d="M12 4v16"/>',
    page: '<path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"/><path d="M14 2v4a2 2 0 0 0 2 2h4"/>',
    layers: '<path d="M13 13.74a2 2 0 0 1-2 0L2.5 8.87a1 1 0 0 1 0-1.74L11 2.26a2 2 0 0 1 2 0l8.5 4.87a1 1 0 0 1 0 1.74z"/><path d="m20 14.285 1.5.845a1 1 0 0 1 0 1.74L13 21.74a2 2 0 0 1-2 0l-8.5-4.87a1 1 0 0 1 0-1.74l1.5-.845"/>',
    sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2"/><path d="M12 20v2"/><path d="m4.93 4.93 1.41 1.41"/><path d="m17.66 17.66 1.41 1.41"/><path d="M2 12h2"/><path d="M20 12h2"/><path d="m6.34 17.66-1.41 1.41"/><path d="m19.07 4.93-1.41 1.41"/>',
    moon: '<path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z"/>',
    sunMoon: '<path d="M12 8a2.83 2.83 0 0 0 4 4 4 4 0 1 1-4-4"/><path d="M12 2v2"/><path d="M12 20v2"/><path d="m4.9 4.9 1.4 1.4"/><path d="m17.7 17.7 1.4 1.4"/><path d="M2 12h2"/><path d="M20 12h2"/><path d="m6.3 17.7-1.4 1.4"/><path d="m19.1 4.9-1.4 1.4"/>',
    eyeOff: '<path d="M10.733 5.076a10.744 10.744 0 0 1 11.205 6.575 1 1 0 0 1 0 .696 10.747 10.747 0 0 1-1.444 2.49"/><path d="M14.084 14.158a3 3 0 0 1-4.242-4.242"/><path d="M17.479 17.499a10.75 10.75 0 0 1-15.417-5.151 1 1 0 0 1 0-.696 10.75 10.75 0 0 1 4.446-5.143"/><path d="m2 2 20 20"/>',
    shut: '<rect width="18" height="18" x="3" y="3" rx="2"/><path d="M9 3v18"/><path d="m16 15-3-3 3-3"/>',
    check: '<path d="M20 6 9 17l-5-5"/>',
    unlink: '<path d="m18.84 12.25 1.72-1.71h-.02a5.004 5.004 0 0 0-.12-7.07 5.006 5.006 0 0 0-6.95 0l-1.72 1.71"/><path d="m5.17 11.75-1.71 1.71a5.004 5.004 0 0 0 .12 7.07 5.006 5.006 0 0 0 6.95 0l1.71-1.71"/><line x1="8" x2="8" y1="2" y2="5"/><line x1="2" x2="5" y1="8" y2="8"/><line x1="16" x2="16" y1="19" y2="22"/><line x1="19" x2="22" y1="16" y2="16"/>',
    open: '<path d="M15 3h6v6"/><path d="M10 14 21 3"/><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/>',
    brush: '<path fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="m14.622 17.897l-10.68-2.913M18.376 2.622a1 1 0 1 1 3.002 3.002L17.36 9.643a.5.5 0 0 0 0 .707l.944.944a2.41 2.41 0 0 1 0 3.408l-.944.944a.5.5 0 0 1-.707 0L8.354 7.348a.5.5 0 0 1 0-.707l.944-.944a2.41 2.41 0 0 1 3.408 0l.944.944a.5.5 0 0 0 .707 0zM9 8c-1.804 2.71-3.97 3.46-6.583 3.948a.507.507 0 0 0-.302.819l7.32 8.883a1 1 0 0 0 1.185.204C12.735 20.405 16 16.792 16 15"/>',
    gear: '<g fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2"><path d="M14 17H5M19 7h-9"/><circle cx="17" cy="17" r="3"/><circle cx="7" cy="7" r="3"/></g>',
    type: '<path fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M12 4v16M4 7V5a1 1 0 0 1 1-1h14a1 1 0 0 1 1 1v2M9 20h6"/>',
    chev: '<path fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="m6 9l6 6l6-6"/>',
    underline: '<path fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M6 4v6a6 6 0 0 0 12 0V4M4 20h16"/>',
    strike: '<path fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M16 4H9a3 3 0 0 0-2.83 4M14 12a4 4 0 0 1 0 8H6m-2-8h16"/>',
    mark: '<g fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2"><path d="m9 11l-6 6v3h9l3-3"/><path d="m22 12l-4.6 4.6a2 2 0 0 1-2.8 0l-5.2-5.2a2 2 0 0 1 0-2.8L14 4"/></g>',
    code: '<path fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="m16 18l6-6l-6-6M8 6l-6 6l6 6"/>',
    sup: '<path fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="m4 19l8-8m0 8l-8-8m16 1h-4c0-1.5.442-2 1.5-2.5S20 8.334 20 7.002c0-.472-.17-.93-.484-1.29a2.105 2.105 0 0 0-2.617-.436c-.42.239-.738.614-.899 1.06"/>',
    sub: '<path fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="m4 5l8 8m0-8l-8 8m16 6h-4c0-1.5.44-2 1.5-2.5S20 15.33 20 14c0-.47-.17-.93-.48-1.29a2.11 2.11 0 0 0-2.62-.44c-.42.24-.74.62-.9 1.07"/>',
    clear: '<path fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M4 7V4h16v3M5 20h6m2-16L8 20m7-5l5 5m0-5l-5 5"/>',
    before: '<path fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M5 3h14m-1 10l-6-6l-6 6m6-6v14"/>',
    after: '<path fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M12 17V3m-6 8l6 6l6-6m1 10H5"/>',
    inside: '<g fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2"><rect width="18" height="18" x="3" y="3" rx="2"/><circle cx="12" cy="12" r="1"/></g>',
    replace: '<g fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2"><path d="M14 4a1 1 0 0 1 1-1m0 7a1 1 0 0 1-1-1m7-5a1 1 0 0 0-1-1m1 6a1 1 0 0 1-1 1M3 7l3 3l3-3"/><path d="M6 10V5a2 2 0 0 1 2-2h2"/><rect width="7" height="7" x="3" y="14" rx="1"/></g>',
    puzzle: '<path fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M15.39 4.39a1 1 0 0 0 1.68-.474a2.5 2.5 0 1 1 3.014 3.015a1 1 0 0 0-.474 1.68l1.683 1.682a2.414 2.414 0 0 1 0 3.414L19.61 15.39a1 1 0 0 1-1.68-.474a2.5 2.5 0 1 0-3.014 3.015a1 1 0 0 1 .474 1.68l-1.683 1.682a2.414 2.414 0 0 1-3.414 0L8.61 19.61a1 1 0 0 0-1.68.474a2.5 2.5 0 1 1-3.014-3.015a1 1 0 0 0 .474-1.68l-1.683-1.682a2.414 2.414 0 0 1 0-3.414L4.39 8.61a1 1 0 0 1 1.68.474a2.5 2.5 0 1 0 3.014-3.015a1 1 0 0 1-.474-1.68l1.683-1.682a2.414 2.414 0 0 1 3.414 0z"/>',
    search: '<g fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2"><path d="m21 21l-4.34-4.34"/><circle cx="11" cy="11" r="8"/></g>'
  };
  function svg(name, size) { return '<svg viewBox="0 0 24 24" width="' + (size || 16) + '" height="' + (size || 16) + '" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + ICON[name] + '</svg>'; }
  var STYLE = '.ui{font:13px/1.35 system-ui,-apple-system,"Segoe UI",sans-serif;color:var(--strong);text-align:start;letter-spacing:normal;text-transform:none}' +
    '.wrap{position:fixed;z-index:5;left:50%;bottom:16px;transform:translateX(-50%)}' +
    ':host([data-pin=top]) .wrap{bottom:auto;top:16px}:host([data-pin=left]) .wrap,:host([data-pin=right]) .wrap{left:16px;bottom:auto;top:50%;transform:translateY(-50%)}:host([data-pin=right]) .wrap{left:auto;right:16px}' +
    ':host([data-pin=left]) .bar,:host([data-pin=right]) .bar{flex-direction:column}:host([data-pin=left]) .bar .sep,:host([data-pin=right]) .bar .sep{width:18px;height:1px;margin:3px 0}' +
    ':host([data-pin=top]) .layers,:host([data-pin=top]) .toast{bottom:auto;top:calc(100% + 8px)}' +
    ':host([data-pin=left]) .layers,:host([data-pin=left]) .toast,:host([data-pin=right]) .layers,:host([data-pin=right]) .toast{bottom:auto;top:50%;left:calc(100% + 8px);transform:translateY(-50%)}:host([data-pin=right]) .layers,:host([data-pin=right]) .toast{left:auto;right:calc(100% + 8px)}' +
    '.pname{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.plan{flex:none;padding:1px 6px;border-radius:999px;font-size:11px;font-weight:600;background:var(--on);color:var(--strong)}' +
    '.lproj a.row.up{align-items:flex-start;padding:8px}.upt{display:flex;min-width:0}.upt>span{display:flex;flex-direction:column;gap:2px}.upt strong{font-weight:600;color:var(--strong)}.upt small{font-size:12px;line-height:1.4;color:var(--mute)}' +
    '.url{display:inline-flex;align-items:center;gap:6px;min-width:0;max-width:60%;color:var(--mute);font-size:12px}.url span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.url svg{flex:none}.lproj .row .seg button{width:26px;height:24px;padding:0}.lproj .row .seg.txt button{width:auto;padding:0 8px;font-size:12px}.lproj .row .seg button[aria-pressed=true]{background:var(--sel);color:var(--strong);box-shadow:0 1px 2px rgba(0,0,0,.15)}' +
    '.badge{all:unset;position:fixed;right:2vw;bottom:2vw;display:inline-flex;align-items:center;gap:.45em;padding:8px;border-radius:8px;font:500 13px/1 Manrope,ui-sans-serif,system-ui,-apple-system,sans-serif;color:#0a0a0a;background:#fafafa;border:1px solid #e5e5e5;box-shadow:0 10px 15px -3px rgb(0 0 0/.1),0 4px 6px -4px rgb(0 0 0/.1);cursor:pointer;transition:background-color .1s ease-in-out}.badge:hover{background:#f5f5f5}.badge .w{font-weight:400;color:#737373}.badge .m{height:1.108em;width:4.374em;flex:none}' +
    '.badge[data-theme=dark]{color:#fafafa;background:#171717;border-color:#404040}.badge[data-theme=dark]:hover{background:#262626}.badge[data-theme=dark] .w{color:#a3a3a3}' +
    ':host{--field:rgba(255,255,255,.7);--inv:#fff;--bg:rgba(255,255,255,.92);--line:rgba(0,0,0,.1);--fg:#52525b;--strong:#18181b;--on:rgba(0,0,0,.08);--hover:rgba(0,0,0,.05);--mute:#71717a;--err:#b42318;--sel:#fff;--shadow:0 8px 28px rgba(0,0,0,.12),0 1px 3px rgba(0,0,0,.08)}' +
    ':host([data-scheme=dark]){--field:rgba(0,0,0,.25);--inv:#18181b;--bg:rgba(30,30,33,.92);--line:rgba(255,255,255,.12);--fg:#a1a1aa;--strong:#fafafa;--on:rgba(255,255,255,.14);--hover:rgba(255,255,255,.07);--mute:#8b8b94;--err:#f97066;--sel:#3f3f46;--shadow:0 8px 28px rgba(0,0,0,.5),0 1px 3px rgba(0,0,0,.4)}' +
    '*{box-sizing:border-box}' +
    '.fmenu,.ins,.panel{z-index:4}.ins{z-index:5}.ring{position:fixed;box-sizing:border-box;pointer-events:none;border:2px solid rgb(var(--preview-edit-line, 82 82 91))}.gframe{position:fixed;box-sizing:border-box;pointer-events:none;border:2px solid rgb(var(--preview-edit-line, 82 82 91))}.mbox{position:fixed;box-sizing:border-box;pointer-events:none;border:1px solid rgb(var(--preview-edit-line, 82 82 91));background:rgb(var(--preview-edit-line, 82 82 91) / .08)}.ring.hv{border-width:1px;border-color:rgb(var(--preview-edit-line, 82 82 91) / .55)}' +
    '.ltabs{display:flex;gap:2px;padding:2px;border-radius:8px;background:var(--hover)}.ltabs button{width:30px!important;height:24px!important;padding:0;border-radius:6px;color:var(--mute)}.ltabs button[aria-selected=true]{color:var(--strong);background:var(--inv);box-shadow:0 1px 2px rgba(0,0,0,.15)}' +
    '.lpages{flex:1;overflow:auto;padding:4px}.lpages[hidden]{display:none}.prow{display:flex;align-items:center;gap:6px;min-height:28px;padding:0 2px 0 8px;border-radius:6px;color:var(--strong);cursor:default}.prow:hover{background:var(--hover)}.prow.here{background:var(--on)}.prow.pat{color:var(--mute)}' +
    '.prow .li{flex:none;color:var(--mute)}.prow .nm{flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.prow .pa{margin:0 6px;font-size:12px;color:var(--mute)}.prow button{flex:none;width:24px;height:24px;border-radius:5px;color:var(--mute);opacity:0}.prow:hover button,.prow button.on{opacity:1}.prow .flag{flex:none;color:var(--mute);display:flex}' +
    '.pform{display:flex;flex-direction:column;gap:6px;padding:8px;margin:2px 0 6px;border-radius:8px;background:var(--hover)}.pform label{font-size:12px;color:var(--mute)}.pform input[type=text]{all:unset;box-sizing:border-box;height:28px;padding:0 8px;border-radius:6px;background:var(--field);border:1px solid var(--line);color:var(--strong);font:13px system-ui,-apple-system,sans-serif}.pform .row{display:flex;gap:6px;align-items:center;justify-content:flex-end}.pform .check{display:flex;gap:6px;align-items:center;white-space:nowrap}.pform .row button{width:auto;height:26px;padding:0 10px;border-radius:6px;background:var(--bg);border:1px solid var(--line)}.pform .row button.go{background:var(--strong);color:var(--inv);border-color:transparent}.pform .row button.bad{background:#dc2626;color:#fff;border-color:transparent}' +
    '.ins{position:fixed;width:360px;height:360px;display:flex;flex-direction:column;overflow:hidden;border-radius:12px;background:var(--bg);border:1px solid var(--line);box-shadow:var(--shadow);-webkit-backdrop-filter:blur(16px);backdrop-filter:blur(16px);color:var(--fg)}.ins[hidden]{display:none}' +
    '.ins .cbx{flex-wrap:nowrap;padding:4px 4px 4px 8px;color:var(--mute)}.ins .cbx input{all:unset;flex:1;min-width:0;height:22px;padding:0 4px;color:var(--strong);font:13px system-ui,-apple-system,sans-serif}' +
    '.ins .grid{flex:1;min-height:0;overflow:auto;padding:6px 8px;display:grid;grid-template-columns:repeat(auto-fill,minmax(34px,1fr));align-content:start;gap:2px}.ins .grid h5{all:unset;grid-column:1/-1;padding:6px 4px 2px;font-size:11px;font-weight:600;color:var(--mute)}' +
    '.ins .grid button{width:auto;height:34px;border-radius:6px;font-size:20px;line-height:1}.ins .grid img{width:20px;height:20px}.ins .note{grid-column:1/-1;padding:10px 4px;color:var(--mute);font-size:12px}' +
    '.tip{position:fixed;inset:auto;margin:0;border:0;overflow:visible;left:0;top:0;z-index:5;max-width:220px;width:max-content;padding:2px 8px;border-radius:6px;font:12px/1.45 system-ui,-apple-system,"Segoe UI",sans-serif;color:var(--inv);background:var(--strong);box-shadow:0 1px 3px rgba(0,0,0,.15);pointer-events:none;opacity:0;scale:.95;transition:opacity .15s ease-out,scale .15s ease-out}.tip[hidden]{display:none}.tip.on{opacity:1;scale:1}' +
    '.lhead{flex:none;display:flex;align-items:center;gap:2px;padding:6px;border-bottom:1px solid var(--line)}.lhead .grow{flex:1}.lhead button{width:26px;height:26px;border-radius:6px}.lhead button[disabled]{opacity:.35;pointer-events:none}' +
    '.ltree{position:relative;flex:1;overflow:auto;padding:4px;outline:none}' +
    '.lrow{display:flex;align-items:center;gap:2px;height:26px;padding-right:2px;border-radius:6px;color:var(--strong);white-space:nowrap;cursor:default;outline:none;-webkit-user-select:none;user-select:none}' +
    '.lrow:hover{background:var(--hover)}.lrow[aria-selected=true]{background:var(--on)}.lrow:focus-visible{box-shadow:inset 0 0 0 2px var(--mute)}' +
    '.lrow .tw{flex:none;display:inline-flex;align-items:center;justify-content:center;width:16px;height:16px;color:var(--mute)}.lrow .tw svg{transition:transform .1s}.lrow[aria-expanded=false] .tw svg{transform:rotate(-90deg)}' +
    '.lrow .li{flex:none;margin:0 6px 0 1px;color:var(--mute)}.lrow .nm{flex:1;min-width:0;display:flex}.lrow .nm>span{overflow:hidden;text-overflow:ellipsis}.lrow .nm>:first-child{flex:none;max-width:100%}.lrow .lh{flex:0 1 auto;min-width:0;margin:0 6px;color:var(--mute)}' +
    '.lrow button{flex:none;width:24px;height:24px;border-radius:5px;opacity:0;color:var(--mute)}.lrow:hover button,.lrow button.on{opacity:1}' +
    '.lrow.data .nm,.lrow.off .nm,.lrow.off .li{opacity:.5}.lrow.lifted{opacity:.4}.lrow.into{box-shadow:inset 0 0 0 2px var(--strong)}' +
    ':host([data-ldrag]) *{cursor:grabbing!important}.ldrop{position:absolute;height:2px;border-radius:1px;background:var(--strong);pointer-events:none}.ldrop[hidden]{display:none}.lmore{padding:6px 8px;color:var(--mute);font-size:12px}' +
    '.bar{display:flex;align-items:center;gap:2px;padding:4px;border-radius:999px;background:var(--bg);border:1px solid var(--line);box-shadow:var(--shadow);-webkit-backdrop-filter:blur(16px);backdrop-filter:blur(16px)}' +
    'button{all:unset;box-sizing:border-box;display:inline-flex;align-items:center;justify-content:center;width:32px;height:32px;border-radius:999px;color:var(--fg);cursor:pointer}' +
    'button:hover{background:var(--hover);color:var(--strong)}button[aria-pressed=true]{background:var(--on);color:var(--strong)}button:focus-visible{outline:2px solid var(--mute);outline-offset:1px}' +
    '.sep{width:1px;height:18px;background:var(--line);margin:0 3px}' +
    '.layers{position:absolute;bottom:calc(100% + 8px);left:50%;transform:translateX(-50%);width:300px;height:min(70vh,640px);display:flex;flex-direction:column;border-radius:12px;background:var(--bg);border:1px solid var(--line);box-shadow:var(--shadow);-webkit-backdrop-filter:blur(12px);backdrop-filter:blur(12px);color:var(--fg);overflow:hidden}.layers[hidden]{display:none}' +
    '.layers[data-tab=project]{width:360px;height:auto;max-height:min(70vh,600px)}.layers[data-tab=theme]{width:min(540px,calc(100vw - 32px));height:min(80vh,760px)}' +
    ':host([data-pin=left]) .layers,:host([data-pin=right]) .layers{height:calc(100vh - 32px)}:host([data-pin=left]) .layers[data-tab=project],:host([data-pin=right]) .layers[data-tab=project]{height:auto;max-height:calc(100vh - 32px)}' +
    '.lproj{flex:1;min-height:0;overflow:auto;padding:6px}.lproj[hidden],.ltree[hidden],.ltheme[hidden]{display:none}.ltheme{flex:1;min-height:0;display:flex;flex-direction:column;font:13px/1.35 system-ui,-apple-system,"Segoe UI",sans-serif}.ltheme .tfile{display:flex;justify-content:flex-end;padding:10px 0 0}.ltheme .tfile button{gap:5px;height:26px;border-radius:6px;white-space:nowrap}' +
    '.lproj h4{all:unset;display:block;padding:8px 8px 4px;font-size:11px;font-weight:600;letter-spacing:.02em;text-transform:uppercase;color:var(--mute)}' +
    '.row{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:6px 8px;border-radius:8px;color:var(--strong);min-height:32px}' +
    '.lproj button.row{width:100%;height:auto}.lproj a.row{all:unset;display:flex;align-items:center;justify-content:space-between;gap:12px;padding:6px 8px;border-radius:8px;color:var(--strong);min-height:32px;box-sizing:border-box;cursor:pointer}.lproj a.row svg{color:var(--mute)}.lproj a.row:hover{background:var(--hover)}.lproj a.row:focus-visible{outline:2px solid var(--mute)}' +
    '.seg{display:flex;gap:2px;padding:2px;border-radius:8px;background:var(--hover)}.seg button{width:auto;height:24px;padding:0 8px;border-radius:6px;font-size:12px}' +
    '.empty{padding:6px 8px;color:var(--mute)}' +
    '.head{display:flex;align-items:center;gap:8px;padding:6px 8px 8px 14px;margin:0 -6px 2px;border-bottom:1px solid var(--line)}.head strong{font-weight:600;color:var(--strong)}.head .grow{flex:1}.head button{width:26px;height:26px;border-radius:6px}.head button[disabled]{opacity:.35;cursor:default;background:none;color:var(--fg)}' +
    '.foot{margin:8px -6px 0;padding:6px 6px 0;border-top:1px solid var(--line)}.lproj .foot>h4.ed{padding:10px 8px 8px}.lproj>.head{border-bottom:0;margin:0 -6px;padding:7px 8px 7px 14px;min-height:32px;box-sizing:border-box}.lproj>.head+div{margin-top:4px}.lproj>.head img{flex:none;width:16px;height:16px;border-radius:4px;object-fit:contain}.lproj h4.ed{padding:6px 8px 2px}' +
    '.it kbd{border:0;padding:0;color:var(--mute);font:12px system-ui,-apple-system,sans-serif}' +
    '.help{padding:0;margin:auto;border:1px solid var(--line);border-radius:14px;background:var(--bg);color:var(--fg);box-shadow:var(--shadow);-webkit-backdrop-filter:blur(16px);backdrop-filter:blur(16px);width:min(540px,calc(100vw - 32px));max-height:min(85vh,760px);font:inherit;overflow:hidden}' +
    '.help[open]{display:flex;flex-direction:column}.help::backdrop{background:rgba(0,0,0,.3)}.help:focus{outline:none}' +
    '.sw.font{display:grid;place-items:center;box-shadow:none;border:0;padding:0;color:inherit;font-size:13px;cursor:pointer;background:var(--field)}.sw.font:hover{background:var(--hover)}' +
    '.theme .dlg{position:relative}.fpick{position:absolute;left:16px;right:16px;z-index:3;display:flex;flex-direction:column;max-height:380px;border:1px solid var(--line);border-radius:12px;background:var(--inv);box-shadow:var(--shadow);overflow:hidden}' +
    '.fpick .cbx{flex-wrap:nowrap;padding:4px 8px;color:var(--mute)}.fpick .cbx input{flex:1;min-width:0;height:auto;padding:0;border:0;border-radius:0;background:none;box-shadow:none;outline:none;font:inherit;color:inherit}.flist{flex:1;min-height:0;overflow:auto;padding:4px 8px}.flist h5{margin:8px 8px 4px;font:600 11px/1.2 system-ui,sans-serif;color:var(--mute)}' +
    '.fit{display:flex;align-items:baseline;justify-content:space-between;gap:12px;width:100%;padding:7px 8px;border:0;border-radius:8px;background:none;color:var(--strong);font-size:15px;text-align:start;cursor:pointer}.fit:hover,.fit:focus-visible{background:var(--hover);outline:none}' +
    '.fpick .sh{display:flex;flex-direction:column;gap:6px;padding:6px 8px;border-bottom:1px solid var(--line)}.fpick .fcats{align-self:stretch}.fpick .fcats button{flex:1;padding:0 4px;font-size:11.5px}.flist hr{margin:6px 8px;border:0;border-top:1px solid var(--line)}.flist h5 .n{font-weight:400}.fit small{flex:none;font:12px system-ui,sans-serif;color:var(--mute)}.fit:disabled{opacity:.6;cursor:progress}' +
    '.theme[open]{position:fixed;inset:0;height:fit-content;z-index:1}.help.theme{font:13px/1.35 system-ui,-apple-system,"Segoe UI",sans-serif}' +
    '.dlg{display:flex;flex-direction:column;flex:1;min-height:0}.dlg .head{flex:none;padding:14px 16px 12px 22px;margin:0}.dlg .head strong{font-size:14px}' +
    '.dlg .body{flex:1;min-height:0;overflow:auto;padding:6px 22px 22px;line-height:1.5}' +
    '.dlg h4{all:unset;display:block;margin:22px 0 10px;font-size:11px;font-weight:600;letter-spacing:.02em;text-transform:uppercase;color:var(--mute)}.dlg h4:first-child{margin-top:12px}' +
    '.dlg p{margin:12px 0 0;color:var(--strong)}.dlg ul{margin:0;padding:0;padding-inline-start:18px}.dlg li{margin:0 0 6px;color:var(--strong)}.dlg li:last-child{margin-bottom:0}.dlg li::marker{color:var(--mute)}.dlg strong{font-weight:600}' +
    '.keys{margin:0 -8px}.keys .row{min-height:28px;padding:3px 8px}.keys .row>span:last-child{display:flex;gap:12px}.keys kbd,.lproj kbd{border:0;padding:0;color:var(--mute);font:12px system-ui,-apple-system,sans-serif}' +
    '.links{display:flex;flex-wrap:wrap;gap:8px;margin-top:20px}.links a,.links button{all:unset;display:inline-flex;align-items:center;gap:6px;height:28px;padding:0 10px;border-radius:7px;background:var(--hover);color:var(--strong);font-size:12px;cursor:pointer}.links a:hover,.links button:hover{background:var(--on)}.links a.ol{background:none;box-shadow:inset 0 0 0 1px var(--line)}.links a.ol:hover{background:var(--hover)}.help hr{margin:14px 0;border:0;border-top:1px solid var(--line)}.links a:focus-visible,.links button:focus-visible{outline:2px solid var(--mute)}' +
    'kbd{font:11px/1 ui-monospace,SFMono-Regular,Menlo,monospace;padding:3px 5px;border-radius:5px;border:1px solid var(--line);color:var(--fg);white-space:nowrap}' +
    '.note{padding:6px 8px 4px;font-size:12px;color:var(--mute)}.dlg .note{margin:0;padding:18px 0 0}.fb .body{display:flex;flex-direction:column;gap:10px;padding:18px 22px}.fb textarea,.fb input{all:unset;box-sizing:border-box;width:100%;padding:8px 10px;border-radius:8px;border:1px solid var(--line);background:var(--field);color:var(--strong);font:inherit;line-height:1.45;cursor:text}.fb textarea:focus,.fb input:focus{outline:2px solid var(--mute);outline-offset:-1px}.fb textarea{min-height:120px;white-space:pre-wrap}.fb .fine{margin:0;font-size:12px;color:var(--fg)}.fb .acts{flex:none;display:flex;justify-content:flex-end;gap:6px;padding:0 22px 22px}.fb .acts .ghost{background:var(--hover);color:var(--strong)}.fb .fberr{color:var(--err)}.toast button{white-space:nowrap}.note code{font:11px ui-monospace,Menlo,monospace}' +
    '.toast{position:absolute;z-index:4;bottom:calc(100% + 8px);left:50%;transform:translateX(-50%);display:flex;align-items:center;gap:10px;width:max-content;max-width:min(90vw,460px);padding:6px 6px 6px 12px;border-radius:10px;background:var(--bg);border:1px solid var(--line);box-shadow:var(--shadow);color:var(--strong);transition:opacity .2s}' +
    '.toast:not(.act){padding:8px 12px;pointer-events:none}.toast button{width:auto;height:26px;padding:0 10px;border-radius:7px;background:var(--hover);color:var(--strong);font-size:12px}.toast button:hover{background:var(--on)}' +
    '.toast.err{color:var(--err)}.toast[hidden]{display:none}' +
    '.saved{position:absolute;inset-inline-start:calc(100% + 8px);top:50%;transform:translateY(-50%);padding:4px 10px;border-radius:999px;background:var(--bg);border:1px solid var(--line);box-shadow:var(--shadow);font-size:12px;color:var(--fg);white-space:nowrap;pointer-events:none}.saved:empty{visibility:hidden}' +
    ':host([data-pin=left]) .saved,:host([data-pin=right]) .saved{inset-inline-start:auto;left:50%;top:calc(100% + 8px);transform:translateX(-50%)}' +
    '.chip{position:fixed;display:flex;align-items:center;gap:1px;height:28px;padding:0 2px;border-radius:8px;background:var(--bg);border:1px solid var(--line);box-shadow:var(--shadow);-webkit-backdrop-filter:blur(16px);backdrop-filter:blur(16px);font-size:12px;white-space:nowrap}' +
    '.chip[hidden],.panel[hidden],.fmenu[hidden]{display:none}.sfor{padding:8px 10px 0}.sfor .seg{display:inline-flex}.fmenu .mhint{margin-inline-start:auto;font-size:11px;color:var(--mute)}.fmenu .mhint+svg{margin-inline-start:-4px}.fmenu .msep{border-top:1px solid var(--line);margin:4px 0 2px;padding:6px 8px 2px;font-size:11px;color:var(--mute)}.fmenu .msep:empty{padding:0}.set hr.gap{border:0;border-top:1px solid var(--line);margin:4px 0}.chip .ename{display:flex;align-items:center;gap:3px;padding:0 6px;font-size:12px;color:var(--mute);white-space:nowrap;cursor:grab}.chip .ename.fixed{cursor:default}.chip button.lbl{width:auto;gap:3px;padding:0 5px 0 6px;font-weight:600;color:var(--strong)}.chip button.lbl svg:last-child{color:var(--mute)}' +
    '.fmenu{position:fixed;width:210px;padding:4px;border-radius:10px;background:var(--bg);border:1px solid var(--line);box-shadow:var(--shadow);-webkit-backdrop-filter:blur(16px);backdrop-filter:blur(16px)}.fmenu hr{border:0;border-top:1px solid var(--line);margin:4px -4px}.ico{display:inline-flex;align-items:center;gap:8px}.ico svg{color:var(--mute)}' +
    '.chip .lbl{display:inline-flex;align-items:center;gap:4px;padding:0 6px;font-weight:600;color:var(--strong)}' +
    '.chip button{width:24px;height:24px;border-radius:5px;color:var(--fg)}.chip .sep{height:16px;margin:0 2px}.chip input{width:220px;height:24px;margin:0 2px 0 4px;padding:0 6px;border:0;border-radius:5px;background:var(--field);color:var(--strong);font:12px system-ui,-apple-system,sans-serif;outline:none}' +
    '.panel{position:fixed;display:flex;flex-direction:column;width:360px;max-width:calc(100vw - 16px);border-radius:12px;background:var(--bg);border:1px solid var(--line);box-shadow:var(--shadow);-webkit-backdrop-filter:blur(16px);backdrop-filter:blur(16px);color:var(--fg)}' +
    '.ptop{flex:none;display:flex;padding:6px;border-bottom:1px solid var(--line)}.ptop .tabs{flex:1;min-width:0}.tabs.even button{flex:0 1 auto;width:auto;min-width:0}.tabs.even button:first-child{flex:1 1 0;min-width:72px}.tabs button.nm{gap:5px;padding:0 6px;font-size:12px;font-weight:600}.tabs button.nm span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}' +
    '.tabs{display:flex;gap:2px;padding:2px;border-radius:8px;background:var(--hover)}.tabs button{width:30px;height:24px;padding:0;border-radius:6px}' +
    '.tabs button[aria-selected=true]{background:var(--inv);color:var(--strong);box-shadow:0 1px 2px rgba(0,0,0,.15)}' +
    '.pbody{flex:1;min-height:0;overflow:auto;padding:4px}.pbody>hr{border:0;border-top:1px solid var(--line);margin:4px -4px}' +
    '.locked{display:flex;flex-direction:column;align-items:flex-start;gap:10px;padding:14px 10px;color:var(--strong)}.locked small{color:var(--mute);font-size:12px}' +
    '.it{display:flex;width:100%;height:30px;justify-content:space-between;gap:12px;padding:0 10px;border-radius:6px;color:var(--strong)}.it:focus{background:var(--hover);outline:none}' +
    '.it[disabled]{opacity:.4;cursor:default;background:none}.it.danger{color:var(--err)}.it[data-act=fmt][aria-checked=true]{background:var(--on)}' +
    '.pbody[data-tab=styles],.pbody[data-tab=add]{display:flex;flex-direction:column;overflow:hidden;padding:0}.pbody[data-tab=styles] .list,.pbody[data-tab=add] .list{flex:1;min-height:0;overflow:auto;padding:4px;padding-inline-end:2px;scrollbar-width:thin}' +
    '.sh.col{display:flex;flex-direction:column;gap:8px}.cbx .seg{flex:none;margin-inline-start:auto}.cbx .seg button{width:24px;height:24px;padding:0}.cbx .seg button[aria-pressed=true]{background:var(--sel);color:var(--strong);box-shadow:0 1px 2px rgba(0,0,0,.15)}.tiles{display:flex;flex-wrap:wrap;gap:4px;padding:0 6px 4px}.tile{width:auto;height:26px;gap:6px;padding:0 9px 0 7px;border-radius:7px;background:var(--hover);color:var(--strong);font-size:12px}.tile:hover,.tile:focus-visible{background:var(--on)}.tile svg{flex:none;color:var(--mute)}.tile{position:relative}.tdel{display:none;position:absolute;top:-5px;inset-inline-end:-5px;width:16px;height:16px;border-radius:50%;background:var(--inv);box-shadow:0 0 0 1px var(--line);align-items:center;justify-content:center;color:var(--mute)}.tile:hover .tdel,.tdel[data-armed]{display:inline-flex}.tdel:hover,.tdel[data-armed]{color:#fff;background:#d33}.tdel svg{color:inherit}.sh .cbx>svg{flex:none;margin:0 2px 0 4px;color:var(--mute)}.ti{flex:none;display:inline-flex;width:14px;color:var(--mute)}' +
    '.sh{flex:none;padding:8px;border-bottom:1px solid var(--line)}.none{padding:2px;font-size:12px;color:var(--mute)}.list .none{padding:10px}' +
    '.cbx{display:flex;flex-wrap:wrap;align-items:center;gap:4px;min-height:32px;padding:4px;border-radius:7px;border:1px solid var(--line);cursor:text}.cbx:focus-within{outline:2px solid var(--mute);outline-offset:-1px}' +
    '.panel .cbx input[type=search]{flex:1 1 90px;min-width:0;height:22px;padding:0 4px;border:0;background:none;outline:none}' +
    '.tag .ic{width:10px;height:10px;border-radius:3px}.tag{width:auto;max-width:100%;height:22px;gap:4px;padding:0 3px 0 6px;border-radius:5px;background:var(--on);color:var(--strong);font-size:12px}.tag span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.tag.code span{font:11px ui-monospace,SFMono-Regular,Menlo,monospace}.tag{display:inline-flex;align-items:center;cursor:pointer}.tag:hover{background:var(--hover);box-shadow:inset 0 0 0 1px var(--line)}.tag .x{display:inline-flex;align-items:center;justify-content:center;width:16px;height:16px;border-radius:4px;color:var(--mute)}.tag .x:hover{background:var(--on);color:var(--strong)}' +
    '.st{justify-content:flex-start;gap:8px;padding-inline-end:6px}.st kbd{font:11px system-ui,sans-serif;color:var(--mute)}.st .nm{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.st code{flex:0 1 auto;max-width:40%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font:11px ui-monospace,SFMono-Regular,Menlo,monospace;color:var(--mute)}' +
    '.st[aria-pressed=true]{background:var(--on)}' +
    '.ic{flex:none;width:12px;height:12px;border-radius:3px;box-shadow:inset 0 0 0 1px var(--line)}' +
    '.list .grp:not(:first-child){margin-top:6px;border-top:1px solid var(--line)}input[type=search]::-webkit-search-cancel-button{-webkit-appearance:none;appearance:none;display:none}.grp{padding:10px 10px 4px;font-size:11px;font-weight:600;letter-spacing:.02em;text-transform:uppercase;color:var(--mute)}.set .grp{padding:4px 0 0}' +
    '.set{display:flex;flex-direction:column;gap:12px;padding:10px}' +
    '.fld{display:flex;flex-direction:column;gap:5px;font-size:12px;color:var(--mute)}.fld[hidden]{display:none}' +
    '.panel input[type=text],.panel input[type=search]{-webkit-appearance:none;appearance:none;box-sizing:border-box;width:100%;height:32px;margin:0;padding:0 9px;border-radius:7px;border:1px solid var(--line);background:var(--field);color:var(--strong);font:13px system-ui,-apple-system,"Segoe UI",sans-serif}' +
    '.panel input:focus{outline:2px solid var(--mute);outline-offset:-1px}' +
    '.arow{display:flex;align-items:flex-end;gap:4px}.inb{position:relative;display:block}.inb input{padding-inline-end:32px!important}.inb .ib{position:absolute;inset-inline-end:3px;top:50%;transform:translateY(-50%);display:grid;place-items:center;width:26px;height:26px;padding:0;border:0;border-radius:6px;background:none;color:var(--mute);cursor:pointer}.inb .ib:hover{background:var(--hover);color:var(--strong)}.arow .fld{flex:1;min-width:0}.arow button{width:28px;height:32px;border-radius:7px}' +
    '.set .fld>.dd{max-width:none;width:100%;height:32px;padding:0 8px 0 10px}.set .fld>.dd img{flex:none}.set .fld>.dd span{flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.adv summary{cursor:pointer;font-size:12px;color:var(--mute);padding:4px 0;list-style:none}.sech{margin:0;font-size:12px;font-weight:600;color:var(--strong)}.fmenu .mdot{flex:none;width:14px;height:14px;border-radius:4px;box-shadow:inset 0 0 0 1px rgba(0,0,0,.15)}.fmenu .mdot+span{flex:1}.cgrid{display:grid;gap:4px;align-items:center}.cgrid input{box-sizing:border-box;width:100%;min-width:0;height:28px;padding:0 7px;font-size:12px}.ch{font-size:11px;color:var(--mute)}.cser{display:flex;align-items:stretch;min-width:0}.cser input{flex:1;border-start-start-radius:0!important;border-end-start-radius:0!important}.csw{all:unset;box-sizing:border-box;flex:none;width:32px;align-self:stretch;border:1px solid var(--line);border-inline-end:0;border-radius:0;border-start-start-radius:7px;border-end-start-radius:7px;cursor:pointer}.csw:hover{filter:brightness(.94)}.csw:focus-visible{outline:2px solid var(--mute);outline-offset:1px}.cx.wide{display:inline-flex;align-items:center;justify-content:center;width:auto;height:20px;gap:3px;padding:0 6px;font-size:11px}.cx{all:unset;display:grid;place-items:center;width:18px;height:18px;border-radius:5px;color:var(--mute);cursor:pointer}.cx:hover{background:var(--hover);color:var(--strong)}.cadd{display:flex;gap:6px}.cadd button{all:unset;box-sizing:border-box;display:inline-flex;align-items:center;gap:5px;height:28px;padding:0 10px 0 8px;font-size:12px;border-radius:7px;background:var(--hover);color:var(--strong);cursor:pointer}.cadd button:hover{background:var(--on)}.cadd button svg{color:var(--mute)}.cadd button:focus-visible{outline:2px solid var(--mute);outline-offset:1px}.adv summary::-webkit-details-marker{display:none}.adv summary::before{content:"";display:inline-block;width:0;height:0;margin-inline-end:6px;border:4px solid transparent;border-inline-start-color:currentColor;vertical-align:1px}.adv[open] summary::before{transform:rotate(90deg);transform-origin:25% 50%}.adv[open]{display:flex;flex-direction:column;gap:8px}' +
    '.addattr{display:flex;gap:4px}.addattr input{flex:1;min-width:0}.fld textarea{box-sizing:border-box;width:100%;margin:0;padding:6px 8px;border-radius:7px;border:1px solid var(--line);background:var(--field);color:var(--strong);font:12px ui-monospace,SFMono-Regular,Menlo,monospace;resize:vertical}.fld textarea:focus{outline:2px solid var(--mute);outline-offset:-1px}.addattr button{width:auto;height:32px;padding:0 10px;border-radius:7px;font-size:12px}' +
    '.ro{display:flex;gap:8px;font-size:12px;min-width:0}.ro code{flex:none;font:11px ui-monospace,SFMono-Regular,Menlo,monospace;color:var(--strong)}.ro span{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--mute)}' +
    '.swr{display:flex;align-items:center;justify-content:space-between;gap:12px;min-height:24px;font-size:12px;color:var(--mute);cursor:pointer}' +
    '.swr input{-webkit-appearance:none;appearance:none;position:relative;flex:none;width:30px;height:18px;margin:0;border-radius:999px;background:var(--on);cursor:pointer;transition:background .12s}.swr input::after{content:"";position:absolute;top:2px;left:2px;width:14px;height:14px;border-radius:50%;background:#fff;box-shadow:0 1px 2px rgba(0,0,0,.25);transition:left .12s}' +
    '.swr input:checked{background:var(--fg)}.swr input:checked::after{left:14px}.swr input:focus-visible{outline:2px solid var(--mute);outline-offset:2px}' +
    '.hint{margin-top:-6px;font-size:11px;color:var(--mute)}' +
    '.acts{display:flex;align-items:center;gap:6px}.grow{flex:1}.acts button,.ghost,.primary{width:auto;height:30px;padding:0 12px;border-radius:7px;font-size:12px;gap:5px}' +
    '.ghost{color:var(--strong)}.ghost:hover{background:var(--hover)}.primary{background:var(--strong);color:var(--inv)}.primary:hover{background:var(--strong);opacity:.9;color:var(--inv)}' +
    '@supports (anchor-scope: --t){.ltabs,.tabs,.seg{position:relative;isolation:isolate;anchor-scope:--sel}' +
    '.ltabs>[aria-selected=true],.tabs>[aria-selected=true],.seg>[aria-pressed=true]{anchor-name:--sel;background:transparent!important;box-shadow:none!important}' +
    '.ltabs:has(>[aria-selected=true])::before,.tabs:has(>[aria-selected=true])::before,.seg:has(>[aria-pressed=true])::before{content:"";position:absolute;z-index:-1;position-anchor:--sel;top:anchor(top);left:anchor(left);width:anchor-size(width);height:anchor-size(height);border-radius:6px;background:var(--sel);box-shadow:0 1px 2px rgba(0,0,0,.15);transition:all .15s ease-in-out}}' +
    '.trow.c .sw{position:relative;overflow:visible}.trow.c .sw:hover::after{content:"";position:absolute;top:-6px;right:-6px;width:14px;height:14px;border-radius:50%;box-shadow:0 0 0 1px var(--line),0 1px 2px rgba(0,0,0,.15);background:var(--bg) url("data:image/svg+xml,%3Csvg xmlns=\'http://www.w3.org/2000/svg\' viewBox=\'0 0 24 24\' fill=\'none\' stroke=\'%2318181b\' stroke-width=\'2.5\' stroke-linecap=\'round\' stroke-linejoin=\'round\'%3E%3Ccircle cx=\'12\' cy=\'12\' r=\'4\'/%3E%3Cpath d=\'M12 2v2M12 20v2m-7.07-17.07 1.41 1.41m11.32 11.32 1.41 1.41M2 12h2m16 0h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41\'/%3E%3C/svg%3E") center/9px no-repeat;pointer-events:none}.trow.c .sw[data-sc=dark]:hover::after{background-image:url("data:image/svg+xml,%3Csvg xmlns=\'http://www.w3.org/2000/svg\' viewBox=\'0 0 24 24\' fill=\'none\' stroke=\'%2318181b\' stroke-width=\'2.5\' stroke-linecap=\'round\' stroke-linejoin=\'round\'%3E%3Cpath d=\'M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z\'/%3E%3C/svg%3E")}:host([data-scheme=dark]) .trow.c .sw:hover::after{background-image:url("data:image/svg+xml,%3Csvg xmlns=\'http://www.w3.org/2000/svg\' viewBox=\'0 0 24 24\' fill=\'none\' stroke=\'%23fafafa\' stroke-width=\'2.5\' stroke-linecap=\'round\' stroke-linejoin=\'round\'%3E%3Ccircle cx=\'12\' cy=\'12\' r=\'4\'/%3E%3Cpath d=\'M12 2v2M12 20v2m-7.07-17.07 1.41 1.41m11.32 11.32 1.41 1.41M2 12h2m16 0h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41\'/%3E%3C/svg%3E")}:host([data-scheme=dark]) .trow.c .sw[data-sc=dark]:hover::after{background-image:url("data:image/svg+xml,%3Csvg xmlns=\'http://www.w3.org/2000/svg\' viewBox=\'0 0 24 24\' fill=\'none\' stroke=\'%23fafafa\' stroke-width=\'2.5\' stroke-linecap=\'round\' stroke-linejoin=\'round\'%3E%3Cpath d=\'M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z\'/%3E%3C/svg%3E")}' +
    ':host .layers,:host .layers[data-tab],:host([data-pin]) .layers[data-tab]{height:auto;max-height:min(70vh,640px)}:host .layers[data-tab=theme]{max-height:min(80vh,760px)}:host([data-pin=left]) .layers[data-tab],:host([data-pin=right]) .layers[data-tab]{max-height:calc(100vh - 32px)}.lproj,.lpages,.ltree,.ltheme{flex:0 1 auto}.lpages,.ltree{padding-bottom:48px}.ltheme .dlg{flex:0 1 auto}.ltheme .dlg .body{flex:0 1 auto}' +
    '.layers{width:360px;max-width:calc(100vw - 32px);transform:translateX(-180px)}:host([dir=rtl]:not([data-pin=left],[data-pin=right])) .layers{left:auto;right:50%;transform:translateX(180px)}:host(:not([data-pin=top],[data-pin=left],[data-pin=right])) .lhead{order:1;border-bottom:0;border-top:1px solid var(--line)}' +
    '@media (max-width:760px){:host(:not([data-pin=left],[data-pin=right])) .layers{left:50%;right:auto;width:min(540px,calc(100vw - 32px));transform:translateX(-50%)}}' +
    '.fmenu:has(.it>code){width:max-content;min-width:210px;max-width:calc(100vw - 16px)}.fmenu .it:has(>code)>span{white-space:nowrap}.fmenu .it code{white-space:nowrap;margin-inline-start:auto;padding-inline-start:16px;font:11px/1 ui-monospace,SFMono-Regular,Menlo,monospace;color:var(--mute)}.fmenu .it code~svg,.fmenu .it code~i{flex:none;width:14px;margin-inline-start:8px}' +
    '.fmenu .iso{display:inline-flex;align-items:center;gap:6px;margin-inline-start:auto;font-size:11px;color:var(--mute);text-transform:uppercase}.fmenu .iso i{display:inline-flex;width:14px}.fmenu{z-index:6;max-height:calc(100vh - 16px);overflow:auto;box-sizing:border-box}.fmenu h6{all:unset;display:block;padding:6px 8px 2px;font-size:11px;font-weight:600;color:var(--mute)}.fmenu .it.ck{justify-content:space-between}.fmenu .it.ck svg{color:var(--strong)}.fmenu .it[aria-disabled=true]{opacity:.45;cursor:default}.fmenu .it[aria-disabled=true]:hover{background:none}' +
    '.trow.f{grid-template-columns:22px 1fr minmax(0,150px) 22px}.trow.f .fdots{all:unset;display:flex;align-items:center;justify-content:center;width:22px;height:22px;border-radius:5px;color:var(--mute);cursor:pointer;opacity:0}.trow.f:hover .fdots,.trow.f .fdots.on,.trow.f .fdots:focus-visible{opacity:1}.trow.f .fdots:hover{background:var(--hover);color:var(--strong)}' +
    'button.trow.fnew{all:unset;box-sizing:border-box;display:grid;grid-template-columns:22px 1fr;align-items:center;gap:10px;width:100%;padding:4px 0;margin-top:2px;border-radius:6px;color:var(--mute);cursor:pointer}button.trow.fnew:hover{color:var(--strong)}button.trow.fnew .fpv{display:flex;align-items:center;justify-content:center;width:22px;height:22px;border-radius:6px;box-shadow:inset 0 0 0 1px var(--line)}button.trow.fnew span{color:inherit}button.trow.fnew:focus-visible{outline:2px solid var(--mute)}' +
    '.ltheme .pform{margin:2px 0 6px}.scope{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:6px 10px;border-bottom:1px solid var(--line);font-size:12px;color:var(--mute)}.scope>span:first-child{min-width:0;overflow:hidden;text-overflow:ellipsis}.scope .seg{flex:none}' +
    '.nmin{all:unset;box-sizing:border-box;flex:1;min-width:0;width:100%;height:24px;margin:-2px 0 -2px -6px;padding:0 6px;border-radius:6px;background:var(--field);box-shadow:inset 0 0 0 1px var(--mute);color:var(--strong);font:inherit;cursor:text}.nmin::placeholder{color:var(--mute)}.trow.fnew{display:grid;grid-template-columns:22px 1fr;align-items:center;gap:10px;padding:4px 0}.trow.fnew .fpv{display:flex;align-items:center;justify-content:center;width:22px;height:22px;border-radius:6px;box-shadow:inset 0 0 0 1px var(--line);color:var(--mute)}.prow .pre{color:var(--mute)}.it.inl{cursor:default}.it.inl:hover{background:none}.it.inl .nmin{margin:-3px -4px}' +
    ':host([dir=rtl]) .lrow[aria-expanded=false] .tw svg{transform:rotate(90deg)}:host([dir=rtl]) .ltheme input[type=text],:host([dir=rtl]) input:is([name=src],[name=svgsrc],[name=href],[name=linkurl],[name=poster],[name=action]),:host([dir=rtl]) code,:host([dir=rtl]) kbd,:host([dir=rtl]) .ro{direction:ltr;unicode-bidi:isolate}:host([dir=rtl]) kbd.w{direction:rtl}' +
    'button.dd{all:unset;box-sizing:border-box;display:inline-flex;align-items:center;justify-content:space-between;gap:6px;min-width:0;max-width:60%;height:26px;padding:0 6px 0 9px;border-radius:7px;border:0;background:var(--hover);color:var(--strong);font-size:12px;cursor:pointer}button.dd span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}button.dd svg{flex:none;color:var(--mute)}button.dd:hover{background:var(--on)}button.dd:focus-visible{outline:2px solid var(--mute);outline-offset:1px}.fld button.dd{max-width:none;width:100%;height:30px}' +
    '.drop{all:unset;box-sizing:border-box;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:6px;width:100%;min-height:112px;padding:14px 12px;border-radius:10px;border:1.5px dashed var(--line);color:var(--mute);font-size:12px;line-height:1.35;text-align:center;cursor:pointer;transition:border-color .15s,background-color .15s}' +
    '.drop:hover,.drop.over{border-color:var(--mute);background:var(--hover)}.drop:focus-visible{outline:2px solid var(--mute);outline-offset:2px}.drop .dzi{display:inline-flex;align-items:center;justify-content:center;width:30px;height:30px;border-radius:50%;background:var(--hover);color:var(--strong)}.drop:hover .dzi{background:var(--on)}.drop strong{font-weight:600;font-size:13px;color:var(--strong)}.drop .thumb{width:auto;max-width:100%;height:64px;margin-bottom:6px}' +
    '.thumb{width:56px;height:56px;flex:none;object-fit:cover;border-radius:6px;background:repeating-conic-gradient(var(--hover) 0 25%,transparent 0 50%) 0 0/12px 12px}' +
    '.frole{display:flex;flex-direction:column;align-items:flex-start;min-width:0}.frole button.txt{all:unset;cursor:pointer;color:var(--strong);border-radius:4px}.frole button.txt:hover{text-decoration:underline;text-underline-offset:2px}.frole button.txt:focus-visible{outline:2px solid var(--mute)}.frole small{font-size:11px;color:var(--mute)}' +
    '.fnew{all:unset;display:inline-flex;align-items:center;gap:5px;margin:6px 0 2px;padding:3px 6px 3px 4px;border-radius:6px;font-size:12px;color:var(--strong);cursor:pointer}.fnew:hover{background:var(--hover)}.fnew:focus-visible{outline:2px solid var(--mute)}' +
    '.fadd{display:flex;gap:6px;align-items:center;padding:6px 0 2px}.fadd input{flex:1;min-width:0}.fadd button{flex:none}.dlg h5.fuse{all:unset;display:block;margin:14px 0 4px;font-size:12px;font-weight:600;color:var(--strong)}' +
    '.trow.c{grid-template-columns:22px 22px 1fr minmax(0,190px)}.trow.c.f{grid-template-columns:22px 22px 1fr minmax(0,168px) 22px}.trow.c input[type=text]{opacity:0;transition:opacity .1s}.trow.c:hover input[type=text],.trow.c:focus-within input[type=text],.trow.c:has(.sw[aria-pressed=true]) input[type=text]{opacity:1}@media (hover:none),(max-width:520px){.trow.c,.trow.c.f{grid-template-columns:22px 22px 1fr auto auto}.trow.c input[type=text]{display:none;width:150px;opacity:1}.trow.c:focus-within input[type=text],.trow.c:has(.sw[aria-pressed=true]) input[type=text]{display:block}}.sw[aria-pressed=true]{box-shadow:inset 0 0 0 1px var(--line),0 0 0 2px var(--inv),0 0 0 3.5px var(--mute)}.sw.same{opacity:.55}' +
    '.trow{display:grid;grid-template-columns:22px 1fr minmax(0,170px);align-items:center;gap:10px;padding:4px 0}.trow.np{grid-template-columns:1fr minmax(0,170px)}.dlg .head button.txt,.ltheme .tfile button{width:auto;padding:0 8px;font-size:12px;color:var(--strong)}.trow>span{justify-self:start;max-width:100%}.info{display:inline-flex;vertical-align:-1px;margin-inline-start:5px;color:var(--mute);cursor:help}.info:hover{color:var(--strong)}.dlg h4 .info{vertical-align:-2px}.trow span{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--strong)}' +
    '.sw{all:unset;box-sizing:border-box;width:22px;height:22px;border-radius:6px;box-shadow:inset 0 0 0 1px var(--line);cursor:pointer;background-clip:padding-box}.sw.flat{cursor:default}.sw.shw{display:flex;align-items:center;justify-content:center;background:#f4f4f5;box-shadow:none}.sw.shw span{width:12px;height:12px;border-radius:3px;background:#fff}:host([data-scheme=dark]) .sw.shw{background:#d4d4d8}' +
    '.help input[type=text],.ltheme input[type=text]{box-sizing:border-box;width:100%;height:30px;margin:0;padding:0 8px;border-radius:7px;border:1px solid var(--line);background:var(--field);color:var(--strong);font:12px ui-monospace,SFMono-Regular,Menlo,monospace}.help input[type=text]:focus,.ltheme input[type=text]:focus{outline:2px solid var(--mute);outline-offset:-1px}' +
    '.dlg .head .seg button{width:auto}.pk{position:fixed;width:1px;height:1px;padding:0;border:0;opacity:0;pointer-events:none}' +
    '.pageframe{position:fixed;inset:0;border:2px solid rgb(82 82 91);pointer-events:none}:host([data-page=dark]) .pageframe{border-color:rgb(212 212 216)}' +
    '.into{position:fixed;border-radius:4px;background:rgb(82 82 91 / .07);box-shadow:inset 0 0 0 1px rgb(82 82 91 / .3);pointer-events:none}:host([data-page=dark]) .into{background:rgb(212 212 216 / .08);box-shadow:inset 0 0 0 1px rgb(212 212 216 / .3)}' +
    '.gapline{position:fixed;border-radius:1px;background:rgb(82 82 91 / .45);pointer-events:none}:host([data-page=dark]) .gapline{background:rgb(212 212 216 / .45)}' +
    '.plus{position:fixed;display:flex;align-items:center;justify-content:center;width:20px;height:20px;padding:0;border-radius:50%;background:var(--bg);border:1px solid var(--line);box-shadow:var(--shadow);color:var(--strong);cursor:pointer}.plus:hover{background:var(--inv)}' +
    '.pageframe[hidden],.into[hidden],.gapline[hidden],.plus[hidden]{display:none}.ptop .ttl{padding:4px 6px;font-size:12px;font-weight:600;color:var(--strong)}' +
    '.dropline{position:fixed;border-radius:2px;background:rgb(82 82 91);box-shadow:0 0 0 1px rgba(255,255,255,.8);pointer-events:none}.dropline[hidden]{display:none}:host([data-page=dark]) .dropline{background:rgb(212 212 216);box-shadow:0 0 0 1px rgba(0,0,0,.6)}' +
    '.row0{display:flex;align-items:center;justify-content:space-between;color:var(--strong);font-weight:600}.adds{display:grid;grid-template-columns:1fr 1fr;gap:4px}.adds button{justify-content:flex-start;background:var(--hover)}.adds button:hover{background:var(--on)}.seg button[disabled]{opacity:.4;cursor:default;background:none}' +
    '.dz{display:flex;flex-direction:column;align-items:flex-start;gap:3px}.dz button{width:auto;height:28px;padding:0 10px;border-radius:7px;font-size:12px;background:var(--hover);color:var(--strong)}.dz small{font-size:11px;color:var(--mute)}';

  // The bar's own words in the chosen language: its English text and labels are swapped as they appear.
  var LANGS = { ar: 'العربية', bg: 'Български', cs: 'Čeština', da: 'Dansk', de: 'Deutsch', el: 'Ελληνικά', en: 'English', es: 'Español', fi: 'Suomi', fr: 'Français', he: 'עברית', hi: 'हिन्दी', hr: 'Hrvatski', hu: 'Magyar', id: 'Bahasa Indonesia', it: 'Italiano', ja: '日本語', ko: '한국어', ms: 'Bahasa Melayu', nl: 'Nederlands', no: 'Norsk', pl: 'Polski', pt: 'Português', ro: 'Română', sv: 'Svenska', sw: 'Kiswahili', th: 'ไทย', tl: 'Tagalog', tr: 'Türkçe', vi: 'Tiếng Việt', zh: '简体中文' },
    LANG_ALIAS = { nb: 'no', nn: 'no', fil: 'tl', iw: 'he', in: 'id' }, RTL = { ar: 1, he: 1 };
  var TR_ATTRS = ['placeholder', 'aria-label', 'data-tip', 'title'], TR_SKIP = '[translate=no],code,kbd:not(.w),style,.fit,.tag.code,.grid button,.ro,.pname';
  var l10n = null, l10nPats = [], l10nLang = 'en', trText = new WeakMap(), trAttr = new WeakMap(), trMemo = new Map();
  function uiLang() {
    var s = store('uiLang'); if (s && LANGS[s]) return s;
    var n = navigator.languages && navigator.languages.length ? navigator.languages : [navigator.language || 'en'];
    for (var i = 0; i < n.length; i++) { var b = String(n[i]).toLowerCase().split('-')[0]; b = LANG_ALIAS[b] || b; if (LANGS[b]) return b; }
    return 'en';
  }
  function autoLang() { var keep = store('uiLang'); store('uiLang', null); var l = uiLang(); store('uiLang', keep); return l; }
  function loadLang() {
    var lang = uiLang(); l10nLang = lang; host.setAttribute('lang', lang); host.setAttribute('dir', RTL[lang] ? 'rtl' : 'ltr');
    if (lang === 'en') { l10n = null; l10nPats = []; trTree(root); return; }
    post('/__edit/locale', { lang: lang }).then(function (r) {
      if (l10nLang !== lang) return;
      if (r.status !== 'ok') { l10n = null; l10nPats = []; trMemo = new Map(); trTree(root); return; }
      l10n = Object.assign(Object.create(null), r.strings || {}); trMemo = new Map();
      l10nPats = Object.keys(l10n).filter(function (k) { return /\{\d\}/.test(k); }).sort(function (a, b) { return b.replace(/\{\d\}/g, '').length - a.replace(/\{\d\}/g, '').length; }).map(function (k) {
        var order = [], re = '^' + k.split(/(\{\d\})/).map(function (p) { var m = p.match(/^\{(\d)\}$/); if (m) { order.push(+m[1]); return '([\\s\\S]+?)'; } return p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }).join('') + '$';
        return { re: new RegExp(re), order: order, to: l10n[k] };
      });
      trTree(root);
    }, function () { });
  }
  function tr(s, depth) {
    if (!l10n || !s) return s;
    if (!depth && trMemo.has(s)) return trMemo.get(s);
    var out = trFind(s, depth);
    if (!depth) { if (trMemo.size > 4000) trMemo.clear(); trMemo.set(s, out); }
    return out;
  }
  function trFind(s, depth) {
    var m = s.match(/^(\s*)([\s\S]*?)(\s*)$/), core = m[2], t = core ? l10n[core] : null;
    if (!core) return s;
    if (t == null) { var k = core.match(/^([\s\S]*?)( \((?:[⌘⌥⇧⌃?]|Ctrl|Alt|Shift|Esc|Tab|Enter)[^()]{0,16}\))$/); if (k && l10n[k[1]] != null) t = l10n[k[1]] + k[2]; }
    if (t == null && (depth || 0) < 2) for (var i = 0; i < l10nPats.length; i++) {
      var p = l10nPats[i], mm = core.match(p.re); if (!mm) continue;
      var got = {}; p.order.forEach(function (n, j) { got[n] = mm[j + 1]; });
      t = p.to.replace(/\{(\d)\}/g, function (x, n) { return got[n] != null ? tr(got[n], (depth || 0) + 1) : x; });
      break;
    }
    return t == null ? s : m[1] + t + m[3];
  }
  function trSkip(n) { var e = n.nodeType === 1 ? n : n.parentElement; return !e || !!e.closest(TR_SKIP) || (n.nodeType === 3 && e.tagName === 'TEXTAREA'); }
  function trNode(n) {
    if (n.nodeType === 3) {
      if (!n.nodeValue.trim() || trSkip(n)) return;
      var o = trText.get(n), en = o && o.shown === n.nodeValue ? o.en : n.nodeValue, shown = tr(en);
      trText.set(n, { en: en, shown: shown }); if (shown !== n.nodeValue) n.nodeValue = shown;
    } else if (n.nodeType === 1) {
      if (trSkip(n)) return;
      TR_ATTRS.forEach(function (a) { if (n.hasAttribute(a)) trAttrOf(n, a); });
      for (var c = n.firstChild; c; c = c.nextSibling) trNode(c);
    } else if (n.nodeType === 11) for (var d = n.firstChild; d; d = d.nextSibling) trNode(d);
  }
  function trAttrOf(el, a) {
    var v = el.getAttribute(a); if (v == null || trSkip(el)) return;
    var all = trAttr.get(el) || {}, o = all[a], en = o && o.shown === v ? o.en : v, shown = tr(en);
    all[a] = { en: en, shown: shown }; trAttr.set(el, all); if (shown !== v) el.setAttribute(a, shown);
  }
  function trTree(n) { if (n) trNode(n); }
  function trWatch() {
    new MutationObserver(function (ms) {
      if (!l10n && l10nLang === 'en') return;
      ms.forEach(function (m) {
        if (m.type === 'characterData') trNode(m.target);
        else if (m.type === 'attributes') trAttrOf(m.target, m.attributeName);
        else m.addedNodes.forEach(trNode);
      });
    }).observe(root, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: TR_ATTRS });
  }
  function build() {
    host = document.createElement('preview-edit-bar');
    root = host.attachShadow({ mode: 'open' });
    root.innerHTML = '<style>' + STYLE + '</style>' +
      '<div class="pageframe" hidden></div><div class="ring hv" hidden></div><div class="ring sl" hidden></div><div class="into" hidden></div><div class="gframe" hidden></div><div class="mbox" hidden></div><div class="dropline" hidden></div><div class="gapline" hidden></div><div class="ui chip" hidden></div><button class="ui plus" data-act="plus" hidden></button><div class="ui fmenu" role="menu" hidden></div><div class="ui ins" role="dialog" aria-label="Emoji and icons" hidden></div><div class="ui panel" role="dialog" aria-label="Element" hidden></div>' +
      '<div class="ui tip" role="tooltip" popover="manual" hidden></div><div class="ui wrap">' +
      '<div class="toast" role="status" hidden></div><div class="saved" role="status"></div>' +
      '<div class="layers" role="dialog" aria-label="Project" hidden><div class="lhead"><span class="ltabs" role="tablist">' +
      HUB.map(function (t) { return '<button role="tab" data-lact="tab" data-v="' + t[0] + '" data-tip="' + t[2] + '" aria-label="' + t[2] + '">' + svg(t[1], 15) + '</button>'; }).join('') +
      '</span><span class="grow"></span><button data-lact="undo" aria-label="Undo" data-tip="Undo (' + MOD + 'Z)">' + svg('undo', 15) + '</button><button data-lact="redo" aria-label="Redo" data-tip="Redo (' + MOD + SHIFT + 'Z)">' + svg('redo', 15) + '</button><button data-lact="close" aria-label="Close" data-tip="Close">' + svg('close', 15) + '</button></div>' +
      '<div class="lproj" hidden></div><div class="lpages" role="list" aria-label="Pages" hidden></div><div class="ltree" role="tree" aria-label="Page elements" hidden></div><div class="ltheme theme" hidden></div></div>' +
      '<dialog class="help" aria-labelledby="help-title" tabindex="-1"></dialog>' +
      '<input type="color" name="picker" hidden>' +
      '<div class="bar" role="toolbar" aria-label="Preview editing">' +
      '<button data-act="preview" aria-label="Preview" title="Preview">' + svg('eye') + '</button>' +
      '<button data-act="edit" aria-label="Edit" title="Edit">' + svg('pencil') + '</button>' +
      '<span class="sep"></span>' +
      '<button data-act="menu" aria-label="Options" title="Options" aria-haspopup="dialog" aria-expanded="false">' + svg('dots') + '</button>' +
      '</div></div>';
    menu = root.querySelector('.lproj'); help = root.querySelector('.help'); toastEl = root.querySelector('.toast'); savedEl = root.querySelector('.saved'); themeDlg = root.querySelector('.ltheme');
    chip = root.querySelector('.chip'); fmenu = root.querySelector('.fmenu'); panel = root.querySelector('.panel'); dropLine = root.querySelector('.dropline');
    pageFrame = root.querySelector('.pageframe'); intoBox = root.querySelector('.into'); gFrame = root.querySelector('.gframe'); boxEl = root.querySelector('.mbox'); gapLine = root.querySelector('.gapline'); plusBtn = root.querySelector('.plus');
    plusBtn.innerHTML = svg('plus', 12);
    insEl = root.querySelector('.ins');
    tipEl = root.querySelector('.tip'); root.appendChild(tipEl);
    root.addEventListener('mouseover', function (e) { var n = tipTarget(e.target); if (n !== tipFor) showTip(n); });
    root.addEventListener('mouseout', function (e) { if (tipFor && !(e.relatedTarget && tipFor.contains(e.relatedTarget))) showTip(null); });
    root.addEventListener('mousedown', function () { showTip(null); }, true);
    root.addEventListener('keydown', function () { showTip(null); }, true);
    addEventListener('scroll', function () { showTip(null); }, true);
    layers = root.querySelector('.layers'); ltree = layers.querySelector('.ltree'); lpages = layers.querySelector('.lpages'); wireLayers(); sideTab(hubStart());
    root.addEventListener('input', function (e) { if (e.target.name === 'insq') { clearTimeout(insTimer); if (inserting) { inserting.enter = false; inserting.typing = true; } var q = e.target.value; insTimer = setTimeout(function () { fillIns(q); }, inserting && inserting.tab === 'icons' ? 250 : 100); return; } if (e.target.closest('.theme') || e.target.name === 'picker') themeInput(e); else popInput(e); });
    root.addEventListener('change', function (e) { if (e.target.name === 'q') return; if (e.target.name === 'addimage') addImage(e.target.files[0]); else if (e.target.name === 'file') chooseFile(e.target.files[0]); else if (e.target.name === 'options' && popState) saveOptions(popState.el, e.target.value); else if (e.target.closest('.theme') || e.target.name === 'picker') themeChange(e); else if (popState && e.target.name === 'lbltext') { var lp = labelState(popState.el); setLabel(lp.pos, e.target.value.trim()); } else if (popState && e.target.name === 'tabsbar') setTabsBar(e.target.checked); else if (popState && /^cp:/.test(e.target.name)) setCpPanels(e.target.name.slice(3), e.target.checked); else if (popState && e.target.name === 'cpvalue') { var cv = e.target.value.trim(); if (cv && !(window.CSS && CSS.supports('color', cv))) { toast('That isn\'t a colour. Try one like #3b82f6.', true); } else { liveSet('value', cv || null); popState.redraw = true; commitPop(); } } else if (popState && chartInput(e.target)) { } else if (popState && e.target.name === 'toastmsg') { var tn2 = toastName(popState.el); if (tn2) { liveSet(tn2, tipValue(e.target.value.trim() || 'Done')); commitPop(); } } else if (popState && e.target.name === 'aftpage') setRedirect(e.target.value); else if (popState && e.target.name === 'svgcode') setSvg(e.target.value); else if (popState && e.target.name === 'svgfrom') loadSvg(e.target.value); else if (popState && e.target.name === 'formname') { var fn = e.target.value.trim().toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40); liveSet('action', '/_forms' + (fn ? '/' + fn : '')); commitPop(); } else if (popState && e.target.name === 'datatip') saveDataText(popState.el, e.target.getAttribute('data-was'), e.target.value, e.target); else if (popState && (e.target.name === 'avinit' || e.target.name === 'avpic')) { var av = avatarState(popState.el), ai = panel.querySelector('[name=avinit]'), ap = panel.querySelector('[name=avpic]'); setAvatar(av.icon, ai ? ai.value.trim() : av.initials, ap ? ap.value.trim() : av.src); } else { popInput(e); if (e.target.closest('.panel') && popState && /^(href|alt|title|src|tip|blank|role|a:.*|flag:.*|s:.*)$/.test(e.target.name) && !(/^s:/.test(e.target.name) && e.target.type === 'checkbox')) commitPop(); } });
    root.addEventListener('toggle', function (e) { if (e.target.classList && e.target.classList.contains('adv')) panelAdv = e.target.open; }, true);
    // Clicking into a field selects what's in it.
    root.addEventListener('focusin', function (e) { var t = e.target; if (t.tagName === 'INPUT' && /^(text|search)$/.test(t.type) && t.value) { t.select(); t._picked = true; } });
    root.addEventListener('mouseup', function (e) { var t = e.target; if (t._picked) { t._picked = false; e.preventDefault(); } });
    root.addEventListener('keydown', function (e) { e.target._picked = false; }, true);
    root.addEventListener('keydown', themeKey);
    themeDlg.addEventListener('focusout', function (e) { if (e.target.name === 'fontname') afterPress(fontBlur); });
    themeDlg.addEventListener('input', function (e) { if (e.target.name === 'fq') fillFonts(e.target.value); else if (e.target.name === 'fontname' && fontForm) fontForm.value = e.target.value; });
    themeDlg.addEventListener('keydown', function (e) { if (e.key === 'Enter' && e.target.name === 'fontname') { e.preventDefault(); fontSubmit(); return; } if (e.key === 'Escape' && e.target.name === 'fontname') { e.preventDefault(); e.stopPropagation(); fontForm = null; fillTheme(); return; } if (e.key === 'Enter' && e.target.name === 'fq') { e.preventDefault(); var first = themeDlg.querySelector('.fpick [data-act=font]'); if (first) chooseFont(first); return; } if (e.key === 'Escape' && fontsFor) { e.preventDefault(); e.stopPropagation(); closeFonts(); return; } if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); hub(null); } });
    themeDlg.addEventListener('mousedown', function (e) { if (fontsFor && !e.target.closest('.fpick,[data-act=fonts]')) closeFonts(); });
    root.addEventListener('dragover', function (e) { var d = e.target.closest && e.target.closest('.drop'); if (d && e.dataTransfer.types.indexOf('Files') >= 0) { e.preventDefault(); d.classList.add('over'); } });
    root.addEventListener('dragleave', function (e) { var d = e.target.closest && e.target.closest('.drop'); if (d) d.classList.remove('over'); });
    root.addEventListener('drop', function (e) { var d = e.target.closest && e.target.closest('.drop'); if (d) { e.preventDefault(); d.classList.remove('over'); var f0 = e.dataTransfer.files[0]; if (!f0) return; if (d.getAttribute('data-act') === 'add-upload') addImage(f0); else chooseFile(f0); } });
    // The note's button keeps focus in the text, so the edit (and its note) stays open.
    root.addEventListener('focusout', function (e) { var t = e.composedPath()[0]; if (t && t.name === 'pageto' && t.classList.contains('nmin')) afterPress(pageBlur); else if (t && t.name === 'cname') afterPress(compBlur); });
    root.addEventListener('error', function (e) { var t = e.target; if (t.classList && t.classList.contains('fav') && t.src !== STARTER_ICON) t.src = STARTER_ICON; }, true);
    root.addEventListener('wheel', function (e) {
      if (e.ctrlKey || Math.abs(e.deltaX) > Math.abs(e.deltaY)) return;
      var path = e.composedPath(), ui = false;
      for (var i = 0; i < path.length && path[i] !== host; i++) {
        var n = path[i]; if (n.nodeType !== 1) continue;
        if (n === fmenu || n === layers || n === panel || n === help || n === tipEl || (n.classList && (n.classList.contains('ins') || n.classList.contains('fpick') || n.classList.contains('chip')))) ui = true;
        if (n.scrollHeight > n.clientHeight + 1 && /(auto|scroll)/.test(getComputedStyle(n).overflowY) && (e.deltaY < 0 ? n.scrollTop > 0 : n.scrollTop + n.clientHeight < n.scrollHeight - 1)) return;
      }
      if (ui) e.preventDefault();
    }, { passive: false });
    root.addEventListener('mousedown', function (e) { if (e.target.closest('.toast button,.chip button,.fmenu button,.ins button,.plus')) e.preventDefault(); if (inserting && !e.target.closest('.ins,[data-act=insert]')) closeIns(false); });
    // The selected element's name is a drag handle, also while its text is being edited.
    root.addEventListener('mousedown', function (e) {
      if (e.button !== 0 || coding || !e.target.closest('.chip .ename') || !chipEl || chipEl === document.body || lockedRoot(chipEl)) return;
      e.preventDefault(); e.stopPropagation();
      press = { x: e.clientX, y: e.clientY, run: function () {}, el: chipEl };
    });
    root.addEventListener('click', function (e) {
      if (e.target === help) { help.close(); return; }
      if (e.target.closest('.cbx') && !e.target.closest('[data-act]')) { var qi = panel.querySelector('[name=q]'); if (qi) qi.focus(); return; }
      var ext = e.target.closest('a[target=_blank]');
      if (ext) { e.preventDefault(); window.open(ext.href, '_blank', 'noopener'); if (ext.closest('.lproj')) openMenu(false); return; }
      if (e.target.closest('.panel') && !e.target.closest('[data-act]')) return;
      var b = e.target.closest('[data-act]'); if (!b || b.disabled) return;
      var act = b.getAttribute('data-act');
      if (act === 'preview') setMode(false);
      else if (act === 'edit') setMode(true);
      else if (act === 'menu') { if (!layers || layers.hidden) hub(store('sideTab') || 'project'); else hub(null); }
      else if (act === 'menu-tab') hub(b.getAttribute('data-v'));
      else if (act === 'mode') setMode(!mode);
      else if (act === 'undo') step(true);
      else if (act === 'redo') step(false);
      else if (act === 'hide') { openMenu(false); setHidden(true); }
      else if (act === 'help') openHelp();
      else if (act === 'close') { if (help.open) help.close(); }
      else if (act === 'theme') openTheme();
      else if (act === 'layers') hub('layers');
      else if (act === 'tfile') { if (themeData) openFile(themeData.file); }
      else if (act === 'reveal') { openMenu(false); post('/__edit/reveal', {}).then(function (r) { if (r.status !== 'ok') toast(r.reason || 'Couldn\'t open the folder.', true); }, function (e) { toast(serverError(e).replace('Not saved', 'Couldn\'t open the folder'), true); }); }
      else if (act === 'pin') { setPin(b.getAttribute('data-v')); pressIn(b); }
      else if (act === 'swatch') { if (!manifestPicker(b)) { if (isGrad(b.getAttribute('data-v'))) themeNote(NO_GRAD_PICKER); else pickColor(b); } }
      else if (act === 'fonts') openFonts(b);
      else if (act === 'font') chooseFont(b);
      else if (act === 'fcat') { fontCat = b.getAttribute('data-v'); pressIn(b); fillFonts(themeDlg.querySelector('[name=fq]').value); themeDlg.querySelector('.flist').scrollTop = 0; }
      else if (act === 'fontrole') fontRoleMenu(b);
      else if (act === 'pickopen') pickOpen(b);
      else if (act === 'iconpick') pickIcon(b);
      else if (act === 'stylefor') { styleLabel = b.getAttribute('data-v') === '1'; pressIn(b); fillStyles(qValue()); }
      else if (act === 'avnoicon' && popState) { var avn = avatarState(popState.el); setAvatar('', avn.initials, avn.src); }
      else if (act === 'chart') chartAct(b);
      else if (act === 'pick') pickDone(b);
      else if (act === 'colourrole') colourRole(b.getAttribute('data-v'));
      else if (act === 'fontmenu') fontMenuAct(b.getAttribute('data-v'), b.getAttribute('data-n'), b);
      else if (act === 'fontadd') { fontForm = { value: '', kind: b.getAttribute('data-v') || undefined }; fillTheme(); var fi = themeDlg.querySelector('[name=fontname]'); if (fi) fi.focus(); }
      else if (act === 'fontcancel') { fontForm = null; fillTheme(); themeNote(''); }
      else if (act === 'fontok') fontSubmit();
      else if (act === 'classnames') { store('classNames', !store('classNames')); render(); if (panelEl && panelTab === 'styles') fillStyles(qValue()); }
      else if (act === 'start') { store('startInEdit', !store('startInEdit')); render(); }
      else if (act === 'uischeme') { store('uiScheme', b.getAttribute('data-v') === 'auto' ? null : b.getAttribute('data-v')); scheme(); pressIn(b); }
      else if (act === 'plus') openAdd();
      else if (act === 'toast' && toastEl._action) { var fn = toastEl._action; hideToast(); fn(); }
      else if (act === 'feedback') openFeedback();
      else if (act === 'fbsend') sendFeedback(b);
      else if (act === 'usage') { if (info && info.usage !== 'off') setUsage(info.usage !== true); }
      else if (e.target.closest('.panel')) panelAct(act, b);
      else if (act === 'panel' && multi) { if (!panel.hidden && panelGroup) closePanel(); else openGroupPanel(null, lastTab()); }
      else if (act === 'panel') { var el = sel; if (el) { if (!panel.hidden && panelEl === el) closePanel(); else openPanel(el, null, lastTab()); } }
      else if (act === 'parent') selectParent();
      else if (act === 'fmt') { openFmt(false); format(b.getAttribute('data-v')); }
      else if (act === 'fmore') openFmt(fmenu.hidden);
      else if (act === 'insert') { if (inserting) closeIns(true); else openIns(); }
      else if (act === 'pagemenu') pageAction(b.getAttribute('data-v'), +b.getAttribute('data-i'));
      else if (act === 'instab') { inserting.tab = b.getAttribute('data-v'); drawIns(); }
      else if (act === 'emoji') putIns(b.getAttribute('data-v'), false);
      else if (act === 'icon') putIns(b.getAttribute('data-v'), true);
      else if (act === 'fmtclear') { openFmt(false); clearFmt(); }
      else if (act === 'linkfmt') linkForm();
      else if (act === 'link-ok') applyLink(true);
      else if (act === 'link-rm') applyLink(false);
      else if (act === 'link-blank') { if (linking) { linking.touched = true; linkBlank(b, !linking.blank); var li = chip.querySelector('[name=linkurl]'); if (li) li.focus(); } }
    });
    trWatch(); loadLang();
    // Option menus and dropdowns close on a click anywhere else; so does a menu opened from the project panel.
    document.addEventListener('mousedown', function (e) {
      var t = e.composedPath()[0]; if (!t || !t.closest) return;
      if (!fmenu.hidden && fmenu.querySelector('[data-act=pagemenu],[data-act=fontmenu],[data-act=pick],[data-act=colourrole]') && !fmenu.contains(t) && !t.closest('[data-pact=menu],[data-act=fontrole],[data-act=pickopen],[data-act=colour]')) closeFmenu();
      if (!panel.hidden && layers && layers.contains(t) && !panel.contains(t)) closePanel();
    }, true);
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
  // Manifest's tooltips for the bar's own controls: titles become data-tip, shown after a pause, then at once while moving between controls.
  function tipTarget(t) {
    var n = t && t.closest && t.closest('[title],[data-tip]'); if (!n || n === themeDlg) return null;
    if (n.hasAttribute('title')) {
      var v = n.getAttribute('title'), rec = trAttr.get(n), en = rec && rec.title && rec.title.shown === v ? rec.title.en : v; n.removeAttribute('title');
      if (v) {
        var all = rec || {}; all['data-tip'] = { en: en, shown: v }; trAttr.set(n, all); n.setAttribute('data-tip', v);
        if (!n.hasAttribute('aria-label') && !n.textContent.trim()) { all['aria-label'] = { en: en, shown: v }; n.setAttribute('aria-label', v); }
      }
    }
    return n.getAttribute('data-tip') ? n : null;
  }
  function showTip(n) {
    clearTimeout(tipTimer); tipFor = n;
    if (!n) { if (!tipEl.hidden) tipWarm = Date.now(); tipEl.classList.remove('on'); tipEl.hidden = true; if (tipEl.hidePopover && tipEl.matches(':popover-open')) tipEl.hidePopover(); return; }
    tipTimer = setTimeout(function () {
      if (tipFor !== n || !n.isConnected) return;
      tipEl.textContent = n.getAttribute('data-tip'); tipEl.hidden = false;
      // Shown as a popover, it stays above open menus and dialogs.
      if (tipEl.showPopover) { if (tipEl.matches(':popover-open')) tipEl.hidePopover(); tipEl.showPopover(); }
      var r = n.getBoundingClientRect(), w = tipEl.offsetWidth, h = tipEl.offsetHeight, g = 8, vh = innerHeight;
      var y = r.bottom + g + h <= vh - 4 ? r.bottom + g : r.top - g - h, x = Math.max(4, Math.min(innerWidth - w - 4, r.left + r.width / 2 - w / 2));
      tipEl.style.left = Math.round(x) + 'px'; tipEl.style.top = Math.round(Math.max(4, y)) + 'px';
      requestAnimationFrame(function () { if (tipFor === n) tipEl.classList.add('on'); });
    }, Date.now() - tipWarm < 400 ? 0 : 500);
  }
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
    var ui = store('uiScheme');
    host.setAttribute('data-scheme', ui === 'dark' || ui === 'light' ? ui : dark ? 'dark' : 'light');
    host.setAttribute('data-page', dark ? 'dark' : 'light');
    if (root && root.querySelector('.badge')) badge();
    if (dark) document.documentElement.setAttribute('data-preview-dark', ''); else document.documentElement.removeAttribute('data-preview-dark');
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
    hubUndo();
    root.querySelector('[data-act=preview]').setAttribute('aria-pressed', String(!mode));
    root.querySelector('[data-act=edit]').setAttribute('aria-pressed', String(mode));
    if (menu.hidden) return;
    var link = function (href, label) { return '<a class="row" href="' + esc(href) + '" target="_blank" rel="noopener"><span>' + label + '</span>' + svg('open', 14) + '</a>'; };
    var p = info || {};
    var check = function (act, on, label) { return '<button class="row" role="switch" aria-checked="' + !!on + '" data-act="' + act + '"><span>' + label + '</span><span>' + (on ? '✓' : '') + '</span></button>'; };
    var hostOf = function (u) { try { return new URL(u).host; } catch (e) { return u; } };
    var url = function (href, label) { return '<a class="row" href="' + esc(href) + '" target="_blank" rel="noopener"><span>' + label + '</span><span class="url"><span>' + esc(hostOf(href)) + '</span>' + svg('open', 14) + '</span></a>'; };
    var pins = PINS.map(function (k) { return '<button data-act="pin" data-v="' + k[0] + '" aria-pressed="' + (pin === k[0]) + '" title="' + k[1] + '" aria-label="' + k[1] + '">' + svg(k[2], 14) + '</button>'; }).join('');
    menu.innerHTML =
      '<div class="head">' + favicon() + '<strong class="pname" title="' + esc(p.name || 'Manifest') + '">' + esc(p.name || 'Manifest') + '</strong>' + (p.plan ? '<span class="plan ' + p.plan + '">' + (p.plan === 'pro' ? 'Pro' : 'Free') + '</span>' : '') + '<span class="grow"></span>' +
      '</div>' +
      (p.plan === 'free' && p.project ? '<a class="row up" href="' + esc(dashLink()) + '" target="_blank" rel="noopener"><span class="upt"><span><strong>Upgrade to Pro</strong><small>Remove the badge, add your team, keep analytics for all time, and more.</small></span></span>' + svg('open', 14) + '</a><div class="foot">' : '<div>') +
      '<a class="row" href="' + esc(dashLink()) + '" target="_blank" rel="noopener" data-tip="' + (p.project ? 'Publishing, domains, analytics, team, and billing for this project' : 'Your Manifest projects: publishing, domains, analytics, team, and billing') + '"><span>' + 'Open project dashboard' + '</span>' + svg('open', 14) + '</a>' +
      '<button class="row" data-act="reveal"><span>Open project folder</span></button>' + '</div>' +
      (p.staging || p.live ? '<div class="foot">' + (p.staging ? url(p.staging, 'Staging') : '') + (p.live ? url(p.live, 'Live') : '') + '</div>' : '') +
      '<div class="foot"><h4 class="ed">Editor settings</h4>' + check('start', store('startInEdit'), 'Start in edit mode') + check('classnames', store('classNames'), 'Show class names in styles') + (p.usage === 'off' ? '' : check('usage', p.usage === true, 'Share anonymous usage stats').replace('<button class="row"', '<button class="row" data-tip="' + esc(USAGE_TIP) + '"')) +
      '<div class="row"><span>Bar and panel position</span><span class="seg">' + pins + '</span></div>' +
      '<div class="row"><span>Editor language</span>' + pickBtn('uilang', store('uiLang') ? LANGS[store('uiLang')] : 'Auto (' + LANGS[autoLang()] + ')', 'Language', !!store('uiLang')) + '</div>' +
      '<div class="row"><span>Editor colour mode</span><span class="seg">' + [['auto', 'Auto (match the page)', 'sunMoon'], ['light', 'Light', 'sun'], ['dark', 'Dark', 'moon']].map(function (k) { return '<button data-act="uischeme" data-v="' + k[0] + '" aria-pressed="' + ((store('uiScheme') || 'auto') === k[0]) + '" title="' + k[1] + '" aria-label="' + k[1] + '">' + svg(k[2], 14) + '</button>'; }).join('') + '</span></div>' +
      '<button class="row" data-act="hide"><span>Hide this bar</span><kbd>' + HIDE_KEY + '</kbd></button></div>' +
      '<div class="foot"><button class="row" data-act="feedback"><span>Send feedback</span></button><button class="row" data-act="help"><span>Help and shortcuts</span><kbd>?</kbd></button></div>';
  }
  // Dropdowns in the Manifest style (never a native select): a button that opens a checked list.
  var PICKS = {
    uilang: function () { return { cur: store('uiLang') || '', items: [['', 'Auto (' + LANGS[autoLang()] + ')']].concat(Object.keys(LANGS).sort().map(function (k) { return [k, LANGS[k], 'translate="no" lang="' + k + '"', k]; })), set: function (v) { store('uiLang', v || null); loadLang(); render(); } }; },
  };
  // The project's pages, for links: read once per page load.
  var linkPages = null;
  function loadLinkPages() {
    if (linkPages) return;
    linkPages = [];
    post('/__edit/pages', { op: 'list' }).then(function (res) { if (res.status === 'ok') linkPages = res.pages.filter(function (p) { return !p.pattern; }).map(function (p) { return p.route; }); }, function () { linkPages = null; });
  }
  PICKS.linkto = function (b) {
    var input = b.parentNode.querySelector('input'), seen = {}, items = [];
    (linkPages || []).concat(Array.prototype.map.call(document.querySelectorAll('a[href^="/"]'), function (n) { return n.getAttribute('href'); })).forEach(function (h) { if (/^\/(?!\/)/.test(h) && !seen[h]) { seen[h] = 1; items.push([h, h, 'translate="no"']); } });
    if (!items.length) return null;
    return { cur: input.value.trim(), items: items, set: function (v) { input.value = v; liveSet('href', v); commitPop(); } };
  };
  function pickBtn(k, label, aria, raw) { return '<button class="dd" data-act="pickopen" data-k="' + k + '" aria-haspopup="menu" aria-label="' + esc(aria) + '"><span' + (raw ? ' translate="no"' : '') + '>' + esc(label) + '</span>' + svg('chev', 12) + '</button>'; }
  function pickOpen(b) {
    if (!fmenu.hidden && fmenu._pickFor === b) { fmenu.hidden = true; return; }
    var p = PICKS[b.getAttribute('data-k')](b); if (!p) return;
    openFmt(false);
    fmenu.innerHTML = p.items.map(function (o) { if (o[0] === '-') return '<div class="msep" role="separator">' + (o[1] ? '<span>' + esc(o[1]) + '</span>' : '') + '</div>'; var on = o[0] === p.cur; return '<button class="it ck" role="menuitemradio" aria-checked="' + on + '" data-act="pick" data-v="' + esc(o[0]) + '">' + (o[4] ? '<i class="mdot" style="background:' + esc(o[4]) + '"></i>' : '') + '<span' + (o[2] ? ' ' + o[2] : '') + '>' + esc(o[1]) + '</span>' + (o[5] ? '<small class="mhint">' + esc(o[5]) + '</small>' : '') + (o[3] ? '<span class="iso" translate="no">' + esc(o[3]) + '<i>' + (on ? svg('check', 14) : '') + '</i></span>' : on ? svg('check', 14) : '') + '</button>'; }).join('');
    fmenu._pickFor = b; fmenu._pick = p.set; fmenu._font = null; fmenu.hidden = false; fmenu.style.maxHeight = '';
    var r = b.getBoundingClientRect(), w = Math.max(fmenu.offsetWidth, r.width), h = fmenu.offsetHeight, top = r.bottom + 4;
    if (top + h > innerHeight - 8) top = r.top - h - 4 >= 8 ? r.top - h - 4 : 8;
    if (top + h > innerHeight - 8) fmenu.style.maxHeight = (innerHeight - 16) + 'px';
    fmenu.style.left = Math.min(Math.max(8, r.right - w), innerWidth - w - 8) + 'px'; fmenu.style.top = top + 'px';
    var on = fmenu.querySelector('[aria-checked=true]'); if (on) on.scrollIntoView({ block: 'nearest' });
  }
  function pickDone(b) { var set = fmenu._pick; fmenu.hidden = true; fmenu._pickFor = null; if (set) set(b.getAttribute('data-v')); }
  // Marks one button of a segmented control as chosen without redrawing it, so its selection slides across.
  function pressIn(b) { Array.prototype.forEach.call(b.parentNode.children, function (x) { x.setAttribute('aria-pressed', String(x === b)); }); }
  // The project's icon; without one, the browser's /favicon.ico, then the starter's.
  var STARTER_ICON = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAADAAAAAwCAYAAABXAvmHAAAAAXNSR0IArs4c6QAAAERlWElmTU0AKgAAAAgAAYdpAAQAAAABAAAAGgAAAAAAA6ABAAMAAAABAAEAAKACAAQAAAABAAAAMKADAAQAAAABAAAAMAAAAADbN2wMAAAKLklEQVRoBe2Ze4xV1RWHhxlmBmYojPiMUBpATRuqTdu0Iy1oebUVqDVp6CNB3sg/bXiExwwgwSoMjwBx2j/KS5nRxJSk6QOQBhRJEVGamGiqiVZpINhIaRWQGQaGGfp9h3Nuzj33nMtA7StxJ+fudfb6rbV+a+199nnckpJP2n+3At3+HeGXL1/eo6KiovrSpUsV+u/WrdsFWgvjbR93vI8lgTVr1twCyaEQ/joE7+IYwFHDESRAf4HjFMcxjtfBHgR7aOHChe9z/i+1a05gwoQJZbW1taMhMgkGo8vKym4qLS0t4byks7Mz6JVtEA4O9crqOzo6/obqOc6bz549u5fZ6QzAV/lzTQmsWrXqWxCuJ/i93bt3DwhJ7uLFi8qtcKiSB5iADmSDnp9WcFVJG8b3Y9fAjOyJgF3tryqBtWvX3gTpBpxPgVxpVGEIvsPYs/S/h+AsdN+10iT0hkQ4H2KP/rd0v0B3H/1Yxm9zXCw6Z2AbPusXLFjg7HSplXYJBWjlypVDIbef6k0jYECeoIc4ftTS0vJlgs5G3wGpsfqkoh9y/n0PSH3oGLr7kDvEaqMtuJcthD71DX7/6tWr7xbfldalGaDy3yFAM85rwmq9T9BlkGhi7XqBlmzYsKGmvb39MCRu95zqz2RJbFFmyc1kV9qkDOm3wdTOnTvXi7oE+4pevXpNQXyEBG8xGZOnn0yiO8QUa1ecAXaY8RB/BuIBeYjt43w4zjdH5A3A+GxI3m6CyDvQb40CL1q0aItj6srLy+9gS50d6fQxf/78TZC+h+T2ieG4juMZY0e4rL5oAkzlVyH7FMbV9BJTvn/evHmu+VwD15+K/QQCVvgs2DoIXN6CQCk7pk4M8o+1yTlAYLb+jI/7ifG0sbAxZrMc4riknJkAa/5GHDRx1DC1JSyPp3v37j2dyrYUOCktfYjqXy+OSm6lom8mMY5B/gkxzMIN6B9KYvRNjGkmIY7Y18lBLklsdJ6ZAA4aCPRZKmHlX2htbZ1Fa48Mo54lUON6hbhJnoFkY6RL9iT5uBix+J3MtdEniTEG19YscPuNLQe5JHHReWoCTNsoLrQpTjfHCZzNgKj7e0Grrq7+NkEGUCl1v66vrz9SAAoHuHCPkOxvQmIDGHY7LWjGomjTjS0HubCRjCwAMlCQAMbdGV8GoTIDUa2lxUhB6Ac6JhDQziblYg38NoFiiBHYpuGNSRIPy0EumCzbvn375TtjzKAgASr6DTIeTiCXzissneYYPk9csWLFzeACLAm8fe7cuUN5gJQTMWL1r60+UmDBUFtbWxOzf1gsnO45evToiCS2IAHAM1hzwf2B7NczI8E+nzT0nKXzFRxfHy4fn2eu+LQphhjPaaOtPtJ8O2ZsOSjLSW7K8ZaXgE+VKMc4w1T/XeRdcXBSxuEwHLvMnOZ9SX3WuVhttKX5BJvZSGCnXMTTRoccc/i8BCD0NarSN6zozrQtM2eJgPMvYmOyLUz163FdMRn8a9poS/tSMWzIYWc0Y3KM4/MSQDFcoFc+bU8cmJTXr1/fE2eDHKd/7/z5839NYrLOxWoT2g7SVxY2HN8jJ7lRtGFxbF4CKO/EsQl8xJT9KQ5MkfuCv5FDp8e6sv4jH2K1CW29SfWNdGm9XOQkNw5fmHItlwBOe6D8tBr643V1dcdyqBSBJVAFgeC5n/5oCuRKQ4F/feirGDjkclwM+P5yjfDu+UHjLlmNso9Z0lf4BBleZBEk14Nx8Q6mK/fioh/IxTUDu2D3ygEzBO1pA0PbcsymYn8ky97lA76SQ481cqUPdrxcApCtZLCHYBwNrqysDB5/tUhrOqNywcHaHIn9yDRc1phxtLdh69tdFtTtNsBqQ+sRcg3wuSWUaf0/rsjNANmdJ9M2suuD/A7P7I8hp9IPKzGYqj0cVmcvy8HH4OwyxjyBdS08iO1oZ4Et+FHO3y0WL4w1GHybXCN3uQT8boPDUwB9PGjnJaQpAqX1rFlfXuog7Ro+xn7dnIbLGsP+XrdFWjv2T/k+kIV1HPwicIqn5Kpgyy0htzaIH788XNKfi9inxcxGsq3ggydU+s9kArMVkf8WCKU+6UamIZfgBUiOco10uQQcIEM/OnlRfYrqfD4CZfQf4OwkhzvEgMbGRjeBLjW3QW20pZ2sqqr6oJghfO6Uk9zkGMfmJYDDF93awrX4zTgwKfNaeQ5nRxyn78dLSL8kJuucHe5WbUL9X/SVhXUcXmPkJDfsDsSxeQmgfIkL6h8CaeN5iXC/LdZexcZtzvfXvDtkMSOeQO/SRlvaq8WwzFYv9OPlJDdsX4rj8xLgQvJb5V4vLgIM5mofFwenyAfdkcRDZmSKPnUIm1HaaEs7mAoKB1le4+QinrZ3zpw5J+L4vARUANyK42BxIs/buHFjedwgLlORP7KtRTM2xrUd16fJYkh2tBXVVh9pOMfC2HOV5SQ35XgrSIC1vB/HB8KlUXv69OnJcYO4vGTJkhPgAixr9I6ePXsOjevTZDFi9a+tPtJwjhmb6teKlZPcktiCBKiQ9/efUqEOdwmMH+VaGJg0jM7R/1KZ6pQiT4nGs3oxYtUTI7BNwzY0NAwC9pgc5IL8SMgtD16QgFpuYs+TcbNXPhXwc99WjFOfGJna3SyDo2GyD/CJcVBehNgJNyPv3g+I1QbV7pg6JxqL2Fs4bpYDMZq4Ue7LAWJCagLqMVpEkLcMxtPfCC4mlmTh9cCj7mngfgDzHbk3N6XcZ8NYnECkkrPFiMXvttA2D2YMPixsNKax8fcWxazLA8VOMhNYvHjxSRKYjJNTJCO5iWfOnHkibWslyCaOk+Ko2DTunENiMQLRMWZzqhix+N6cxOjbGOAmiiPhU8SfJJckNjrPTEAAhq8QaBJOWnDmcprIEvgdr4C3RQ7sly5d6uvhz51ujl5UeBXLIOdbGbvV6sQg/yy0ybnRp76NYaww5oMs58M5UIqQC5KiC4aY5h04/CEO/eQtwZGc/4FqzYRYRWTH96NGKhssOUiMZ8nNiHTKzOA47cXw/bMx0ulDX1T8gL7FGMuY3Jd2RrisPrgVZinj43xgreURYCtBhji9VMut7WX6xwm2i0p9tG7dulHYPMtRAQmnf7g+wLjV+qffBWzGuknw+dLnrXGM+8fI3RLHtz7fIMnpzr62V2pdTkBHfiWmkg0EnUqwvL+YGNtF8N2Q8VX0e+JJ7E2IdeP8c56T+K8Y28wM+U/NOMaDpYituk7GnmTJ1hdb8/qJt6tKIDKkej5c1XM+gt4pDx4nSEDSPqtXiyUZO8eCnp8WxqpJIBgLiat7gQQamJm9EbCr/TUloHPWbil/DY1BnEoCo0jkBgmbjITtPWwS9VBvrx7Cf0d+HvWT//G/WQNWsR9m5FaqOhRiwyD9BYj1o/dvonJ6i+Q3TjeB9+hfI5EXma1DVLzLH8Ni4fLEa56BPC+JE7+0kYyP2MFLDvJ55JYrPfcn3Hxy+n9RgX8CxjbdoUu6ojcAAAAASUVORK5CYII=';
  function favicon() { var l = document.querySelector('link[rel~="icon"][href]'); return '<img class="fav" src="' + esc(l ? l.href : '/favicon.ico') + '" alt="">'; }
  function dashLink() { var p = info || {}; return DASH + (p.project ? '/project/' + encodeURIComponent(p.project) : ''); }
  function helpHtml() {
    var key = function (keys, label) { return '<div class="row"><span>' + label + '</span><span>' + keys.map(function (k) { return '<kbd' + (/ /.test(k) ? ' class="w"' : '') + '>' + k + '</kbd>'; }).join('') + '</span></div>'; };
    return '<div class="dlg"><div class="head">' + LOGO + '<strong id="help-title">Help and shortcuts</strong><span class="grow"></span>' +
      '<button data-act="close" aria-label="Close" title="Close (Esc)">' + svg('close', 15) + '</button></div><div class="body">' +
      '<h4>Editing</h4><p>Edit mode lets you make by hand the same changes your AI makes for you in chat, including text, images, links, styles, layout, components, and the theme. Click anything on the page to select and edit it. For work beyond the page, like adding new pages or a backend, changing project settings, or inviting team members, ask in chat.</p>' +
      '<p>Every change saves straight to your project\'s files. Undo and redo cover the changes you make here in this session, not the ones your AI makes, so ask it to reverse those. Nothing goes online until you publish.</p>' +
      '<hr><h4>Publishing</h4><ul>' +
      '<li><strong>Staging</strong> is an unlisted address for checking changes. Anyone with the address can open it.</li>' +
      '<li><strong>Live</strong> is what everyone sees, at a free address or your own domain.</li></ul>' +
      '<p>Ask in chat to publish to staging or take it live. You can also request a project be packaged and made available as a web or native app.</p><hr>' +
      '<h4>Shortcuts</h4><div class="keys">' +
      key(['Tap ' + OPT], 'Switch between preview and edit') + key([OPT + ' click'], 'Use the page while editing') + key([(MAC ? '⌘' : 'Ctrl') + ' click'], 'Select and open styles') +
      key([RET], 'Edit text, or select inside') + key(['Esc'], 'Select parent') + key([(MAC ? '⇧' : 'Shift') + ' click', (MAC ? '⇧' : 'Shift') + ' drag'], 'Select several') +
      key([MOD + 'C', MOD + 'X', MOD + 'V'], 'Copy, cut, paste after') + key([MOD + 'D'], 'Duplicate') + key([MAC ? '⌫' : 'Delete'], 'Delete') + key([MOD + SHIFT + (MAC ? '⌫' : 'Delete')], 'Delete while typing') +
      key([MOD + 'B', MOD + 'I', MOD + 'U', MOD + 'K'], 'Bold, italic, underline, link') + key([MOD + 'Z', MOD + SHIFT + 'Z'], 'Undo, redo (or ' + ALT + 'Z)') + key([LAYERS_KEY], 'Show or hide layers') + key([THEME_KEY], 'Edit theme') + key([OPTIONS_KEY], 'Options') + key([PAGES_KEY], 'Pages') + key([HIDE_KEY], 'Hide or show the bar') + '</div>' +
      '<hr><div class="links"><a href="' + DOCS + '" target="_blank" rel="noopener">Manifest docs' + svg('open', 13) + '</a><a class="ol" href="https://manifestx.dev" target="_blank" rel="noopener">Manifest website' + svg('open', 13) + '</a></div></div></div>';
  }
  function openHelp() { track('ui.help'); openMenu(false); hideToast(); if (!help.open) { help.innerHTML = helpHtml(); help.showModal(); help.focus(); } }
  // Feedback to the Manifest team, in the help dialog.
  function openFeedback() {
    openMenu(false); hideToast(); if (help.open) help.close();
    help.innerHTML = '<div class="dlg fb"><header class="head">' + LOGO + '<strong id="help-title">Send feedback</strong><span class="grow"></span>' +
      '<button data-act="close" aria-label="Close" title="Close (Esc)">' + svg('close', 15) + '</button></header><main class="body">' +
      '<input name="fbemail" type="email" maxlength="200" aria-label="Email" placeholder="Your email, if you\'d like a reply">' +
      '<textarea name="fbmsg" maxlength="4000" aria-label="Feedback" placeholder="Insert message…"></textarea>' +
      '<p class="fine fberr" role="alert" hidden></p></main>' +
      '<footer class="acts"><button class="ghost primary" data-act="close">Cancel</button><button class="primary" data-act="fbsend">Send</button></footer></div>';
    help.showModal(); var t = help.querySelector('[name=fbemail]'); if (t) t.focus();
    track('ui.feedback');
  }
  function sendFeedback(b) {
    var msg = help.querySelector('[name=fbmsg]'), mail = help.querySelector('[name=fbemail]');
    var say = function (t) { var e = help.querySelector('.fberr'); if (e) { e.textContent = tr(t); e.hidden = !t; } };
    if (!msg || msg.value.trim().length < 3) { say('Write a few words first.'); if (msg) msg.focus(); return; }
    b.disabled = true; say(''); b.textContent = tr('Sending…');
    var done = function () { b.disabled = false; b.textContent = tr('Send'); };
    post('/__edit/feedback', { message: msg.value, email: mail ? mail.value : '', lang: l10nLang || 'en', browser: browserKind() }).then(function (r) {
      done();
      if (r.status !== 'ok') { say(r.reason || 'Couldn\'t send it.'); return; }
      if (help.open) help.close(); toast('Thanks! Your feedback was sent to the Manifest team.');
    }, function (e) { done(); say(serverError(e).replace('Not saved', 'Not sent')); });
  }
  // Usage stats: anonymous counts of what's used, summed by the dev server; off in the menu.
  var usageQ = { actions: {}, n: 0, minutes: 0, session: false }, usageMin = 0, usageOpened = false;
  var USAGE_TIP = 'Counts of which editor tools are used and for how long, with the editor version, language, system, and browser, sent once a day to help improve Manifest. Sent under a random id, not your name or account, and never your pages, text, or files.';
  function browserKind() { var u = navigator.userAgent; return /Electron|Claude\//.test(u) ? 'app' : /Edg\//.test(u) ? 'edge' : /Firefox\//.test(u) ? 'firefox' : /Chrome\//.test(u) ? 'chrome' : /Safari\//.test(u) ? 'safari' : 'other'; }
  function usageTick() { var m = Math.floor(Date.now() / 60000); if (m !== usageMin) { usageMin = m; usageQ.minutes++; if (usageQ.minutes >= 30) flushUsage(); } }
  function track(name) {
    if (!info || info.usage !== true || !name) return;
    name = String(name).toLowerCase().replace(/[^a-z0-9:._-]+/g, '-').slice(0, 48);
    if (!/^[a-z]/.test(name)) return;
    usageQ.actions[name] = (usageQ.actions[name] || 0) + 1; usageQ.n++; usageTick();
    if (usageQ.n >= 40) flushUsage();
  }
  function flushUsage() {
    if (!info || info.usage !== true || !(usageQ.n || usageQ.minutes || usageQ.session)) return;
    var body = { lang: l10nLang || 'en', browser: browserKind(), minutes: usageQ.minutes, session: usageQ.session, actions: usageQ.actions };
    usageQ = { actions: {}, n: 0, minutes: 0, session: false };
    try { fetch('/__edit/usage', { method: 'POST', keepalive: true, headers: { 'Content-Type': 'application/json', 'X-Manifest-Edit': token }, body: JSON.stringify(body) }).catch(function () { }); } catch (e) { }
  }
  function setUsage(on) {
    post('/__edit/usage', { share: on }).then(function (r) { if (r && info) { info.usage = r.share; render(); if (on) { usageQ.session = true; track('ui.usage-on'); } } }, function () { });
  }
  document.addEventListener('visibilitychange', function () { if (document.visibilityState === 'hidden') flushUsage(); });
  addEventListener('pagehide', flushUsage);
  function loadInfo() {
    post('/__edit/project', {}).then(function (r) {
      var same = JSON.stringify(r) === JSON.stringify(info); info = r; if (!same) { render(); badge(); if (panelEl && panelTab === 'add') fillAdd(qValue()); if (layers && !layers.hidden) queueLayers(false); }
      if (r.planPending && !planRetry) { planRetry = true; setTimeout(loadInfo, 3500); }
    }, function () { });
  }
  function openMenu(open) {
    if (open) hub(store('sideTab') || 'project');
    else if (!menu.hidden) hub(null);
  }
  // One panel by the bar for everything about the project: settings, pages, layers and theme.
  var HUB = [['project', 'menu', 'Options (' + OPTIONS_KEY + ')'], ['pages', 'page', 'Pages (' + PAGES_KEY + ')'], ['layers', 'layers', 'Layers (' + LAYERS_KEY + ')'], ['theme', 'brush', 'Theme (' + THEME_KEY + ')']];
  function hubStart() { var t = store('sideTab'); return t === 'pages' || t === 'layers' || t === 'theme' ? t : 'layers'; }
  function hubTab() { return store('sideTab') || 'layers'; }
  function themeOpen() { return !!layers && !layers.hidden && hubTab() === 'theme'; }
  function hub(tab) {
    if (!tab) { toggleLayers(false); return; }
    if (tab === 'theme' && !themeData) { openTheme(); return; }
    hideToast(); closePanel(); openFmt(false); closeIns(false);
    sideTab(tab);
    layersOn = true; session('layers', tab !== 'project');
    if (tab === 'layers' && !mode && !barHidden) setMode(true); else showLayers();
    if (tab === 'layers') lfocus = true;
    else { var tb = layers.querySelector('[role=tab][aria-selected=true]'); if (tb && !layers.hidden && !layers.contains(root.activeElement)) tb.focus({ preventScroll: true }); }
  }
  // Runs after a press ends, so a click that moved focus still lands before the list redraws.
  var pressing = false;
  function afterPress(fn) { if (!pressing) { setTimeout(fn, 0); return; } addEventListener('mouseup', function () { setTimeout(fn, 0); }, { capture: true, once: true }); }
  addEventListener('mousedown', function () { pressing = true; }, true);
  addEventListener('mouseup', function () { pressing = false; }, true);
  // Options and Pages close when work moves elsewhere; Layers and Theme stay open alongside the page.
  function closeFmenu() { fmenu.hidden = true; fmenu._pickFor = null; fmenu._colour = null; var on = root.querySelector('.fdots.on'); if (on) on.classList.remove('on'); }
  function hubAway() { var t = store('sideTab'); if (layers && !layers.hidden && t !== 'layers' && t !== 'theme') hub(null); }
  function hideToast() { clearTimeout(toastTimer); toastEl.hidden = true; delete toastEl.dataset.sticky; toastEl._action = null; }
  // A note above the bar; errors stay longer, sticky notes stay until the edit ends.
  function toast(msg, isError, action, sticky) {
    if (!menu.hidden) openMenu(false);
    toastEl.innerHTML = '<span>' + esc(msg) + '</span>' + (action ? '<button data-act="toast">' + esc(action.label) + '</button>' : '');
    toastEl._action = action ? action.fn : null;
    toastEl.className = 'toast' + (isError ? ' err' : '') + (action ? ' act' : ''); toastEl.setAttribute('role', isError ? 'alert' : 'status');
    if (sticky) toastEl.dataset.sticky = '1'; else delete toastEl.dataset.sticky;
    toastEl.hidden = false; toastEl.style.opacity = '1';
    clearTimeout(toastTimer);
    if (!sticky) toastTimer = setTimeout(function () { toastEl.style.opacity = '0'; setTimeout(function () { if (toastEl.style.opacity === '0') toastEl.hidden = true; }, 200); }, isError ? 6000 : action ? 4000 : 2200);
  }

  // The element label and its panel (Element, Styles and Settings tabs): one template for ⋯ and right-click
  function btn(act, label, title, v) { return '<button data-act="' + act + '"' + (v != null ? ' data-v="' + esc(v) + '"' : '') + (title ? ' title="' + esc(title) + '" aria-label="' + esc(title) + '"' : '') + '>' + label + '</button>'; }
  // Whether the element can be changed into another kind: written in the source as itself, not a component copy.
  function swappable(el) { return !isPage(el) && !lockedRoot(el) && !instanceOf(el) && !/^X-/.test(el.tagName) && !SKIP.test(el.tagName) && !el.closest('template,svg,math'); }
  // The selected element's label: its name (a menu to change what it is), text formatting for editable text, ⋯ for its panel.
  function showChip(el) {
    if (drag) return;
    chipEl = el; openFmt(false);
    var page = isPage(el), lock = lockedRoot(el), own = lock === el, words = !page && !labelled(el) && isText(el) && !bound(el) && !calculated(el) && !cloudTarget(el) && !filled(el);
    chip.innerHTML = '<span class="ename' + (lock || page ? ' fixed' : '') + '"' + (own ? ' title="Locked"' : '') + '>' + (own ? svg('lock', 12) : '') + esc(page ? 'Page' : labelOf(el.tagName === 'LI' && listOf(el) || el)) + '</span><span class="sep"></span>' +
      (words ? btn('fmt', svg('bold', 14), 'Bold (' + MOD + 'B)', 'strong') + btn('fmt', svg('italic', 14), 'Italic (' + MOD + 'I)', 'em') + btn('linkfmt', svg('link', 14), 'Link (' + MOD + 'K)') + btn('insert', svg('smile', 14), 'Emoji and icons') + btn('fmore', svg('type', 14), 'More formatting') + '<span class="sep"></span>' : '') +
      btn('panel', svg('dots', 14), 'More options');
    chip.hidden = false; placeChip();
  }
  function placeChip() {
    if (!chipEl || chip.hidden) return;
    if (multi) { placeGroup(); return; }
    if (!chipEl.isConnected) { if (chipEl === sel) select(null); else hideChip(); return; }
    if (isPage(chipEl)) { var at = pageCorner(); chip.style.left = at.x + 'px'; chip.style.top = at.y + 'px'; return; }
    var r = blockOf(chipEl).getBoundingClientRect(), h = chip.offsetHeight, top = r.top - h - 6;
    var w = chip.offsetWidth, fit = function (x) { return Math.min(Math.max(4, x), innerWidth - w - 4); }, left = fit(r.left);
    if (top < 4) top = r.bottom + 6 + h <= innerHeight - floor() - 4 ? r.bottom + 6 : Math.max(4, r.top + 4);
    else {
      var spots = [[left, top], [fit(r.right - w), top]].concat(r.bottom + 6 + h <= innerHeight - floor() - 4 ? [[left, r.bottom + 6]] : []);
      var free = spots.filter(function (p) { return !chipOver(p[0], p[1], w, h, blockOf(chipEl)); })[0];
      if (free) { left = free[0]; top = free[1]; }
    }
    chip.style.left = left + 'px'; chip.style.top = top + 'px';
  }
  // Whether other content on the page shows under this box.
  function chipOver(x, y, w, h, el) {
    return [x + 8, x + w / 2, x + w - 8].some(function (px) {
      var n = document.elementsFromPoint(px, y + h / 2).filter(function (e) { return e !== host; })[0];
      if (!n || n === el || n.contains(el) || el.contains(n)) return false;
      if (/^(IMG|VIDEO|CANVAS|IFRAME|INPUT|BUTTON|TEXTAREA|SELECT)$/.test(n.tagName) || n instanceof SVGElement) return true;
      var rg = document.createRange(); rg.selectNodeContents(n);
      return Array.prototype.some.call(rg.getClientRects(), function (q) { return q.right > x && q.left < x + w && q.bottom > y && q.top < y + h; });
    });
  }
  // A list item's label sits at the top of its whole list.
  function blockOf(el) { if (!textItem(el)) return el; var b = el; while (b.parentElement && (b.tagName === 'LI' || /^(UL|OL)$/.test(b.tagName) && b.parentElement.tagName === 'LI')) b = b.parentElement; return b; }
  function hideChip() { chip.hidden = true; chipEl = null; openFmt(false); }
  // The page's label stays in the window's top left corner, clear of the bar.
  function pageCorner() {
    var b = root.querySelector('.bar').getBoundingClientRect(), x = 8, y = 8, w = chip.offsetWidth || 120, h = chip.offsetHeight || 28;
    if (!barHidden && b.width && b.left < x + w + 8 && b.top < y + h + 8) { if (pin === 'left') x = b.right + 8; else y = b.bottom + 8; }
    return { x: x, y: y };
  }
  function selectParent() { var p = sel && upOf(sel); if (!p) return; if (active) commit(); var open = !panel.hidden, tab = panelTab; select(p); if (open) { openPanel(p, null, tab); keepFocus('parent'); } }
  // After walking from the menu, the same item keeps focus, so Return walks on.
  function keepFocus(act) { var b = panel.querySelector('[data-act=' + act + ']:not([disabled])') || panel.querySelector('[role=tab][aria-selected=true]'); if (b) b.focus(); }
  function selectChild() {
    if (!sel) return;
    if (lockedRoot(sel)) { toast('This is locked. Unlock it to change what\'s inside.'); return; }
    var lf = labelled(sel); if (lf) { var op0 = !panel.hidden, tb0 = panelTab; select(lf, true); if (op0) { openPanel(lf, null, tb0); keepFocus('child'); } return; }
    if (isText(sel)) { closePanel(); begin(sel); return; }
    var c = firstChild(sel); if (!c) { toast('There\'s nothing inside this to select.'); return; }
    var open = !panel.hidden, tab = panelTab; select(c, true); if (open) { openPanel(c, null, tab); keepFocus('child'); }
  }

  // The panel keeps one size for every tab (the Element tab's), and sits beside the element where it
  // fits, so it covers it as little as possible. Scrolling keeps it on the same side.
  var panelEl = null, panelTab = 'element', panelSide = null, panelForm = null, panelH = 0, TABS = [['element', 'Element'], ['styles', 'Styles', 'brush'], ['settings', 'Settings', 'gear'], ['add', 'Add', 'plus']];
  function floor() { return barHidden || pin !== 'bottom' ? 0 : 60; }
  function openPanel(el, at, tab, focus, form) {
    el = keepUnit(el);
    if (panelGroup) closePanel();
    if (panelEl !== el) styleLabel = false;
    if (panelEl && panelEl !== el) closePanel();
    if (panel.hidden && !(at && at.fixed) && layers && !layers.hidden) hub(null);
    adding = false;
    openMenu(false); openFmt(false);
    if (sel !== el) select(el);
    if (!(tab === 'add' && addWhere === 'replace')) addWhere = 'after';
    panelEl = el; panelForm = null;
    panel.style.height = ''; panel.hidden = false;
    var keep = popState;
    panelH = Math.max.apply(null, [elementTab(el), settingsTab(labelled(el) || el)].map(function (b) { panel.innerHTML = panelTop('element') + '<div class="pbody">' + b + '</div>'; return panel.offsetHeight; }));
    popState = keep;
    panelForm = form || null;
    var r = el.getBoundingClientRect(), w = 360, h = panelHeight(), vw = innerWidth, vh = innerHeight - floor(), g = 10;
    if (isPage(el)) { panelSide = at && at.fixed ? { fixed: true, dx: at.x + 2, dy: at.y + 2 } : 'page'; pageH = {}; [['element', elementTab], ['settings', settingsTab]].forEach(function (t) { panel.innerHTML = panelTop(t[0]) + '<div class="pbody">' + t[1](el) + '</div>'; pageH[t[0]] = panel.offsetHeight; }); showTab(tab || 'element', focus); return; }
    if (vw < 520) {
      panelSide = 'dock'; dockTop = false; showTab(tab || 'element', focus);
      var dh = panelHeight(), free = vh - dh - 16, se = document.scrollingElement || document.documentElement; r = el.getBoundingClientRect();
      if (r.bottom > free || r.top < 8) {
        // Near the page end the element can't rise clear, so the panel goes to the top.
        var dy = r.top - Math.max(8, (free - r.height) / 2), can = Math.max(-scrollY, Math.min(dy, se.scrollHeight - innerHeight - scrollY));
        if (r.bottom - can > free && r.top - can >= dh + 16) { dockTop = true; placePanel(); }
        scrollBy(0, dy);
      }
      return;
    }
    if (at && at.fixed) { panelSide = { fixed: true, dx: at.x + 2, dy: at.y + 2 }; showTab(tab || 'element', focus); return; }
    panelSide = vw - r.right >= w + g + 8 ? 'right' : r.left >= w + g + 8 ? 'left' : vh - r.bottom >= h + g + 8 ? 'below' : r.top >= h + g + 8 ? 'above' : null;
    if (!panelSide && !at && Math.max(vw - r.right, r.left) >= 120) panelSide = vw - r.right >= r.left ? 'right' : 'left';
    if (!panelSide) { var c = chip.getBoundingClientRect(); at = at || (chip.hidden ? { x: r.left, y: r.top } : { x: c.left, y: c.bottom + 4 }); panelSide = { dx: at.x - r.left, dy: at.y - r.top }; }
    showTab(tab || 'element', focus);
  }
  // Reopen on a redrawn element where the panel already sat (a right-click spot stays put).
  var closedSide = null, dockTop = false;
  function reopen(n, tab, focus) { var side = !panel.hidden ? panelSide : closedSide && Date.now() - closedSide.at < 5000 ? closedSide.side : null; closedSide = null; openPanel(n, null, tab || 'settings', focus); if (side && typeof side === 'object') { panelSide = side; placePanel(); } }
  function panelHeight() { return Math.max(160, Math.min(panelH || 420, innerHeight - floor() - 16, panelSide === 'dock' ? Math.round((innerHeight - floor()) * 0.45) : Infinity)); }
  function placePanel() {
    if (!panelEl || panel.hidden) return;
    if (!panelEl.isConnected) { closePanel(); return; }
    var r = panelEl.getBoundingClientRect(), vw = innerWidth, w = Math.min(360, vw - 16), h = panelHeight(), vh = innerHeight - floor(), g = 10, x, y;
    panel.style.height = h + 'px';
    if (panelSide === 'page') { var c = chip.getBoundingClientRect(); x = c.left; y = c.bottom + 6; }
    else if (panelSide === 'dock') { x = (vw - w) / 2; y = dockTop ? 8 : vh - h - 8; }
    else if (panelSide === 'right' || panelSide === 'left') { x = panelSide === 'right' ? r.right + g : r.left - g - w; y = r.top; }
    else if (panelSide === 'below' || panelSide === 'above') { x = r.left; y = panelSide === 'below' ? r.bottom + g : r.top - g - h; }
    else if (panelSide.fixed) { x = panelSide.dx; y = panelSide.dy; }
    else { x = r.left + panelSide.dx; y = r.top + panelSide.dy; }
    panel.style.left = Math.min(Math.max(8, x), vw - w - 8) + 'px';
    panel.style.top = Math.min(Math.max(8, y), vh - h - 8) + 'px';
  }
  function panelTop(tab) {
    var el = panelEl;
    if (adding) return '<div class="ptop"><span class="ttl">' + esc(addWhere === 'inside' ? 'Add inside ' + (isPage(el) ? 'the page' : labelOf(el).toLowerCase()) : addWhere === 'before' ? 'Add before ' + labelOf(el).toLowerCase() : 'Add after ' + labelOf(el).toLowerCase()) + '</span></div>';
    return '<div class="ptop"><span class="tabs even" role="tablist">' + TABS.filter(function (t) { return !panelGroup || t[0] === 'element' || t[0] === 'styles'; }).map(function (t) {
      var label = t[2] ? t[1] : panelGroup ? multi.length + ' elements' : labelOf(el) + (lockedRoot(el) === el ? ' (locked)' : '');
      return '<button class="nm" role="tab" data-act="tab" data-v="' + t[0] + '" aria-selected="' + (t[0] === tab) + '" title="' + esc(label) + '" aria-label="' + esc(label) + '">' + svg(t[2] || 'menu', 15) + '<span>' + esc(label) + '</span></button>';
    }).join('') + '</span></div>';
  }
  function showTab(tab, focus) {
    if (tab !== 'settings' && popState) savePop();
    if (tab !== 'element') panelForm = null;
    panelTab = tab; if (!adding) session('tab', tab);
    if (isPage(panelEl) && !adding) panelH = pageH[tab] || 420;
    var el = panelEl, locked = tab !== 'element' && lockedRoot(el);
    if (panelGroup) locked = tab === 'styles' && multi.some(function (m) { return lockedRoot(m); });
    var body = locked && panelGroup ? groupLockedTab() : locked ? lockedTab(tab) : panelGroup ? (tab === 'styles' ? stylesTab(el) : groupTab()) : tab === 'element' ? elementTab(el) : tab === 'add' ? addTab(el) : tab === 'styles' ? stylesTab(el) : settingsTab(labelled(el) || el);
    if (!locked && !panelGroup && (tab === 'styles' || tab === 'settings')) body = scopeBar(el, tab) + body;
    var top = panelTop(tab), tabs = !adding && !panel.hidden && panel._top === top.replace(/aria-selected="(true|false)"/g, '') && panel.querySelector('.ptop .tabs'), pb = tabs && panel.querySelector('.pbody');
    if (pb) {
      Array.prototype.forEach.call(tabs.children, function (b) { b.setAttribute('aria-selected', String(b.getAttribute('data-v') === tab)); });
      pb.setAttribute('data-tab', tab); if (tab === 'element') pb.setAttribute('role', 'menu'); else pb.removeAttribute('role'); pb.innerHTML = body;
    } else panel.innerHTML = top + '<div class="pbody" data-tab="' + tab + '"' + (tab === 'element' ? ' role="menu"' : '') + '>' + body + '</div>';
    panel._top = top.replace(/aria-selected="(true|false)"/g, '');
    panel.hidden = false;
    if (!locked && tab === 'styles') fillStyles('');
    if (!locked && tab === 'add') { fillAdd(''); loadInfo(); }
    if (!locked && tab === 'settings') afterSettings();
    placePanel();
    var f = (focus && panel.querySelector(focus)) || ((tab === 'styles' || tab === 'add') && !locked ? panel.querySelector('[name=q]') : tab === 'element' ? panel.querySelector('.it:not([disabled])') : panel.querySelector('[aria-selected=true]'));
    if (f) { f.focus(); if (f.select && f.type === 'text') f.select(); }
  }
  function groupLockedTab() {
    var held = multi.some(heldLock);
    return '<div class="locked">' + svg('lock', 18) + '<span>' + (held ? 'Something around one of these is locked. Select it to unlock.' : 'One of these is locked. Unlock it to change it.') + '</span>' + (held ? '' : '<button data-act="gunlock" class="ghost">Unlock</button>') + '</div>';
  }
  function lockedTab(tab) {
    return '<div class="locked">' + svg('lock', 18) + '<span>' + (tab === 'add' ? 'This is locked, so nothing can be added beside it here.' : 'This is locked, so its ' + (tab === 'styles' ? 'styles' : 'settings') + ' can\'t be changed here.') + '</span>' +
      '<button data-act="lock" class="ghost">Unlock</button></div>';
  }
  function closePanel(revert) {
    if (popState) { if (revert) closePop(true); else savePop(); }
    if (!panel.hidden) closedSide = { side: panelSide, at: Date.now() };
    panel.hidden = true; panelEl = null; panelForm = null; adding = false; panelGroup = false; if (fmenu && fmenu._colour) { fmenu.hidden = true; fmenu._colour = null; }
  }
  function panelMove(dir) {
    var bs = Array.prototype.slice.call(panel.querySelectorAll('.pbody .it:not([disabled]),.pbody .tile')), i = bs.indexOf(root.activeElement);
    if (bs.length) bs[(i + dir + bs.length) % bs.length].focus();
  }
  function tabMove(dir) { if (adding) return; var i = TABS.map(function (t) { return t[0]; }).indexOf(panelTab); showTab(TABS[(i + dir + TABS.length) % TABS.length][0], '[aria-selected=true]'); }

  // Element tab
  function lastTab() { var t = session('tab'); return t === 'styles' || t === 'settings' || t === 'add' ? t : 'element'; }
  function compName(el) { var c = el && el._manifestComponent; return c ? String(c).split('/').pop() : null; }
  function instanceOf(el) {
    var name = compName(el); if (!name) return null;
    var ids = [], mine = el.getAttribute('data-component');
    document.querySelectorAll('[data-component]').forEach(function (n) { var id = n.getAttribute('data-component'); if (compName(n) === name && ids.indexOf(id) < 0) ids.push(id); });
    return { name: name, nth: ids.indexOf(mine), count: ids.length };
  }
  // Dialogs, menus and sidebars: opened in place (and kept open) so what's inside can be selected and edited.
  var editPop = null;
  function popFor(el) {
    if (!el || el.nodeType !== 1) return null;
    if (el.hasAttribute('popover')) return el;
    var id = el.getAttribute('popovertarget') || el.getAttribute('x-dropdown') || '';
    var t = id && /^[\w-]+$/.test(id) ? document.getElementById(id) : null;
    if (t && t.hasAttribute('popover')) return t;
    var inner = el.querySelectorAll('[popover]');
    return inner.length === 1 ? inner[0] : null;
  }
  function popWord(p) { return p.tagName === 'DIALOG' ? 'dialog' : p.tagName === 'MENU' ? 'menu' : /^(NAV|ASIDE)$/.test(p.tagName) ? 'sidebar' : 'popup'; }
  function openEditPop(p) {
    if (!p || p === editPop) return;
    closeEditPop();
    if (active) commit();
    try { if (p.matches(':popover-open')) p.hidePopover(); } catch (e) { }
    p._pePopover = p.getAttribute('popover');
    p.setAttribute('popover', 'manual');
    try { p.showPopover(); } catch (e) { p.setAttribute('popover', p._pePopover); delete p._pePopover; toast('This ' + popWord(p) + ' can\'t be opened here. Ask in chat to change it.', true); return; }
    editPop = p;
    // The bar joins the top layer after the popup, so it stays above it.
    try { host.setAttribute('popover', 'manual'); host.showPopover(); } catch (e) { }
    closePanel(); select(p);
    toast('The ' + popWord(p) + ' stays open while you edit it. Click outside it to close it.');
  }
  function closeEditPop() {
    var p = editPop; if (!p) return;
    editPop = null;
    try { p.hidePopover(); } catch (e) { }
    if (p._pePopover != null) p.setAttribute('popover', p._pePopover); delete p._pePopover;
    try { if (host.matches(':popover-open')) host.hidePopover(); } catch (e) { }
    host.removeAttribute('popover');
  }
  // Deleting a component asks twice: the first click arms the button for a few seconds.
  function deleteComp(name, b) {
    if (!name) { var r = instanceOf(panelEl || sel); name = r && r.name; }
    if (!name) return;
    if (b && b.getAttribute('data-armed') !== '1') {
      b.setAttribute('data-armed', '1'); var lab = b.querySelector('span') || b, was = lab.textContent;
      if (!b.classList.contains('tdel')) lab.textContent = 'Click again to delete';
      toast('Click again to delete the ' + nice(name) + ' component. Its copies stay on their pages as ordinary elements.');
      setTimeout(function () { b.removeAttribute('data-armed'); if (!b.classList.contains('tdel')) lab.textContent = was; }, 4000);
      return;
    }
    if (active) commit();
    Promise.resolve(copyPending).catch(function () { }).then(function () { return post('/__edit/component', { op: 'delete', name: name }); }).then(function (res) {
      if (res.status !== 'written') { toast(res.reason || 'Not deleted.', true); return; }
      hush(res.files); dropComponentCache(name);
      remember({ kind: 'struct', id: res.undo, label: 'components/' + name + '.html' });
      session('notice', 'The ' + nice(name) + ' component was deleted' + (res.copies ? '. Its copies are now ordinary elements on their pages.' : '.'));
      location.reload();
    }, function (e) { toast(serverError(e), true); });
  }
  function copyRoot(el) { var r = ownerRoot(el); return r && r.getAttribute('data-component') && instanceOf(r) && instanceOf(r).nth >= 0 ? r : null; }
  function copyContent(op) {
    var r = copyRoot(panelEl || sel); if (!r) return;
    if (active) commit();
    var body = { op: op, instance: instanceOf(r), page: location.pathname };
    Promise.resolve(copyPending).catch(function () { }).then(function () { return post('/__edit/copy', body); }).then(function (res) {
      if (res.status === 'noop') { toast(res.reason || 'Nothing to change.'); return; }
      if (res.status !== 'written') { toast(res.reason || 'Not changed.', true); return; }
      hush(res.files); dropComponentCache(res.component);
      session('notice', op === 'apply' ? 'This copy\'s content is now the component\'s, for every copy.' : 'This copy shows the component\'s content again.');
      location.reload();
    }, function (e) { toast(serverError(e), true); });
  }
  function item(act, label, keys, off, cls) { return '<button class="it' + (cls ? ' ' + cls : '') + '" role="menuitem" data-act="' + act + '"' + (off ? ' disabled' : '') + '><span>' + esc(label) + '</span>' + (keys ? '<kbd>' + keys + '</kbd>' : '') + '</button>'; }
  // A component copy: change just this copy, or the component and so every copy.
  function copyScope() { return session('copyScope') || 'component'; }
  function scopeBar(el, tab) {
    var inst = instanceOf(el), r = !inst && ownerRoot(el), name = inst ? inst.name : r && r.getAttribute('data-component') && compName(r);
    if (inst) return '<div class="scope"><span>' + esc(nice(inst.name)) + ' component</span><span class="seg">' + [['copy', 'This copy'], ['component', 'Every copy']].map(function (k) { return '<button data-act="scope" data-v="' + k[0] + '" aria-pressed="' + (copyScope() === k[0]) + '">' + k[1] + '</button>'; }).join('') + '</span></div>';
    return name && tab === 'styles' ? '<div class="scope"><span>Part of the ' + esc(nice(name)) + ' component, so styles change every copy.</span></div>' : '';
  }
  function compBlur() { var i = panel.querySelector('[name=cname]'); if (panelForm !== 'component' || !i || panel.hidden) return; if (i.value.trim()) { compBlurred = true; panelAct('make', i); compBlurred = false; } else { panelForm = null; showTab('element'); } }
  var compBlurred = false;
  function slug(s) { return String(s).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'block'; }
  function elementTab(el) {
    if (isPage(el)) return item('child', 'Select first child', RET, !firstChild(el)) + item('unselect', 'Unselect', 'Esc') + item('source', 'Open source file') + '<hr>' + item('ppages', 'Edit pages', PAGES_KEY) + item('players', 'Edit layers', LAYERS_KEY) + item('ptheme', 'Edit theme', THEME_KEY);
    var par = upOf(el), inst = instanceOf(el), lock = lockedRoot(el), own = lock === el;
    return item('parent', 'Select parent', 'Esc', !par) +
      (labelled(el) ? item('child', 'Select the field', RET, !!lock) : isText(el) ? '' : item('child', 'Select first child', RET, !!lock || !firstChild(el))) +
      item('source', inst || ownerRoot(el) ? 'Open component file' : 'Open source file') + '<hr>' +
      item('duplicate', 'Duplicate', MOD + 'D', !!lock) + item('copy', 'Copy', MOD + 'C') + item('code', 'Copy code') + item('cut', 'Cut', MOD + 'X', !!lock) +
      item('paste', 'Paste after', MOD + 'V', !!lock || !session('clip')) + '<hr>' +
      item('up', 'Move up', '', !!lock) + item('down', 'Move down', '', !!lock) + '<hr>' +
      (popFor(el) ? (editPop === popFor(el) ? item('pop-close', 'Close ' + popWord(editPop)) : item('pop-open', 'Open ' + popWord(popFor(el)) + ' to edit')) + '<hr>' : '') +
      (inst ? item('detach', 'Detach this copy', '', !!lock) : panelForm === 'component' ? '<div class="it inl" data-tip="Saved as its own file in components/. Copies you place later all share it."><input class="nmin" type="text" name="cname" value="' + esc(slug(labelOf(el))) + '" aria-label="Component name" spellcheck="false" autocomplete="off"></div>' : item('component', 'Make component', '', !!lock)) +
      (inst ? item('comp-del', 'Delete component', '', !!lock, 'danger') : '') +
      (copyRoot(el) ? item('copy-apply', 'Use this copy\'s content everywhere', '', !!lock) + item('copy-reset', 'Restore the original content', '', !!lock) : '') +
      item('lock', own ? 'Unlock' : 'Lock', SHIFT + MOD + 'L', !!lock && !own) + '<hr>' +
      item('delete', inst ? 'Delete this copy' : 'Delete', MAC ? '⌫' : 'Del', !!lock, 'danger');
  }

  // Lock or unlock: an attribute in the source (a component copy's own tag), shown at once.
  function toggleLock(el) {
    el = el || sel; if (!el || isPage(el)) return;
    var lock = lockedRoot(el);
    if (lock && lock !== el) { toast('Something around this is locked. Select it to unlock.'); return; }
    if (active) commit();
    if (popState) closePop(true);
    var on = !lock, inst = instanceOf(el), body = Object.assign(identity(el), { op: 'lock', locked: on });
    if (inst) body.instance = inst;
    post('/__edit/structure', body).then(function (res) {
      if (res.status === 'noop') return;
      if (res.status !== 'written') { toast(res.reason || 'Not changed.', true); return; }
      quiet[res.file] = Date.now() + 4000;
      var m = { tag: body.tag, match: body.match, set: { 'data-locked': on ? '' : null } };
      if (inst || !res.component) { quiet[res.file] = Date.now() + 4000; setAttrs(el, m.set); } else attrApplied(res, m, null);
      domUndo[res.undo] = { back: function () { setAttrs(el, { 'data-locked': on ? null : '' }); }, fwd: function () { setAttrs(el, { 'data-locked': on ? '' : null }); } };
      remember({ kind: 'struct', id: res.undo, label: res.file });
      select(null); select(el);
      if (!panel.hidden) showTab(panelTab);
    }, function (e) { toast(serverError(e).replace('Not saved', 'Not changed'), true); });
  }

  // Structural edits change the files, then the page reloads (undo history and the mode survive it).
  function structure(op, el, extra, local) {
    el = el || sel; if (!el) return;
    if (isPage(el) && !(op === 'insert' && extra && extra.where === 'inside')) { toast('The page itself can\'t be copied, moved, or deleted. Select an element on it first.'); return; }
    if (lockedRoot(el) && op !== 'copy') { toast('This is locked. Unlock it to change it.'); return; }
    if (active) commit();
    if (popState) savePop();
    var inst = instanceOf(el), body = Object.assign(identity(el), { op: op }, extra || {});
    if (inst && op !== 'component' && !(op === 'insert' && body.where === 'inside')) body.instance = inst;
    if (op === 'paste') { body.clip = session('clip'); if (!body.clip) { toast('Nothing to paste. Copy or cut something first.'); return; } }
    var clip = function (res) { if (!res.clip) return; session('clip', res.clip); if (navigator.clipboard) navigator.clipboard.writeText(res.markup).catch(function () { }); };
    if (op !== 'copy') busyUntil = Date.now() + 5000;
    return post('/__edit/structure', body).then(function (res) {
      busyUntil = 0;
      if (res.status === 'ok') { clip(res); closePanel(); toast('Copied. Select something and press ' + MOD + 'V to paste after it.'); return; }
      if (res.status !== 'written') { toast(res.reason || 'Not changed.', true); return false; }
      clip(res);
      if (res.also) hush([res.also]);
      if (res.stylesheet && !document.querySelector('link[href="' + CSS.escape(res.stylesheet) + '"]')) { var ln = document.createElement('link'); ln.rel = 'stylesheet'; ln.href = res.stylesheet; document.head.appendChild(ln); }
      remember({ kind: 'struct', id: res.undo, label: res.created || res.file });
      var text = op === 'cut' ? 'Cut. Select something and press ' + MOD + 'V to paste it after.' : null;
      if (op === 'insert' || op === 'retag') closePanel();
      var shown = inPlace(op, el, res, local, body), du = domUndo[res.undo];
      if (shown && res.component && du) domUndo[res.undo] = { back: function () { forget(res.component); du.back(); }, fwd: function () { forget(res.component); du.fwd(); } };
      if (shown) { hush([res.file, res.created]); if (text) toast(text); if (local && local.then) local.then(shown); return; }
      if (text) session('notice', { text: text });
      location.reload();
    }, function (e) { busyUntil = 0; toast(serverError(e).replace('Not saved', 'Not changed'), true); return false; });
  }

  // Changes the page shows without reloading. In a component's file they're made in every copy of it.
  function sameTag(n, tag) { return !!n && !!tag && (n.tagName.toLowerCase() === tag || (/^x-/.test(tag) && compName(n) === tag.slice(2))); }
  // A copy of a component with several top-level elements: they move together, so the page reloads.
  function multiRoot(n) {
    var id = n && n.getAttribute && n.getAttribute('data-component');
    return !!id && compName(n) && document.querySelectorAll('[data-component="' + CSS.escape(id) + '"]').length > 1;
  }
  // The same element in each copy of its component, by its place under the copy's top; null when a copy differs.
  function copiesOf(el) {
    var chain = [el], r = el.parentElement;
    while (r && r !== document.body && !r._manifestComponent) { chain.unshift(r); r = r.parentElement; }
    if (!r || !r._manifestComponent) return [el];
    var name = compName(r), id = r.getAttribute('data-component'); if (!id) return null;
    // Copies drawn from a list or a condition can differ in shape, and unnamed copies can't be found: reload instead.
    if (chain.some(function (n) { return Array.prototype.some.call(n.parentElement.children, function (c) { return c.tagName === 'TEMPLATE'; }); })) return null;
    if (Array.prototype.some.call(document.body.querySelectorAll('*'), function (n) { return n._manifestComponent && compName(n) === name && !n.hasAttribute('data-component'); })) return null;
    var groups = {}, ids = [];
    document.querySelectorAll('[data-component]').forEach(function (n) { if (compName(n) !== name) return; var g = n.getAttribute('data-component'); if (!groups[g]) { groups[g] = []; ids.push(g); } groups[g].push(n); });
    var ri = groups[id] ? groups[id].indexOf(r) : -1; if (ri < 0) return null;
    var path = chain.map(function (n) { return Array.prototype.indexOf.call(n.parentElement.children, n); }), out = [];
    for (var i = 0; i < ids.length; i++) {
      if (ids[i] === id) { out.push(el); continue; }
      var t = groups[ids[i]][ri];
      for (var j = 0; t && j < path.length; j++) { t = t.children[path[j]]; if (t && t.tagName !== chain[j].tagName) t = null; }
      if (!t) return null;
      out.push(t);
    }
    return out;
  }
  function forget(name) { var L = window.ManifestComponentsLoader; if (L) { if (L.cache) delete L.cache[name]; if (L._raw) delete L._raw[name]; } }
  // New component copies get an id like the page's own, so later edits reach them too.
  var minted = 0;
  function mount(n) {
    var P = window.ManifestComponentsProcessor, top = null; if (!P) return null;
    [n].concat(Array.prototype.slice.call(n.querySelectorAll('*'))).forEach(function (x) {
      if (!/^X-/.test(x.tagName) || x.hasAttribute('data-processed') || x.hasAttribute('data-pre-rendered')) return;
      var id = x.tagName.slice(2).toLowerCase() + '-edit-' + (++minted); if (x === n) top = id;
      P.processComponent(x, id);
    });
    return top;
  }
  function fresh(markup) { var t = document.createElement('template'); t.innerHTML = String(markup || '').trim(); return t.content.childNodes.length === 1 && t.content.firstElementChild || null; }
  function inPlace(op, el, res, extra, body) {
    extra = extra || {};
    if (res.templated || multiRoot(el) || op === 'move' && extra.where !== 'inside' && multiRoot(extra.el)) return false;
    var markup = res.markup;
    if (res.component && markup && /\$modify\(/.test(markup)) return false;
    var els = res.component ? copiesOf(el) : [el]; if (!els) return false;
    if (res.component) forget(res.component);
    var me = els.indexOf(el), unsel = function () { if (sel && !sel.isConnected) select(null); };
    if (op === 'blocks') {
      if (res.component) return false;
      var bt = document.createElement('template'); bt.innerHTML = markup || '';
      var nodes = Array.prototype.slice.call(bt.content.children), para = res.after ? fresh(res.after) : null, list = el.parentNode, lnext = list.nextSibling, lhome = list.parentNode, spot = el.nextSibling;
      if (res.after && !para) return false;
      var go = function () {
        if (res.whole) { lhome.insertBefore(para, list); list.remove(); return; }
        nodes.forEach(function (x) { list.insertBefore(x, el); }); el.remove();
        if (para) lhome.insertBefore(para, list.nextSibling);
      };
      var undo = function () {
        if (res.whole) { lhome.insertBefore(list, para); para.remove(); }
        else { if (para) para.remove(); list.insertBefore(el, nodes[0] || spot); nodes.forEach(function (x) { x.remove(); }); }
        select(el);
      };
      go(); domUndo[res.undo] = { back: undo, fwd: function () { go(); unsel(); } };
      return { nodes: nodes, para: para };
    }
    if (op === 'indent' || op === 'outdent' || op === 'join' || op === 'outer' || op === 'label' || op === 'redirect' || op === 'linkbutton') {
      if (res.component || res.region == null || !extra.outer) return false;
      var old = extra.outer, rt = document.createElement('template'); rt.innerHTML = res.region;
      var made = Array.prototype.slice.call(rt.content.childNodes), elsOnly = made.filter(function (x) { return x.nodeType === 1; });
      if (!elsOnly.length || !old.isConnected) return false;
      var swapIn = function () { made.forEach(function (x) { old.parentNode.insertBefore(x, old); }); old.remove(); };
      var swapOut = function () { made[0].parentNode.insertBefore(old, made[0]); made.forEach(function (x) { x.remove(); }); };
      swapIn();
      if (window.Alpine && Alpine.initTree) elsOnly.forEach(function (x) { if (op === 'outer' || op === 'label' || op === 'redirect' || op === 'linkbutton' || x.querySelector('[x-icon]')) Alpine.initTree(x); });
      domUndo[res.undo] = { back: function () { swapOut(); select(el); }, fwd: function () { swapIn(); unsel(); } };
      return { nodes: elsOnly };
    }
    if (op === 'delete' || op === 'cut') {
      var at = els.map(function (n) { return [n.parentNode, n.nextSibling]; });
      var gone = function () { closePanel(); els.forEach(function (n) { n.remove(); }); unsel(); };
      gone();
      domUndo[res.undo] = { back: function () { els.forEach(function (n, i) { at[i][0].insertBefore(n, at[i][1]); }); select(el); }, fwd: gone };
      return true;
    }
    if (op === 'up' || op === 'down') {
      var os = els.map(function (n) { return op === 'up' ? n.previousElementSibling : n.nextElementSibling; });
      if (os.some(function (o) { return !sameTag(o, res.sib) || multiRoot(o); })) return false;
      var swap = function (up) { els.forEach(function (n, i) { var o = os[i]; if (up) o.parentNode.insertBefore(n, o); else o.parentNode.insertBefore(o, n); }); };
      swap(op === 'up'); placeChip(); placePanel();
      domUndo[res.undo] = { back: function () { swap(op !== 'up'); select(el); }, fwd: function () { swap(op === 'up'); select(el); } };
      return true;
    }
    if (op === 'move') {
      var ts = res.component ? copiesOf(extra.el) : [extra.el]; if (!ts || ts.length !== els.length) return false;
      var from = els.map(function (n) { return [n.parentNode, n.nextSibling]; }), where = extra.where;
      var put = function () { els.forEach(function (n, i) { var t = ts[i]; if (where === 'before') t.parentNode.insertBefore(n, t); else if (where === 'after') t.parentNode.insertBefore(n, t.nextSibling); else t.appendChild(n); }); select(el); };
      put();
      domUndo[res.undo] = { back: function () { els.forEach(function (n, i) { from[i][0].insertBefore(n, from[i][1]); }); select(el); }, fwd: put };
      return true;
    }
    if (!/^(insert|duplicate|paste|retag|component)$/.test(op)) return false;
    var made = els.map(function () { return fresh(markup); });
    if (made.some(function (m) { return !m; })) return false;
    var replace = op === 'retag' || op === 'component', w = op === 'insert' ? body.where : 'after';
    var place = function (n, nodes) {
      if (replace) { nodes.forEach(function (x) { n.parentNode.insertBefore(x, n); }); n.remove(); }
      else if (w === 'before') nodes.forEach(function (x) { n.parentNode.insertBefore(x, n); });
      else if (w === 'inside') nodes.forEach(function (x) { n.appendChild(x); });
      else { var nx = n.nextSibling; nodes.forEach(function (x) { n.parentNode.insertBefore(x, nx); }); }
    };
    // What a made node is now: itself, or the copy a component placeholder turned into.
    var orig = els.map(function (n) { return [n.parentNode, n.nextSibling]; });
    var ids = made.map(function (m, i) { place(els[i], [m]); return mount(m); });
    var now = function (i) { var m = made[i]; return m.isConnected || !ids[i] ? [m] : Array.prototype.slice.call(document.querySelectorAll('[data-component="' + ids[i] + '"]')); };
    var held = [];
    var mine = made[me];
    if (/^X-/.test(mine.tagName)) select(null); else select(mine);
    domUndo[res.undo] = {
      back: function () {
        closePanel();
        held = els.map(function (n, i) {
          var xs = now(i), first = xs[0];
          if (replace) { if (first && first.parentNode) first.parentNode.insertBefore(n, first); else orig[i][0].insertBefore(n, orig[i][1] && orig[i][1].parentNode === orig[i][0] ? orig[i][1] : null); }
          xs.forEach(function (x) { x.remove(); }); return xs;
        });
        if (replace) select(el); else unsel();
      },
      fwd: function () { closePanel(); els.forEach(function (n, i) { place(n, held[i] || []); }); unsel(); var m = held[me] && held[me][0]; if (m && m.isConnected) select(m); }
    };
    return mine;
  }

  // Dragging a selected element moves it: a line shows where it goes.
  var press = null, drag = null, dropLine;
  var HOLDS = /^(P|H[1-6]|A|BUTTON|SPAN|LABEL|IMG|SVG|STRONG|EM|B|I|SMALL|CODE|INPUT|SELECT|TEXTAREA|HR|BR|PICTURE|VIDEO|AUDIO|IFRAME|CANVAS)$/;
  function holds(t) { return !SKIP.test(t.tagName) && !HOLDS.test(t.tagName) && !isText(t) && !lockedRoot(t); }
  // Which file an element is written in: its component, or the page.
  function fileKey(n) { for (var p = n.parentElement; p; p = p.parentElement) if (p._manifestComponent) return compName(p); return 'page'; }
  function sideBySide(t) {
    var r = t.getBoundingClientRect(), o = t.previousElementSibling || t.nextElementSibling;
    while (o && !visible(o)) o = o === t.previousElementSibling ? null : o.nextElementSibling;
    if (o) { var q = o.getBoundingClientRect(); return Math.abs(q.top - r.top) < Math.min(r.height, q.height) / 2 && Math.abs(q.left - r.left) > 1; }
    var cs = t.parentElement && getComputedStyle(t.parentElement);
    return !!cs && /flex/.test(cs.display) && /^row/.test(cs.flexDirection);
  }
  function dropAt(x, y) {
    var hit = document.elementFromPoint(x, y), t = pickAt(hit) || (hit === document.body || hit === document.documentElement ? document.body : null), el = drag.el;
    if (t && t.closest('[data-locked]') && lockedRoot(t) !== t) t = lockedRoot(t);
    var dragged = function (n) { return drag.group ? drag.group.some(function (m) { return m.contains(n); }) : el.contains(n); };
    if (!t || dragged(t)) return null;
    var lf = leafAt(t); if (lf && lf !== t && lf.contains(t)) t = lf;
    var near = function (c) { var b = c.getBoundingClientRect(); return Math.hypot(Math.max(b.left - x, 0, x - b.right), Math.max(b.top - y, 0, y - b.bottom)); };
    // Over a container's own gaps, the nearest element in it is the spot, including the container the dragged element sits in.
    if (holds(t) || isPage(t)) {
      var kids = Array.prototype.filter.call(t.children, function (c) { return visible(c) && !(drag.group ? drag.group.indexOf(c) >= 0 : c === el) && !/^(SCRIPT|STYLE|TEMPLATE)$/.test(c.tagName); });
      var key = t._manifestComponent ? compName(t) : fileKey(t);
      if (!kids.length && !t.contains(el)) return key === fileKey(el) || (el._manifestComponent && key === 'page') ? { el: t, where: 'inside', key: key } : null;
      if (kids.length) t = kids.sort(function (a, b) { return near(a) - near(b); })[0];
    }
    if (fileKey(t) !== fileKey(el)) return null;
    var r = t.getBoundingClientRect(), row = sideBySide(t);
    return { el: t, where: (row ? x < r.left + r.width / 2 : y < r.top + r.height / 2) ? 'before' : 'after', row: row };
  }
  function showBox(box, n) {
    if (!n || n === document.documentElement) { box.hidden = true; return; }
    var r = isPage(n) ? { left: 0, top: 0, width: innerWidth, height: innerHeight } : n.getBoundingClientRect(), st = box.style;
    box.hidden = false; st.left = r.left + 'px'; st.top = r.top + 'px'; st.width = r.width + 'px'; st.height = r.height + 'px';
  }
  function showDrop(d) {
    drag.to = d; setTarget(d && d.where === 'inside' ? d.el : null);
    showBox(intoBox, d && (d.where === 'inside' ? d.el : d.el.parentElement));
    if (!d || d.where === 'inside') { dropLine.hidden = true; return; }
    var r = d.el.getBoundingClientRect(), st = dropLine.style, at = d.where === 'before';
    dropLine.hidden = false;
    if (d.row) { st.left = (at ? r.left : r.right) - 1.5 + 'px'; st.top = r.top + 'px'; st.width = '3px'; st.height = r.height + 'px'; }
    else { st.left = r.left + 'px'; st.top = (at ? r.top : r.bottom) - 1.5 + 'px'; st.width = r.width + 'px'; st.height = '3px'; }
  }
  function startDrag(el, group) {
    if (active) commit();
    if (group && multi) {
      var k = fileKey(multi[0]);
      if (multi.some(function (m) { return lockedRoot(m); })) { press = null; toast('One of these is locked. Unlock it to change it.'); return; }
      if (multi.some(function (m) { return fileKey(m) !== k; })) { press = null; toast('Moving between a component and the page isn\'t possible here. Ask your AI to move them.'); return; }
    } else { group = false; if (el !== sel) select(el); }
    if (group && outer(multi).length < 2) { el = outer(multi)[0]; group = false; select(el); }
    closePanel(); hideChip(); showGap(null); if (gFrame) gFrame.hidden = true;
    drag = { el: el, to: null, group: group ? outer(multi) : null };
    (drag.group || [el]).forEach(function (m) { m.setAttribute('data-preview-edit-dragging', ''); }); document.documentElement.setAttribute('data-preview-dragging', '');
  }
  function endDrag(drop) {
    var d = drag; drag = null; if (!d) return;
    (d.group || [d.el]).forEach(function (m) { m.removeAttribute('data-preview-edit-dragging'); }); document.documentElement.removeAttribute('data-preview-dragging');
    dropLine.hidden = true; intoBox.hidden = true; setTarget(null);
    if (d.group) {
      if (!multi) return;
      if (!drop || !d.to) { groupChip(); return; }
      var gt = identity(d.to.el), gi = d.to.where !== 'inside' && instanceOf(d.to.el); if (gi) gt.instance = gi;
      groupOp('move', { target: gt, where: d.to.where, at: d.to.el });
      return;
    }
    if (!drop || !d.to) { if (d.el === sel) showChip(d.el); else select(d.el); return; }
    var t = d.to.el, inst = instanceOf(d.el), tinst = d.to.where !== 'inside' && instanceOf(t), target = identity(t);
    if (tinst) target.instance = tinst;
    structure('move', d.el, { target: target, where: d.to.where }, { el: t, where: d.to.where });
  }

  // A + between elements, where the pointer is near the gap, and in the middle of an empty container: it opens the add list there.
  var SKIPKID = /^(SCRIPT|STYLE|TEMPLATE|LINK|META|NOSCRIPT|PREVIEW-EDIT-BAR)$/;
  function kidsOf(n) { return Array.prototype.filter.call(n.children, function (c) { return !SKIPKID.test(c.tagName) && !c.hasAttribute('data-preview-edit-ui') && visible(c); }); }
  // Holds other elements, as written: not text, a component's tag or a list filled from data.
  function canHold(n) {
    if (isPage(n)) return true;
    if (SKIP.test(n.tagName) || HOLDS.test(n.tagName) || /-/.test(n.tagName) || n.closest('template,svg,math') || codeBlock(n)) return false;
    var block = Array.prototype.some.call(n.children, function (c) { return !INLINE.test(c.tagName); });
    return block || !/\S/.test(n.textContent);
  }
  // A copy a data list or a condition shows (Alpine's own record of what each template made): not written in the source.
  function rendered(el) {
    var p = el.parentElement; if (!p) return false;
    return Array.prototype.some.call(p.children, function (t) {
      if (t.tagName !== 'TEMPLATE') return false;
      if (t._x_currentIfEl === el) return true;
      var l = t._x_lookup; if (!l) return false;
      if (typeof l.forEach === 'function' && typeof l.get === 'function') { var hit = false; l.forEach(function (v) { if (v === el) hit = true; }); return hit; }
      return Object.keys(l).some(function (k) { return l[k] === el; });
    });
  }
  function inData(n) { for (var a = n; a && a !== document.body; a = a.parentElement) if (rendered(a)) return true; return false; }
  function sameLine(a, b) { return Math.abs(a.top - b.top) < Math.min(a.height, b.height) / 2; }
  function sib(el, dir) {
    for (var o = dir < 0 ? el.previousElementSibling : el.nextElementSibling; o; o = dir < 0 ? o.previousElementSibling : o.nextElementSibling)
      if (!SKIPKID.test(o.tagName) && !o.hasAttribute('data-preview-edit-ui') && visible(o)) return o;
    return null;
  }
  function flexRow(p) { var cs = p && getComputedStyle(p); return !!cs && /flex/.test(cs.display) && /^row/.test(cs.flexDirection); }
  // Where a new element goes beside this one: the middle of its ending edge (or starting edge, for before), in its flow.
  function spot(el, where) {
    var r = el.getBoundingClientRect(), p = sib(el, -1), nx = sib(el, 1), pr = p && p.getBoundingClientRect(), nr = nx && nx.getBoundingClientRect();
    var row = !!(pr && sameLine(pr, r)) || !!(nr && sameLine(nr, r)) || (!p && !nx && flexRow(el.parentElement));
    var q = where === 'after' ? nr : pr, line;
    if (row) line = where === 'after' ? (q && sameLine(q, r) && q.left >= r.right ? (r.right + q.left) / 2 : r.right) : (q && sameLine(q, r) && q.right <= r.left ? (q.right + r.left) / 2 : r.left);
    else line = where === 'after' ? (q && q.top >= r.bottom ? (r.bottom + q.top) / 2 : r.bottom) : (q && q.bottom <= r.top ? (q.bottom + r.top) / 2 : r.top);
    var lo = row ? r.top : r.left, hi = row ? r.bottom : r.right;
    return { el: el, where: where, row: row, line: line, lo: lo, hi: hi, x: row ? line : (lo + hi) / 2, y: row ? (lo + hi) / 2 : line };
  }
  function addable(el) { return !!el && !isPage(el) && !lockedRoot(el) && !inData(el); }
  // The pointer is close to where a new element would go beside this one: just inside its edge, or in the gap past it.
  function nearSlot(e, where, x, y) {
    var r = e.getBoundingClientRect(); if (!r.width && !r.height) return null;
    var g = spot(e, where), along = g.row ? x : y, cross = g.row ? y : x, size = g.row ? r.width : r.height;
    if (cross < g.lo || cross > g.hi) return null;
    var z = Math.min(14, Math.max(5, size / 4)), edge = where === 'after' ? (g.row ? r.right : r.bottom) : (g.row ? r.left : r.top);
    var past = g.line !== edge ? Math.abs(2 * g.line - edge - edge) : 6;
    return (where === 'after' ? along >= edge - z && along <= edge + past : along <= edge + z && along >= edge - past) ? g : null;
  }
  function slotOf(e, x, y) {
    if (!visible(e)) return null;
    var g = nearSlot(e, 'after', x, y), p;
    if (!g) { g = nearSlot(e, 'before', x, y); if (g && (p = sib(e, -1)) && addable(p)) g = null; }
    if (!g || !(isPage(e.parentElement) || canHold(e.parentElement)) || lockedRoot(e.parentElement) && !isPage(e.parentElement) || !addable(e) || !fitsAny(e.parentElement)) return null;
    return g;
  }
  function gapAt(x, y, t) {
    if (!t || t.nodeType !== 1 || t === host) return null;
    var n = t.closest('svg') ? t.closest('svg').parentElement : t;
    if (n === document.documentElement) n = document.body;
    var lf = leafAt(n); if (lf) n = lf;
    var own = n === t || (isPage(n) && t === document.documentElement);
    if (own && canHold(n)) {
      if (lockedRoot(n) || inData(n)) return null;
      var kids = kidsOf(n);
      if (!kids.length) {
        if (n.textContent.trim() || instanceOf(n) || (!isPage(n) && getComputedStyle(n).backgroundImage !== 'none')) return null;
        var b = isPage(n) ? { left: 0, top: 0, right: innerWidth, bottom: innerHeight - floor() } : n.getBoundingClientRect();
        if (b.right - b.left < 24 || b.bottom - b.top < 20 || !fitsAny(n)) return null;
        return { el: n, where: 'inside', x: (b.left + b.right) / 2, y: (b.top + b.bottom) / 2 };
      }
      // In the gap between its elements, or just past one.
      var best = 0, bd = Infinity;
      kids.forEach(function (c, i) { var r = c.getBoundingClientRect(), d = Math.hypot(Math.max(r.left - x, 0, x - r.right), Math.max(r.top - y, 0, y - r.bottom)); if (d < bd) { bd = d; best = i; } });
      for (var k = Math.max(0, best - 1); k <= Math.min(kids.length - 1, best + 1); k++) { var gk = listFree(slotOf(kids[k], x, y)); if (gk) return gk; }
    }
    // The innermost element whose edge is close.
    for (var e = n; e && !isPage(e); e = e.parentElement) { var ge = listFree(slotOf(e, x, y)); if (ge) return ge; }
    return null;
  }
  // A list is one block: its items are added with Return, so no + inside it.
  function listFree(g) { if (!g) return null; var lw = g.el.closest('label'); if (lw && labelled(lw) && !(sel && sel !== lw && lw.contains(sel)) && (lw !== g.el || g.where === 'inside')) return null; var li = g.el.closest('li'); return li && textItem(li) || g.where === 'inside' && /^(UL|OL)$/.test(g.el.tagName) && textItem(g.el.firstElementChild) ? null : g; }
  // A text list is one block: it's hovered and picked whole, and its items are typed in directly.
  function listOf(el) { var li = el && el.closest && el.closest('li'); return li && textItem(li) ? outerList(li) : null; }
  function hoverAt(t) { var el = pickAt(t); return textAt(t, el) || listUnit(el); }
  function listUnit(el) {
    var o = listOf(el); if (!o || lockedRoot(el)) return el;
    return active && o.contains(active.el) ? null : o;
  }
  // A list of text, not one used for navigation or cards.
  function textItem(li) { return !!li && proseItem(li) && !li.querySelector('div,section,article,header,footer,aside,nav,h1,h2,h3,h4,h5,h6,p,figure,img,picture,video,form,table,button,input,select,textarea'); }
  function showGap(g) {
    if (g && gap && g.el === gap.el && g.where === gap.where && g.x === gap.x && g.y === gap.y && g.line === gap.line && g.lo === gap.lo && g.hi === gap.hi) return;
    if (!g && !gap) return;
    gap = g;
    if (!g) { plusBtn.hidden = true; gapLine.hidden = true; return; }
    plusBtn.hidden = false; plusBtn.style.left = g.x - 10 + 'px'; plusBtn.style.top = g.y - 10 + 'px';
    plusBtn.title = plusBtn.ariaLabel = g.where === 'inside' ? 'Add inside' : g.where === 'before' ? 'Add before this ' + labelOf(g.el).toLowerCase() : 'Add after this ' + labelOf(g.el).toLowerCase();
    if (g.where === 'inside') { gapLine.hidden = true; return; }
    var st = gapLine.style; gapLine.hidden = false;
    if (g.row) { st.left = g.line - 1 + 'px'; st.top = g.lo + 'px'; st.width = '2px'; st.height = g.hi - g.lo + 'px'; }
    else { st.left = g.lo + 'px'; st.top = g.line - 1 + 'px'; st.width = g.hi - g.lo + 'px'; st.height = '2px'; }
  }
  var gapFrame = 0, gapEv = null;
  function dropGap() { if (gapFrame) cancelAnimationFrame(gapFrame); gapFrame = 0; showGap(null); }
  function queueGap(e) {
    gapEv = e;
    if (!gapFrame) gapFrame = requestAnimationFrame(function () {
      gapFrame = 0; var v = gapEv;
      showGap(mode && !barHidden && !press && !drag && !coding && !adding && !(active && active.el.contains(v.target)) ? gapAt(v.clientX, v.clientY, v.target) : null);
    });
  }
  // The add list on its own, by the +: what's chosen goes there.
  function openAdd() {
    var g = gap; if (!g || !g.el.isConnected) return;
    if (active) commit();
    if (popState) savePop();
    closePanel(); hub(null); fmenu.hidden = true; openFmt(false);
    var r = g.el.getBoundingClientRect();
    panelEl = g.el; panelForm = null; addWhere = g.where; adding = true; panelH = 380;
    panelSide = isPage(g.el) && g.where === 'inside' ? { dx: g.x - 180, dy: g.y + 16 } : { dx: g.x - 180 - r.left, dy: g.y + 16 - r.top };
    if (isPage(g.el)) panelSide.fixed = true;
    showGap(null);
    showTab('add');
  }

  // The Add tab: the project's components, Manifest's elements and every HTML element. Swapping uses the same list.
  var addWhere = 'after';
  function components() { return (info && info.components) || []; }
  function addTab(el) {
    var page = isPage(el), inside = (page || holds(el)) && !instanceOf(el), swap = swappable(el);
    if (page) addWhere = 'inside';
    else if (addWhere === 'inside' && !inside || addWhere === 'replace' && !swap) addWhere = 'after';
    if (adding) return '<div class="sh"><label class="cbx">' + svg('search', 14) + '<input type="search" name="q" placeholder="Search elements…" spellcheck="false" autocomplete="off" aria-label="Search elements"></label></div>' +
      '<div class="list" role="menu"></div><input type="file" name="addimage" accept="' + MEDIA.image + '" hidden>';
    var seg = function (v, label, off) { return '<button data-act="where" data-v="' + v + '" aria-pressed="' + (addWhere === v) + '" title="' + label + '" aria-label="' + label + '"' + (off ? ' disabled' : '') + '>' + svg(v, 14) + '</button>'; };
    return '<div class="sh"><label class="cbx">' + svg('search', 14) + '<input type="search" name="q" placeholder="' + WHERE_HINT[addWhere] + '" spellcheck="false" autocomplete="off" aria-label="Search elements">' +
      (page ? '' : '<span class="seg" role="group" aria-label="Where">' + seg('before', 'Add before') + seg('after', 'Add after') + seg('inside', 'Add inside', !inside) + seg('replace', 'Replace', !swap) + '</span>') + '</label></div>' +
      '<div class="list" role="menu"></div>' +
      '<input type="file" name="addimage" accept="' + MEDIA.image + '" hidden>';
  }
  // HTML's placement rules, as the server applies them: what can go in a parent.
  var ONLY_KIDS = { UL: /^li$/, OL: /^li$/, MENU: /^li$/, DL: /^(dt|dd|div)$/, TABLE: /^(caption|colgroup|thead|tbody|tfoot|tr)$/, THEAD: /^tr$/, TBODY: /^tr$/, TFOOT: /^tr$/, TR: /^(td|th)$/, COLGROUP: /^col$/, SELECT: /^(option|optgroup|hr)$/, OPTGROUP: /^option$/, DATALIST: /^option$/ };
  var ONLY_IN = { li: /^(UL|OL|MENU)$/, tr: /^(TABLE|THEAD|TBODY|TFOOT)$/, td: /^TR$/, th: /^TR$/, option: /^(SELECT|DATALIST|OPTGROUP)$/, summary: /^DETAILS$/, figcaption: /^FIGURE$/, legend: /^FIELDSET$/ };
  var TEXT_ONLY = /^(P|H[1-6]|PRE|SUMMARY|LEGEND|CAPTION|DT|FIGCAPTION|A|ABBR|B|BDI|BDO|BR|CITE|CODE|DATA|DEL|DFN|EM|I|INS|KBD|MARK|Q|S|SAMP|SMALL|SPAN|STRONG|SUB|SUP|TIME|U|VAR|WBR|BUTTON|LABEL)$/;
  var PHRASE = /^(a|abbr|b|bdi|bdo|br|cite|code|data|del|dfn|em|i|ins|kbd|mark|q|s|samp|small|span|strong|sub|sup|time|u|var|wbr|img|svg|input|select|textarea|button|label|picture|audio|video|iframe|canvas|meter|progress|output|template|slot)$/;
  function canPlace(parent, tag) {
    if (!tag) return true;
    tag = tag.toLowerCase();
    var only = parent && ONLY_KIDS[parent.tagName];
    if (only && !only.test(tag)) return false;
    if (ONLY_IN[tag] && !(parent && ONLY_IN[tag].test(parent.tagName))) return false;
    if (parent && TEXT_ONLY.test(parent.tagName) && !PHRASE.test(tag) && !/^x-/.test(tag)) return false;
    if (/^(a|button)$/.test(tag) && parent && parent.closest('a,button')) return false;
    if (parent && parent.closest('svg,math')) return false;
    return true;
  }
  function placeParent(el, where) { return where === 'inside' ? el : el.parentElement; }
  function fitsAny(parent) {
    var cat = info && info.elements; if (!cat) return true;
    return cat.items.some(function (m) { return canPlace(parent, m.tag); }) || components().some(function (c) { return canPlace(parent, 'x-' + c); });
  }
  var WHERE_HINT = { before: 'Add before…', after: 'Add after…', inside: 'Add inside…', replace: 'Replace with…' };
  var PHRASING = /^(A|ABBR|B|BDI|BDO|BR|CITE|CODE|DATA|DEL|DFN|EM|I|INS|KBD|MARK|Q|S|SAMP|SMALL|SPAN|STRONG|SUB|SUP|TIME|U|VAR|WBR|IMG|SVG|INPUT|SELECT|TEXTAREA|BUTTON|LABEL|PICTURE|AUDIO|VIDEO|IFRAME|CANVAS|METER|PROGRESS|OUTPUT|TEMPLATE)$/;
  function fillAdd(q) {
    var list = panel.querySelector('.pbody[data-tab=add] .list'), el = panelEl; if (!list || !el) return;
    var swap = addWhere === 'replace', act = swap ? 'retag' : 'ins', words = String(q || '').toLowerCase().split(/\s+/).filter(Boolean);
    var cat = (info && info.elements) || { groups: [], items: [] }, html = '';
    var full = !!el.innerHTML.trim() && !el.void, block = Array.prototype.some.call(el.querySelectorAll('*'), function (n) { return !PHRASING.test(n.tagName) && !/^X-/.test(n.tagName); });
    var fits = function (m) { return !swap || m.key !== 'img' && (m.holds === 'none' ? !full : m.holds === 'text' ? !block : true); };
    var hit = function (s) { s = s.toLowerCase(); return words.every(function (w) { return s.indexOf(w) >= 0; }); };
    var tile = function (v, icon, name) { return '<button class="tile" role="menuitem" data-act="' + act + '" data-v="' + esc(v) + '"><svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + icon + '</svg>' + esc(name) + '</button>'; };
    var group = function (title, tiles) { if (tiles.length) html += '<div class="grp">' + esc(title) + '</div><div class="tiles">' + tiles.join('') + '</div>'; };
    var pp = placeParent(el, addWhere);
    if (!swap) group('Components', components().filter(function (c) { return canPlace(pp, 'x-' + c) && hit(nice(c) + ' ' + c + ' component'); }).map(function (c) { return tile('c:' + c, ICON.puzzle, nice(c)).replace('</button>', '<span class="tdel" data-act="comp-del" data-v="' + esc(c) + '" title="Delete component" aria-label="Delete ' + esc(nice(c)) + ' component">' + svg('close', 10) + '</span></button>'); }));
    cat.groups.forEach(function (g) { group(g, cat.items.filter(function (m) { return m.group === g && fits(m) && canPlace(pp, m.tag) && hit(m.name + ' ' + m.key + ' ' + g); }).map(function (m) { return tile(m.key, m.icon, m.name); })); });
    list.innerHTML = html || '<div class="none">' + (words.length ? 'Nothing matches. Ask in chat to add something else.' : 'Nothing can go here. Try before or after the element around it.') + '</div>';
  }
  function catalogBody(v) { return /^c:/.test(v) ? { component: v.slice(2) } : { element: v }; }
  function insert(v, src, at, where) {
    var el = at || panelEl || sel; if (!el) return;
    where = where || addWhere;
    if (v === 'icons' && !src) { structure('insert', el, { kind: 'icon', icon: 'lucide:star', where: addWhere }, { then: function (n) { if (n && n.nodeType === 1 && n.isConnected) select(n); } }); return; }
    if (FROM_FILE[v] && !src) { addKey = v; mediaStep(v); return; }
    var extra = FROM_FILE[v] ? { kind: 'media', element: v, src: src, where: where } : Object.assign(catalogBody(v), { where: where });
    structure('insert', el, extra, { then: startWords });
  }
  function retag(v) { var el = panelEl || sel; if (el) structure('retag', el, catalogBody(v), { then: function (n) { if (n && n.nodeType === 1 && n.isConnected) { select(n); if (!panel.hidden) closePanel(); } } }); }
  // New text opens ready to type.
  function startWords(made) {
    if (!made || made.nodeType !== 1 || !made.isConnected) return;
    var words = isText(made) ? made : made.querySelector('li,p,dt,td,th,summary,figcaption,legend,h1,h2,h3,h4,h5,h6,button,label,span');
    if (words && visible(words) && isText(words) && !bound(words)) {
      select(words); begin(words);
      // Only the words: a label's field stays.
      var r = document.createRange(), w = document.createTreeWalker(words, NodeFilter.SHOW_TEXT), t = null;
      while (w.nextNode()) if (/\S/.test(w.currentNode.data)) { t = w.currentNode; break; }
      if (words.querySelector('input') && t) r.selectNodeContents(t); else r.selectNodeContents(words);
      var s1 = getSelection(); s1.removeAllRanges(); s1.addRange(r);
    }
  }
  var addKey = 'img';
  // A new image, SVG, video or audio element: a file from this computer, or a web address.
  // Click anywhere in it to choose a file, or drop one on it.
  function dropZone(act, label, thumb) {
    return '<button class="drop" data-act="' + act + '">' + (thumb ? '<img class="thumb" alt="">' : '<span class="dzi">' + svg('plus', 16) + '</span>') + '<span><strong>' + esc(label) + '</strong><br>or drop one here</span></button>';
  }
  function mediaStep(v) {
    var list = panel.querySelector('.pbody[data-tab=add] .list'); if (!list) return;
    var noun = { image: 'an image', svg: 'an SVG', video: 'a video', audio: 'an audio file' }[FROM_FILE[v]];
    list.innerHTML = '<div class="set"><div class="grp">Add ' + noun + '</div>' +
      dropZone('add-upload', 'Click to add ' + noun, false) +
      srcField('addsrc', '', 'add-upload', v === 'svgs') +
      '<div class="acts"><span class="grow"></span><button data-act="add-back" class="ghost">Back</button><button data-act="add-url" class="primary">Add</button></div></div>';
    list.querySelector('[name=addsrc]').focus();
  }
  function addFromUrl() {
    var i = panel.querySelector('[name=addsrc]'), u = i && i.value.trim(); if (!i) return;
    var svgs = addKey === 'svgs', web = !svgs && /^https:\/\/[^\s"'<>`\\]+$/.test(u);
    if (!web && (!/^\/[\w%][\w%.\/ -]*$/.test(u) || /\.\./.test(u))) { toast(svgs ? 'Use an SVG file in this project, like /assets/icon.svg.' : 'Use a full web address starting with https://, or a file in this project like /assets/photo.jpg.', true); i.focus(); return; }
    insert(addKey, u);
  }
  // Where a new file goes: the folder the project keeps that kind in, else the last one used, else assets.
  function uploadFolder(kind) {
    return post('/__edit/folders', {}).then(function (r) {
      var paths = ((r && r.folders) || []).map(function (f) { return f.path; });
      var own = kind === 'video' || kind === 'audio' ? paths.filter(function (p) { return p.indexOf(kind) >= 0; })[0] || 'assets/' + (kind === 'video' ? 'videos' : 'audio') : null;
      return own || (paths.indexOf(store('folder')) >= 0 ? store('folder') : paths.filter(function (p) { return /^assets(\/|$)/.test(p); })[0] || paths[0] || 'assets');
    }, function () { return 'assets'; });
  }
  // A file's address: typed, or chosen with the button at its end.
  function srcField(name, value, act, svgOnly) {
    var lbl = svgOnly ? 'File' : 'File or web address';
    return '<div class="fld"><span>' + lbl + '</span><span class="inb"><input type="text" name="' + name + '" value="' + esc(value == null ? '' : value) + '" placeholder="' + (svgOnly ? '/assets/icon.svg' : 'https://') + '" aria-label="' + lbl + '" spellcheck="false" autocomplete="off">' +
      '<button type="button" class="ib" data-act="' + act + '" data-tip="Choose a file" aria-label="Choose a file">' + svg('folderOpen', 14) + '</button></span></div>';
  }
  function addImage(file) {
    var key = addKey, kind = FROM_FILE[key] || 'image', at = panelEl || sel, where = addWhere;
    if (!fileFits(kind, file)) { toast(NOT_FILE[kind], true); return; }
    uploadFolder(kind).then(function (folder) {
      return fetch('/__edit/upload', { method: 'POST', headers: { 'X-Manifest-Edit': token, 'X-File-Name': encodeURIComponent(file.name), 'X-Folder': encodeURIComponent(folder) }, body: file }).then(function (x) { return x.json(); });
    }).then(function (u) {
      if (!u || u.status !== 'ok') throw new Error((u && u.reason) || 'the upload failed');
      if (!at || !at.isConnected) throw new Error('the place it was for is gone');
      insert(key, '/' + u.path, at, where);
    }).catch(function (e) { toast('Not added: ' + (e.message || 'the upload failed') + '.', true); });
  }

  // Styles tab: the theme's utility classes by plain name, class name trailing
  var catalog = null, GROUPS = { layout: 'Layout', align: 'Alignment', space: 'Spacing', size: 'Size', type: 'Text', color: 'Colours', grad: 'Gradients', border: 'Border and corners', effects: 'Effects', manifest: 'Common' };
  // Custom properties on the root: the project's theme file first, then the framework's (like its color palette).
  var ownVars = {};
  function themeVars() {
    var mine = {}, rest = {};
    var walk = function (rules, to) {
      for (var i = 0; i < rules.length; i++) {
        var r = rules[i];
        if (r.style && r.selectorText && /:root|:host|^html\b/.test(r.selectorText)) for (var j = 0; j < r.style.length; j++) if (r.style[j].indexOf('--') === 0) to[r.style[j]] = 1;
        if (r.cssRules) walk(r.cssRules, to);
      }
    };
    for (var s = 0; s < document.styleSheets.length; s++) {
      var sh = document.styleSheets[s], file = (sh.href || '').split(/[?#]/)[0].split('/').pop();
      try { walk(sh.cssRules, /theme[^/]*\.css$/i.test(file) ? mine : rest); } catch (e) { }
    }
    ownVars = mine;
    return Object.keys(mine).concat(Object.keys(rest).filter(function (v) { return !mine[v]; }));
  }
  function nice(s) { s = s.replace(/-/g, ' '); return s.charAt(0).toUpperCase() + s.slice(1); }
  // Styles: x marks the ones shown only when searching (the default list is the theme's and the most common).
  function buildCatalog() {
    var L = [], seen = {}, vars = themeVars(), add = function (k, g, c, n, x, sw, own) { if (seen[c]) return; seen[c] = 1; L.push({ k: k, g: g, c: c, n: n, x: !!x, sw: sw, t: !!own }); };
    var named = function (prefix) { return vars.filter(function (v) { return v.indexOf(prefix) === 0 && v.length > prefix.length; }).map(function (v) { return v.slice(prefix.length); }); };
    [['row', 'Row'], ['col', 'Column'], ['row-wrap', 'Row wrap'], ['col-wrap', 'Column wrap'], ['grid', 'Grid'], ['hidden', 'Hidden'], ['flex', 'Flex', 1], ['block', 'Block', 1], ['inline-block', 'Inline block', 1], ['inline', 'Inline', 1], ['contents', 'Contents only', 1]].forEach(function (a) { add('layout', 'display', a[0], a[1], a[2]); });
    add('layout', 'center', 'center', 'Centre');
    [2, 3, 4].forEach(function (n) { add('layout', 'cols', 'grid-cols-' + n, n + ' columns'); });
    [1, 5, 6, 8, 12].forEach(function (n) { add('layout', 'cols', 'grid-cols-' + n, n + (n > 1 ? ' columns' : ' column'), 1); });
    [['grow', 'Grow', 'grow'], ['shrink-0', 'Don\'t shrink', 'shrink'], ['flex-1', 'Fill space', 'grow']].forEach(function (a) { add('layout', a[2], a[0], a[1], 1); });
    [['relative', 'Relative position'], ['absolute', 'Absolute position'], ['fixed', 'Fixed position'], ['sticky', 'Sticky']].forEach(function (a) { add('layout', 'pos', a[0], a[1], 1); });
    [['inset-0', 'Fill parent'], ['top-0', 'Top edge'], ['bottom-0', 'Bottom edge'], ['left-0', 'Left edge'], ['right-0', 'Right edge']].forEach(function (a) { add('layout', a[0], a[0], a[1], 1); });
    [10, 20, 30, 40, 50].forEach(function (n) { add('layout', 'z', 'z-' + n, 'Layer ' + n, 1); });
    [['overflow-hidden', 'Clip overflow'], ['overflow-auto', 'Scroll when needed'], ['overflow-x-auto', 'Scroll sideways'], ['overflow-visible', 'Show overflow']].forEach(function (a) { add('layout', 'overflow', a[0], a[1], 1); });
    [['start', 'Align start'], ['center', 'Align centre'], ['end', 'Align end'], ['stretch', 'Stretch'], ['baseline', 'Align baseline', 1]].forEach(function (a) { add('align', 'items', 'items-' + a[0], a[1], a[2]); });
    [['start', 'Justify start'], ['center', 'Justify centre'], ['end', 'Justify end'], ['between', 'Space between'], ['around', 'Space around', 1], ['evenly', 'Space evenly', 1]].forEach(function (a) { add('align', 'justify', 'justify-' + a[0], a[1], a[2]); });
    [['left', 'Text left'], ['center', 'Text centre'], ['right', 'Text right'], ['justify', 'Text justified', 1]].forEach(function (a) { add('align', 'talign', 'text-' + a[0], a[1], a[2]); });
    add('align', 'mx', 'mx-auto', 'Centre horizontally');
    [['self-start', 'Self start'], ['self-center', 'Self centre'], ['self-end', 'Self end']].forEach(function (a) { add('align', 'self', a[0], a[1], 1); });
    var common = [0, 2, 4, 6, 8, 12], steps = [0, 0.5, 1, 1.5, 2, 2.5, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 14, 16, 20, 24, 28, 32, 36, 40, 48, 56, 64, 72, 80, 96];
    [['gap', 'Gap', 1], ['p', 'Padding', 1], ['px', 'Side padding'], ['py', 'Vertical padding'], ['pt', 'Top padding'], ['pb', 'Bottom padding'], ['pl', 'Left padding'], ['pr', 'Right padding'], ['gap-x', 'Column gap'], ['gap-y', 'Row gap'],
      ['m', 'Margin'], ['mx', 'Side margin'], ['my', 'Vertical margin'], ['mt', 'Top margin'], ['mb', 'Bottom margin'], ['ml', 'Left margin'], ['mr', 'Right margin']].forEach(function (s) {
      steps.forEach(function (n) { add('space', s[0], s[0] + '-' + n, s[1] + ' ' + n, !(s[2] && common.indexOf(n) >= 0)); });
    });
    named('--spacing-').filter(function (n) { return /width/.test(n); }).forEach(function (n) { add('size', 'maxw', 'max-w-' + n, nice(n)); });
    named('--container-').forEach(function (n) { add('size', 'maxw', 'max-w-' + n, 'Max width ' + n, 1); });
    [['w-full', 'Full width', 'w'], ['w-fit', 'Fit width', 'w'], ['w-auto', 'Auto width', 'w', 1], ['w-screen', 'Screen width', 'w', 1], ['w-1/2', 'Half width', 'w', 1], ['w-1/3', 'Third width', 'w', 1], ['w-2/3', 'Two thirds width', 'w', 1], ['w-1/4', 'Quarter width', 'w', 1],
      ['h-full', 'Full height', 'h'], ['h-auto', 'Auto height', 'h', 1], ['h-screen', 'Screen height', 'h', 1], ['min-h-dvh', 'Screen height at least', 'minh', 1], ['min-w-0', 'Can shrink', 'minw', 1],
      ['aspect-square', 'Square', 'aspect', 1], ['aspect-video', 'Widescreen', 'aspect', 1], ['object-cover', 'Cover', 'fit', 1], ['object-contain', 'Contain', 'fit', 1]].forEach(function (a) { add('size', a[2], a[0], a[1], a[3]); });
    var TS = { xs: 'Extra small text', sm: 'Small text', base: 'Normal text', lg: 'Large text', xl: 'Extra large text' };
    var sizes = named('--text-').filter(function (n) { return n.indexOf('-') < 0 || !/--/.test(n); });
    (sizes.length ? sizes : ['xs', 'sm', 'base', 'lg', 'xl', '2xl', '3xl', '4xl', '5xl', '6xl']).forEach(function (n) { add('type', 'tsize', 'text-' + n, TS[n] || 'Text ' + n.toUpperCase(), !TS[n]); });
    [['thin', 'Thin', 1], ['light', 'Light weight', 1], ['normal', 'Regular'], ['medium', 'Medium'], ['semibold', 'Semibold'], ['bold', 'Bold'], ['extrabold', 'Extra bold', 1], ['black', 'Black weight', 1]].forEach(function (a) { add('type', 'weight', 'font-' + a[0], a[1], a[2]); });
    named('--font-').filter(function (n) { return !/^weight-/.test(n); }).forEach(function (n) { add('type', 'family', 'font-' + n, nice(n) + ' font'); });
    [['italic', 'Italic', 'italic'], ['uppercase', 'Uppercase', 'case'], ['capitalize', 'Capitalized', 'case', 1], ['lowercase', 'Lowercase', 'case', 1], ['underline', 'Underline', 'deco'], ['no-underline', 'No underline', 'deco', 1], ['line-through', 'Strikethrough', 'deco', 1], ['truncate', 'Cut off with …', 'trunc'],
      ['leading-tight', 'Tight lines', 'leading'], ['leading-normal', 'Normal lines', 'leading', 1], ['leading-relaxed', 'Relaxed lines', 'leading'], ['tracking-tight', 'Tight letters', 'tracking', 1], ['tracking-wide', 'Wide letters', 'tracking', 1],
      ['whitespace-nowrap', 'No wrapping', 'ws', 1], ['break-words', 'Break long words', 'wb', 1]].forEach(function (a) { add('type', a[2], a[0], a[1], a[3]); });
    named('--color-').sort(function (a, b) { return (ownVars['--color-' + b] ? 1 : 0) - (ownVars['--color-' + a] ? 1 : 0); }).forEach(function (n) {
      var sw = 'var(--color-' + n + ')', own = ownVars['--color-' + n], nm = nice(n);
      add('color', 'tcolor', 'text-' + n, nm + ' text', !own, sw, own); add('color', 'bg', 'bg-' + n, nm + ' background', !own, sw, own); add('color', 'bcolor', 'border-' + n, nm + ' border', !own || n !== 'line', sw, own);
    });
    [['transparent', 'Transparent'], ['white', 'White'], ['black', 'Black']].forEach(function (a) { add('color', 'bg', 'bg-' + a[0], a[1] + ' background', 1, a[0]); add('color', 'tcolor', 'text-' + a[0], a[1] + ' text', 1, a[0]); });
    // Theme gradients: a background, or text filled with it (three classes, added and removed together).
    named('--background-image-').forEach(function (n) {
      var sw = 'var(--background-image-' + n + ')', own = ownVars['--background-image-' + n], nm = nice(n);
      add('grad', 'grad', 'bg-' + n, nm + ' gradient background', !own, sw, own); add('grad', 'grad', 'bg-' + n + ' ' + GRAD_TEXT, nm + ' gradient text', !own, sw, own);
    });
    [['border', 'Border'], ['border-2', 'Thick border'], ['border-0', 'No border'], ['border-t', 'Top border', 1], ['border-b', 'Bottom border', 1], ['border-l', 'Left border', 1], ['border-r', 'Right border', 1], ['border-dashed', 'Dashed border', 1]].forEach(function (a) { add('border', /^border-[tblr]$/.test(a[0]) ? a[0] : a[0] === 'border-dashed' ? 'bstyle' : 'bw', a[0], a[1], a[2]); });
    add('border', 'radius', 'rounded', 'Rounded corners');
    named('--radius-').forEach(function (n) { add('border', 'radius', 'rounded-' + n, 'Rounded ' + n); });
    [['sm', 'Slightly rounded'], ['lg', 'More rounded'], ['xl', 'Very rounded'], ['2xl', 'Extra rounded']].forEach(function (a) { add('border', 'radius', 'rounded-' + a[0], a[1], 1); });
    add('border', 'radius', 'rounded-none', 'Square corners'); add('border', 'radius', 'rounded-full', 'Pill or circle');
    var SH = { '2xs': 'Tiniest shadow', xs: 'Tiny shadow', sm: 'Small shadow', md: 'Medium shadow', lg: 'Large shadow', xl: 'Extra large shadow', '2xl': 'Huge shadow' };
    var shadows = named('--shadow-');
    shadows.forEach(function (n) { add('effects', 'shadow', 'shadow-' + n, SH[n] || nice(n) + ' shadow'); });
    ['xl', '2xl'].forEach(function (n) { if (shadows.indexOf(n) < 0) add('effects', 'shadow', 'shadow-' + n, SH[n], 1); });
    add('effects', 'shadow', 'shadow-none', 'No shadow');
    [0, 10, 25, 50, 75, 90].forEach(function (n) { add('effects', 'opacity', 'opacity-' + n, n + '% opacity', n !== 50); });
    [['sm', 'Slight'], ['md', 'Medium'], ['lg', 'Strong'], ['xl', 'Stronger']].forEach(function (a) { add('effects', 'blur', 'blur-' + a[0], a[1] + ' blur', 1); add('effects', 'bblur', 'backdrop-blur-' + a[0], a[1] + ' background blur', 1); });
    [['cursor-pointer', 'Pointer cursor', 'cursor'], ['transition', 'Animate changes', 'trans'], ['grayscale', 'Greyscale', 'filter'], ['pointer-events-none', 'Ignore clicks', 'pe']].forEach(function (a) { add('effects', a[2], a[0], a[1], 1); });
    [['bg-cover', 'Cover background', 'bgsize'], ['bg-contain', 'Fit background', 'bgsize'], ['bg-center', 'Centre background', 'bgpos'], ['bg-no-repeat', 'Don\'t repeat background', 'bgrep']].forEach(function (a) { add('effects', a[2], a[0], a[1], 1); });
    ['brand', 'accent', 'positive', 'negative'].forEach(function (n) { add('manifest', 'tone', n, nice(n) + ' colours', 0, vars.indexOf('--color-' + n + '-surface') >= 0 ? 'var(--color-' + n + '-surface)' : null); });
    [['ghost', 'Ghost'], ['transparent', 'Transparent']].forEach(function (a) { add('manifest', 'look', a[0], a[1] + ' style'); });
    add('manifest', 'outline', 'outlined', 'Outlined');
    [['stark', 'Strongest text'], ['neutral', 'Neutral text'], ['subtle', 'Subtle text']].forEach(function (a) { add('manifest', 'ttone', a[0], a[1]); });
    [['start', 'Label at start'], ['end', 'Label at end']].forEach(function (a) { add('manifest', 'dvpos', a[0], a[1], 1); });
    add('manifest', 'dvvert', 'vertical', 'Vertical line', 1); add('manifest', 'even', 'even', 'Equal widths', 1); add('manifest', 'striped', 'striped', 'Striped rows', 1); add('manifest', 'content', 'content', 'Keep to content width', 1); add('manifest', 'nospin', 'no-spinner', 'Hide number arrows', 1);
    add('manifest', 'msize', 'sm', 'Small'); add('manifest', 'msize', 'lg', 'Large'); add('manifest', 'prose', 'prose', 'Article text');
    [['hug', 'Hug contents'], ['selected', 'Selected look'], ['unstyle', 'No Manifest styling'], ['no-scrollbar', 'Hide scrollbar']].forEach(function (a) { add('manifest', 'misc-' + a[0], a[0], a[1], 1); });
    return L;
  }
  var GRAD_TEXT = ['bg-clip-text', 'text-transparent'].join(' ');
  // A gradient entry is on when all its classes are; the background one only when the text one isn't.
  function gradOn(e, on) {
    var all = e.c.split(' ').every(function (c) { return on.indexOf(c) >= 0; });
    return all && (e.c.indexOf(' ') > 0 || !GRAD_TEXT.split(' ').every(function (c) { return on.indexOf(c) >= 0; }));
  }
  function classesOf(el) { return panelGroup && multi && el === panelEl ? commonClasses() : ownClasses(el); }
  function ownClasses(el) { return (el.getAttribute('class') || '').split(/\s+/).filter(function (c) { return c && !/^preview-edit/.test(c); }); }
  // A field's Styles tab styles the field or its label.
  var styleLabel = false;
  function styleEl() { if (panelGroup) return panelEl; var f = panelEl && labelled(panelEl); return f ? (styleLabel ? panelEl : f) : panelEl; }
  function stylesTab(el) {
    if (!catalog) catalog = buildCatalog();
    var lb = el && !panelGroup && labelled(el);
    return (lb ? '<div class="sfor"><div class="seg txt" role="group" aria-label="Style">' + ['Field', 'Label'].map(function (t, i) { return '<button data-act="stylefor" data-v="' + i + '" aria-pressed="' + (!!i === styleLabel) + '">' + t + '</button>'; }).join('') + '</div></div>' : '') + '<div class="sh"><div class="cbx">' + svg('search', 14) + '<input type="search" name="q" placeholder="Search styles, like padding or brand" spellcheck="false" autocomplete="off"></div></div><div class="list" role="group" aria-label="Styles"></div>';
  }
  var VARIANT = { sm: 'on small screens up', md: 'on medium screens up', lg: 'on large screens up', xl: 'on extra large screens up', '2xl': 'on the widest screens', hover: 'on hover', focus: 'on focus', active: 'while pressed', dark: 'in dark mode', disabled: 'when disabled', first: 'on the first one', last: 'on the last one' };
  // A class's plain name: its catalog name, with any screen or state prefixes spelled out.
  function nameOf(c) {
    var parts = c.split(':'), base = parts.pop(), e = catalog && catalog.filter(function (x) { return x.c === base; })[0];
    if (!e) return null;
    return [e.n].concat(parts.map(function (v) { return VARIANT[v] || 'with ' + v; })).join(' ');
  }
  var CLASS_OK = /^[^\s"'<>`]{1,120}$/;
  // Whole-word matches first: "bold" ranks Bold above Semibold.
  function rank(hits, words) {
    var score = function (e) { var ws = (e.n + ' ' + e.c).toLowerCase().split(/[^a-z0-9]+/); return words.reduce(function (n, w) { return n + (ws.indexOf(w) >= 0 ? 2 : 0) + (e.c === w ? 3 : 0); }, 0); };
    return hits.map(function (e, i) { return { e: e, s: score(e), i: i }; }).sort(function (a, b) { return b.s - a.s || (b.e.t ? 1 : 0) - (a.e.t ? 1 : 0) || a.i - b.i; }).map(function (x) { return x.e; });
  }
  function fillStyles(q) {
    var el = styleEl(), list = panel.querySelector('.list'), box = panel.querySelector('.cbx'), input = panel.querySelector('[name=q]'); if (!el || !list) return;
    if (!catalog) catalog = buildCatalog();
    var on = classesOf(el), words = q.toLowerCase().split(/\s+/).filter(Boolean), codes = !!store('classNames');
    box.querySelectorAll('.tag').forEach(function (t) { t.remove(); });
    on.forEach(function (c) {
      var n = nameOf(c), show = codes || !n ? c : n, t = document.createElement('button'), en = catalog.filter(function (x) { return x.c === c.split(':').pop(); })[0];
      t.className = 'tag' + (show === c ? ' code' : ''); t.setAttribute('data-act', 'related'); t.setAttribute('data-v', c);
      t.title = (n && show !== c ? c + ' · ' : n && codes ? n + ' · ' : '') + 'Show related styles';
      t.innerHTML = (en && en.sw ? '<span class="ic" style="background:' + esc(en.sw) + '"></span>' : '') + '<span>' + esc(show) + '</span><span class="x" data-act="cls" data-v="' + esc(c) + '" title="Remove" aria-label="Remove ' + esc(show) + '">' + svg('close', 11) + '</span>';
      box.insertBefore(t, input);
    });
    input.placeholder = on.length ? 'Add a style' : 'Search styles, like padding or brand';
    var fam = related && q === related.label ? related.f : null;
    var hits = catalog.filter(function (e) { if (fam) return family(e) === fam; var s = (e.n + ' ' + e.c + ' ' + GROUPS[e.k] + ' ' + family(e) + (e.k === 'color' ? ' color' : '')).toLowerCase(); return words.every(function (w) { return s.indexOf(w) >= 0; }); });
    var seenC = {};
    var row = function (e) {
      var sw = e.sw ? '<span class="ic" style="background:' + esc(e.sw) + '"></span>' : '';
      if (e.k === 'color') {
        var cn = colourOf(e.c); if (seenC[cn]) return ''; seenC[cn] = 1;
        var uses = COLOR_ROLES.filter(function (r) { return on.indexOf(r[0] + '-' + cn) >= 0; }).map(function (r) { return r[2]; }).filter(function (u, i, a) { return a.indexOf(u) === i; });
        return '<button class="it st" data-act="colour" data-v="' + esc(cn) + '" aria-haspopup="menu" aria-pressed="' + !!uses.length + '">' + sw + '<span class="nm">' + esc(colourName(e)) + '</span><code>' + esc(uses.join(', ')) + '</code>' + svg('chev', 12) + '</button>';
      }
      return '<button class="it st" data-act="cls" data-v="' + esc(e.c) + '" aria-pressed="' + (e.k === 'grad' ? gradOn(e, on) : on.indexOf(e.c) >= 0) + '">' + sw + '<span class="nm">' + esc(e.n) + '</span>' + (codes ? '<code>' + esc(e.c) + '</code>' : '') + '</button>';
    };
    var html = '', raw = q.trim();
    var typed = !fam && typedClasses(raw), fresh = typed && typed.filter(function (c, i) { return on.indexOf(c) < 0 && typed.indexOf(c) === i; });
    if (fresh && fresh.length) html += '<button class="it st" data-act="' + (fresh.length > 1 ? 'clsmany' : 'cls') + '" data-v="' + esc(fresh.join(' ')) + '"><span class="nm">' + (fresh.length > 1 ? 'Add classes' : 'Add class') + '</span><code>' + esc(fresh.join(' ')) + '</code><kbd>↵</kbd></button>';
    if (words.length) html += rank(hits, words).slice(0, 400).map(row).join('');
    if (!words.length) {
      var com = commonFor(el);
      if (com.length) html += '<div class="grp">Common</div>' + com.map(row).join('');
      seenC = {};
      var last = null; hits.filter(function (e) { return e.k !== 'manifest' && (!e.x || on.indexOf(e.c) >= 0); }).forEach(function (e) { if (e.k !== last) { html += '<div class="grp">' + GROUPS[e.k] + '</div>'; last = e.k; } html += row(e); }); }
    list.innerHTML = html || '<div class="none">No styles match. Ask in chat for anything custom.</div>';
  }
  // What a colour can be for: class prefix, menu label, short form, which elements it suits, and the class it needs to show.
  var has = function (on, re) { return on.some(function (c) { return c.indexOf(':') < 0 && re.test(c); }); };
  var FIELD = function (el) { return /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName); };
  var COLOR_ROLES = [
    ['text', 'Text', 'Text'],
    ['bg', 'Background', 'Background'],
    ['border', 'Border', 'Border', 0, function (el, on) { return has(on, /^border(-[trblxyse])?(-\d+)?$/) ? null : 'border'; }],
    ['outline', 'Outline', 'Outline', 0, function (el, on) { return has(on, /^outline(-\d+)?$/) ? null : 'outline'; }],
    ['ring', 'Ring', 'Ring', 0, function (el, on) { return has(on, /^ring(-\d+)?$/) ? null : 'ring'; }],
    ['divide', 'Lines between items', 'Dividers', function (el) { return !isText(el) && kidsOf(el).length > 1; }, function (el, on) { return has(on, /^divide-[xy](-\d+)?$/) ? null : /row/.test(getComputedStyle(el).flexDirection) && getComputedStyle(el).display.indexOf('flex') >= 0 ? 'divide-x' : 'divide-y'; }],
    ['decoration', 'Underline', 'Underline', function (el) { return isText(el) || el.tagName === 'A'; }, function (el, on) { return has(on, /^(underline|overline|line-through)$/) ? null : 'underline'; }],
    ['placeholder', 'Placeholder text', 'Placeholder', function (el) { return /^(INPUT|TEXTAREA)$/.test(el.tagName); }],
    ['caret', 'Typing cursor', 'Cursor', function (el) { return FIELD(el) || el.isContentEditable; }],
    ['accent', 'Checkbox, radio, and slider', 'Controls', function (el) { return el.tagName === 'INPUT' && /^(checkbox|radio|range)$/.test(el.type) || !!el.querySelector('input[type=checkbox],input[type=radio],input[type=range],progress'); }],
    ['fill', 'Icon fill', 'Fill', function (el) { return el.tagName.toLowerCase() === 'svg' || !!el.querySelector('svg'); }],
    ['stroke', 'Icon outline', 'Outline', function (el) { return el.tagName.toLowerCase() === 'svg' || !!el.querySelector('svg'); }],
    ['from', 'Gradient start', 'Gradient', 0, function (el, on) { return has(on, /^bg-(linear|radial|conic|gradient)-/) ? null : 'bg-linear-to-r'; }],
    ['via', 'Gradient middle', 'Gradient', 0, function (el, on) { return has(on, /^bg-(linear|radial|conic|gradient)-/) ? null : 'bg-linear-to-r'; }],
    ['to', 'Gradient end', 'Gradient', 0, function (el, on) { return has(on, /^bg-(linear|radial|conic|gradient)-/) ? null : 'bg-linear-to-r'; }],
    ['selection:bg', 'Selected text', 'Selection', function (el) { return isText(el); }],
    ['hover:text', 'Text', 'Hover text'], ['hover:bg', 'Background', 'Hover background'],
    ['hover:border', 'Border', 'Hover border', 0, function (el, on) { return has(on, /^border(-[trblxyse])?(-\d+)?$/) ? null : 'border'; }]
  ];
  function colourOf(c) { return c.replace(/^(text|bg|border)-/, ''); }
  function colourName(e) { return e.n.replace(/ (text|background|border)$/, ''); }
  function isColour(cn) { if (!catalog) catalog = buildCatalog(); return catalog.some(function (e) { return e.k === 'color' && e.c === 'bg-' + cn; }); }
  function colourMenu(b) {
    var cn = b.getAttribute('data-v'), el = styleEl(); if (!el) return; if (!catalog) catalog = buildCatalog();
    var on = classesOf(el), keep = !fmenu.hidden && fmenu._colour === cn ? fmenu.scrollTop : 0, r = b.getBoundingClientRect();
    var fits = COLOR_ROLES.filter(function (k) { return !k[3] || k[3](el) || on.indexOf(k[0] + '-' + cn) >= 0; });
    var it = function (k) { var c = k[0] + '-' + cn, ck = on.indexOf(c) >= 0; return '<button class="it ck" role="menuitemcheckbox" aria-checked="' + ck + '" data-act="colourrole" data-v="' + esc(c) + '"><span>' + k[1] + '</span><code translate="no">' + esc(c) + '</code>' + (ck ? svg('check', 14) : '<i></i>') + '</button>'; };
    openFmt(false);
    fmenu.innerHTML = '<h6 translate="no">' + esc(nice(cn)) + '</h6>' + fits.filter(function (k) { return k[0].indexOf('hover:') < 0; }).map(it).join('') +
      '<hr><h6>On hover</h6>' + fits.filter(function (k) { return k[0].indexOf('hover:') === 0; }).map(it).join('');
    fmenu._colour = cn; fmenu._font = null; fmenu._pickFor = null; fmenu.hidden = false; fmenu.style.maxHeight = innerHeight - 16 + 'px';
    var w = fmenu.offsetWidth, h = fmenu.offsetHeight, top = r.top; if (top + h > innerHeight - 8) top = Math.max(8, innerHeight - 8 - h);
    var left = r.right + 4; if (left + w > innerWidth - 8) left = Math.max(8, r.left - w - 4);
    fmenu.style.left = left + 'px'; fmenu.style.top = top + 'px'; fmenu.scrollTop = keep;
  }
  // Choosing a use replaces the element's other colour for it, and adds what makes it show, like a border's width.
  var autoNeeds = new WeakMap();
  function colourRole(c) {
    var el = styleEl(); if (!el) return;
    var on = classesOf(el), pre = c.slice(0, c.lastIndexOf('-' + fmenu._colour)), role = COLOR_ROLES.filter(function (k) { return k[0] === pre; })[0], add = [], remove = [];
    var auto = autoNeeds.get(el) || {};
    if (on.indexOf(c) >= 0) {
      remove.push(c);
      // A class added only so this colour showed goes with it, unless another colour still needs it.
      var left = on.filter(function (x) { return x !== c; });
      Object.keys(auto).forEach(function (n) { if (auto[n] === c && left.indexOf(n) >= 0 && !COLOR_ROLES.some(function (k) { return k[4] && left.some(function (x) { return x.indexOf(k[0] + '-') === 0 && isColour(x.slice(k[0].length + 1)); }) && k[4](el, left.filter(function (y) { return y !== n; })) === n; })) { remove.push(n); delete auto[n]; } });
    } else {
      add.push(c);
      on.forEach(function (x) { if (x !== c && x.indexOf(pre + '-') === 0 && isColour(x.slice(pre.length + 1))) { remove.push(x); Object.keys(auto).forEach(function (n) { if (auto[n] === x) auto[n] = c; }); } });
      var need = role && role[4] && role[4](el, on); if (need && on.indexOf(need) < 0) { add.push(need); auto[need] = c; }
    }
    autoNeeds.set(el, auto);
    saveClasses(el, add, remove);
    var b = panel.querySelector('[data-act=colour][data-v="' + CSS.escape(fmenu._colour) + '"]'); if (b) colourMenu(b); else fmenu.hidden = true;
  }
  // A shortlist for each kind of element, from what its doc highlights: one choice per group, nothing that strays from the theme.
  var C_TONES = [['brand'], ['accent'], ['positive'], ['negative']], C_LOOK = [['ghost'], ['transparent'], ['outlined']], C_SIZE = [['sm'], ['lg']];
  var C_GAP = [['gap-2', 'Gap 2', 'gap'], ['gap-4', 'Gap 4', 'gap'], ['gap-8', 'Gap 8', 'gap']], C_PAD = [['p-4', 'Padding 4', 'p'], ['p-8', 'Padding 8', 'p']];
  var C_BG = [['bg-surface-1', 'Surface 1 background', 'bg'], ['bg-surface-2', 'Surface 2 background', 'bg']], C_BOX = [['border', 'Border', 'bw'], ['rounded', 'Rounded corners', 'radius'], ['shadow-sm', 'Small shadow', 'shadow']];
  var C_TEXT = [['stark'], ['neutral'], ['subtle']].concat(C_TONES, [['text-left', 'Align left', 'talign'], ['text-center', 'Align centre', 'talign'], ['text-right', 'Align right', 'talign'], ['font-normal', 'Normal weight', 'weight'], ['font-medium', 'Medium weight', 'weight'], ['font-semibold', 'Semibold', 'weight'], ['font-bold', 'Bold', 'weight'], ['uppercase', 'Uppercase', 'case'], ['italic', 'Italic', 'fstyle']]);
  var C_ITEMS = [['items-start', 'Align start', 'items'], ['items-center', 'Align centre', 'items'], ['items-end', 'Align end', 'items'], ['items-stretch', 'Stretch', 'items']];
  var C_WIDE = [['w-full', 'Full width', 'w']];
  var COMMON = {
    button: function (el) { var on = classesOf(el); return C_TONES.concat(C_LOOK, C_SIZE, on.indexOf('transparent') >= 0 || on.indexOf('ghost') >= 0 || (!el.textContent.trim() && el.hasAttribute('x-icon')) ? [['hug']] : [], C_WIDE, [['justify-start', 'Content to the start', 'justify']], el.parentElement && el.parentElement.getAttribute('role') === 'tablist' ? [['selected']] : []); },
    input: function (el) { return C_TONES.concat(C_LOOK, C_SIZE, [['w-64', 'Narrow', 'w'], ['w-96', 'Medium width', 'w']], el.getAttribute('type') === 'number' ? [['no-spinner']] : []); },
    textarea: C_TONES.concat(C_LOOK, C_SIZE, [['field-sizing-content', 'Grow with text', 'fsize'], ['resize-none', 'No resize handle', 'resize'], ['resize-y', 'Resize up and down', 'resize']]),
    select: function (el) { return C_TONES.concat(C_LOOK, C_SIZE, classesOf(el).indexOf('transparent') >= 0 ? [['hug']] : [], C_WIDE); },
    checkbox: C_TONES.concat([['outlined']], C_SIZE), combobox: [], colour: C_SIZE.concat([['rounded-full', 'Circle', 'radius']]),
    range: C_TONES.concat(C_SIZE, C_WIDE),
    form: C_GAP.concat(C_PAD, C_BG, [['border', 'Border', 'bw'], ['rounded', 'Rounded corners', 'radius'], ['w-96', 'Medium width', 'w']]),
    label: [['gap-1', 'Gap 1', 'gap'], ['gap-2', 'Gap 2', 'gap'], ['w-fit', 'Shrink to fit', 'w']],
    fieldset: [['row-wrap'], ['gap-2', 'Gap 2', 'gap'], ['gap-4', 'Gap 4', 'gap']],
    row: [['row-wrap']].concat(C_GAP, C_ITEMS, [['justify-start', 'Start', 'justify'], ['justify-center', 'Centre', 'justify'], ['justify-end', 'End', 'justify'], ['justify-between', 'Space between', 'justify']], C_PAD, C_WIDE),
    column: C_GAP.concat(C_ITEMS, [['justify-start', 'Start', 'justify'], ['justify-center', 'Centre', 'justify'], ['justify-between', 'Space between', 'justify'], ['center']], C_PAD, C_WIDE),
    grid: [['grid-cols-2'], ['grid-cols-3'], ['grid-cols-4']].concat(C_GAP, [['items-start', 'Align start', 'items'], ['items-center', 'Align centre', 'items']], C_PAD, C_WIDE),
    box: [['row'], ['col'], ['grid']].concat([['gap-2', 'Gap 2', 'gap'], ['gap-4', 'Gap 4', 'gap']], C_PAD, C_BG, C_BOX, C_WIDE),
    section: [['content'], ['py-8', 'Vertical padding 8', 'py'], ['py-16', 'Vertical padding 16', 'py'], ['py-24', 'Vertical padding 24', 'py'], ['gap-4', 'Gap 4', 'gap'], ['gap-8', 'Gap 8', 'gap'], ['items-center', 'Align centre', 'items'], ['text-center', 'Align centre', 'talign']].concat(C_BG, [['prose']]),
    article: [['prose'], ['gap-4', 'Gap 4', 'gap'], ['gap-8', 'Gap 8', 'gap']].concat(C_PAD, C_BG, C_BOX),
    header: [['justify-between', 'Space between', 'justify'], ['items-center', 'Align centre', 'items'], ['gap-4', 'Gap 4', 'gap'], ['gap-8', 'Gap 8', 'gap'], ['py-4', 'Vertical padding 4', 'py'], ['py-8', 'Vertical padding 8', 'py'], ['bg-page', 'Page background', 'bg'], ['bg-surface-1', 'Surface 1 background', 'bg'], ['border-b', 'Bottom border', 'border-b'], ['sticky', 'Sticky', 'pos']],
    footer: [['justify-between', 'Space between', 'justify'], ['items-center', 'Align centre', 'items'], ['gap-4', 'Gap 4', 'gap'], ['gap-8', 'Gap 8', 'gap'], ['py-4', 'Vertical padding 4', 'py'], ['py-8', 'Vertical padding 8', 'py'], ['bg-page', 'Page background', 'bg'], ['bg-surface-1', 'Surface 1 background', 'bg'], ['border-t', 'Top border', 'border-t']],
    text: function (el) { return C_TEXT.concat(el.tagName === 'P' && !el.classList.contains('caption') ? [['text-sm', 'Small', 'tsize'], ['text-lg', 'Large', 'tsize']] : el.tagName === 'BLOCKQUOTE' ? [['text-lg', 'Large', 'tsize']] : []); },
    link: function (el) { return el.getAttribute('role') === 'button' ? COMMON.button(el) : [['underline', 'Underline', 'deco'], ['no-underline', 'No underline', 'deco'], ['font-medium', 'Medium weight', 'weight'], ['font-semibold', 'Semibold', 'weight']].concat(C_TONES, [['subtle']]); },
    badge: function (el) { return C_TONES.concat(C_LOOK, classesOf(el).indexOf('transparent') >= 0 ? [['hug']] : [], C_SIZE); },
    ul: [['stark'], ['neutral'], ['subtle'], ['text-sm', 'Small', 'tsize'], ['text-lg', 'Large', 'tsize']],
    code: [['text-xs', 'Extra small', 'tsize'], ['text-sm', 'Small', 'tsize'], ['text-base', 'Normal size', 'tsize'], ['rounded-none', 'Square corners', 'radius'], ['shadow-sm', 'Small shadow', 'shadow'], ['w-full', 'Full width', 'w']],
    divider: function (el) { return el.tagName === 'HR' ? [['my-4', 'Space 4', 'my'], ['my-8', 'Space 8', 'my']] : [['start'], ['end'], ['vertical'], ['my-0', 'No space', 'my'], ['my-4', 'Space 4', 'my'], ['my-8', 'Space 8', 'my'], ['text-xs', 'Extra small label', 'tsize'], ['text-sm', 'Small label', 'tsize'], ['subtle'], ['brand']]; },
    image: [['rounded', 'Rounded corners', 'radius'], ['rounded-full', 'Circle', 'radius'], ['rounded-none', 'Square corners', 'radius'], ['w-full', 'Full width', 'w'], ['aspect-square', 'Square', 'aspect'], ['aspect-video', 'Widescreen', 'aspect'], ['object-cover', 'Fill and crop', 'fit'], ['object-contain', 'Fit inside', 'fit'], ['shadow-sm', 'Small shadow', 'shadow'], ['border', 'Border', 'bw']],
    figure: [['w-full', 'Full width', 'w'], ['text-left', 'Caption left', 'talign'], ['text-center', 'Caption centred', 'talign'], ['rounded', 'Rounded corners', 'radius'], ['p-4', 'Padding 4', 'p'], ['bg-surface-1', 'Surface 1 background', 'bg'], ['border', 'Border', 'bw']],
    video: [['w-full', 'Full width', 'w'], ['aspect-video', 'Widescreen', 'aspect'], ['rounded', 'Rounded corners', 'radius'], ['shadow-sm', 'Small shadow', 'shadow']], audio: C_WIDE,
    frame: [['aspect-video', 'Widescreen', 'aspect'], ['aspect-square', 'Square', 'aspect'], ['h-64', 'Height 64', 'h'], ['h-96', 'Height 96', 'h'], ['w-full', 'Full width', 'w'], ['rounded', 'Rounded corners', 'radius'], ['border', 'Border', 'bw']],
    icon: [['text-sm', 'Small', 'tsize'], ['text-base', 'Normal size', 'tsize'], ['text-lg', 'Large', 'tsize'], ['text-2xl', 'Extra large', 'tsize'], ['text-4xl', 'Huge', 'tsize']].concat(C_TONES, [['subtle']]),
    svg: [['size-6', 'Size 6', 'size'], ['size-8', 'Size 8', 'size'], ['size-10', 'Size 10', 'size'], ['size-16', 'Size 16', 'size'], ['size-24', 'Size 24', 'size'], ['w-full', 'Full width', 'w'], ['brand'], ['subtle'], ['mx-auto', 'Centre horizontally', 'mx']],
    avatar: C_SIZE.concat(C_TONES, C_LOOK, [['rounded', 'Rounded square', 'radius'], ['rounded-none', 'Square', 'radius']]),
    table: [['striped'], ['border', 'Border', 'bw']].concat(C_BG, [['shadow-sm', 'Small shadow', 'shadow'], ['w-full', 'Full width', 'w'], ['w-fit', 'Shrink to fit', 'w']]),
    accordion: [['px-4', 'Side padding 4', 'px'], ['p-4', 'Padding 4', 'p'], ['bg-surface-1', 'Surface 1 background', 'bg'], ['border', 'Border', 'bw'], ['rounded', 'Rounded corners', 'radius']],
    dialog: [['w-80', 'Width 80', 'w'], ['w-96', 'Width 96', 'w'], ['gap-4', 'Gap 4', 'gap'], ['bg-surface-1', 'Surface 1 background', 'bg'], ['bg-page', 'Page background', 'bg']],
    menu: [['w-48', 'Width 48', 'w'], ['w-60', 'Width 60', 'w'], ['w-72', 'Width 72', 'w'], ['max-h-96', 'Scroll when tall', 'maxh']],
    sidebar: [['w-64', 'Width 64', 'w'], ['w-80', 'Width 80', 'w'], ['w-96', 'Width 96', 'w'], ['p-4', 'Padding 4', 'p'], ['p-6', 'Padding 6', 'p'], ['gap-2', 'Gap 2', 'gap'], ['gap-4', 'Gap 4', 'gap'], ['bg-surface-1', 'Surface 1 background', 'bg'], ['shadow-lg', 'Large shadow', 'shadow']],
    tabbar: [['even'], ['w-full', 'Full width', 'w']].concat(C_SIZE), group: [['even']],
    tab: function (el) { return el.parentElement && el.parentElement.getAttribute('role') === 'tablist' ? [['selected']] : [['ghost'], ['outlined']]; },
    tabpanel: C_PAD.concat([['gap-4', 'Gap 4', 'gap'], ['col']])
  };
  COMMON.search = COMMON.datepicker = COMMON.input; COMMON.switch = COMMON.radio = COMMON.checkbox; COMMON.ol = COMMON.ul; COMMON.main = COMMON.section;
  COMMON.tabs = COMMON.popwrap = COMMON.other = COMMON.box; COMMON.avatarwide = [['gap-2', 'Gap 2', 'gap'], ['items-center', 'Align centre', 'items']];
  function commonFor(el) {
    var w = whatIs(el), list = COMMON[w.k] || COMMON.other; if (typeof list === 'function') list = list(el);
    var out = [];
    list.forEach(function (x) {
      var e = catalog.filter(function (y) { return y.c === x[0]; })[0];
      if (!e) { e = { k: 'manifest', g: x[2] || x[0], c: x[0], n: x[1] || x[0], x: true, t: false }; catalog.push(e); }
      if (out.indexOf(e) < 0) out.push(e);
    });
    return out;
  }
  // Related styles: a chip's family, shown when its label is clicked.
  var related = null, FAMILY = { p: 'padding', px: 'padding', py: 'padding', pt: 'padding', pb: 'padding', pl: 'padding', pr: 'padding', m: 'margin', mx: 'margin', my: 'margin', mt: 'margin', mb: 'margin', ml: 'margin', mr: 'margin', gap: 'gap', 'gap-x': 'gap', 'gap-y': 'gap',
    display: 'layout', center: 'layout', cols: 'columns', items: 'alignment', justify: 'alignment', self: 'alignment', talign: 'text alignment', tsize: 'text size', weight: 'weight', family: 'font', leading: 'line and letter spacing', tracking: 'line and letter spacing',
    tcolor: 'text colour', bg: 'background', bblur: 'background', bgsize: 'background', bgpos: 'background', bgrep: 'background', bcolor: 'border', bw: 'border', bstyle: 'border', 'border-t': 'border', 'border-b': 'border', 'border-l': 'border', 'border-r': 'border', radius: 'corners',
    shadow: 'shadow', opacity: 'opacity', blur: 'blur', maxw: 'width', w: 'width', minw: 'width', h: 'height', minh: 'height', tone: 'colours', look: 'look', msize: 'size', pos: 'position', z: 'position', 'inset-0': 'position', 'top-0': 'position', 'bottom-0': 'position', 'left-0': 'position', 'right-0': 'position' };
  function family(e) { return FAMILY[e.g] || GROUPS[e.k].toLowerCase(); }
  function showRelated(c) {
    var e = catalog && catalog.filter(function (x) { return x.c === c.split(':').pop(); })[0], q = panel.querySelector('[name=q]'); if (!q) return;
    if (!e) { q.value = c; fillStyles(c); q.focus(); return; }
    var f = family(e); related = { f: f, label: f.charAt(0).toUpperCase() + f.slice(1) };
    q.value = related.label; fillStyles(related.label); q.focus(); q.select();
  }
  // What Enter adds in Styles: a style by its exact name, one typed class, or several that read as classes.
  function typedClasses(raw) {
    raw = raw.trim(); if (!raw || (related && raw === related.label)) return null;
    var low = raw.toLowerCase(), named = catalog && catalog.filter(function (e) { return e.n.toLowerCase() === low; })[0];
    if (named) return [named.c];
    var cs = raw.split(/\s+/);
    if (cs.some(function (c) { return !CLASS_OK.test(c); })) return null;
    if (cs.length > 1 && !cs.every(function (c) { return /[-:\/\[\]0-9]/.test(c) || (catalog && catalog.some(function (e) { return e.c === c; })); })) return null;
    return cs;
  }
  function stylesEnter(q) {
    var el = styleEl(), cs = el && typedClasses(q.value);
    if (!cs) { var first = panel.querySelector('.list .it'); if (first && q.value.trim()) first.click(); return; }
    if (cs.length === 1 && catalog && catalog.some(function (e) { return e.k === 'grad' && e.c === cs[0]; })) { q.value = ''; fillStyles(''); toggleGrad(el, cs[0]); return; }
    var on = classesOf(el), add = [], remove = [];
    cs.forEach(function (c) {
      if (on.indexOf(c) >= 0 || add.indexOf(c) >= 0) return;
      add.push(c);
      var entry = catalog && catalog.filter(function (e) { return e.c === c; })[0];
      if (entry) on.forEach(function (x) { if (remove.indexOf(x) < 0 && catalog.some(function (e) { return e.c === x && e.g === entry.g && e.k === entry.k; })) remove.push(x); });
    });
    q.value = ''; fillStyles('');
    if (add.length) saveClasses(el, add, remove);
  }
  function toggleClass(c, tag) {
    var el = styleEl(); if (!el) return; if (!catalog) catalog = buildCatalog();
    if (catalog.some(function (e) { return e.k === 'grad' && e.c === c; })) return toggleGrad(el, c, tag);
    if (!CLASS_OK.test(c)) return;
    var on = classesOf(el), entry = catalog && catalog.filter(function (e) { return e.c === c; })[0], add = [], remove = [];
    if (on.indexOf(c) >= 0) remove.push(c);
    else {
      add.push(c);
      if (entry) (panelGroup && multi ? anyClasses() : on).forEach(function (x) { if (x !== c && catalog.some(function (e) { return e.c === x && e.g === entry.g && e.k === entry.k; })) remove.push(x); });
    }
    saveClasses(el, add, remove);
  }
  // One theme gradient per element: choosing one takes off the others; removing one takes its text classes too.
  function toggleGrad(el, c, tag) {
    var on = classesOf(el), e = catalog.filter(function (x) { return x.k === 'grad' && x.c === c; })[0], parts = c.split(' '), add = [], remove = [];
    var grads = catalog.filter(function (x) { return x.k === 'grad' && x.c.indexOf(' ') < 0; }).map(function (x) { return x.c; });
    var drop = function (x) { if (on.indexOf(x) >= 0 && remove.indexOf(x) < 0 && add.indexOf(x) < 0) remove.push(x); };
    if (tag || gradOn(e, on)) {
      parts.concat(GRAD_TEXT.split(' ')).forEach(drop);
    } else {
      parts.forEach(function (x) { if (on.indexOf(x) < 0) add.push(x); });
      grads.forEach(function (x) { if (parts.indexOf(x) < 0) drop(x); });
      if (parts.length === 1) GRAD_TEXT.split(' ').forEach(drop);
      else on.forEach(function (x) { if (catalog.some(function (y) { return y.g === 'tcolor' && y.c === x; })) drop(x); });
    }
    if (add.length || remove.length) saveClasses(el, add, remove);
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
    if (panelGroup && multi) { groupClasses(add, remove); return; }
    var body = Object.assign(identity(el), { set: {}, classes: { add: add, remove: remove } }), back = { classes: { add: remove, remove: add } }, inst = instanceOf(el);
    if (inst) { body.instance = inst; if (copyScope() === 'component') body.copies = 'every'; }
    applyTo(el, body); fillStyles(qValue());
    post('/__edit/attr', body).then(function (res) {
      if (res.status === 'written' && res.undo) { everyCopy(res, body, el); return; }
      if (res.status === 'written') { attrApplied(res, body, el); rememberAttr(res, body, el); return; }
      if (res.status === 'noop') return;
      applyTo(el, back); fillStyles(qValue()); toast(res.reason || 'Not saved.', true);
    }, function (e) { applyTo(el, back); fillStyles(qValue()); toast(serverError(e), true); });
  }
  function qValue() { var q = panel.querySelector('[name=q]'); return q ? q.value : ''; }

  // Settings each kind of element offers, in order, in plain words. Tooltip always comes last.
  var inForm = function (el) { return !!el.closest('form'); };
  var REQ = { t: 'sw', a: 'required', l: 'Required' }, DIS = { t: 'sw', a: 'disabled', l: 'Disabled' }, PH = { t: 'text', a: 'placeholder', l: 'Placeholder' };
  var FNAME = { t: 'text', a: 'name', l: 'Field name', tip: 'What this answer is called when the form is sent', when: inForm };
  var LBL = { t: 'label' }, MANY = function (el) { return !/^(checkbox|radio|switch|hidden)$/.test(whatIs(el).k); };
  var TYPED = function (el) { return /^(|text|email|password|tel|url|search)$/.test((el.getAttribute('type') || '').toLowerCase()); };
  var NUMBER = function (el) { return el.getAttribute('type') === 'number'; };
  var PLAIN_BUTTON = function (el) { return (el.tagName === 'BUTTON' || (el.tagName === 'A' && el.getAttribute('role') === 'button')) && !directive(el, /^x-(colorpicker|date|combobox|dropdown|tab)(\.|$)/); };
  var SETS = {
    input: [LBL, { t: 'pick', a: 'type', l: 'Kind', o: [[null, 'Text'], ['email', 'Email'], ['number', 'Number'], ['password', 'Password'], ['tel', 'Phone number'], ['url', 'Web address']] }, PH,
      { t: 'text', a: 'value', l: 'Starting text' }, REQ,
      { t: 'num', a: 'min', l: 'Smallest number', when: NUMBER }, { t: 'num', a: 'max', l: 'Largest number', when: NUMBER }, { t: 'num', a: 'step', l: 'Count by', when: NUMBER },
      { t: 'num', a: 'minlength', l: 'Fewest characters', when: TYPED }, { t: 'num', a: 'maxlength', l: 'Most characters', when: TYPED },
      FNAME, { t: 'sw', a: 'readonly', l: 'Read only' }, DIS],
    search: [LBL, PH, FNAME, DIS],
    textarea: [LBL, PH, { t: 'num', a: 'rows', l: 'Height in lines' }, REQ, { t: 'num', a: 'minlength', l: 'Fewest characters' }, { t: 'num', a: 'maxlength', l: 'Most characters' }, FNAME, DIS],
    select: [LBL, { t: 'opts' }, REQ, FNAME, DIS],
    checkbox: [LBL, { t: 'pick', a: 'role', l: 'Show as', o: [[null, 'Checkbox'], ['switch', 'Switch']] }, { t: 'sw', a: 'checked', l: 'Ticked to start' }, { t: 'sw', a: 'required', l: 'Must be ticked' }, FNAME, DIS],
    switch: [LBL, { t: 'pick', a: 'role', l: 'Show as', o: [['switch', 'Switch'], [null, 'Checkbox']] }, { t: 'sw', a: 'checked', l: 'On to start' }, { t: 'sw', a: 'required', l: 'Must be on' }, FNAME, DIS],
    radio: [LBL, { t: 'sw', a: 'checked', l: 'Chosen to start' }, DIS],
    range: [LBL, { t: 'num', a: 'min', l: 'Lowest', ph: '0' }, { t: 'num', a: 'max', l: 'Highest', ph: '100' }, { t: 'num', a: 'step', l: 'Steps of', ph: '1' }, { t: 'num', a: 'value', l: 'Starting value' }, FNAME, DIS],
    combobox: [LBL, { t: 'modsw', base: 'x-combobox', m: 'multiple', l: 'Allow several' }, { t: 'modsw', base: 'x-combobox', m: 'chips', l: 'Show as chips' }, FNAME, DIS],
    datepicker: [LBL, { t: 'mod', base: 'x-date', l: 'Selection', o: [['', 'One date'], ['.range', 'A range'], ['.multiple', 'Several dates']] },
      { t: 'pick', a: 'format', l: 'Date style', o: [[null, 'Medium (Jun 15, 2026)'], ['short', 'Short (6/15/26)'], ['long', 'Long (June 15, 2026)'], ['full', 'Full (Monday, June 15, 2026)'], ['relative', 'Relative (in 3 days)'], ['iso', 'ISO (2026-06-15)']], redraw: 1 }, PH, FNAME, DIS],
    colour: [{ t: 'cpanels', when: function (el) { return el.hasAttribute('x-colorpicker.swatch'); } }, LBL, FNAME, DIS],
    button: [{ t: 'action', when: PLAIN_BUTTON },
      { t: 'mod', base: 'x-dropdown', l: 'Opens on', o: [['', 'Click'], ['.hover', 'Hover'], ['.context', 'Right-click']], when: function (el) { return !!directive(el, /^x-dropdown(\.|$)/); } },
      { t: 'sw', a: 'disabled', l: 'Disabled', when: function (el) { return el.tagName === 'BUTTON'; } }],
    form: [{ t: 'formto' }, { t: 'formname', when: function (el) { return /^\/_forms/.test(el.getAttribute('action') || ''); } },
      { t: 'text', a: 'action', l: 'Web address', ph: 'https://', when: function (el) { return /^https?:/.test(el.getAttribute('action') || '') || el._peWeb; } },
      { t: 'after', when: function (el) { return !!el.getAttribute('action'); } }],
    code: [{ t: 'pick', a: 'x-code', l: 'Language', o: [['', 'Detect automatically'], ['plaintext', 'Plain text'], ['html', 'HTML'], ['css', 'CSS'], ['javascript', 'JavaScript'], ['typescript', 'TypeScript'], ['json', 'JSON'], ['bash', 'Shell'], ['python', 'Python'], ['markdown', 'Markdown'], ['yaml', 'YAML'], ['sql', 'SQL'], ['php', 'PHP']], redraw: 1 },
      { t: 'text', a: 'name', l: 'Title', redraw: 1 }, { t: 'sw', a: 'lines', l: 'Line numbers', redraw: 1 }, { t: 'sw', a: 'copy', l: 'Copy button', redraw: 1 }, { t: 'sw', a: 'collapse', l: 'Shorten long code', redraw: 1 }, { t: 'sw', a: 'edit', l: 'Editable', redraw: 1 }],
    icon: [{ t: 'icon' }, { t: 'text', a: 'aria-label', l: 'Description', tip: 'Read aloud by screen readers. Leave empty when the icon is only decoration.' }],
    svg: [{ t: 'svgcode' }, { t: 'text', a: 'aria-label', l: 'Description', tip: 'Read aloud by screen readers. Leave empty when the drawing is only decoration.', when: function (el) { return el.tagName.toLowerCase() === 'svg'; } }],
    avatar: [{ t: 'avatar' }],
    tabs: [{ t: 'tabsbar' }],
    divider: [{ t: 'divmid', when: function (el) { return el.tagName !== 'HR'; } }],
    chart: [{ t: 'chart' }],
    ol: [{ t: 'pick', a: 'type', l: 'Numbering style', o: [[null, '1, 2, 3'], ['a', 'a, b, c'], ['A', 'A, B, C'], ['i', 'i, ii, iii'], ['I', 'I, II, III']] }, { t: 'num', a: 'start', l: 'Start at', ph: '1' }, { t: 'sw', a: 'reversed', l: 'Count down' }],
    image: [{ t: 'sw', a: 'loading', v: 'lazy', l: 'Load when scrolled into view' }],
    video: [{ t: 'sw', a: 'controls', l: 'Show controls' }, { t: 'sw', a: 'autoplay', also: ['muted', 'playsinline'], l: 'Play automatically' }, { t: 'sw', a: 'loop', l: 'Loop' }, { t: 'sw', a: 'muted', l: 'Muted' }],
    audio: [{ t: 'sw', a: 'controls', l: 'Show controls' }, { t: 'sw', a: 'autoplay', l: 'Play automatically' }, { t: 'sw', a: 'loop', l: 'Loop' }],
    frame: [{ t: 'sw', a: 'allowfullscreen', l: 'Allow full screen' }],
    accordion: [{ t: 'sw', a: 'open', l: 'Open at start' }],
    dialog: [{ t: 'popname' }, { t: 'pick', a: 'popover', l: 'Close when clicking outside', o: [['', 'Yes'], ['manual', 'No']] }],
    sidebar: [{ t: 'popname' }, { t: 'pick', a: 'popover', l: 'Close when clicking outside', o: [['', 'Yes'], ['manual', 'No']] }],
    menu: [{ t: 'popname' }, { t: 'cls', l: 'Position', o: [[null, 'Below, start'], ['bottom', 'Below, centre'], ['bottom-end', 'Below, end'], ['top-start', 'Above, start'], ['top', 'Above, centre'], ['top-end', 'Above, end'], ['start-top', 'To the start'], ['end-top', 'To the end']] }]
  };
  // The popovers on the page a button can open, by what they are.
  // A menu's name: its own name, heading, a readable id, or the words of the button that opens it.
  function popName(p) {
    var nm = (p.getAttribute('aria-label') || '').trim(); if (nm) return nm;
    var h = p.querySelector('h1,h2,h3,h4,h5,h6,.h3,.h4'); if (h && h.textContent.trim()) return h.textContent.replace(/\s+/g, ' ').trim().slice(0, 40);
    if (!/^el-[a-z]+-\d+$|-[0-9a-f]{4}$/.test(p.id)) { var id = p.id.replace(/[-_]+/g, ' ').trim(); return id.charAt(0).toUpperCase() + id.slice(1); }
    var by = null;
    document.querySelectorAll('button,[role=button]').forEach(function (b) { if (!by && Array.prototype.some.call(b.attributes, function (a) { return /^(popovertarget|x-dropdown)(\.|$)/.test(a.name) && a.value === p.id; }) && b.textContent.trim()) by = b; });
    return by ? by.textContent.replace(/\s+/g, ' ').trim().slice(0, 40) : '';
  }
  // The menus on the page a button can open: [id, name, , kind].
  function popovers() {
    var out = [], n = 0;
    document.querySelectorAll('[popover][id]').forEach(function (p) {
      if (p.closest('[data-preview-edit-ui]') || p === host || /^(mnfst-|combobox-menu-)/.test(p.id) || p.getAttribute('role') === 'listbox' || p.closest('[x-colorpicker],.colorpicker,.date-picker,.combobox,[x-date],[x-combobox],[x-code],[x-code-group]')) return;
      var kind = whatIs(p).n.replace(/ (box|panel)$/, ''); n++;
      out.push([p.id, popName(p) || kind + ' ' + n, null, null, null, kind]);
    });
    return out;
  }
  // A button's one action: its form role, the message it shows, or the menu it opens.
  var ACTIONS = [['none', 'Nothing'], ['link', 'Go to a page'], ['submit', 'Send the form'], ['reset', 'Clear the form'], ['toast', 'Show a message']];
  var OPEN_MODES = [['toggle', 'Opens and closes it'], ['show', 'Only opens it'], ['hide', 'Only closes it']];
  function toastName(el) { return directive(el, /^x-toast(\.|$)/); }
  function actionOf(el) {
    if (el.tagName === 'A') return 'link';
    if (toastName(el)) return 'toast';
    if (el.hasAttribute('popovertarget')) return 'open:' + el.getAttribute('popovertarget');
    var ty = (el.getAttribute('type') || '').toLowerCase();
    return ty === 'reset' ? 'reset' : ty === 'submit' || (!ty && inForm(el)) ? 'submit' : 'none';
  }
  function actionsFor(el) {
    var form = inForm(el), out = ACTIONS.filter(function (x) { return /^(submit|reset)$/.test(x[0]) ? form : true; }), pops = popovers(), pid = el.getAttribute('popovertarget');
    if (pid && !pops.some(function (p) { return p[0] === pid; })) pops.push([pid, pid]);
    if (pops.length) out = out.concat([['-', 'Open a menu']], pops.map(function (p) { return ['open:' + p[0], p[1], null, null, null, p[5]]; }));
    return out;
  }
  function setAction(v) {
    var st = popState, el = st && st.el; if (!el) return;
    if ((v === 'link') !== (el.tagName === 'A')) {
      structure('linkbutton', el, v === 'link' ? { to: 'a', href: '/' } : { to: 'button' }, { outer: el, then: function (r) {
        var n = r && r.nodes && r.nodes[0]; if (!n) return; select(n); reopen(n, 'settings', v === 'link' ? '[name=href]' : null);
        if (v !== 'link' && (v !== 'none' || inForm(n)) && popState && popState.el === n) setAction(v);
      } });
      return;
    }
    var was = actionOf(el), tn = toastName(el), form = inForm(el), open = /^open:/.test(v);
    if (tn && v !== 'toast') liveSet(tn, null);
    if (!open) { liveSet('popovertarget', null); liveSet('popovertargetaction', null); }
    if (v === 'submit') liveSet('type', el.getAttribute('type') === 'submit' ? 'submit' : null);
    else if (v === 'reset') liveSet('type', 'reset');
    else liveSet('type', form ? 'button' : null);
    if (v === 'toast' && !tn) liveSet('x-toast', tipValue('Done'));
    if (open) liveSet('popovertarget', v.slice(5));
    commitPop();
    if (v !== was) setTimeout(function () { if (popState && popState.el === el) showTab('settings', v === 'toast' ? '[name=toastmsg]' : null); }, 0);
  }
  PICKS.action = function () {
    var el = popState && popState.el; if (!el) return null;
    return { cur: actionOf(el), items: actionsFor(el), set: function (v) { setAction(v); } };
  };
  PICKS.actmode = function () {
    var el = popState && popState.el; if (!el || !el.hasAttribute('popovertarget')) return null;
    var pa = el.getAttribute('popovertargetaction'), cur = pa === 'show' || pa === 'hide' ? pa : 'toggle';
    return { cur: cur, items: OPEN_MODES, set: function (v) { if (v === cur) return; liveSet('popovertargetaction', v === 'toggle' ? null : v); commitPop(); setTimeout(function () { if (popState && popState.el === el) showTab('settings'); }, 0); } };
  };
  var TOAST_LOOKS = [['', 'Plain'], ['brand', 'Brand'], ['accent', 'Accent'], ['positive', 'Positive'], ['negative', 'Negative']];
  PICKS.toastlook = function () {
    var el = popState && popState.el, tn = el && toastName(el); if (!tn) return null;
    var mods = tn.split('.').slice(1), cur = mods.filter(function (m) { return /^(brand|accent|positive|negative)$/.test(m); })[0] || '';
    return { cur: cur, items: TOAST_LOOKS, set: function (v) {
      var keep = mods.filter(function (m) { return !/^(brand|accent|positive|negative)$/.test(m); }), next = 'x-toast' + (v ? '.' + v : '') + (keep.length ? '.' + keep.join('.') : '');
      if (next === tn) return;
      var val = el.getAttribute(tn); liveSet(tn, null); liveSet(next, val); commitPop();
      setTimeout(function () { if (popState && popState.el === el) showTab('settings'); }, 0);
    } };
  };
  // Where a form sends the visitor once it's sent: nowhere (it stays and shows its own message) or a page.
  function redirectOf(el) { var h = el.querySelector('input[name=_redirect]'); return h ? h.getAttribute('value') || '/' : null; }
  function setRedirect(to) {
    var el = popState && popState.el; if (!el) return;
    if (to != null) { to = String(to).trim(); if (!/^\//.test(to)) { toast('Choose a page in this project, like /thanks.', true); return; } }
    if (to === redirectOf(el) && (to != null || el.hasAttribute('x-submit'))) return;
    structure('redirect', el, { to: to }, { outer: el, then: function (r) { var n = r && r.nodes && r.nodes[0]; if (n) { select(n); reopen(n); } } });
  }
  PICKS.after = function () {
    var el = popState && popState.el; if (!el) return null;
    var cur = redirectOf(el) != null ? 'page' : el.hasAttribute('x-submit') ? 'stay' : 'service';
    var mf = /^\/_forms/.test(el.getAttribute('action') || ''), items = [['stay', 'Stay on this page']];
    if (mf || cur === 'page') items.push(['page', 'Go to another page']);
    if (!mf || cur === 'service') items.push(['service', 'Go where the service sends them']);
    return { cur: cur, items: items, set: function (v) {
      if (v === cur) return;
      if (v === 'page') { el._peGo = true; setTimeout(function () { if (popState && popState.el === el) showTab('settings', '[name=aftpage]'); }, 0); return; }
      el._peGo = false;
      if (v === 'stay') { if (redirectOf(el) != null) setRedirect(null); else { liveSet('x-submit', ''); commitPop(); setTimeout(function () { if (popState && popState.el === el) showTab('settings'); }, 0); } }
      else if (redirectOf(el) != null) structure('redirect', el, { to: null, submit: false }, { outer: el, then: function (r) { var n = r && r.nodes && r.nodes[0]; if (n) { select(n); reopen(n); } } });
      else { liveSet('x-submit', null); commitPop(); setTimeout(function () { if (popState && popState.el === el) showTab('settings'); }, 0); }
    } };
  };
  // A page of this site, picked from the list or typed.
  PICKS.pagepick = function (b) {
    var input = b.parentNode.querySelector('input'); loadLinkPages();
    var items = (linkPages || []).map(function (p) { return [p, p, 'translate="no"']; }); if (!items.length) return null;
    return { cur: input.value.trim(), items: items, set: function (v) { input.value = v; input.dispatchEvent(new Event('change', { bubbles: true })); } };
  };
  function pageField(name, label, value, tip) {
    loadLinkPages();
    return '<div class="fld">' + fldName(label, tip) + '<span class="inb"><input type="text" name="' + name + '" value="' + esc(value || '') + '" placeholder="/thanks" aria-label="' + esc(label) + '" spellcheck="false" autocomplete="off">' +
      '<button type="button" class="ib" data-act="pickopen" data-k="pagepick" data-tip="Choose a page" aria-label="Choose a page" aria-haspopup="menu">' + svg('chev', 12) + '</button></span></div>';
  }
  // Charts: the settings written as plain values are edited here; settings from data or code are left to the AI.
  function parseLit(s) {
    var i = 0, n = s.length;
    function ws() { while (i < n && /\s/.test(s.charAt(i))) i++; }
    function fail() { throw new Error('lit'); }
    function str() { var q = s.charAt(i++), out = ''; while (i < n) { var ch = s.charAt(i++); if (ch === q) return out; if (ch === '\n') fail(); if (ch === '\\') { var e = s.charAt(i++); out += e === 'n' ? '\n' : e === 't' ? '\t' : e; } else out += ch; } fail(); }
    function val() {
      ws(); var ch = s.charAt(i), m;
      if (ch === '{') { i++; var o = {}; for (;;) { ws(); if (s.charAt(i) === '}') { i++; return o; } var k; ch = s.charAt(i); if (ch === '"' || ch === "'") k = str(); else { m = /^[A-Za-z_$][\w$]*/.exec(s.slice(i)); if (!m) fail(); k = m[0]; i += k.length; } ws(); if (s.charAt(i++) !== ':') fail(); o[k] = val(); ws(); ch = s.charAt(i++); if (ch === '}') return o; if (ch !== ',') fail(); } }
      if (ch === '[') { i++; var a = []; for (;;) { ws(); if (s.charAt(i) === ']') { i++; return a; } a.push(val()); ws(); ch = s.charAt(i++); if (ch === ']') return a; if (ch !== ',') fail(); } }
      if (ch === '"' || ch === "'") return str();
      m = /^-?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?/i.exec(s.slice(i)); if (m) { i += m[0].length; return parseFloat(m[0]); }
      m = /^(true|false|null)(?![\w$])/.exec(s.slice(i)); if (m) { i += m[0].length; return m[0] === 'true' ? true : m[0] === 'false' ? false : null; }
      fail();
    }
    try { var v = val(); ws(); return i === n && v && typeof v === 'object' && !Array.isArray(v) ? v : null; } catch (e) { return null; }
  }
  function litOut(v) {
    if (v === null || v === undefined) return 'null';
    if (typeof v === 'number') return isFinite(v) ? String(v) : '0';
    if (typeof v === 'boolean') return String(v);
    if (typeof v === 'string') return "'" + v.replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/[\r\n\u2028\u2029]+/g, ' ') + "'";
    if (Array.isArray(v)) return '[' + v.map(litOut).join(', ') + ']';
    return '{ ' + Object.keys(v).filter(function (k) { return v[k] !== undefined; }).map(function (k) { return (/^[A-Za-z_$][\w$]*$/.test(k) ? k : litOut(k)) + ': ' + litOut(v[k]); }).join(', ') + ' }';
  }
  var CHART_TYPES = [['line', 'Line'], ['area', 'Area'], ['bar', 'Bar'], ['pie', 'Pie'], ['donut', 'Donut'], ['scatter', 'Scatter']];
  var CHART_OTHER = { combo: 'Combination', candlestick: 'Candlestick', gauge: 'Gauge', heatmap: 'Heat map', gantt: 'Timeline', timeline: 'Timeline', map: 'Map' };
  // The chart as the panel edits it: its config, with one series per column and one label per row.
  function chartState(el) {
    var name = directive(el, /^x-chart(\.|$)/); if (!name || !/^(DIV|FIGURE|SECTION)$/.test(el.tagName)) return { why: 'data' };
    var raw = el.getAttribute(name) || '', cfg = raw.trim() ? parseLit(raw) : {};
    if (!cfg || el.querySelector(':scope > data')) return { why: 'data', name: name };
    var mod = name.split('.')[1], type = cfg.type || mod || 'line';
    var series = cfg.series, short = false;
    if (!series && Array.isArray(cfg.data)) { series = [{ name: '', data: cfg.data }]; short = true; }
    series = Array.isArray(series) ? series : [];
    var simple = !CHART_OTHER[type] && series.every(function (s) { return s && typeof s === 'object' && Array.isArray(s.data) && s.data.every(function (d) { return d === null || typeof d === 'number'; }); });
    var labels = Array.isArray(cfg.labels) ? cfg.labels.map(function (l) { return l == null ? '' : String(l); }) : [];
    var rows = Math.max(labels.length, series.reduce(function (m, s) { return Math.max(m, s.data ? s.data.length : 0); }, 0));
    while (labels.length < rows) labels.push('');
    return { name: name, cfg: cfg, type: type, series: series, labels: labels, short: short, simple: simple };
  }
  function chartWrite(el, cs) {
    var cfg = {}, src = cs.cfg;
    Object.keys(src).forEach(function (k) { if (k !== 'type' && k !== 'series' && k !== 'data' && k !== 'labels') cfg[k] = src[k]; });
    var out = { type: cs.type };
    if (cs.simple) {
      out.labels = cs.labels;
      var ser = cs.series.map(function (s) { var o = {}; Object.keys(s).forEach(function (k) { o[k] = s[k]; }); o.data = cs.labels.map(function (l, i) { var d = s.data[i]; return d === undefined ? 0 : d; }); if (!o.color) delete o.color; return o; });
      if (cs.short && ser.length === 1 && !ser[0].name && !ser[0].color) out.data = ser[0].data; else out.series = ser;
    } else { if (src.labels) out.labels = src.labels; if (src.series) out.series = src.series; if (src.data) out.data = src.data; }
    Object.keys(cfg).forEach(function (k) { out[k] = cfg[k]; });
    var value = litOut(out), st = popState;
    if (cs.name !== 'x-chart') liveSet(cs.name, null);
    liveSet('x-chart', value);
    cs.name = 'x-chart'; cs.cfg = out;
    try { if (el._chartState) el._chartState.api.update(parseLit(value)); } catch (e) { }
    if (st) commitPop();
  }
  function chartColours() {
    var cs = getComputedStyle(document.documentElement), out = [[null, 'Automatic']];
    [['brand', 'Brand'], ['accent', 'Accent'], ['positive', 'Positive'], ['negative', 'Negative']].forEach(function (c) { if (cs.getPropertyValue('--color-' + c[0] + '-surface').trim()) out.push(['var(--color-' + c[0] + '-surface)', c[1]]); });
    for (var i = 1; i <= 12 && cs.getPropertyValue('--color-chart-' + i).trim(); i++) out.push(['var(--color-chart-' + i + ')', 'Chart colour ' + i]);
    return out;
  }
  function chartHtml(el) {
    var cs = chartState(el);
    if (cs.why) return '<small class="hint">This chart is filled in from data or code. Ask your AI to change it.</small>';
    var types = CHART_TYPES.slice(); if (CHART_OTHER[cs.type]) types.push([cs.type, CHART_OTHER[cs.type]]);
    var tl = (types.filter(function (t) { return t[0] === cs.type; })[0] || [cs.type, cs.type])[1], c = cs.cfg, one = /^(pie|donut)$/.test(cs.type), lines = /^(line|area)$/.test(cs.type);
    var sec = function (t) { return '<hr class="gap"><h5 class="sech">' + esc(t) + '</h5>'; };
    var h = '<div class="fld"><span>Kind of chart</span>' + pickBtn('charttype', tl, 'Kind of chart') + '</div>';
    if (lines) h += '<div class="fld"><span>Line shape</span>' + pickBtn('chartcurve', { linear: 'Straight', step: 'Steps', natural: 'Natural' }[c.curve] || 'Smooth', 'Line shape') + '</div>';
    h += sec(one ? 'Slices' : 'Data');
    if (cs.simple) {
      var ser = one ? cs.series.slice(0, 1) : cs.series, cols = ser.length;
      h += '<div class="cgrid" style="grid-template-columns:minmax(64px,1fr) repeat(' + Math.max(cols, 1) + ',minmax(72px,1.3fr)) 18px">' +
        '<span class="ch">' + (one ? 'Slice' : 'Label') + '</span>' +
        ser.map(function (s, j) {
          if (one) return '<span class="ch">Value</span>';
          var col = chartColourName(s.color), bg = s.color || 'var(--color-chart-' + (j % 9 + 1) + ', currentColor)';
          return '<span class="cser" role="group" aria-label="Series ' + (j + 1) + '"><button type="button" class="csw" data-act="pickopen" data-k="chartcol" data-i="' + j + '" aria-label="Series colour: ' + esc(col) + '" data-tip="' + esc(col) + '" style="background:' + esc(bg) + '"></button>' +
            '<input type="text" name="ch:ser:' + j + '" value="' + esc(s.name || '') + '" placeholder="Series ' + (j + 1) + '" aria-label="Series name" spellcheck="false" autocomplete="off"></span>';
        }).join('') + '<span></span>' +
        (one || cols < 2 ? '' : '<span></span>' + ser.map(function (s, j) { return '<button type="button" class="cx wide" data-act="chart" data-op="rmser" data-i="' + j + '">' + svg('close', 10) + '<span>Remove</span></button>'; }).join('') + '<span></span>') +
        cs.labels.map(function (l, r) {
          return '<input type="text" name="ch:lab:' + r + '" value="' + esc(l) + '" aria-label="Label" spellcheck="false" autocomplete="off">' +
            ser.map(function (s, j) { var d = s.data[r]; return '<input type="text" name="ch:val:' + r + ':' + j + '" value="' + esc(d == null ? '' : String(d)) + '" inputmode="decimal" aria-label="Value" spellcheck="false" autocomplete="off">'; }).join('') +
            (cs.labels.length > 1 ? '<button type="button" class="cx" data-act="chart" data-op="rmrow" data-i="' + r + '" aria-label="Remove row">' + svg('close', 10) + '</button>' : '<span></span>');
        }).join('') + '</div><div class="cadd"><button type="button" data-act="chart" data-op="addrow">' + svg('plus', 12) + '<span>' + (one ? 'Add a slice' : 'Add a row') + '</span></button>' + (one ? '' : '<button type="button" data-act="chart" data-op="addser">' + svg('plus', 12) + '<span>Add a series</span></button>') + '</div>';
    } else h += '<small class="hint">This kind of chart has detailed data. Ask your AI to change it.</small>';
    var sw = function (k, l, def) { return toggle('chsw:' + k, l, c[k] == null ? def : !!c[k]); };
    h += sec('Show');
    if (/^(bar|area)$/.test(cs.type) && cs.series.length > 1) h += sw('stacked', 'Stack the series', false);
    if (/^(line|area|combo)$/.test(cs.type)) h += sw('points', 'Points', true);
    h += sw('dataLabels', 'Values', false) + sw('legend', 'Legend', true);
    if (!one) h += sw('axis', 'Axis labels', true) + sw('grid', 'Grid lines', true);
    h += sw('tooltip', 'Details on hover', true) + sec('Size and description') +
      '<label class="fld"><span>Height</span><input type="text" name="ch:height" value="' + esc(c.height == null ? '' : String(c.height)) + '" placeholder="240" inputmode="numeric" spellcheck="false" autocomplete="off"></label>' +
      '<label class="fld">' + fldName('Description', 'Read aloud by screen readers') + '<input type="text" name="ch:title" value="' + esc(c.title || '') + '" spellcheck="false" autocomplete="off"></label>';
    return h;
  }
  function chartColourName(v) { var hit = chartColours().filter(function (c) { return c[0] === (v || null); })[0]; return hit ? hit[1] : v || 'Automatic'; }
  function chartEdit(el, fn, again) { var cs = chartState(el); if (cs.why) return; if (fn(cs) === false) return; chartWrite(el, cs); if (again) setTimeout(function () { if (popState && popState.el === el) showTab('settings', again === true ? null : again); }, 0); }
  function chartInput(t) {
    var el = popState && popState.el; if (!el || !/^ch(sw)?:/.test(t.name)) return false;
    var p = t.name.split(':');
    if (p[0] === 'chsw') { chartEdit(el, function (cs) { cs.cfg[p[1]] = t.checked; }); return true; }
    if (p[1] === 'height') { var hv = t.value.trim(); if (hv && !/^\d{2,4}$/.test(hv)) { toast('Use a height in pixels, like 240.', true); return true; } chartEdit(el, function (cs) { if (hv) cs.cfg.height = +hv; else delete cs.cfg.height; }); return true; }
    if (p[1] === 'title') { chartEdit(el, function (cs) { if (t.value.trim()) cs.cfg.title = t.value.trim(); else delete cs.cfg.title; }); return true; }
    if (p[1] === 'ser') { chartEdit(el, function (cs) { var s = cs.series[+p[2]]; if (!s) return false; s.name = t.value.trim(); }); return true; }
    if (p[1] === 'lab') { chartEdit(el, function (cs) { cs.labels[+p[2]] = t.value.trim(); }); return true; }
    if (p[1] === 'val') {
      var v = t.value.trim(); v = /^-?\d+,\d{1,2}$/.test(v) ? v.replace(',', '.') : v.replace(/,/g, '');
      if (v !== '' && !/^-?(\d+\.?\d*|\.\d+)$/.test(v)) { toast('Use a number here, like 42 or 3.5.', true); return true; }
      chartEdit(el, function (cs) { var s = cs.series[+p[3]]; if (!s) return false; s.data[+p[2]] = v === '' ? null : parseFloat(v); });
      return true;
    }
    return false;
  }
  function chartAct(b) {
    var el = popState && popState.el; if (!el) return;
    var op = b.getAttribute('data-op'), i = +b.getAttribute('data-i');
    if (op === 'addrow') chartEdit(el, function (cs) { cs.labels.push(''); cs.series.forEach(function (s) { s.data.push(0); }); }, '[name="ch:lab:' + chartState(el).labels.length + '"]');
    else if (op === 'rmrow') chartEdit(el, function (cs) { cs.labels.splice(i, 1); cs.series.forEach(function (s) { s.data.splice(i, 1); }); }, true);
    else if (op === 'addser') chartEdit(el, function (cs) { cs.short = false; cs.series.push({ name: 'Series ' + (cs.series.length + 1), data: cs.labels.map(function () { return 0; }) }); }, '[name="ch:ser:' + chartState(el).series.length + '"]');
    else if (op === 'rmser') chartEdit(el, function (cs) { cs.series.splice(i, 1); }, true);
  }
  PICKS.charttype = function () {
    var el = popState && popState.el, cs = el && chartState(el); if (!cs || cs.why) return null;
    var types = CHART_TYPES.slice(); if (CHART_OTHER[cs.type]) types.push([cs.type, CHART_OTHER[cs.type]]);
    return { cur: cs.type, items: types, set: function (v) { chartEdit(el, function (s) { if (s.type === v) return false; if (!s.simple && !CHART_OTHER[v]) { toast('This kind of chart has detailed data. Ask your AI to change it.', true); return false; } s.type = v; }, true); } };
  };
  PICKS.chartcurve = function () {
    var el = popState && popState.el, cs = el && chartState(el); if (!cs || cs.why) return null;
    return { cur: cs.cfg.curve || 'monotone', items: [['monotone', 'Smooth'], ['linear', 'Straight'], ['step', 'Steps'], ['natural', 'Natural']], set: function (v) { chartEdit(el, function (s) { if (v === 'monotone') delete s.cfg.curve; else s.cfg.curve = v; }, true); } };
  };
  PICKS.chartcol = function (b) {
    var el = popState && popState.el, cs = el && chartState(el), j = +b.getAttribute('data-i'); if (!cs || cs.why || !cs.series[j]) return null;
    return { cur: cs.series[j].color || null, items: chartColours().map(function (o) { return [o[0], o[1], null, null, o[0] || 'var(--color-chart-' + (j % 9 + 1) + ', currentColor)']; }), set: function (v) { chartEdit(el, function (s) { if (v && v !== 'null') s.series[j].color = v; else delete s.series[j].color; }, true); } };
  };
  function ctrlsFor(el) { return (SETS[whatIs(el).k] || []).filter(function (c) { return !c.when || c.when(el); }); }
  function optsOf(c, el) { return typeof c.o === 'function' ? c.o(el) : c.o; }
  function modsOf(el, base) { var n = directive(el, new RegExp('^' + base.replace(/\./g, '\\.') + '(\\.|$)')); return n ? { name: n, mods: n.slice(base.length) } : null; }
  // The option a pick shows now: by attribute value, class, or directive modifier.
  function pickIndex(c, el, a) {
    var o = optsOf(c, el), v;
    if (c.t === 'cls') { var on = classesOf(el); v = null; o.forEach(function (x) { if (x[0] && on.indexOf(x[0]) >= 0) v = x[0]; }); }
    else if (c.t === 'mod') { var m = modsOf(el, c.base); v = m ? m.mods : ''; }
    else { v = a[c.a] == null ? null : a[c.a]; if (c.shown) v = c.shown(el, v); }
    for (var i = 0; i < o.length; i++) if (o[i][0] === v) return i;
    return -1;
  }
  function fldName(text, tip) { return '<span>' + esc(text) + (tip ? infoTip(tip) : '') + '</span>'; }
  function ctrlHtml(c, i, el, a) {
    var name = 's:' + i, lab = esc(c.l || '');
    if (c.t === 'text' || c.t === 'num') return '<label class="fld">' + fldName(c.l || '', c.tip) + '<input type="text" name="' + name + '" value="' + esc(a[c.a] == null ? '' : a[c.a]) + '"' + (c.ph ? ' placeholder="' + esc(c.ph) + '"' : '') + (c.t === 'num' ? ' inputmode="decimal"' : '') + ' spellcheck="false" autocomplete="off"></label>';
    if (c.t === 'sw') return toggle(name, c.l, a[c.a] != null && (c.v == null || a[c.a] === c.v));
    if (c.t === 'modsw') { var m = modsOf(el, c.base); return toggle(name, c.l, !!m && m.mods.split('.').indexOf(c.m) >= 0); }
    if (c.t === 'pick' || c.t === 'cls' || c.t === 'mod') {
      var o = optsOf(c, el), at = pickIndex(c, el, a), cur = at >= 0 ? o[at][1] : (c.t === 'pick' ? a[c.a] : '');
      return '<div class="fld"><span>' + lab + '</span><button class="dd" data-act="pickopen" data-k="set" data-i="' + i + '" aria-haspopup="menu" aria-label="' + lab + '"><span>' + esc(cur) + '</span>' + svg('chev', 12) + '</button></div>';
    }
    if (c.t === 'action') {
      var ac = actionOf(el), ah = '<div class="fld"><span>Action</span>' + pickBtn('action', (actionsFor(el).filter(function (x) { return x[0] === ac; })[0] || ACTIONS[0])[1], 'Action') + '</div>';
      if (/^open:/.test(ac)) { var pa = el.getAttribute('popovertargetaction'); ah += '<div class="fld"><span>Each click</span>' + pickBtn('actmode', OPEN_MODES.filter(function (x) { return x[0] === (pa === 'show' || pa === 'hide' ? pa : 'toggle'); })[0][1], 'Each click') + '</div>'; }
      if (ac === 'toast') {
        var tn = toastName(el), tm = tipText(el.getAttribute(tn) || ''), look = tn.split('.').filter(function (m) { return /^(brand|accent|positive|negative)$/.test(m); })[0] || '';
        ah += tm == null ? '<small class="hint">This message is filled in from data or code. Ask your AI to change it.</small>' : '<label class="fld"><span>Message</span><input type="text" name="toastmsg" value="' + esc(tm) + '" spellcheck="false" autocomplete="off"></label>';
        ah += '<div class="fld"><span>Message colour</span>' + pickBtn('toastlook', (TOAST_LOOKS.filter(function (x) { return x[0] === look; })[0] || TOAST_LOOKS[0])[1], 'Message colour') + '</div>';
      }
      return ah;
    }
    if (c.t === 'after') {
      var rd = redirectOf(el), go = rd != null || el._peGo, svc = !el.hasAttribute('x-submit') && !go;
      return '<div class="fld"><span>After sending</span>' + pickBtn('after', go ? 'Go to another page' : svc ? 'Go where the service sends them' : 'Stay on this page', 'After sending') + '</div>' +
        (go ? pageField('aftpage', 'Page', rd, 'Where visitors land once the form is sent') + '<small class="hint">Visitors leave this page when they send it, so the form\'s own thank-you message won\'t show.</small>' : '');
    }
    if (c.t === 'chart') return chartHtml(el);
    if (c.t === 'label') {
      if (labelState(el).apart) return '';
      var ls = labelState(el), pos = ls.checks ? [['after', 'After'], ['before', 'Before'], ['hidden', 'Hidden']] : [['above', 'Above'], ['beside', 'Beside'], ['hidden', 'Hidden']], pl = pos.filter(function (p) { return p[0] === ls.pos; })[0];
      return '<label class="fld"><span>Label</span><input type="text" name="lbltext" value="' + esc(ls.text) + '" spellcheck="false" autocomplete="off"></label>' +
        '<div class="fld"><span>Label position</span><button class="dd" data-act="pickopen" data-k="lblpos" aria-haspopup="menu" aria-label="Label position"><span>' + esc(pl ? pl[1] : 'Hidden') + '</span>' + svg('chev', 12) + '</button></div>';
    }
    if (c.t === 'opts') return plainOptions(el) ? '<label class="fld"><span>Options, one per line</span><textarea name="options" rows="4" spellcheck="false">' + esc(Array.prototype.map.call(el.options, function (o) { return o.textContent.trim(); }).join('\n')) + '</textarea></label>' : '';
    if (c.t === 'formto' || c.t === 'formname') {
      var act = a.action || '', to = /^\/_forms/.test(act) ? 1 : act || el._peWeb ? 2 : 0;
      if (c.t === 'formname') return '<label class="fld">' + fldName('Form name', 'The name your submissions are filed under') + '<input type="text" name="formname" value="' + esc(act.replace(/^\/_forms\/?/, '')) + '" placeholder="contact" spellcheck="false" autocomplete="off"></label>';
      return '<div class="fld"><span>Send to</span><button class="dd" data-act="pickopen" data-k="formto" aria-haspopup="menu" aria-label="Send to"><span>' + ['Nowhere yet', 'Manifest Forms', 'Another service'][to] + '</span>' + svg('chev', 12) + '</button></div>' +
        (to === 1 ? '<small class="hint">Submissions arrive once forms are set up on Manifest hosting. Ask your AI to set them up.</small>' : '');
    }
    if (c.t === 'icon') {
      var iv = a['x-icon'] || '', ip = iv.split(':');
      return '<div class="fld"><span>Icon</span><button class="dd" data-act="iconpick" aria-label="Choose an icon">' + (ip[1] ? '<img alt="" width="16" height="16" src="https://api.iconify.design/' + esc(ip[0]) + '/' + esc(ip[1]) + '.svg">' : '') + '<span translate="no">' + esc(iv || 'Choose an icon') + '</span>' + svg('chev', 12) + '</button></div>';
    }
    if (c.t === 'svgcode') {
      var file = el.getAttribute('x-svg') != null;
      return '<label class="fld">' + fldName('SVG code', 'Paste the code of an SVG drawing') + '<textarea name="svgcode" rows="6" class="mono" spellcheck="false" placeholder="<svg …>">' + esc(file ? '' : svgMarkup(el)) + '</textarea></label>' +
        '<label class="fld">' + fldName('Or load from', 'A file in this project, like /assets/icon.svg, or a web address') + '<input type="text" name="svgfrom" value="' + esc(file ? tipText(el.getAttribute('x-svg')) || '' : '') + '" placeholder="/assets/icon.svg or https://" spellcheck="false" autocomplete="off"></label>';
    }
    if (c.t === 'popname') return field('a:aria-label', 'Name', a['aria-label'], ' placeholder="' + esc(popName(el) || 'Settings') + '"', 'Shown in button actions and read aloud by screen readers');
    if (c.t === 'cpanels') {
      var cp = cpPanels(el);
      if (!cp) return '<small class="hint">This picker\'s menu is set up in the page\'s code. Ask your AI to change it.</small>';
      return '<h5 class="sech">Menu shows</h5>' + CP_PANELS.map(function (x) { return toggle('cp:' + x[0], x[1], cp.indexOf(x[0]) >= 0); }).join('') +
        '<label class="fld">' + fldName('Starting colour', 'Any CSS colour, like #3b82f6') + '<input type="text" name="cpvalue" value="' + esc(el.getAttribute('value') || '') + '" placeholder="#3b82f6" spellcheck="false" autocomplete="off"></label><hr class="gap">';
    }
    if (c.t === 'tabsbar') { var tb = tabsBar(el); return toggle('tabsbar', 'Show the tabs as a bar', tb && tb.getAttribute('role') === 'tablist'); }
    if (c.t === 'divmid') {
      var dv = divState(el), dl = DIV_MID.filter(function (m) { return m[0] === dv.mode; })[0];
      return '<div class="fld"><span>Between the lines</span><button class="dd" data-act="pickopen" data-k="divmid" aria-haspopup="menu" aria-label="Between the lines"><span>' + esc(dl[1]) + '</span>' + svg('chev', 12) + '</button></div>' +
        (dv.icon ? '<div class="fld"><span>Icon</span><button class="dd" data-act="iconpick" aria-label="Choose an icon">' + (dv.icon.split(':')[1] ? '<img alt="" width="16" height="16" src="https://api.iconify.design/' + esc(dv.icon.split(':')[0]) + '/' + esc(dv.icon.split(':')[1]) + '.svg">' : '') + '<span translate="no">' + esc(dv.icon) + '</span>' + svg('chev', 12) + '</button></div>' : '') +
        (dv.mode !== 'none' && dv.mode !== 'icon' ? '<small class="hint">Click the text on the page to change it.</small>' : '');
    }
    if (c.t === 'avatar') {
      var av = avatarState(el), ip2 = av.icon.split(':');
      return '<div class="fld">' + fldName('Icon', 'Shows when there are no initials') + '<span class="inb"><button class="dd" data-act="iconpick" aria-label="Choose an icon">' + (ip2[1] ? '<img alt="" width="16" height="16" src="https://api.iconify.design/' + esc(ip2[0]) + '/' + esc(ip2[1]) + '.svg">' : '') + '<span translate="no">' + esc(av.icon || 'None') + '</span>' + svg('chev', 12) + '</button>' +
          (av.icon ? '<button type="button" class="ib" data-act="avnoicon" data-tip="No icon" aria-label="No icon">' + svg('close', 11) + '</button>' : '') + '</span></div>' +
        '<label class="fld">' + fldName('Initials', 'Shows when there\'s no picture') + '<input type="text" name="avinit" maxlength="3" value="' + esc(av.initials) + '" spellcheck="false" autocomplete="off"></label>' +
        '<label class="fld">' + fldName('Picture', 'Covers the initials and icon. A file in this project or a web address') + '<input type="text" name="avpic" value="' + esc(av.src) + '" placeholder="/assets/photo.jpg or https://" spellcheck="false" autocomplete="off"></label>';
    }
    return '';
  }
  // Applying a control: attributes change live and save on commit; classes and rebuilt parts save at once.
  function applyCtrl(c, v) {
    var st = popState, el = st && st.el; if (!el) return;
    if (c.t === 'cls') { var on = classesOf(el), rm = optsOf(c, el).map(function (o) { return o[0]; }).filter(function (x) { return x && x !== v && on.indexOf(x) >= 0; }); saveClasses(el, v && on.indexOf(v) < 0 ? [v] : [], rm); setTimeout(function () { if (popState === st) showTab('settings'); }, 0); return; }
    if (c.t === 'mod' || c.t === 'modsw') {
      var m = modsOf(el, c.base), val = m ? el.getAttribute(m.name) : '', mods;
      if (c.t === 'mod') mods = v; else { var have = m ? m.mods.split('.').filter(Boolean) : []; have = have.filter(function (x) { return x !== c.m; }); if (v) have.push(c.m); mods = have.length ? '.' + have.join('.') : ''; }
      var next = c.base + mods; if (m && m.name === next) return;
      if (m) liveSet(m.name, null); liveSet(next, val || ''); st.redraw = true;
    } else if (c.t === 'sw') { liveSet(c.a, v ? (c.v || '') : null); (c.also || []).forEach(function (n) { liveSet(n, v ? '' : null); }); }
    else liveSet(c.a, v);
    if (c.redraw) st.redraw = true;
    commitPop();
  }
  PICKS.set = function (b) {
    var c = popState && popState.ctrls && popState.ctrls[+b.getAttribute('data-i')]; if (!c) return null;
    var el = popState.el, o = optsOf(c, el), at = pickIndex(c, el, attrsOf(el));
    return { cur: String(at), items: o.map(function (x, j) { return [String(j), x[1]]; }), set: function (j) { applyCtrl(c, o[+j][0]); if (c.t !== 'cls') setTimeout(function () { if (popState && popState.el === el) showTab('settings'); }, 0); } };
  };
  PICKS.formto = function () {
    var el = popState && popState.el; if (!el) return null;
    var act = el.getAttribute('action') || '', to = /^\/_forms/.test(act) ? '1' : act || el._peWeb ? '2' : '0';
    return { cur: to, items: [['1', 'Manifest Forms'], ['2', 'Another service'], ['0', 'Nowhere yet']], set: function (v) {
      el._peWeb = v === '2';
      if (v === '1') { liveSet('action', '/_forms/contact'); liveSet('method', 'post'); if (!el.hasAttribute('x-submit')) liveSet('x-submit', ''); }
      else if (v === '0') { liveSet('action', null); liveSet('method', null); liveSet('x-submit', null); }
      else if (/^\/_forms/.test(act)) { liveSet('action', null); liveSet('x-submit', null); }
      commitPop(); setTimeout(function () {
        if (!popState || popState.el !== el) return;
        showTab('settings');
        var at = -1; (popState.ctrls || []).forEach(function (c, i) { if (c.a === 'action') at = i; });
        var f = at >= 0 && v === '2' && panel.querySelector('[name="s:' + at + '"]'); if (f) f.focus();
      }, 0);
    } };
  };
  // A field's label: where it sits and what it says, read from the page.
  function labelState(el) {
    var ctl = sourceOf(el), checks = /^(checkbox|radio|switch)$/.test(whatIs(ctl).k), wrap = ctl.parentElement && ctl.parentElement.classList.contains('combobox') ? ctl.parentElement : ctl, box = wrap.parentElement;
    if (box && box.tagName === 'LABEL') {
      var words = '', pos = null;
      Array.prototype.forEach.call(box.childNodes, function (n) {
        if (n === wrap) return;
        if (n.nodeType === 3 ? !n.data.trim() : !(n.nodeType === 1 && /^(SPAN|DATA)$/.test(n.tagName) && !n.hasAttribute('x-icon'))) return;
        words += n.textContent;
        if (pos) return;
        var first = !!(wrap.compareDocumentPosition(n) & Node.DOCUMENT_POSITION_PRECEDING);
        pos = checks ? (first ? 'before' : 'after') : (first && n.nodeType === 1 && n.tagName === 'DATA' ? 'beside' : 'above');
      });
      return { pos: pos || (checks ? 'after' : 'above'), text: words.replace(/\s+/g, ' ').trim(), box: box, ctl: ctl, checks: checks };
    }
    var apart = ctl.id && document.querySelector('label[for="' + CSS.escape(ctl.id) + '"]');
    return { pos: 'hidden', text: ctl.getAttribute('aria-label') || '', box: wrap, ctl: ctl, checks: checks, apart: !!apart };
  }
  function setLabel(pos, text) {
    var el = popState && popState.el; if (!el) return;
    var ls = labelState(el); if (pos === ls.pos && text === ls.text) return;
    if (!text.trim() && pos !== 'hidden') { toast('Add the label\'s words first.', true); showTab('settings'); return; }
    var ctl = ls.ctl;
    structure('label', ctl, { position: pos, text: text }, { outer: ls.box, then: function (r) { var n = r && r.nodes && r.nodes[0]; if (!n) return; var c = n.matches('input,textarea,select,button') ? n : n.querySelector('input,textarea,select,button'); if (c) { select(c); reopen(c); } } });
  }
  PICKS.lblpos = function () {
    var el = popState && popState.el; if (!el) return null;
    var ls = labelState(el), pos = ls.checks ? [['after', 'After'], ['before', 'Before'], ['hidden', 'Hidden']] : [['above', 'Above'], ['beside', 'Beside'], ['hidden', 'Hidden']];
    return { cur: ls.pos, items: pos, set: function (v) { var t = panel.querySelector('[name=lbltext]'); setLabel(v, t ? t.value.trim() : ls.text); } };
  };
  // A colour swatch's menu panels, as a plain list; null when its menu is its own markup.
  var CP_PANELS = [['solid', 'Solid colours'], ['gradient', 'Gradients'], ['library', 'Library']];
  function cpPanels(el) {
    var v = (el.getAttribute('x-colorpicker.swatch') || '').trim();
    if (!v) return CP_PANELS.map(function (x) { return x[0]; });
    if (!/^\[\s*(['"])(solid|gradient|library)\1(\s*,\s*(['"])(solid|gradient|library)\4)*\s*\]$/.test(v)) return null;
    return v.match(/solid|gradient|library/g);
  }
  function setCpPanels(k, on) {
    var el = popState && popState.el, cp = el && cpPanels(el); if (!cp) return;
    var next = CP_PANELS.map(function (x) { return x[0]; }).filter(function (x) { return x === k ? on : cp.indexOf(x) >= 0; });
    if (!next.length) { toast('The menu needs at least one panel.', true); showTab('settings'); return; }
    liveSet('x-colorpicker.swatch', next.length === 3 ? '' : '[' + next.map(function (x) { return "'" + x + "'"; }).join(', ') + ']');
    popState.redraw = true; commitPop();
  }
  // Tabs keep their buttons in one row; as a bar (role=tablist) it gets the sliding track look.
  function tabsBar(el) { for (var c = el.firstElementChild; c; c = c.nextElementSibling) if (c.getAttribute('role') === 'tablist' || c.querySelector(':scope > [x-tab], :scope > [role=tab], :scope > [\\:aria-selected]')) return c; return null; }
  function setTabsBar(on) {
    var el = popState && popState.el, bar = el && tabsBar(el); if (!bar) return;
    var st = popState, ident = identity(bar); setAttrs(bar, { role: on ? 'tablist' : null });
    saveAttrs(bar, ident, { role: on ? 'tablist' : null }).then(function (ok) { if (!ok) { if (popState === st) showTab('settings'); return; } if (st.el.isConnected) redraw(st); });
  }
  // A divider's middle: nothing, words, an icon, or both, splitting the line.
  var DIV_MID = [['none', 'Nothing'], ['text', 'Text'], ['icon', 'An icon'], ['both', 'An icon and text']];
  function divState(el) {
    var ic = el.querySelector(':scope > [x-icon]'), c = el.cloneNode(true);
    Array.prototype.forEach.call(c.querySelectorAll('[x-icon]'), function (n) { n.remove(); });
    var text = c.textContent.replace(/\s+/g, ' ').trim();
    return { icon: ic ? ic.getAttribute('x-icon') : '', text: text, mode: ic ? (text ? 'both' : 'icon') : text ? 'text' : 'none' };
  }
  // A tag with script attributes (@click) can't be rebuilt here.
  function scripted(a) { if (!Object.keys(a).some(function (n) { return !/^[a-zA-Z_:]/.test(n); })) return false; toast('Part of this comes from data or a script, so it can\'t be changed here. Ask your AI to change it.', true); return true; }
  function setDivider(mode, icon) {
    var el = popState && popState.el; if (!el) return;
    if (Array.prototype.some.call(el.children, function (k) { return !k.hasAttribute('x-icon'); })) { toast('This divider holds more than text and an icon, so it can\'t be changed here. Ask your AI to change it.', true); return; }
    var dv = divState(el), a = attrsOf(el), open = '<' + el.tagName.toLowerCase();
    if (scripted(a)) return;
    Object.keys(a).forEach(function (n) { open += ' ' + n + (a[n] === '' ? '' : '="' + esc(a[n]) + '"'); });
    var ic = icon || dv.icon || 'lucide:star', words = dv.text || 'Or';
    var inner = (mode === 'icon' || mode === 'both' ? '<span x-icon="' + esc(ic) + '"></span>' : '') + (mode === 'both' ? ' ' : '') + (mode === 'text' || mode === 'both' ? esc(words) : '');
    structure('outer', el, { markup: open + '>' + inner + '</' + el.tagName.toLowerCase() + '>' }, { outer: el, then: function (r) { var n = r && r.nodes && r.nodes[0]; if (n) { select(n); reopen(n); } } });
  }
  PICKS.divmid = function () {
    var el = popState && popState.el; if (!el) return null;
    var dv = divState(el);
    return { cur: dv.mode, items: DIV_MID, set: function (v) { if (v !== dv.mode) setDivider(v); } };
  };
  // An avatar's content, all optional: a fallback icon, initials over it, and a picture over both.
  function avatarState(el) {
    var img = el.querySelector(':scope > img'), sp = el.querySelector(':scope > span:not([x-icon])'), ic = el.querySelector(':scope > [x-icon]');
    var icon = el.getAttribute('x-icon') || (ic ? ic.getAttribute('x-icon') : '');
    var initials = sp ? sp.textContent : el.getAttribute('x-icon') || el.children.length ? '' : el.textContent;
    return { icon: icon || '', initials: initials.trim(), src: img ? img.getAttribute('src') || '' : '', dot: el.querySelector(':scope > figure') };
  }
  function setAvatar(icon, initials, src) {
    var el = popState && popState.el; if (!el) return;
    var a = attrsOf(el), tag = el.tagName.toLowerCase(), open = '<' + tag;
    if (scripted(a)) return;
    Object.keys(a).forEach(function (n) { if (n !== 'x-icon' && !/^data-icon/.test(n)) open += ' ' + n + (a[n] === '' ? '' : '="' + esc(a[n]) + '"'); });
    var dot = el.querySelector(':scope > figure'), dotHtml = dot ? '<figure' + (dot.getAttribute('class') ? ' class="' + esc(dot.getAttribute('class')) + '"' : '') + '></figure>' : '';
    var inner = dotHtml + (icon ? '<span x-icon="' + esc(icon) + '"></span>' : '') + (initials ? '<span>' + esc(initials) + '</span>' : '') + (src ? '<img src="' + esc(src) + '" alt="">' : '');
    structure('outer', el, { markup: open + '>' + inner + '</' + tag + '>' }, { outer: el, then: function (r) { var n = r && r.nodes && r.nodes[0]; if (n) { select(n); reopen(n); } } });
  }
  // An inline SVG's code, without the editor's own marks.
  function svgMarkup(el) {
    if (el.tagName.toLowerCase() !== 'svg') return '';
    var c = el.cloneNode(true); [c].concat(Array.prototype.slice.call(c.querySelectorAll('*'))).forEach(function (n) { Array.prototype.slice.call(n.attributes).forEach(function (a) { if (/^data-preview-edit/.test(a.name)) n.removeAttribute(a.name); }); });
    return new XMLSerializer().serializeToString(c).replace(/ xmlns="http:\/\/www\.w3\.org\/2000\/svg"/, '');
  }
  // Pasted or loaded SVG code, kept to drawing parts: no scripts, handlers, outside links, or embedded pages.
  var SVG_OK = /^(svg|g|path|circle|ellipse|line|polyline|polygon|rect|defs|lineargradient|radialgradient|stop|clippath|mask|pattern|symbol|use|title|desc|text|tspan)$/i;
  var svgLost = 0;
  function cleanSvg(text, keepClass) {
    svgLost = 0;
    var doc = new DOMParser().parseFromString(String(text || '').trim(), 'image/svg+xml'), s = doc.documentElement;
    if (!s || s.nodeName.toLowerCase() !== 'svg' || doc.querySelector('parsererror')) return null;
    (function walk(n) {
      Array.prototype.slice.call(n.childNodes).forEach(function (k) {
        if (k.nodeType === 8 || k.nodeType === 7 || k.nodeType === 4) { k.remove(); return; }
        if (k.nodeType !== 1) return;
        if (!SVG_OK.test(k.localName)) { if (!/^(metadata|sodipodi:namedview)$/i.test(k.nodeName)) svgLost++; k.remove(); return; }
        walk(k);
      });
      if (n.nodeType !== 1) return;
      Array.prototype.slice.call(n.attributes).forEach(function (a) {
        var nm = a.name.toLowerCase(), v = a.value.replace(/url\(\s*(['"])(#[^'")]+)\1\s*\)/g, 'url($2)');
        if (v !== a.value) n.setAttribute(a.name, v);
        if (/url\s*\(\s*['"]?(?!#)/i.test(v)) svgLost++;
        if (/^on/.test(nm) || /^(x-|:|@|data-preview-edit)/.test(nm) || /(javascript|vbscript|data):/i.test(v.replace(/\s/g, '')) || (/href$/.test(nm) && v.charAt(0) !== '#') || /url\s*\(\s*['"]?(?!#)/i.test(v) || nm === 'ping' || nm === 'style' && /expression|@import/i.test(v) || /^xmlns:/.test(nm) && nm !== 'xmlns:xlink') n.removeAttribute(a.name);
      });
    })(s);
    // A reference to a part that was removed would hide the shape.
    Array.prototype.forEach.call(s.querySelectorAll('*'), function (n) { Array.prototype.slice.call(n.attributes).forEach(function (a) { var m = a.value.match(/^\s*url\(#([^)]+)\)\s*$/); if (m && !s.querySelector('[id="' + CSS.escape(m[1]) + '"]')) n.removeAttribute(a.name); }); });
    if (s.hasAttribute('viewBox')) { s.removeAttribute('width'); s.removeAttribute('height'); }
    else if (s.getAttribute('width') && s.getAttribute('height') && !isNaN(parseFloat(s.getAttribute('width')))) s.setAttribute('viewBox', '0 0 ' + parseFloat(s.getAttribute('width')) + ' ' + parseFloat(s.getAttribute('height')));
    if (keepClass != null) { if (keepClass) s.setAttribute('class', keepClass); else s.removeAttribute('class'); }
    if (!s.getAttribute('class')) s.setAttribute('class', 'size-10');
    return new XMLSerializer().serializeToString(s).replace(/ xmlns="http:\/\/www\.w3\.org\/2000\/svg"/, '').replace(/>\s+</g, '><');
  }
  function setSvg(text) {
    var el = popState && popState.el; if (!el) return;
    var keep = el.tagName.toLowerCase() === 'svg' ? el.getAttribute('class') || '' : el.getAttribute('class');
    var made = cleanSvg(text, keep);
    if (!made) { toast('That isn\'t SVG code. Paste code that starts with <svg.', true); return; }
    if (made.length > 60000) { toast('That drawing is too big to save here. Use it as an image instead.', true); return; }
    var lost = svgLost;
    structure('outer', el, { markup: made }, { outer: el, then: function (r) { var n = r && r.nodes && r.nodes[0]; if (n) { select(n); reopen(n); if (lost) toast('Some parts of that drawing couldn\'t be kept, so it may look different.'); } } });
  }
  function loadSvg(from) {
    from = String(from || '').trim(); if (!from) return;
    post('/__edit/structure', { op: 'svgsource', from: from }).then(function (res) { if (res.status !== 'ok') { toast(res.reason || 'That SVG couldn\'t be loaded.', true); return; } setSvg(res.svg); }, function (e) { toast(serverError(e), true); });
  }
  // Choosing an icon for the selected icon or avatar opens the same icon search as adding one.
  function pickIcon(b) {
    var el = popState && popState.el; if (!el) return;
    closeIns(false);
    var at = b.getBoundingClientRect();
    inserting = { swap: el, tab: 'icons', icons: true, anchor: { getBoundingClientRect: function () { return { left: at.left, top: at.bottom + 4, bottom: at.bottom + 4 }; } } };
    drawIns();
  }
  function swapIcon(el, v) {
    if (whatIs(el).k === 'avatar') { var av = avatarState(el); setAvatar(v, av.initials, av.src); return; }
    if (whatIs(el).k === 'divider') { setDivider(divState(el).mode, v); return; }
    var ident = identity(el);
    saveAttrs(el, ident, { 'x-icon': v }).then(function (ok) {
      if (!ok) return;
      el.setAttribute('x-icon', v); var p = v.split(':');
      el.innerHTML = '<img alt="" style="width:1em;height:1em;vertical-align:-.125em" src="https://api.iconify.design/' + p[0] + '/' + p[1] + '.svg">';
      if (popState && popState.el === el) { popState.ident = identity(el); popState.orig = attrsOf(el); showTab('settings'); }
    });
  }
  // Settings tab: every attribute but class. Changes show as you type and save on Save, Enter or closing the panel.
  var RUNTIME = /^(x-cloak|class)$/, CODE = /^(x-|:|@|v-)/, panelAdv = false;
  var SHOWN_NEVER = /^(aria-(controls|expanded|haspopup|selected|labelledby|live)|data-(code|group|icon)-[\w-]+|data-collapsed|data-copy-label|data-popover-nested|data-highlighted|data-icon-processed)$/;
  // What a module adds to its element as the page runs, by kind; the same names written by hand show elsewhere.
  var MODULE_ADDS = { code: /^(role|aria-label|tabindex|style)$/, tab: /^(role|tabindex|id|x-show)$/, tabbar: /^role$/, tabpanel: /^(role|tabindex|aria-labelledby)$/, menu: /^(role|style)$/, chart: /^style$/, datepicker: /^(readonly|autocomplete)$/, combobox: /^(role|autocomplete|id)$/ };
  function toggle(name, label, on) { return '<label class="swr"><span>' + esc(label) + '</span><input type="checkbox" role="switch" name="' + esc(name) + '"' + (on ? ' checked' : '') + '></label>'; }
  function infoTip(tip) { return '<span class="info" role="img" title="' + esc(tip) + '" aria-label="' + esc(tip) + '">' + svg('info', 12) + '</span>'; }
  function field(name, label, value, extra, tip) { return '<label class="fld"><span>' + esc(label) + (tip ? infoTip(tip) : '') + '</span><input type="text" name="' + esc(name) + '" value="' + esc(value == null ? '' : value) + '" spellcheck="false" autocomplete="off"' + (extra || '') + '></label>'; }
  function settingsTab(el) {
    if (el.tagName === 'LI' && listOf(el)) el = listOf(el);
    if (el.tagName === 'DIV' && el.classList.contains('combobox')) el = el.querySelector('input,textarea,button') || el;
    if (!popState || popState.el !== el) popState = { el: el, ident: identity(el), orig: attrsOf(el), set: {} };
    var st = popState, a = attrsOf(el), k = kindOf(el), shown = {}, html = '<div class="set">';
    var mk = mediaKind(el);
    if (mk && mk !== 'svg') {
      var isSvg = mk === 'svg';
      shown.src = shown.alt = shown.srcset = shown['x-svg'] = 1;
      html += dropZone('pop-choose', mk === 'image' ? 'Click to replace image' : mk === 'video' ? 'Click to replace video' : 'Click to replace audio file', mk === 'image') +
        '<input type="file" name="file" accept="' + MEDIA[mk] + '" hidden>' +
        srcField(isSvg ? 'svgsrc' : 'src', isSvg ? tipText(a['x-svg'] || "''") : st.file ? st.ident.match.src || '' : a.src, 'pop-choose', isSvg) +
        (mk === 'image' ? field('alt', 'Description', a.alt, null, 'Read aloud by screen readers and used by search engines') : '');
    }
    if (k === 'frame') {
      shown.src = shown.title = 1;
      html += field('src', 'Page address', a.src, ' placeholder="https://"') + field('title', 'Description', a.title, null, 'Read aloud by screen readers');
    }
    if (k === 'link') {
      shown.href = shown.target = 1;
      loadLinkPages();
      html += '<div class="arow"><div class="fld"><span>Link to</span><span class="inb"><input type="text" name="href" value="' + esc(a.href == null ? '' : a.href) + '" placeholder="/about or https://" aria-label="Link to" spellcheck="false" autocomplete="off">' +
        '<button type="button" class="ib" data-act="pickopen" data-k="linkto" data-tip="Choose a page" aria-label="Choose a page" aria-haspopup="menu">' + svg('chev', 12) + '</button></span></div>' + btn('pop-test', svg('open', 13), 'Test link') + '</div>' +
        toggle('blank', 'Open in a new tab', a.target === '_blank');
    }
    var ctrls = st.ctrls = ctrlsFor(el);
    ctrls.forEach(function (c, i) {
      if (c.a) shown[c.a] = 1; (c.also || []).forEach(function (n) { shown[n] = 1; });
      if (c.base) { var m = modsOf(el, c.base); if (m) shown[m.name] = 1; }
      if (c.t === 'label') shown['aria-label'] = 1;
      if (c.t === 'formto') shown.action = shown.method = shown['x-submit'] = 1;
      if (c.t === 'action') shown.type = shown.popovertarget = shown.popovertargetaction = 1;
      if (c.t === 'cpanels') shown['x-colorpicker.swatch'] = shown.value = 1;
      if (c.t === 'popname') shown['aria-label'] = 1;
      if (c.t === 'label' && el.tagName === 'INPUT' && whatIs(el).k !== 'input') shown.type = 1;
      if (c.t === 'icon' || c.t === 'avatar') shown['x-icon'] = 1;
      if (c.t === 'svgcode') shown['x-svg'] = 1;
      html += ctrlHtml(c, i, el, a);
    });
    var role = null, flags = FLAGS.filter(function (f) {
      if (shown[f.a]) return false;
      if (!f.when(el) || (a[f.a] != null && a[f.a] !== f.v)) return false;
      if (f.a !== 'role') return true;
      if (role || (a.role == null && FLAGS.some(function (g) { return g.a === 'role' && g !== f && g.when(el) && FLAGS.indexOf(g) < FLAGS.indexOf(f); }))) return false;
      return (role = f);
    });
    flags.forEach(function (f) { shown[f.a] = 1; html += toggle('flag:' + f.k, f.label, a[f.a] === f.v); });
    var tn = tipName(a), tip = !tn ? '' : /\.(html|safe)(\.|$)/.test(tn) ? null : tipText(a[tn]);
    if (isPage(el)) tip = null;
    if (!/^X-/.test(el.tagName) && tip != null) { if (tn) shown[tn] = 1; html += field('tip', 'Tooltip', tip, null, 'Shown when the pointer rests on it'); }
    var dtip = tn && tip === null && !isPage(el) && !/^X-/.test(el.tagName) && !/\.(html|safe)(\.|$)/.test(tn) ? shownText(el, a[tn]) : null;
    if (dtip) { shown[tn] = 1; html += '<label class="fld">' + fldName('Tooltip', 'Shown when the pointer rests on it. It comes from your data, so it saves there, in the language showing') + '<input type="text" name="datatip" value="' + esc(dtip) + '" data-was="' + esc(dtip) + '" spellcheck="false" autocomplete="off"></label>'; }
    // Everything else, written by hand or by an AI, sits under Advanced; what modules add as the page runs stays out of sight.
    var rest = Object.keys(a).filter(function (n) { return !shown[n] && !RUNTIME.test(n) && !CODE.test(n) && !SHOWN_NEVER.test(n) && !(MODULE_ADDS[whatIs(el).k] && MODULE_ADDS[whatIs(el).k].test(n)); });
    if (whatIs(el).k !== 'svg' || el.tagName.toLowerCase() !== 'svg') html += '<details class="adv"' + (panelAdv ? ' open' : '') + '><summary>Advanced</summary>' +
      rest.map(function (n) { return '<div class="arow">' + field('a:' + n, n, a[n]) + btn('attr-rm', svg('close', 12), 'Remove ' + n, n) + '</div>'; }).join('') +
      '<div class="addattr"><input type="text" name="newname" placeholder="Name" spellcheck="false" autocomplete="off"><input type="text" name="newval" placeholder="Value" spellcheck="false" autocomplete="off"><button data-act="attr-add" class="ghost">Add</button></div></details>';
    return html + '</div>';
  }
  // A select's options, when they're written out plainly.
  function plainOptions(el) { return el.tagName === 'SELECT' && !el.querySelector(':scope > :not(option)') && !Array.prototype.some.call(el.options, function (o) { return o.children.length || Array.prototype.some.call(o.attributes, function (a) { return CODE.test(a.name); }); }); }
  function saveOptions(el, text) {
    var list = text.split('\n').map(function (l) { return l.trim(); }).filter(Boolean), was = Array.prototype.map.call(el.options, function (o) { return o.textContent.trim(); });
    if (!list.length) { toast('A select needs at least one option.', true); return; }
    if (list.join('\n') === was.join('\n')) return;
    post('/__edit/structure', Object.assign(identity(el), { op: 'options', options: list })).then(function (res) {
      if (res.status === 'noop') return;
      if (res.status !== 'written') { toast(res.reason || 'Not saved.', true); return; }
      remember({ kind: 'struct', id: res.undo, label: res.file });
      hush([res.file]);
      var old = Array.prototype.slice.call(el.options), words = old.map(function (o) { return o.textContent.trim(); });
      var made = list.map(function (t, i) {
        var j = words.indexOf(t);
        if (j < 0 && i < old.length && words[i] != null && list.indexOf(words[i]) < 0) j = i;
        if (j >= 0) words[j] = null;
        var o = j >= 0 ? old[j] : document.createElement('option'); if (j < 0) o.value = t; o.textContent = t; return o;
      });
      old.forEach(function (o) { if (made.indexOf(o) < 0) o.remove(); });
      made.forEach(function (o) { el.appendChild(o); });
    }, function (e) { toast(serverError(e), true); });
  }
  // Attributes Manifest's styles respond to, as plain switches.
  var JOINS = 'BUTTON,INPUT,SELECT,TEXTAREA,A,LABEL';
  var FLAGS = [
    { k: 'group', a: 'role', v: 'group', label: 'Join the items inside into one group', when: function (el) { return /^(DIV|SPAN|FIELDSET|MENU|NAV|P)$/.test(el.tagName) && Array.prototype.filter.call(el.children, function (c) { return (JOINS.indexOf(c.tagName) >= 0 && !(c.tagName === 'LABEL' && c.querySelector(':scope > input[type=checkbox], :scope > input[type=radio]'))) || c.getAttribute('role') === 'button'; }).length >= 2; } },
    { k: 'button', a: 'role', v: 'button', label: 'Looks like a button', when: function (el) { return el.tagName === 'A' || el.tagName === 'SPAN' && !el.children.length && !/^(badge|icon)$/.test(whatIs(el).k) || el.getAttribute('role') === 'button'; } },
    { k: 'disabled', a: 'disabled', v: '', label: 'Disabled', when: function (el) { return /^(BUTTON|INPUT|SELECT|TEXTAREA|FIELDSET)$/.test(el.tagName); } }
  ];
  function afterSettings() {
    var st = popState; if (!st || !mediaKind(st.el)) return;
    var th = panel.querySelector('.thumb'); if (th) th.src = st.url || st.el.currentSrc || st.el.src;
  }
  function liveSet(n, v) { var st = popState; if (!st) return; st.set[n] = v; try { setAttrs(st.el, (function () { var o = {}; o[n] = v; return o; })()); } catch (e) { } }
  function chooseFile(file) {
    var st = popState, k = st && mediaKind(st.el); if (!st || !k || !file) return;
    if (!fileFits(k, file)) { toast(NOT_FILE[k], true); return; }
    st.file = file;
    if (st.url) URL.revokeObjectURL(st.url);
    st.url = URL.createObjectURL(file);
    if (k !== 'svg') { st.el.removeAttribute('srcset'); st.el.src = st.url; }
    delete st.set.src; delete st.set['x-svg'];
    var th = panel.querySelector('.thumb'); if (th) th.src = st.url;
    uploadImage(st);
  }
  function popInput(e) {
    var t = e.target;
    if (t.name === 'q') { if (panelTab === 'add') fillAdd(t.value); else fillStyles(t.value); return; }
    if (t.name === 'linkurl') { if (linking && !linking.touched) linkBlank(chip.querySelector('[data-act=link-blank]'), external(t.value.trim())); return; }
    var st = popState; if (!st) return;
    if (t.name === 'href' || t.name === 'alt' || t.name === 'title') liveSet(t.name, t.value);
    else if (t.name === 'tip') { var tn = tipName(st.orig) || 'x-tooltip'; liveSet(tn, t.value.trim() ? tipValue(t.value) : null); }
    else if (t.name === 'blank') liveSet('target', t.checked ? '_blank' : st.orig.target === '_blank' ? null : st.orig.target == null ? null : st.orig.target);
    else if (t.name === 'src') { if (st.orig.srcset != null) liveSet('srcset', null); liveSet('src', t.value); }
    else if (t.name === 'svgsrc') st.set['x-svg'] = tipValue(t.value.trim());
    else if (t.name && t.name.indexOf('a:') === 0) liveSet(t.name.slice(2), t.value);
    else if (t.name && t.name.indexOf('s:') === 0) {
      var c = st.ctrls && st.ctrls[+t.name.slice(2)]; if (!c) return;
      if (c.t === 'sw' || c.t === 'modsw') { if (e.type === 'change') applyCtrl(c, t.checked); }
      else { liveSet(c.a, t.value.trim() === '' ? null : t.value); if (c.redraw) st.redraw = true; }
    }
    else if (t.name && t.name.indexOf('flag:') === 0) { var fl = FLAGS.filter(function (f) { return f.k === t.name.slice(5); })[0]; if (fl) liveSet(fl.a, t.checked ? fl.v : null); }
  }
  // Tooltips are saved as one quoted string, so the page shows them and never runs them.
  function tipName(a) { return Object.keys(a).filter(function (n) { return /^x-tooltip(\.|$)/.test(n); })[0] || null; }
  function tipText(v) {
    if (/^'(?:[^'\\\r\n]|\\[^\r\n])*'$/.test(v)) return v.slice(1, -1).replace(/\\(u\{([0-9a-f]+)\}|u([0-9a-f]{4})|x([0-9a-f]{2})|[\s\S])/gi, function (m, e, cp, u, x) { var h = cp || u || x; return h ? String.fromCodePoint(parseInt(h, 16)) : { n: '\n', t: '\t', r: '', '0': '' }[e] != null ? { n: '\n', t: '\t', r: '', '0': '' }[e] : e; });
    if (/^[\w’-]+$/.test(v)) { var sc = window.Alpine && Alpine.$data ? Alpine.$data(panelEl || document.body) : null; return sc && v in sc ? null : v; }
    try { Function('return (' + v + '\n)'); return null; } catch (e) { return /^[\w\s.,!?:’'-]*$/.test(v) ? v : null; }
  }
  // What an expression shows, when it's words.
  function shownText(el, v) { if (!/^\s*\$?[\w$]+(\.[\w$]+|\[\s*('[^'\\]*'|"[^"\\]*"|\d+)\s*\])*\s*$/.test(v || '')) return null; try { var r = window.Alpine && Alpine.evaluate(el, v); return typeof r === 'string' && r.trim() ? r : typeof r === 'number' ? String(r) : null; } catch (e) { return null; } }
  // Words that come from a data file, like a translated tooltip, are changed in that file.
  function saveDataText(el, was, now, input) {
    now = now.trim(); if (!now || now === was) return;
    var body = { page: location.pathname, tag: el.tagName.toLowerCase(), before: [was], after: [now], data: true };
    post('/__edit/text', body).then(function (res) {
      if (res.status === 'written') { if (input) input.setAttribute('data-was', now); remember({ kind: 'datatext', body: body, label: res.file }); toast('Saved in ' + res.file + '.'); return; }
      if (res.status !== 'noop') toast(res.reason || 'Not saved.', true);
    }, function (e) { toast(serverError(e), true); });
  }
  function tipValue(t) { return "'" + String(t).replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/\r?\n/g, ' ').replace(/[\u2028\u2029]/g, ' ') + "'"; }

  var ATTR_NAME = /^[a-zA-Z_][\w.-]*(:[\w.-]+)?$/;
  function addAttr() {
    var n = panel.querySelector('[name=newname]').value.trim(), v = panel.querySelector('[name=newval]').value;
    if (!n) { panel.querySelector('[name=newname]').focus(); return; }
    if (!ATTR_NAME.test(n) || CODE.test(n) || /^on/i.test(n) || n.toLowerCase() === 'class') { toast(/^on/i.test(n) || CODE.test(n) ? 'Scripts and code can\'t be added here. Ask in chat.' : n.toLowerCase() === 'class' ? 'Use the Styles tab for classes.' : 'That isn\'t a valid attribute name.', true); return; }
    liveSet(n.toLowerCase(), v); commitPop();
    showTab('settings', '[name=newname]');
  }
  function closePop(revert) {
    var st = popState; if (!st) return;
    popState = null;
    if (revert) { var back = {}; Object.keys(attrsOf(st.el)).concat(Object.keys(st.orig)).forEach(function (n) { if (!RUNTIME.test(n)) back[n] = n in st.orig ? st.orig[n] : null; }); setAttrs(st.el, back); }
    if (st.url) setTimeout(function () { URL.revokeObjectURL(st.url); }, 5000);
  }
  // Attribute changes save as they're made: each field on change, Enter or leaving it.
  function commitPop() {
    var st = popState; if (!st) return;
    var set = st.set; st.set = {};
    if (!Object.keys(set).length) return;
    if ('href' in set && !String(set.href).trim()) { st.set = set; toast('Add an address for the link.', true); return; }
    if ('href' in set && linkAddress(String(set.href).trim()) !== String(set.href).trim()) { set.href = linkAddress(String(set.href).trim()); setAttrs(st.el, { href: set.href }); var hf = panel.querySelector('[name=href]'); if (hf) hf.value = set.href; }
    st.orig = attrsOf(st.el);
    queuePop(st, function () {
      if (st.failed) { unsetPop(st, set); return; }
      return saveAttrs(st.el, st.ident, set).then(function (ok) { if (ok) savedPop(st, set); else st.failed = true; });
    });
  }
  // Changes queued behind a failed save go back to what the source has.
  function unsetPop(st, set) { var back = {}; Object.keys(set).forEach(function (n) { back[n] = n in st.ident.match ? st.ident.match[n] : null; }); setAttrs(st.el, back); }
  // One save at a time per panel, each matching the source as the last one left it; after a failure the queued ones are dropped.
  function queuePop(st, fn) {
    st.queued = (st.queued || 0) + 1;
    st.pending = (st.pending || Promise.resolve()).then(fn).catch(function () { st.failed = true; }).then(function () {
      if (--st.queued) return;
      if (st.failed) { st.failed = false; st.orig = Object.assign({}, st.ident.match); }
    });
  }
  function savedPop(st, set) {
    var m = Object.assign({}, st.ident.match);
    Object.keys(set).forEach(function (n) { if (set[n] == null) delete m[n]; else m[n] = set[n]; });
    // Its place among look-alikes is counted again: a changed attribute changes which elements look like it.
    var el = sourceOf(st.el), sg = sig(el, m), same = [];
    document.querySelectorAll(el.tagName).forEach(function (n) { if (n === el || sig(n) === sg) same.push(n); });
    st.ident = withScope(Object.assign({}, st.ident, { match: m, nth: same.indexOf(el), count: same.length, near: nearOf(el) }), el, same);
    if (st.redraw && st.queued <= 1 && st.el.isConnected) { st.redraw = false; redraw(st); }
  }
  // A module reads its settings once, so the element is drawn again from its saved source; inside a list or a component copy the page reloads.
  function redraw(st) {
    var el = st.el, wrap = el.parentElement && el.parentElement.classList.contains('combobox') ? el.parentElement : el;
    if (el.closest('template') || instanceOf(el) || (wrap.parentElement && wrap.parentElement.closest('[x-for],[x-code-group]')) || (wrap !== el && wrap.attributes.length > 1)) { setTimeout(function () { location.reload(); }, 150); return; }
    post('/__edit/structure', Object.assign({}, st.ident, { op: 'copy' })).then(function (res) {
      var n = res && res.status === 'ok' ? fresh(res.markup) : null;
      if (!wrap.isConnected) return;
      if (!n) { location.reload(); return; }
      var back = popState === st;
      if (window.Alpine && Alpine.destroyTree) try { Alpine.destroyTree(wrap); } catch (e) { }
      wrap.parentNode.replaceChild(n, wrap);
      if (window.Alpine && Alpine.initTree) Alpine.initTree(n);
      if (sel === el || sel === wrap) select(n);
      if (back) { st.el = n; reopen(n); }
    }, function () { location.reload(); });
  }
  // A chosen file uploads straight away: beside the old file if it was in the project, else where that kind is kept.
  function uploadImage(st) {
    var k = mediaKind(st.el), isSvg = k === 'svg', old = isSvg ? tipText(st.ident.match['x-svg'] || "''") : st.ident.match.src, local = null, file = st.file;
    try { var u = new URL(old || '', isSvg ? location.origin + '/' : location.href); if (old && u.origin === location.origin) local = decodeURIComponent(u.pathname).replace(/^\/+/, '').split('/').slice(0, -1).join('/'); } catch (e) { }
    var back = function () {
      st.file = null; if (isSvg) return;
      setAttrs(st.el, { src: st.ident.match.src == null ? null : st.ident.match.src, srcset: st.ident.match.srcset == null ? null : st.ident.match.srcset });
      var th = panel.querySelector('.thumb'); if (th && popState === st) th.src = st.el.currentSrc || st.el.src;
    };
    (local ? Promise.resolve(local) : uploadFolder(k)).then(function (folder) {
      folder = String(folder || '').trim().replace(/^\/+|\/+$/g, '') || 'assets';
      if (k === 'image') store('folder', folder);
      queuePop(st, function () {
        return fetch('/__edit/upload', { method: 'POST', headers: { 'X-Manifest-Edit': token, 'X-File-Name': encodeURIComponent(file.name), 'X-Folder': encodeURIComponent(folder) }, body: file })
          .then(function (r) { if (r.status === 403) throw new Error('stale'); return r.json(); }, function () { throw new Error('down'); })
          .then(function (r) {
            if (r.status !== 'ok') throw new Error(r.reason);
            var path = srcLike(old, r.path.split('/').map(encodeURIComponent).join('/')), set = {};
            if (isSvg) set['x-svg'] = tipValue(path);
            else { set.src = path; if (st.ident.match.srcset != null) set.srcset = null; st.el.setAttribute('src', path); }
            var af = popState === st && panel.querySelector(isSvg ? '[name=svgsrc]' : '[name=src]'); if (af) af.value = path;
            return saveAttrs(st.el, st.ident, set).then(function (ok) { st.file = null; if (ok) { savedPop(st, set); if (popState === st) st.orig = Object.assign({}, st.ident.match); } else back(); });
          })
          .catch(function (e) { back(); toast(e.message === 'stale' || e.message === 'down' ? serverError(e) : 'Not saved: ' + e.message, true); });
      });
    });
  }
  // A new image's address, written the way the old one was: root-relative unless it was relative.
  function srcLike(old, rel) { return old && !/^(\/|[a-z][\w+.-]*:)/i.test(old) ? rel : '/' + rel; }
  function savePop() {
    var st = popState; if (!st) return true;
    var set = Object.assign({}, st.set);
    if ('href' in set && !String(set.href).trim()) { toast('Add an address for the link.', true); return false; }
    closePop(false);
    if (Object.keys(set).length) queuePop(st, function () { if (st.failed) { unsetPop(st, set); return null; } return saveAttrs(st.el, st.ident, set); });
    return true;
  }

  function whereIs(el) { return post('/__edit/element', identity(el)); }
  function openSource(el) {
    whereIs(el).then(function (r) { if (r.status === 'ok') openFile(r.file, r.line); else toast(r.reason, true); }, function (e) { toast(serverError(e).replace('Not saved', 'Couldn\'t find it'), true); });
  }
  // The element's code as written in the source (a component copy's own tag), else as the page shows it.
  function shownCode(el) {
    var c = el.cloneNode(true), all = [c].concat(Array.prototype.slice.call(c.querySelectorAll('*')));
    all.forEach(function (n) { for (var i = n.attributes.length - 1; i >= 0; i--) { var a = n.attributes[i].name; if (/^data-preview-edit/.test(a) || RUNTIME_ATTR.test(a)) n.removeAttribute(a); } });
    if (el._pePopover != null) c.setAttribute('popover', el._pePopover);
    return c.outerHTML;
  }
  function copyCode(el) {
    var inst = instanceOf(el), body = identity(el);
    if (inst) body.instance = inst;
    var put = function (code) { navigator.clipboard.writeText(code).then(function () { toast('Copied the code.'); }, function () { toast('Couldn\'t copy to the clipboard.', true); }); };
    post('/__edit/element', body).then(function (r) { put(r.status === 'ok' && r.markup ? r.markup : shownCode(el)); }, function () { put(shownCode(el)); });
  }
  function panelAct(act, b) {
    var el = panelEl || sel; if (!el) return;
    var v = b.getAttribute('data-v');
    if (act === 'tab') track('panel.' + v);
    if (panelGroup && /^g?(unselect|duplicate|copy|cut|delete|lock|unlock|paste)$/.test(act)) { groupAct(act.charAt(0) === 'g' ? act : 'g' + act); return; }
    if (act === 'tab') showTab(v);
    else if (act === 'parent') selectParent();
    else if (act === 'child') selectChild();
    else if (act === 'lock') toggleLock(el);
    else if (act === 'source') { closePanel(); openSource(el); }
    else if (act === 'ptheme') { closePanel(); openTheme(); }
    else if (act === 'ppages' || act === 'players') { closePanel(); hub(act === 'ppages' ? 'pages' : 'layers'); }
    else if (act === 'unselect') { closePanel(); select(null); }
    else if (act === 'code') { closePanel(); copyCode(el); }
    else if (act === 'component') { panelForm = 'component'; showTab('element', '[name=cname]'); var ci = panel.querySelector('[name=cname]'); if (ci) ci.select(); }
    else if (act === 'form-cancel') { panelForm = null; showTab('element'); }
    else if (act === 'where') { addWhere = v; var q0 = qValue(); showTab('add'); var qi = panel.querySelector('[name=q]'); if (qi && q0) { qi.value = q0; fillAdd(q0); } }
    else if (act === 'ins') insert(v);
    else if (act === 'add-upload') { var fi = panel.querySelector('[name=addimage]'); if (fi) { fi.accept = MEDIA[FROM_FILE[addKey]]; fi.value = ''; fi.click(); } }
    else if (act === 'add-url') addFromUrl();
    else if (act === 'add-back') fillAdd(qValue());
    else if (act === 'comp-del') deleteComp(v, b);
    else if (act === 'pop-open') openEditPop(popFor(panelEl || sel));
    else if (act === 'pop-close') closeEditPop();
    else if (act === 'retag') retag(v);
    else if (act === 'make') { var ci2 = panel.querySelector('[name=cname]'), n = ci2 ? ci2.value.trim() : ''; if (!n || panelForm !== 'component') return; panelForm = 'making'; var made = structure('component', el, { name: n }); if (made && made.then) var quiet2 = compBlurred; made.then(function (ok) { if (ok === false && panelForm === 'making') { panelForm = quiet2 ? null : 'component'; showTab('element', quiet2 ? null : '[name=cname]'); } }); }
    else if (act === 'copy-apply' || act === 'copy-reset') copyContent(act.slice(5));
    else if (/^(duplicate|copy|cut|paste|up|down|detach|delete)$/.test(act)) structure(act, el);
    else if (act === 'related') showRelated(v);
    else if (act === 'scope') { session('copyScope', v); pressIn(b); }
    else if (act === 'colour') { if (!fmenu.hidden && fmenu._colour === v) { fmenu.hidden = true; fmenu._colour = null; } else colourMenu(b); }
    else if (act === 'clsmany') { var qm = panel.querySelector('[name=q]'); if (qm) { qm.value = v; stylesEnter(qm); qm.focus(); } }
    else if (act === 'cls') { var q = panel.querySelector('[name=q]'); if (!b.closest('.tag') && q) q.value = ''; toggleClass(v, !!b.closest('.tag')); if (q) q.focus(); }
    else if (act === 'attr-rm') { liveSet(v, null); commitPop(); showTab('settings'); }
    else if (act === 'attr-add') addAttr();
    else if (act === 'pop-choose') panel.querySelector('[name=file]').click();
    else if (act === 'pop-test') { var h = panel.querySelector('[name=href]').value.trim(); if (h) window.open(h, '_blank', 'noopener'); }
  }

  // Theme: the theme stylesheet's custom properties, light and dark, edited in place (the page restyles without a reload).
  var themeData = null, TGROUPS = [['Colours', /^--color-/, 'Each item\'s first swatch is its light/default colour, and the second is the dark variant, for projects with a colour mode toggle.'], ['Gradients', /^--background-image-/, 'Gradients to use as a background or as text. Like colours, the second swatch is the dark variant.'], ['Fonts', /^--font-/, 'The fonts this project uses. Open a font\'s options (⋯) to rename it or choose which text uses it.'], ['Sizes and spacing', /^--(spacing|radius|container|text)(-|$)/], ['Shadows', /^--shadow(-|$)/]];
  // Manifest's own settings too specific to show here.
  var THEME_SKIP = /^--(icon-.*|spacing-(popover-offset|resize-handle|viewport-padding)|tooltip-hover-delay)$/;
  var SIZE_NAME = { '2xs': 'Tiniest', xs: 'Tiny', sm: 'Small', md: 'Medium', lg: 'Large', xl: 'Extra large', '2xl': 'Huge' };
  function openTheme() {
    post('/__edit/theme', {}).then(function (r) {
      if (r.status !== 'ok') { toast(r.reason || 'Couldn\'t read the theme.', true); return; }
      themeData = r;
      fillTheme();
      if (!themeOpen()) hub('theme');
    }, function (e) { toast(serverError(e).replace('Not saved', 'Couldn\'t read the theme'), true); });
  }
  function preview(name, value, scope) {
    var v = esc(value);
    if (/^--color-/.test(name) || isGrad(name)) return '<button class="sw" data-act="swatch" data-v="' + esc(name) + '" title="Pick a colour" style="background:' + esc(swBg(value)) + '"></button>';
    if (/^--shadow/.test(name)) return '<span class="sw flat shw"><span style="box-shadow:' + v + '"></span></span>';
    if (/^--radius/.test(name)) return '<span class="sw flat" style="border-radius:' + v + ';border:2px solid var(--mute);box-shadow:none"></span>';
    if (/^--font-/.test(name)) return '<button class="sw flat font" data-act="fonts" data-v="' + esc(name) + '" data-sc="' + (scope || 'light') + '" title="Choose a font" style="font-family:' + v + '">Aa</button>';
    return '';
  }
  // A theme value with the theme's own variables filled in, as light or dark mode would show it.
  function resolved(value, scope, depth) {
    return String(value).replace(/var\(\s*(--[\w-]+)\s*(?:,([^()]*))?\)/g, function (m, name, fb) {
      var v = themeVar(name), next = v ? (scope === 'dark' && v.dark != null ? v.dark : v.light) : null;
      return next != null && (depth || 0) < 6 ? resolved(next, scope, (depth || 0) + 1) : fb != null ? fb.trim() : m;
    });
  }
  // A swatch over a checkerboard, so see-through colours look it.
  var CHECKER = 'repeating-conic-gradient(#a1a1aa 0 25%, #fff 0 50%) 0 0/6px 6px';
  function swBg(c) { return (/gradient\(/i.test(c) ? c : 'linear-gradient(' + c + ',' + c + ')') + ',' + CHECKER; }
  function colorRow(v, sc, picked) {
    var both = function (scope) {
      var own = v[scope], shown = own != null ? own : (v.light != null ? v.light : v.dark) || '', same = own == null;
      return '<button class="sw' + (same ? ' same' : '') + '" data-act="swatch" data-v="' + esc(v.name) + '" data-sc="' + scope + '" aria-pressed="' + (!!picked && sc === scope) + '" title="' + (scope === 'dark' ? 'Dark mode' : 'Light mode') + ': ' + esc(shown.replace(/^var\(--color-([a-z]+)-(\d+)\)$/, function (m, a, b) { return a.charAt(0).toUpperCase() + a.slice(1) + ' ' + b; })) + (same ? (scope === 'dark' ? ' (same as light)' : ' (not set)') : '') + '" style="background:' + esc(swBg(resolved(shown, scope))) + '"></button>';
    };
    var val = (sc === 'dark' ? (v.dark != null ? v.dark : v.light) : v.light != null ? v.light : '') || '';
    var dots = isGrad(v.name) ? '<button class="fdots' + (fmenu && !fmenu.hidden && fmenu._font === v.name ? ' on' : '') + '" data-act="fontrole" data-v="' + esc(v.name) + '" aria-label="Gradient options" data-tip="Options">' + svg('dots', 14) + '</button>' : '';
    return '<div class="trow c' + (dots ? ' f' : '') + '" data-n="' + esc(v.name) + '">' + both('light') + both('dark') + '<span title="' + esc(v.name) + '"' + labelNo(v.name) + '>' + esc(themeLabel(v.name)) + '</span><input type="text" name="t:' + esc(v.name) + '" data-sc="' + sc + '" value="' + esc(val) + '" aria-label="' + esc(themeLabel(v.name)) + (sc === 'dark' ? ' in dark mode' : '') + '" spellcheck="false" autocomplete="off">' + dots + '</div>';
  }
  var FONT_NAME = { sans: 'Main font', serif: 'Serif', mono: 'Monospace' }, FONT_TAG = [['body', 'Body text'], ['headings', 'Headings'], ['code', 'Code']],
    FONT_ONE = [['h1', 'Heading 1'], ['h2', 'Heading 2'], ['h3', 'Heading 3'], ['h4', 'Heading 4'], ['h5', 'Heading 5'], ['h6', 'Heading 6'], ['p', 'Paragraph'], ['blockquote', 'Quote'], ['li', 'List item'], ['a', 'Link'], ['button', 'Button'], ['label', 'Label'], ['figcaption', 'Caption'], ['small', 'Small text']];
  // Labels made from the project's own variable names stay as written; Manifest's friendly ones translate.
  // Manifest's own colours in plain words.
  var COLOUR_NAME = {
    page: 'Page background', 'surface-1': 'Surface 1', 'surface-2': 'Surface 2', 'surface-3': 'Surface 3', 'content-stark': 'Strongest text', 'content-neutral': 'Neutral text', 'content-subtle': 'Subtle text',
    'field-surface': 'Field background', 'field-surface-hover': 'Field background on hover', 'field-inverse': 'Field text', 'popover-surface': 'Popover background', line: 'Lines and borders',
    'brand-surface': 'Brand colour', 'brand-surface-hover': 'Brand colour on hover', 'brand-inverse': 'Text on brand colour', 'brand-content': 'Brand-coloured text',
    'accent-surface': 'Accent colour', 'accent-surface-hover': 'Accent colour on hover', 'accent-inverse': 'Text on accent colour', 'accent-content': 'Accent-coloured text',
    'positive-surface': 'Positive colour', 'positive-surface-hover': 'Positive colour on hover', 'positive-inverse': 'Text on positive colour', 'positive-content': 'Positive-coloured text',
    'negative-surface': 'Negative colour', 'negative-surface-hover': 'Negative colour on hover', 'negative-inverse': 'Text on negative colour', 'negative-content': 'Negative-coloured text'
  };
  function labelNo(name) { var m = name.match(/^--(shadow|font|color)-(.+)$/); return m && (m[1] === 'shadow' ? SIZE_NAME[m[2]] : m[1] === 'color' ? COLOUR_NAME[m[2]] : FONT_NAME[m[2]]) ? '' : ' translate="no"'; }
  function themeLabel(name) {
    var m = name.match(/^--shadow-(.+)$/); if (m && SIZE_NAME[m[1]]) return SIZE_NAME[m[1]];
    m = name.match(/^--font-(.+)$/); if (m && FONT_NAME[m[1]]) return FONT_NAME[m[1]];
    m = name.match(/^--color-(.+)$/); if (m && COLOUR_NAME[m[1]]) return COLOUR_NAME[m[1]];
    return nice(name.replace(/^--(color|font|shadow|spacing|background-image)-/, '').replace(/^--/, ''));
  }
  function fillTheme() {
    var d = themeData; if (!d) return;
    var used = {}, vars = d.vars.filter(function (v) { return !THEME_SKIP.test(v.name) && (v.light != null || v.dark != null); });
    var row = function (v) {
      used[v.name] = 1;
      if (/^--color-/.test(v.name) || isGrad(v.name)) return colorRow(v, 'light');
      var one = function (scope) { var pv = preview(v.name, resolved(v[scope], scope), scope); return '<div class="trow' + (pv ? '' : ' np') + '">' + pv + '<span title="' + esc(v.name) + '"' + labelNo(v.name) + '>' + esc(themeLabel(v.name)) + (scope === 'dark' ? ' (dark mode)' : '') + '</span><input type="text" name="t:' + esc(v.name) + '" data-sc="' + scope + '" value="' + esc(v[scope]) + '" aria-label="' + esc(themeLabel(v.name)) + (scope === 'dark' ? ' in dark mode' : '') + '" spellcheck="false" autocomplete="off"></div>'; };
      return (v.light != null ? one('light') : '') + (v.dark != null ? one('dark') : '');
    };
    var title = function (g) { return '<h4>' + g[0] + (g[2] ? infoTip(g[2]) : '') + '</h4>'; };
    var brand = function (v) { return /^--color-brand-/.test(v.name); };
    var body = TGROUPS.map(function (g) { var vs = vars.filter(function (v) { return g[1].test(v.name); }); if (g[0] === 'Colours') vs = vs.filter(brand).concat(vs.filter(function (v) { return !brand(v); })); return g[0] === 'Fonts' ? title(g) + fontRows(vs, row) : g[0] === 'Gradients' ? title(g) + vs.map(row).join('') + addRow('gradient', 'Add gradient', 'Name of the new gradient', 'Name, like Hero or Sunset') : vs.length ? title(g) + vs.map(row).join('') : ''; }).join('');
    var rest = vars.filter(function (v) { return !used[v.name]; });
    if (rest.length) body += '<h4>Other</h4>' + rest.map(row).join('');
    var sb = themeDlg.querySelector('.body'), keepTop = [themeDlg.scrollTop, sb ? sb.scrollTop : 0, layers ? layers.scrollTop : 0];
    themeDlg.innerHTML = '<div class="dlg"><div class="body">' + body +
      '<div class="links"><button data-act="tfile" title="' + esc(d.file) + '">Open theme file' + svg('code', 13) + '</button></div><p class="note tstat" hidden></p><input type="color" name="picker" class="pk" tabindex="-1" aria-hidden="true"></div></div>';
    themeDlg.scrollTop = keepTop[0]; sb = themeDlg.querySelector('.body'); if (sb) sb.scrollTop = keepTop[1]; if (layers) layers.scrollTop = keepTop[2];
    hubFit();
  }
  // Font roles: each row's options rename or remove it and choose which text uses it.
  function fontRows(vs, row) {
    var tags = (themeData && themeData.tags) || {};
    var html = vs.map(function (v) {
      var u = FONT_TAG.concat(FONT_ONE).filter(function (t) { return tags[t[0]] === v.name; }).map(function (t) { return t[1]; }).join(', ');
      var r = row(v).replace('<div class="trow', '<div class="trow f').replace('<span title="' + esc(v.name) + '"' + labelNo(v.name) + '>', '<span' + labelNo(v.name) + (u ? ' data-tip="' + esc(u) + '"' : '') + '>');
      r = r.replace(/<\/div>$/, '<button class="fdots' + (fmenu && !fmenu.hidden && fmenu._font === v.name && fmenu.querySelector('[data-act=fontmenu]') ? ' on' : '') + '" data-act="fontrole" data-v="' + esc(v.name) + '" aria-label="Font options" data-tip="Options">' + svg('dots', 14) + '</button></div>');
      if (fontForm && fontForm.name === v.name) r = r.replace(/<span[^>]*>[^<]*<\/span>/, fontInput('Font name', ''));
      return r;
    }).join('');
    return html + addRow('', 'Add font', 'Name of the new font', 'Name, like Headings or Display');
  }
  // A group's last row: a button that becomes the new item's name field.
  function addRow(kind, label, aria, ph) {
    return fontForm && !fontForm.name && (fontForm.kind || '') === kind ? '<div class="trow fnew"><span class="fpv">' + svg('plus', 13) + '</span>' + fontInput(aria, ph) + '</div>' : '<button class="trow fnew" data-act="fontadd"' + (kind ? ' data-v="' + kind + '"' : '') + '><span class="fpv">' + svg('plus', 13) + '</span><span>' + label + '</span></button>';
  }
  function isGrad(name) { return /^--background-image-/.test(name || ''); }
  function fontInput(label, ph) { return '<input class="nmin" type="text" name="fontname" value="' + esc(fontForm.value || '') + '" placeholder="' + ph + '" aria-label="' + label + '" spellcheck="false" autocomplete="off">'; }
  // Inline names save on Enter or when focus leaves; Esc or an empty name cancels.
  function fontBlur() {
    var i = themeDlg.querySelector('[name=fontname]'); if (!fontForm || fontForm.busy || !i) return;
    var v = i.value.trim(); if (v && v !== fontForm.start) fontSubmit(); else { fontForm = null; fillTheme(); }
  }
  var fontForm = null;
  function fontRoleMenu(b) {
    if (isGrad(b.getAttribute('data-v'))) return gradMenu(b);
    var name = b.getAttribute('data-v'), r = b.getBoundingClientRect(), tags = (themeData && themeData.tags) || {}, main = name === '--font-sans', keep = !fmenu.hidden && fmenu._font === name ? fmenu.scrollTop : 0;
    var it = function (v, label, icon, cls, tip) { return '<button class="it' + (cls || '') + '" role="menuitem" data-act="fontmenu" data-v="' + v + '" data-n="' + esc(name) + '"' + (tip ? ' aria-disabled="true" data-tip="' + tip + '"' : '') + '><span class="ico">' + svg(icon, 14) + label + '</span></button>'; };
    var ck = function (t) {
      var on = tags[t[0]] === name, fixed = on && main && t[0] === 'body';
      return '<button class="it ck" role="menuitemcheckbox" aria-checked="' + on + '" data-act="fontmenu" data-v="use:' + t[0] + '" data-n="' + esc(name) + '"' + (fixed ? ' aria-disabled="true" data-tip="Choose another font for body text to change it"' : '') + '><span>' + t[1] + '</span>' + (on ? svg('check', 14) : '') + '</button>';
    };
    openMenu(false); openFmt(false); closePanel();
    fmenu.innerHTML = it('rename', 'Rename', 'penLine', '', main ? 'Manifest uses the main font, so its name stays' : '') + '<hr><h6>Use for</h6>' + FONT_TAG.map(ck).join('') + '<hr>' + FONT_ONE.map(ck).join('') + '<hr>' +
      it('remove', 'Remove font', 'trash', ' danger', main ? 'Manifest uses the main font, so it stays' : '');
    fmenu._font = name; fmenu.hidden = false; fmenu.style.maxHeight = '';
    var w = fmenu.offsetWidth, h = fmenu.offsetHeight, room = innerHeight - 16, top = r.bottom + 2;
    if (top + h > innerHeight - 8) top = r.top - h - 2 >= 8 ? r.top - h - 2 : Math.max(8, innerHeight - 8 - Math.min(h, room));
    fmenu.style.left = Math.min(Math.max(8, r.right - w), innerWidth - w - 8) + 'px'; fmenu.style.top = top + 'px';
    fmenu.scrollTop = keep;
    themeDlg.querySelectorAll('.fdots').forEach(function (x) { x.classList.toggle('on', x === b); });
  }
  // A gradient's options: removing it (renaming waits for a later batch).
  function gradMenu(b) {
    var name = b.getAttribute('data-v'), r = b.getBoundingClientRect();
    openMenu(false); openFmt(false); closePanel();
    var label = 'Remove gradient';
    fmenu.innerHTML = '<button class="it danger" role="menuitem" data-act="fontmenu" data-v="remove" data-n="' + esc(name) + '"><span class="ico">' + svg('trash', 14) + label + '</span></button>';
    fmenu._font = name; fmenu.hidden = false; fmenu.style.maxHeight = '';
    var w = fmenu.offsetWidth, h = fmenu.offsetHeight, top = r.bottom + 2;
    if (top + h > innerHeight - 8) top = Math.max(8, r.top - h - 2);
    fmenu.style.left = Math.min(Math.max(8, r.right - w), innerWidth - w - 8) + 'px'; fmenu.style.top = top + 'px';
    themeDlg.querySelectorAll('.fdots').forEach(function (x) { x.classList.toggle('on', x === b); });
  }
  function fontMenuAct(v, name, b) {
    if (b && b.getAttribute('aria-disabled') === 'true') return;
    if (v.indexOf('use:') === 0) {
      var tag = v.slice(4), tags = (themeData && themeData.tags) || {}, role = tags[tag] !== name ? name : tag === 'body' ? '--font-sans' : null;
      if (role === name && tags[tag] === name) return;
      themeOp({ op: 'tag', tag: tag, role: role }).then(function () { var d = themeDlg.querySelector('[data-act=fontrole][data-v="' + name + '"]'); if (d && d.offsetParent && !fmenu.hidden && fmenu._font === name && fmenu.querySelector('[data-act=fontmenu]')) fontRoleMenu(d); });
      return;
    }
    fmenu.hidden = true; fmenu._font = null; themeDlg.querySelectorAll('.fdots.on').forEach(function (x) { x.classList.remove('on'); });
    if (v === 'rename') { fontForm = { name: name, value: themeLabel(name), start: themeLabel(name) }; fillTheme(); var i = themeDlg.querySelector('[name=fontname]'); if (i) { i.focus(); i.select(); } }
    else if (v === 'remove') themeOp({ op: isGrad(name) ? 'removegradient' : 'removefont', name: name });
  }
  function fontSubmit() {
    var i = themeDlg.querySelector('[name=fontname]'), label = i ? i.value.trim() : ''; if (!fontForm || fontForm.busy) return;
    if (fontForm.value != null) fontForm.value = label;
    if (!label) { fontForm = null; fillTheme(); return; }
    var ff = fontForm;
    if (ff.kind === 'gradient') {
      var s = label.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
      // bg-<name> would set both a colour and the gradient
      if (s && themeVars().indexOf('--color-' + s) >= 0) { themeNote('A colour is already named ' + s + ', and bg-' + s + ' would set both. Choose another name.'); return; }
    }
    ff.busy = true;
    themeOp(fontForm.name ? { op: 'renamefont', name: fontForm.name, label: label } : { op: ff.kind === 'gradient' ? 'addgradient' : 'addfont', label: label }).then(function (r) { if (r && (r.status === 'written' || r.status === 'noop')) { if (fontForm === ff) fontForm = null; fillTheme(); } else ff.busy = false; });
  }
  // Theme edits the server snapshots: undone by restoring the file, then reading the theme again.
  function themeOp(body) {
    return post('/__edit/theme', body).then(function (r) {
      if (r.status === 'noop') return r;
      if (r.status !== 'written') { themeNote(r.reason || 'Not saved.'); return r; }
      domUndo[r.undo] = { back: refreshTheme, fwd: refreshTheme };
      remember({ kind: 'struct', id: r.undo, label: r.file });
      themeNote(''); return refreshTheme().then(function () { return r; });
    }, function (e) { themeNote(serverError(e)); });
  }
  function refreshTheme() {
    return post('/__edit/theme', {}).then(function (r) { if (r.status === 'ok') { themeData = r; paletteRgb = null; catalog = null; if (themeOpen()) { var keep = themeDlg.querySelector('.body'), top = keep ? keep.scrollTop : 0; fillTheme(); keep = themeDlg.querySelector('.body'); if (keep) keep.scrollTop = top; } } }, function () { });
  }
  function hex(c) { var m = rgba(c); return m ? '#' + [m[0], m[1], m[2]].map(function (n) { return ('0' + n.toString(16)).slice(-2); }).join('') : '#000000'; }
  function pickColor(b) {
    var pk = themeDlg.querySelector('[name=picker]'), r = b.getBoundingClientRect();
    pk._for = b.getAttribute('data-v'); pk._sc = b.getAttribute('data-sc'); pk.value = hex(getComputedStyle(b).backgroundColor);
    var row = b.closest('.trow.c'), v = themeVar(pk._for);
    if (row && v) { row.outerHTML = colorRow(v, pk._sc, true); b = themeDlg.querySelector('.trow.c[data-n="' + pk._for + '"] [data-sc="' + pk._sc + '"]'); r = b.getBoundingClientRect(); }
    pk.style.left = r.left + 'px'; pk.style.top = r.bottom + 'px';
    pk.click();
  }
  // Fonts: the system stacks, or any Google Font, which is downloaded into the project.
  var SYSTEM_FONTS = [['System sans-serif', 'ui-sans-serif, system-ui, sans-serif'], ['System serif', 'ui-serif, Georgia, serif'], ['System monospace', 'ui-monospace, SFMono-Regular, Menlo, monospace']];
  var gfonts = null, fontsFail = '', fontsFor = null, shownFonts = {}, fontCat = '', fontsShown = 80, fontsMatched = 0;
  var FONT_CATS = [['', 'All'], ['Sans Serif', 'Sans'], ['Serif', 'Serif'], ['Display', 'Display'], ['Handwriting', 'Script'], ['Monospace', 'Mono']];
  function openFonts(b) {
    closeFonts();
    fontsFor = { name: b.getAttribute('data-v'), sc: b.getAttribute('data-sc') || 'light' };
    var row = b.closest('.trow'), r = row.getBoundingClientRect(), d = themeDlg.getBoundingClientRect();
    var box = document.createElement('div'); box.className = 'fpick';
    fontCat = ''; fontsShown = 80;
    box.innerHTML = '<div class="sh"><label class="cbx">' + svg('search', 14) + '<input type="search" name="fq" placeholder="Search Google Fonts…" spellcheck="false" autocomplete="off" aria-label="Search fonts"></label><div class="seg fcats" role="group" aria-label="Kind of font">' + FONT_CATS.map(function (c) { return '<button data-act="fcat" data-v="' + c[0] + '" aria-pressed="' + (c[0] === '') + '">' + c[1] + '</button>'; }).join('') + '</div></div><div class="flist" role="listbox"><p class="note">Loading fonts…</p></div>';
    box.style.top = Math.max(0, Math.min(r.bottom - d.top + 4, d.height - 390)) + 'px';
    themeDlg.querySelector('.dlg').appendChild(box);
    box.querySelector('.flist').addEventListener('scroll', function () { var l = this; if (gfonts && l.scrollTop + l.clientHeight > l.scrollHeight - 240 && fontsShown < fontsMatched) { fontsShown += 80; var t = l.scrollTop; fillFonts(box.querySelector('input').value, false, true); l.scrollTop = t; } });
    box.querySelector('input').focus();
    fontsFail = '';
    if (gfonts) fillFonts(''); else post('/__edit/fonts', {}).then(function (res) { if (res.status !== 'ok') throw new Error(res.reason); gfonts = res.fonts; if (fontsFor) fillFonts(box.querySelector('input').value); }).catch(function (e) { gfonts = null; fontsFail = serverError(e).replace(/^Not saved: /, '').replace(/\.$/, ''); if (fontsFor && box.isConnected) fillFonts(box.querySelector('input').value); });
  }
  function closeFonts() { fontsFor = null; var b = themeDlg.querySelector('.fpick'); if (b) b.remove(); document.querySelectorAll('link[data-preview-edit-ui][href^="https://fonts.googleapis.com/"]').forEach(function (l) { l.remove(); }); shownFonts = {}; }
  function fillFonts(q, systemOnly, more) {
    if (!more) fontsShown = 80;
    var list = themeDlg.querySelector('.flist'); if (!list) return;
    var words = String(q || '').toLowerCase().split(/\s+/).filter(Boolean), hit = function (s) { s = s.toLowerCase(); return words.every(function (w) { return s.indexOf(w) >= 0; }); };
    var sys = fontCat ? [] : SYSTEM_FONTS.filter(function (f) { return hit(f[0]); }), all = systemOnly || !gfonts ? [] : gfonts.filter(function (f) { return (!fontCat || f.c === fontCat) && hit(f.f + ' ' + f.c); }), g = all.slice(0, fontsShown);
    fontsMatched = all.length;
    var item = function (label, stack, fam, sub) { return '<button class="fit" role="option" data-act="font"' + (fam ? ' data-f="' + esc(fam) + '"' : ' data-stack="' + esc(stack) + '"') + ' style="font-family:' + esc(stack) + '"><span>' + esc(label) + '</span><small>' + esc(sub) + '</small></button>'; };
    list.innerHTML = (fontsFail && !gfonts ? '<p class="note">Couldn\'t load Google Fonts (' + esc(fontsFail) + '). System fonts:</p>' : '') + (sys.length ? '<h5>System</h5>' + sys.map(function (f) { return item(f[0], f[1], null, 'Already on every device'); }).join('') : '') +
      (g.length ? (sys.length ? '<hr>' : '') + '<h5>Google Fonts <span class="n">' + all.length.toLocaleString() + '</span></h5>' + g.map(function (f) { return item(f.f, '\'' + f.f + '\', ' + (f.c === 'Serif' ? 'serif' : f.c === 'Monospace' ? 'monospace' : 'sans-serif'), f.f, f.c + (f.v ? ' · variable' : '')); }).join('') : '') +
      (!sys.length && !g.length ? '<p class="note">' + (gfonts || fontsFail ? 'No fonts match.' : 'Loading fonts…') + '</p>' : '');
    previewFonts(g.map(function (f) { return f.f; }));
  }
  // Each name in its own font: a small Google Fonts request for just the letters shown.
  function previewFonts(fams) {
    fams = fams.filter(function (f) { return !shownFonts[f]; }).slice(0, 60);
    for (var i = 0; i < fams.length; i += 20) {
      var part = fams.slice(i, i + 20), chars = {};
      part.forEach(function (f) { shownFonts[f] = 1; f.split('').forEach(function (c) { chars[c] = 1; }); });
      var l = document.createElement('link'); l.rel = 'stylesheet'; l.setAttribute('data-preview-edit-ui', '');
      l.href = 'https://fonts.googleapis.com/css2?' + part.map(function (f) { return 'family=' + encodeURIComponent(f).replace(/%20/g, '+'); }).join('&') + '&text=' + encodeURIComponent(Object.keys(chars).join('')) + '&display=swap';
      document.head.appendChild(l);
    }
  }
  function chooseFont(b) {
    var f = fontsFor; if (!f) return;
    var input = themeField(f.name, f.sc), fam = b.getAttribute('data-f'), list = themeDlg.querySelector('.flist');
    if (list && list.getAttribute('aria-busy') === 'true') return;
    if (!fam) { closeFonts(); if (input) { input.value = b.getAttribute('data-stack'); saveTheme(f.name, input.value, input); } return; }
    b.disabled = true; b.querySelector('small').textContent = 'Adding to the project…'; if (list) list.setAttribute('aria-busy', 'true');
    post('/__edit/font', { family: fam }).then(function (r) {
      if (r.status !== 'written') throw new Error(r.reason || 'Not added.');
      closeFonts();
      if (input) { input.value = r.stack; saveTheme(f.name, r.stack, input, r.fresh ? fam : null); }
      toast(fam + ' was added to ' + r.folder + '.');
    }).catch(function (e) { b.disabled = false; if (list) list.removeAttribute('aria-busy'); b.querySelector('small').textContent = serverError(e).replace(/\.\.$/, '.'); });
  }
  // Manifest's colour picker, run by the page's own Manifest; the browser's picker when the page has none.
  var cps = {}, cpFor = null;
  function manifestPicker(b) {
    var A = window.Alpine, M = window.Manifest;
    if (!A || !A.initTree || !A.effect || !M || !M.loadPlugin) return false;
    // Another swatch's pick saves before this one opens; the old picker's closing write is ignored.
    cpCommit(); cpFor = null;
    var name = b.getAttribute('data-v'), sc = b.getAttribute('data-sc') || 'light', row = b.closest('.trow.c'), tv = themeVar(name);
    if (row && tv) { row.outerHTML = colorRow(tv, sc, true); b = themeDlg.querySelector('.trow.c[data-n="' + name + '"] [data-sc="' + sc + '"]') || b; }
    var f = themeField(name, sc), r = b.getBoundingClientRect(), side = layers.getBoundingClientRect();
    var raw = f ? f.value.trim() : '', grad = isGrad(name), seed = grad ? resolved(raw, sc) : cssColor(resolved(raw, sc)), lib = !grad && (/^var\(--color-[a-z]+-\d+\)$/.test(raw) || /^(#000|#fff|black|white)$/i.test(raw));
    if (grad && raw && gSplit(seed, ',').length !== gLayers(seed).length) { themeNote('The picker edits gradients only. Type this value in its field.'); return true; }
    if (grad && !/gradient\(/i.test(seed)) seed = 'linear-gradient(' + '90deg, #ffffff 0%, #000000 100%)';
    // Gradients get their own proxy, showing only the picker's Gradient tab.
    M.loadPlugin('colorpicker').then(function () {
      var cp = cps[grad ? 'g' : 'c'];
      if (!cp) {
        cp = cps[grad ? 'g' : 'c'] = document.createElement('div'); cp.setAttribute('data-preview-edit-ui', ''); cp.setAttribute('x-data', '{ c: \'\' }');
        cp.innerHTML = '<button type="button" x-colorpicker.swatch="[' + (grad ? ['gradient'] : ['solid', 'library']).map(function (x) { return '\'' + x + '\''; }).join(',') + ']" x-model="c" aria-label="' + (grad ? 'Edit the gradient' : 'Pick a colour') + '"></button>';
        document.body.appendChild(cp); A.initTree(cp);
        var first = true, own = cp;
        A.effect(function () { var v = A.$data(own).c; if (first) { first = false; return; } if (cpFor && cpFor.cp === own && v) cpPicked(v); });
        // The picker shows its colour on the swatch while dragging; the page follows it.
        new MutationObserver(function () { var v = own.firstElementChild.style.getPropertyValue('--color-picker-swatch').trim(); if (cpFor && cpFor.cp === own && v) cpPicked(v); }).observe(own.firstElementChild, { attributes: true, attributeFilter: ['style'] });
      }
      cp.style.cssText = 'position:fixed;z-index:2147483646;left:' + side.left + 'px;top:' + r.top + 'px;width:' + side.width + 'px;height:' + r.height + 'px;opacity:0;pointer-events:none';
      var btn = cp.firstElementChild; btn.style.cssText = 'width:100%;height:100%;min-width:0;padding:0';
      setTimeout(function () {
        A.$data(cp).c = seed; cpSeed = grad ? null : pixel(seed); cpGrad = grad ? { seed: seed, raw: raw, out: null, map: null } : null;
        var pop = document.getElementById(btn.getAttribute('x-dropdown'));
        if (pop) { pop.style.positionArea = 'span-bottom right'; pop.style.positionTryFallbacks = 'flip-inline, flip-block, flip-block flip-inline, top, bottom'; pop.style.margin = '8px'; }
        cpFor = { name: name, sc: sc, cp: cp }; btn.click();
        setTimeout(function () {
          var pop = document.getElementById(btn.getAttribute('x-dropdown')); if (!pop) return;
          pop.setAttribute('data-preview-edit-ui', '');
          if (!pop._closeSave) { pop._closeSave = true; pop.addEventListener('toggle', function (e) { if (e.newState === 'closed') cpCommit(); }); }
          var st = pop._colorpickerState || (pop.querySelector('[x-colorpicker]') || {})._colorpickerState;
          setTimeout(function () { if (st && st._updateActiveSwatches) st._updateActiveSwatches(); }, 20);
          if (grad) { gradSeed(st, cpGrad, 0); if (gradLossy(raw)) themeNote('This gradient has parts the picker can\'t show, like repeats, exact lengths, or colour hints. Editing it here will simplify them.'); }
          var t = pop.querySelector('[data-cp-tab]'), scope = t && t.closest('[x-data]'), want = grad ? 'gradient' : 'solid';
          if (scope && !lib && A.$data(scope).tab !== want) A.$data(scope).tab = want;
          if (scope && lib) {
            A.$data(scope).tab = 'library';
            var tries = 0, show = function () {
              var all = pop.querySelectorAll('[data-cp-key].active'), on = all[all.length - 1], sc = on && on.parentElement;
              while (sc && sc !== pop && !(sc.scrollHeight > sc.clientHeight + 2 && /auto|scroll/.test(getComputedStyle(sc).overflowY))) sc = sc.parentElement;
              if (!on || !sc || !on.offsetHeight) { if (++tries < 20) setTimeout(show, 50); return; }
              sc.scrollTop += on.getBoundingClientRect().top - sc.getBoundingClientRect().top - sc.clientHeight / 2;
            };
            setTimeout(show, 80);
          }
        }, 0);
      }, 30);
    }, function () { if (grad) themeNote(NO_GRAD_PICKER); else pickColor(b); });
    return true;
  }
  // A pick that matches a palette shade the page defines is saved as that variable: #ffb86a → var(--color-orange-300).
  var HUES = 'red orange amber yellow lime green emerald teal cyan sky blue indigo violet purple fuchsia pink rose slate gray zinc neutral stone'.split(' '), SHADES = [50, 100, 200, 300, 400, 500, 600, 700, 800, 900, 950], paletteRgb = null, pctx = null;
  function pixel(c) {
    if (!pctx) { var cv = document.createElement('canvas'); cv.width = cv.height = 1; pctx = cv.getContext('2d', { willReadFrequently: true }); }
    pctx.clearRect(0, 0, 1, 1); pctx.fillStyle = '#010203'; pctx.fillStyle = c; if (pctx.fillStyle === '#010203' && c !== '#010203') return null;
    pctx.fillRect(0, 0, 1, 1); return pctx.getImageData(0, 0, 1, 1).data;
  }
  function asPaletteVar(v, self) {
    if (!/^(#|rgb|hsl|oklch|oklab|lab|lch)/i.test(v) || /^--color-[a-z]+-\d+$/.test(self)) return v;
    var want = pixel(v); if (!want || want[3] < 255) return v;
    if (!paletteRgb) {
      var cs = getComputedStyle(document.documentElement); paletteRgb = [];
      HUES.forEach(function (h) { SHADES.forEach(function (n) { var name = '--color-' + h + '-' + n, val = cs.getPropertyValue(name).trim(), px = val && pixel(val); if (px) paletteRgb.push([name, px]); }); });
    }
    for (var i = 0; i < paletteRgb.length; i++) { var px = paletteRgb[i][1]; if (paletteRgb[i][0] !== self && Math.abs(px[0] - want[0]) <= 2 && Math.abs(px[1] - want[1]) <= 2 && Math.abs(px[2] - want[2]) <= 2) return 'var(' + paletteRgb[i][0] + ')'; }
    return v;
  }
  var cpSeed = null, cpGrad = null;
  function cpPicked(v) {
    var f = themeField(cpFor.name, cpFor.sc); if (!f) return;
    if (isGrad(cpFor.name)) {
      // Until the picker has read the gradient, what it shows is the seed coming back.
      if (!cpGrad || !cpGrad.map || !/gradient\(/i.test(v)) return;
      if (!cpPending && (v === cpGrad.out || v === cpGrad.seed)) return;
      v = gradTidy(v, cpGrad, cpFor.name);
    } else {
      var px = !cpPending && cpSeed && pixel(v); if (px && px[0] === cpSeed[0] && px[1] === cpSeed[1] && px[2] === cpSeed[2] && px[3] === cpSeed[3]) return;
      if (/gradient\(/i.test(v)) { themeNote('Theme colours can\'t be gradients. Use the solid or library tab.'); return; }
      v = asPaletteVar(v, cpFor.name);
    }
    f.value = v;
    var sw = themeDlg.querySelector('.trow.c[data-n="' + cpFor.name + '"] [data-sc="' + cpFor.sc + '"]'); if (sw) sw.style.background = swBg(resolved(v, cpFor.sc));
    // The page shows the colour while picking; the file is written once, when the picker closes.
    if ((cpFor.sc === 'dark') === pageDark()) document.documentElement.style.setProperty(cpFor.name, resolved(v, cpFor.sc));
    clearTimeout(cpClear[cpFor.name]);
    cpPending = { name: cpFor.name, sc: cpFor.sc };
  }
  var cpPending = null, cpClear = {};
  function cpCommit() {
    var p = cpPending; cpPending = null; if (!p) return;
    var f = themeField(p.name, p.sc), done = function () { clearTimeout(cpClear[p.name]); cpClear[p.name] = setTimeout(function () { document.documentElement.style.removeProperty(p.name); }, 1500); };
    if (!f) { done(); return; }
    saveTheme(p.name, f.value.trim(), f); done();
  }
  // Gradient saving: top-level splits, so stops can be matched back to the theme's own text.
  function gSplit(str, sep) {
    var out = [], depth = 0, cur = '';
    for (var i = 0; i < str.length; i++) { var c = str[i]; if (c === '(') depth++; else if (c === ')') depth--; if (depth === 0 && (sep === ',' ? c === ',' : /\s/.test(c))) { if (cur.trim()) out.push(cur.trim()); cur = ''; } else cur += c; }
    if (cur.trim()) out.push(cur.trim());
    return out;
  }
  // Each gradient layer's comma parts, inside its brackets.
  function gLayers(str) {
    return gSplit(str, ',').filter(function (l) { return /^(repeating-)?(linear|radial|conic)-gradient\s*\(/i.test(l); }).map(function (l) { return gSplit(l.slice(l.indexOf('(') + 1, l.lastIndexOf(')')), ','); });
  }
  var GPOS = /^(-?[\d.]+([a-z]+|%)?|calc\(.*\))$/i, NO_GRAD_PICKER = 'This page has no Manifest colour picker. Type the gradient in its field.';
  function gColour(part) { var t = gSplit(part, ' '); while (t.length > 1 && GPOS.test(t[t.length - 1])) t.pop(); return t.join(' '); }
  function gradLossy(v) {
    return /repeating-|calc\(|\d(px|r?em|vw|vh|vmin|vmax|ch|ex|cm|mm|in|pt|pc)\b|\bto\s+(top|bottom|left|right)\s+(top|bottom|left|right)\b|\bin\s+[a-z]/i.test(v) ||
      /radial-gradient\((?![^,]*\bcircle\b)/i.test(v) || gLayers(v).some(function (ps) { return ps.some(function (p, k) { return k > 0 && GPOS.test(p); }); });
  }
  // Once the picker has read the seed: its own text for each stop, and which theme part it came from.
  function gradSeed(st, g, tries) {
    if (!g || cpGrad !== g) return;
    if (!st || !st.isGradient || !st.layers || !st.toSwatchColor) { if (tries < 20) setTimeout(function () { gradSeed(st, g, tries + 1); }, 25); return; }
    var out = st.toSwatchColor(), outL = gLayers(out), rawL = gLayers(g.raw), seedL = gLayers(g.seed), map = {};
    if (rawL.length === st.layers.length && rawL.every(function (ps, li) { return seedL[li] && seedL[li].length === ps.length; })) st.layers.forEach(function (layer, li) {
      var sorted = layer.stops.slice().sort(function (a, b) { return a.position - b.position; }), parts = outL[li] || [], head = parts.length - sorted.length;
      sorted.forEach(function (stop, k) {
        var src = stop.part != null && rawL[li][stop.part], col = src && gColour(src);
        if (col && /^var\(/i.test(col)) (map[li + '|' + parts[head + k]] = map[li + '|' + parts[head + k]] || []).push(col);
      });
    });
    g.out = out; g.map = map;
  }
  // A picked gradient as the theme keeps it: untouched var() stops as written, palette shades as variables, the rest as hex.
  function gradTidy(v, g, name) {
    var used = {};
    return gSplit(v, ',').map(function (layer, li) {
      var open = layer.indexOf('('), parts = gSplit(layer.slice(open + 1, layer.lastIndexOf(')')), ',');
      return layer.slice(0, open + 1) + parts.map(function (p, k) {
        var m = p.match(/^(.*\S)\s+(-?[\d.]+%)$/); if (!m || k === 0 && !pixel(m[1])) return p;
        var key = li + '|' + p, list = g.map[key], n = used[key] || 0;
        if (list && n < list.length) { used[key] = n + 1; return list[n] + ' ' + m[2]; }
        var c = asPaletteVar(m[1], name);
        if (c === m[1]) { var px = pixel(c); if (px) c = '#' + [px[0], px[1], px[2]].concat(px[3] < 255 ? [px[3]] : []).map(function (x) { return ('0' + x.toString(16)).slice(-2); }).join(''); }
        return c + ' ' + m[2];
      }).join(', ') + ')';
    }).join(', ');
  }
  function pageDark() { var h = document.documentElement; return h.classList.contains('dark') || (!h.classList.contains('light') && matchMedia('(prefers-color-scheme: dark)').matches); }
  // Any CSS colour as the browser computes it, so var() chains reach the picker as a real colour.
  function cssColor(v) { var p = document.createElement('i'); p.style.cssText = 'position:absolute;visibility:hidden;color:' + v; document.documentElement.appendChild(p); var c = getComputedStyle(p).color; p.remove(); return c; }
  function cpClose() { document.querySelectorAll('[data-preview-edit-ui]:popover-open').forEach(function (p) { try { p.hidePopover(); } catch (e) { } }); setTimeout(function () { cpFor = null; }, 100); }
  function themeInput(e) {
    var t = e.target;
    if (t.name === 'picker') { var f = themeField(t._for, t._sc); if (f) { f.value = t.value; var sw = themeDlg.querySelector('.trow.c[data-n="' + t._for + '"] [data-sc="' + t._sc + '"]'); if (sw) sw.style.background = swBg(t.value); } }
  }
  function swatchOf(f) { return f.parentNode.firstElementChild; }
  function themeField(name, sc) { return themeDlg.querySelector('[name="t:' + name + '"][data-sc="' + (sc || 'light') + '"]'); }
  function themeChange(e) {
    var t = e.target;
    if (t.name === 'picker') t = themeField(t._for, t._sc);
    if (t && t.name && t.name.indexOf('t:') === 0) saveTheme(t.name.slice(2), t.value.trim(), t);
  }
  // Arrow keys step a number, keeping its unit: 0.5rem → 0.625rem; a calc's multiplier steps by halves.
  function nudge(input, dir, big) {
    var v = input.value.trim(), m = v.match(/^(-?\d*\.?\d+)([a-z%]*)$/i), mul = !m && v.match(/^(.*\*\s*)(-?\d*\.?\d+)(\s*\))$/);
    if (!m && !mul) return false;
    var num = m ? m[1] : mul[2], n = parseFloat(num), u = m ? m[2].toLowerCase() : '';
    var st = mul ? (big ? 1 : 0.5) : /^(rem|em)$/.test(u) ? (big || Math.abs(n) >= 10 ? 1 : 0.125) : u === 's' ? (big ? 0.5 : 0.05) : u === 'ms' ? (big ? 100 : 10) : u === '' && /\./.test(num) ? (big ? 1 : 0.1) : (big ? 10 : 1);
    var dec = Math.max((num.split('.')[1] || '').length, (String(st).split('.')[1] || '').length), next = String(+(n + dir * st).toFixed(dec));
    input.value = m ? next + m[2] : mul[1] + next + mul[3];
    return true;
  }
  function themeKey(e) {
    var t = e.composedPath()[0];
    if ((e.key !== 'ArrowUp' && e.key !== 'ArrowDown') || !t || !t.name || t.name.indexOf('t:') !== 0 || e.metaKey || e.ctrlKey || e.altKey) return;
    if (!nudge(t, e.key === 'ArrowUp' ? 1 : -1, e.shiftKey)) return;
    e.preventDefault();
    clearTimeout(t._save); t._save = setTimeout(function () { saveTheme(t.name.slice(2), t.value.trim(), t); }, 250);
  }
  function themeVar(name) { return themeData && themeData.vars.filter(function (v) { return v.name === name; })[0]; }
  function setTheme(name, scope, value) {
    return post('/__edit/theme', { op: 'set', name: name, scope: scope, value: value }).then(function (r) {
      if (r.status === 'written' || r.status === 'noop') { var v = themeVar(name); if (v) v[scope] = value; }
      return r;
    });
  }
  // Text on a colour that changed, checked for contrast.
  function lightness(c, scope) {
    if (!c || /gradient\(/i.test(c)) return null;
    var w = document.createElement('i'), i = document.createElement('i');
    w.style.cssText = 'position:absolute;visibility:hidden;color:rgb(1,2,3);color-scheme:' + (scope === 'dark' ? 'dark' : 'light');
    i.style.color = c; w.appendChild(i); document.documentElement.appendChild(w);
    var got = getComputedStyle(i).color, p = i.style.color && got !== 'rgb(1, 2, 3)' ? pixel(got) : null; w.remove();
    if (!p || p[3] < 255) return null;
    var f = function (x) { x /= 255; return x <= 0.03928 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4); };
    return 0.2126 * f(p[0]) + 0.7152 * f(p[1]) + 0.0722 * f(p[2]);
  }
  // A colour pair's contrast in a scope; over swaps in another value for one of the two.
  function contrast(base, scope, over) {
    var bg = themeVar(base + '-surface'), fg = themeVar(base + '-inverse'); if (!bg || !fg) return null;
    var of = function (v) { var raw = over && over.name === v.name ? over.raw : scope === 'dark' && v.dark != null ? v.dark : v.light; return raw == null ? null : lightness(resolved(raw, scope), scope); };
    var a = of(bg), b = of(fg);
    return a == null || b == null ? null : { r: (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05), bg: a };
  }
  var contrastFix = null;
  function readable(name, scope, old) {
    var m = name.match(/^(--color-.+)-(surface|inverse)$/), v = m && themeVar(name); if (!v) return;
    var base = m[1], was = { name: name, raw: old != null ? old : scope === 'dark' ? v.light : null };
    var low = (scope === 'light' && v.dark == null ? ['light', 'dark'] : [scope]).filter(function (s) { var c = contrast(base, s); return c && c.r < 4.5; });
    var bad = low.filter(function (s) { var before = was.raw == null ? null : contrast(base, s, was); return !before || before.r >= 4.5 || contrast(base, s).r <= before.r - 0.5; });
    if (!low.length && contrastFix && contrastFix.base === base && !toastEl.hidden && toastEl._action === contrastFix) hideToast();
    if (!bad.length) return;
    if (m[2] === 'inverse') { toast('This text colour is hard to read on its background.'); return; }
    contrastFix = function () {
      var fg = themeVar(base + '-inverse'), jobs = []; if (!fg) return;
      bad.forEach(function (s) { var c = contrast(base, s); if (c && c.r < 4.5) jobs.push([s, c.bg > 0.179 ? 'black' : 'white']); });
      // Dark mode sharing light's text colour keeps one it can read.
      if (jobs.length === 1 && jobs[0][0] === 'light' && fg.dark == null) {
        var keep = contrast(base, 'dark'), d = contrast(base, 'dark', { name: fg.name, raw: jobs[0][1] });
        if (d && d.r < 4.5) jobs.unshift(['dark', keep && keep.r >= 4.5 ? fg.light : d.bg > 0.179 ? 'black' : 'white']);
      }
      var redraw = function () { var row = themeDlg && themeDlg.querySelector('.trow.c[data-n="' + fg.name + '"]'); if (row) row.outerHTML = colorRow(fg, scope, false); };
      var run = function (i) {
        if (i >= jobs.length) return redraw();
        setTheme(fg.name, jobs[i][0], jobs[i][1]).then(function (r) {
          if (r.status === 'written') { paletteRgb = null; remember({ kind: 'theme', name: fg.name, scope: jobs[i][0], from: r.from, to: jobs[i][1], label: r.file }); }
          if (r.status === 'written' || r.status === 'noop') run(i + 1); else redraw();
        }, function () { });
      };
      run(0);
    };
    contrastFix.base = base;
    toast('Text on this colour is now hard to read.', false, { label: 'Fix text colour', fn: contrastFix });
  }
  function themeNote(msg) { var n = themeDlg.querySelector('.tstat'); if (n) { n.textContent = msg; n.hidden = !msg; n.style.color = 'var(--err)'; } }
  function saveTheme(name, value, input, font) {
    var scope = (input && input.getAttribute('data-sc')) || 'light', v = themeVar(name), old = v ? v[scope] : null;
    if (value === old || old == null && scope === 'dark' && v && value === v.light) return;
    setTheme(name, scope, value).then(function (r) {
      if (r.status === 'written') {
        paletteRgb = null;
        remember({ kind: 'theme', name: name, scope: scope, from: r.from, to: value, label: r.file, font: font || undefined });
        var row = input && input.closest('.trow');
        if (row && !row.parentNode) row = themeDlg.querySelector('.trow.c[data-n="' + name + '"]');
        var shown = row && row.classList.contains('c') && row.querySelector('input[data-sc]'), osw = shown && shown.getAttribute('data-sc') !== scope && row.querySelector('.sw[data-sc="' + scope + '"]');
        if (osw) { osw.style.background = swBg(resolved(value, scope)); osw.classList.remove('same'); }
        else if (row && row.classList.contains('c')) row.outerHTML = colorRow(themeVar(name), scope, scope === 'dark');
        else if (input) { var sw = swatchOf(input); if (sw.classList.contains('sw')) sw.outerHTML = preview(name, resolved(value, scope), scope); }
        themeNote(''); readable(name, scope, old);
      } else if (r.status !== 'noop') { if (input) input.value = old != null ? old : v.light; themeNote(r.reason || 'Not saved.'); }
    }, function (e) { if (input) input.value = old != null ? old : v.light; themeNote(serverError(e)); });
  }

  function setMode(on) {
    if (on && !mode) { if (!usageOpened) { usageOpened = true; usageQ.session = true; } track('ui.edit-mode'); }
    mode = on;
    if (on) document.documentElement.setAttribute('data-preview-editing', ''); else document.documentElement.removeAttribute('data-preview-editing');
    watchEmpties(on);
    if (!on) { if (active) commit(); endCode(true); closeEditPop(); setHover(null); dropGap(); closePanel(); select(null); setTarget(null); hideChip(); if (fmenu) fmenu.hidden = true; if (layers && !layers.hidden && layersOn) hub(null); }
    session('mode', on);
    render(); showLayers();
  }
  var planRetry = false;
  // The hosted badge's wordmark (Manifest-MCP src/host/badge.ts); keep the two the same.
  var WORDMARK = '<svg class="m" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 437.4 110.8" fill="currentColor" aria-hidden="true"><path d="M19.2 110.8Q13.2 110.8 9.5 107.2Q5.9 103.5 5.9 97.5V66.6Q5.9 65.4 5.2 64.4L0.9 58.2Q0 56.9 0 55.4Q0 53.9 0.9 52.6L5.2 46.4Q5.9 45.3 5.9 44.2V13.3Q5.9 7.3 9.5 3.6Q13.2 0 19.2 0H25.8V9.9H19.9Q18.2 9.9 17 11.1Q15.9 12.3 15.9 14V44.2Q15.9 48.6 13.3 52.2L11 55.4L13.3 58.6Q15.9 62.2 15.9 66.6V96.9Q15.9 98.5 17 99.7Q18.2 100.9 19.9 100.9H25.8V110.8ZM31.9 89.4V17.4H41.4L67.4 71.6L93.4 17.4H102.9V89.4H93.1V40.1L69.8 89.4H65L41.8 40.1V89.4ZM127.2 90.9Q121.2 90.9 117.1 88.7Q113.1 86.5 111 82.8Q109 79.1 109 74.7Q109 70.6 110.4 67.5Q111.9 64.4 114.7 62.2Q117.5 60 121.7 58.7Q125.3 57.7 129.8 56.8Q134.4 56 139.4 55.3Q144.4 54.7 149.4 53.9L145.6 56.1Q145.7 49.7 142.9 46.6Q140.1 43.6 133.4 43.6Q129.2 43.6 125.6 45.5Q122.1 47.5 120.7 52.1L110.9 49.1Q112.9 42.1 118.5 38Q124.1 33.9 133.5 33.9Q140.8 33.9 146.1 36.4Q151.5 38.9 154 44.2Q155.3 46.9 155.6 49.8Q155.9 52.8 155.9 56.1V89.4H146.6V77.1L148.4 78.6Q145.1 84.8 139.9 87.9Q134.7 90.9 127.2 90.9ZM129.1 82.4Q133.5 82.4 136.7 80.8Q139.9 79.2 141.9 76.7Q143.8 74.3 144.4 71.7Q145.2 69.3 145.4 66.3Q145.5 63.2 145.5 61.5L148.9 62.7Q144 63.5 139.9 64Q135.8 64.6 132.6 65.2Q129.3 65.8 126.8 66.6Q124.6 67.3 122.9 68.4Q121.2 69.4 120.3 71Q119.3 72.5 119.3 74.6Q119.3 76.7 120.3 78.5Q121.4 80.2 123.5 81.3Q125.7 82.4 129.1 82.4ZM201.8 89.4V62.9Q201.8 59.7 201.3 56.4Q200.7 53.1 199.3 50.2Q197.8 47.3 195.1 45.6Q192.5 43.8 188.2 43.8Q185.4 43.8 182.9 44.8Q180.4 45.7 178.5 47.8Q176.6 49.8 175.5 53.2Q174.4 56.5 174.4 61.3L167.9 58.9Q167.9 51.5 170.7 45.9Q173.4 40.3 178.6 37.1Q183.8 33.9 191 33.9Q196.6 33.9 200.4 35.8Q204.3 37.6 206.6 40.5Q209 43.4 210.3 46.9Q211.5 50.3 212 53.6Q212.4 56.9 212.4 59.4V89.4ZM163.8 89.4V35.4H173.2V51H174.4V89.4ZM221.4 26.5V16.4H231.9V26.5ZM221.4 89.4V35.4H231.9V89.4ZM246.8 89.4V33.5Q246.8 31.4 246.9 29.1Q247.1 26.8 247.8 24.5Q248.5 22.3 250.2 20.4Q252.3 18.1 254.8 17.2Q257.2 16.2 259.6 16.1Q262.1 15.9 264.1 15.9H270.9V24.5H264.6Q260.9 24.5 259.1 26.3Q257.3 28.2 257.3 31.5V89.4ZM237.9 43.8V35.4H270.9V43.8ZM297.9 90.9Q289.8 90.9 283.7 87.4Q277.7 83.8 274.3 77.5Q270.9 71.2 270.9 62.9Q270.9 54 274.2 47.5Q277.6 41 283.5 37.5Q289.4 33.9 297.3 33.9Q305.6 33.9 311.4 37.7Q317.2 41.6 320.1 48.6Q322.9 55.7 322.4 65.3H311.9V61.5Q311.8 52.2 308.3 47.7Q304.8 43.2 297.7 43.2Q289.9 43.2 286 48.1Q282 53.1 282 62.4Q282 71.3 286 76.2Q289.9 81 297.3 81Q302.2 81 305.8 78.8Q309.4 76.6 311.4 72.4L321.6 75.7Q318.5 82.9 312.1 86.9Q305.7 90.9 297.9 90.9ZM278.6 65.3V57.2H317.1V65.3ZM349.2 90.9Q339.3 90.9 333.1 86.5Q326.9 82.2 325.6 74.3L336.3 72.6Q337.3 76.8 340.9 79.2Q344.5 81.7 349.9 81.7Q354.8 81.7 357.6 79.7Q360.3 77.7 360.3 74.2Q360.3 72.1 359.4 70.8Q358.4 69.6 355.3 68.4Q352.2 67.3 345.8 65.6Q338.9 63.7 334.8 61.7Q330.8 59.6 329 56.8Q327.3 54.1 327.3 50.1Q327.3 45.2 329.9 41.6Q332.5 37.9 337.2 35.9Q342 33.9 348.3 33.9Q354.5 33.9 359.4 35.9Q364.2 37.8 367.2 41.4Q370.2 45 370.8 49.8L360.1 51.7Q359.6 47.8 356.5 45.6Q353.3 43.3 348.4 43.1Q343.6 42.9 340.7 44.7Q337.8 46.5 337.8 49.6Q337.8 51.4 338.9 52.6Q340 53.8 343.3 55Q346.5 56.2 352.9 57.8Q359.7 59.5 363.6 61.6Q367.6 63.7 369.4 66.7Q371.1 69.6 371.1 73.8Q371.1 81.8 365.3 86.3Q359.5 90.9 349.2 90.9ZM408.1 89.4Q403 90.4 398.1 90.2Q393.2 90.1 389.3 88.3Q385.5 86.6 383.5 82.8Q381.7 79.5 381.6 76Q381.5 72.6 381.5 68.2V20.4H392V67.6Q392 70.9 392.1 73.3Q392.1 75.7 393.1 77.3Q394.9 80.4 398.8 80.9Q402.8 81.3 408.1 80.5ZM371.2 43.8V35.4H408.1V43.8ZM418.1 110.8H411.6V100.9H417.4Q419.1 100.9 420.3 99.7Q421.5 98.5 421.5 96.9V66.6Q421.5 62.2 424 58.6L426.4 55.4L424 52.2Q421.5 48.6 421.5 44.2V14Q421.5 12.3 420.3 11.1Q419.1 9.9 417.4 9.9H411.6V0H418.1Q424.2 0 427.8 3.6Q431.4 7.3 431.4 13.3V44.2Q431.4 45.3 432.1 46.4L436.5 52.6Q437.4 53.9 437.4 55.4Q437.4 56.9 436.5 58.2L432.1 64.4Q431.4 65.4 431.4 66.6V97.5Q431.4 103.5 427.8 107.2Q424.2 110.8 418.1 110.8Z"/></svg>';
  var PINS = [['top', 'Top', 'pinTop'], ['left', 'Left', 'pinLeft'], ['bottom', 'Bottom', 'pinBottom'], ['right', 'Right', 'pinRight']], pin = 'bottom';
  function setPin(v) { pin = PINS.some(function (k) { return k[0] === v; }) ? v : 'bottom'; host.setAttribute('data-pin', pin); store('pin', pin === 'bottom' ? null : pin); placeChip(); placePanel(); if (layers) dockLayers(); }
  // What Free hosting adds to every page, shown here too so the preview matches.
  function badge() {
    var b = root.querySelector('.badge'), on = !!(info && info.plan === 'free');
    if (on && !b) { root.querySelector('.ui.wrap').insertAdjacentHTML('afterend', '<a class="ui badge" href="https://manifestx.dev/?ref=badge" target="_blank" rel="noopener" aria-label="Made with Manifest" title="Shown on Free plan pages. Pro removes it."><span class="w">Made with</span>' + WORDMARK + '</a>'); b = root.querySelector('.badge'); }
    else if (!on && b) { b.remove(); b = null; }
    if (b) { var c = document.documentElement.classList; b.setAttribute('data-theme', c.contains('dark') || (!c.contains('light') && matchMedia('(prefers-color-scheme: dark)').matches) ? 'dark' : 'light'); }
  }
  var hideTimer = 0;
  function setHidden(h) {
    var b = root.querySelector('.bar'); clearTimeout(hideTimer);
    barHidden = h; store('hidden', h);
    if (h) {
      setMode(false); hub(null); b.style.display = 'none';
      toast('Bar hidden. Press ' + HIDE_KEY + ' to show it again.', false, { label: 'Show', fn: function () { setHidden(false); } });
      hideTimer = setTimeout(function () { hideToast(); b.style.display = ''; place(); }, 4500);
    } else { b.style.display = ''; place(); toast('Tap ' + OPT + ' to switch preview and edit.'); }
  }

  build();
  setPin(store('pin'));
  loadInfo();
  barHidden = !!store('hidden'); place();
  var saved = session('mode');
  setMode(!barHidden && (saved != null ? saved : !!store('startInEdit')));
  var notice = session('notice');
  if (notice) { session('notice', null); toast(notice.text || notice); }
  if (window.__previewEditStale) toast('This preview is running older editing code. Restart it to save changes reliably.', true, null, true);

  // Layers: the page's elements as a tree, beside the page. Hiding is for this preview only.
  var lopen = new WeakSet(), lrows = [], lframe = 0, lfollow = false, ltime = 0, lcost = 0, lhtml = null, lpress = null, ldrag = null, ldragged = false, lobs = null, lmouse = false, lfocus = false, LMAX = 1500;
  // Text (only inline elements inside), drawings and code blocks are single rows.
  function layerLeaf(n) {
    if (/^(svg|math)$/i.test(n.tagName) || codeBlock(n) || n.hasAttribute('x-icon') || n.classList.contains('avatar') || directive(n, /^x-(svg|chart)(\.|$)/)) return true;
    var c, links = false;
    for (c = n.firstElementChild; c; c = c.nextElementSibling) if (!SKIPKID.test(c.tagName)) { if (!INLINE.test(c.tagName)) return false; if (/^(A|LABEL)$/.test(c.tagName)) links = true; }
    for (var t = n.firstChild; t; t = t.nextSibling) if (t.nodeType === 3 && /\S/.test(t.data)) return true;
    return !links && !!n.firstElementChild;
  }
  function layerKids(n) {
    if (!isPage(n) && layerLeaf(n)) return [];
    return Array.prototype.filter.call(n.children, function (c) {
      return !SKIPKID.test(c.tagName) && !c.hasAttribute('data-preview-edit-ui') && (visible(c) || !!c._manifestComponent || c.hasAttribute('data-preview-edit-hidden') || (!!c.closest('[data-preview-edit-hidden]') && getComputedStyle(c).display !== 'none'));
    });
  }
  // A row's icon: the catalog's for its kind of element.
  var LTAG = { LI: 'ul', TABLE: 'tables', THEAD: 'tables', TBODY: 'tables', TR: 'tables', TD: 'tables', TH: 'tables', PICTURE: 'img', SVG: 'svgs', svg: 'svgs', HR: 'dividers', NAV: 'header', MAIN: 'section', ASIDE: 'section', FORM: 'forms', BUTTON: 'buttons', INPUT: 'inputs', TEXTAREA: 'textareas', SELECT: 'selects', DETAILS: 'accordions', DIALOG: 'dialogs', MENU: 'dropdowns', PRE: 'code', CODE: 'code', FIELDSET: 'checkboxes' };
  function layerIcon(el) {
    if (isPage(el)) return ICON.page;
    if (el._manifestComponent) return ICON.puzzle;
    var cat = (info && info.elements && info.elements.items) || [], by = function (k) { var m = cat.filter(function (i) { return i.key === k; })[0]; return m && m.icon; };
    var c = el.classList, t = el.tagName, k;
    if (el.hasAttribute('x-icon')) k = 'icons'; else if (el.hasAttribute('x-svg')) k = 'svgs'; else if (el.hasAttribute('x-chart')) k = 'charts';
    else if (t === 'DIV') k = c.contains('grid') ? 'grid' : c.contains('row') || c.contains('row-wrap') ? 'row' : c.contains('col') ? 'column' : c.contains('avatar') ? 'avatars' : 'box';
    else if (t === 'SPAN' && c.contains('badge')) k = 'badges';
    else if (t === 'P' || t === 'SMALL' || t === 'FIGCAPTION' || t === 'CAPTION') return ICON.type;
    else if (t === 'INPUT' && el.getAttribute('role') === 'switch') k = 'switches';
    else if (t === 'INPUT' && el.type === 'range') k = 'ranges';
    else k = LTAG[t] || t.toLowerCase();
    var hit = by(k) || cat.filter(function (i) { return i.tag && i.tag.toUpperCase() === t; }).map(function (i) { return i.icon; })[0];
    return hit || (layerLeaf(el) ? by('p') : by('box')) || ICON.page;
  }
  // A row's name: its words, its file, or what it is.
  function layerName(el) {
    if (isPage(el)) return 'Page';
    if (el._manifestComponent) return labelOf(el);
    var file = function (u) { u = String(u || '').split(/[?#]/)[0].replace(/\/+$/, ''); try { u = decodeURIComponent(u); } catch (e) { } return u.split('/').pop(); };
    var t = el.tagName, media = t === 'PICTURE' ? el.querySelector('img') : /^(IMG|VIDEO|AUDIO|IFRAME|SOURCE|EMBED)$/.test(t) ? el : null;
    if (media) { var src = media.getAttribute('src') || (media.querySelector && media.querySelector('source[src]') && media.querySelector('source[src]').getAttribute('src')); if (src) return file(src) || src; if (media.alt) return media.alt; }
    if (el.hasAttribute('x-icon')) return el.getAttribute('x-icon').replace(/^['"]|['"]$/g, '');
    if (el.hasAttribute('x-svg')) return file(el.getAttribute('x-svg').replace(/^['"]|['"]$/g, ''));
    if (layerLeaf(el) && !/^(svg|math)$/i.test(t)) { var w = el.textContent.replace(/\s+/g, ' ').trim(); if (w) return w.length > 60 ? w.slice(0, 60) + '…' : w; }
    return labelOf(el);
  }
  // What a container holds: its first heading, its id, or its first words.
  function layerHint(el) {
    if (isPage(el) || el._manifestComponent || layerName(el) !== labelOf(el)) return '';
    var h = el.querySelector('h1,h2,h3,h4,h5,h6'), w = h ? h.textContent : el.id;
    if (!w) { var tw = document.createTreeWalker(el, NodeFilter.SHOW_TEXT, { acceptNode: function (n) { return n.nodeValue.trim() && !/^(SCRIPT|STYLE|TEMPLATE)$/.test(n.parentNode.tagName) ? 1 : 2; } }), n = tw.nextNode(); w = n ? n.nodeValue : ''; }
    w = String(w).replace(/\s+/g, ' ').trim();
    return w ? '<span class="lh" translate="no" dir="auto">' + esc(w.length > 40 ? w.slice(0, 40) + '…' : w) + '</span>' : '';
  }
  function toggleLayers(on) {
    if (on) { hub('layers'); return; }
    var had = layers && layers.contains(root.activeElement);
    layersOn = false; session('layers', false); closeFonts(); if (cps.c || cps.g) cpClose();
    showLayers();
    if (had && !barHidden) root.querySelector('[data-act=menu]').focus({ preventScroll: true });
  }
  function showLayers() {
    if (!layers) return;
    var t = hubTab(), on = layersOn && !barHidden && (mode || t !== 'layers');
    if (!on) layers._last = null;
    layers.hidden = !on; layers.setAttribute('data-tab', t);
    Array.prototype.forEach.call(layers.querySelectorAll('[data-lact=tab]'), function (b) { b.setAttribute('aria-selected', String(b.getAttribute('data-v') === t)); b.tabIndex = b.getAttribute('data-v') === t ? 0 : -1; });
    menu.hidden = !on || t !== 'project'; themeDlg.hidden = !on || t !== 'theme';
    root.querySelector('[data-act=menu]').setAttribute('aria-expanded', String(on));
    if (on && t === 'project') { render(); loadInfo(); }
    if (!lobs) lobs = new MutationObserver(function (list) { if (list.some(layerChange)) queueLayers(false); });
    lobs.disconnect();
    if (!on) { lrows = []; ltree.innerHTML = ''; lhtml = null; return; }
    lobs.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['data-locked', 'hidden', 'open', 'style', 'class'] });
    dockLayers(); queueLayers(true);
    if (t === 'pages') loadPages();
  }
  function layerChange(m) {
    if (mine(m.target)) return false;
    if (m.type !== 'childList') return true;
    var el = function (n) { return n.nodeType === 1 && !SKIPKID.test(n.tagName); };
    return Array.prototype.some.call(m.addedNodes, el) || Array.prototype.some.call(m.removedNodes, el);
  }
  function dockLayers() { }
  // At most a few times a second: pages that animate change all the time.
  function queueLayers(follow) {
    if (follow) lfollow = true;
    if (lframe || ldrag) return;
    var wait = Math.max(0, ltime + Math.max(250, lcost * 20) - Date.now());
    lframe = setTimeout(function () { lframe = 0; drawLayers(); }, follow ? 0 : wait);
  }
  function drawLayers() {
    if (!layers || layers.hidden) return;
    if (hubTab() === 'pages') { if (pagesList && !pform && pagesList.here !== location.pathname) drawPages(); return; }
    if (hubTab() !== 'layers') return;
    if (lmouse || lpress) { setTimeout(function () { queueLayers(false); }, 150); return; }
    ltime = Date.now();
    if (lfollow && sel) for (var p = sel.parentElement; p && p !== document.documentElement; p = p.parentElement) lopen.add(p);
    var focused = root.activeElement && root.activeElement.closest && root.activeElement.closest('.lrow'), fel = focused && lrows[+focused.dataset.i];
    var html = '', rows = [], more = false;
    (function walk(el, d, inherited) {
      if (rows.length >= LMAX) { more = true; return; }
      var kids = layerKids(el), page = isPage(el), open = page || lopen.has(el), i = rows.length;
      rows.push(el);
      var hidden = el.hasAttribute('data-preview-edit-hidden'), lock = el.hasAttribute('data-locked'), under = !lock && !!lockedRoot(el), data = !page && (inherited || rendered(el));
      html += '<div class="lrow' + (data ? ' data' : '') + (hidden ? ' off' : '') + '" role="treeitem" tabindex="-1" data-i="' + i + '" aria-level="' + (d + 1) + '"' + (kids.length && !page ? ' aria-expanded="' + open + '"' : '') + ' aria-selected="' + (el === sel) + '" style="padding-inline-start:' + (page ? 5 : 4 + Math.max(0, d - 1) * 12) + 'px"' + (data ? ' title="Shown from data: edit it in the page, not here"' : '') + '>' +
        (page ? '' : '<span class="tw"' + (kids.length ? ' data-lact="twist"' : '') + '>' + (kids.length ? svg('chev', 12) : '') + '</span>') +
        '<svg class="li" viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + layerIcon(labelled(el) || el) + '</svg><span class="nm"' + (isPage(el) || el._manifestComponent || layerName(el) === labelOf(el) ? '' : ' translate="no"') + '><span dir="auto">' + esc(layerName(el)) + '</span>' + layerHint(el) + '</span>' +
        (page ? '' : '<button data-lact="hide" class="' + (hidden ? 'on' : '') + '" aria-label="' + (hidden ? 'Show' : 'Hide') + ' in this preview" title="' + (hidden ? 'Show' : 'Hide') + ' in this preview">' + svg(hidden ? 'eyeOff' : 'eye', 13) + '</button>' +
          '<button data-lact="lock" class="' + (lock || under ? 'on' : '') + '"' + (under ? ' disabled' : '') + ' aria-label="' + (lock ? 'Unlock' : 'Lock') + '" title="' + (under ? 'Locked with what\'s around it' : lock ? 'Unlock' : 'Lock') + '">' + svg('lock', 12) + '</button>') +
        '</div>';
      if (open) kids.forEach(function (k) { walk(k, d + 1, data); });
    })(document.body, 0, false);
    if (more) html += '<div class="lmore">Showing the first ' + LMAX + '. Collapse some to see more.</div>';
    lrows = rows; lcost = Date.now() - ltime;
    if (html === lhtml && ltree.firstChild && !lfollow && !lfocus) return;
    var top = ltree.scrollTop;
    ltree.innerHTML = html + '<div class="ldrop" hidden></div>'; lhtml = html;
    ltree.scrollTop = top; hubFit(); lcost = Date.now() - ltime;
    if (fel && rows.indexOf(fel) >= 0) { var fr = ltree.querySelector('[data-i="' + rows.indexOf(fel) + '"]'); if (fr) fr.focus({ preventScroll: true }); }
    if (lfollow) { lfollow = false; var sr = ltree.querySelector('[aria-selected=true]'); if (sr) { var tr = ltree.getBoundingClientRect(), rr = sr.getBoundingClientRect(), off = rr.top - tr.top; if (off < tr.height * 0.15 || off > tr.height * 0.6) ltree.scrollTop += off - tr.height * 0.35; } }
    if (lfocus) { lfocus = false; var f0 = ltree.querySelector('[aria-selected=true]') || ltree.querySelector('.lrow'); if (f0) f0.focus({ preventScroll: true }); }
  }
  function rowEl(n) { var r = n && n.closest && n.closest('.lrow'); return r ? lrows[+r.dataset.i] : null; }
  function pickLayer(el) {
    if (!el) return;
    if (active) commit();
    select(el, true);
    if (!isPage(el)) { var r = el.getBoundingClientRect(); if (r.bottom < 0 || r.top > innerHeight || r.right < 0 || r.left > innerWidth) el.scrollIntoView({ block: 'center' }); }
  }
  function hubKey(e, b) {
    var tabs = Array.prototype.filter.call(layers.querySelectorAll('[data-lact=tab]'), function (x) { return x.offsetParent; }), rtl = host.getAttribute('dir') === 'rtl', i = tabs.indexOf(b), n = tabs.length;
    var j = e.key === 'Home' ? 0 : e.key === 'End' ? n - 1 : e.key === (rtl ? 'ArrowLeft' : 'ArrowRight') ? i + 1 : e.key === (rtl ? 'ArrowRight' : 'ArrowLeft') ? i - 1 : null;
    if (j == null || e.altKey || e.metaKey || e.ctrlKey) return false;
    var to = tabs[(j + n) % n]; hub(to.getAttribute('data-v')); lfocus = false; to.focus({ preventScroll: true });
    return true;
  }
  function layersKey(e) {
    var el = rowEl(e.composedPath()[0]); if (!el) return false;
    var i = lrows.indexOf(el), focusRow = function (j) { var r = ltree.querySelector('[data-i="' + j + '"]'); if (r) { r.focus(); pickLayer(lrows[j]); } };
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { var j = i + (e.key === 'ArrowUp' ? -1 : 1); if (j >= 0 && j < lrows.length) focusRow(j); return true; }
    var rtl = host.getAttribute('dir') === 'rtl', fwd = rtl ? 'ArrowLeft' : 'ArrowRight', back = rtl ? 'ArrowRight' : 'ArrowLeft';
    if (e.key === fwd) { if (!isPage(el) && layerKids(el).length && !lopen.has(el)) { lopen.add(el); drawLayers(); } else if (i + 1 < lrows.length && lrows[i + 1].parentElement === el) focusRow(i + 1); return true; }
    if (e.key === back) { if (lopen.has(el)) { lopen.delete(el); drawLayers(); } else { var p = el.parentElement, k = lrows.indexOf(p); if (k >= 0) focusRow(k); } return true; }
    if (e.key === 'Enter' && !e.shiftKey) { pickLayer(el); return true; }
    if (e.key === 'Escape' && panel.hidden) { toggleLayers(false); return true; }
    return false;
  }
  // Where a dragged row would land: above, below or inside the row under the pointer.
  function layerDrop(x, y) {
    var hit = root.elementFromPoint ? root.elementFromPoint(x, y) : null, row = hit && hit.closest && hit.closest('.lrow'), t = row && lrows[+row.dataset.i], el = ldrag.el;
    if (!t || t === el || el.contains(t)) return null;
    var r = row.getBoundingClientRect(), f = (y - r.top) / r.height, page = isPage(t);
    var where = page ? 'inside' : f < .3 ? 'before' : f > .7 ? 'after' : holds(t) ? 'inside' : f < .5 ? 'before' : 'after';
    var i = lrows.indexOf(t), next = lrows[i + 1];
    if (where === 'after' && next && next.parentElement === t) {
      t = next; where = 'before'; row = ltree.querySelector('[data-i="' + (i + 1) + '"]');
      if (t === el) return null;
    }
    if (where === 'inside') {
      var key = t._manifestComponent ? compName(t) : fileKey(t);
      if (!(page || holds(t)) || inData(t) || !(key === fileKey(el) || (el._manifestComponent && key === 'page'))) return null;
    } else if (inData(t) || fileKey(t) !== fileKey(el) || (lockedRoot(t.parentElement || t) && !isPage(t.parentElement))) return null;
    return { el: t, where: where, row: row };
  }
  function showLayerDrop(d) {
    ldrag.to = d;
    ltree.querySelectorAll('.lrow.into').forEach(function (n) { n.classList.remove('into'); });
    var line = ltree.querySelector('.ldrop');
    showBox(intoBox, d && (d.where === 'inside' ? d.el : d.el.parentElement));
    if (!d || d.where === 'inside') { line.hidden = true; if (d) d.row.classList.add('into'); return; }
    var tr = ltree.getBoundingClientRect(), r = d.row.getBoundingClientRect(), pad = parseFloat(d.row.style.paddingInlineStart) || 0, rtl = host.getAttribute('dir') === 'rtl';
    line.hidden = false; line.style.insetInlineStart = ((rtl ? tr.right - r.right : r.left - tr.left) + pad + 16) + 'px'; line.style.insetInlineEnd = '6px';
    line.style.top = ((d.where === 'before' ? r.top : r.bottom) - tr.top + ltree.scrollTop - 1) + 'px';
  }
  function endLayerDrag(drop) {
    var d = ldrag; ldrag = null; lpress = null;
    document.removeEventListener('mousemove', layerMove, true); document.removeEventListener('mouseup', layerUp, true);
    intoBox.hidden = true;
    document.documentElement.removeAttribute('data-preview-dragging'); host.removeAttribute('data-ldrag');
    if (!d) return;
    ldragged = true; setTimeout(function () { ldragged = false; }, 0);
    if (drop && d.to) {
      var t = d.to.el, target = identity(t), tinst = d.to.where !== 'inside' && instanceOf(t);
      if (tinst) target.instance = tinst;
      if (d.to.where === 'inside') lopen.add(t);
      structure('move', d.el, { target: target, where: d.to.where }, { el: t, where: d.to.where });
    }
    drawLayers();
  }
  function layerMove(e) {
    if (!lpress) return;
    if (!(e.buttons & 1)) { endLayerDrag(false); return; }
    if (!ldrag && Math.hypot(e.clientX - lpress.x, e.clientY - lpress.y) > 4) {
      ldrag = { el: lpress.el, to: null };
      if (active) commit();
      if (lpress.el !== sel) select(lpress.el, true);
      closePanel(); hideChip(); showGap(null);
      var r = ltree.querySelector('[data-i="' + lrows.indexOf(lpress.el) + '"]'); if (r) r.classList.add('lifted');
      document.documentElement.setAttribute('data-preview-dragging', ''); host.setAttribute('data-ldrag', '');
    }
    if (ldrag) {
      e.preventDefault();
      var tb = ltree.getBoundingClientRect();
      if (e.clientY < tb.top + 24) ltree.scrollTop -= 10; else if (e.clientY > tb.bottom - 24) ltree.scrollTop += 10;
      showLayerDrop(layerDrop(e.clientX, e.clientY));
    }
  }
  function layerUp(e) { if (ldrag) { e.preventDefault(); e.stopPropagation(); endLayerDrag(true); } else { lpress = null; document.removeEventListener('mousemove', layerMove, true); document.removeEventListener('mouseup', layerUp, true); } }
  function wireLayers() {
    layers.addEventListener('click', function (e) {
      if (e.target.closest('.lproj,.ltheme')) return;
      e.stopPropagation();
      var b = e.target.closest('[data-lact]'), act = b && b.getAttribute('data-lact');
      if (act === 'close') { toggleLayers(false); return; }
      if (act === 'undo' || act === 'redo') { step(act === 'undo'); hubUndo(); return; }
      if (act === 'tab') { sideTab(b.getAttribute('data-v')); return; }
      if (e.target.closest('.lpages')) { pagesClick(e); return; }
      if (ldragged) return;
      var el = rowEl(e.target); if (!el) return;
      if (act === 'twist') { if (lopen.has(el)) lopen.delete(el); else lopen.add(el); drawLayers(); return; }
      if (act === 'hide') { el.toggleAttribute('data-preview-edit-hidden'); if (sel && el.hasAttribute('data-preview-edit-hidden') && el.contains(sel)) select(null); drawLayers(); return; }
      if (act === 'lock') { toggleLock(el); return; }
      pickLayer(el);
      var r = ltree.querySelector('[data-i="' + lrows.indexOf(el) + '"]'); if (r) r.focus({ preventScroll: true });
    });
    layers.addEventListener('contextmenu', function (e) {
      if (e.target.closest('.lproj,.ltheme')) return;
      if (e.target.closest('.lhead')) { e.preventDefault(); return; }
      if (e.target.closest('.lpages')) { e.preventDefault(); e.stopPropagation(); var pr = e.target.closest('.prow'); if (pr) pageMenu(+pr.dataset.i); return; }
      var el = rowEl(e.target); e.preventDefault(); e.stopPropagation(); if (!el) return;
      if (active) commit();
      select(el, true); openPanel(el, { x: e.clientX, y: e.clientY, fixed: true }, lastTab());
    });
    layers.addEventListener('dblclick', function (e) { var el = rowEl(e.target); if (el && !e.target.closest('[data-lact]') && !isPage(el) && layerKids(el).length) { if (lopen.has(el)) lopen.delete(el); else lopen.add(el); drawLayers(); } });
    layers.addEventListener('mousedown', function (e) {
      if (e.target.closest('.lpages,.lproj,.ltheme')) return;
      if (e.button === 0) lmouse = true;
      if (e.button !== 0 || e.target.closest('[data-lact]')) return;
      var el = rowEl(e.target); if (!el || isPage(el) || lockedRoot(el) || inData(el)) return;
      lpress = { x: e.clientX, y: e.clientY, el: el };
      document.addEventListener('mousemove', layerMove, true); document.addEventListener('mouseup', layerUp, true);
    });
    ltree.addEventListener('mousemove', function (e) { if (ldrag) return; var el = rowEl(e.target); setHover(el && !isPage(el) ? el : null); });
    ltree.addEventListener('mouseleave', function () { if (!ldrag) setHover(null); });
    addEventListener('resize', function () { if (!layers.hidden) dockLayers(); });
    addEventListener('blur', function () { lmouse = false; if (lpress) endLayerDrag(false); });
    document.addEventListener('mouseup', function () { lmouse = false; }, true);
  }
  // Pages: every address x-route names, home first then A to Z; open, rename, duplicate, delete or make one the home page.
  function sideTab(v) {
    if (v === 'theme' && !themeData) { openTheme(); return; }
    var was = store('sideTab'); store('sideTab', v);
    var before = !layers.hidden && was !== v ? layers.getBoundingClientRect() : null;
    if (fmenu.querySelector('[data-act=pagemenu],[data-act=fontmenu]')) fmenu.hidden = true;
    layers.setAttribute('aria-label', HUB.filter(function (t) { return t[0] === v; }).map(function (t) { return t[2].replace(/ \(.*/, ''); })[0] || 'Layers');
    Array.prototype.forEach.call(layers.querySelectorAll('[data-lact=tab]'), function (b) { b.setAttribute('aria-selected', String(b.getAttribute('data-v') === v)); b.tabIndex = b.getAttribute('data-v') === v ? 0 : -1; });
    ltree.hidden = v !== 'layers'; lpages.hidden = v !== 'pages';
    if (was === 'theme' && v !== 'theme') { closeFonts(); if (cps.c || cps.g) cpClose(); }
    if (v !== 'layers') setHover(null);
    showLayers();
    if (before) hubResize(before);
    if (v === 'layers') { if (!mode && layersOn && !barHidden) setMode(true); queueLayers(true); }
  }
  function loadPages() {
    if (!lpages || layers.hidden) return;
    post('/__edit/pages', { op: 'list' }).then(function (res) {
      if (res.status !== 'ok') { lpages.innerHTML = '<div class="note">' + esc(res.reason || 'Pages couldn\'t be read.') + '</div>'; return; }
      pagesList = res.pages; drawPages();
    }, function (e) { lpages.innerHTML = '<div class="note">' + esc(serverError(e)) + '</div>'; });
  }
  function routeHere() { return location.pathname.replace(/\/+$/, '') || '/'; }
  function drawPages() {
    if (!pagesList) return;
    var here = routeHere(); pagesList.here = location.pathname;
    lpages.innerHTML = pagesList.map(function (p, i) {
      var icon = p.route === '/' ? ICON.home : p.pattern ? ICON.pattern : ICON.page;
      var row = '<div class="prow' + (p.route === here ? ' here' : '') + (p.pattern ? ' pat' : '') + '" role="listitem" data-i="' + i + '"' + (p.pattern ? ' title="Pages under this address are made from data, so they open from links."' : '') + '>' +
        '<svg class="li" viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + icon + '</svg>' +
        (pform && pform.i === i && pform.kind === 'rename' ? '<span class="pre">/</span>' + pageInput(p) : '<span class="nm">' + (p.pattern ? '<bdi translate="no">' + esc(p.route) + '</bdi>' : (p.route === '/' ? 'Home' : '<span translate="no" dir="auto">' + esc(pageName(p.route)) + '</span>') + '<bdi class="pa" translate="no">' + esc(p.route) + '</bdi>') + '</span>') +
        (p.linked ? '' : '<span class="flag" data-tip="No link reaches this page">' + svg('unlink', 13) + '</span>') +
        (p.implicit ? '' : '<button data-pact="menu" aria-label="Page options" data-tip="Options">' + svg('dots', 14) + '</button>') + '</div>';
      return row + (pform && pform.i === i && pform.kind === 'duplicate' ? '<div class="prow" role="listitem"><svg class="li" viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + ICON.page + '</svg><span class="pre">/</span>' + pageInput(p) + '</div>' : pform && pform.i === i && pform.kind !== 'rename' ? pageForm(p) : '');
    }).join('');
    hubFit();
    var f = lpages.querySelector('.pform input[type=text],.nmin'); if (f && !f.dataset.done) { f.dataset.done = '1'; f.focus(); f.select(); }
  }
  function pageName(route) { var w = route.replace(/\/+$/, '').split('/').pop(); try { w = decodeURIComponent(w); } catch (e) { } return nice(w.replace(/_/g, '-')) || route; }
  function pageStart(p) { return pform.kind === 'duplicate' ? (p.route.slice(1) || 'home') + '-copy' : p.route.slice(1); }
  function pageInput(p) { return '<input class="nmin" type="text" name="pageto" spellcheck="false" autocomplete="off" aria-label="' + (pform.kind === 'rename' ? 'Address' : 'Address of the copy') + '" value="' + esc(pform.value != null ? pform.value : pageStart(p)) + '">'; }
  function pageBlur() {
    var i = lpages.querySelector('.nmin[name=pageto]'); if (!pform || pform.busy || !i) return;
    var p = pagesList[pform.i], v = i.value.trim(); if (v && v !== pageStart(p)) pageSubmit(true); else { pform = null; drawPages(); }
  }
  function pageForm(p) {
    var k = pform.kind, val = k === 'home' ? 'home' : k === 'duplicate' ? (p.route.slice(1) || 'home') + '-copy' : p.route.slice(1);
    if (k === 'delete') return '<div class="pform"><label>Delete ' + esc(p.route) + ' and everything on it?' + (p.linked ? ' Links to it will lead nowhere.' : '') + '</label><div class="row"><button data-pact="cancel">Cancel</button><button class="bad" data-pact="ok">Delete</button></div></div>';
    var label = k === 'rename' ? 'Address' : k === 'duplicate' ? 'Address of the copy' : 'New address for the current home page';
    return '<div class="pform"><label for="pf-in">' + label + '</label><input id="pf-in" type="text" name="pageto" spellcheck="false" autocomplete="off" value="' + esc(pform.value != null ? pform.value : val) + '">' +
      (k === 'rename' && p.linked && p.route !== '/' ? '<label class="check"><input type="checkbox" name="relink" checked> Update links to this page</label>' : '') + '<div class="row"><button data-pact="cancel">Cancel</button><button class="go" data-pact="ok">' + (k === 'rename' ? 'Rename' : k === 'duplicate' ? 'Duplicate' : 'Make home') + '</button></div></div>';
  }
  // The panel eases from one tab's size to the next.
  function hubResize(before) {
    if (layers.hidden) return;
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) { layers._last = layers.getBoundingClientRect(); return; }
    clearTimeout(layers._rz); layers._rz = 0; layers.style.transition = 'none'; layers.style.width = ''; layers.style.height = '';
    var after = layers.getBoundingClientRect(); layers._last = after;
    if (Math.abs(after.width - before.width) < 1 && Math.abs(after.height - before.height) < 1) { layers.style.transition = ''; return; }
    layers.style.width = before.width + 'px'; layers.style.height = before.height + 'px';
    void layers.offsetWidth;
    layers.style.transition = 'width .2s ease, height .2s ease';
    layers.style.width = after.width + 'px'; layers.style.height = after.height + 'px';
    layers._rz = setTimeout(function () { layers._rz = 0; layers.style.transition = ''; layers.style.width = ''; layers.style.height = ''; }, 230);
  }
  // After a tab's content draws (often later than the switch), ease from the size it had.
  function hubFit() {
    if (!layers || layers.hidden) return;
    var b = layers._rz ? layers.getBoundingClientRect() : layers._last;
    if (b) hubResize(b); else layers._last = layers.getBoundingClientRect();
  }
  function hubUndo() {
    if (!layers) return;
    var u = layers.querySelector('[data-lact=undo]'), r = layers.querySelector('[data-lact=redo]');
    if (u) u.disabled = !(session('history') || []).length; if (r) r.disabled = !(session('redo') || []).length;
  }
  function pageMenu(i) {
    var p = pagesList && pagesList[i]; if (!p) return;
    var r = lpages.querySelector('.prow[data-i="' + i + '"]').getBoundingClientRect(), items = [];
    if (!p.pattern && !p.implicit) items.push(['rename', 'Change address', 'link'], ['duplicate', 'Duplicate', 'copy']);
    if (!p.pattern && !p.implicit && p.route !== '/' && pagesList.some(function (h) { return h.route === '/' && !h.implicit; })) items.push(['home', 'Make home page', 'home']);
    if (p.refs && p.refs.length) items.push(['source', 'Open source file', 'code']);
    if (!p.implicit && !p.pattern) items.push(['delete', 'Delete page', 'trash']);
    closePanel(); openMenu(false); openFmt(false);
    fmenu.innerHTML = items.map(function (it) { return (it[0] === 'delete' ? '<hr>' : '') + '<button class="it' + (it[0] === 'delete' ? ' danger' : '') + '" role="menuitem" data-act="pagemenu" data-v="' + it[0] + '" data-i="' + i + '"><span class="ico">' + svg(ICON[it[2]] ? it[2] : 'page', 14) + esc(it[1]) + '</span></button>'; }).join('');
    fmenu.hidden = false;
    var w = fmenu.offsetWidth, h = fmenu.offsetHeight, top = r.bottom + 2; if (top + h > innerHeight - 8) top = Math.max(8, r.top - h - 2);
    fmenu.style.left = Math.min(Math.max(8, r.right - w), innerWidth - w - 8) + 'px'; fmenu.style.top = top + 'px';
  }
  function pageAction(v, i) {
    fmenu.hidden = true; var p = pagesList && pagesList[i]; if (!p) return;
    if (v === 'go') goPage(p.route);
    else if (v === 'source') { var r0 = p.refs[0]; if (r0.component) openFile(r0.component, 1); else openFile(r0.file, r0.line); }
    else { pform = { i: i, kind: v }; drawPages(); }
  }
  function pagesClick(e) {
    var b = e.target.closest('[data-pact]'), act = b && b.getAttribute('data-pact'), row = e.target.closest('.prow');
    if (act !== 'menu' && !fmenu.hidden) fmenu.hidden = true;
    if (act === 'menu') { pageMenu(+row.dataset.i); return; }
    if (act === 'cancel') { pform = null; drawPages(); return; }
    if (act === 'ok') { pageSubmit(); return; }
    if (e.target.closest('.pform,.nmin')) return;
    if (row) { var p = pagesList[+row.dataset.i]; if (p && !p.pattern) goPage(p.route); }
  }
  function pageSubmit(blurred) {
    if (!pform || pform.busy) return;
    var p = pagesList[pform.i], k = pform.kind, inp = lpages.querySelector('[name=pageto]'), rl = lpages.querySelector('[name=relink]');
    var body = { op: k, route: p.route, refs: p.refs }, pf = pform; pf.busy = true;
    if (k === 'rename' || k === 'duplicate') { body.to = inp.value.trim().replace(/^\/+/, ''); body.links = k === 'rename' || !!(rl && rl.checked); }
    if (k === 'home') body.away = inp.value;
    if (inp) pform.value = inp.value;
    post('/__edit/pages', body).then(function (res) {
      if (res.status === 'noop') { pform = null; drawPages(); return; }
      if (res.status !== 'written') { pf.busy = false; toast(res.reason || 'Not changed.', true); if (blurred) { if (pform === pf) { pform = null; drawPages(); } return; } var bi = lpages.querySelector('.nmin'); if (bi) bi.focus(); return; }
      var back = k === 'rename' && p.route === routeHere() ? res.route : k === 'delete' && p.route === routeHere() ? '/' : k === 'home' && p.route === routeHere() ? '/' : null;
      remember({ kind: 'struct', id: res.undo, label: res.file, go: back ? { back: p.route, fwd: back } : null });
      session('notice', { text: k === 'rename' ? (res.links === 1 ? 'Address changed to ' + res.route + ', and 1 link updated.' : res.links ? 'Address changed to ' + res.route + ', and ' + res.links + ' links updated.' : 'Address changed to ' + res.route + '.') : k === 'duplicate' ? 'Copied to ' + res.route + '.' : k === 'home' ? p.route + ' is now the home page.' : 'Page deleted.' });
      pform = null;
      if (back) location.assign(back); else location.reload();
    }, function (e) { pf.busy = false; toast(serverError(e).replace('Not saved', 'Not changed'), true); });
  }
  function goPage(route) {
    if (route === routeHere()) return;
    if (active) commit();
    select(null);
    if (!document.querySelector('[x-route]') || !window.Alpine) { location.assign(route); return; }
    history.pushState(null, '', route); dispatchEvent(new PopStateEvent('popstate'));
    setTimeout(function () { drawPages(); queueLayers(true); }, 50);
  }
  layersOn = !!session('layers'); showLayers();

  // Input. Holding Option/Alt flips the mode for one click: use the page while editing, or edit once while previewing.
  function isAlt(e) { return e.key === 'Alt' || e.code === 'AltLeft' || e.code === 'AltRight' || e.keyCode === 18; }
  function flipped(e) { return e.altKey && !e.metaKey && !e.ctrlKey; }
  function editing(e) { return !barHidden && (mode !== flipped(e)); }
  function dirty() { return !!active && (shape(active.el) !== active.shape || texts(active.el).join('') !== active.before.join('')); }
  // The letter a shortcut means.
  function letterOf(e) { var k = String(e.key || ''); return !e.altKey && /^[a-z]$/i.test(k) ? k.toLowerCase() : /^Key[A-Z]$/.test(e.code || '') ? e.code.slice(3).toLowerCase() : k.toLowerCase(); }
  function typingIn(t) { return t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName)); }

  document.addEventListener('keydown', function (e) {
    if (coding && coding.el.contains(e.composedPath()[0])) {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); var c = coding.el; endCode(true); select(c); }
      else if (e.key === 'Enter' && !e.isComposing && e.keyCode !== 229) { e.preventDefault(); e.stopPropagation(); document.execCommand('insertText', false, '\n'); }
      else if (e.key === 'Tab' && !e.shiftKey) { e.preventDefault(); e.stopPropagation(); document.execCommand('insertText', false, '  '); }
      return;
    }
    if (!barHidden && !help.open && e.altKey && !e.metaKey && !e.ctrlKey && !e.shiftKey && e.code === 'KeyT' && (themeOpen() || !typingIn(e.composedPath()[0]))) { e.preventDefault(); e.stopPropagation(); altDown = 0; if (themeOpen()) hub(null); else openTheme(); return; }
    if (ldrag && e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); endLayerDrag(false); return; }
    if (!barHidden && !help.open && e.altKey && !e.metaKey && !e.ctrlKey && !e.shiftKey && e.code === 'KeyL' && !typingIn(e.composedPath()[0])) { e.preventDefault(); e.stopPropagation(); altDown = 0; if (!layers.hidden && hubTab() === 'layers') hub(null); else hub('layers'); return; }
    if (!barHidden && !help.open && e.altKey && !e.metaKey && !e.ctrlKey && !e.shiftKey && (e.code === 'KeyO' || e.code === 'KeyP') && !typingIn(e.composedPath()[0])) { var ht = e.code === 'KeyO' ? 'project' : 'pages'; e.preventDefault(); e.stopPropagation(); altDown = 0; if (!layers.hidden && hubTab() === ht) hub(null); else hub(ht); return; }
    if (help.open) return;
    if (e.key === 'Escape' && document.querySelector('[data-preview-edit-ui]:popover-open')) { e.preventDefault(); e.stopPropagation(); cpClose(); return; }
    if (e.key === 'Escape' && !fmenu.hidden && !(active && active.el.contains(e.target))) { e.preventDefault(); e.stopPropagation(); closeFmenu(); return; }
    if (themeOpen() && e.target === host && e.composedPath()[0].closest && e.composedPath()[0].closest('.ltheme')) { if (e.key === 'Escape' && !fontsFor && e.composedPath()[0].name !== 'fontname') { e.preventDefault(); hub(null); } return; }
    var inner = e.composedPath()[0];
    if (e.target === host && inner && inner.getAttribute && inner.getAttribute('data-lact') === 'tab' && hubKey(e, inner)) { e.preventDefault(); e.stopPropagation(); return; }
    if (e.target === host && inner && inner.closest && inner.closest('.layers') && layersKey(e)) { e.preventDefault(); e.stopPropagation(); return; }
    if (e.target === host && inner && inner.name === 'linkurl') {
      if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); e.stopPropagation(); applyLink(true); }
      else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); cancelLink(); }
      return;
    }
    if (e.target === host && inner && inner.name === 'pageto') {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); pform = null; drawPages(); }
      else if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); e.stopPropagation(); var ni = lpages.querySelector('.nmin[name=pageto]'); if (ni && !ni.value.trim()) { pform = null; drawPages(); } else pageSubmit(); }
      else e.stopPropagation();
      return;
    }
    if (e.target === host && inner && inner.name === 'addsrc') {
      if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); e.stopPropagation(); addFromUrl(); }
      else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); fillAdd(qValue()); }
      else e.stopPropagation();
      return;
    }
    if (e.target === host && inner && inner.name === 'insq') {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeIns(true); }
      else if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); e.stopPropagation(); var first = !(inserting && inserting.typing) && insEl.querySelector('.grid button'); if (first) setTimeout(function () { first.click(); }, 0); else if (inserting) inserting.enter = true; }
      return;
    }
    if (e.target === host && inner && /^(INPUT|SELECT|TEXTAREA)$/.test(inner.tagName)) {
      var zq = letterOf(e) === 'z' && !e.altKey && (MAC ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey);
      if (zq && inner.name === 'q' && !inner.value) { e.preventDefault(); e.stopPropagation(); step(!e.shiftKey); return; }
      if (e.key === 'Escape' && inner.name === 'cname') { e.preventDefault(); e.stopPropagation(); panelForm = null; showTab('element'); return; }
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); if (inner.name === 'q' && inner.value) { inner.value = ''; if (panelTab === 'add') fillAdd(''); else fillStyles(''); } else closePanel(true); }
      else if (e.key === 'Enter' && inner.tagName === 'INPUT' && !e.isComposing) {
        e.preventDefault(); e.stopPropagation();
        if (inner.name === 'q' && panelTab === 'styles') stylesEnter(inner);
        else if (inner.name === 'q') { var first = panel.querySelector('.list .it,.list .tile'); if (first && inner.value.trim()) first.click(); }
        else if (inner.name === 'cname') panelAct('make', inner);
        else if (inner.name === 'newname' || inner.name === 'newval') addAttr();
        else if (inner.closest && inner.closest('.panel')) commitPop();
      }
      else if (e.key === 'ArrowDown' && inner.name === 'q') { e.preventDefault(); panelMove(1); }
      else if (e.key === 'Backspace' && inner.name === 'q' && !inner.value && panelEl && panelTab === 'styles') { var have = classesOf(styleEl()); if (have.length) { e.preventDefault(); toggleClass(have[have.length - 1], true); } }
      return;
    }
    if (!panel.hidden && e.target === host) {
      var onTab = inner && inner.getAttribute && inner.getAttribute('role') === 'tab';
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closePanel(true); return; }
      if ((e.key === 'Delete' || e.key === 'Backspace') && inner && inner.classList && inner.classList.contains('tag')) { e.preventDefault(); e.stopPropagation(); toggleClass(inner.getAttribute('data-v'), true); return; }
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); e.stopPropagation(); panelMove(e.key === 'ArrowUp' ? -1 : 1); return; }
      if (onTab && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) { e.preventDefault(); e.stopPropagation(); tabMove((e.key === 'ArrowLeft' ? -1 : 1) * (host.getAttribute('dir') === 'rtl' ? -1 : 1)); return; }
    }
    if (drag && e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); press = null; endDrag(false); return; }
    if (isAlt(e)) { if (!e.repeat) altDown = Date.now(); return; }
    altDown = 0;
    if (e.altKey && !e.metaKey && !e.ctrlKey && !e.shiftKey && e.code === 'KeyH' && !typingIn(e.target)) { e.preventDefault(); setHidden(!barHidden); return; }
    var uz = letterOf(e) === 'z' && (e.altKey ? !e.metaKey && !e.ctrlKey : MAC ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey);
    if (active && active.el.contains(e.target)) {
      // Unsaved typing is undone first (the browser's own undo for the command key); then the saved history.
      var typed = dirty();
      if (uz && (e.altKey || !typed)) { e.preventDefault(); e.stopPropagation(); cancel(); if (!typed) step(!e.shiftKey); return; }
      // Command-Shift-Delete removes the element being typed in.
      if ((e.key === 'Backspace' || e.key === 'Delete') && e.shiftKey && !e.altKey && (MAC ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey)) { e.preventDefault(); e.stopPropagation(); var gone = active.el; cancel(); select(gone); structure('delete'); return; }
      var lk = letterOf(e).toUpperCase();
      var fk = (MAC ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey) && !e.altKey && !e.shiftKey && /^[BIKU]$/.test(lk) && !filled(active.el) ? lk : null;
      if (fk) { e.preventDefault(); e.stopPropagation(); openFmt(false); if (fk === 'K') linkForm(); else format({ B: 'strong', I: 'em', U: 'u' }[fk]); }
      else if (e.key === 'Escape' && !fmenu.hidden) { e.preventDefault(); e.stopPropagation(); openFmt(false); }
      else if (e.key === ' ' && !e.metaKey && !e.ctrlKey && !e.altKey && !e.isComposing && e.keyCode !== 229 && active.el.closest('button,summary')) { e.preventDefault(); e.stopPropagation(); document.execCommand('insertText', false, ' '); }
      else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); var was = active.el; commit(); select(was); }
      else if (e.key === 'Enter' && !e.isComposing && e.keyCode !== 229) {
        e.preventDefault(); e.stopPropagation();
        // A new line, as in a document. Text filled in from data, translations, markdown or a component copy has no lines, so Enter saves it.
        if (active.el.tagName === 'LI' && !e.shiftKey && lines(active.el) && splitItem()) return;
        if (!lines(active.el) || !document.execCommand('insertLineBreak')) commit();
      }
      else if (e.key === 'Tab' && proseItem(active.el) && lines(active.el)) { e.preventDefault(); e.stopPropagation(); listMove(e.shiftKey ? 'outdent' : 'indent'); }
      else if (e.key === 'Backspace' && !e.metaKey && !e.ctrlKey && !e.altKey && proseItem(active.el) && lines(active.el) && caretAt() && charAt(active.el, caretAt().startContainer, caretAt().startOffset) === 0) { e.preventDefault(); e.stopPropagation(); listBack(); }
      else if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && !e.shiftKey && !e.metaKey && !e.ctrlKey && !e.altKey && fmenu.hidden) { if (arrowHop(e.key === 'ArrowDown' ? 1 : -1)) { e.preventDefault(); e.stopPropagation(); } }
      else if (e.key === 'Tab') {
        e.preventDefault(); e.stopPropagation();
        var next = nextLeaf(active.el, e.shiftKey ? -1 : 1);
        commit();
        if (next) begin(next);
      }
      return;
    }
    if (barHidden) return;
    if (box && e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); endBox(false); return; }
    if (multi && mode && !typingIn(e.target) && !(e.target === host && (e.key === 'Enter' || e.key === ' ')) && groupKey(e)) { e.preventDefault(); e.stopPropagation(); return; }
    if (sel && mode && !typingIn(e.target) && !(e.target === host && (e.key === 'Enter' || e.key === ' ')) && shortcut(e)) { e.preventDefault(); e.stopPropagation(); return; }
    if (uz && !typingIn(e.target) && (e.altKey || mode)) { e.preventDefault(); e.stopPropagation(); step(!e.shiftKey); }
    else if (e.key === '?' && mode && !e.altKey && !e.metaKey && !e.ctrlKey && !typingIn(e.target)) { e.preventDefault(); openHelp(); }
    else if (sel && mode && e.target !== host && e.key.length === 1 && e.key !== ' ' && !e.altKey && !e.metaKey && !e.ctrlKey && !typingIn(e.target) && calculated(sel)) toast('This text is calculated by the page, not stored anywhere. Ask your AI to change how it\'s made.', true);
    else if (e.key === 'Escape' && !panel.hidden) closePanel(true);
    else if (e.key === 'Escape' && !menu.hidden) openMenu(false);
    else if (e.key === 'Escape' && themeOpen()) hub(null);
    else if (e.key === 'Escape' && multi) select(null);
    else if (e.key === 'Escape' && sel) { if (upOf(sel)) selectParent(); else select(null); }
    else if (e.key === 'Escape' && mode) setMode(false);
  }, true);
  // Keys for the selected element. Copy leaves selected page text to the browser.
  function shortcut(e) {
    var mod = MAC ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey, plain = !e.altKey && !e.metaKey && !e.ctrlKey, locked = !!lockedRoot(sel);
    var k = letterOf(e);
    if (e.key === 'Enter' && e.shiftKey && plain) { selectParent(); return true; }
    if (e.key === 'Enter' && !e.shiftKey && plain) { selectChild(); return true; }
    if (mod && e.shiftKey && !e.altKey && k === 'l') { toggleLock(); return true; }
    if (mod && !e.shiftKey && !e.altKey && /^[biku]$/.test(k) && isText(sel) && !labelled(sel) && !bound(sel) && !calculated(sel) && !cloudTarget(sel) && !filled(sel)) { if (k === 'k') linkForm(); else format({ b: 'strong', i: 'em', u: 'u' }[k]); return true; }
    if (locked && (e.key === 'Backspace' || e.key === 'Delete' || (mod && /^[dxv]$/.test(k)))) { toast('This is locked. Unlock it to change it.'); return true; }
    if ((e.key === 'Backspace' || e.key === 'Delete') && ((plain && !e.shiftKey) || (mod && e.shiftKey && !e.altKey))) { structure('delete'); return true; }
    if (!mod || e.altKey || e.shiftKey) return false;
    if (k === 'd') { structure('duplicate'); return true; }
    if (k === 'c') { if (String(getSelection() || '')) return false; structure('copy'); return true; }
    if (k === 'x') { structure('cut'); return true; }
    if (k === 'v' && session('clip')) { structure('paste'); return true; }
    return false;
  }
  document.addEventListener('keyup', function (e) {
    if (isAlt(e) && altDown && Date.now() - altDown < 600 && !e.ctrlKey && !e.metaKey && !e.shiftKey && !barHidden && !help.open && (mode || e.target === host || !typingIn(e.target))) { e.preventDefault(); setMode(!mode); }
    if (isAlt(e)) { altDown = 0; if (hover && !mode) setHover(null); if (!mode) dropGap(); }
  }, true);
  window.addEventListener('blur', function () { altDown = 0; setHover(null); press = null; if (drag) endDrag(false); if (box) endBox(false); });

  function mine(t) { return t === host || !!(t && t.closest && t.closest('[data-preview-edit-ui]')); }
  // On window, ahead of the page's listeners.
  window.addEventListener('mousedown', function (e) {
    altDown = 0;
    if (passing || mine(e.target)) return;
    if (!toastEl.hidden && toastEl.classList.contains('err')) hideToast();
    if (coding) { if (coding.el.contains(e.target)) return; endCode(true); }
    if (editPop && !editPop.contains(e.target)) closeEditPop();
    if (inserting) closeIns(false);
    hubAway();
    if (!fmenu.hidden) closeFmenu();
    if (!panel.hidden) closePanel();
    if (active && !active.el.contains(e.target)) commit();
    if (e.button !== 0 || !editing(e) || (active && active.el.contains(e.target))) return;
    if (info && info.usage === true) usageTick();
    e.preventDefault(); e.stopPropagation();
    if (root.activeElement) root.activeElement.blur();
    // Shift click, and box drags.
    if (e.shiftKey && !e.altKey && !e.metaKey && !e.ctrlKey) {
      var sh = pickAt(e.target); if (sh && isPage(sh)) sh = null;
      if (sh && listOf(sh) && !ownPick(e.target) && !lockedRoot(sh)) sh = listOf(sh);
      press = { x: e.clientX, y: e.clientY, el: null, box: true, run: function () { if (sh) toggleMember(sh); } };
      return;
    }
    if (multi) {
      var mem = memberOf(pickAt(e.target));
      if (mem) { press = { x: e.clientX, y: e.clientY, el: mem, group: true, run: function () { select(mem); } }; return; }
      select(null);
    }
    // A click selects; clicking the selected element again edits its text, or opens an image's settings.
    var el = pickAt(e.target); if (!el) { if (e.target === document.body || e.target === document.documentElement) press = { x: e.clientX, y: e.clientY, el: null, box: true, fresh: true, run: function () { select(isPage(sel) ? null : document.body); } }; else select(null); return; }
    if (MAC ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey) { var deep = el; select(deep, true); openPanel(deep, null, 'styles'); return; }
    // Plain text is typed in with one click; links, controls, icons, and media in it are picked on their own.
    var lst = !lockedRoot(el) && !ownPick(e.target) && listOf(el);
    var leaf = !lockedRoot(el) && leafAt(e.target), x = e.clientX, y = e.clientY, run;
    var txt = textAt(e.target, el);
    if (lst && leaf && leaf.tagName === 'LI' && !bound(leaf) && !calculated(leaf)) run = function () { begin(leaf, x, y); };
    else if (lst) run = function () { select(lst); };
    else if (txt) run = function () { begin(txt, x, y); };
    else if (leaf && (el === sel ? (!labelled(sel) || onWords(sel, x, y)) && (leaf === sel || leaf.contains(sel)) : (sel === leaf && (!labelled(sel) || onWords(el, x, y, true)) || (sel && labelled(leaf) === sel && (el !== leaf || onWords(leaf, x, y)))) && leaf.contains(el) && !el.closest('a'))) run = function () { begin(leaf, x, y); };
    else if (el === sel && e.detail > 1 && kindOf(el) === 'image' && !lockedRoot(el)) run = function () { openPanel(el, null, 'settings'); };
    else if (el === sel && codeBlock(el) === el) run = function () { beginCode(el); };
    else { var into = sel && sel !== el && sel.tagName === 'LABEL' && labelled(sel) && sel.contains(el), fld = into && labelled(sel); run = into && leaf && leaf !== fld && !fld.contains(leaf) && !bound(leaf) && !el.closest('a') && !ownPick(e.target) && onWords(el, x, y, true) ? function () { begin(leaf, x, y); } : function () { select(el, into); }; }
    // A press waits: a click does the above, dragging moves the element (the selection, when pressed inside it).
    var mover = lst || (sel && !isPage(sel) && sel.contains(el) && sel !== txt ? sel : txt || el);
    if (!lockedRoot(mover) && !active) { press = { x: x, y: y, run: run, el: mover }; return; }
    run();
  }, true);
  window.addEventListener('mouseup', function (e) {
    if (box) { e.preventDefault(); e.stopPropagation(); press = null; endBox(true); return; }
    if (drag) { e.preventDefault(); e.stopPropagation(); endDrag(true); press = null; return; }
    var p = press; press = null;
    if (p) p.run();
  }, true);
  window.addEventListener('click', function (e) {
    if (passing || mine(e.target)) return;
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
  // Hover shows only an outline; the label comes with selecting.
  var still = null, lastXY = [0, 0];
  addEventListener('keydown', function (e) { if (held != null && !e.metaKey && !e.ctrlKey && !e.altKey && (e.key.length === 1 || e.key === 'Enter')) { if (e.key.length === 1) held += e.key; e.preventDefault(); e.stopImmediatePropagation(); } }, true);
  document.addEventListener('keydown', function (e) { if (active && !e.metaKey && !e.ctrlKey) { still = lastXY.slice(); dropGap(); setHover(null); } }, true);
  document.addEventListener('mousemove', function (e) {
    if (ldrag) return;
    lastXY = [e.clientX, e.clientY];
    if (still) { if (Math.hypot(e.clientX - still[0], e.clientY - still[1]) < 6 && !press && !drag) return; still = null; }
    if (press && !(e.buttons & 1)) press = null;
    // A slip on an element that isn't selected yet needs more travel before it counts as a drag.
    if (box) { if (!(e.buttons & 1)) endBox(true); else moveBox(e.clientX, e.clientY); return; }
    if (press && press.box && Math.hypot(e.clientX - press.x, e.clientY - press.y) > 4) { if (press.fresh) select(null); startBox(press); press = null; moveBox(e.clientX, e.clientY); return; }
    if (press && !drag && !press.box && Math.hypot(e.clientX - press.x, e.clientY - press.y) > (press.el === sel || press.group ? 5 : 10)) startDrag(press.el, press.group);
    if (drag) { setHover(null); showDrop(dropAt(e.clientX, e.clientY)); return; }
    if (e.target !== host) { if (editing(e)) queueGap(e); else dropGap(); }
    else if (!plusBtn.contains(e.composedPath()[0])) dropGap();
    setHover(editing(e) && !mine(e.target) && !(active && active.el.contains(e.target)) ? hoverAt(e.target) : null);
  }, true);
  document.documentElement.addEventListener('mouseleave', function () { setHover(null); dropGap(); });
  document.addEventListener('contextmenu', function (e) {
    if (mine(e.target) || !editing(e) || (active && active.el.contains(e.target))) return;
    var pk = pickAt(e.target), el = (pk && !ownPick(e.target) && !lockedRoot(pk) && listOf(pk) || pk) || (e.target === document.body || e.target === document.documentElement ? document.body : null); if (!el) return;
    e.preventDefault(); e.stopPropagation();
    if (active) commit();
    if (inserting) closeIns(false);
    if (!panel.hidden) closePanel();
    if (multi && memberOf(pk || el)) { openGroupPanel({ x: e.clientX, y: e.clientY, fixed: true }, lastTab()); return; }
    if (sel && sel !== el && sel.tagName === 'LABEL' && labelled(sel) && sel.contains(el)) select(el, true);
    openPanel(el, { x: e.clientX, y: e.clientY }, lastTab());
  }, true);
  // Dropping an image file on an image in edit mode opens its box with the file chosen.
  document.addEventListener('dragover', function (e) {
    if (!mode || barHidden || e.target === host || !e.dataTransfer || e.dataTransfer.types.indexOf('Files') < 0) return;
    var p = pickAt(e.target); if (p && /^(IMG|VIDEO|AUDIO)$/.test(p.tagName)) { e.preventDefault(); setTarget(p); }
  }, true);
  document.addEventListener('drop', function (e) {
    if (!mode || barHidden || e.target === host || !e.dataTransfer || !e.dataTransfer.files.length) return;
    var p = pickAt(e.target); if (!p || !/^(IMG|VIDEO|AUDIO)$/.test(p.tagName)) return;
    e.preventDefault(); e.stopPropagation();
    openPanel(p, null, 'settings'); chooseFile(e.dataTransfer.files[0]);
  }, true);
  var reflowing = 0;
  function reflow() {
    if (reflowing) return;
    reflowing = requestAnimationFrame(function () { reflowing = 0; placeChip(); placePanel(); showGap(null); });
  }
  window.addEventListener('scroll', reflow, true);
  window.addEventListener('resize', reflow);
  document.addEventListener('focusout', function (e) { if (active && e.target === active.el && !linking && !inserting) commit(); }, true);
  // Pasting into text keeps only the words.
  // Typing over all of a link's or a data field's words: the browser would replace the element (losing its href or
  // binding), so only its text changes.
  document.addEventListener('beforeinput', function (e) {
    if (active && e.inputType === 'insertText' && /^\S{0,4} $/.test(e.data || '') && startList(e.data.slice(0, -1))) { e.preventDefault(); return; }
    if (!active || (e.inputType !== 'insertText' && e.inputType !== 'insertReplacementText')) return;
    var data = e.data != null ? e.data : e.dataTransfer && e.dataTransfer.getData('text/plain'), s = getSelection();
    if (data == null || !s.rangeCount) return;
    var r = s.getRangeAt(0), txt = r.toString(); if (r.collapsed || !txt) return;
    var c = r.commonAncestorContainer; if (c.nodeType === 3) c = c.parentElement;
    if (!c || !active.el.contains(c)) return;
    while (c !== active.el && c.parentElement !== active.el && c.parentElement.textContent === txt) c = c.parentElement;
    if (c === active.el || c.textContent !== txt || !(c.attributes.length || c.querySelector('[href],[x-text]'))) return;
    var leaf = c; while (leaf.children.length === 1 && leaf.childNodes.length === 1) leaf = leaf.firstElementChild;
    if (leaf.children.length) return;
    e.preventDefault();
    leaf.textContent = data.replace(/\r?\n/g, ' ');
    var at = document.createRange(); at.setStart(leaf.firstChild || leaf, leaf.firstChild ? leaf.firstChild.length : 0); at.collapse(true); s.removeAllRanges(); s.addRange(at);
  }, true);
  document.addEventListener('paste', function (e) {
    if (!active || !active.el.contains(e.target)) return;
    e.preventDefault();
    var t = (e.clipboardData && e.clipboardData.getData('text/plain')) || '';
    document.execCommand('insertText', false, t.replace(/\s*\n\s*/g, ' '));
  }, true);
})();
