/* CrossCheck v2 · 注入式检查面板（真实主入口）
 *
 * 双模式（用户可切换，默认 A 最安全）：
 *   A 手动    —— 选中文字 / 点「检查全文」，不监听提交。零适配，任何网页都能用。
 *   B 提交前  —— 监听提交入口，提交动作发生前自动检查。需要目标页适配配置。
 *
 * 铁律（老大要求）：B 模式若不兼容，必须在界面上明确说「不生效」，
 *      绝不静默失败。用户点提交时，永远能从状态行看出「这次有没有被检查」。
 *
 * 设计约束（继承 04_技术开发设计方案.md:181 与 R1）：
 *  - 只 append 自己的元素，不改写宿主 DOM 结构
 *  - 默认不自动拦截提交；「命中时阻止提交」是可选开关，默认关
 *  - 提示不是判决；每条命中都给相反观点、出处、等级、边界
 *  - 所有用户可控文本用 textContent，不拼 innerHTML
 *  - 幂等：重复注入只会返回已有实例
 *
 * 场景上下文（2026-12-03 老大拍板）：
 *   用户在面板里选「目标市场 + 内容类型」，检测只按该场景筛规则。
 *   结果区必须显眼写明本次依据哪些市场的规则 —— 漏选市场时要让人自己看出来。
 *   规则未带 market / domain 标签 => 视为通用规则，任何场景都参与。
 *
 * 依赖：先加载 adapters.js，再加载本文件。
 * 数据：优先 window.CC_DATA；没有则用内置精简集（书签/跨协议场景）。
 */
(function () {
  'use strict';
  if (window.__CC_PANEL__) return;
  window.__CC_PANEL__ = true;

  /* 本项目管理后台（index.html）不是检测目标页：不注入面板、不跑 B 探测、
   * 不往页面插「B 未生效」横幅，避免控制台一打开就出现红色提示。 */
  if (document.querySelector && document.querySelector('.app-shell')) return;

  /* 扩展形态：content script 跑在 ISOLATED world，chrome.runtime 存在。
   * 此时面板默认隐藏，只有用户点右键菜单才唤起 —— 不预先侵入宿主页面。
   * 普通页面直接 <script> 引入时，面板默认显示（演示 A/B 用）。 */
  var PASSIVE = (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.id);

  var AD = window.CC_ADAPTERS;
  if (!AD) {
    if (window.console) console.error('CrossCheck: 缺少 adapters.js，请先加载');
    return;
  }

  var FALLBACK = [
    { id: 'E01', type: '贸易风险 · 冒充海外买方', signal: ['全额赊销', '主动建议买信保', '相似域名', '只谈付款不谈产品'], why: '官方提示列举的冒充买方特征，组合出现时应人工复核。', counter: '单项特征也可能是正常新客户谈判，不能据此判定诈骗。', source: '中山市商务局提示', url: '', level: '已核 · 官方原文', checkable: true, boundary: '只提示特征命中，不判决、不阻断交易。' },
    { id: 'E05', type: '合规 · 绝对化宣传', signal: ['No.1', '第一', '最', '绝对', '全网最低'], why: '无合理依据的最高级表述有被处置的风险。', counter: '有合理依据时未必违法；三档罚则不可混用。', source: '律所解读（二手）', url: '', level: '二手 · 法条层成立', checkable: false, boundary: '二手解读，不进可核查结果。' },
    { id: 'E13', type: '行业 · 人工编辑需求', signal: ['机翻直接对外', '无需人工', '全自动发布'], why: '调查显示客户仍要求人工编辑以改进 AI 翻译。', counter: '受访者自述，不代表全部客户与场景。', source: 'Slator 2025 LSI 调查', url: 'https://slator.com/resources/why-ai-models-still-need-human-linguists', level: '已核 · 机构原文', checkable: true, boundary: '单个调查数字，不外推为全行业比例。' }
  ];

  var DATA = window.CC_DATA || { rules: FALLBACK, version: 'panel-fallback' };
  var RULES = DATA.rules || FALLBACK;
  var VERSION = DATA.version || 'panel-fallback';
  var STORE_KEY = 'cc.records.v2';
  var MODE_KEY = 'cc.mode.v2';
  var BLOCK_KEY = 'cc.blockOnHit.v2';
  var CTX_KEY = 'cc.context.v2';
  var CTX_VERSION = 'context-v1';
  var SERVER_KEY = 'cc.serverUrl.v2';
  var AI_KEY = 'cc.useAi.v2';   /* 云端模型要花钱：默认关，必须显式勾选才请求 /api/check */

  /* 场景维度：第一版由用户在面板里显式选，不做自动识别、不从宿主页面推断。
   * 选项是默认建议值，不是权威清单；规则侧只按标签字符串匹配，不校验枚举。 */
  var MARKETS = ['美国', '欧盟', '德国', '英国', '中东', '东南亚', '日本', '韩国', '其他/未列明'];
  var DOMAINS = ['通用/未分类', '物流', '合同', '营销文案', 'Listing/商品页', '客服消息'];

  var state = {
    mode: 'A',
    blockOnHit: false,
    probe: null,
    lastSubmit: 'none',   // none | checked | blocked | unchecked
    lastHits: [],
    lastText: '',
    lastScope: 'manual',      // manual | selection | page
    lastRecordId: '',
    syncState: 'off',         // off | pending | ok | error
    serverUrl: '',
    useAi: false,             // 默认关：只跑本地明文规则
    lastEngine: 'lexical',
    lastModelStatus: '本地明文规则',
    lastHallucinated: [],
    context: { market: '', domain: '', version: CTX_VERSION }
  };
  try {
    state.serverUrl = (localStorage.getItem(SERVER_KEY) || '').trim();
    state.useAi = localStorage.getItem(AI_KEY) === '1';
    state.mode = 'A'; /* 页面加载一律从 A 起步，不沿用上次残留的 B */
    state.blockOnHit = localStorage.getItem(BLOCK_KEY) === '1';
    var savedCtx = JSON.parse(localStorage.getItem(CTX_KEY) || 'null');
    if (savedCtx && typeof savedCtx === 'object') {
      var sm = typeof savedCtx.market === 'string' ? savedCtx.market : '';
      var sd = typeof savedCtx.domain === 'string' ? savedCtx.domain : '';
      /* 清单只是建议值：用户存过的自定义市场/内容类型要保留，不能被默认清单吞掉。 */
      if (sm && MARKETS.indexOf(sm) < 0) MARKETS.unshift(sm);
      if (sd && DOMAINS.indexOf(sd) < 0) DOMAINS.unshift(sd);
      state.context.market = sm;
      state.context.domain = sd;
    }
  } catch (e) { /* 隐私模式下用默认值 */ }

  /* ---------- 样式（自带前缀，不污染宿主） ---------- */
  var css = [
    '.cc-panel{position:fixed;z-index:2147483647;right:20px;bottom:20px;width:396px;max-height:82vh;overflow:auto;',
    'background:#fff;color:#101828;border:1px solid #e4e7ec;border-radius:10px;',
    'box-shadow:0 12px 36px rgba(16,24,40,.18);font:13px/1.6 system-ui,-apple-system,"Segoe UI","PingFang SC",sans-serif}',
    '.cc-head{display:flex;justify-content:space-between;align-items:center;padding:12px 16px;border-bottom:1px solid #e4e7ec}',
    '.cc-title{font-weight:600;font-size:13.5px}',
    '.cc-x{border:0;background:none;cursor:pointer;color:#667085;font-size:18px;line-height:1;padding:0 4px}',
    '.cc-modes{display:flex;gap:6px;align-items:center;flex-wrap:wrap;padding:9px 16px;background:#fcfcfd;border-bottom:1px solid #e4e7ec}',
    '.cc-mode{border:1px solid #d0d5dd;background:#fff;border-radius:6px;padding:4px 10px;font-size:12px;line-height:1.4;font-family:inherit;cursor:pointer;color:#475467}',
    '.cc-mode.on{background:#2563eb;border-color:#2563eb;color:#fff;font-weight:600}',
    '.cc-modes .cc-spacer{margin-left:auto}',
    '.cc-chk{font-size:11.5px;color:#667085;display:flex;align-items:center;gap:4px;cursor:pointer}',
    '.cc-context{display:flex;gap:8px;align-items:center;flex-wrap:wrap;padding:8px 16px;background:#fff;border-bottom:1px solid #e4e7ec}',
    '.cc-context label{font-size:11.5px;color:#667085}',
    '.cc-context select{border:1px solid #d0d5dd;border-radius:6px;padding:4px 6px;font-size:12px;font-family:inherit;color:#101828;background:#fff;max-width:140px}',
    '.cc-context .cc-ctx-note{font-size:11px;color:#667085;flex-basis:100%}',
    '.cc-server{display:flex;gap:6px;align-items:center;padding:8px 16px;background:#fcfcfd;border-bottom:1px solid #e4e7ec;flex-wrap:wrap}',
    '.cc-server label{font-size:11.5px;color:#667085}',
    '.cc-server input{flex:1;min-width:170px;border:1px solid #d0d5dd;border-radius:6px;padding:4px 6px;font-size:12px;font-family:inherit;color:#101828;background:#fff}',
    '.cc-sync{font-size:11px;color:#667085;flex-basis:100%;line-height:1.5}',
    '.cc-ai{display:flex;align-items:center;gap:4px;font-size:11.5px;color:#475467;flex-basis:100%}',
    '.cc-ai input{margin:0}',
    '.cc-sync.ok{color:#067647}.cc-sync.bad{color:#b42318}.cc-sync.pending{color:#175cd3}',
    '.cc-scope{padding:9px 12px;margin-bottom:12px;border:1px solid #b2ddc5;border-left:3px solid #067647;border-radius:0 6px 6px 0;background:#f0fdf4;color:#17503a;font-size:12px;line-height:1.65}',
    '.cc-scope b{color:#067647}',
    '.cc-scope .cc-scope-sub{display:block;margin-top:3px;font-size:11.5px;color:#475467}',
    '.cc-status{padding:9px 16px;font-size:12px;line-height:1.55;border-bottom:1px solid #e4e7ec}',
    '.cc-status.manual{background:#f8f9fc;color:#475467}',
    '.cc-status.ok{background:#f0fdf4;color:#067647}',
    '.cc-status.bad{background:#fef3f2;color:#b42318;font-weight:600}',
    '.cc-status .cc-sub{display:block;margin-top:3px;font-weight:400;opacity:.9;font-size:11.5px}',
    '.cc-targets{padding:7px 16px;font-size:11.5px;color:#667085;border-bottom:1px solid #e4e7ec;line-height:1.6}',
    '.cc-targets b{color:#475467}',
    '.cc-link{border:0;background:none;color:#2563eb;cursor:pointer;font-size:11.5px;padding:0;text-decoration:underline}',
    '.cc-banner{position:fixed;z-index:2147483646;left:50%;transform:translateX(-50%);top:12px;max-width:min(680px,92vw);',
    'background:#b42318;color:#fff;padding:10px 16px;border-radius:8px;',
    'box-shadow:0 8px 24px rgba(16,24,40,.22);font:12.5px/1.55 system-ui,-apple-system,"Segoe UI","PingFang SC",sans-serif}',
    '.cc-body{padding:14px 16px}',
    '.cc-sel{font-size:12px;color:#667085;background:#f7f8fa;border:1px solid #e4e7ec;border-radius:6px;padding:8px 10px;margin-bottom:12px;max-height:76px;overflow:auto;white-space:pre-wrap}',
    '.cc-actions{display:flex;gap:8px;margin-bottom:12px}',
    '.cc-btn{border:1px solid #d0d5dd;background:#fff;border-radius:6px;padding:6px 12px;cursor:pointer;font-size:12.5px;color:#101828}',
    '.cc-btn.pri{background:#2563eb;border-color:#2563eb;color:#fff}',
    '.cc-hit{border:1px solid #e4e7ec;border-left:3px solid #d92d20;border-radius:0 6px 6px 0;padding:10px 12px;margin-bottom:9px;background:#fff}',
    '.cc-hit.soft{border-left-color:#667085}',
    '.cc-hit h4{margin:0 0 6px;font-size:13px;font-weight:600}',
    '.cc-hit dl{display:grid;grid-template-columns:64px 1fr;gap:3px 8px;margin:0;font-size:12px;color:#475467}',
    '.cc-hit dt{color:#667085}',
    '.cc-hit dd{margin:0;white-space:pre-wrap;word-break:break-word}',
    '.cc-verdict{display:flex;gap:6px;margin-top:8px;flex-wrap:wrap}',
    '.cc-foot{padding:10px 16px;border-top:1px solid #e4e7ec;font-size:11.5px;color:#667085}',
    '.cc-tag{display:inline-block;font-size:11px;border:1px solid #d0d5dd;border-radius:999px;padding:1px 7px;color:#475467;margin-right:5px}',
    '@media(max-width:520px){.cc-panel{right:8px;left:8px;bottom:8px;width:auto}.cc-banner{top:8px}}'
  ].join('');
  var style = document.createElement('style');
  style.textContent = css;
  document.head.appendChild(style);

  function el(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }

  /* ---------- 面板 DOM ---------- */
  var panel = el('div', 'cc-panel');
  panel.setAttribute('role', 'dialog');
  panel.setAttribute('aria-label', 'CrossCheck 检查面板');

  var head = el('div', 'cc-head');
  head.appendChild(el('div', 'cc-title', '出海预审 · CrossCheck'));
  var close = el('button', 'cc-x', '×');
  close.setAttribute('aria-label', '关闭');
  close.onclick = function () { panel.remove(); removeBanner(); };
  head.appendChild(close);

  var modes = el('div', 'cc-modes');
  var btnA = el('button', 'cc-mode', 'A · 手动检查');
  var btnB = el('button', 'cc-mode', 'B · 提交前自动');
  btnA.setAttribute('aria-label', '切换到 A 手动模式');
  btnB.setAttribute('aria-label', '切换到 B 提交前自动模式');
  var spacer = el('span', 'cc-spacer');
  var chkLabel = el('label', 'cc-chk');
  var chk = document.createElement('input');
  chk.type = 'checkbox';
  chk.checked = state.blockOnHit;
  chkLabel.appendChild(chk);
  chkLabel.appendChild(document.createTextNode('命中时阻止提交'));
  modes.appendChild(btnA); modes.appendChild(btnB); modes.appendChild(spacer); modes.appendChild(chkLabel);

  /* 场景选择行：结果出来后会明确回显这次用的是哪些市场，防止漏选而不自知。 */
  var ctxRow = el('div', 'cc-context');
  ctxRow.appendChild(el('label', '', '目标市场'));
  var marketSel = document.createElement('select');
  marketSel.setAttribute('aria-label', '目标市场');
  MARKETS.forEach(function (m) {
    var o = document.createElement('option');
    o.value = m; o.textContent = m; marketSel.appendChild(o);
  });
  marketSel.value = state.context.market || MARKETS[0];
  state.context.market = marketSel.value;   /* 与下拉保持一致：首次也明确是「美国」，不显示「未选择」 */
  ctxRow.appendChild(marketSel);

  ctxRow.appendChild(el('label', '', '内容类型'));
  var domainSel = document.createElement('select');
  domainSel.setAttribute('aria-label', '内容类型');
  DOMAINS.forEach(function (d) {
    var o = document.createElement('option');
    o.value = d; o.textContent = d; domainSel.appendChild(o);
  });
  domainSel.value = state.context.domain || DOMAINS[0];
  state.context.domain = domainSel.value;
  ctxRow.appendChild(domainSel);
  ctxRow.appendChild(el('div', 'cc-ctx-note', '只按所选场景筛规则；未带标签的规则视为通用规则，任何场景都参与。结果与记录都会写明本次依据。'));

  /* 服务端落库：默认留空 = 纯本地，不假设用户已经有后端。 */
  var serverRow = el('div', 'cc-server');
  serverRow.appendChild(el('label', '', '记录服务器'));
  var serverInput = document.createElement('input');
  serverInput.type = 'url';
  serverInput.placeholder = '留空 = 只存本机；例 http://127.0.0.1:8787';
  serverInput.setAttribute('aria-label', '记录服务器地址');
  serverInput.value = state.serverUrl;
  serverRow.appendChild(serverInput);
  var btnPing = el('button', 'cc-btn', '测试');
  serverRow.appendChild(btnPing);
  var aiLabel = el('label', 'cc-ai');
  var aiChk = document.createElement('input');
  aiChk.type = 'checkbox';
  aiChk.checked = state.useAi;
  aiChk.setAttribute('aria-label', '使用服务端 AI 匹配');
  aiLabel.appendChild(aiChk);
  aiLabel.appendChild(document.createTextNode('用服务端 AI 匹配（会调用云端模型；默认关，只跑明文规则）'));
  serverRow.appendChild(aiLabel);
  var syncLine = el('div', 'cc-sync', state.serverUrl ? '服务端：' + state.serverUrl + '（检测后自动写入）' : '未配置服务端：检测记录只存本机 localStorage');
  serverRow.appendChild(syncLine);

  var status = el('div', 'cc-status manual');
  var statusMain = el('span');
  var statusSub = el('span', 'cc-sub');
  status.appendChild(statusMain); status.appendChild(statusSub);

  var targetsRow = el('div', 'cc-targets');
  targetsRow.style.display = 'none';

  var body = el('div', 'cc-body');
  var sel = el('div', 'cc-sel', '选中页面里的一段文案，或点「检查全文」');
  var actions = el('div', 'cc-actions');
  var btnCheck = el('button', 'cc-btn pri', '检查选中内容');
  var btnAll = el('button', 'cc-btn', '检查全文');
  actions.appendChild(btnCheck); actions.appendChild(btnAll);
  var result = el('div');
  body.appendChild(sel); body.appendChild(actions); body.appendChild(result);

  var foot = el('div', 'cc-foot', '提示不是判决 · 规则本体不自动改写 · 不改写宿主页面 · 最终判断由你做');

  panel.appendChild(head); panel.appendChild(modes); panel.appendChild(ctxRow);
  panel.appendChild(serverRow); panel.appendChild(status);
  panel.appendChild(targetsRow); panel.appendChild(body); panel.appendChild(foot);
  document.body.appendChild(panel);
  if (PASSIVE) panel.style.display = 'none';

  /* 页面级不生效提示条（独立于面板；面板关掉也能看见） */
  var banner = null;
  function removeBanner() { if (banner && banner.parentNode) banner.parentNode.removeChild(banner); banner = null; }
  function showBanner(reason) {
    removeBanner();
    banner = el('div', 'cc-banner');
    banner.setAttribute('role', 'alert');
    banner.textContent = 'CrossCheck：B 模式未生效（' + reason + '）。本次提交不会经过预检 —— 请切到 A 手动检查，或为目标平台补一份适配配置。';
    document.body.appendChild(banner);
  }

  /* ---------- 检查逻辑 ---------- */
  function getSelectionText() {
    try { return String(window.getSelection() || '').trim(); } catch (e) { return ''; }
  }
  function getPageText() {
    if (state.probe && state.probe.editor) {
      var t = AD.getText(state.probe.editor, state.probe.adapter);
      if (t) return t;
    }
    var ta = document.querySelector('textarea');
    if (ta && ta.value && ta.value.trim()) return ta.value.trim();
    var active = document.activeElement;
    if (active && (active.tagName === 'TEXTAREA' || active.tagName === 'INPUT') && active.value) return active.value.trim();
    return (document.body.innerText || '').slice(0, 4000);
  }
  function saveContext() {
    try { localStorage.setItem(CTX_KEY, JSON.stringify(state.context)); } catch (e) {}
  }
  function inTags(tag, value) {
    if (tag == null) return false;
    if (Array.isArray(tag)) return tag.indexOf(value) >= 0;
    return String(tag) === value;
  }
  /* 规则未带 market / domain 标签 => 通用规则，任何场景都参与。
   * 带了标签但当前场景不匹配 => 本轮不参与，结果区列出被排除条数。 */
  function matchContext(r) {
    var ms = r.market != null ? r.market : r.cc_market;
    var ds = r.domain != null ? r.domain : r.cc_domain;
    if (ms != null && String(ms).length && !inTags(ms, state.context.market)) return false;
    if (ds != null && String(ds).length && !inTags(ds, state.context.domain)) return false;
    return true;
  }
  function ruleStats() {
    var total = RULES.length;
    var used = RULES.filter(matchContext).length;
    var specific = RULES.filter(function (r) {
      return r.market != null || r.domain != null || r.cc_market != null || r.cc_domain != null;
    }).length;
    return { total: total, used: used, excluded: total - used, specific: specific };
  }
  function findHits(text) {
    if (!text) return [];
    return RULES.filter(function (r) {
      if (!matchContext(r)) return false;
      return (r.signal || []).some(function (s) { return text.indexOf(s) >= 0; });
    });
  }
  function field(dl, label, value) {
    dl.appendChild(el('dt', '', label));
    dl.appendChild(el('dd', '', value || '—'));
  }
  /* ---------- 可选服务端落库 ----------
   * 默认关闭（serverUrl 为空）；失败只写状态行，不覆盖本地结果、不阻塞检查。 */
  function setSync(cls, text) { syncLine.className = 'cc-sync ' + cls; syncLine.textContent = text; }
  function syncRecord() {
    var base = (state.serverUrl || '').replace(/\/+$/, '');
    if (!base) { state.syncState = 'off'; return; }
    if (typeof fetch !== 'function') {
      state.syncState = 'error';
      setSync('bad', '本环境不支持 fetch，无法写入服务端（本地结果仍有效）');
      return;
    }
    var rec = {
      checkedAt: new Date().toISOString(),
      scope: state.lastScope || 'manual',
      market: state.context.market || '',
      domain: state.context.domain || '',
      rulesUsed: state.lastRuleStats.used,
      rulesTotal: state.lastRuleStats.total,
      ruleVersion: VERSION,
      textLen: state.lastText.length,
      textExcerpt: state.lastText.slice(0, 200),
      hits: state.lastHits.map(function (r) { return { id: r.id, type: r.type, level: r.level, engine: state.lastEngine }; }),
      operator: ''
    };
    state.syncState = 'pending';
    setSync('pending', '正在写入服务端 ' + base + ' …');
    fetch(base + '/api/records', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(rec)
    }).then(function (r) {
      return r.json().then(function (j) { return { status: r.status, j: j }; });
    }).then(function (x) {
      if (x.status !== 200 || !x.j.ok) throw new Error(x.j.error || ('HTTP ' + x.status));
      state.syncState = 'ok';
      state.lastRecordId = x.j.id || '';
      setSync('ok', '已落库：' + (x.j.driver || '?') + ' · ' + (x.j.id || ''));
    }).catch(function (e) {
      state.syncState = 'error';
      setSync('bad', '服务端落库失败（本地结果仍有效）：' + (e.message || String(e)));
    });
  }

  /* paint 只负责画；落库与 AI 增强由 render / callAi 决定，避免重复写记录。 */
  function paint(text, opts, aiResult) {
    state.lastText = text;
    state.lastScope = (opts && opts.scope) || state.lastScope || 'manual';
    if (aiResult) {
      state.lastHits = aiResult.hits || [];
      state.lastRuleStats = {
        used: Number(aiResult.rulesUsed) || 0,
        total: Number(aiResult.rulesTotal) || 0,
        excluded: Number(aiResult.rulesExcluded) || 0,
        specific: 0
      };
      state.lastEngine = aiResult.engine || 'ai';
      state.lastModelStatus = aiResult.modelStatus || '';
      state.lastHallucinated = aiResult.hallucinatedIds || [];
      state.lastRuleVersion = aiResult.ruleVersion || VERSION;
    } else {
      state.lastHits = findHits(text);
      state.lastRuleStats = ruleStats();
      state.lastEngine = 'lexical';
      state.lastModelStatus = '本地明文规则';
      state.lastHallucinated = [];
      state.lastRuleVersion = VERSION;
    }
    sel.textContent = text ? ('检查对象：' + text.slice(0, 180) + (text.length > 180 ? '…' : '')) : '没有可检查的文字';
    result.textContent = '';

    /* 场景回显：结果之前先说清本次依据哪些市场。漏选市场要让人一眼看见。 */
    var scope = el('div', 'cc-scope');
    var marketLabel = state.context.market || '未选择（仅通用规则）';
    var domainLabel = state.context.domain || '未选择（仅通用规则）';
    scope.appendChild(el('div', '',
      '本次检测依据：' + marketLabel + '市场 · ' + domainLabel +
      ' · 参与规则 ' + state.lastRuleStats.used + '/' + state.lastRuleStats.total + ' 条'));
    scope.appendChild(el('span', 'cc-scope-sub',
      '匹配方式：' + (state.lastEngine === 'ai' ? '大模型匹配' : '本地明文规则') +
      ' · ' + state.lastModelStatus +
      (state.lastHallucinated.length ? ' · 已丢弃模型幻觉规则 id：' + state.lastHallucinated.join('、') : '')));
    var note = '未选市场与其他内容类型的规则未参与本次检查。';
    if (state.lastRuleStats.excluded > 0) note += '（本次排除 ' + state.lastRuleStats.excluded + ' 条）';
    note += ' 若这份文案属于别的市场，请在上方改选后重新检测 —— 否则结果只覆盖所选场景。';
    scope.appendChild(el('span', 'cc-scope-sub', note));
    result.appendChild(scope);

    if (!text) {
      result.appendChild(el('div', 'cc-sel', '没有取到文案。请选中一段文字，或为目标平台配置 getText()。'));
      return;
    }
    if (!state.lastHits.length) {
      result.appendChild(el('div', 'cc-sel', state.lastEngine === 'ai'
        ? '模型未返回命中。这不等于安全 —— 只说明本次按所选场景筛出的规则里没有匹配项。'
        : '未命中内置明文线索。这不等于安全 —— 只说明没匹配到已收录的规则。识别不了反讽、双关与未收录表达。'));
      return;
    }
    result.appendChild(el('div', 'cc-sel', '命中 ' + state.lastHits.length + ' 条线索。命中不等于风险成立；逐条看相反观点与出处后再判。'));
    state.lastHits.forEach(function (r) {
      var card = el('div', 'cc-hit' + (r.checkable ? '' : ' soft'));
      card.appendChild(el('h4', '', r.id + ' · ' + r.type));
      var tags = el('div');
      tags.appendChild(el('span', 'cc-tag', r.checkable ? '可核查' : '仅线索'));
      tags.appendChild(el('span', 'cc-tag', r.level));
      card.appendChild(tags);
      var dl = document.createElement('dl');
      field(dl, '命中线索', (r.signal || []).join(' / '));
      if (r.sourceHint) field(dl, '匹配理由', r.sourceHint + (r.confidence != null ? '（置信度 ' + r.confidence + '）' : ''));
      field(dl, '为什么', r.why);
      field(dl, '相反观点', r.counter);
      field(dl, '出处', r.source + (r.url ? ' · ' + r.url : ''));
      field(dl, '边界', r.boundary);
      card.appendChild(dl);
      var vd = el('div', 'cc-verdict');
      ['采纳', '忽略', '待定'].forEach(function (v) {
        var b = el('button', 'cc-btn', v);
        b.onclick = function () { save(v); };
        vd.appendChild(b);
      });
      card.appendChild(vd);
      result.appendChild(card);
    });
  }

  /* render = 本地即时结果 + 可选服务端 AI 增强。
   * 未勾「用服务端 AI 匹配」时行为与旧版完全一致（只本地明文 + 可选落库）。 */
  function render(text, opts) {
    var wantAi = !!(state.useAi && state.serverUrl && typeof fetch === 'function' &&
                    (!opts || opts.noSync !== true));
    paint(text, opts, null);
    if (wantAi) {
      callAi(text, opts);
    } else if (!opts || opts.noSync !== true) {
      syncRecord();
    }
  }

  /* 云端模型按服务端配置执行；失败一律退回本地明文结果并明示，不静默跳过。 */
  function callAi(text, opts) {
    var base = (state.serverUrl || '').replace(/\/+$/, '');
    setSync('pending', '正在请求服务端 AI 匹配（' + base + '）…');
    fetch(base + '/api/check', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        text: text,
        context: { market: state.context.market, domain: state.context.domain },
        scope: (opts && opts.scope) || state.lastScope || 'manual'
      })
    }).then(function (r) {
      return r.json().then(function (j) { return { status: r.status, j: j }; });
    }).then(function (x) {
      if (x.status !== 200 || !x.j.ok) throw new Error(x.j.error || ('HTTP ' + x.status));
      paint(text, { noSync: true, scope: state.lastScope }, x.j);
      syncRecord();  // 用模型结果落库，只写一次
    }).catch(function (e) {
      setSync('bad', '服务端 AI 未生效（' + (e.message || String(e)) + '）→ 当前显示本地明文结果，未落库');
    });
  }

  function save(verdict) {
    var rec = {
      time: new Date().toLocaleString('zh-CN', { hour12: false }),
      target: (document.title || location.hostname || '宿主页面').slice(0, 60),
      excerpt: state.lastText.slice(0, 80),
      ruleIds: state.lastHits.map(function (r) { return r.id; }).join(', ') || '—',
      verdict: verdict, hitCount: state.lastHits.length, version: VERSION,
      market: state.context.market || '未选择', domain: state.context.domain || '未选择',
      rulesUsed: state.lastRuleStats ? state.lastRuleStats.used : '—',
      rulesTotal: state.lastRuleStats ? state.lastRuleStats.total : '—',
      engine: state.lastEngine,
      modelStatus: state.lastModelStatus
    };
    try {
      var arr = JSON.parse(localStorage.getItem(STORE_KEY) || '[]');
      if (!Array.isArray(arr)) arr = [];
      arr.push(rec);
      localStorage.setItem(STORE_KEY, JSON.stringify(arr));
      foot.textContent = '已记录：' + verdict + ' · 去控制台「检测记录」可查 · 提示不是判决';
    } catch (e) {
      foot.textContent = '本地存储不可用，本次判定未留痕（不影响检查）';
    }
  }

  /* ---------- 状态显示：任何时候都能看出「这次提交有没有被检查」 ---------- */
  function setStatus(kind, main, sub) {
    status.className = 'cc-status ' + kind;
    statusMain.textContent = main;
    statusSub.textContent = sub || '';
  }
  function submitLine() {
    if (state.lastSubmit === 'checked') return '最近一次提交：已检查 · 命中 ' + state.lastHits.length + ' 条';
    if (state.lastSubmit === 'blocked') return '最近一次提交：已阻止 · 命中 ' + state.lastHits.length + ' 条，处理后再提交';
    if (state.lastSubmit === 'unchecked') return '本次提交将不会被检查（B 未生效），请改用 A 手动检查';
    if (state.mode === 'A') return 'A 模式下提交不会自动检查；需要时请手动点「检查选中内容」';
    return '尚未触发提交动作';
  }

  /* ---------- B 模式：探测 + 监听 ---------- */
  function isSubmitTarget(node) {
    if (!state.probe || !state.probe.targets) return false;
    for (var i = 0; i < state.probe.targets.length; i++) {
      var t = state.probe.targets[i];
      if (t.el && (t.el === node || (t.el.contains && t.el.contains(node)))) return true;
      if (t.sel && node && node.closest && node.closest(t.sel)) return true;
    }
    return false;
  }
  function onBeforeSubmit(e) {
    var p = state.probe;
    if (!p || !p.ok) { state.lastSubmit = 'unchecked'; setStatus('bad', 'B · 未生效', submitLine()); return; }
    var text = AD.getText(p.editor, p.adapter);
    render(text);
    state.lastSubmit = 'checked';
    if (state.blockOnHit && state.lastHits.length > 0 && e && e.cancelable) {
      e.preventDefault();
      state.lastSubmit = 'blocked';
    }
    setStatus('ok', 'B · 已生效 · 本次提交已完成预检', submitLine());
  }
  function guardClick(e) { if (isSubmitTarget(e.target)) onBeforeSubmit(e); }
  function guardSubmit(e) { onBeforeSubmit(e); }
  function bindGuard() {
    document.addEventListener('click', guardClick, true);
    document.addEventListener('submit', guardSubmit, true);
  }
  function unbindGuard() {
    document.removeEventListener('click', guardClick, true);
    document.removeEventListener('submit', guardSubmit, true);
  }
  function renderTargets(p) {
    targetsRow.textContent = '';
    if (!p || !p.ok) { targetsRow.style.display = 'none'; return; }
    targetsRow.style.display = '';
    var b = el('b', '', '监听到的提交入口（' + p.targets.length + '）：');
    targetsRow.appendChild(b);
    targetsRow.appendChild(document.createTextNode(' ' + p.targets.map(function (t) { return t.label; }).join(' / ')));
    targetsRow.appendChild(document.createTextNode(' '));
    var re = el('button', 'cc-link', '重新探测');
    re.onclick = function () { applyMode('B'); };
    targetsRow.appendChild(re);
    if (p.guessed) targetsRow.appendChild(el('div', '', '注意：当前用通用启发式匹配，可能误判按钮；请核对上面的入口是否真是「发布/提交」。'));
  }

  function applyMode(mode) {
    state.mode = mode === 'B' ? 'B' : 'A';
    try { localStorage.setItem(MODE_KEY, state.mode); } catch (e) {}
    btnA.className = 'cc-mode' + (state.mode === 'A' ? ' on' : '');
    btnB.className = 'cc-mode' + (state.mode === 'B' ? ' on' : '');
    unbindGuard();
    removeBanner();
    state.probe = null;
    renderTargets(null);

    if (state.mode === 'A') {
      state.lastSubmit = 'none';
      setStatus('manual', 'A · 手动模式 · 提交前不会自动检查', submitLine());
      return;
    }

    /* B：先探测，探测不过就明确报不生效，不假装已挂载 */
    var p;
    try { p = AD.probe(); } catch (e) { p = { ok: false, reason: '探测异常：' + e.message, targets: [] }; }
    state.probe = p;
    if (!p.ok) {
      state.lastSubmit = 'unchecked';
      setStatus('bad', 'B · 未生效 · ' + p.reason, submitLine());
      showBanner(p.reason);
      return;
    }
    bindGuard();
    renderTargets(p);
    setStatus('ok', 'B · 已生效 · 监听到 ' + p.targets.length + ' 个提交入口' + (p.guessed ? '（启发式，请核对）' : ''), submitLine());
  }

  /* ---------- 事件 ---------- */
  btnA.onclick = function () { applyMode('A'); };
  btnB.onclick = function () { applyMode('B'); };
  chk.onchange = function () {
    state.blockOnHit = !!chk.checked;
    try { localStorage.setItem(BLOCK_KEY, state.blockOnHit ? '1' : '0'); } catch (e) {}
  };
  /* 改选场景即重算：用户意识到漏选时，改完下拉马上能看到新场景的结果。 */
  marketSel.onchange = function () {
    state.context.market = marketSel.value;
    saveContext();
    if (state.lastText) render(state.lastText, { noSync: true });
  };
  domainSel.onchange = function () {
    state.context.domain = domainSel.value;
    saveContext();
    if (state.lastText) render(state.lastText, { noSync: true });
  };
  btnCheck.onclick = function () { render(getSelectionText(), { scope: 'manual' }); };
  btnAll.onclick = function () { render(getPageText(), { scope: 'manual' }); };

  aiChk.onchange = function () {
    state.useAi = !!aiChk.checked;
    try { localStorage.setItem(AI_KEY, state.useAi ? '1' : '0'); } catch (e) {}
    if (state.useAi && !state.serverUrl) {
      setSync('bad', '已勾选服务端 AI，但还没填服务端地址；当前仍只跑本地明文规则');
    } else if (!state.useAi) {
      setSync('', 'AI 匹配已关闭：只跑本地明文规则');
    } else {
      setSync('', '已勾选服务端 AI：下次检测会请求 /api/check（服务端模型必须已启用）');
    }
  };
  serverInput.onchange = function () {
    state.serverUrl = serverInput.value.trim();
    try { localStorage.setItem(SERVER_KEY, state.serverUrl); } catch (e) {}
    if (!state.serverUrl) {
      state.syncState = 'off';
      setSync('', '未配置服务端：检测记录只存本机 localStorage');
    } else {
      setSync('', '服务端：' + state.serverUrl + '（检测后自动写入）');
    }
  };
  btnPing.onclick = function () {
    var base = serverInput.value.trim().replace(/\/+$/, '');
    if (!base) { setSync('bad', '请先填写服务端地址'); return; }
    if (typeof fetch !== 'function') { setSync('bad', '本环境不支持 fetch'); return; }
    setSync('pending', '正在测试 ' + base + ' …');
    fetch(base + '/api/health').then(function (r) { return r.json(); }).then(function (j) {
      if (!j.ok) throw new Error('health 返回异常');
      setSync('ok', '服务端正常 · v' + j.version + ' · 驱动 ' + j.driver);
    }).catch(function (e) {
      setSync('bad', '服务端不可达：' + (e.message || String(e)));
    });
  };
  document.addEventListener('mouseup', function () {
    var t = getSelectionText();
    if (t && t.length > 1) sel.textContent = '已选中：' + t.slice(0, 180) + (t.length > 180 ? '…' : '');
  });

  /* 供宿主页面 / 扩展调用 */
  window.CrossCheck = window.CrossCheck || {};
  window.CrossCheck.check = function (text) { render(String(text || '')); };
  window.CrossCheck.panel = panel;
  window.CrossCheck.setMode = applyMode;
  window.CrossCheck.probe = function () { return AD.probe(); };
  window.CrossCheck.getStatus = function () {
    return {
      mode: state.mode,
      active: state.mode === 'B' && !!(state.probe && state.probe.ok),
      reason: state.probe ? state.probe.reason : '尚未探测',
      adapter: state.probe && state.probe.adapter ? state.probe.adapter.label : '—',
      targets: state.probe && state.probe.targets ? state.probe.targets.length : 0,
      lastSubmit: state.lastSubmit,
      lastHits: state.lastHits.length,
      blockOnHit: state.blockOnHit,
      market: state.context.market || '未选择',
      domain: state.context.domain || '未选择',
      rulesUsed: state.lastRuleStats ? state.lastRuleStats.used : ruleStats().used,
      rulesTotal: state.lastRuleStats ? state.lastRuleStats.total : RULES.length,
      serverUrl: state.serverUrl || '',
      useAi: state.useAi,
      engine: state.lastEngine,
      modelStatus: state.lastModelStatus,
      hallucinatedIds: state.lastHallucinated.slice(),
      syncState: state.syncState,
      lastRecordId: state.lastRecordId
    };
  };

  /* 插件右键菜单唤起：显示面板 + 渲染 + 标明这次检测的范围。
   * scope: 'selection' = 选中文字；'page' = 本页全部文字。 */
  window.CrossCheck.activate = function (text, scope) {
    panel.style.display = '';
    var t = String(text || '');
    foot.textContent = (scope === 'selection' ? '来源：右键菜单 · 选中文字' : '来源：右键菜单 · 本页全部文字') +
      '（' + t.length + ' 字）· 依据' + (state.context.market || '未选择') + '市场规则 · 提示不是判决 · 最终判断由你做';
    render(t, { scope: scope });
  };
  window.CrossCheck.hide = function () { panel.style.display = 'none'; };

  /* 页面加载一律从 A 起步：不沿用上次残留的 B 模式，不预先跑 probe、
   * 不往宿主页面插「B 未生效」横幅。要演示 B 不生效，由演示页主动调 setMode('B')。
   * 用户之后在面板里手动点 B 仍走 applyMode('B')，探测失败照旧明确提示。 */
  applyMode('A');
})();
