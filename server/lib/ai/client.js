'use strict';
/* OpenAI 兼容 chat 客户端。DeepSeek 与火山方舟都走同一套协议，只换 baseUrl/model/key。
 * 官方契约（2026-12-03 已核原文）：
 *  - DeepSeek  POST https://api.deepseek.com/chat/completions
 *              模型 deepseek-flash / deepseek-v4-pro；支持 response_format=json_object；
 *              支持 thinking:{type:"disabled"} 关闭思考；响应 choices[0].message.content
 *  - 火山方舟  POST https://ark.cn-beijing.volces.com/api/v3/chat/completions
 *              Authorization: Bearer $ARK_API_KEY；model 填 Model ID 或 Endpoint ID；
 *              响应 choices[0].message.content
 * 密钥只读环境变量，不落 config、不回显、不打印。 */

const PRESETS = {
  deepseek: {
    label: 'DeepSeek',
    baseUrl: 'https://api.deepseek.com',
    path: '/chat/completions',
    model: 'deepseek-flash',
    keyEnv: 'DEEPSEEK_API_KEY',
    supportsJsonMode: true,
    supportsThinkingOff: true,
    evidence: 'api-docs.deepseek.com/zh-cn/api/create-chat-completion 与 /quick_start/pricing（2026-12-03 取）'
  },
  ark: {
    label: '火山方舟（火山引擎）',
    baseUrl: 'https://ark.cn-beijing.volces.com/api/v3',
    path: '/chat/completions',
    model: 'doubao-seed-2-1-pro-260915',
    keyEnv: 'ARK_API_KEY',
    supportsJsonMode: false,   // 官方 chat-api 页未列 response_format，默认不开；可在配置里手动开
    supportsThinkingOff: true, // 模型列表页原文：Chat API 传 thinking.type=disabled
    evidence: 'ark.volcengine.com/region:cn-beijing/docs/chat-api 与 /docs/base-url-and-authentication（2026-12-03 取）'
  },
  'openai-compatible': {
    label: 'OpenAI 兼容（自定义网关）',
    baseUrl: '',
    path: '/chat/completions',
    model: '',
    keyEnv: '',
    supportsJsonMode: false,
    supportsThinkingOff: false,
    evidence: '通用 OpenAI 协议；自定义端点需自行确认兼容性'
  }
};

function resolve(cfg, secrets) {
  const a = cfg.ai || {};
  const provider = String(a.provider || '').toLowerCase();
  const preset = PRESETS[provider];
  if (!preset) throw new Error('ai.provider 不支持：' + provider + '（可选 deepseek / ark / openai-compatible）');
  const baseUrl = String(a.baseUrl || preset.baseUrl || '').replace(/\/$/, '');
  if (!baseUrl) throw new Error('ai.baseUrl 未配置');
  const model = String(a.model || preset.model || '').trim();
  if (!model) throw new Error('ai.model 未配置');
  const keyEnv = String(a.apiKeyRef || preset.keyEnv || '').trim();
  const apiKey = keyEnv ? String(secrets[keyEnv] || '') : '';
  if (!apiKey) throw new Error('模型凭证未设置：需要环境变量 ' + (keyEnv || '<未配置 apiKeyRef>'));
  const pathPart = String(a.path || preset.path || '/chat/completions');
  return {
    provider, preset, baseUrl, model, keyEnv, apiKey,
    url: baseUrl + (pathPart.startsWith('/') ? pathPart : '/' + pathPart),
    timeout: Math.max(1000, Number(a.timeoutMs || 30000)),
    // null = 跟随供应商预设；true/false = 显式覆盖
    jsonMode: (a.jsonMode === undefined || a.jsonMode === null)
      ? !!preset.supportsJsonMode : !!a.jsonMode,
    thinkingOff: (a.thinkingOff === undefined || a.thinkingOff === null)
      ? !!preset.supportsThinkingOff : !!a.thinkingOff,
    temperature: typeof a.temperature === 'number' ? a.temperature : 0
  };
}

/* 发一次 chat 请求，返回纯文本。非流式，避免 SSE 解析复杂度。 */
async function chat(cfg, secrets, messages, options) {
  const c = resolve(cfg, secrets);
  const opts = options || {};
  const body = {
    model: c.model,
    messages,
    stream: false
  };
  if (typeof c.temperature === 'number') body.temperature = c.temperature;
  if (opts.jsonMode || c.jsonMode) body.response_format = { type: 'json_object' };
  if (c.thinkingOff && c.preset.supportsThinkingOff) body.thinking = { type: 'disabled' };
  if (opts.maxTokens) body.max_tokens = Number(opts.maxTokens);

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), c.timeout);
  let res;
  try {
    res = await fetch(c.url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': 'Bearer ' + c.apiKey
      },
      body: JSON.stringify(body),
      signal: ctrl.signal
    });
  } finally { clearTimeout(timer); }

  const raw = await res.text();
  let json;
  try { json = JSON.parse(raw); }
  catch (e) { throw new Error('模型返回不是合法 JSON（HTTP ' + res.status + '）：' + raw.slice(0, 200)); }
  if (!res.ok) {
    const msg = (json.error && (json.error.message || json.error.msg)) || json.msg || raw.slice(0, 200);
    throw new Error('模型请求失败 HTTP ' + res.status + '：' + msg);
  }
  const text = json.choices && json.choices[0] && json.choices[0].message && json.choices[0].message.content;
  if (typeof text !== 'string' || !text.trim()) throw new Error('模型返回内容为空（finish_reason=' + ((json.choices && json.choices[0] && json.choices[0].finish_reason) || '未知') + '）');
  return {
    text: text.trim(),
    model: json.model || c.model,
    provider: c.provider,
    usage: json.usage || null,
    finishReason: json.choices[0].finish_reason || ''
  };
}

module.exports = { PRESETS, resolve, chat };
