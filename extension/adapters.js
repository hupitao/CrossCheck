/* CrossCheck v2 · 宿主适配层（声明式配置）
 *
 * 这一层是唯一需要「按平台写」的地方；核心引擎在 panel.js，与平台无关。
 * 每份配置可以是 JSON，也可由宿主/扩展在加载前注入 window.CC_ADAPTER_EXTRA。
 *
 * 铁律：GENERIC 是启发式，可能误判。探测结果一律显式列给用户看，
 *      不把「猜到了」当成「已生效」。B 模式探测失败必须在界面上说不生效。
 */
(function (global) {
  'use strict';

  var GENERIC = {
    id: 'generic',
    label: '通用兜底（启发式，需人工核对）',
    editor: ['textarea', '[contenteditable="true"]', 'input[type="text"]'],
    submitSelectors: ['form', 'button[type="submit"]', 'input[type="submit"]'],
    submitText: ['发布', '提交', '保存并发布', '确认发布', 'publish', 'submit', 'save & publish'],
    guessed: true
  };

  /* 内置示例配置：真实接入时，在这里加一条，或运行时注入 CC_ADAPTER_EXTRA。
   * 一条配置 = 一个平台，通常几十行，不动核心代码。 */
  var BUILTIN = [
    {
      id: 'demo-listing',
      label: '模拟 Listing 后台（演示配置）',
      match: /demo-host\.html|no-submit-demo\.html/i,
      editor: ['#copy', 'textarea'],
      submitSelectors: ['button.btn.pri'],
      submitText: ['发布'],
      guessed: false
    }
  ];

  function visible(el) {
    if (!el) return false;
    try {
      var r = el.getBoundingClientRect();
      return r.width > 0 || r.height > 0 || el.offsetParent !== null;
    } catch (e) { return true; }
  }

  function isOurs(el) {
    /* 面板自己也有按钮，绝不能把自己的按钮当成宿主的提交入口（否则 B 会假生效） */
    try { return !!(el && el.closest && el.closest('.cc-panel, .cc-banner')); } catch (e) { return false; }
  }

  function labelOf(el) {
    if (!el) return '';
    var t = (el.textContent || el.value || el.getAttribute('aria-label') || '').trim();
    return (t || el.tagName || '提交入口').slice(0, 24);
  }

  function pickAdapter(href) {
    var extra = global.CC_ADAPTER_EXTRA || [];
    var all = extra.concat(BUILTIN);
    for (var i = 0; i < all.length; i++) {
      var a = all[i];
      var m = a.match;
      if (!m) continue;
      /* 用鸭子类型而非 instanceof RegExp：跨 realm（扩展 / vm / iframe）时 instanceof 会失效 */
      var hit = (typeof m.test === 'function') ? m.test(href) : href.indexOf(String(m)) >= 0;
      if (hit) return a;
    }
    return GENERIC;
  }

  function findFirst(selectors) {
    var list = selectors || GENERIC.editor;
    for (var i = 0; i < list.length; i++) {
      var els = document.querySelectorAll(list[i]);
      for (var j = 0; j < els.length; j++) {
        if (visible(els[j])) return { el: els[j], sel: list[i] };
      }
    }
    return null;
  }

  function findSubmits(cfg) {
    var out = [];
    var seen = [];
    var sels = cfg.submitSelectors || GENERIC.submitSelectors;
    var i, j, els;
    for (i = 0; i < sels.length; i++) {
      try { els = document.querySelectorAll(sels[i]); } catch (e) { continue; }
      for (j = 0; j < els.length; j++) {
        if (!visible(els[j]) || isOurs(els[j])) continue;
        if (seen.indexOf(els[j]) >= 0) continue;
        seen.push(els[j]);
        out.push({ el: els[j], sel: sels[i], label: labelOf(els[j]) });
      }
    }
    /* 启发式：按按钮文案补找，只补没找到的（避免把「保存草稿」误当发布） */
    if (cfg.guessed || out.length === 0) {
      var words = cfg.submitText || GENERIC.submitText;
      var btns = document.querySelectorAll('button, [role="button"], input[type="button"], input[type="submit"]');
      for (j = 0; j < btns.length; j++) {
        if (!visible(btns[j]) || isOurs(btns[j]) || seen.indexOf(btns[j]) >= 0) continue;
        var t = labelOf(btns[j]).toLowerCase();
        for (i = 0; i < words.length; i++) {
          if (t.indexOf(String(words[i]).toLowerCase()) >= 0) {
            seen.push(btns[j]);
            out.push({ el: btns[j], sel: null, label: labelOf(btns[j]) });
            break;
          }
        }
      }
    }
    return out;
  }

  function getText(editor, cfg) {
    if (cfg && typeof cfg.getText === 'function') {
      try { return String(cfg.getText() || '').trim(); } catch (e) { return ''; }
    }
    if (!editor) {
      try { return String(global.getSelection() || '').trim(); } catch (e) { return ''; }
    }
    if (editor.value != null) return String(editor.value).trim();
    return String(editor.innerText || editor.textContent || '').trim();
  }

  /* 探测：B 模式能不能真的挂上。返回 ok=false 时面板必须显示「不生效」。 */
  function probe() {
    var cfg = pickAdapter(location.href);
    var ed = findFirst(cfg.editor);
    var subs = findSubmits(cfg);
    var reasons = [];
    if (!ed) reasons.push('未找到编辑框（试过：' + (cfg.editor || GENERIC.editor).join(' / ') + '）');
    if (!subs.length) reasons.push('未找到提交入口（按钮或表单）');
    return {
      ok: !!ed && subs.length > 0,
      reason: reasons.length ? reasons.join('；') : '已找到编辑框与提交入口',
      adapter: cfg,
      editor: ed ? ed.el : null,
      editorSelector: ed ? ed.sel : null,
      targets: subs,
      guessed: !!cfg.guessed
    };
  }

  global.CC_ADAPTERS = {
    probe: probe,
    getText: getText,
    GENERIC: GENERIC,
    BUILTIN: BUILTIN,
    pickAdapter: pickAdapter
  };
})(window);
