'use strict';
/* 默认规则种子写入器端到端验证（零依赖、离线可跑）。
 * 覆盖：文档往返、Obsidian 写入/不覆盖/路径越界、IMA 写入/去重、HTTP 端点 dryRun 与 confirm。
 * 用法：node server/test/seed-e2e.js */
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const cfgLib = require('../lib/config.js');
const seedLib = require('../lib/rules/seed.js');
const { createRuleEngine } = require('../lib/rules/index.js');
const { createApp } = require('../lib/http.js');
const { parseFrontmatter, toRule } = require('../lib/rules/parse.js');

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
function postJSON(url, body) {
  return fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) })
    .then(async r => ({ status: r.status, j: await r.json() }));
}

(async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-seed-'));
  const rules = seedLib.builtinRules(ROOT);

  /* ---------- 1. Markdown 往返自检 ---------- */
  check('内置规则 6 条', rules.length, 6);
  let roundTripOK = true;
  for (const r of rules) {
    const md = seedLib.assertRoundTrip(r);
    const p = parseFrontmatter(md);
    const c = toRule(p.meta, p.body, { origin: 'check' });
    if (!c.ok || c.rule.id !== r.id || c.rule.signal.join('|') !== r.signal.join('|')) roundTripOK = false;
  }
  check('6 条种子文档均可被解析器读回', roundTripOK, true);
  check('首条文档含三节正文', seedLib.ruleToMarkdown(rules[0]).indexOf('## 相反观点') > 0, true);

  /* ---------- 2. Obsidian 写入 ---------- */
  const vault = path.join(tmp, 'vault');
  fs.mkdirSync(vault, { recursive: true });
  const obsCfg = cfgLib.loadConfig();
  obsCfg.sqlite.path = path.join(tmp, 'obs.db');
  obsCfg.rules.source = 'obsidian';
  obsCfg.rules.obsidian.vaultPath = vault;
  obsCfg.rules.obsidian.ruleGlob = '';
  obsCfg.rules.obsidian.seedFolder = 'SeedRules';

  const obsPreview = await seedLib.seed(obsCfg, {}, ROOT, { dryRun: true, confirm: false });
  check('预览返回 dryRun 标记', obsPreview.dryRun, true);
  check('预览不创建目录', fs.existsSync(path.join(vault, 'SeedRules')), false);
  check('预览给出目标路径', obsPreview.preview.target.indexOf('SeedRules') > 0, true);

  const obsFirst = await seedLib.seed(obsCfg, {}, ROOT, { confirm: true });
  check('Obsidian 写入 6 条', obsFirst.written.length, 6);
  check('Obsidian 跳过 0 条', obsFirst.skipped.length, 0);
  check('种子文件落在 seedFolder', fs.existsSync(path.join(vault, 'SeedRules', 'cc_E01.md')), true);
  const obsEngine = createRuleEngine(obsCfg, {}, ROOT);
  const obsState = await obsEngine.reload();
  check('重载读到 6 条有效规则', obsState.total, 6);
  check('重载来源为 obsidian', obsState.source, 'obsidian');

  const obsSecond = await seedLib.seed(obsCfg, {}, ROOT, { confirm: true });
  check('重复写入不覆盖（跳过 6）', obsSecond.skipped.length, 6);
  check('重复写入不再新增', obsSecond.written.length, 0);

  const badCfg = cfgLib.clone(obsCfg);
  badCfg.rules.obsidian.ruleGlob = '../outside/cc_*.md';
  let traversalBlocked = false;
  try { await seedLib.seed(badCfg, {}, ROOT, { confirm: true }); }
  catch (e) { traversalBlocked = /越出 vault/.test(e.message); }
  check('路径越界被拒绝', traversalBlocked, true);

  let confirmRequired = false;
  try { await seedLib.seed(obsCfg, {}, ROOT, {}); }
  catch (e) { confirmRequired = /confirm/.test(e.message); }
  check('缺少 confirm 被拒绝', confirmRequired, true);

  /* ---------- 3. mock IMA 写入接口 ---------- */
  const calls = { search: 0, importDoc: 0, addKnowledge: 0 };
  let duplicate = false;
  let noteSeq = 0;
  const docs = {};
  const imaServer = http.createServer((req, res) => {
    let raw = '';
    req.on('data', c => { raw += c; });
    req.on('end', () => {
      const body = JSON.parse(raw || '{}');
      const reply = data => {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ code: 0, msg: 'success', data, request_id: 'mock' }));
      };
      if (req.url.endsWith('search_note')) {
        calls.search++;
        if (duplicate) {
          return reply({ search_note_infos: [{ note_book_info: {
            title: String(body.query_info && body.query_info.title || '') + ' · 已存在', note_id: 'existing'
          } }] });
        }
        return reply({ search_note_infos: [] });
      }
      if (req.url.endsWith('import_doc')) {
        calls.importDoc++;
        const id = 'note-' + (++noteSeq);
        docs[id] = String(body.content || '');
        return reply({ note_id: id });
      }
      if (req.url.endsWith('add_knowledge')) {
        calls.addKnowledge++;
        return reply({});
      }
      if (req.url.endsWith('get_knowledge_list')) {
        const list = Object.keys(docs).map((id, i) => ({ media_id: id, title: 'cc_' + rules[i].id + '.md' }));
        return reply({ knowledge_list: list, is_end: true, next_cursor: '' });
      }
      if (req.url.endsWith('get_media_info')) {
        return reply({ media_type: 11, notebook_ext_info: { notebook_id: String(body.media_id) } });
      }
      if (req.url.endsWith('get_doc_content')) {
        return reply({ content: docs[String(body.note_id)] || '' });
      }
      return reply({});
    });
  });
  const imaPort = await listen(imaServer);
  const imaSecrets = { IMA_OPENAPI_CLIENTID: 'cid', IMA_OPENAPI_APIKEY: 'key' };
  const imaCfg = cfgLib.loadConfig();
  imaCfg.sqlite.path = path.join(tmp, 'ima.db');
  imaCfg.rules.source = 'ima';
  imaCfg.rules.ima.baseUrl = 'http://127.0.0.1:' + imaPort;
  imaCfg.rules.ima.knowledgeBaseId = 'kb-test';

  const imaPreview = await seedLib.seed(imaCfg, imaSecrets, ROOT, { dryRun: true, confirm: false });
  check('IMA 预览不调用写入接口', calls.importDoc, 0);
  check('IMA 预览给出目标', imaPreview.preview.target.indexOf('IMA') >= 0, true);

  const imaFirst = await seedLib.seed(imaCfg, imaSecrets, ROOT, { confirm: true });
  check('IMA 写入 6 条', imaFirst.written.length, 6);
  check('IMA 写入失败 0 条', imaFirst.failed.length, 0);
  check('import_doc 调用 6 次', calls.importDoc, 6);
  check('add_knowledge 调用 6 次', calls.addKnowledge, 6);
  const imaEngine = createRuleEngine(imaCfg, imaSecrets, ROOT);
  const imaState = await imaEngine.reload();
  check('IMA 回读 6 条有效规则', imaState.total, 6);
  check('IMA 回读来源为 ima', imaState.source, 'ima');

  duplicate = true;
  const imaSecond = await seedLib.seed(imaCfg, imaSecrets, ROOT, { confirm: true });
  check('IMA 去重跳过 6 条', imaSecond.skipped.length, 6);
  check('IMA 去重后不再建笔记', calls.importDoc, 6);

  /* ---------- 4. HTTP 端点 ---------- */
  process.env.IMA_OPENAPI_CLIENTID = 'cid';
  process.env.IMA_OPENAPI_APIKEY = 'key';
  const app = createApp(imaCfg);
  const port = await listen(app.server);
  const base = 'http://127.0.0.1:' + port;

  const httpPreview = await postJSON(base + '/api/rules/seed', { dryRun: true, confirm: false });
  check('HTTP 预览 200', httpPreview.status, 200);
  check('HTTP 预览无写入', calls.importDoc, 6);

  const httpNoConfirm = await postJSON(base + '/api/rules/seed', {});
  check('HTTP 无 confirm 返回错误', httpNoConfirm.j.ok, false);
  check('HTTP 错误信息指明 confirm', /confirm/.test(httpNoConfirm.j.error), true);

  const httpWrite = await postJSON(base + '/api/rules/seed', { confirm: true });
  check('HTTP 确认写入 200', httpWrite.status, 200);
  check('HTTP 写入全部去重跳过', httpWrite.j.skipped.length, 6);
  check('HTTP 回显重载规则状态', httpWrite.j.rules && httpWrite.j.rules.total, 6);
  await app.close();

  await close(imaServer);
  fs.rmSync(tmp, { recursive: true, force: true });

  console.log('\n种子写入验证：' + pass + ' PASS / ' + fail + ' FAIL');
  process.exitCode = fail ? 1 : 0;
})().catch(e => {
  console.error('测试异常：', e);
  process.exitCode = 1;
});
