/*
 * TV 粘贴助手 v2 - content script
 * 面向 Android TV / 小米盒子 + 鼠标操作：
 *  1. 选中任意文字 → 自动浮出菜单（复制 / 剪切 / 删除 / 粘贴）
 *  2. 右侧常驻悬浮按钮 → 点出面板（粘贴 / 全选 / 复制选中 / 剪切 / 删除）
 *  3. 鼠标中键点击 → 切换面板（如果事件能到达页面）
 *  4. 遥控器菜单键(keyCode 82) → 切换面板（尽力而为）
 *
 * 粘贴：优先读系统剪贴板后插入当前输入框（扩展有 clipboardRead 权限）。
 * 复制：优先 navigator.clipboard，失败用 execCommand('copy')（真实点击属于用户手势，可行）。
 */
(function () {
  'use strict';
  if (window.top !== window) return;
  if (document.getElementById('__tvpaste_root')) return;

  var lastEditable = null;
  var lastSelectionText = '';
  var menuEl = null;
  var menuTimer = null;
  var suppressSelectionMenu = false;

  /* ================= 页面显示设置（缩放/亮度/对比度/夜间模式） ================= */
  var SETTINGS_KEY = '__tvpaste_settings';
  var settings = { zoom: 1, brightness: 1, contrast: 1, night: false };
  var fxEl = null;
  var uiRefs = null;

  function loadSettings(cb) {
    try {
      chrome.storage.local.get([SETTINGS_KEY], function (r) {
        try {
          var s = r && r[SETTINGS_KEY];
          if (s) {
            if (typeof s.zoom === 'number') settings.zoom = Math.min(6, Math.max(0.3, s.zoom));
            if (typeof s.brightness === 'number') settings.brightness = Math.min(1.3, Math.max(0.1, s.brightness));
            if (typeof s.contrast === 'number') settings.contrast = Math.min(1.6, Math.max(0.6, s.contrast));
            if (typeof s.night === 'boolean') settings.night = s.night;
          }
        } catch (e) {}
        cb && cb();
      });
    } catch (e) { cb && cb(); }
  }

  function saveSettings() {
    try {
      var o = {};
      o[SETTINGS_KEY] = { zoom: settings.zoom, brightness: settings.brightness, contrast: settings.contrast, night: settings.night };
      chrome.storage.local.set(o);
    } catch (e) {}
  }

  function ensureFx() {
    if (fxEl && document.documentElement.contains(fxEl)) return fxEl;
    fxEl = document.createElement('div');
    fxEl.id = '__tvpaste_fx';
    fxEl.style.cssText = 'position:fixed;left:0;top:0;right:0;bottom:0;z-index:2147483600;pointer-events:none;';
    document.documentElement.appendChild(fxEl);
    return fxEl;
  }

  var baseZoom = null;
  var zoomMode = null;
  function ensureBaseZoom() {
    if (baseZoom == null && document.body) {
      var z = parseFloat(getComputedStyle(document.body).zoom);
      baseZoom = (isFinite(z) && z > 0) ? z : 1;
    }
  }
  function detectZoomMode() {
    if (zoomMode) return zoomMode;
    try {
      var hz = parseFloat(getComputedStyle(document.documentElement).zoom);
      // 页面自身在 html 上设了 zoom（如雪球桌面模式 html zoom:2）时，
      // CSS zoom 会被页面布局吃掉，必须改用 transform 视觉缩放
      zoomMode = (isFinite(hz) && hz !== 1) ? 'transform' : 'css';
    } catch (e) { zoomMode = 'css'; }
    return zoomMode;
  }
  function applyZoom() {
    // 只缩放 body，扩展 UI 挂在 html 下不受影响
    if (!document.body) return;
    if (detectZoomMode() === 'transform') {
      document.body.style.transformOrigin = '0 0';
      document.body.style.transform = (settings.zoom === 1) ? '' : 'scale(' + settings.zoom + ')';
      document.body.style.zoom = '';
    } else {
      ensureBaseZoom();
      document.body.style.zoom = baseZoom * settings.zoom;
      document.body.style.transform = '';
    }
  }

  function applyFilter() {
    var el = ensureFx();
    var f = 'brightness(' + settings.brightness.toFixed(2) + ') contrast(' + settings.contrast.toFixed(2) + ')';
    el.style.backdropFilter = f;
    el.style.webkitBackdropFilter = f;
  }

  function applyNight() {
    var html = document.documentElement;
    var rootEl = document.getElementById('__tvpaste_root');
    var st = document.getElementById('__tvpaste_nightcss');
    if (settings.night) {
      html.style.filter = 'invert(1) hue-rotate(180deg)';
      // 扩展 UI 自身反向抵消，保持原色
      if (rootEl) rootEl.style.filter = 'invert(1) hue-rotate(180deg)';
      if (!st) {
        st = document.createElement('style');
        st.id = '__tvpaste_nightcss';
        st.textContent = 'img,video,canvas,picture{filter:invert(1) hue-rotate(180deg)!important}';
        document.documentElement.appendChild(st);
      }
    } else {
      html.style.filter = '';
      if (rootEl) rootEl.style.filter = '';
      if (st) st.remove();
    }
  }

  function applyAllDisplay() {
    if (!document.body) return;
    applyZoom();
    applyFilter();
    applyNight();
  }

  // 其他页面改了设置，本页实时同步
  try {
    chrome.storage.onChanged.addListener(function (changes, area) {
      if (area !== 'local' || !changes[SETTINGS_KEY] || !changes[SETTINGS_KEY].newValue) return;
      var s = changes[SETTINGS_KEY].newValue;
      if (typeof s.zoom === 'number') settings.zoom = s.zoom;
      if (typeof s.brightness === 'number') settings.brightness = s.brightness;
      if (typeof s.contrast === 'number') settings.contrast = s.contrast;
      if (typeof s.night === 'boolean') settings.night = s.night;
      applyAllDisplay();
      if (uiRefs && uiRefs.refresh) uiRefs.refresh();
    });
  } catch (e) {}


  /* ================= 按域名禁用 / 恢复 ================= */
  var DISABLED_KEY = '__tvpaste_disabled';
  var pageHost = location.hostname || '';

  function getDisabledList(cb) {
    try {
      chrome.storage.local.get([DISABLED_KEY], function (r) {
        cb((r && r[DISABLED_KEY]) || {});
      });
    } catch (e) { cb({}); }
  }
  function setPageDisabled(disabled) {
    try {
      chrome.storage.local.get([DISABLED_KEY], function (r) {
        var list = (r && r[DISABLED_KEY]) || {};
        if (disabled) list[pageHost] = true; else delete list[pageHost];
        var o = {}; o[DISABLED_KEY] = list;
        chrome.storage.local.set(o);
      });
    } catch (e) {}
  }

  function clearAllDisplayEffects() {
    try {
      if (document.body) {
        document.body.style.zoom = '';
        document.body.style.transform = '';
        document.body.style.transformOrigin = '';
      }
      document.documentElement.style.filter = '';
      var st = document.getElementById('__tvpaste_nightcss');
      if (st) st.remove();
      var fx = document.getElementById('__tvpaste_fx');
      if (fx) fx.remove();
    } catch (e) {}
  }

  // 禁用页面右上角的“恢复”小圆点
  function buildRestoreDot() {
    var dot = document.getElementById('__tvpaste_restoredot');
    if (dot) return;
    dot = document.createElement('div');
    dot.id = '__tvpaste_restoredot';
    dot.title = 'TV 粘贴助手已在本页禁用，点击恢复';
    dot.addEventListener('mousedown', function (e) { e.preventDefault(); e.stopPropagation(); });
    dot.addEventListener('click', function (e) {
      e.stopPropagation();
      setPageDisabled(false);
      try { location.reload(); } catch (e2) {}
    });
    document.documentElement.appendChild(dot);
  }

  /* ================= 翻页 / 锁定滚动 ================= */
  var lockAction = null;      // 'up' | 'down' | null
  var lockToggleOn = false;   // “锁定翻页”开关
  var lastMidClick = 0;

  function getScrollTarget() {
    var doc = document.scrollingElement || document.documentElement;
    if (doc && doc.scrollHeight > doc.clientHeight + 2) return doc;
    var best = null, bestH = 0;
    var els = document.querySelectorAll('div,main,section,article,ul,ol');
    for (var i = 0; i < els.length; i++) {
      var e = els[i];
      if (e.scrollHeight > e.clientHeight + 50) {
        var st = getComputedStyle(e);
        if ((st.overflowY === 'auto' || st.overflowY === 'scroll') && e.clientHeight > bestH) {
          bestH = e.clientHeight; best = e;
        }
      }
    }
    return best || doc;
  }
  function scrollPage(dy) {
    var el = getScrollTarget();
    if (!el) return;
    var doc = document.scrollingElement || document.documentElement;
    if (el === doc || el === document.documentElement || el === document.body) window.scrollBy(0, dy);
    else el.scrollTop += dy;
  }
  function scrollToEdge(topEdge) {
    var el = getScrollTarget();
    if (!el) return;
    var doc = document.scrollingElement || document.documentElement;
    if (el === doc || el === document.documentElement || el === document.body) {
      window.scrollTo(0, topEdge ? 0 : el.scrollHeight);
    } else {
      el.scrollTop = topEdge ? 0 : el.scrollHeight;
    }
  }
  function pageUpBy() { scrollPage(-window.innerHeight * 0.8); }
  function pageDownBy() { scrollPage(window.innerHeight * 0.8); }

  function setLockHint() {
    var hint = document.getElementById('__tvpaste_lockhint');
    if (!hint) {
      hint = document.createElement('div');
      hint.id = '__tvpaste_lockhint';
      document.documentElement.appendChild(hint);
    }
    if (lockAction) {
      hint.textContent = (lockAction === 'up' ? '\u{1F512} 上翻锁定' : '\u{1F512} 下翻锁定') + '：左键点击翻页，双击中键解除';
      hint.classList.add('__tvpaste_show');
    } else {
      hint.classList.remove('__tvpaste_show');
    }
  }
  function doLock(action) {
    lockAction = action;
    setLockHint();
    toast(action === 'up' ? '已锁定上翻：左键点任意处翻页，双击中键解除' : '已锁定下翻：左键点任意处翻页，双击中键解除', true);
  }
  function clearLock(silent) {
    if (!lockAction) return;
    lockAction = null;
    setLockHint();
    if (!silent) toast('已解除翻页锁定', true);
  }
  // 锁定后：左键点击任意位置 = 翻页（拦截页面原点击）
  document.addEventListener('mousedown', function (e) {
    if (!lockAction || e.button !== 0) return;
    var rootEl = document.getElementById('__tvpaste_root');
    if (rootEl && rootEl.contains(e.target)) return;
    e.preventDefault(); e.stopPropagation();
    if (lockAction === 'up') pageUpBy(); else pageDownBy();
  }, true);
  document.addEventListener('click', function (e) {
    if (!lockAction || e.button !== 0) return;
    var rootEl = document.getElementById('__tvpaste_root');
    if (rootEl && rootEl.contains(e.target)) return;
    e.preventDefault(); e.stopPropagation();
  }, true);

  /* ================= 工具 ================= */

  function isEditable(el) {
    if (!el || el.nodeType !== 1) return false;
    var tag = (el.tagName || '').toUpperCase();
    if (tag === 'TEXTAREA') return !el.disabled && !el.readOnly;
    if (tag === 'INPUT') {
      var type = (el.type || 'text').toLowerCase();
      if (['hidden','button','submit','reset','checkbox','radio','file','image','color','range'].indexOf(type) >= 0) return false;
      return !el.disabled && !el.readOnly;
    }
    return !!el.isContentEditable;
  }

  function toast(msg, ok) {
    var t = document.getElementById('__tvpaste_toast');
    if (!t) {
      t = document.createElement('div');
      t.id = '__tvpaste_toast';
      document.documentElement.appendChild(t);
    }
    t.textContent = msg;
    t.style.background = ok === false ? 'rgba(190,40,40,.95)' : 'rgba(18,18,20,.94)';
    t.classList.add('__tvpaste_show');
    clearTimeout(t.__timer);
    t.__timer = setTimeout(function () { t.classList.remove('__tvpaste_show'); }, 2400);
  }

  document.addEventListener('focusin', function (e) {
    if (isEditable(e.target)) lastEditable = e.target;
  }, true);
  document.addEventListener('mousedown', function (e) {
    if (isEditable(e.target)) lastEditable = e.target;
  }, true);

  /* ================= 剪贴板读写 ================= */

  async function readClipboardText() {
    // 1) Clipboard API（安全上下文 / 扩展上下文）
    try {
      if (navigator.clipboard && navigator.clipboard.readText) {
        var v = await navigator.clipboard.readText();
        if (typeof v === 'string') return v;
      }
    } catch (e) { /* 继续 */ }

    // 2) 隐藏 textarea + execCommand('paste')（扩展拥有 clipboardRead 权限）
    try {
      var ta = document.createElement('textarea');
      ta.value = '';
      ta.setAttribute('aria-hidden', 'true');
      ta.style.cssText = 'position:fixed;left:-9999px;top:0;width:10px;height:10px;opacity:0;z-index:-1;';
      (document.body || document.documentElement).appendChild(ta);
      ta.focus();
      var ok = false;
      try { ok = document.execCommand('paste'); } catch (e2) {}
      var val = ta.value;
      ta.parentNode && ta.parentNode.removeChild(ta);
      if (ok) return val;
    } catch (e3) {}

    return null;
  }

  async function writeClipboardText(text) {
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(text);
        return true;
      }
    } catch (e) {}
    try {
      var ta = document.createElement('textarea');
      ta.value = text;
      ta.style.cssText = 'position:fixed;left:-9999px;top:0;';
      (document.body || document.documentElement).appendChild(ta);
      ta.focus();
      ta.select();
      var ok = document.execCommand('copy');
      ta.parentNode && ta.parentNode.removeChild(ta);
      return ok;
    } catch (e2) { return false; }
  }

  /* ================= 值写入（兼容 React/Vue） ================= */

  function setNativeValue(el, value) {
    var tag = (el.tagName || '').toUpperCase();
    var proto = tag === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    var desc = Object.getOwnPropertyDescriptor(proto, 'value');
    if (desc && desc.set) desc.set.call(el, value); else el.value = value;
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  }

  function insertText(el, text) {
    if (!el || !text) return false;
    try { el.focus({ preventScroll: true }); } catch (e) { try { el.focus(); } catch (e2) {} }
    var tag = (el.tagName || '').toUpperCase();

    if (tag === 'INPUT' || tag === 'TEXTAREA') {
      var start = el.selectionStart == null ? el.value.length : el.selectionStart;
      var end = el.selectionEnd == null ? el.value.length : el.selectionEnd;
      var next = el.value.slice(0, start) + text + el.value.slice(end);
      setNativeValue(el, next);
      try { el.setSelectionRange(start + text.length, start + text.length); } catch (e3) {}
      return true;
    }

    if (el.isContentEditable) {
      var sel = window.getSelection();
      if (sel && sel.rangeCount) {
        var r = sel.getRangeAt(0);
        if (el.contains(r.commonAncestorContainer)) {
          r.deleteContents();
          var node = document.createTextNode(text);
          r.insertNode(node);
          r.setStartAfter(node);
          r.collapse(true);
          sel.removeAllRanges();
          sel.addRange(r);
          el.dispatchEvent(new InputEvent('input', { bubbles: true, data: text, inputType: 'insertText' }));
          return true;
        }
      }
      el.focus();
      var r2 = document.createRange();
      r2.selectNodeContents(el);
      r2.collapse(false);
      sel.removeAllRanges();
      sel.addRange(r2);
      document.execCommand('insertText', false, text);
      return true;
    }
    return false;
  }

  function findTarget() {
    var el = document.activeElement;
    if (isEditable(el)) return el;
    if (lastEditable && document.contains(lastEditable)) return lastEditable;
    return null;
  }

  /* ================= 选区操作 ================= */

  function getSelectionText() {
    var el = document.activeElement;
    if (!isEditable(el)) el = lastEditable;
    if (isEditable(el) && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA') &&
        el.selectionStart != null && el.selectionEnd != null && el.selectionStart !== el.selectionEnd) {
      var s = el.value.slice(el.selectionStart, el.selectionEnd);
      if (s) return s;
    }
    var sel = window.getSelection();
    return sel ? String(sel) : '';
  }

  function deleteSelection() {
    var el = document.activeElement;
    if (el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA') && el.selectionStart != null && el.selectionStart !== el.selectionEnd) {
      var s = el.selectionStart, e = el.selectionEnd;
      setNativeValue(el, el.value.slice(0, s) + el.value.slice(e));
      try { el.setSelectionRange(s, s); } catch (e2) {}
      return true;
    }
    var sel = window.getSelection();
    if (sel && !sel.isCollapsed) {
      try {
        if (sel.deleteFromDocument) sel.deleteFromDocument();
        else document.execCommand('delete');
      } catch (e3) { try { document.execCommand('delete'); } catch (e4) { return false; } }
      return true;
    }
    return false;
  }

  function selectAll() {
    var el = document.activeElement;
    if (el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA')) { el.select(); return true; }
    if (el && el.isContentEditable) {
      var r = document.createRange();
      r.selectNodeContents(el);
      var sel = window.getSelection();
      sel.removeAllRanges();
      sel.addRange(r);
      return true;
    }
    // 页面内全选
    var sel2 = window.getSelection();
    if (sel2 && document.body) {
      var r2 = document.createRange();
      r2.selectNodeContents(document.body);
      sel2.removeAllRanges();
      sel2.addRange(r2);
      return true;
    }
    return false;
  }

  /* ================= 动作 ================= */

  async function doCopy() {
    var text = getSelectionText();
    if (!text) { toast('没有选中文字', false); return; }
    var ok = await writeClipboardText(text);
    toast(ok ? '已复制 ' + text.length + ' 字' : '复制失败', ok);
    if (ok) hideSelMenu();
  }

  async function doCut() {
    var el = document.activeElement;
    var isInput = el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA');
    var text = getSelectionText();
    if (!text) { toast('没有选中文字', false); return; }
    // 保存选区
    var sel = window.getSelection();
    var range = (sel && sel.rangeCount) ? sel.getRangeAt(0).cloneRange() : null;
    var iStart = isInput ? el.selectionStart : null;
    var iEnd = isInput ? el.selectionEnd : null;
    var ok = await writeClipboardText(text);
    if (!ok) { toast('剪切失败：无法写入剪贴板', false); return; }
    // 恢复选区后删除
    if (isInput) {
      el.focus();
      try { el.setSelectionRange(iStart, iEnd); } catch (e) {}
    } else if (range && sel) {
      try { sel.removeAllRanges(); sel.addRange(range); } catch (e2) {}
    }
    var del = deleteSelection();
    toast(del ? '已剪切 ' + text.length + ' 字' : '已复制，但删除失败', del);
    hideSelMenu();
  }

  function doDelete() {
    var ok = deleteSelection();
    toast(ok ? '已删除选中内容' : '没有可删除的选中内容', ok);
    if (ok) hideSelMenu();
  }

  async function doPaste() {
    var target = findTarget();
    if (!target) {
      toast('请先用鼠标点一下网页里的输入框，再点粘贴', false);
      return;
    }
    var text = await readClipboardText();
    if (text === null) {
      toast('读取剪贴板失败。可改用「电视机顶盒输入桥」或复制后重试', false);
      return;
    }
    if (text === '') { toast('剪贴板是空的', false); return; }
    if (insertText(target, text)) toast('已粘贴 ' + text.length + ' 字', true);
    else toast('这个输入框不支持自动输入', false);
    hideSelMenu();
  }

  /* ================= 选中文字浮动菜单 ================= */

  function rectOfSelection() {
    var el = document.activeElement;
    if (isEditable(el) && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA') && el.selectionStart !== el.selectionEnd) {
      var r = el.getBoundingClientRect();
      return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height };
    }
    var sel = window.getSelection();
    if (!sel || sel.rangeCount === 0) return null;
    var range = sel.getRangeAt(0);
    var rects = range.getClientRects();
    var extra = range.getBoundingClientRect();
    if (rects && rects.length) {
      var x1 = rects[0], x2 = rects[rects.length - 1];
      return {
        left: Math.min(x1.left, extra.left), top: Math.min(x1.top, extra.top),
        right: Math.max(x2.right, extra.right), bottom: Math.max(x2.bottom, extra.bottom),
        width: 0, height: 0
      };
    }
    if (extra && (extra.width || extra.height)) return extra;
    return null;
  }

  function hideSelMenu() {
    if (menuEl) { menuEl.remove(); menuEl = null; }
  }

  function makeBtn(label, title, cls) {
    var b = document.createElement('div');
    b.className = '__tvpaste_mbtn' + (cls ? ' ' + cls : '');
    b.textContent = label;
    b.title = title || label;
    b.addEventListener('mousedown', function (e) { e.preventDefault(); e.stopPropagation(); });
    return b;
  }

  function showSelMenu() {
    var text = getSelectionText();
    if (!text || suppressSelectionMenu) { hideSelMenu(); return; }
    var rect = rectOfSelection();
    if (!rect) { hideSelMenu(); return; }
    hideSelMenu();

    var m = document.createElement('div');
    m.id = '__tvpaste_selmenu';

    var bCopy = makeBtn('📋', '复制');
    var bCut = makeBtn('✂️', '剪切');
    var bPaste = makeBtn('📥', '粘贴');
    bCopy.addEventListener('click', function (e) { e.stopPropagation(); doCopy(); });
    bCut.addEventListener('click', function (e) { e.stopPropagation(); doCut(); });
    bPaste.addEventListener('click', function (e) { e.stopPropagation(); doPaste(); });

    m.appendChild(bCopy);
    m.appendChild(bCut);
    m.appendChild(bPaste);
    document.documentElement.appendChild(m);
    menuEl = m;

    // 定位：优先在选区上方，放不下则下方
    var mw = m.offsetWidth, mh = m.offsetHeight;
    var vw = window.innerWidth, vh = window.innerHeight;
    var left = Math.max(8, Math.min(vw - mw - 8, (rect.left + rect.right) / 2 - mw / 2));
    var top = rect.top - mh - 10;
    if (top < 8) top = Math.min(vh - mh - 8, rect.bottom + 10);
    m.style.left = left + 'px';
    m.style.top = Math.max(8, top) + 'px';
  }

  function scheduleSelMenu() {
    clearTimeout(menuTimer);
    menuTimer = setTimeout(function () {
      if (suppressSelectionMenu) return;
      showSelMenu();
    }, 160);
  }

  document.addEventListener('selectionchange', function () {
    if (suppressSelectionMenu) return;
    var t = getSelectionText();
    if (!t) { hideSelMenu(); return; }
    scheduleSelMenu();
  }, true);
  // 输入框内选中文字时浏览器会触发 select 事件（不触发 selectionchange）
  document.addEventListener('select', function () {
    if (suppressSelectionMenu) return;
    if (getSelectionText()) scheduleSelMenu();
  }, true);
  document.addEventListener('mouseup', function () {
    if (suppressSelectionMenu) return;
    setTimeout(function () { if (getSelectionText()) showSelMenu(); }, 30);
  }, true);
  // 点击别处收起菜单
  document.addEventListener('mousedown', function (e) {
    if (menuEl && !menuEl.contains(e.target)) hideSelMenu();
  }, true);

  /* ================= 悬浮按钮面板 ================= */

  function buildFloating() {
    var root = document.createElement('div');
    root.id = '__tvpaste_root';

    var panel = document.createElement('div');
    panel.id = '__tvpaste_panel';
    panel.className = '__tvpaste_hidden';

    function hidePanel() { panel.classList.add('__tvpaste_hidden'); }

    var bPaste = makeBtn('📥', '粘贴到当前输入框', '__tvpaste_panelbtn');
    bPaste.textContent = '📥 粘贴';
    var bAll = makeBtn('🔤', '全选', '__tvpaste_panelbtn');
    bAll.textContent = '🔤 全选';
    var bCopy = makeBtn('📋', '复制选中', '__tvpaste_panelbtn');
    bCopy.textContent = '📋 复制';
    var bCut = makeBtn('✂️', '剪切选中', '__tvpaste_panelbtn');
    bCut.textContent = '✂️ 剪切';
    var bHome = makeBtn('⏫', '回到页首', '__tvpaste_panelbtn'); bHome.textContent = '⏫ 页首';
    var bEnd = makeBtn('⏬', '回到页尾', '__tvpaste_panelbtn'); bEnd.textContent = '⏬ 页尾';
    var bPageUp = makeBtn('⬆', '向上翻页（80% 屏高）', '__tvpaste_panelbtn'); bPageUp.textContent = '⬆ 上翻';
    var bPageDown = makeBtn('⬇', '向下翻页（80% 屏高）', '__tvpaste_panelbtn'); bPageDown.textContent = '⬇ 下翻';
    var lockBtn = makeBtn('🔓', '锁定翻页：开启后点「上翻/下翻」锁定，左键点击即翻页，双击中键解除', '__tvpaste_panelbtn');
    lockBtn.textContent = '🔓 锁定翻页';
    var bClose = makeBtn('✕', '收起菜单', '__tvpaste_panelclose');

    bPaste.addEventListener('click', function (e) { e.stopPropagation(); hidePanel(); doPaste(); });
    bAll.addEventListener('click', function (e) { e.stopPropagation(); selectAll(); toast('已全选', true); });
    bCopy.addEventListener('click', function (e) { e.stopPropagation(); hidePanel(); doCopy(); });
    bCut.addEventListener('click', function (e) { e.stopPropagation(); hidePanel(); doCut(); });
    bHome.addEventListener('click', function (e) { e.stopPropagation(); scrollToEdge(true); toast('已到页首', true); });
    bEnd.addEventListener('click', function (e) { e.stopPropagation(); scrollToEdge(false); toast('已到页尾', true); });
    bPageUp.addEventListener('click', function (e) {
      e.stopPropagation();
      if (lockToggleOn) { hidePanel(); doLock('up'); } else { pageUpBy(); toast('上翻 80%', true); }
    });
    bPageDown.addEventListener('click', function (e) {
      e.stopPropagation();
      if (lockToggleOn) { hidePanel(); doLock('down'); } else { pageDownBy(); toast('下翻 80%', true); }
    });
    lockBtn.addEventListener('click', function (e) {
      e.stopPropagation();
      lockToggleOn = !lockToggleOn;
      lockBtn.classList.toggle('__tvpaste_on', lockToggleOn);
      lockBtn.textContent = (lockToggleOn ? '🔒' : '🔓') + ' 锁定翻页';
      toast(lockToggleOn ? '锁定已开启：再点「上翻 / 下翻」开始锁定' : '锁定已关闭', true);
    });
    bClose.addEventListener('click', function (e) { e.stopPropagation(); hidePanel(); });

    var grid = document.createElement('div');
    grid.className = '__tvpaste_grid';
    grid.appendChild(bPaste); grid.appendChild(bAll);
    grid.appendChild(bCopy); grid.appendChild(bCut);
    grid.appendChild(bHome); grid.appendChild(bEnd);
    grid.appendChild(bPageUp); grid.appendChild(bPageDown);

    panel.appendChild(bClose);
    panel.appendChild(grid);
    panel.appendChild(lockBtn);

    var disableBtn = makeBtn('🚫', '在当前页面禁用扩展', '__tvpaste_panelbtn');
    disableBtn.textContent = '🚫 本页禁用';
    disableBtn.addEventListener('click', function (e) {
      e.stopPropagation();
      hidePanel();
      clearLock(true);
      setPageDisabled(true);
      clearAllDisplayEffects();
      var rootEl = document.getElementById('__tvpaste_root');
      if (rootEl) rootEl.remove();
      var menuEl2 = document.getElementById('__tvpaste_selmenu');
      if (menuEl2) menuEl2.remove();
      buildRestoreDot();
      toast('本页已禁用，点右上角小圆点可恢复', true);
    });
    panel.appendChild(disableBtn);

    // ===== 显示设置区：缩放 / 亮度 / 对比度 / 夜间模式 =====
    var sep = document.createElement('div');
    sep.className = '__tvpaste_sep';

    var zoomRow = document.createElement('div');
    zoomRow.className = '__tvpaste_zoomrow';
    var zOut = document.createElement('div');
    zOut.className = '__tvpaste_zbtn'; zOut.textContent = '－';
    var zVal = document.createElement('div');
    zVal.className = '__tvpaste_zval'; zVal.textContent = '100%';
    zVal.title = '点击恢复 100%';
    zVal.style.cursor = 'pointer';
    zVal.addEventListener('mousedown', function (e) { e.preventDefault(); e.stopPropagation(); });
    zVal.addEventListener('click', function (e) {
      e.stopPropagation();
      settings.zoom = 1;
      applyZoom(); refreshZoomUI(); saveSettings();
    });
    var zIn = document.createElement('div');
    zIn.className = '__tvpaste_zbtn'; zIn.textContent = '＋';
    zoomRow.appendChild(zOut); zoomRow.appendChild(zVal); zoomRow.appendChild(zIn);

    var bRow = document.createElement('div');
    bRow.className = '__tvpaste_sliderrow';
    var bLab = document.createElement('span');
    bLab.className = '__tvpaste_slabel'; bLab.textContent = '亮度';
    var bRange = document.createElement('input');
    bRange.type = 'range'; bRange.min = '0'; bRange.max = '100'; bRange.className = '__tvpaste_range';
    bRow.appendChild(bLab); bRow.appendChild(bRange);

    var cRow = document.createElement('div');
    cRow.className = '__tvpaste_sliderrow';
    var cLab = document.createElement('span');
    cLab.className = '__tvpaste_slabel'; cLab.textContent = '对比';
    var cRange = document.createElement('input');
    cRange.type = 'range'; cRange.min = '0'; cRange.max = '100'; cRange.className = '__tvpaste_range';
    cRow.appendChild(cLab); cRow.appendChild(cRange);

    var nightBtn = document.createElement('div');
    nightBtn.className = '__tvpaste_panelbtn __tvpaste_nightbtn';
    nightBtn.textContent = '🌙 夜间模式';

    [zOut, zIn, nightBtn].forEach(function (b) {
      b.addEventListener('mousedown', function (e) { e.preventDefault(); e.stopPropagation(); });
      b.addEventListener('click', function (e) { e.stopPropagation(); });
    });

    function refreshZoomUI() { zVal.textContent = Math.round(settings.zoom * 100) + '%'; }
    zOut.addEventListener('click', function () {
      settings.zoom = Math.max(0.3, Math.round((settings.zoom - 0.2) * 100) / 100);
      applyZoom(); refreshZoomUI(); saveSettings();
    });
    zIn.addEventListener('click', function () {
      settings.zoom = Math.min(6, Math.round((settings.zoom + 0.3) * 100) / 100);
      applyZoom(); refreshZoomUI(); saveSettings();
    });
    bRange.addEventListener('input', function () {
      settings.brightness = 0.1 + (parseInt(this.value, 10) / 100) * 1.2;
      applyFilter(); saveSettings();
    });
    cRange.addEventListener('input', function () {
      settings.contrast = 0.6 + (parseInt(this.value, 10) / 100) * 1.0;
      applyFilter(); saveSettings();
    });
    nightBtn.addEventListener('click', function () {
      settings.night = !settings.night;
      applyNight();
      nightBtn.classList.toggle('__tvpaste_on', settings.night);
      saveSettings();
    });

    panel.appendChild(sep);
    panel.appendChild(zoomRow);
    panel.appendChild(bRow);
    panel.appendChild(cRow);
    panel.appendChild(nightBtn);


    var main = makeBtn('', '打开粘贴/复制菜单（三条横线图标）');
    main.id = '__tvpaste_menu';

    root.appendChild(panel);
    root.appendChild(main);
    document.documentElement.appendChild(root);

    // 载入已保存的显示设置并应用
    loadSettings(function () {
      bRange.value = Math.round((settings.brightness - 0.1) / 1.2 * 100);
      cRange.value = Math.round((settings.contrast - 0.6) / 1.0 * 100);
      refreshZoomUI();
      nightBtn.classList.toggle('__tvpaste_on', settings.night);
      applyAllDisplay();
      uiRefs = {
        refresh: function () {
          bRange.value = Math.round((settings.brightness - 0.1) / 1.2 * 100);
          cRange.value = Math.round((settings.contrast - 0.6) / 1.0 * 100);
          refreshZoomUI();
          nightBtn.classList.toggle('__tvpaste_on', settings.night);
        }
      };
    });

    // 恢复拖动位置（校验是否还在视口内，避免面板被屏幕边缘裁切）
    try {
      var pos = JSON.parse(localStorage.getItem('__tvpaste_pos') || 'null');
      var okPos = pos && typeof pos.left === 'number' && typeof pos.top === 'number' &&
                  pos.left >= 0 && pos.top >= 0 &&
                  pos.left <= window.innerWidth - 180 &&
                  pos.top <= window.innerHeight - 120;
      if (okPos) {
        root.style.right = 'auto';
        root.style.left = pos.left + 'px';
        root.style.top = pos.top + 'px';
      } else if (pos) {
        localStorage.removeItem('__tvpaste_pos');
      }
    } catch (e) {}

    // 展开面板时校正位置，保证面板完整显示在视口内
    function ensureVisible() {
      var pw = panel.offsetWidth || 160;
      var ph = panel.offsetHeight || 300;
      var r = root.getBoundingClientRect();
      if (r.right > window.innerWidth - 6) {
        root.style.right = 'auto';
        root.style.left = Math.max(4, window.innerWidth - pw - 6) + 'px';
      }
      var r2 = root.getBoundingClientRect();
      if (r2.bottom > window.innerHeight - 6) {
        root.style.top = Math.max(4, window.innerHeight - ph - r2.height - 6) + 'px';
      }
    }

    main.addEventListener('click', function (e) {
      e.stopPropagation();
      panel.classList.toggle('__tvpaste_hidden');
      if (!panel.classList.contains('__tvpaste_hidden')) ensureVisible();
    });

    // 点击面板以外的任意区域 → 自动收起面板，只留绿色图标
    document.addEventListener('mousedown', function (e) {
      if (!panel.classList.contains('__tvpaste_hidden') && !root.contains(e.target)) {
        hidePanel();
      }
    }, true);

    // 拖动主按钮
    var dragging = false, moved = false, sx = 0, sy = 0, ox = 0, oy = 0;
    main.addEventListener('mousedown', function (e) {
      e.preventDefault(); e.stopPropagation();
      dragging = true; moved = false;
      sx = e.clientX; sy = e.clientY;
      var r = root.getBoundingClientRect();
      ox = r.left; oy = r.top;
    });
    window.addEventListener('mousemove', function (e) {
      if (!dragging) return;
      var dx = e.clientX - sx, dy = e.clientY - sy;
      if (Math.abs(dx) > 5 || Math.abs(dy) > 5) moved = true;
      if (!moved) return;
      var nx = Math.max(0, Math.min(window.innerWidth - 45, ox + dx));
      var ny = Math.max(0, Math.min(window.innerHeight - 45, oy + dy));
      root.style.right = 'auto';
      root.style.left = nx + 'px';
      root.style.top = ny + 'px';
    }, true);
    window.addEventListener('mouseup', function () {
      if (!dragging) return;
      dragging = false;
      try {
        var r = root.getBoundingClientRect();
        localStorage.setItem('__tvpaste_pos', JSON.stringify({ left: r.left, top: r.top }));
      } catch (e) {}
    }, true);

    // 鼠标中键：正常时切换面板；锁定翻页时“快速双击中键”解除锁定
    document.addEventListener('auxclick', function (e) {
      if (e.button !== 1) return;
      var now = Date.now();
      if (lockAction) {
        if (now - lastMidClick < 450) {
          clearLock(false);
          lastMidClick = 0;
          e.preventDefault(); e.stopPropagation();
          return;
        }
        lastMidClick = now;
        e.preventDefault(); e.stopPropagation();
        return;
      }
      e.preventDefault();
      panel.classList.toggle('__tvpaste_hidden');
    }, true);

    // 遥控器菜单键（keyCode 82 / 上下文菜单键 93）：尽力拦截
    window.addEventListener('keydown', function (e) {
      if (e.keyCode === 82 || e.keyCode === 93) {
        e.preventDefault();
        e.stopPropagation();
        panel.classList.toggle('__tvpaste_hidden');
        toast('菜单：选择 粘贴/全选/复制/剪切/删除', true);
      }
    }, true);
  }

  function initPage() {
    getDisabledList(function (list) {
      if (list && list[pageHost]) {
        buildRestoreDot();
      } else {
        buildFloating();
      }
    });
  }
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initPage);
  } else {
    initPage();
  }
})();
