'use strict';
/* 非敏感配置：config.json 优先，缺省用 config.example.json；凭证只从环境变量读。 */
const fs = require('node:fs');
const path = require('node:path');
const { PRESETS } = require('./ai/client.js');

const SERVER_DIR = path.resolve(__dirname, '..');
const CONFIG_PATH = process.env.CC_CONFIG
  ? path.resolve(process.env.CC_CONFIG)
  : path.join(SERVER_DIR, 'config.json');
const EXAMPLE_PATH = path.join(SERVER_DIR, 'config.example.json');

const DEFAULTS = {
  host: '127.0.0.1',
  port: 8787,
  allowedOrigins: ['*'],
  storage: { driver: 'sqlite' },
  sqlite: { path: './data/crosscheck.db' },
  // 规则真源：builtin（内置JS）/ obsidian（本地vault）/ ima（云端知识库）
  rules: {
    source: 'builtin',
    obsidian: { vaultPath: '', ruleGlob: '', seedFolder: 'CrossCheckRules' },
    ima: {
      baseUrl: 'https://ima.qq.com',
      knowledgeBaseId: '', folderId: '', pageLimit: 50,
      timeoutMs: 15000, skillVersion: '1.1.10'
    }
  },
  // AI 匹配：默认关闭，明文规则是可用基线
  ai: {
    enabled: false,
    provider: 'deepseek',
    baseUrl: '', path: '', model: '',
    apiKeyRef: '', timeoutMs: 30000, maxTokens: 1200,
    temperature: 0, jsonMode: null, thinkingOff: null
  },
  feishu: {
    baseUrl: 'https://open.feishu.cn',
    tokenUrl: 'https://accounts.feishu.cn/oauth/v3/token',
    appToken: '',
    tableId: '',
    fields: {}
  }
};

function clone(v) { return JSON.parse(JSON.stringify(v)); }

function deepMerge(base, patch) {
  const out = clone(base);
  for (const key of Object.keys(patch || {})) {
    const v = patch[key];
    if (key.startsWith('_')) continue;
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      out[key] = deepMerge(out[key] && typeof out[key] === 'object' ? out[key] : {}, v);
    } else {
      out[key] = v;
    }
  }
  return out;
}

function readJson(file) {
  if (!fs.existsSync(file)) return null;
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (e) {
    throw new Error('配置文件 JSON 解析失败：' + file + '（' + e.message + '）');
  }
}

function normalize(raw) {
  const cfg = deepMerge(DEFAULTS, raw || {});
  cfg.storage.driver = String(cfg.storage.driver || 'sqlite').toLowerCase();
  if (cfg.storage.driver !== 'sqlite' && cfg.storage.driver !== 'feishu') {
    throw new Error('storage.driver 只支持 sqlite / feishu，当前值：' + cfg.storage.driver);
  }
  cfg.port = Number(cfg.port) || 8787;
  if (!Array.isArray(cfg.allowedOrigins)) cfg.allowedOrigins = ['*'];
  if (typeof cfg.sqlite.path !== 'string' || !cfg.sqlite.path) cfg.sqlite.path = DEFAULTS.sqlite.path;
  cfg.feishu.baseUrl = String(cfg.feishu.baseUrl || DEFAULTS.feishu.baseUrl).replace(/\/$/, '');
  cfg.feishu.tokenUrl = String(cfg.feishu.tokenUrl || DEFAULTS.feishu.tokenUrl);
  if (!cfg.feishu.fields || Object.keys(cfg.feishu.fields).length === 0) {
    cfg.feishu.fields = clone(DEFAULTS.feishu.fields);
  }
  const src = String((cfg.rules && cfg.rules.source) || 'builtin').toLowerCase();
  if (['builtin', 'obsidian', 'ima'].indexOf(src) < 0) {
    throw new Error('rules.source 只支持 builtin / obsidian / ima，当前值：' + src);
  }
  cfg.rules.source = src;
  const provider = String((cfg.ai && cfg.ai.provider) || 'deepseek').toLowerCase();
  if (['deepseek', 'ark', 'openai-compatible'].indexOf(provider) < 0) {
    throw new Error('ai.provider 只支持 deepseek / ark / openai-compatible，当前值：' + provider);
  }
  cfg.ai.provider = provider;
  cfg.ai.enabled = !!cfg.ai.enabled;
  return cfg;
}

function loadConfig() {
  const example = readJson(EXAMPLE_PATH) || {};
  const actual = CONFIG_PATH === EXAMPLE_PATH ? null : readJson(CONFIG_PATH);
  return normalize(deepMerge(example, actual));
}

function saveConfig(cfg) {
  fs.mkdirSync(path.dirname(CONFIG_PATH), { recursive: true });
  const out = clone(cfg);
  delete out._说明;
  fs.writeFileSync(CONFIG_PATH, JSON.stringify(out, null, 2) + '\n', 'utf8');
  return CONFIG_PATH;
}

function secrets() {
  return {
    FEISHU_APP_ID: process.env.FEISHU_APP_ID || '',
    FEISHU_APP_SECRET: process.env.FEISHU_APP_SECRET || '',
    DEEPSEEK_API_KEY: process.env.DEEPSEEK_API_KEY || '',
    ARK_API_KEY: process.env.ARK_API_KEY || '',
    OPENAI_API_KEY: process.env.OPENAI_API_KEY || '',
    IMA_OPENAPI_CLIENTID: process.env.IMA_OPENAPI_CLIENTID || process.env.IMA_CLIENT_ID || '',
    IMA_OPENAPI_APIKEY: process.env.IMA_OPENAPI_APIKEY || process.env.IMA_API_KEY || ''
  };
}

/* 给前端的配置视图：绝不返回凭证值，只回引用名与「是否已配置」 */
function publicConfig(cfg) {
  const s = secrets();
  const preset = PRESETS[cfg.ai.provider] || PRESETS.deepseek;
  const keyEnv = String(cfg.ai.apiKeyRef || preset.keyEnv || '').trim();
  const imaReady = !!(s.IMA_OPENAPI_CLIENTID && s.IMA_OPENAPI_APIKEY);
  return {
    host: cfg.host,
    port: cfg.port,
    storage: { driver: cfg.storage.driver },
    sqlite: { path: cfg.sqlite.path },
    feishu: {
      baseUrl: cfg.feishu.baseUrl,
      tokenUrl: cfg.feishu.tokenUrl,
      appToken: cfg.feishu.appToken,
      tableId: cfg.feishu.tableId,
      fields: cfg.feishu.fields,
      credentialEnv: ['FEISHU_APP_ID', 'FEISHU_APP_SECRET'],
      credentialConfigured: !!(s.FEISHU_APP_ID && s.FEISHU_APP_SECRET)
    },
    rules: {
      source: cfg.rules.source,
      obsidian: {
        vaultPath: cfg.rules.obsidian.vaultPath,
        ruleGlob: cfg.rules.obsidian.ruleGlob,
        seedFolder: cfg.rules.obsidian.seedFolder
      },
      ima: {
        baseUrl: cfg.rules.ima.baseUrl,
        knowledgeBaseId: cfg.rules.ima.knowledgeBaseId,
        folderId: cfg.rules.ima.folderId,
        credentialEnv: ['IMA_OPENAPI_CLIENTID', 'IMA_OPENAPI_APIKEY'],
        credentialConfigured: imaReady
      }
    },
    ai: {
      enabled: cfg.ai.enabled,
      provider: cfg.ai.provider,
      providerLabel: preset.label,
      baseUrl: cfg.ai.baseUrl || preset.baseUrl,
      path: cfg.ai.path || preset.path,
      model: cfg.ai.model || preset.model,
      apiKeyRef: keyEnv,
      credentialConfigured: !!(keyEnv && s[keyEnv]),
      supportsJsonMode: preset.supportsJsonMode,
      supportsThinkingOff: preset.supportsThinkingOff,
      evidence: preset.evidence
    },
    allowedOrigins: cfg.allowedOrigins,
    configPath: CONFIG_PATH
  };
}

/* 只允许管理页改这些非敏感字段 */
function applyPatch(cfg, patch) {
  const next = clone(cfg);
  if (!patch || typeof patch !== 'object') return next;
  if (patch.storage && patch.storage.driver !== undefined) {
    const d = String(patch.storage.driver).toLowerCase();
    if (d !== 'sqlite' && d !== 'feishu') throw new Error('storage.driver 只支持 sqlite / feishu');
    next.storage.driver = d;
  }
  if (patch.sqlite && typeof patch.sqlite.path === 'string' && patch.sqlite.path.trim()) {
    next.sqlite.path = patch.sqlite.path.trim();
  }
  for (const k of ['appToken', 'tableId', 'baseUrl', 'tokenUrl']) {
    if (patch.feishu && typeof patch.feishu[k] === 'string') {
      next.feishu[k] = patch.feishu[k].trim();
    }
  }
  if (patch.allowedOrigins !== undefined) {
    if (!Array.isArray(patch.allowedOrigins) || !patch.allowedOrigins.length) {
      throw new Error('allowedOrigins 必须是非空数组');
    }
    next.allowedOrigins = patch.allowedOrigins.map(String);
  }

  // 规则源（只接受非敏感字段；凭证仍从环境变量读）
  if (patch.rules && patch.rules.source !== undefined) {
    const src = String(patch.rules.source).toLowerCase();
    if (['builtin', 'obsidian', 'ima'].indexOf(src) < 0) throw new Error('rules.source 只支持 builtin / obsidian / ima');
    next.rules.source = src;
  }
  if (patch.rules && patch.rules.obsidian) {
    for (const k of ['vaultPath', 'ruleGlob', 'seedFolder']) {
      if (typeof patch.rules.obsidian[k] === 'string') next.rules.obsidian[k] = patch.rules.obsidian[k].trim();
    }
  }
  if (patch.rules && patch.rules.ima) {
    for (const k of ['baseUrl', 'knowledgeBaseId', 'folderId']) {
      if (typeof patch.rules.ima[k] === 'string') next.rules.ima[k] = patch.rules.ima[k].trim();
    }
    for (const k of ['pageLimit', 'timeoutMs']) {
      if (patch.rules.ima[k] !== undefined) next.rules.ima[k] = Number(patch.rules.ima[k]);
    }
  }

  // AI 配置：模型标识与端点非敏感；apiKeyRef 只允许环境变量名，不接受密钥值
  if (patch.ai) {
    if (patch.ai.enabled !== undefined) next.ai.enabled = !!patch.ai.enabled;
    if (patch.ai.provider !== undefined) {
      const p = String(patch.ai.provider).toLowerCase();
      if (['deepseek', 'ark', 'openai-compatible'].indexOf(p) < 0) throw new Error('ai.provider 不支持：' + p);
      next.ai.provider = p;
    }
    for (const k of ['baseUrl', 'path', 'model', 'apiKeyRef']) {
      if (typeof patch.ai[k] === 'string') next.ai[k] = patch.ai[k].trim();
    }
    for (const k of ['timeoutMs', 'maxTokens']) {
      if (patch.ai[k] !== undefined) next.ai[k] = Number(patch.ai[k]);
    }
    if (patch.ai.temperature !== undefined) next.ai.temperature = Number(patch.ai.temperature);
    if (patch.ai.jsonMode !== undefined && patch.ai.jsonMode !== null) next.ai.jsonMode = !!patch.ai.jsonMode;
    if (patch.ai.thinkingOff !== undefined && patch.ai.thinkingOff !== null) next.ai.thinkingOff = !!patch.ai.thinkingOff;
  }
  return normalize(next);
}

module.exports = {
  SERVER_DIR, CONFIG_PATH, DEFAULTS,
  loadConfig, saveConfig, secrets, publicConfig, applyPatch, clone
};
