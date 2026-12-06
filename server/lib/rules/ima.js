'use strict';
/* IMA 知识库加载器。官方契约（已核 · 官方包源码 + api.md）：
 *   Base https://ima.qq.com  basePath /openapi/wiki/v1  POST + JSON
 *   headers: ima-openapi-clientid / ima-openapi-apikey / ima-openapi-ctx / Content-Type
 *   统一响应 {code, msg, data}，code=0 才算成功
 *   get_knowledge_list(cursor,limit,knowledge_base_id,folder_id?) 分页
 *   get_media_info(media_id) → url_info{url,headers} 或 notebook_ext_info{notebook_id}
 *   POST /openapi/note/v1/get_doc_content {note_id,target_content_format:0} → content
 * 凭证只发 ima.qq.com；取原文时只用官方返回的 url + headers，不复用 IMA 凭证。 */

const { parseFrontmatter, toRule } = require('./parse.js');

function assertAllowedUrl(raw) {
  let u;
  try { u = new URL(String(raw)); } catch (e) { throw new Error('原文 URL 非法：' + raw); }
  if (u.protocol !== 'https:') throw new Error('原文 URL 不是 HTTPS，拒绝携带凭证请求：' + raw);
  const host = u.hostname.toLowerCase();
  if (host !== 'ima.qq.com' && !/\.myqcloud\.com$/.test(host)) {
    throw new Error('原文 URL 域名不在官方白名单（ima.qq.com / *.myqcloud.com）：' + host);
  }
  return u;
}

function createImaClient(cfg, secrets) {
  const base = String((cfg.rules.ima && cfg.rules.ima.baseUrl) || 'https://ima.qq.com').replace(/\/$/, '');
  const timeout = Number((cfg.rules.ima && cfg.rules.ima.timeoutMs) || 15000);
  const skillVersion = String((cfg.rules.ima && cfg.rules.ima.skillVersion) || '1.1.10');
  const clientId = String(secrets.IMA_OPENAPI_CLIENTID || '');
  const apiKey = String(secrets.IMA_OPENAPI_APIKEY || '');
  if (!clientId || !apiKey) throw new Error('IMA 凭证未设置：需要环境变量 IMA_OPENAPI_CLIENTID / IMA_OPENAPI_APIKEY');

  async function post(apiPath, body, options) {
    const opts = options || {};
    const headers = opts.headers || {
      'ima-openapi-clientid': clientId,
      'ima-openapi-apikey': apiKey,
      'ima-openapi-ctx': 'skill_version=' + skillVersion,
      'Content-Type': 'application/json'
    };
    const target = /^https?:\/\//.test(apiPath) ? apiPath : base + '/' + apiPath.replace(/^\//, '');
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeout);
    try {
      const res = await fetch(target, {
        method: 'POST', headers, body: JSON.stringify(body || {}), signal: ctrl.signal
      });
      const text = await res.text();
      let json;
      try { json = JSON.parse(text); }
      catch (e) { throw new Error('IMA 返回不是合法 JSON（HTTP ' + res.status + '）：' + text.slice(0, 200)); }
      if (json.code !== 0) throw new Error('IMA 接口 ' + apiPath + ' 失败：code=' + json.code + ' msg=' + (json.msg || ''));
      return json.data || {};
    } finally { clearTimeout(timer); }
  }

  return { post, base, clientIdConfigured: true };
}

async function loadIma(cfg, secrets) {
  const ima = cfg.rules.ima || {};
  const kbId = String(ima.knowledgeBaseId || '').trim();
  if (!kbId) throw new Error('IMA knowledgeBaseId 未配置');
  const folderId = String(ima.folderId || '').trim();
  const limit = Math.max(1, Math.min(50, Number(ima.pageLimit || 50)));
  const client = createImaClient(cfg, secrets);

  // 1. 分页列出知识条目
  const metas = [];
  let cursor = '';
  let guard = 0;
  while (guard++ < 200) {
    const body = { cursor, limit, knowledge_base_id: kbId };
    if (folderId) body.folder_id = folderId;
    const data = await client.post('openapi/wiki/v1/get_knowledge_list', body);
    const list = Array.isArray(data.knowledge_list) ? data.knowledge_list : [];
    for (const item of list) {
      if (item && item.media_id && item.title) metas.push({ media_id: item.media_id, title: item.title });
    }
    if (data.is_end === true || !data.next_cursor) break;
    cursor = data.next_cursor;
  }

  // 2. 逐条取原文（串行，避免触发频控）
  const rules = [];
  const invalid = [];
  for (const item of metas) {
    let text = '';
    try {
      const info = await client.post('openapi/wiki/v1/get_media_info', { media_id: item.media_id });
      if (Number(info.media_type) === 11 && info.notebook_ext_info && info.notebook_ext_info.notebook_id) {
        const doc = await client.post('openapi/note/v1/get_doc_content', {
          note_id: info.notebook_ext_info.notebook_id,
          target_content_format: 0
        });
        text = String(doc.content || '');
      } else if (info.url_info && info.url_info.url) {
        assertAllowedUrl(info.url_info.url);
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), Number(ima.timeoutMs || 15000));
        try {
          const res = await fetch(info.url_info.url, { headers: info.url_info.headers || {}, signal: ctrl.signal });
          if (!res.ok) throw new Error('HTTP ' + res.status);
          text = await res.text();
        } finally { clearTimeout(timer); }
      } else {
        invalid.push({ id: item.title, reason: 'get_media_info 未返回 url_info 或 notebook_id（官方建议提示用户用 ima 客户端查看原文）' });
        continue;
      }
      const parsed = parseFrontmatter(text);
      const check = toRule(parsed.meta, parsed.body, {
        origin: 'ima', originTitle: item.title, mediaId: item.media_id
      });
      if (!check.ok) {
        invalid.push({ id: check.rule.id || item.title, title: item.title, missing: check.missing });
        continue;
      }
      rules.push(check.rule);
    } catch (e) {
      invalid.push({ id: item.title, title: item.title, reason: e.message });
    }
  }

  return {
    rules, invalid,
    version: 'ima-' + rules.length + 'rules-' + kbId.slice(0, 8),
    source: 'ima',
    detail: 'IMA 知识库 ' + kbId + ' · 条目 ' + metas.length + ' · 有效规则 ' + rules.length + ' 条' +
            (invalid.length ? ' · 待补全 ' + invalid.length + ' 条' : '')
  };
}

module.exports = { loadIma, createImaClient, assertAllowedUrl };
