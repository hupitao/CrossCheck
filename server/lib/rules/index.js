'use strict';
/* 规则源统一入口：getRules(context) 的唯一实现。
 * 今天 = 按 market/domain 元数据过滤（轻量检索，不建向量库）。
 * 规则多了要升级 top-k 检索时，只换本文件内部，prompt / 模型 / 插件都不用动。 */
const { loadBuiltin } = require('./builtin.js');
const { loadObsidian } = require('./obsidian.js');
const { loadIma } = require('./ima.js');
const { filterByContext, compactRule } = require('./parse.js');

function createRuleEngine(cfg, secrets, serverDir) {
  const state = {
    source: '',
    rules: [],
    invalid: [],
    version: '',
    detail: '',
    loadedAt: '',
    lastError: ''
  };

  async function reload() {
    const source = String((cfg.rules && cfg.rules.source) || 'builtin').toLowerCase();
    let result;
    try {
      if (source === 'obsidian') result = loadObsidian(cfg);
      else if (source === 'ima') result = await loadIma(cfg, secrets);
      else result = loadBuiltin(cfg, serverDir);
      state.source = result.source;
      state.rules = result.rules || [];
      state.invalid = result.invalid || [];
      state.version = result.version || '';
      state.detail = result.detail || '';
      state.loadedAt = new Date().toISOString();
      state.lastError = '';
    } catch (e) {
      // 不静默失败：保留旧规则，但把错误写明，前端会显示「知识库未生效」
      state.lastError = e.message || String(e);
      if (!state.rules.length) {
        const fallback = loadBuiltin(cfg, serverDir);
        state.rules = fallback.rules;
        state.version = fallback.version;
        state.source = 'builtin';
        state.detail = '知识库加载失败，已退回内置规则：' + state.lastError;
      }
    }
    return publicState();
  }

  function publicState() {
    return {
      source: state.source,
      version: state.version,
      detail: state.detail,
      loadedAt: state.loadedAt,
      lastError: state.lastError,
      total: state.rules.length,
      invalid: state.invalid.slice(0, 50)
    };
  }

  /* 核心接口：按 context 返回候选规则卡片 */
  function getRules(context) {
    const filtered = filterByContext(state.rules, context);
    return {
      rules: filtered.rules.map(compactRule),
      used: filtered.used,
      total: filtered.total,
      excluded: filtered.excluded,
      source: state.source,
      version: state.version,
      lastError: state.lastError
    };
  }

  /* 用 id 回查完整卡片——绝不采用模型生成的规则正文 */
  function byIds(ids) {
    const set = new Set((ids || []).map(String));
    return state.rules.filter(r => set.has(String(r.id)));
  }

  return {
    reload, getRules, byIds,
    publicState,
    get rawRules() { return state.rules; },
    get lastError() { return state.lastError; },
    get source() { return state.source; }
  };
}

module.exports = { createRuleEngine };
