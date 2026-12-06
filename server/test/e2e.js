'use strict';
/*
 * 零依赖端到端测试：SQLite 真落库 + 飞书驱动用本地模拟服务验字段映射/凭证/幂等键。
 * 跑法：node server/test/e2e.js
 * 不联外网、不写真实 config.json、不留测试数据。
 */
const os = require('node:os');
const path = require('node:path');
const fs = require('node:fs');
const http = require('node:http');
const assert = require('node:assert/strict');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-e2e-'));
process.env.CC_CONFIG = path.join(TMP, 'config.json');
process.env.FEISHU_APP_ID = 'cli_test_only';
process.env.FEISHU_APP_SECRET = 'secret_test_only';

const cfgLib = require('../lib/config.js');
const { createApp } = require('../lib/http.js');

const seen = { create: [], token: 0, list: 0 };
let mockBase = '';

const mock = http.createServer((req, res) => {
  const u = new URL(req.url, mockBase);
  let body = '';
  req.on('data', c => { body += c; });
  req.on('end', () => {
    const json = (code, obj) => {
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify(Object.assign({ code, msg: code === 0 ? 'success' : 'mock error' }, obj)));
    };
    if (u.pathname === '/oauth/v3/token') {
      seen.token++;
      assert.equal(req.method, 'POST');
      assert.ok(body.includes('grant_type=client_credentials'));
      assert.ok(body.includes('secret_test_only'));
      return json(0, { access_token: 'mock.jwt.token', expires_in: 7200, token_type: 'Bearer' });
    }
    const m = u.pathname.match(/^\/open-apis\/bitable\/v1\/apps\/([^/]+)\/tables\/([^/]+)\/records$/);
    if (m) {
      if (m[1] === 'wrong') return json(1254003, {});
      assert.equal(req.headers.authorization, 'Bearer mock.jwt.token');
      if (req.method === 'GET') {
        seen.list++;
        return json(0, { data: {
          has_more: false, total: 1,
          items: [{ record_id: 'recMock1', fields: {
            '记录ID': 'recMock1', '检测时间': Date.parse('2026-12-03T10:00:00.000Z'),
            '目标市场': '美国', '内容类型': '营销文案', '检测范围': 'selection',
            '参与规则数': 3, '规则总数': 6, '命中规则': '[{"id":"E01"}]',
            '文本字数': 42, '文本摘录': 'sample', '规则版本': 'v2', '操作人': 'tester'
          } }]
        } });
      }
      if (req.method === 'POST') {
        const payload = JSON.parse(body);
        seen.create.push({ fields: payload.fields, clientToken: u.searchParams.get('client_token') });
        return json(0, { data: { record: { record_id: 'recMock1' } } });
      }
    }
    json(1254000, {});
  });
});

function listen(server) {
  return new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(server.address().port)));
}
function req(base, p, method, body) {
  return fetch(base + p, {
    method: method || 'GET',
    headers: { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body)
  }).then(async r => ({ status: r.status, json: await r.json() }));
}

(async () => {
  const results = [];
  function check(name, fn) { fn(); results.push('PASS ' + name); }

  const mockPort = await listen(mock);
  mockBase = 'http://127.0.0.1:' + mockPort;

  const base = cfgLib.loadConfig();
  const sqliteCfg = cfgLib.applyPatch(base, { sqlite: { path: path.join(TMP, 'crosscheck.db') } });
  const app = createApp(sqliteCfg);
  const port = await listen(app.server);
  const apiBase = 'http://127.0.0.1:' + port;

  let r = await req(apiBase, '/api/health');
  check('health 返回 sqlite 驱动', () => {
    assert.equal(r.status, 200);
    assert.equal(r.json.driver, 'sqlite');
    assert.equal(r.json.ok, true);
  });

  const sample = {
    checkedAt: '2026-12-03T10:00:00.000Z', scope: 'selection', market: '美国',
    domain: '营销文案', rulesUsed: 3, rulesTotal: 6, ruleVersion: 'v2',
    textLen: 42, textExcerpt: 'sample', hits: [{ id: 'E01', level: '已核' }], operator: 'tester'
  };
  r = await req(apiBase, '/api/records', 'POST', sample);
  check('SQLite 写入返回 id', () => {
    assert.equal(r.status, 200);
    assert.equal(r.json.ok, true);
    assert.equal(r.json.driver, 'sqlite');
    assert.ok(r.json.id);
  });

  r = await req(apiBase, '/api/records?limit=10');
  check('SQLite 读回记录字段完整', () => {
    assert.equal(r.json.total, 1);
    assert.equal(r.json.items[0].market, '美国');
    assert.equal(r.json.items[0].hits[0].id, 'E01');
    assert.equal(r.json.items[0].rulesUsed, 3);
  });

  r = await req(apiBase, '/api/storage/test', 'POST', {});
  check('SQLite 测试连接只读成功', () => assert.equal(r.json.ok, true));

  r = await req(apiBase, '/api/config');
  check('配置接口不回显凭证', () => {
    assert.equal(r.json.config.feishu.credentialConfigured, true);
    assert.ok(!JSON.stringify(r.json).includes('secret_test_only'));
  });

  // 切到飞书（本机模拟服务）
  r = await req(apiBase, '/api/config', 'POST', {
    storage: { driver: 'feishu' },
    feishu: { appToken: 'appTest', tableId: 'tblTest', baseUrl: mockBase, tokenUrl: mockBase + '/oauth/v3/token' }
  });
  check('切换到飞书驱动成功', () => {
    assert.equal(r.status, 200);
    assert.equal(r.json.config.storage.driver, 'feishu');
  });

  r = await req(apiBase, '/api/storage/test', 'POST', {});
  check('飞书测试连接走只读列出接口', () => {
    assert.equal(r.json.ok, true);
    assert.equal(seen.list, 1);
    assert.equal(seen.create.length, 0);
  });

  r = await req(apiBase, '/api/records', 'POST', sample);
  check('飞书写入返回远端 record_id', () => {
    assert.equal(r.json.id, 'recMock1');
    assert.equal(seen.create.length, 1);
  });

  check('飞书字段按声明类型转换且带幂等键', () => {
    const c = seen.create[0];
    assert.equal(typeof c.fields['检测时间'], 'number');
    assert.equal(typeof c.fields['参与规则数'], 'number');
    assert.equal(c.fields['目标市场'], '美国');
    assert.equal(typeof c.fields['命中规则'], 'string');
    assert.equal(JSON.parse(c.fields['命中规则'])[0].id, 'E01');
    assert.match(c.clientToken, /^[0-9a-f-]{36}$/);
  });

  r = await req(apiBase, '/api/config', 'POST', { feishu: { appToken: 'wrong' } });
  r = await req(apiBase, '/api/storage/test', 'POST', {});
  check('飞书失败如实报错且不泄露凭证', () => {
    assert.equal(r.status, 500);
    assert.equal(r.json.ok, false);
    assert.match(r.json.error, /1254003/);
    assert.ok(!r.json.error.includes('secret_test_only'));
  });

  await app.close();
  await new Promise(resolve => mock.close(resolve));
  fs.rmSync(TMP, { recursive: true, force: true });

  console.log(results.join('\n'));
  console.log('E2E ' + results.length + '/' + results.length + ' PASS');
})().catch(e => { console.error('E2E FAIL', e); process.exit(1); });
