'use strict';
/* rule-v2 文档解析与校验：Obsidian / IMA 共用。
 * 契约真源：assets/providers.js 的 RULE_SCHEMA / RULE_DOC_TEMPLATE。
 * 铁律：缺 counter（相反观点）或 boundary（边界）的条目不进引擎，不猜不补。
 */

const REQUIRED = ['id', 'type', 'signal', 'why', 'counter', 'source', 'level', 'checkable', 'boundary'];
const OPTIONAL = ['url', 'market', 'domain'];

function stripQuotes(s) {
  const t = String(s).trim();
  if (t.length >= 2 && ((t[0] === '"' && t[t.length - 1] === '"') || (t[0] === "'" && t[t.length - 1] === "'"))) {
    return t.slice(1, -1);
  }
  return t;
}

/* 去掉行尾注释：只截 " #" 之后，避免误伤 URL 里的 #fragment */
function stripComment(s) {
  const i = s.indexOf(' #');
  return i >= 0 ? s.slice(0, i).trim() : s.trim();
}

/* 极简 YAML 标量：数组 [a, b] / 布尔 / 字符串。不引第三方依赖。 */
function parseScalar(raw) {
  const v = stripComment(String(raw));
  if (v === '') return '';
  if (/^\[.*\]$/s.test(v)) {
    const inner = v.slice(1, -1).trim();
    if (!inner) return [];
    return inner.split(/[,，]/).map(x => stripQuotes(x.trim())).filter(x => x !== '');
  }
  if (/^(true|false)$/i.test(v)) return /^true$/i.test(v);
  return stripQuotes(v);
}

function parseFrontmatter(md) {
  const text = String(md || '').replace(/^\uFEFF/, '');
  const lines = text.split(/\r?\n/);
  if (lines[0].trim() !== '---') return { meta: {}, body: text };
  let end = -1;
  for (let i = 1; i < lines.length; i++) {
    if (lines[i].trim() === '---') { end = i; break; }
  }
  if (end < 0) return { meta: {}, body: text };
  const meta = {};
  for (let i = 1; i < end; i++) {
    const line = lines[i];
    if (!line.trim() || /^\s*#/.test(line)) continue;
    const m = line.match(/^\s*([A-Za-z0-9_]+)\s*:\s*(.*)$/);
    if (!m) continue;
    meta[m[1].trim()] = parseScalar(m[2]);
  }
  return { meta, body: lines.slice(end + 1).join('\n') };
}

/* 正文章节：## 为什么 / ## 相反观点 / ## 边界 */
function parseSections(body) {
  const out = {};
  const re = /^##\s+(.+?)\s*$/gm;
  const heads = [];
  let m;
  while ((m = re.exec(body)) !== null) heads.push({ title: m[1].trim(), start: m.index, end: re.lastIndex });
  heads.forEach((h, i) => {
    const stop = i + 1 < heads.length ? heads[i + 1].start : body.length;
    out[h.title] = body.slice(h.end, stop).trim();
  });
  return out;
}

function asArray(v) {
  if (Array.isArray(v)) return v.map(String);
  if (v === undefined || v === null || v === '') return [];
  return String(v).split(/[,，]/).map(s => s.trim()).filter(Boolean);
}

/* frontmatter（cc_*）→ rule-v2。缺必填返回 {ok:false, missing:[...]} */
function toRule(meta, body, originInfo) {
  const flat = {};
  Object.keys(meta || {}).forEach(k => {
    flat[k.replace(/^cc_/, '')] = meta[k];
  });
  const sections = parseSections(body || '');
  const why = flat.why || sections['为什么'] || '';
  const counter = flat.counter || sections['相反观点'] || '';
  const boundary = flat.boundary || sections['边界'] || '';
  const rule = {
    id: String(flat.id || '').trim(),
    type: String(flat.type || '').trim(),
    signal: asArray(flat.signal),
    why: String(why).trim(),
    counter: String(counter).trim(),
    source: String(flat.source || '').trim(),
    url: String(flat.url || '').trim(),
    level: String(flat.level || '').trim(),
    checkable: flat.checkable === undefined ? false : (flat.checkable === true || flat.checkable === 'true'),
    boundary: String(boundary).trim(),
    market: asArray(flat.market),
    domain: asArray(flat.domain)
  };
  if (originInfo) Object.assign(rule, originInfo);
  const missing = REQUIRED.filter(k => {
    const v = rule[k];
    if (Array.isArray(v)) return v.length === 0;
    return v === '' || v === undefined || v === null;
  });
  return { ok: missing.length === 0, rule, missing };
}

function validateRule(rule) {
  if (!rule || typeof rule !== 'object') return { ok: false, missing: ['<rule>'] };
  const missing = REQUIRED.filter(k => {
    const v = rule[k];
    if (Array.isArray(v)) return v.length === 0;
    return v === '' || v === undefined || v === null;
  });
  return { ok: missing.length === 0, missing };
}

/* 场景筛选：market + domain 两个维度；无标签 = 通用规则，任何场景都参与。
 * 与 inspector/panel.js 的 filterByContext 语义一致。 */
function filterByContext(rules, context) {
  const ctx = context || {};
  const market = String(ctx.market || '').trim();
  const domain = String(ctx.domain || '').trim();
  const list = Array.isArray(rules) ? rules : [];
  const used = list.filter(r => {
    const ms = asArray(r.market);
    const ds = asArray(r.domain);
    const marketOK = ms.length === 0 || (!!market && ms.indexOf(market) >= 0);
    const domainOK = ds.length === 0 || (!!domain && ds.indexOf(domain) >= 0);
    return marketOK && domainOK;
  });
  return {
    rules: used,
    used: used.length,
    total: list.length,
    excluded: list.length - used.length
  };
}

/* 模型只吃轻量卡片；why/counter/boundary 保留（R1：不能砍掉相反观点） */
function compactRule(r) {
  return {
    id: r.id, type: r.type,
    signal: Array.isArray(r.signal) ? r.signal : [],
    why: r.why || '', counter: r.counter || '', boundary: r.boundary || '',
    level: r.level || '', source: r.source || ''
  };
}

module.exports = {
  REQUIRED, OPTIONAL,
  parseScalar, parseFrontmatter, parseSections, asArray,
  toRule, validateRule, filterByContext, compactRule
};
