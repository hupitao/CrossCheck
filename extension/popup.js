/* CrossCheck 扩展 · popup
 * 通过 background 转发 ping，显示「本页 content script 是否就绪」。
 * 面板默认隐藏（不侵入页面），只有点右键菜单才出现，所以这里不要求 panelVisible。
 */
(function () {
  'use strict';
  var out = document.getElementById('out');

  function show(kind, title, detail) {
    out.className = 'row ' + kind;
    out.textContent = '';
    var b = document.createElement('b');
    b.textContent = title;
    out.appendChild(b);
    out.appendChild(document.createTextNode(detail));
  }

  function check() {
    out.className = 'row info';
    out.textContent = '正在检测当前标签页…';
    chrome.runtime.sendMessage({ type: 'cc-popup-ping' }, function (r) {
      if (chrome.runtime.lastError || !r || !r.ok) {
        show('bad', '本页尚未就绪', '右键菜单仍可用（会自动按需注入）。若反复失败：刷新页面，或确认不是 chrome:// 内置页。');
        return;
      }
      if (!r.panelPresent) {
        show('bad', '面板未创建', '核心脚本可能被页面策略拦截。刷新页面重试；仍失败请查看扩展与页面控制台。');
        return;
      }
      show('ok', '本页已就绪', '右键即可检测。面板平时隐藏，点菜单项才出现，不会预先挡住页面。');
    });
  }

  document.getElementById('recheck').onclick = check;
  document.getElementById('open-demo').onclick = function () {
    chrome.tabs.create({ url: 'http://127.0.0.1:8000/inspector/demo-host.html' });
  };
  check();
})();
