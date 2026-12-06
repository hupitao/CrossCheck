'use strict';
/*
 * 飞书多维表格驱动。官方原文（2026-12-03 取）：
 * - 新增记录 POST https://open.feishu.cn/open-apis/bitable/v1/apps/:app_token/tables/:table_id/records
 * - 列出记录 GET  同路径，page_size <= 500，返回 data.items[].fields / has_more / page_token
 * - 凭证 POST https://accounts.feishu.cn/oauth/v3/token（grant_type=client_credentials），成功取 access_token
 * - 写接口不支持同一 table 并发（错误码 1254291），故本驱动把写操作串行化
 * 凭证只从环境变量读；错误文本不含 token / secret。
 */
const crypto = require('node:crypto');
const { secrets } = require('../config.js');

function toCell(value, type) {
  if (type === 'datetime') {
    const ms = Date.parse(value);
    if (!Number.isFinite(ms)) throw new Error('日期字段转换失败：' + value);
    return ms;
  }
  if (type === 'number') return Number(value) || 0;
  if (type === 'text') {
    const s = value === undefined || value === null ? '' : String(value);
    return s.slice(0, 8000);
  }
  return String(value);
}

function fromCell(value, type) {
  if (value === null || value === undefined) return type === 'number' ? 0 : '';
  if (type === 'datetime') {
    const n = Number(value);
    return Number.isFinite(n) ? new Date(n).toISOString() : String(value);
  }
  if (type === 'number') return Number(value) || 0;
  if (Array.isArray(value)) return value.map(x => (x && x.text) || String(x)).join('');
  return String(value);
}

function createFeishuStore(cfg) {
  const f = cfg.feishu;
  const fields = f.fields || {};
  const reverse = {};
  for (const [key, spec] of Object.entries(fields)) {
    if (spec && spec.name) reverse[spec.name] = { key, type: spec.type || 'text' };
  }

  let cached = null; // {token, expireAt}
  let writeQueue = Promise.resolve();

  function checkConfig() {
    const s = secrets();
    const missing = [];
    if (!f.appToken) missing.push('feishu.appToken（config.json）');
    if (!f.tableId) missing.push('feishu.tableId（config.json）');
    if (!s.FEISHU_APP_ID) missing.push('环境变量 FEISHU_APP_ID');
    if (!s.FEISHU_APP_SECRET) missing.push('环境变量 FEISHU_APP_SECRET');
    if (missing.length) throw new Error('飞书存储未配置完整：' + missing.join('、'));
  }

  async function getToken() {
    checkConfig();
    if (cached && Date.now() < cached.expireAt) return cached.token;
    const s = secrets();
    const body = new URLSearchParams({
      grant_type: 'client_credentials',
      client_id: s.FEISHU_APP_ID,
      client_secret: s.FEISHU_APP_SECRET
    });
    let res, json;
    try {
      res = await fetch(f.tokenUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded; charset=utf-8' },
        body: body.toString()
      });
      json = await res.json();
    } catch (e) {
      throw new Error('飞书凭证请求失败（网络/解析）：' + e.message);
    }
    if (json.code && json.code !== 0) {
      throw new Error('飞书凭证获取失败 code=' + json.code + ' msg=' + (json.error_description || json.msg || ''));
    }
    const token = json.access_token || json.tenant_access_token;
    if (!token) throw new Error('飞书凭证响应缺少 access_token');
    const expires = Number(json.expires_in || json.expire || 7200);
    cached = { token, expireAt: Date.now() + Math.max(expires - 120, 30) * 1000 };
    return token;
  }

  function apiUrl() {
    return f.baseUrl + '/open-apis/bitable/v1/apps/' + encodeURIComponent(f.appToken) +
      '/tables/' + encodeURIComponent(f.tableId) + '/records';
  }

  async function request(url, options) {
    const token = await getToken();
    const res = await fetch(url, Object.assign({}, options, {
      headers: Object.assign({
        Authorization: 'Bearer ' + token,
        'Content-Type': 'application/json; charset=utf-8'
      }, (options && options.headers) || {})
    }));
    let json;
    try { json = await res.json(); } catch (e) { throw new Error('飞书响应不是 JSON（HTTP ' + res.status + '）'); }
    if (!res.ok || (json.code && json.code !== 0)) {
      throw new Error('飞书接口失败 HTTP ' + res.status + ' code=' + json.code + ' msg=' + (json.msg || ''));
    }
    return json;
  }

  function mapFields(rec) {
    const out = {};
    for (const [key, spec] of Object.entries(fields)) {
      if (!spec || !spec.name || rec[key] === undefined) continue;
      let value = rec[key];
      // 命中列表是对象数组，飞书文本列必须先序列化，不能交给 String()
      if (value !== null && typeof value === 'object') value = JSON.stringify(value);
      out[spec.name] = toCell(value, spec.type || 'text');
    }
    return out;
  }

  function unmapRow(row) {
    const out = {};
    for (const [name, value] of Object.entries(row.fields || {})) {
      const meta = reverse[name];
      if (!meta) continue;
      out[meta.key] = fromCell(value, meta.type);
    }
    let hits = [];
    try { hits = JSON.parse(out.hits || '[]'); } catch (e) { hits = []; }
    return {
      id: out.id || row.record_id || '',
      checkedAt: out.checkedAt || '',
      scope: out.scope || '',
      market: out.market || '',
      domain: out.domain || '',
      rulesUsed: out.rulesUsed || 0,
      rulesTotal: out.rulesTotal || 0,
      ruleVersion: out.ruleVersion || '',
      textLen: out.textLen || 0,
      textExcerpt: out.textExcerpt || '',
      hits,
      operator: out.operator || '',
      receivedAt: out.checkedAt || ''
    };
  }

  return {
    driver: 'feishu',
    describe: () => ({ driver: 'feishu', target: f.appToken + '/' + f.tableId }),
    async append(rec) {
      const clientToken = crypto.randomUUID(); // 官方：uuidv4 幂等键
      const task = writeQueue.then(async () => {
        const json = await request(apiUrl() + '?client_token=' + encodeURIComponent(clientToken), {
          method: 'POST',
          body: JSON.stringify({ fields: mapFields(rec) })
        });
        const d = json.data || {};
        const id = (d.record && d.record.record_id) || d.record_id || rec.id;
        return { id, driver: 'feishu', clientToken };
      });
      writeQueue = task.catch(() => {});
      return task;
    },
    async list(opts) {
      const limit = Math.min(Math.max(Number(opts.limit) || 20, 1), 500);
      const qs = new URLSearchParams({ page_size: String(limit) });
      if (opts.pageToken) qs.set('page_token', String(opts.pageToken));
      const json = await request(apiUrl() + '?' + qs.toString(), { method: 'GET' });
      const d = json.data || {};
      return {
        items: (d.items || []).map(unmapRow),
        total: d.total === undefined ? null : d.total,
        limit,
        offset: 0,
        hasMore: !!d.has_more,
        pageToken: d.page_token || ''
      };
    },
    async test() {
      checkConfig();
      const t0 = Date.now();
      await request(apiUrl() + '?page_size=1', { method: 'GET' }); // 只读，不写测试数据
      return {
        ok: true,
        driver: 'feishu',
        detail: '凭证有效且数据表可读；未写入任何测试记录',
        target: f.appToken + '/' + f.tableId,
        latencyMs: Date.now() - t0
      };
    },
    close() {}
  };
}

module.exports = { createFeishuStore };
