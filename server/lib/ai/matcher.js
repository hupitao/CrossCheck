'use strict';
/* AI 匹配闭环（R1 冻结条款不破）：
 *   规则源 → 按 context 筛出候选 → 组装 prompt → 模型只返回 rule id
 *   → 白名单校验（幻觉 id 丢弃）→ 按 id 回查完整卡片 → 落记录
 * 任何一步失败都退回本地明文匹配，并在结果里写明「未生效」，绝不静默跳过。
 * 模型只负责「挑 id」，规则正文（why/counter/boundary/level/source）永远取自知识库。 */

const { chat, resolve } = require('./client.js');

const SYSTEM_PROMPT = [
  '你是 CrossCheck 的规则匹配助手，只做匹配，不做判决。',
  '你会收到一组规则卡片和一段待检文字。请判断待检文字中是否出现了规则 signal 描述的线索。',
  '严格输出 JSON：{"hits":[{"ruleId":"<卡片里的id>","reason":"<一句话说明命中了哪个线索>","confidence":0-1}]}',
  '硬约束：',
  '1. ruleId 必须逐字来自给定卡片，禁止创造、猜测或补全任何 id。',
  '2. 不要改写、复制或扩写规则的 why/counter/boundary/source，只输出 id 和一句你自己的理由。',
  '3. 没有命中就输出 {"hits":[]}，不要凑数。',
  '4. 命中只表示「值得人工看一眼」，不是判定对方有风险。',
  '5. 只输出 JSON，不要 markdown 代码块，不要解释性前后缀。'
].join('\n');

function buildUserPrompt(candidates, text) {
  const cards = candidates.map((r, i) => {
    return [
      (i + 1) + '. id=' + r.id,
      '   类型=' + (r.type || ''),
      '   线索词=' + (Array.isArray(r.signal) ? r.signal.join(' / ') : ''),
      '   为什么=' + (r.why || ''),
      '   边界=' + (r.boundary || '')
    ].join('\n');
  }).join('\n\n');
  return [
    '【规则卡片】共 ' + candidates.length + ' 条',
    cards,
    '',
    '【待检文字】',
    String(text || ''),
    '',
    '请只输出 JSON。'
  ].join('\n');
}

function parseModelJson(raw) {
  let s = String(raw || '').trim();
  // 兜底：有些模型会包 ```json ... ```
  if (/^```(?:json)?/i.test(s)) {
    s = s.replace(/^```(?:json)?/i, '').replace(/```\s*$/, '').trim();
  }
  let json;
  try { json = JSON.parse(s); }
  catch (e) { throw new Error('模型输出不是合法 JSON：' + s.slice(0, 160)); }
  if (!json || typeof json !== 'object') throw new Error('模型输出不是 JSON 对象');
  const hits = Array.isArray(json.hits) ? json.hits : [];
  return hits.map(h => {
    if (typeof h === 'string') return { ruleId: h, reason: '', confidence: null };
    if (!h || typeof h !== 'object') return null;
    const id = h.ruleId || h.id || h.rule_id;
    if (!id) return null;
    const conf = Number(h.confidence);
    return {
      ruleId: String(id),
      reason: String(h.reason || h.why || '').slice(0, 300),
      confidence: isNaN(conf) ? null : Math.max(0, Math.min(1, conf))
    };
  }).filter(Boolean);
}

/* 本地明文兜底：与 inspector/panel.js 的 findHits 语义一致 */
function lexicalHits(candidates, text) {
  const t = String(text || '');
  return candidates.filter(r => {
    return (Array.isArray(r.signal) ? r.signal : []).some(s => t.indexOf(String(s)) >= 0);
  }).map(r => ({
    id: r.id, type: r.type, signal: r.signal,
    why: r.why, counter: r.counter, boundary: r.boundary,
    source: r.source, level: r.level, checkable: r.checkable,
    sourceHint: '明文字面命中', confidence: null, engine: 'lexical'
  }));
}

async function match(cfg, secrets, ruleEngine, input) {
  const text = String((input && input.text) || '');
  const context = (input && input.context) || {};
  const selected = ruleEngine.getRules(context);
  const base = {
    checkedAt: new Date().toISOString(),
    textLen: text.length,
    context: {
      market: String(context.market || ''),
      domain: String(context.domain || '')
    },
    rulesUsed: selected.used,
    rulesTotal: selected.total,
    rulesExcluded: selected.excluded,
    ruleSource: selected.source,
    ruleVersion: selected.version,
    ruleLoadError: selected.lastError || ''
  };

  if (!text.trim()) {
    return Object.assign(base, {
      ok: true, engine: 'none', modelStatus: '无待检文字',
      hits: [], hallucinatedIds: [], note: '没有可检查的文字'
    });
  }

  const aiEnabled = !!(cfg.ai && cfg.ai.enabled);

  // 模型未启用 / 无候选规则 / 知识库加载失败 → 明文匹配，状态写明
  if (!aiEnabled) {
    return Object.assign(base, {
      ok: true, engine: 'lexical', modelStatus: '未启用（当前为明文规则比对）',
      hits: lexicalHits(selected.rules, text), hallucinatedIds: [],
      note: '提示不是判决；最终结果由你判断'
    });
  }
  if (!selected.rules.length) {
    return Object.assign(base, {
      ok: true, engine: 'lexical', modelStatus: '未生效（本场景没有可用规则）',
      hits: [], hallucinatedIds: [], note: '本次场景筛出 0 条规则，请检查市场/内容类型选择或知识库标签'
    });
  }
  if (selected.lastError) {
    return Object.assign(base, {
      ok: true, engine: 'lexical', modelStatus: '未生效（知识库加载失败：' + selected.lastError + '）',
      hits: lexicalHits(selected.rules, text), hallucinatedIds: [],
      note: '已退回内置规则，仅明文比对'
    });
  }

  try {
    // 先 resolve 一次，让配置/凭证错误在调用前就暴露
    const resolved = resolve(cfg, secrets);
    const reply = await chat(cfg, secrets, [
      { role: 'system', content: SYSTEM_PROMPT },
      { role: 'user', content: buildUserPrompt(selected.rules, text) }
    ], { maxTokens: Number((cfg.ai && cfg.ai.maxTokens) || 1200) });

    const parsed = parseModelJson(reply.text);
    const allowed = new Set(selected.rules.map(r => String(r.id)));
    const validIds = [];
    const hallucinatedIds = [];
    parsed.forEach(h => {
      if (allowed.has(h.ruleId)) {
        if (validIds.indexOf(h.ruleId) < 0) validIds.push(h.ruleId);
      } else {
        hallucinatedIds.push(h.ruleId);
      }
    });

    // 回查完整卡片：模型只给 id，正文一律来自知识库
    const full = ruleEngine.byIds(validIds);
    const reasonMap = {};
    parsed.forEach(h => { if (allowed.has(h.ruleId)) reasonMap[h.ruleId] = h; });
    const hits = full.map(r => {
      const extra = reasonMap[r.id] || {};
      return Object.assign({}, r, {
        sourceHint: extra.reason || '模型命中',
        confidence: extra.confidence === undefined ? null : extra.confidence,
        engine: 'ai'
      });
    });

    return Object.assign(base, {
      ok: true, engine: 'ai',
      modelStatus: '生效 · ' + resolved.provider + ' / ' + resolved.model,
      model: reply.model || resolved.model,
      usage: reply.usage,
      hits, hallucinatedIds,
      note: '提示不是判决；模型只挑选规则 id，规则正文来自知识库'
    });
  } catch (e) {
    return Object.assign(base, {
      ok: true, engine: 'lexical',
      modelStatus: '未生效（' + (e.message || String(e)) + '）',
      hits: lexicalHits(selected.rules, text), hallucinatedIds: [],
      note: '已退回明文规则比对，未静默跳过'
    });
  }
}

module.exports = { match, buildUserPrompt, parseModelJson, lexicalHits, SYSTEM_PROMPT };
