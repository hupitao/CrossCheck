#!/usr/bin/env node
/* CrossCheck v2 · 共享核心同步脚本（零依赖，只用 Node 内置模块）
 *
 * 背景：extension/ 里的 data / adapters / panel 是 inspector/ 与 assets/ 的逐字副本。
 *      手工 cp 容易漂移，本脚本把「唯一真源 → 副本」固定下来。
 *
 * 用法：
 *   node tools/sync-core.js            同步（写文件）
 *   node tools/sync-core.js --check    只校验，不写；不一致时退出码 1（提交前跑）
 *
 * 见 docs/04_项目结构与Git方案.md。
 */
'use strict';
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const CHECK = process.argv.indexOf('--check') >= 0;

/* 唯一真源 → 扩展副本。providers.js 同步但当前未在 manifest 加载（扩展侧预留）。 */
const PAIRS = [
  ['assets/data.js',      'extension/data.js'],
  ['assets/providers.js', 'extension/providers.js'],
  ['inspector/adapters.js', 'extension/adapters.js'],
  ['inspector/panel.js',    'extension/panel.js']
];

function read(rel) {
  const p = path.join(ROOT, rel);
  if (!fs.existsSync(p)) return null;
  return fs.readFileSync(p, 'utf8');
}

let bad = 0;
const report = [];

PAIRS.forEach(function (pair) {
  const src = pair[0], dst = pair[1];
  const a = read(src);
  if (a === null) {
    report.push('  MISS  源文件不存在: ' + src);
    bad++;
    return;
  }
  const b = read(dst);
  if (b === a) {
    report.push('  OK    ' + dst + '  与 ' + src + ' 一致');
    return;
  }
  if (CHECK) {
    report.push('  DIFF  ' + dst + '  与 ' + src + ' 不一致（需跑同步）');
    bad++;
  } else {
    fs.mkdirSync(path.dirname(path.join(ROOT, dst)), { recursive: true });
    fs.writeFileSync(path.join(ROOT, dst), a, 'utf8');
    report.push('  SYNC  ' + src + ' → ' + dst);
  }
});

console.log('共享核心' + (CHECK ? '校验' : '同步') + '：' + PAIRS.length + ' 对');
report.forEach(function (r) { console.log(r); });
if (bad) {
  console.error('\n' + (CHECK ? '校验失败' : '同步失败') + '：' + bad + ' 项');
  process.exit(1);
}
console.log('\n全部一致 ✓');
