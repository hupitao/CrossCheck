'use strict';
/* 服务端落库验证桩：模拟 DOM + 假 fetch，验证默认关、成功/失败语义、改选不重复写。
 * 用法：node tools/verify-server-sync.js */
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
    addEventListener() {}, removeEventListener() {}, closest() { return null; }, contains() { return false; }
  };
  let text = '';
  Object.defineProperty(el, 'textContent', {
    get() { return text + el.children.map(allText).join(''); },
    set(v) { text = String(v == null ? '' : v); el.children.forEach(c => { c.parentNode = null; }); el.children = []; }
  });
  return el;
}
function allText(el) { return (el.textContent || '') + (el.children || []).map(allText).join(''); }
function findAllByTag(root, tag, out) {
  out = out || [];
  if (root.tagName === tag) out.push(root);
  root.children.forEach(c => findAllByTag(c, tag, out));
  return out;
}
function findByClass(root, cls) {
  if (root.className && String(root.className).split(/\s+/).indexOf(cls) >= 0) return root;
  for (const c of root.children) { const r = findByClass(c, cls); if (r) return r; }
  return null;
}

const store = {};
const localStorage = {
  getItem(k) { return Object.prototype.hasOwnProperty.call(store, k) ? store[k] : null; },
  setItem(k, v) { store[k] = String(v); }, removeItem(k) { delete store[k]; }
};
const body = makeEl('body');
const document = {
  head: makeEl('head'), body, title: 'sync-verify', activeElement: null,
  createElement: makeEl,
  createTextNode(t) { const n = makeEl('#text'); n.textContent = t; return n; },
  querySelector(sel) { return sel === '.cc-panel' ? findByClass(body, 'cc-panel') : null; },
  addEventListener() {}, removeEventListener() {}
};
const window = { document, localStorage, console, getSelection() { return { toString() { return ''; } }; } };
window.window = window;

let mode = 'ok';
const calls = [];
function fakeFetch(url, opts) {
  calls.push({ url, body: opts && opts.body ? JSON.parse(opts.body) : null, method: opts && opts.method });
  if (mode === 'fail') return Promise.reject(new Error('ECONNREFUSED'));
  return Promise.resolve({
    status: 200,
    json() { return Promise.resolve({ ok: true, id: 'recRemote1', driver: 'sqlite' }); }
  });
}
const ctx = vm.createContext({ window, document, localStorage, console, Date, JSON, String, Array, Object, Math, fetch: fakeFetch });

vm.runInContext(fs.readFileSync(path.join(ROOT, 'assets/data.js'), 'utf8'), ctx, { filename: 'data.js' });
vm.runInContext(fs.readFileSync(path.join(ROOT, 'inspector/adapters.js'), 'utf8'), ctx, { filename: 'adapters.js' });
vm.runInContext(fs.readFileSync(path.join(ROOT, 'inspector/panel.js'), 'utf8'), ctx, { filename: 'panel.js' });

const CC = window.CrossCheck;
const data = window.CC_DATA;
const demoText = data.rules.map(r => (r.signal || []).join(' ')).join(' ');
const flush = () => new Promise(r => setImmediate(r));
let pass = 0, fail = 0;
function check(name, actual, expected) {
  const ok = String(actual) === String(expected);
  console.log((ok ? 'PASS ' : 'FAIL ') + name + '  actual=' + actual + ' expected=' + expected);
  ok ? pass++ : fail++;
}
const inputs = findAllByTag(body, 'INPUT');
const serverInput = inputs.find(i => i.getAttribute('aria-label') === '记录服务器地址');
const selects = findAllByTag(body, 'SELECT');
const marketSel = selects.find(s => s.getAttribute('aria-label') === '目标市场');

(async () => {
  check('服务端输入框存在', !!serverInput, true);

  CC.check(demoText);
  check('默认无服务端地址不发起请求', calls.length, 0);
  check('默认同步状态=off', CC.getStatus().syncState, 'off');

  serverInput.value = 'http://127.0.0.1:8787';
  serverInput.onchange();
  check('地址已持久化', store['cc.serverUrl.v2'], 'http://127.0.0.1:8787');

  CC.check(demoText);
  check('检测触发一次写入', calls.length, 1);
  check('写入端点正确', calls[0].url, 'http://127.0.0.1:8787/api/records');
  check('记录带市场', calls[0].body.market, '美国');
  check('记录带命中6条', calls[0].body.hits.length, 6);
  check('记录带场景统计', calls[0].body.rulesTotal + '/' + calls[0].body.rulesUsed, '6/6');
  await flush(); await flush();
  check('成功后状态=ok', CC.getStatus().syncState, 'ok');
  check('成功回显记录 id', CC.getStatus().lastRecordId, 'recRemote1');

  marketSel.value = '中东';
  marketSel.onchange();
  check('改选场景不重复落库', calls.length, 1);

  mode = 'fail';
  CC.check(demoText);
  await flush(); await flush();
  check('失败后状态=error', CC.getStatus().syncState, 'error');
  check('失败不影响本地命中', CC.getStatus().lastHits, 6);
  const panelText = allText(document.querySelector('.cc-panel'));
  check('失败文案明确', panelText.indexOf('服务端落库失败（本地结果仍有效）') >= 0, true);

  serverInput.value = '';
  serverInput.onchange();
  CC.check(demoText);
  check('清空地址后不再写入', calls.length, 2);

  console.log('\n合计 PASS=' + pass + ' FAIL=' + fail);
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
