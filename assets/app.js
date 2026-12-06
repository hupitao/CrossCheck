/* CrossCheck v2 · 控制台逻辑
 * 零构建、零外部依赖。本地优先存储；后端能力由 server/ 提供。
 * 安全：所有用户可控文本一律 esc() 后进 DOM，不用 innerHTML 拼接选中内容。
 */
(function () {
  'use strict';

  var STORE_KEY = 'cc.records.v2';
  var D = window.CC_DATA;

  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function readRecords() {
    try {
      var raw = localStorage.getItem(STORE_KEY);
      var arr = raw ? JSON.parse(raw) : [];
      return Array.isArray(arr) ? arr : [];
    } catch (e) { return []; }
  }

  function $(sel) { return document.querySelector(sel); }
  function $$(sel) { return Array.prototype.slice.call(document.querySelectorAll(sel)); }

  /* ---------- 路由：4 组 / 5 项，hash 直达 ---------- */
  var VIEW_NAMES = {
    overview: '概览', records: '检测记录', library: '规则与证据',
    integrations: '集成与挂载', settings: '设置'
  };

  function route() {
    var key = (location.hash || '#overview').slice(1);
    if (!VIEW_NAMES[key]) key = 'overview';
    $$('.view').forEach(function (v) { v.classList.toggle('active', v.getAttribute('data-view') === key); });
    $$('.nav-link').forEach(function (a) { a.classList.toggle('active', a.getAttribute('data-view') === key); });
    $('#crumb-current').textContent = VIEW_NAMES[key];
    if (key === 'overview') renderOverview();
    if (key === 'records') renderRecords();
  }
  window.addEventListener('hashchange', route);

  /* ---------- 概览 ---------- */
  function renderOverview() {
    var r = readRecords();
    var hits = r.filter(function (x) { return x.hitCount > 0; }).length;
    var pending = r.filter(function (x) { return x.verdict === '待定'; }).length;
    $('#overview-metrics').innerHTML =
      metric('累计检测', r.length, '来自检查面板写入的本地记录') +
      metric('有命中', hits, '命中不等于风险成立') +
      metric('待复核', pending, '人判为「待定」的记录');

    var box = $('#overview-recent');
    if (!r.length) {
      box.innerHTML = '<div class="empty">还没有判定记录。去 <a href="inspector/demo-host.html" target="_blank" rel="noopener">检查面板演示</a> 里跑一次，或到「集成与挂载」把面板挂进目标页面。</div>';
      return;
    }
    box.innerHTML = '<table><thead><tr><th>时间</th><th>命中线索</th><th>规则</th><th>人判</th></tr></thead><tbody>' +
      r.slice(-6).reverse().map(function (x) {
        return '<tr><td class="mono">' + esc(x.time) + '</td><td>' + esc(x.excerpt) + '</td><td>' + esc(x.ruleIds) + '</td><td>' + esc(x.verdict) + '</td></tr>';
      }).join('') + '</tbody></table>';
  }

  function metric(label, value, hint) {
    return '<div class="metric"><div class="label">' + esc(label) + '</div><div class="value">' + esc(value) + '</div><div class="hint">' + esc(hint) + '</div></div>';
  }

  /* ---------- 检测记录 ---------- */
  function renderRecords() {
    var r = readRecords();
    $('#records-count').textContent = '共 ' + r.length + ' 条 · 本地存储 · 未连接后端';
    var box = $('#records-area');
    if (!r.length) {
      box.innerHTML = '<div class="empty">暂无记录。空态就是空态，不填假数据充门面。</div>';
      return;
    }
    box.innerHTML = '<table><thead><tr><th>时间</th><th>对象</th><th>命中线索</th><th>规则</th><th>人判</th><th>规则版本</th></tr></thead><tbody>' +
      r.slice().reverse().map(function (x) {
        return '<tr><td class="mono">' + esc(x.time) + '</td><td>' + esc(x.target) + '</td><td>' + esc(x.excerpt) + '</td><td>' + esc(x.ruleIds) + '</td><td>' + esc(x.verdict) + '</td><td class="mono">' + esc(x.version) + '</td></tr>';
      }).join('') + '</tbody></table>';
  }

  $('#btn-clear-records').addEventListener('click', function () {
    if (!confirm('清空本地全部判定记录？此操作不可撤销。')) return;
    localStorage.removeItem(STORE_KEY);
    renderRecords();
  });

  /* ---------- 规则与证据：统一 schema ---------- */
  function renderLibrary() {
    $('#lib-count').textContent = D.ruleCount + ' 条可命中规则 / ' + D.sopCount + ' 类 SOP / ' + D.evidenceCount + ' 条证据卡';
    $('#library-rules').innerHTML = D.rules.map(function (r) {
      return '<div class="rule-card">' +
        '<div class="rule-top"><span class="rule-id">' + esc(r.id) + '</span><span class="rule-type">' + esc(r.type) + '</span>' +
        '<span class="tag ' + (r.checkable ? 'ok' : 'info') + '">' + (r.checkable ? '可核查' : '仅线索') + '</span>' +
        '<span class="tag">' + esc(r.level) + '</span></div>' +
        '<dl class="rule-fields">' +
        '<dt>命中线索</dt><dd>' + esc(r.signal.join(' / ')) + '</dd>' +
        '<dt>为什么</dt><dd>' + esc(r.why) + '</dd>' +
        '<dt>相反观点</dt><dd>' + esc(r.counter) + '</dd>' +
        '<dt>出处</dt><dd>' + esc(r.source) + (r.url ? ' · <a href="' + esc(r.url) + '" target="_blank" rel="noopener">原文</a>' : ' · 本地存档，未附 URL') + '</dd>' +
        '<dt>边界</dt><dd>' + esc(r.boundary) + '</dd>' +
        '</dl></div>';
    }).join('');

    $('#library-sops').innerHTML = D.sops.map(function (s) {
      return '<div class="rule-card"><div class="rule-top"><span class="rule-id">' + esc(s.id) + '</span><span class="rule-type">' + esc(s.title) + '</span>' +
        s.refs.map(function (x) { return '<span class="tag">' + esc(x) + '</span>'; }).join('') + '</div>' +
        '<dl class="rule-fields"><dt>看什么</dt><dd>' + esc(s.watch) + '</dd></dl></div>';
    }).join('');

    var evBox = $('#library-evidence');
    if (evBox && D.evidence) {
      evBox.innerHTML = D.evidence.map(function (e) {
        var noUrl = e.url === '未核实';
        return '<div class="rule-card"><div class="rule-top"><span class="rule-id">' + esc(e.id) + '</span>' +
          '<span class="rule-type">' + esc(e.title) + '</span>' +
          '<span class="tag ' + (noUrl ? '' : 'ok') + '">' + esc(e.level) + '</span>' +
          '<span class="tag info">' + esc(e.impl) + '</span></div>' +
          '<dl class="rule-fields">' +
          '<dt>类别</dt><dd>' + esc(e.category) + '</dd>' +
          '<dt>出处</dt><dd>' + esc(e.source) + '</dd>' +
          '<dt>原文</dt><dd>' + (noUrl ? '未核实 · 不进可核查结果' : '<a href="' + esc(e.url) + '" target="_blank" rel="noopener">打开原文</a>') + '</dd>' +
          '<dt>边界</dt><dd>' + esc(e.note) + '</dd>' +
          '</dl></div>';
      }).join('');
    }
  }

  /* ---------- 集成：自包含书签脚本 ---------- */
  var BOOKMARKLET = [
    'javascript:(function(){',
    'var t=(window.getSelection()||"").toString().trim();',
    'if(!t){alert("CrossCheck：请先选中一段文案再点书签");return;}',
    'var K=[["全额赊销","E01 冒充买方特征（中山市商务局）"],["相似域名","E03 相似域名伪造（商务部通报）"],["No.1","E05 绝对化宣传（景品表示法，二手解读）"],["机翻直接对外","E13 人工编辑需求（Slator 2025）"]];',
    'var h=K.filter(function(x){return t.indexOf(x[0])>=0;});',
    'var b=document.createElement("div");',
    'b.setAttribute("style","position:fixed;z-index:2147483647;right:20px;bottom:20px;width:340px;max-height:70vh;overflow:auto;background:#fff;color:#101828;border:1px solid #e4e7ec;border-radius:8px;padding:16px;font:13px/1.6 system-ui,sans-serif;box-shadow:0 8px 28px rgba(16,24,40,.16)");',
    'var h1=document.createElement("div");h1.textContent="CrossCheck · 提示不是判决";h1.style.fontWeight="600";h1.style.marginBottom="8px";b.appendChild(h1);',
    'var p=document.createElement("div");p.textContent="选中文字：" + t.slice(0,120);p.style.color="#667085";p.style.fontSize="12px";p.style.marginBottom="10px";b.appendChild(p);',
    'var r=document.createElement("div");r.textContent=h.length?("命中 "+h.length+" 条线索：\\n"+h.map(function(x){return x[0]+" → "+x[1];}).join("\\n")):"未命中内置线索。这不等于安全，只说明没匹配到明文规则。";r.style.whiteSpace="pre-wrap";r.style.fontSize="12.5px";b.appendChild(r);',
    'var c=document.createElement("button");c.textContent="关闭";c.style.marginTop="12px";c.style.padding="6px 12px";c.style.cursor="pointer";c.onclick=function(){b.remove();};b.appendChild(c);',
    'document.body.appendChild(b);',
    '})()'
  ].join('');

  $('#btn-bookmarklet').addEventListener('click', function () {
    $('#bookmarklet-snippet').textContent = BOOKMARKLET;
  });
  $('#btn-copy-bookmarklet').addEventListener('click', function () {
    var text = $('#bookmarklet-snippet').textContent;
    if (text.indexOf('javascript:') !== 0) { alert('请先点「生成书签脚本」'); return; }
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(function () { alert('已复制，粘到浏览器书签的网址栏即可'); });
    } else {
      alert('当前环境不支持自动复制，请手动选中上面的代码复制');
    }
  });

  /* ---------- 接入方案：多元 provider（由 assets/providers.js 驱动） ----------
   * 老大 2026-12-03 要求：模型要同时考虑本地/云端，规则库要考虑 Obsidian / IMA / Notion。
   * 这里只渲染「契约 + 字段四栏」；面向作品页不展示接入状态与进度，也不做真实连通。 */
  var P = window.CC_PROVIDERS;
  var PCFG_KEY = 'cc.providers.v2';

  function readProviderCfg() {
    try {
      var o = JSON.parse(localStorage.getItem(PCFG_KEY) || '{}');
      return (o && typeof o === 'object') ? o : {};
    } catch (e) { return {}; }
  }
  function saveProviderCfg(o) {
    try { localStorage.setItem(PCFG_KEY, JSON.stringify(o)); } catch (e) {}
  }
  function pvFieldInput(p, f) {
    var cfg = readProviderCfg()[p.id] || {};
    var v = cfg[f.key] == null ? '' : String(cfg[f.key]);
    if (f.type === 'readonly') return '<span class="mono">' + esc(f.placeholder || '') + '</span>';
    if (f.type === 'select') {
      var opts = String(f.placeholder || '').split('/').map(function (o) {
        return '<option' + (o === v ? ' selected' : '') + '>' + esc(o) + '</option>';
      }).join('');
      return '<select id="pv-' + p.id + '-' + f.key + '">' + opts + '</select>';
    }
    return '<input type="' + (f.type === 'number' ? 'number' : 'text') + '" id="pv-' + p.id + '-' + f.key +
      '" value="' + esc(v) + '" placeholder="' + esc(f.placeholder || '') + '">';
  }
  function pvMeta(p) {
    var bits = [];
    if (p.endpoint) bits.push('<b>端点</b> ' + esc((p.endpoint.method || 'GET') + ' ' + (p.endpoint.default || '') + (p.endpoint.path || '')) + (p.endpoint.basePath ? ' · BasePath ' + esc(p.endpoint.basePath) : ''));
    if (p.auth) bits.push('<b>认证</b> ' + esc(p.auth.type) + (p.auth.headers && p.auth.headers.length ? '（' + esc(p.auth.headers.join(' / ')) + '）' : ''));
    if (p.request) bits.push('<b>请求</b> 必填 ' + esc((p.request.required || []).join(', ') || '无') + ' · 取文本 ' + esc(p.request.responseTextPath || '—'));
    if (p.probe) bits.push('<b>探活</b> ' + esc(p.probe.method + ' ' + p.probe.path) + ' → ' + esc(p.probe.expect));
    if (p.clientPermission && p.clientPermission.why) bits.push('<b>浏览器约束</b> ' + esc(p.clientPermission.why));
    if (p.credentialBoundary) bits.push('<b>凭证边界</b> ' + esc(p.credentialBoundary));
    if (p.permissionNote) bits.push('<b>权限</b> ' + esc(p.permissionNote));
    return bits.join('<br>');
  }
  function pvCard(p) {
    var kind = p.kind === 'local' ? '本地' : p.kind === 'cloud' ? '云端' : '离线';
    var proxy = p.needsProxy ? '需后端代理' : '可直连';
    var head = '<div class="setting-head"><div>字段</div><div>填什么</div><div>不填会怎样</div><div>怎么验证 · 凭证走向</div></div>';
    var rows = (p.fields || []).map(function (f) {
      return '<div class="setting-row">' +
        '<div class="f-label">' + esc(f.label) + (f.required ? '<small>必填</small>' : '<small>可选</small>') + '</div>' +
        '<div class="f-cell"><b>填什么</b>' + pvFieldInput(p, f) + '<div style="margin-top:4px">' + esc(f.what) + '</div></div>' +
        '<div class="f-cell"><b>不填会怎样</b>' + esc(f.miss) + '</div>' +
        '<div class="f-cell"><b>怎么验证生效</b>' + esc(f.verify) + '<div style="margin-top:6px"><b>凭证走向</b>' + esc(f.cred) + '</div></div>' +
        '</div>';
    }).join('');
    var apis = '';
    if (p.apis && p.apis.length) {
      apis = '<div class="provider-apis"><b>官方接口清单</b><br>' + p.apis.map(function (a) {
        return '<span class="mono">' + esc(a.name) + '</span> · 入参 ' + esc(a.body) + ' · 返回 ' + esc(a.back);
      }).join('<br>') + '</div>';
    }
    return '<details class="provider-card" data-provider="' + esc(p.id) + '">' +
      '<summary><span class="provider-name">' + esc(p.label) + '</span>' +
      '<span class="tag">' + esc(kind) + '</span>' +
      '<span class="tag ' + (p.needsProxy ? 'info' : 'ok') + '">' + esc(proxy) + '</span></summary>' +
      '<div class="provider-summary">' + esc(p.summary) + '</div>' +
      '<div class="provider-meta">' + pvMeta(p) + '</div>' + apis +
      '<div class="setting-body">' + head + rows + '</div>' +
      '</details>';
  }
  function renderProviders() {
    var board = $('#provider-board');
    if (!board || !P) return;
    var col = function (title, desc, list) {
      return '<div class="provider-col"><h3>' + esc(title) + '</h3><p>' + esc(desc) + '</p>' +
        list.map(pvCard).join('') + '</div>';
    };
    board.innerHTML =
      '<div class="provider-grid">' +
      col('模型接入 · 本地 / 云端', '本地无 Key，可直连（需扩展 background + host_permissions）；云端一律经后端代理，前端只存「环境变量引用名」。', P.models) +
      col('规则库接入 · 本地 / 云端', '各数据源共用同一份规则字段模板，内置规则库开箱可用。', P.knowledge) +
      '</div>' +
      '<div class="provider-arch"><b>跨库硬约束</b><br>' +
      esc(P.arch.scenarioRule) + '<br>' + esc(P.arch.credentialRule) + '<br>' + esc(P.arch.browserRule) + '<br>' + esc(P.arch.proxyRule) +
      '</div>';
    renderRuleTemplate();
  }
  function renderRuleTemplate() {
    var box = $('#rule-template');
    if (!box || !P) return;
    box.innerHTML = '<p>三种知识库共用同一份字段模板：Markdown frontmatter 键前缀 <code>cc_</code>；Notion 用同名列。' +
      '缺「相反观点 / 边界」的条目不进引擎，不猜不补默认值。</p>' +
      '<pre class="snippet" id="rule-tpl-code">' + esc(P.ruleDocTemplate) + '</pre>' +
      '<button class="btn sm" type="button" id="btn-copy-tpl">复制规则文档模板</button>';
    $('#btn-copy-tpl').addEventListener('click', function () {
      var t = $('#rule-tpl-code').textContent;
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(t).then(function () { alert('已复制，可直接粘进 Obsidian / IMA 笔记'); });
      } else { alert('当前环境不支持自动复制，请手动选中上面的模板复制'); }
    });
  }
  /* ---------- 设置：5 组 + 四栏 ---------- */
  var GROUPS = [
    {
      id: 'data', title: '① 数据与知识库', desc: '管「证据从哪来」。不配也能用离线规则库。',
      rows: [
        { name: '知识库数据源', note: '证据出处白名单', field: '<input type="text" placeholder="留空 = 内置规则库">', what: '数据源地址；留空即只用内置规则', miss: '外部知识库不参与检查，命中范围限于内置条目', verify: '填后由服务端读取该数据源', cred: '无凭证；远程源的令牌只放桥接侧' },
        { name: '证据白名单', note: '内置 · 只读', field: '<span class="mono">内置 · 只读</span>', what: '不需要填，也不允许在界面改', miss: '不影响 —— 白名单是产品根基，默认生效', verify: '在「规则与证据」里核对每条的出处与等级', cred: '不涉及凭证' }
      ]
    },
    {
      id: 'model', title: '② 模型与推理', desc: '模型输出只作候选线索，不构成判定。',
      rows: [
        { name: '模型接入', note: '可选增强，默认关', field: '<input type="text" placeholder="桥接侧端点，留空 = 不启用">', what: '端点地址；模型密钥不填在这里', miss: '不启用模型，只跑明文规则比对 —— 这是默认且可用的状态', verify: '由服务端发起模型匹配并返回候选规则', cred: 'API Key 只在桥接侧环境变量，前端永不保存、永不回显' },
        { name: 'MCP / 工具调用', note: '同一套授权模型', field: '<input type="text" placeholder="留空 = 不启用">', what: '工具服务地址', miss: '不启用外部工具，主流程不受影响', verify: '看权限表里该工具域是否为「已授权」', cred: '逐项授权，未授权的能力连请求都不会发出' }
      ]
    },
    {
      id: 'mount', title: '③ 挂载与落地', desc: '真实场景主入口所在。这一组决定「检查发生在哪」。',
      rows: [
        { name: '注入脚本', note: 'inspector/panel.js', field: '<span class="mono">已提供</span>', what: '把脚本注入 CMS / Listing 后台 / 任意发布页', miss: '没有注入时，只能靠书签脚本，主入口仍在目标页面内', verify: '打开「模拟后台演示」，选中文字看面板是否出现', cred: '不涉及凭证' },
        { name: 'HTTP API', note: 'POST /api/check', field: '<input type="text" placeholder="http://127.0.0.1:8787">', what: '桥接地址；不填即不启用 API 形态', miss: '外部系统无法调用，仅本地面板可用', verify: 'curl 调 /api/check 拿到命中结果，且响应不回显凭证', cred: '会话令牌只存 sessionStorage，关闭标签即失效' },
        { name: '数据落地', note: 'CSV / 飞书 / Webhook', field: '<select><option>仅本地</option><option>CSV</option><option>飞书多维表格</option><option>Webhook</option></select>', what: '判定记录写到哪', miss: '记录只存浏览器本地，换设备看不到', verify: '跑一次检查，去「检测记录」看是否新增一行', cred: '飞书 App Secret 只放服务端，不进前端' }
      ]
    },
    {
      id: 'security', title: '④ 权限与安全', desc: '按能力粒度逐项授权。',
      rows: [
        { name: '权限域', note: '按能力粒度勾选', field: '<span class="mono">逐项授权</span>', what: '勾选允许外发的范围', miss: '未授权的能力不发出任何请求', verify: '核对权限表逐行的授权范围', cred: '凭证清单在桥接侧，前端不保存' },
        { name: '清空连接设置', note: '不可逆', field: '<button class="btn sm" type="button" onclick="alert(\'当前没有可清除的连接配置\')">清空</button>', what: '一键撤销所有连接配置', miss: '不清则保留已有配置', verify: '清完后各配置项恢复默认值', cred: '不涉及凭证外发' }
      ]
    },
    {
      id: 'loop', title: '⑤ 复盘与规则维护', desc: '规则本体不自动改写，反馈只生成变更提案。',
      rows: [
        { name: '变更提案', note: 'PDCA', field: '<span class="mono">人工确认后合并</span>', what: '反馈累计到阈值生成提案', miss: '规则版本随发布更新，不在界面自动改写', verify: '看提案列表与规则版本日志', cred: '不涉及凭证' },
        { name: '规则版本', note: 'autoUpdate:false', field: '<span class="mono">' + (D.version) + '</span>', what: '只读，不可在界面改', miss: '不影响 —— 版本随代码发布', verify: '检测记录里每条都带版本号', cred: '不涉及凭证' }
      ]
    }
  ];

  function renderSettings() {
    $('#settings-groups').innerHTML = GROUPS.map(function (g) {
      var head = '<div class="setting-head"><div>字段</div><div>填什么</div><div>不填会怎样</div><div>怎么验证 · 凭证走向</div></div>';
      var rows = g.rows.map(function (r) {
        return '<div class="setting-row">' +
          '<div class="f-label">' + esc(r.name) + '<small>' + esc(r.note) + '</small></div>' +
          '<div class="f-cell"><b>填什么</b>' + r.field + '<div style="margin-top:4px">' + esc(r.what) + '</div></div>' +
          '<div class="f-cell"><b>不填会怎样</b>' + esc(r.miss) + '</div>' +
          '<div class="f-cell"><b>怎么验证生效</b>' + esc(r.verify) + '<div style="margin-top:6px"><b>凭证走向</b>' + esc(r.cred) + '</div></div>' +
            '</div>';
      }).join('');
      return '<details class="setting-group" ' + (g.id === 'mount' ? 'open' : '') + '>' +
        '<summary>' + esc(g.title) + '</summary>' +
        '<div class="group-desc">' + esc(g.desc) + '</div>' +
        '<div class="setting-body">' + head + rows + '</div></details>';
    }).join('');
  }

  /* ---------- 启动 ---------- */
  renderLibrary();
  renderProviders();
  renderSettings();
  route();
  if (!location.hash) location.hash = '#overview';
})();
