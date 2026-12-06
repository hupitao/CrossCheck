'use strict';
/* 场景筛选验证桩：零依赖，模拟 DOM 跑 panel.js，验证市场/内容类型筛选与结果回显。
 * 用法：node tools/verify-context.js
 * 覆盖：默认场景、整页命中预期不变、改选即时重算、标签过滤、持久化、记录带场景。 */
const fs = require('fs');
const vm = require('vm');
const path = require('path');
const ROOT = path.resolve(__dirname, '..');

function makeEl(tag) {
  const el = {
    tagName: String(tag).toUpperCase(), children: [], attrs: {}, style: {},
    className: '', value: '', checked: false, parentNode: null,
    appendChild(c) { c.parentNode = this; this.children.push(c); return c; },
    removeChild(c) { const i = this.children.indexOf(c); if (i >= 0) this.children.splice(i, 1); c.parentNode = null; return c; },
    remove() { if (this.parentNode) this.parentNode.removeChild(this); },
    setAttribute(k, v) { this.attrs[k] = String(v); },
    getAttribute(k) { return this.attrs[k] || null; },
    addEventListener() {}, removeEventListener() {},
    closest() { return null; }, contains() { return false; }
  };
  let text = '';
  Object.defineProperty(el, 'textContent', {
    get() { return text + el.children.map(allText).join(''); },
    set(v) { text = String(v == null ? '' : v); el.children.forEach(function (c) { c.parentNode = null; }); el.children = []; }
  });
  return el;
}
function allText(el) { return (el.textContent || '') + (el.children || []).map(allText).join(''); }
function findByClass(root, cls) {
  if (root.className && String(root.className).split(/\s+/).indexOf(cls) >= 0) return root;
  for (const c of root.children) { const r = findByClass(c, cls); if (r) return r; }
  return null;
}
function findByTag(root, tag) {
  if (root.tagName === tag) return root;
  for (const c of root.children) { const r = findByTag(c, tag); if (r) return r; }
  return null;
}
function findAllByTag(root, tag, out) {
  out = out || [];
  if (root.tagName === tag) out.push(root);
  root.children.forEach(function (c) { findAllByTag(c, tag, out); });
  return out;
}

const store = {};
const localStorage = {
  getItem(k) { return Object.prototype.hasOwnProperty.call(store, k) ? store[k] : null; },
  setItem(k, v) { store[k] = String(v); },
  removeItem(k) { delete store[k]; }
};
const head = makeEl('head');
const body = makeEl('body');
const document = {
  head, body, title: 'verify', activeElement: null,
  createElement: makeEl,
  createTextNode(t) { const n = makeEl('#text'); n.textContent = t; return n; },
  querySelector(sel) { return sel === '.cc-panel' ? findByClass(body, 'cc-panel') : null; },
  addEventListener() {}, removeEventListener() {}
};
const window = { document, localStorage, console, getSelection() { return { toString() { return ''; } }; } };
window.window = window;
const ctx = vm.createContext({ window, document, localStorage, console, Date, JSON, String, Array, Object, Math });

vm.runInContext(fs.readFileSync(path.join(ROOT, 'assets/data.js'), 'utf8'), ctx, { filename: 'data.js' });
vm.runInContext(fs.readFileSync(path.join(ROOT, 'inspector/adapters.js'), 'utf8'), ctx, { filename: 'adapters.js' });
vm.runInContext(fs.readFileSync(path.join(ROOT, 'inspector/panel.js'), 'utf8'), ctx, { filename: 'panel.js' });

const CC = window.CrossCheck;
const data = window.CC_DATA;
let pass = 0, fail = 0;
function check(name, actual, expected) {
  const ok = String(actual) === String(expected);
  console.log((ok ? 'PASS ' : 'FAIL ') + name + '  actual=' + actual + ' expected=' + expected);
  ok ? pass++ : fail++;
}
function resultText() {
  const panel = document.querySelector('.cc-panel');
  return allText(panel);
}

/* 1. 默认场景与规则数 */
const s0 = CC.getStatus();
check('默认市场=美国', s0.market, '美国');
check('默认内容类型=通用/未分类', s0.domain, '通用/未分类');
check('默认参与规则数=6', s0.rulesUsed, 6);
check('规则总数=6', s0.rulesTotal, 6);

/* 2. 原模拟页预期：6 条 signal 全拼进去，整页仍命中 6 条 */
const demoText = data.rules.map(function (r) { return (r.signal || []).join(' '); }).join(' ');
CC.check(demoText);
const s1 = CC.getStatus();
check('默认场景整页命中=6', s1.lastHits, 6);
const rt1 = resultText();
check('结果区出现市场回显', rt1.indexOf('本次检测依据：美国市场') >= 0, true);
check('结果区出现参与规则数', rt1.indexOf('参与规则 6/6 条') >= 0, true);
check('结果区出现漏选提示', rt1.indexOf('若这份文案属于别的市场') >= 0, true);

/* 3. 用户改选市场后即时重算 */
const selects = findAllByTag(body, 'SELECT');
const marketSel = selects.find(function (s) { return s.getAttribute('aria-label') === '目标市场'; });
const domainSel = selects.find(function (s) { return s.getAttribute('aria-label') === '内容类型'; });
check('市场下拉存在', !!marketSel, true);
check('内容类型下拉存在', !!domainSel, true);
marketSel.value = '中东';
marketSel.onchange();
check('改选后状态市场=中东', CC.getStatus().market, '中东');
check('改选后自动重算仍命中=6', CC.getStatus().lastHits, 6);
check('改选后结果区回显中东', resultText().indexOf('本次检测依据：中东市场') >= 0, true);
check('场景已持久化', JSON.parse(store['cc.context.v2']).market, '中东');

/* 4. 带标签规则的筛选：给两条规则打标后，默认场景应排除 */
data.rules[0].market = ['中东'];
data.rules[1].domain = ['合同'];
marketSel.value = '美国';
marketSel.onchange();
const s2 = CC.getStatus();
check('打标后美国场景参与=4', s2.rulesUsed, 4);
check('打标后美国场景排除=2', resultText().indexOf('本次排除 2 条') >= 0, true);
marketSel.value = '中东';
marketSel.onchange();
check('切中东后参与=5', CC.getStatus().rulesUsed, 5);

/* 5. 记录带场景字段（模拟点击采纳） */
const buttons = findAllByTag(body, 'BUTTON');
const adopt = buttons.find(function (b) { return b.textContent === '采纳'; });
if (adopt) adopt.onclick();
const records = JSON.parse(store['cc.records.v2'] || '[]');
check('记录写入 1 条', records.length, 1);
check('记录带市场字段', records[0].market, '中东');
check('记录带参与规则数', records[0].rulesUsed, 5);

console.log('\n合计 PASS=' + pass + ' FAIL=' + fail);
process.exit(fail ? 1 : 0);
