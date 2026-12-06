'use strict';
/* AI 闭环端到端验证（零依赖、离线可跑）。
 * 用本地 mock HTTP 服务模拟 DeepSeek / 火山方舟 / IMA OpenAPI，
 * 验证：规则加载 → 场景筛选 → prompt → id 白名单 → 回查卡片 → fallback → /api/check。
 * 不验证真实厂商连通（无凭证，未发真实请求）——见 docs/06。
 * 用法：node server/test/ai-e2e.js */
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert');

const ROOT = path.resolve(__dirname, '..');
const cfgLib = require('../lib/config.js');
const { createRuleEngine } = require('../lib/rules/index.js');
const { match } = require('../lib/ai/matcher.js');
const { resolve } = require('../lib/ai/client.js');
const { createApp } = require('../lib/http.js');
const { parseFrontmatter, toRule, filterByContext } = require('../lib/rules/parse.js');

let pass = 0, fail = 0;
function check(name, actual, expected) {
  const ok = (typeof expected === 'function') ? !!expected(actual) : String(actual) === String(expected);
  console.log((ok ? 'PASS ' : 'FAIL ') + name + '  actual=' + JSON.stringify(actual) + (ok ? '' : ' expected=' + String(expected)));
  ok ? pass++ : fail++;
}
function listen(server) {
  return new Promise(res => server.listen(0, '127.0.0.1', () => res(server.address().port)));
}
function close(server) { return new Promise(res => server.close(res)); }
function post(url, body) {
  return fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) })
    .then(r => r.json().then(j => ({ status: r.status, j })));
}
function get(url) { return fetch(url).then(r => r.json()); }

(async () => {
  /* ---------- 1. mock 模型服务（DeepSeek / 火山同一协议） ---------- */
  let modelMode = 'hit';        // hit | hallucinate | empty | badjson | error
  let lastModelBody = null;
  const modelServer = http.createServer((req, res) => {
    let raw = '';
    req.on('data', c => { raw += c; });
    req.on('end', () => {
      lastModelBody = JSON.parse(raw || '{}');
      if (modelMode === 'error') {
        res.writeHead(401, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ error: { message: 'invalid api key' } }));
      }
      let content;
      if (modelMode === 'badjson') content = '不是 JSON';
      else if (modelMode === 'empty') content = JSON.stringify({ hits: [] });
      else if (modelMode === 'hallucinate') content = JSON.stringify({ hits: [
        { ruleId: 'E01', reason: '出现全额赊销', confidence: 0.9 },
        { ruleId: 'E99', reason: '我编的一条', confidence: 0.99 }
      ] });
      else content = JSON.stringify({ hits: [
        { ruleId: 'E01', reason: '出现全额赊销与相似域名', confidence: 0.86 }
      ] });
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        id: 'chatcmpl-mock', model: lastModelBody.model,
        choices: [{ finish_reason: 'stop', message: { role: 'assistant', content } }],
        usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 }
      }));
    });
  });
  const modelPort = await listen(modelServer);

  /* ---------- 2. mock IMA 知识库 ---------- */
  const ruleDoc = [
    '---',
    'cc_id: E01',
    'cc_type: 贸易风险 · 冒充海外买方',
    'cc_signal: [全额赊销, 相似域名]',
    'cc_level: 已核 · 官方原文',
    'cc_source: 测试机构',
    'cc_market: [美国]',
    'cc_domain: [合同]',
    'cc_checkable: true',
    'cc_boundary: 只提示不判决。',
    'cc_version: rule-v2',
    '---',
    '',
    '## 为什么',
    '组合出现时应人工复核。',
    '',
    '## 相反观点',
    '单项特征也可能是正常客户。',
    '',
    '## 边界',
    '不判决、不阻断。'
  ].join('\n');
  let imaMode = 'ok';
  const imaServer = http.createServer((req, res) => {
    let raw = '';
    req.on('data', c => { raw += c; });
    req.on('end', () => {
      const body = JSON.parse(raw || '{}');
      const reply = (data) => {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ code: 0, msg: 'success', data, request_id: 'mock' }));
      };
      if (imaMode === 'authfail') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ code: 20004, msg: 'apiKey 鉴权失败', data: {} }));
      }
      if (req.url.endsWith('get_knowledge_list')) {
        return reply({ knowledge_list: [{ media_id: 'm1', title: 'cc_E01.md' }], is_end: true, next_cursor: '' });
      }
      if (req.url.endsWith('get_media_info')) {
        return reply({ media_type: 11, notebook_ext_info: { notebook_id: 'n1' } });
      }
      if (req.url.endsWith('get_doc_content')) {
        return reply({ content: ruleDoc });
      }
      return reply({});
    });
  });
  const imaPort = await listen(imaServer);

  /* ---------- 3. parser / frontmatter 解析 ---------- */
  const parsed = parseFrontmatter(ruleDoc);
  const conv = toRule(parsed.meta, parsed.body, { origin: 'ima' });
  check('frontmatter 解析出 cc_id', parsed.meta.cc_id, 'E01');
  check('cc_signal 数组解析', Array.isArray(parsed.meta.cc_signal) && parsed.meta.cc_signal.length, 2);
  check('rule-v2 必填齐全', conv.ok, true);
  check('正文相反观点落入 counter', conv.rule.counter.indexOf('单项特征') >= 0, true);
  check('市场标签解析', conv.rule.market[0], '美国');
  const missing = toRule({ cc_id: 'X1', cc_type: 't', cc_signal: ['a'], cc_source: 's', cc_level: 'l' }, '', {});
  check('缺 counter/boundary 拒绝进引擎', missing.ok, false);

  /* ---------- 4. builtin 规则引擎 ---------- */
  const cfg = cfgLib.loadConfig();
  const secrets = cfgLib.secrets();
  const engine = createRuleEngine(cfg, secrets, ROOT);
  const loaded = await engine.reload();
  check('内置规则加载 6 条', loaded.total, 6);
  check('内置规则版本来自 data.js', loaded.version, 'v2.1.0-full-evidence');
  const scoped = engine.getRules({ market: '美国', domain: '通用/未分类' });
  check('美国场景参与 6 条', scoped.used, 6);

  /* ---------- 5. 模型匹配闭环 ---------- */
  const aiCfg = cfgLib.clone(cfg);
  aiCfg.ai.enabled = true;
  aiCfg.ai.provider = 'openai-compatible';
  aiCfg.ai.baseUrl = 'http://127.0.0.1:' + modelPort + '/v1';
  aiCfg.ai.model = 'mock-model';
  aiCfg.ai.apiKeyRef = 'OPENAI_API_KEY';
  process.env.OPENAI_API_KEY = 'test-key';   // createApp 内部走 cfgLib.secrets()
  const aiSecrets = cfgLib.secrets();
  const text = '对方要求全额赊销，且发件人是相似域名。';

  modelMode = 'hit';
  const hit = await match(aiCfg, aiSecrets, engine, { text, context: { market: '美国', domain: '通用/未分类' } });
  check('AI 命中 1 条', hit.hits.length, 1);
  check('engine=ai', hit.engine, 'ai');
  check('模型状态写明生效与模型名', hit.modelStatus.indexOf('生效') >= 0 && hit.modelStatus.indexOf('mock-model') >= 0, true);
  check('回查卡片正文来自知识库', hit.hits[0].source.indexOf('中山市商务局') >= 0, true);
  check('模型给的理由被保留', hit.hits[0].sourceHint.indexOf('全额赊销') >= 0, true);
  check('prompt 带 system 约束', lastModelBody.messages[0].content.indexOf('ruleId 必须逐字来自给定卡片') >= 0, true);
  check('prompt 带 why/counter/boundary', lastModelBody.messages[1].content.indexOf('边界=') >= 0, true);
  check('自定义网关默认不开 json_object', lastModelBody.response_format, undefined);
  check('usage 被记录', hit.usage.total_tokens, 15);
  // DeepSeek 官方支持 json_object：预设应开启；火山默认不开
  const dsCfg = cfgLib.clone(aiCfg);
  dsCfg.ai.provider = 'deepseek'; dsCfg.ai.model = ''; dsCfg.ai.baseUrl = ''; dsCfg.ai.jsonMode = null;
  const dsSecrets = Object.assign(cfgLib.secrets(), { DEEPSEEK_API_KEY: 'test-key' });
  const dsResolved = resolve(dsCfg, dsSecrets);
  check('DeepSeek 默认开启 json_object', dsResolved.jsonMode, true);
  check('DeepSeek 官方模型名 deepseek-flash', dsResolved.model, 'deepseek-flash');
  check('DeepSeek base URL 官方默认', dsResolved.baseUrl, 'https://api.deepseek.com');
  const arkCfg = cfgLib.clone(aiCfg);
  arkCfg.ai.provider = 'ark'; arkCfg.ai.model = ''; arkCfg.ai.baseUrl = ''; arkCfg.ai.jsonMode = null;
  const arkResolved = resolve(arkCfg, Object.assign(cfgLib.secrets(), { ARK_API_KEY: 'k' }));
  check('火山 base URL 官方默认', arkResolved.baseUrl, 'https://ark.cn-beijing.volces.com/api/v3');
  check('火山默认不开 json_object', arkResolved.jsonMode, false);

  modelMode = 'hallucinate';
  const hal = await match(aiCfg, aiSecrets, engine, { text, context: { market: '美国', domain: '通用/未分类' } });
  check('幻觉 id 被丢弃', hal.hallucinatedIds.join(','), 'E99');
  check('有效 id 仍保留', hal.hits.length, 1);
  check('幻觉 id 不进卡片', hal.hits.some(r => r.id === 'E99'), false);

  modelMode = 'badjson';
  const bad = await match(aiCfg, aiSecrets, engine, { text, context: { market: '美国', domain: '通用/未分类' } });
  check('坏 JSON 退回明文', bad.engine, 'lexical');
  // 明文兜底是子串匹配：E01(全额赊销/相似域名) + E02(赊销) + E03(相似域名) 共 3 条
  check('退回后明文命中 3 条', bad.hits.length, 3);
  check('失败原因写明未生效', bad.modelStatus.indexOf('未生效') >= 0, true);

  modelMode = 'error';
  const err = await match(aiCfg, aiSecrets, engine, { text, context: { market: '美国', domain: '通用/未分类' } });
  check('401 退回明文', err.engine, 'lexical');
  check('401 原因可见', err.modelStatus.indexOf('invalid api key') >= 0, true);

  modelMode = 'empty';
  const empty = await match(aiCfg, aiSecrets, engine, { text, context: { market: '美国', domain: '通用/未分类' } });
  check('空命中是正常 AI 结果', empty.engine, 'ai');
  check('空命中 hits=0', empty.hits.length, 0);

  const off = await match(cfg, secrets, engine, { text, context: { market: '美国', domain: '通用/未分类' } });
  check('AI 关闭时 engine=lexical', off.engine, 'lexical');
  check('AI 关闭时状态明示', off.modelStatus.indexOf('未启用') >= 0, true);

  /* ---------- 6. /api/check 端到端 ---------- */
  const appCfg = cfgLib.clone(aiCfg);
  appCfg.port = 0;
  const app = createApp(appCfg);
  const appPort = await listen(app.server);
  const chk = await post('http://127.0.0.1:' + appPort + '/api/check', {
    text, context: { market: '美国', domain: '通用/未分类' }, scope: 'selection'
  });
  check('/api/check 返回 ok', chk.j.ok, true);
  check('/api/check engine=ai', chk.j.engine, 'ai');
  check('/api/check 回显市场', chk.j.context.market, '美国');
  check('/api/check 带参与规则数', chk.j.rulesUsed, 6);
  check('/api/check scope 回显', chk.j.scope, 'selection');
  const rulesApi = await get('http://127.0.0.1:' + appPort + '/api/rules?market=%E4%B8%AD%E4%B8%9C&domain=%E9%80%9A%E7%94%A8%2F%E6%9C%AA%E5%88%86%E7%B1%BB');
  check('/api/rules 按场景返回', rulesApi.ok, true);
  check('/api/rules 带规则版本', rulesApi.state.version, 'v2.1.0-full-evidence');
  const health = await get('http://127.0.0.1:' + appPort + '/api/health');
  check('/api/health 带规则状态', health.rules.total, 6);
  check('/api/health 带 AI 状态', health.aiEnabled, true);

  /* ---------- 7. IMA 规则源（mock 官方接口） ---------- */
  const imaCfg = cfgLib.clone(aiCfg);
  imaCfg.rules.source = 'ima';
  imaCfg.rules.ima.baseUrl = 'http://127.0.0.1:' + imaPort;
  imaCfg.rules.ima.knowledgeBaseId = 'kb-test';
  const imaSecrets = Object.assign({}, aiSecrets, {
    IMA_OPENAPI_CLIENTID: 'cid', IMA_OPENAPI_APIKEY: 'key'
  });
  const imaEngine = createRuleEngine(imaCfg, imaSecrets, ROOT);
  const imaLoaded = await imaEngine.reload();
  check('IMA 加载 1 条规则', imaLoaded.total, 1);
  check('IMA 规则 id 正确', imaEngine.rawRules[0].id, 'E01');
  check('IMA 规则带来源', imaEngine.rawRules[0].origin, 'ima');
  check('IMA 规则带市场标签', imaEngine.rawRules[0].market[0], '美国');
  const imaScoped = imaEngine.getRules({ market: '德国', domain: '合同' });
  check('IMA 德国场景排除美国规则', imaScoped.used, 0);
  const imaScopedUS = imaEngine.getRules({ market: '美国', domain: '合同' });
  check('IMA 美国+合同场景命中', imaScopedUS.used, 1);

  imaMode = 'authfail';
  const imaBad = createRuleEngine(imaCfg, imaSecrets, ROOT);
  const imaBadLoaded = await imaBad.reload();
  check('IMA 鉴权失败写 lastError', imaBadLoaded.lastError.indexOf('apiKey 鉴权失败') >= 0, true);
  check('IMA 失败退回内置规则', imaBadLoaded.total, 6);

  /* ---------- 8. Obsidian 本地库（临时 vault） ---------- */
  const vault = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-vault-'));
  fs.mkdirSync(path.join(vault, 'rules'));
  fs.writeFileSync(path.join(vault, 'rules', 'cc_E01.md'), ruleDoc, 'utf8');
  fs.writeFileSync(path.join(vault, 'rules', 'cc_bad.md'), '---\ncc_id: BAD\n---\n## 为什么\nx\n', 'utf8');
  fs.writeFileSync(path.join(vault, 'notes.md'), '这是普通笔记，不是规则', 'utf8');
  const obsCfg = cfgLib.clone(aiCfg);
  obsCfg.rules.source = 'obsidian';
  obsCfg.rules.obsidian.vaultPath = vault;
  obsCfg.rules.obsidian.ruleGlob = 'rules/cc_*.md';
  const obsEngine = createRuleEngine(obsCfg, secrets, ROOT);
  const obsLoaded = await obsEngine.reload();
  check('Obsidian 加载 1 条有效规则', obsLoaded.total, 1);
  check('Obsidian 拒绝缺字段规则', obsLoaded.invalid.length, 1);
  check('Obsidian 规则带来源文件', obsEngine.rawRules[0].originFile, 'rules/cc_E01.md');
  check('Obsidian 不吞普通笔记', obsLoaded.detail.indexOf('扫描 2 个 md') >= 0, true);

  await app.close();
  await close(modelServer);
  await close(imaServer);
  fs.rmSync(vault, { recursive: true, force: true });
  console.log('\n合计 PASS=' + pass + ' FAIL=' + fail);
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
