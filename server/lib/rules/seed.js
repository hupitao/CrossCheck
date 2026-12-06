'use strict';
/* 默认规则种子写入器。
 * 6 条规则的真源仍是 assets/data.js；本文件只把它们转换成 rule-v2 文档，
 * 在用户【显式确认】后写进所选知识库，供测试与起步使用。
 *
 * 官方契约证据（IMA 官方包 ima-skills-1.1.10，本地实物）：
 *   notes/references/api.md:249-255  import_doc：content_format 固定 1（Markdown）+ content 必填
 *   notes/references/api.md:162-166  ImportNoteRsp 只返回 note_id；【无 title 字段】
 *   knowledge-base/SKILL.md:160-169  add_knowledge：media_type=11 + note_info.content_id + knowledge_base_id
 *   notes/references/api.md:100-108  search_note：search_type=0(DOC_TITLE) + start/end 必填
 *   notes/references/api.md:143      get_doc_content 只支持 0=PLAINTEXT；1=MARKDOWN 不支持
 * 未核实：笔记标题由正文首行推断；frontmatter 经纯文本回读是否被原样保留。
 * 因此写完必须 reload 并回显「有效规则 n 条」，不把「调用成功」说成「规则已生效」。
 */
const fs = require('node:fs');
const path = require('node:path');
const { loadBuiltin } = require('./builtin.js');
const { createImaClient } = require('./ima.js');
const { parseFrontmatter, toRule } = require('./parse.js');

const TITLE_PREFIX = 'CC-RULE-';
const DEFAULT_SEED_FOLDER = 'CrossCheckRules';

function builtinRules(serverDir) {
  return loadBuiltin({}, serverDir).rules;
}

/* 极简 frontmatter 标量。含换行 / 行尾注释符 / 双引号就拒绝生成，避免静默篡改规则正文。 */
function scalar(v) {
  const s = String(v === undefined || v === null ? '' : v);
  if (/[\r\n"]/.test(s) || s.indexOf(' #') >= 0) {
    throw new Error('规则字段含换行、双引号或行尾注释符，拒绝写入 frontmatter：' + s.slice(0, 60));
  }
  return '"' + s + '"';
}

function arrayScalar(arr) {
  const list = (Array.isArray(arr) ? arr : []).map(String);
  for (const v of list) {
    if (/[\r\n",，]/.test(v) || v.indexOf(' #') >= 0) {
      throw new Error('规则数组元素含分隔符或注释符，拒绝写入 frontmatter：' + v.slice(0, 60));
    }
  }
  return '[' + list.map(v => '"' + v + '"').join(', ') + ']';
}

function titleFor(rule) {
  return TITLE_PREFIX + String(rule.id) + ' · ' + String(rule.type || '');
}

/* rule-v2 → Markdown（frontmatter + 三节正文）。why/counter/boundary 只放正文，
 * 避免同一内容两处写造成漂移；parse.js 的 toRule 会从 ## 章节取。 */
function ruleToMarkdown(rule) {
  const lines = [
    '---',
    'cc_id: ' + scalar(rule.id),
    'cc_type: ' + scalar(rule.type),
    'cc_signal: ' + arrayScalar(rule.signal),
    'cc_source: ' + scalar(rule.source),
    'cc_url: ' + scalar(rule.url || ''),
    'cc_level: ' + scalar(rule.level),
    'cc_checkable: ' + (rule.checkable === true ? 'true' : 'false'),
    'cc_market: ' + arrayScalar(rule.market),
    'cc_domain: ' + arrayScalar(rule.domain),
    'cc_boundary: ' + scalar(rule.boundary),
    'cc_version: "rule-v2"',
    '---',
    '',
    '# ' + titleFor(rule),
    '',
    '## 为什么',
    String(rule.why || ''),
    '',
    '## 相反观点',
    String(rule.counter || ''),
    '',
    '## 边界',
    String(rule.boundary || ''),
    ''
  ];
  return lines.join('\n');
}

/* 写出的文档必须能被自家解析器读回——写完前先自检，不靠想象。 */
function assertRoundTrip(rule) {
  const md = ruleToMarkdown(rule);
  const parsed = parseFrontmatter(md);
  const check = toRule(parsed.meta, parsed.body, { origin: 'seed-check' });
  if (!check.ok) {
    throw new Error('种子文档自检失败：' + rule.id + ' 缺 ' + check.missing.join('/'));
  }
  if (check.rule.id !== rule.id) throw new Error('种子文档自检失败：id 不一致');
  if (check.rule.signal.join('|') !== (rule.signal || []).join('|')) {
    throw new Error('种子文档自检失败：signal 不一致');
  }
  return md;
}

function obsidianTarget(cfg) {
  const o = (cfg.rules && cfg.rules.obsidian) || {};
  const vaultPath = String(o.vaultPath || '').trim();
  if (!vaultPath) throw new Error('Obsidian vaultPath 未配置，无法写入种子规则');
  const root = path.resolve(vaultPath);
  if (!fs.existsSync(root) || !fs.statSync(root).isDirectory()) {
    throw new Error('Obsidian vault 路径不存在或不是目录：' + root);
  }
  const glob = String(o.ruleGlob || '').trim();
  let dir = String(o.seedFolder || '').trim() || DEFAULT_SEED_FOLDER;
  let prefix = 'cc_';
  if (glob) {
    const norm = glob.replace(/\\/g, '/');
    const parts = norm.split('/');
    const base = parts.pop() || '';
    if (/\*/.test(base) || /\.md$/i.test(base)) {
      dir = parts.join('/') || DEFAULT_SEED_FOLDER;
      const m = base.match(/^([^*]*)\*/);
      if (m) prefix = m[1] || 'cc_';
    } else {
      dir = norm.replace(/\/$/, '');
    }
  }
  const target = path.resolve(root, dir);
  if (target !== root && !target.startsWith(root + path.sep)) {
    throw new Error('种子目标目录越出 vault，拒绝写入：' + dir);
  }
  return { root, dir: path.relative(root, target).replace(/\\/g, '/') || '.', target, prefix };
}

const WARNINGS = [
  'IMA 官方 ImportNoteReq 无 title 字段；笔记标题由正文首行推断［推断］。去重依赖标题搜索，若 IMA 实际改标题方式，重复点击可能产生副本。',
  'IMA 官方 get_doc_content 只支持纯文本（target_content_format=0）；Markdown frontmatter 回读是否被原样保留【未实测】。写入后必须点「重新加载规则」核对有效条数。',
  '种子是测试用的起步样本；正式规则请在知识库里自行维护。写入不会覆盖已有同名文件 / 同名笔记。'
];

function preview(cfg, serverDir) {
  const source = String((cfg.rules && cfg.rules.source) || 'builtin');
  const rules = builtinRules(serverDir);
  let target;
  if (source === 'obsidian') {
    const t = obsidianTarget(cfg);
    target = 'Obsidian vault ' + t.root + ' / ' + t.dir + '（文件名 ' + t.prefix + '<id>.md）';
  } else if (source === 'ima') {
    const kb = String((cfg.rules.ima && cfg.rules.ima.knowledgeBaseId) || '').trim();
    if (!kb) throw new Error('IMA knowledgeBaseId 未配置，无法写入种子规则');
    target = 'IMA 知识库（已配置 ID）· 建笔记后以 media_type=11 关联';
  } else {
    target = '内置规则库：规则已在源码中，无需写入';
  }
  return {
    source,
    count: rules.length,
    target,
    rules: rules.map(r => ({ id: r.id, type: r.type, market: r.market || [], domain: r.domain || [] })),
    sample: ruleToMarkdown(rules[0]),
    warnings: WARNINGS
  };
}

function seedObsidian(cfg, serverDir, rules) {
  const t = obsidianTarget(cfg);
  fs.mkdirSync(t.target, { recursive: true });
  const written = [];
  const skipped = [];
  for (const r of rules) {
    if (!/^[A-Za-z0-9_-]+$/.test(String(r.id))) throw new Error('规则 id 含非法字符，拒绝写文件：' + r.id);
    const file = path.join(t.target, t.prefix + r.id + '.md');
    const md = assertRoundTrip(r);
    try {
      fs.writeFileSync(file, md, { encoding: 'utf8', flag: 'wx' });
      written.push({ id: r.id, file: path.relative(t.root, file).replace(/\\/g, '/') });
    } catch (e) {
      if (e.code === 'EEXIST') skipped.push({ id: r.id, file: path.relative(t.root, file).replace(/\\/g, '/'), reason: '已存在，未覆盖' });
      else throw e;
    }
  }
  return { written, skipped, failed: [], target: t.root + ' / ' + t.dir, warnings: WARNINGS };
}

async function seedIma(cfg, secrets, serverDir, rules) {
  const kbId = String((cfg.rules.ima && cfg.rules.ima.knowledgeBaseId) || '').trim();
  if (!kbId) throw new Error('IMA knowledgeBaseId 未配置，无法写入种子规则');
  const client = createImaClient(cfg, secrets);
  const written = [];
  const skipped = [];
  const failed = [];
  for (const r of rules) {
    const title = titleFor(r);
    const key = TITLE_PREFIX + r.id;
    try {
      const found = await client.post('openapi/note/v1/search_note', {
        search_type: 0, query_info: { title: key }, start: 0, end: 20
      });
      const list = Array.isArray(found && found.search_note_infos) ? found.search_note_infos : [];
      const dup = list.find(x => {
        const t = String((x && x.note_book_info && x.note_book_info.title) || (x && x.title) || '');
        return t ? t.indexOf(key) >= 0 : true; // 标题检索命中但无标题字段时，按命中处理
      });
      if (dup) {
        skipped.push({ id: r.id, reason: '已存在同名笔记（标题搜索命中），未重复创建' });
        continue;
      }
      const md = assertRoundTrip(r);
      const imported = await client.post('openapi/note/v1/import_doc', {
        content_format: 1, content: md
      });
      const noteId = String((imported && imported.note_id) || '');
      if (!noteId) throw new Error('import_doc 未返回 note_id');
      await client.post('openapi/wiki/v1/add_knowledge', {
        media_type: 11,
        note_info: { content_id: noteId },
        title,
        knowledge_base_id: kbId
      });
      written.push({ id: r.id, noteId, title });
    } catch (e) {
      failed.push({ id: r.id, reason: e.message || String(e) });
    }
  }
  return {
    written, skipped, failed,
    target: 'IMA 知识库（已配置 ID）',
    warnings: WARNINGS.concat(failed.length
      ? ['有 ' + failed.length + ' 条写入失败；已创建的笔记无法由本工具回滚，请按失败清单人工核对。'] : [])
  };
}

/* 唯一入口：dryRun 只预览；非 dryRun 必须显式 confirm=true。 */
async function seed(cfg, secrets, serverDir, opts) {
  const o = opts || {};
  if (o.dryRun === true) return { ok: true, dryRun: true, preview: preview(cfg, serverDir) };
  if (o.confirm !== true) throw new Error('必须显式 confirm=true 才允许写入知识库');
  const source = String((cfg.rules && cfg.rules.source) || 'builtin').toLowerCase();
  const rules = builtinRules(serverDir);
  let result;
  if (source === 'obsidian') result = seedObsidian(cfg, serverDir, rules);
  else if (source === 'ima') result = await seedIma(cfg, secrets, serverDir, rules);
  else throw new Error('当前是真源是内置规则库，规则已在源码中；请先选择 IMA 或 Obsidian');
  return Object.assign({ ok: true, dryRun: false, source, count: rules.length }, result);
}

module.exports = {
  seed, preview, ruleToMarkdown, assertRoundTrip,
  builtinRules, titleFor, TITLE_PREFIX, WARNINGS
};
