/* CrossCheck 扩展 · content script（ISOLATED world）
 *
 * 职责：
 *  1) 接收 background 的右键菜单消息，判断范围并唤起面板。
 *  2) 「整页」模式提取 document.body.innerText（排除面板自身，避免把自己算进命中）。
 *  3) 响应 popup 的 ping。
 *
 * 核心脚本（data/adapters/panel）由 manifest 的 content_scripts 在同一隔离环境按序注入，
 * 不往宿主页面 window 上挂东西，也不污染宿主 DOM 结构。
 */
(function () {
  'use strict';
  if (window.__CC_BRIDGE__) return;
  window.__CC_BRIDGE__ = true;

  var MAX = 20000;

  function pageText() {
    var p = document.querySelector('.cc-panel');
    var prev = p ? p.style.display : null;
    if (p) p.style.display = 'none';            /* 排除面板自身的文字 */
    var t = '';
    try { t = String(document.body.innerText || '').replace(/\n{3,}/g, '\n\n').trim(); } catch (e) { t = ''; }
    if (p && prev !== null) p.style.display = prev;
    return t.slice(0, MAX);
  }

  chrome.runtime.onMessage.addListener(function (msg, sender, sendResponse) {
    if (!msg) return;

    if (msg.type === 'cc-ping') {
      var panel = document.querySelector('.cc-panel');
      sendResponse({
        ok: true,
        contentScriptAlive: true,
        panelPresent: !!panel,
        panelVisible: !!panel && panel.style.display !== 'none',
        bridgeVersion: 2,
        url: location.href
      });
      return;
    }

    if (msg.type === 'cc-check') {
      var scope = msg.scope === 'selection' ? 'selection' : 'page';
      var text = scope === 'selection' ? String(msg.text || '') : pageText();
      if (window.CrossCheck && typeof window.CrossCheck.activate === 'function') {
        window.CrossCheck.activate(text, scope);
        sendResponse({ ok: true, scope: scope, length: text.length });
      } else {
        sendResponse({ ok: false, error: '面板未就绪' });
      }
      return;
    }
  });
})();
