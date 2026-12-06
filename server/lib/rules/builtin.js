'use strict';
/* 内置规则库：直接执行 assets/data.js 取 window.CC_DATA.rules，
 * 不在 server/ 复制一份规则——避免两处真源漂移。
 * data.js 是纯赋值脚本，无 DOM 依赖，放 sandbox 里执行即可。 */
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { validateRule } = require('./parse.js');

function loadBuiltin(cfg, serverDir) {
  const file = path.resolve(serverDir, '..', 'assets', 'data.js');
  const sandbox = { window: {} };
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(file, 'utf8'), sandbox, { filename: file });
  const data = sandbox.window.CC_DATA || {};
  const raw = Array.isArray(data.rules) ? data.rules : [];
  const rules = [];
  const invalid = [];
  raw.forEach(r => {
    const check = validateRule(r);
    if (!check.ok) { invalid.push({ id: r && r.id, missing: check.missing }); return; }
    rules.push(Object.assign({}, r, {
      market: Array.isArray(r.market) ? r.market : [],
      domain: Array.isArray(r.domain) ? r.domain : [],
      origin: 'builtin'
    }));
  });
  return {
    rules,
    invalid,
    version: data.version || 'builtin-unknown',
    source: 'builtin',
    detail: '内置规则库（assets/data.js）· ' + rules.length + ' 条可命中规则'
  };
}

module.exports = { loadBuiltin };
