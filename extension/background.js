/* CrossCheck 扩展 · background service worker
 *
 * 主入口 = 浏览器右键菜单，一个菜单项覆盖两种场景：
 *   ① 选中文字后右键   → info.selectionText 有值 → 检测选中文字
 *   ② 不选中、页面右键 → info.selectionText 为空 → 检测本页全部文字
 * 用 contexts:['selection','page'] 一个项，避免两个菜单项同时弹出让人挑。
 *
 * 不需要改目标系统源码、不需要平台适配、不需要监听提交按钮。
 */
(function () {
  'use strict';
  var MENU_ID = 'cc-check';
  var CORE_FILES = ['data.js', 'adapters.js', 'panel.js', 'content.js'];

  function registerMenu() {
    chrome.contextMenus.remove(MENU_ID, function () {
      if (chrome.runtime.lastError) { /* 首次安装时不存在，忽略 */ }
      chrome.contextMenus.create({
        id: MENU_ID,
        title: '用 CrossCheck 检测（选中文字 / 整页）',
        contexts: ['selection', 'page'],
        /* file:// 需用户单独授权、且 match pattern 写法特殊（官方为 file:///），本轮不纳入菜单范围 */
        documentUrlPatterns: ['http://*/*', 'https://*/*']
      });
    });
  }
  chrome.runtime.onInstalled.addListener(registerMenu);

  function dispatch(tabId, msg, reply) {
    chrome.tabs.sendMessage(tabId, msg, function (r) {
      if (!chrome.runtime.lastError && r && r.ok) { if (reply) reply(r); return; }
      /* 兜底：content script 不在（刚装/页面未刷新）→ 按需注入后再发一次 */
      chrome.scripting.executeScript(
        { target: { tabId: tabId }, files: CORE_FILES },
        function () {
          if (chrome.runtime.lastError) { if (reply) reply({ ok: false, error: '注入失败' }); return; }
          chrome.tabs.sendMessage(tabId, msg, function (r2) {
            if (reply) reply((!chrome.runtime.lastError && r2) ? r2 : { ok: false, error: '面板未响应' });
          });
        }
      );
    });
  }

  chrome.contextMenus.onClicked.addListener(function (info, tab) {
    if (info.menuItemId !== MENU_ID || !tab || tab.id == null) return;
    var selected = String(info.selectionText || '').trim();
    var scope = selected ? 'selection' : 'page';
    dispatch(tab.id, { type: 'cc-check', scope: scope, text: selected }, function () {});
  });

  /* popup 查询用：转发 ping */
  chrome.runtime.onMessage.addListener(function (msg, sender, sendResponse) {
    if (!msg || msg.type !== 'cc-popup-ping') return;
    chrome.tabs.query({ active: true, currentWindow: true }, function (tabs) {
      var tab = tabs && tabs[0];
      if (!tab) { sendResponse({ ok: false }); return; }
      chrome.tabs.sendMessage(tab.id, { type: 'cc-ping' }, function (r) {
        sendResponse((!chrome.runtime.lastError && r) ? r : { ok: false });
      });
    });
    return true;
  });
})();
