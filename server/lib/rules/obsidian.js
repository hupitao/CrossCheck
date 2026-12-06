'use strict';
/* Obsidian 本地库：vault 就是装 .md 的文件夹（官方无 HTTP API）。
 * 后端读盘；路径必须是服务端已配置的白名单路径，不接受前端传任意路径。 */
const fs = require('node:fs');
const path = require('node:path');
const { parseFrontmatter, toRule } = require('./parse.js');

function walk(dir, out) {
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); }
  catch (e) { throw new Error('读取 vault 目录失败：' + dir + '（' + e.message + '）'); }
  for (const ent of entries) {
    if (ent.name === '.obsidian' || ent.name === '.trash') continue;
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) walk(full, out);
    else if (ent.isFile() && /\.md$/i.test(ent.name)) out.push(full);
  }
  return out;
}

function loadObsidian(cfg) {
  const o = (cfg.rules && cfg.rules.obsidian) || {};
  const vaultPath = String(o.vaultPath || '').trim();
  if (!vaultPath) throw new Error('Obsidian vaultPath 未配置');
  const root = path.resolve(vaultPath);
  if (!fs.existsSync(root) || !fs.statSync(root).isDirectory()) {
    throw new Error('Obsidian vault 路径不存在或不是目录：' + root);
  }
  const glob = String(o.ruleGlob || '').trim();
  let files = walk(root, []);
  if (glob) {
    // 只支持简单前缀/通配符：rules/cc_*.md、cc_*.md、rules/
    const re = new RegExp('^' + glob
      .replace(/[.+^${}()|[\]\\]/g, '\\$&')
      .replace(/\*/g, '.*') + '$', 'i');
    files = files.filter(f => re.test(path.relative(root, f).replace(/\\/g, '/')));
  } else {
    // 没给 glob 时只吃文件名以 cc_ 开头的，避免把整库笔记当规则吞进来
    files = files.filter(f => /^cc_/i.test(path.basename(f)));
  }
  const rules = [];
  const invalid = [];
  for (const f of files) {
    const md = fs.readFileSync(f, 'utf8');
    const parsed = parseFrontmatter(md);
    const origin = { origin: 'obsidian', originFile: path.relative(root, f).replace(/\\/g, '/') };
    const check = toRule(parsed.meta, parsed.body, origin);
    if (!check.ok) { invalid.push({ id: check.rule.id || path.basename(f), file: origin.originFile, missing: check.missing }); continue; }
    rules.push(check.rule);
  }
  return {
    rules, invalid,
    version: 'obsidian-' + files.length + 'files',
    source: 'obsidian',
    detail: 'Obsidian 本地库 ' + root + ' · 扫描 ' + files.length + ' 个 md · 有效 ' + rules.length + ' 条'
  };
}

module.exports = { loadObsidian };
