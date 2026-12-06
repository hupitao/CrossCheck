'use strict';
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const cfgLib = require('./config.js');
const { createStore } = require('./store/index.js');
const { createRuleEngine } = require('./rules/index.js');
const { seed } = require('./rules/seed.js');
const { match } = require('./ai/matcher.js');
const { chat } = require('./ai/client.js');

const VERSION = '2.3.0-seed';
const ADMIN_HTML = path.join(cfgLib.SERVER_DIR, 'public', 'admin.html');
const MAX_BODY = 1024 * 1024;

function str(v, max) { return String(v === undefined || v === null ? '' : v).slice(0, max || 200); }

function normalizeRecord(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new Error('请求体必须是 JSON 对象');
  }
  if (!Array.isArray(body.hits)) throw new Error('hits 必须是数组');
  const checkedAt = body.checkedAt ? new Date(body.checkedAt) : new Date();
  if (isNaN(checkedAt.getTime())) throw new Error('checkedAt 不是合法时间');
  return {
    id: str(body.id || crypto.randomUUID(), 200),
    checkedAt: checkedAt.toISOString(),
    scope: str(body.scope, 40),
    market: str(body.market, 80),
    domain: str(body.domain, 80),
    rulesUsed: Number(body.rulesUsed) || 0,
    rulesTotal: Number(body.rulesTotal) || 0,
    ruleVersion: str(body.ruleVersion, 100),
    textLen: Number(body.textLen) || 0,
    textExcerpt: str(body.textExcerpt, 500),
    hits: body.hits.slice(0, 200),
    operator: str(body.operator, 100),
    receivedAt: new Date().toISOString()
  };
}

function originAllowed(origin, list) {
  if (!origin) return true; // 服务端到服务端（curl / 脚本）无 Origin
  if (list.includes('*')) return true;
  return list.some(o => o === origin ||
    (o === 'chrome-extension://*' && /^chrome-extension:\/\//.test(origin)));
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', chunk => {
      raw += chunk;
      if (raw.length > MAX_BODY) {
        reject(new Error('请求体超过 1MB'));
        req.destroy();
      }
    });
    req.on('end', () => {
      if (!raw) return resolve({});
      try { resolve(JSON.parse(raw)); } catch (e) { reject(new Error('请求体不是合法 JSON')); }
    });
    req.on('error', reject);
  });
}

function json(res, status, obj, origin) {
  const headers = {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Vary': 'Origin'
  };
  if (origin) headers['Access-Control-Allow-Origin'] = origin;
  else headers['Access-Control-Allow-Origin'] = '*';
  headers['Access-Control-Allow-Headers'] = 'Content-Type, X-CC-Operator';
  headers['Access-Control-Allow-Methods'] = 'GET, POST, OPTIONS';
  res.writeHead(status, headers);
  res.end(JSON.stringify(obj));
}

function createApp(initialConfig) {
  const state = {
    config: initialConfig,
    store: createStore(initialConfig),
    rules: createRuleEngine(initialConfig, cfgLib.secrets(), cfgLib.SERVER_DIR)
  };
  // 规则源可能联网（IMA）；后台预热，端点里 await 它，不阻塞启动
  let rulesReady = state.rules.reload();

  async function handler(req, res) {
    const u = new URL(req.url, 'http://127.0.0.1');
    const origin = req.headers.origin || '';
    if (!originAllowed(origin, state.config.allowedOrigins)) {
      return json(res, 403, { ok: false, error: 'Origin 不在 allowedOrigins 白名单' }, origin);
    }
    if (req.method === 'OPTIONS') return json(res, 204, {}, origin);

    try {
      // 管理页（同源静态文件，无鉴权，禁止直接暴露公网）
      if (u.pathname === '/' || u.pathname === '/admin' || u.pathname === '/admin.html') {
        const html = fs.readFileSync(ADMIN_HTML, 'utf8');
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
        return res.end(html);
      }

      if (u.pathname === '/api/health' && req.method === 'GET') {
        return json(res, 200, {
          ok: true, version: VERSION, driver: state.store.driver,
          target: state.store.describe().target, time: new Date().toISOString(),
          rules: state.rules.publicState(),
          aiEnabled: !!state.config.ai.enabled,
          aiProvider: state.config.ai.provider
        }, origin);
      }

      /* 规则：按场景筛出的候选卡片 + 加载状态 */
      if (u.pathname === '/api/rules' && req.method === 'GET') {
        await rulesReady;
        const selected = state.rules.getRules({
          market: u.searchParams.get('market') || '',
          domain: u.searchParams.get('domain') || ''
        });
        return json(res, 200, Object.assign({ ok: true }, selected, {
          state: state.rules.publicState()
        }), origin);
      }

      if (u.pathname === '/api/rules/reload' && req.method === 'POST') {
        const s = await state.rules.reload();
        return json(res, 200, { ok: true, rules: s }, origin);
      }

      /* 默认规则种子：dryRun 只预览；真正写入必须显式 confirm=true。
       * 写完立即 reload，并把「有效规则 n 条」回显，避免把接口成功说成规则生效。 */
      if (u.pathname === '/api/rules/seed' && req.method === 'POST') {
        const body = await readBody(req);
        const result = await seed(state.config, cfgLib.secrets(), cfgLib.SERVER_DIR, {
          dryRun: body && body.dryRun === true,
          confirm: body && body.confirm === true
        });
        if (result.dryRun) return json(res, 200, result, origin);
        rulesReady = state.rules.reload();
        const rules = await rulesReady;
        return json(res, 200, Object.assign({}, result, { rules }), origin);
      }

      /* AI 匹配主端点：插件把待检文字 + 场景发来，Server 执行规则筛选和模型匹配 */
      if (u.pathname === '/api/check' && req.method === 'POST') {
        await rulesReady;
        const body = await readBody(req);
        if (!body || typeof body !== 'object') throw new Error('请求体必须是 JSON 对象');
        const input = {
          text: str(body.text, 40000),
          context: {
            market: str(body.context && body.context.market, 80),
            domain: str(body.context && body.context.domain, 80)
          },
          scope: str(body.scope, 40)
        };
        const result = await match(state.config, cfgLib.secrets(), state.rules, input);
        return json(res, 200, Object.assign({ ok: true }, result, {
          scope: input.scope
        }), origin);
      }

      /* 模型连通自检：最小请求，不落库、不改规则 */
      if (u.pathname === '/api/ai/test' && req.method === 'POST') {
        const reply = await chat(state.config, cfgLib.secrets(), [
          { role: 'user', content: '只回复 OK 两个字母，不要其他内容。' }
        ], { maxTokens: 16 });
        return json(res, 200, {
          ok: true, provider: reply.provider, model: reply.model,
          preview: reply.text.slice(0, 80), usage: reply.usage
        }, origin);
      }

      if (u.pathname === '/api/config' && req.method === 'GET') {
        return json(res, 200, { ok: true, config: cfgLib.publicConfig(state.config) }, origin);
      }

      if (u.pathname === '/api/config' && req.method === 'POST') {
        const patch = await readBody(req);
        const next = cfgLib.applyPatch(state.config, patch);
        const newStore = createStore(next); // 先建成功再切换，失败保持原状
        const old = state.store;
        state.config = next;
        state.store = newStore;
        old.close();
        // 规则源/模型配置变了要重建引擎并重新加载
        rulesReady = state.rules.reload();
        await rulesReady;
        const savedPath = cfgLib.saveConfig(next);
        return json(res, 200, {
          ok: true,
          config: cfgLib.publicConfig(next),
          savedTo: savedPath,
          note: '只保存非敏感配置；凭证仍需环境变量，重启后生效'
        }, origin);
      }

      if (u.pathname === '/api/storage/test' && req.method === 'POST') {
        const result = await state.store.test();
        return json(res, result.ok ? 200 : 500, Object.assign({ ok: true }, result), origin);
      }

      if (u.pathname === '/api/records' && req.method === 'POST') {
        const rec = normalizeRecord(await readBody(req));
        const result = await state.store.append(rec);
        return json(res, 200, {
          ok: true, id: result.id, driver: result.driver,
          storedAt: new Date().toISOString(),
          clientToken: result.clientToken || undefined
        }, origin);
      }

      if (u.pathname === '/api/records' && req.method === 'GET') {
        const opts = {
          limit: u.searchParams.get('limit'),
          offset: u.searchParams.get('offset'),
          pageToken: u.searchParams.get('pageToken')
        };
        const result = await state.store.list(opts);
        return json(res, 200, Object.assign({ ok: true }, result), origin);
      }

      return json(res, 404, { ok: false, error: '未知端点：' + req.method + ' ' + u.pathname }, origin);
    } catch (e) {
      return json(res, 500, { ok: false, error: e.message || String(e) }, origin);
    }
  }

  const server = http.createServer((req, res) => { handler(req, res).catch(e => {
    if (!res.headersSent) json(res, 500, { ok: false, error: e.message || String(e) }, req.headers.origin);
  }); });

  return {
    server, state,
    async close() {
      await new Promise(resolve => server.close(resolve));
      state.store.close();
    }
  };
}

module.exports = { createApp, VERSION, normalizeRecord, originAllowed };
