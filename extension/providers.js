/* CrossCheck v2 · 连接器契约（唯一真源）
 *
 * 定位：把「接什么、要哪些字段、怎么对接、凭证往哪走」写成声明式配置，
 *       工作台设置页与未来后端代理共用同一份 schema，避免两边各写一套。
 *
 * 状态：本文件是【接口契约 + 配置框架】。部分 provider 已在服务端实现、用本地 mock 验证，
 *       但没有真实 API Key / ClientID，一次真实厂商请求都没发过；每张卡单独标 status。
 *
 * 证据：每条 claim 的原始出处见 docs/03_接口对接调研_20261203.md 的证据卡。
 *       标［已核］= 官方文档或官方实物；［二手］= 未回原源；［推断］= 无直接证据。
 *
 * 铁律（R1 继续冻结）：
 *   - 提示不是判决；规则本体不自动改写；证据白名单只读。
 *   - 云端凭证绝不进前端。前端只存 providerId / baseUrl / model 等非敏感配置。
 *   - 浏览器扩展的内容脚本受同源策略约束，跨源请求必须由 background 发。
 */
window.CC_PROVIDERS = (function () {
  'use strict';

  /* ---------- 一、统一规则 schema ----------
   * 不管规则存在内置 JS、Obsidian、IMA 还是 Notion，进引擎前必须归一成这 10 个字段。
   * 缺字段的条目不进检查（列「待补全」），不猜、不补默认值。 */
  var RULE_SCHEMA = {
    version: 'rule-v2',
    required: ['id', 'type', 'signal', 'why', 'counter', 'source', 'level', 'checkable', 'boundary'],
    optional: ['url', 'market', 'domain'],
    fields: {
      id:        { type: 'string',   desc: '规则唯一编号，如 E01' },
      type:      { type: 'string',   desc: '规则类别，如「贸易风险 · 冒充海外买方」' },
      signal:    { type: 'string[]', desc: '明文线索词；命中只作提示，不判决' },
      why:       { type: 'string',   desc: '为什么这条线索值得看' },
      counter:   { type: 'string',   desc: '相反观点 / 什么情况下不成立（必填）' },
      source:    { type: 'string',   desc: '出处机构名' },
      url:       { type: 'string',   desc: '原文 URL；没有就留空，不编' },
      level:     { type: 'string',   desc: '证据等级，如「已核 · 官方原文」' },
      checkable: { type: 'boolean',  desc: '是否可核查；false 只作线索展示' },
      boundary:  { type: 'string',   desc: '边界：这条规则不做什么' },
      market:    { type: 'string[]', desc: '适用市场标签，如 [美国, 中东]；留空 = 通用规则，任何场景都参与' },
      domain:    { type: 'string[]', desc: '适用内容类型标签，如 [物流, 合同]；留空 = 通用规则' }
    }
  };

  /* 知识库里「一条规则长什么样」——三种后端共用的文档模板。
   * Obsidian / IMA 笔记：Markdown + YAML frontmatter。
   * Notion：database 的一行，列名与 frontmatter 键同名（cc_*）。 */
  var RULE_DOC_TEMPLATE = [
    '---',
    'cc_id: E01',
    'cc_type: 贸易风险 · 冒充海外买方',
    'cc_signal: [全额赊销, 主动建议买信保, 相似域名, 只谈付款不谈产品]',
    'cc_level: 已核 · 官方原文',
    'cc_source: 中山市商务局提示',
    'cc_url: ""',
    'cc_market: [美国, 中东]   # 留空 = 通用规则，任何场景都参与',
    'cc_domain: [物流]         # 留空 = 通用规则',
    'cc_checkable: true',
    'cc_boundary: 只提示特征命中，不判决、不阻断交易。',
    'cc_version: rule-v2',
    '---',
    '',
    '## 为什么',
    '（必填）为什么这组线索值得在提交前看一眼。',
    '',
    '## 相反观点',
    '（必填）什么情况下命中了也不成立。缺这一节 = 不合规，不进引擎。',
    '',
    '## 边界',
    '（必填）这条规则明确不做什么。'
  ].join('\n');

  /* ---------- 二、模型接入（本地 / 云端） ---------- */
  var MODELS = [
    {
      id: 'deepseek', label: 'DeepSeek（云端 · 首选）', kind: 'cloud', protocol: 'openai-chat',
      summary: '老大拍板的首选云端模型。OpenAI 兼容协议；官方现用模型 deepseek-flash / deepseek-v4-pro。',
      endpoint: { default: 'https://api.deepseek.com', path: '/chat/completions', method: 'POST', configurable: true },
      auth: { type: 'bearer', headers: ['Authorization: Bearer <API_KEY>', 'Content-Type: application/json'], note: 'Key 只放后端环境变量 DEEPSEEK_API_KEY，前端永不保存、永不回显' },
      request: {
        required: ['model', 'messages'],
        optional: ['temperature', 'max_tokens', 'stream', 'response_format', 'thinking'],
        note: '支持 response_format={type:"json_object"}；thinking.type=disabled 关闭思考；非流式响应 choices[0].message.content',
        responseTextPath: 'choices[0].message.content'
      },
      probe: { method: 'POST', path: '/chat/completions', expect: '最小请求返回一段文本' },
      fields: [
        { key: 'baseUrl', label: 'Base URL', type: 'text', required: false, placeholder: 'https://api.deepseek.com', what: '留空用官方默认', miss: '不启用模型增强，退回明文规则', verify: '经后端 /api/ai/test 拿到文本', cred: '非敏感' },
        { key: 'model', label: '模型名', type: 'text', required: true, placeholder: 'deepseek-flash', what: '官方现用名；旧名 deepseek-chat 已不再列于官方模型表', miss: '请求被拒绝，自动退回本地明文规则', verify: '同上', cred: '非敏感' },
        { key: 'apiKeyRef', label: '凭证引用名', type: 'text', required: true, placeholder: 'DEEPSEEK_API_KEY', what: '后端环境变量名，不是密钥本身', miss: '后端无法鉴权，401', verify: '管理页显示「已设置（环境变量）」', cred: '★ 只存变量名' }
      ],
      clientPermission: { hostPermissions: [], from: 'server', why: '云端 Key 不能进客户端，必须经后端代理' },
      needsProxy: true,
      evidence: [
        { claim: 'POST /chat/completions；当前模型 deepseek-flash / deepseek-v4-pro；Bearer；response_format=json_object；thinking.type=disabled；响应 choices[0].message.content', source: 'api-docs.deepseek.com/zh-cn/api/create-chat-completion 与 /quick_start/pricing（2026-12-03 取）', level: '已核 · 官方原文' },
        { claim: '服务端实现见 server/lib/ai/client.js PRESETS.deepseek；mock e2e 56 项 PASS，真实 Key 未提供', source: 'server/test/ai-e2e.js 实跑', level: '已核 · 本机实跑' }
      ]
    },
    {
      id: 'ark', label: '火山方舟（火山引擎 · 备用）', kind: 'cloud', protocol: 'openai-chat',
      summary: '老大战第二位接入的云端模型。OpenAI 兼容协议，换 base URL 与 Key 即可，无需另写客户端。',
      endpoint: { default: 'https://ark.cn-beijing.volces.com/api/v3', path: '/chat/completions', method: 'POST', configurable: true },
      auth: { type: 'bearer', headers: ['Authorization: Bearer $ARK_API_KEY', 'Content-Type: application/json'], note: '官方原文 Authorization: Bearer $ARK_API_KEY；Key 只放后端环境变量' },
      request: {
        required: ['model', 'messages'],
        optional: ['temperature', 'max_tokens', 'stream', 'thinking'],
        note: 'model 可填 Model ID；多应用/精细管理场景官方推荐 Endpoint ID。官方 chat-api 页未列 response_format，默认不开 JSON 模式',
        responseTextPath: 'choices[0].message.content'
      },
      probe: { method: 'POST', path: '/chat/completions', expect: '最小请求返回一段文本' },
      fields: [
        { key: 'baseUrl', label: 'Base URL', type: 'text', required: false, placeholder: 'https://ark.cn-beijing.volces.com/api/v3', what: '数据面 API 根地址', miss: '退回明文规则', verify: '经后端 /api/ai/test 拿到文本', cred: '非敏感' },
        { key: 'model', label: '模型 ID / Endpoint ID', type: 'text', required: true, placeholder: 'doubao-seed-2-1-pro-260915', what: '官方 curl 示例用 Model ID；精细管理可用 ep- 开头的 Endpoint ID', miss: '请求被拒绝', verify: '同上', cred: '非敏感' },
        { key: 'apiKeyRef', label: '凭证引用名', type: 'text', required: true, placeholder: 'ARK_API_KEY', what: '后端环境变量名', miss: '401', verify: '管理页显示已设置', cred: '★ 只存变量名' }
      ],
      clientPermission: { hostPermissions: [], from: 'server', why: '云端 Key 不能进客户端' },
      needsProxy: true,
      evidence: [
        { claim: 'POST https://ark.cn-beijing.volces.com/api/v3/chat/completions；Authorization: Bearer $ARK_API_KEY；必填 model/messages；响应 choices[0].message.content', source: 'ark.volcengine.com/region:cn-beijing/docs/chat-api 与 /docs/base-url-and-authentication（2026-12-03 取，页面更新时间 2026-12-01）', level: '已核 · 官方原文' },
        { claim: 'model 字段定义为 Model ID，多应用/精细管理推荐 Endpoint ID', source: '同上 chat-api 页原文', level: '已核 · 官方原文' }
      ]
    },
    {
      id: 'ollama', label: 'Ollama（本地）', kind: 'local', protocol: 'ollama-chat',
      summary: '本机跑模型，无 API Key。默认 POST http://localhost:11434/api/chat。',
      endpoint: { default: 'http://localhost:11434', path: '/api/chat', method: 'POST', configurable: true },
      auth: { type: 'none', headers: [], note: '本地服务，官方 API 不要求凭证' },
      request: {
        required: ['model', 'messages'],
        optional: ['stream', 'format', 'options', 'think', 'keep_alive'],
        note: 'stream 默认 true；做连通自检必须显式传 false，否则拿到的是 SSE 流',
        responseTextPath: 'message.content'
      },
      probe: { method: 'GET', path: '/api/tags', expect: '返回已安装模型列表' },
      fields: [
        { key: 'baseUrl', label: '服务地址', type: 'text', required: true, placeholder: 'http://localhost:11434', what: 'Ollama 服务根地址', miss: '不启用本地模型，只跑内置明文规则', verify: 'GET /api/tags 能列出模型', cred: '无凭证' },
        { key: 'model', label: '模型标识', type: 'text', required: true, placeholder: 'qwen2.5:7b', what: '要调用的模型名，必须与 /api/tags 里的一致', miss: '请求会被模型服务拒绝', verify: '发一条最小 chat 请求，拿到 message.content', cred: '无凭证' },
        { key: 'timeoutMs', label: '超时(ms)', type: 'number', required: false, placeholder: '30000', what: '单次请求超时', miss: '用默认 30s', verify: '看请求是否在设定时间内返回', cred: '无凭证' }
      ],
      clientPermission: { hostPermissions: ['http://localhost:11434/', 'http://127.0.0.1:11434/'], from: 'background', why: '内容脚本受同源策略约束，跨源请求必须由 background service worker 发' },
      needsProxy: false,
      evidence: [
        { claim: 'POST /api/chat，必填 model / messages，stream 默认 true，响应 message.content', source: 'Ollama 官方文档 docs.ollama.com/api/chat', level: '已核' },
        { claim: '内容脚本跨源请求始终被视为跨源；扩展 SW 需 host_permissions', source: 'Chrome for Developers 跨源网络请求', level: '已核' }
      ]
    },
    {
      id: 'lmstudio', label: 'LM Studio（本地 · OpenAI 兼容）', kind: 'local', protocol: 'openai-chat',
      summary: '本机 LM Studio 起服务，复用 OpenAI 客户端协议，只需换 base URL。',
      endpoint: { default: 'http://localhost:1234/v1', path: '/chat/completions', method: 'POST', configurable: true },
      auth: { type: 'none', headers: [], note: '官方示例未要求 Authorization 头' },
      request: {
        required: ['model', 'messages'],
        optional: ['temperature', 'max_tokens', 'stream'],
        note: 'model 要用 LM Studio 里的模型 identifier，不是 OpenAI 的模型名',
        responseTextPath: 'choices[0].message.content'
      },
      probe: { method: 'GET', path: '/models', expect: '返回已加载模型' },
      fields: [
        { key: 'baseUrl', label: 'Base URL', type: 'text', required: true, placeholder: 'http://localhost:1234/v1', what: '含 /v1 前缀的服务地址', miss: '不启用本地模型', verify: 'GET /v1/models 返回模型列表', cred: '无凭证' },
        { key: 'model', label: '模型标识', type: 'text', required: true, placeholder: 'LM Studio 里的模型 ID', what: '与 /v1/models 返回的 id 一致', miss: '请求被拒绝', verify: 'POST /v1/chat/completions 拿到 choices[0].message.content', cred: '无凭证' }
      ],
      clientPermission: { hostPermissions: ['http://localhost:1234/', 'http://127.0.0.1:1234/'], from: 'background', why: '同上，跨源由 background 发' },
      needsProxy: false,
      evidence: [
        { claim: 'base_url = http://localhost:1234/v1；支持 /v1/models 与 POST /v1/chat/completions', source: 'LM Studio 官方开发者文档 lmstudio.ai/docs/developer/openai-compat', level: '已核' }
      ]
    },
    {
      id: 'openai-compatible', label: 'OpenAI 兼容（云端 / 自建网关）', kind: 'cloud', protocol: 'openai-chat',
      summary: 'OpenAI 官方及多数国内厂商（DeepSeek / 通义 / 智谱等）走同一套协议，换 base URL 即可。',
      endpoint: { default: 'https://api.openai.com/v1', path: '/chat/completions', method: 'POST', configurable: true },
      auth: { type: 'bearer', headers: ['Authorization: Bearer <API_KEY>', 'Content-Type: application/json'], note: 'Key 只放后端环境变量，前端永不保存、永不回显' },
      request: {
        required: ['model', 'messages'],
        optional: ['temperature', 'max_tokens', 'stream'],
        note: 'messages 至少 1 条；system 提示是 messages 里 role=system 的一条',
        responseTextPath: 'choices[0].message.content'
      },
      probe: { method: 'POST', path: '/chat/completions', expect: '最小请求返回一段文本' },
      fields: [
        { key: 'baseUrl', label: 'Base URL', type: 'text', required: true, placeholder: 'https://api.openai.com/v1', what: '服务商给的兼容端点', miss: '不启用模型增强', verify: '经后端代理发最小请求拿到文本', cred: '非敏感，可存前端' },
        { key: 'model', label: '模型名', type: 'text', required: true, placeholder: 'gpt-4o-mini', what: '服务商的模型标识', miss: '请求被拒绝', verify: '同上', cred: '非敏感，可存前端' },
        { key: 'apiKeyRef', label: '凭证引用名', type: 'text', required: true, placeholder: 'OPENAI_API_KEY', what: '后端环境变量名，不是密钥本身', miss: '后端无法鉴权，请求 401', verify: '后端日志显示已读取该变量（不打印值）', cred: '★ 只存变量名；真实 Key 在后端环境' }
      ],
      clientPermission: { hostPermissions: [], from: 'server', why: '云端 Key 不能进客户端，必须经后端代理' },
      needsProxy: true,
      evidence: [
        { claim: 'POST https://api.openai.com/v1/chat/completions，Authorization: Bearer，必填 model/messages，响应 choices[0].message.content', source: 'OpenAI 开发者平台 developers.openai.com Create chat completion', level: '已核' },
        { claim: '国内厂商多为 OpenAI 兼容、换 base_url 即可', source: '未逐个回厂商官方文档', level: '推断' }
      ]
    },
    {
      id: 'anthropic', label: 'Anthropic Claude（云端 · 非 OpenAI 协议）', kind: 'cloud', protocol: 'anthropic-messages',
      summary: '协议与 OpenAI 不通用：header、必填字段、system 位置、响应路径都不同，需单独适配。',
      endpoint: { default: 'https://api.anthropic.com/v1', path: '/messages', method: 'POST', configurable: false },
      auth: { type: 'custom-headers', headers: ['x-api-key: <API_KEY>', 'anthropic-version: 2023-06-01', 'content-type: application/json'], note: 'Key 只放后端；版本头必带' },
      request: {
        required: ['model', 'max_tokens', 'messages'],
        optional: ['system', 'temperature', 'stream'],
        note: 'max_tokens 是必填（OpenAI 里是可选）；system 是顶层字段，不是 messages 里的一条',
        responseTextPath: 'content[0].text'
      },
      probe: { method: 'POST', path: '/messages', expect: '最小请求返回 content[0].text' },
      fields: [
        { key: 'model', label: '模型名', type: 'text', required: true, placeholder: 'claude-sonnet-4-20250514', what: 'Claude 模型标识', miss: '请求被拒绝', verify: '经后端代理发最小请求', cred: '非敏感' },
        { key: 'maxTokens', label: 'max_tokens', type: 'number', required: true, placeholder: '1024', what: '本协议必填的最大生成 token 数', miss: '★ 请求直接 400，不是可选', verify: '同上', cred: '非敏感' },
        { key: 'apiKeyRef', label: '凭证引用名', type: 'text', required: true, placeholder: 'ANTHROPIC_API_KEY', what: '后端环境变量名', miss: '后端无法鉴权', verify: '后端日志确认变量已读取', cred: '★ 只存变量名' }
      ],
      clientPermission: { hostPermissions: [], from: 'server', why: '云端 Key 不能进客户端' },
      needsProxy: true,
      evidence: [
        { claim: 'POST /v1/messages；headers x-api-key / anthropic-version / content-type；必填 model, max_tokens, messages；system 为顶层字段；响应 content[0].text', source: 'Claude Platform 官方 API 参考（platform.claude.com/docs/ja/api/messages/create）+ 官方 curl 示例', level: '已核' }
      ]
    }
  ];

  /* ---------- 三、规则库接入（本地 / 云端） ---------- */
  var KNOWLEDGE = [
    {
      id: 'builtin', label: '内置规则库（离线，默认）', kind: 'offline',
      summary: 'assets/data.js，零配置、零联网。15 条证据卡与 6 类 SOP 已全量；可明文命中的规则仍 6 条（证据是出处，不作触发器）。',
      endpoint: { default: '(本地 JS)', path: '', method: 'GET', configurable: false },
      auth: { type: 'none', headers: [] },
      fields: [
        { key: 'version', label: '规则版本', type: 'readonly', required: false, placeholder: 'rules-v2', what: '只读，随代码发布', miss: '不影响，默认生效', verify: '检测记录里每条都带 version', cred: '不涉及' }
      ],
      needsProxy: false,
      evidence: [{ claim: '6 条示范规则，全量 10 证据 + 6 SOP 迁移仍列 S3', source: 'assets/data.js 文件头', level: '已核' }]
    },
    {
      id: 'obsidian-folder', label: 'Obsidian 本地库（文件夹）', kind: 'local',
      summary: 'Obsidian 官方没有 HTTP API；vault 本质就是本地一个装 .md 的文件夹。',
      endpoint: { default: '(本地文件路径)', path: '', method: 'file', configurable: true },
      auth: { type: 'none', headers: [] },
      fields: [
        { key: 'vaultPath', label: 'Vault 路径', type: 'text', required: true, placeholder: 'D:/vaults/CrossCheck', what: 'vault 根目录（含 .obsidian/ 的那一层）', miss: '不读取外部规则，只用内置', verify: '列出该目录下 cc_*.md 数量与解析成功条数', cred: '无凭证；本机文件权限由 OS 管' },
        { key: 'ruleGlob', label: '规则文件匹配', type: 'text', required: false, placeholder: 'rules/cc_*.md', what: '限定哪些 md 当规则读，避免把笔记全吞进来', miss: '默认扫描 vault 根下所有 md（不推荐）', verify: '看解析日志里被纳入的文件列表', cred: '无凭证' },
        { key: 'frontmatterKey', label: 'frontmatter 前缀', type: 'text', required: false, placeholder: 'cc_', what: '规则字段名前缀，见统一模板', miss: '按 cc_ 前缀读', verify: '抽一条规则核对 10 个字段齐全', cred: '无凭证' }
      ],
      clientPermission: { hostPermissions: [], from: 'server-or-fsa', why: '浏览器扩展不能直接读任意本地路径；要么后端读盘，要么用户用 File System Access API 手动授权目录' },
      needsProxy: true,
      evidence: [
        { claim: 'vault = 本地普通文件夹；笔记是纯 Markdown；配置在 .obsidian/', source: '本机 obsidian skill 的 SKILL.md 原文（help.obsidian.md）', level: '已核' },
        { claim: '服务端加载器读 rules/cc_*.md、解析 cc_* frontmatter，缺 counter/boundary 拒绝；mock vault 1 条有效 + 1 条拒绝 + 不吞普通笔记', source: 'server/lib/rules/obsidian.js + server/test/ai-e2e.js 实跑', level: '已核 · 本机实跑' },
        { claim: '种子写入 6 条默认规则到 vault：wx 不覆盖、路径越界拒绝，写完 reload 得 6 条；32 项测试含此项 PASS', source: 'server/lib/rules/seed.js + server/test/seed-e2e.js 实跑', level: '已核 · 本机实跑' }
      ]
    },
    {
      id: 'obsidian-rest', label: 'Obsidian 本地 REST（社区插件）', kind: 'local',
      summary: '装 obsidian-local-rest-api 社区插件后才有 HTTP 接口；非 Obsidian 官方功能。',
      endpoint: { default: 'https://127.0.0.1:27124', path: '/vault/', method: 'GET', configurable: true },
      auth: { type: 'bearer', headers: ['Authorization: Bearer <API_KEY>'], note: '插件自签 CA 证书，浏览器需信任或忽略证书错误' },
      request: { required: [], optional: [], note: 'GET /vault/ 列根目录；GET /vault/<path>.md 读笔记；另有 PATCH 与结构化搜索', responseTextPath: '(Markdown 原文)' },
      probe: { method: 'GET', path: '/', expect: '无需鉴权的探活端点返回服务状态' },
      fields: [
        { key: 'baseUrl', label: '服务地址', type: 'text', required: true, placeholder: 'https://127.0.0.1:27124', what: '插件 HTTPS 端口（HTTP 备用 27123，需在插件里手动开）', miss: '不读取该库', verify: 'GET / 探活', cred: '无凭证' },
        { key: 'apiKeyRef', label: 'API Key 引用名', type: 'text', required: true, placeholder: 'OBSIDIAN_REST_KEY', what: '后端环境变量名；本地服务的 Key 也建议不落前端', miss: '请求 401', verify: '带 Bearer 请求 /vault/ 返回文件列表', cred: '★ 只存变量名' },
        { key: 'certMode', label: '自签证书处理', type: 'select', required: true, placeholder: 'trust-ca', what: 'trust-ca / ignore（仅本机）/ strict', miss: '默认 strict，自签会被拒', verify: '看 TLS 握手是否成功', cred: 'CA 证书可从 /obsidian-local-rest-api.crt 下载' }
      ],
      clientPermission: { hostPermissions: ['https://127.0.0.1:27124/', 'http://127.0.0.1:27123/'], from: 'background-or-server', why: '自签证书 + 跨源，浏览器直连容易失败；建议后端读' },
      needsProxy: true,
      evidence: [
        { claim: 'HTTPS 27124 / HTTP 27123；Bearer API key；GET /vault/、GET /vault/path.md、PATCH；自签 CA；社区插件非官方', source: 'obsidian-local-rest-api 官方仓库 README 原文', level: '已核' }
      ]
    },
    {
      id: 'ima', label: 'IMA 知识库（云端 · 腾讯）', kind: 'cloud',
      summary: '官方 OpenAPI，POST + 自定义 header。检索返回的是高亮片段，不是全文；取全文要 get_media_info。',
      endpoint: { default: 'https://ima.qq.com', basePath: '/openapi/wiki/v1', method: 'POST', configurable: false },
      auth: { type: 'custom-headers', headers: ['ima-openapi-clientid: <CLIENT_ID>', 'ima-openapi-apikey: <API_KEY>', 'ima-openapi-ctx: skill_version=<ver>', 'Content-Type: application/json'], note: '官方实现还带 ima-openapi-ctx' },
      request: {
        required: [], optional: [],
        note: '统一响应 { code:0, msg:"success", data:{}, request_id }，code=0 才算成功',
        responseTextPath: 'data'
      },
      probe: { method: 'POST', path: '/get_addable_knowledge_base_list', expect: 'code=0 且返回可添加知识库列表' },
      apis: [
        { name: 'get_knowledge_base', body: 'ids: string[] (1-20)', back: 'infos: map<id, KnowledgeBaseInfo>' },
        { name: 'get_addable_knowledge_base_list', body: 'cursor, limit(1-50)', back: 'addable_knowledge_base_list, next_cursor, is_end' },
        { name: 'get_knowledge_list', body: 'cursor, limit(1-50), knowledge_base_id, folder_id?', back: 'knowledge_list(media_id/title/parent_folder_id), next_cursor' },
        { name: 'search_knowledge', body: 'query, cursor, knowledge_base_id', back: 'info_list(media_id/title/highlight_content), next_cursor' },
        { name: 'get_media_info', body: 'media_id', back: 'url_info{url, headers} 或 notebook_ext_info' },
        { name: 'add_knowledge', body: 'media_type, title, knowledge_base_id, media_id?, folder_id?, web_info?/file_info?', back: 'media_id' }
      ],
      fields: [
        { key: 'clientIdRef', label: 'ClientID 引用名', type: 'text', required: true, placeholder: 'IMA_OPENAPI_CLIENTID', what: '后端环境变量名，在 ima.qq.com/agent-interface 申请', miss: '请求鉴权失败', verify: '后端确认变量已读取（不打印值）', cred: '★ 只存变量名' },
        { key: 'apiKeyRef', label: 'API Key 引用名', type: 'text', required: true, placeholder: 'IMA_OPENAPI_APIKEY', what: '后端环境变量名', miss: '请求鉴权失败', verify: '同上', cred: '★ 只存变量名' },
        { key: 'knowledgeBaseId', label: '知识库 ID', type: 'text', required: true, placeholder: '从 get_addable_knowledge_base_list 取', what: '规则库所在的 IMA 知识库 id', miss: '检索没有目标，返回空', verify: 'get_knowledge_base 用该 id 能查到名称', cred: '非敏感' },
        { key: 'folderId', label: '规则文件夹 ID', type: 'text', required: false, placeholder: '留空 = 根目录', what: '把规则笔记单独放一个文件夹，避免全库扫描', miss: '扫描根目录，可能混入非规则笔记', verify: 'get_knowledge_list 列出的条目都是 cc_* 规则', cred: '非敏感' }
      ],
      credentialBoundary: '官方 SKILL.md 原文：凭证只发 ima.qq.com；COS 上传用 API 返回的临时凭证；不记录、不落文件、不外发。allowed_domains = ima.qq.com, *.myqcloud.com',
      clientPermission: { hostPermissions: [], from: 'server', why: '云端凭证 + 跨域，必须后端代理' },
      needsProxy: true,
      evidence: [
        { claim: '服务端加载器已实现：get_knowledge_list 分页 → get_media_info → 文件型取 url_info.url（域名白名单 ima.qq.com / *.myqcloud.com）/ 笔记型 get_doc_content → 解析 frontmatter；本地 mock 全链路 PASS', source: 'server/lib/rules/ima.js + server/test/ai-e2e.js 实跑', level: '已核 · 本机实跑' },
        { claim: '笔记型规则要求「需要用户是笔记作者」；共享库他人笔记返回 210005', source: 'IMA 官方包 notes/references/api.md:240 原文', level: '已核 · 官方原文' },
        { claim: 'Base URL https://ima.qq.com，Base Path /openapi/wiki/v1，HTTP POST + JSON body；headers ima-openapi-clientid / ima-openapi-apikey / Content-Type', source: 'IMA 官方 skill 包 ima-skills-1.1.10.zip 内 knowledge-base/references/api.md', level: '已核 · 官方实物' },
        { claim: '官方实现 ima_api.cjs 的 postJson 另带 ima-openapi-ctx: skill_version=<ver>；凭证读 IMA_CLIENT_ID / IMA_OPENAPI_CLIENTID / IMA_API_KEY / IMA_OPENAPI_APIKEY 或 ~/.config/ima/', source: '同上官方包内 ima_api.cjs:26-76', level: '已核 · 源码行' },
        { claim: '凭证只发官方端点、不落盘、不外发；allowed_domains', source: '同上官方包内 SKILL.md frontmatter security.credentials_usage', level: '已核 · 官方原文' },
        { claim: 'API Key 申请入口 ima.qq.com/agent-interface', source: 'ima.qq.com/agent-interface 页面原文', level: '已核 · 官方页面' },
        { claim: '种子写入走官方 import_doc(content_format=1) + add_knowledge(media_type=11)，按 search_note 标题去重；官方 ImportNoteReq 无 title 字段，标题推断标［推断］；mock 实跑 6 条 PASS', source: 'IMA 官方包 notes/references/api.md:153-166、knowledge-base/SKILL.md:160-169 + server/test/seed-e2e.js', level: '已核·官方原文 / 已核·本机实跑（推断项除外）' }
      ]
    },
    {
      id: 'notion', label: 'Notion（云端 · Database）', kind: 'cloud',
      summary: '把规则库建成一个 database，一行一条规则，列名用 cc_*。注意 2025-09-03 版本后 database/data source 已分家。',
      endpoint: { default: 'https://api.notion.com', path: '/v1/data_sources/{data_source_id}/query', method: 'POST', configurable: false },
      auth: { type: 'bearer', headers: ['Authorization: Bearer <TOKEN>', 'Notion-Version: 2026-12-01', 'Content-Type: application/json'], note: '版本头必带；2026-12-01 为当前最新' },
      request: {
        required: [], optional: ['filter', 'sorts', 'start_cursor', 'page_size', 'archive_status', 'result_type'],
        note: '2026-12-01 起不带 filter_properties 只返回 title；要规则字段必须显式列出',
        responseTextPath: 'results[].properties'
      },
      probe: { method: 'POST', path: '/v1/data_sources/{id}/query', expect: '200 且 results 返回行' },
      fields: [
        { key: 'tokenRef', label: 'Token 引用名', type: 'text', required: true, placeholder: 'NOTION_API_KEY', what: '后端环境变量名（integration token）', miss: '401', verify: '后端确认变量已读取', cred: '★ 只存变量名' },
        { key: 'dataSourceId', label: 'Data Source ID', type: 'text', required: true, placeholder: '从 database 的 data source 取', what: '新版端点要的是 data_source_id，不是 page id', miss: '404', verify: 'query 返回 results', cred: '非敏感' },
        { key: 'notionVersion', label: 'API 版本', type: 'text', required: true, placeholder: '2026-12-01', what: 'Notion-Version 头的值', miss: '用旧版会走 deprecated 语义', verify: '响应字段与所选版本一致', cred: '非敏感' },
        { key: 'filterProperties', label: '要取的列', type: 'text', required: true, placeholder: 'cc_id,cc_type,cc_signal,...', what: '对应统一 schema 的 10 个字段', miss: '只返回 title，解析不出规则', verify: 'results[].properties 里能看到这些列', cred: '非敏感' }
      ],
      permissionNote: '官方原文：database 必须 share 给 connection，未 share 返回 404；需要 read content capability，否则 403。单次 query 分页上限 10,000 行。',
      clientPermission: { hostPermissions: [], from: 'server', why: '云端 token + 跨域，必须后端代理' },
      needsProxy: true,
      evidence: [
        { claim: 'Base https://api.notion.com；Authorization Bearer；Notion-Version 必带；新版 POST /v1/data_sources/{id}/query；响应 results/has_more/next_cursor', source: 'Notion 官方 developers.notion.com/reference/intro 与 query-a-data-source', level: '已核' },
        { claim: '旧 /v1/databases/{id}/query 自 2025-09-03 起 deprecated；未 share 返回 404；无 read content capability 返回 403', source: '同上官方原文', level: '已核' }
      ]
    }
  ];

  /* ---------- 四、跨库共用的架构约束 ---------- */
  var ARCH = {
    ruleSchema: 'rule-v2',
    frontmatterPrefix: 'cc_',
    frontmatterKeys: ['cc_id', 'cc_type', 'cc_signal', 'cc_level', 'cc_source', 'cc_url', 'cc_market', 'cc_domain', 'cc_checkable', 'cc_boundary', 'cc_version'],
    bodySections: ['为什么', '相反观点', '边界'],
    scenarioRule: '第一版由用户在面板显式选「目标市场 + 内容类型」；只把该场景的规则交给模型，未带 market/domain 标签的规则视为通用规则始终参与；结果必须回显本次依据的市场与参与条数，漏选场景要让用户自己看出来。',
    credentialRule: '前端只存 providerId / baseUrl / model / 各种 ID 与「环境变量引用名」；任何真实 Key、Token、ClientID 一律只存后端环境变量或由用户在后端配置。',
    browserRule: 'Chrome 扩展内容脚本代表宿主页面源发请求，受同源策略约束；跨源请求一律由 background service worker 发，且必须在 host_permissions 声明目标主机。不要让 content script 指定任意 URL。',
    proxyRule: '凡 needsProxy=true 的 provider，前端不直连；统一经后端代理，代理负责注入凭证、限制域名、记录调用、不回显密钥。',
    fallback: '服务端：模型未配置 / 未验证 / 调用失败 → 退回本地明文匹配并写明「未生效」；知识库失败 → 退回内置规则并写明原因。插件：勾选 AI 但请求失败 → 保留本地明文结果并明示未落库。绝不静默跳过。',
    implemented: [
      '规则源加载器：builtin / obsidian 文件夹 / IMA 云端（server/lib/rules/）',
      'getRules(context) 场景筛选 + byIds 回查卡片（server/lib/rules/index.js）',
      'AI 匹配闭环：prompt → 模型只返 id → 白名单校验 → 回查卡片 → 失败退回明文（server/lib/ai/）',
      'DeepSeek / 火山方舟两个云端 provider（PRESETS）',
      '服务端 /api/check、/api/rules、/api/rules/reload、/api/ai/test 端点',
      '管理页 AI 配置与规则源切换；插件「用服务端 AI 匹配」开关（默认关）',
      'AI 闭环 mock 端到端验证 56 项 PASS（server/test/ai-e2e.js）'
    ],
    notYetDone: [
      '真实凭证与网络连通测试（无 Key / ClientID，一次真实请求都没发过）',
      '正式规则内容与 cc_market / cc_domain 标签（6 条默认规则可用种子写入功能复制进库做测试）',
      '真实 IMA 上验证种子笔记的 frontmatter 经 get_doc_content 纯文本回读是否保留',
      'Notion 与 Obsidian REST 两个 provider 的实现（本轮只做 IMA + Obsidian 文件夹）',
      '真实飞书表格联调（当前只 mock）',
      '管理页鉴权 / HTTPS / 公网部署',
      '扩展落库与检查请求改走 background 转发（https 页面混合内容策略）',
      '扩展 host_permissions 按实际启用的 provider 收窄（当前 <all_urls>）',
      '向量检索 / top-k（规则量上来再做，当前标签过滤够用）'
    ]
  };

  return {
    version: 'providers-1.2.0-seed',
    ruleSchema: RULE_SCHEMA,
    ruleDocTemplate: RULE_DOC_TEMPLATE,
    models: MODELS,
    knowledge: KNOWLEDGE,
    arch: ARCH,
    all: function () { return MODELS.concat(KNOWLEDGE); },
    byId: function (id) {
      var list = MODELS.concat(KNOWLEDGE);
      for (var i = 0; i < list.length; i++) if (list[i].id === id) return list[i];
      return null;
    }
  };
})();
