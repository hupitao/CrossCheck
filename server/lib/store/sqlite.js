'use strict';
/* 关系型驱动：Node 22 内置 node:sqlite，零外部依赖。 */
const fs = require('node:fs');
const path = require('node:path');

const SCHEMA = `
CREATE TABLE IF NOT EXISTS cc_records (
  id           TEXT PRIMARY KEY,
  checked_at   TEXT NOT NULL,
  scope        TEXT,
  market       TEXT,
  domain       TEXT,
  rules_used   INTEGER,
  rules_total  INTEGER,
  rule_version TEXT,
  text_len     INTEGER,
  text_excerpt TEXT,
  hits         TEXT,
  operator     TEXT,
  received_at  TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_cc_records_checked_at ON cc_records(checked_at);
`;

function norm(row) {
  if (!row) return null;
  let hits = [];
  try { hits = JSON.parse(row.hits || '[]'); } catch (e) { hits = []; }
  return {
    id: row.id,
    checkedAt: row.checked_at,
    scope: row.scope || '',
    market: row.market || '',
    domain: row.domain || '',
    rulesUsed: row.rules_used || 0,
    rulesTotal: row.rules_total || 0,
    ruleVersion: row.rule_version || '',
    textLen: row.text_len || 0,
    textExcerpt: row.text_excerpt || '',
    hits,
    operator: row.operator || '',
    receivedAt: row.received_at
  };
}

function createSqliteStore(cfg, serverDir) {
  let DatabaseSync;
  try {
    ({ DatabaseSync } = require('node:sqlite'));
  } catch (e) {
    throw new Error('SQLite 驱动需要 Node >= 22.5（node:sqlite）。当前 Node ' + process.version + '。');
  }
  const dbPath = path.isAbsolute(cfg.sqlite.path)
    ? cfg.sqlite.path
    : path.resolve(serverDir, cfg.sqlite.path);
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath);
  db.exec(SCHEMA);

  const insert = db.prepare(`INSERT OR REPLACE INTO cc_records
    (id, checked_at, scope, market, domain, rules_used, rules_total, rule_version,
     text_len, text_excerpt, hits, operator, received_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);

  return {
    driver: 'sqlite',
    describe: () => ({ driver: 'sqlite', target: dbPath }),
    async append(rec) {
      insert.run(
        rec.id, rec.checkedAt, rec.scope || '', rec.market || '', rec.domain || '',
        Number(rec.rulesUsed) || 0, Number(rec.rulesTotal) || 0, rec.ruleVersion || '',
        Number(rec.textLen) || 0, rec.textExcerpt || '', JSON.stringify(rec.hits || []),
        rec.operator || '', rec.receivedAt
      );
      return { id: rec.id, driver: 'sqlite' };
    },
    async list(opts) {
      const limit = Math.min(Math.max(Number(opts.limit) || 20, 1), 200);
      const offset = Math.max(Number(opts.offset) || 0, 0);
      const rows = db.prepare('SELECT * FROM cc_records ORDER BY checked_at DESC LIMIT ? OFFSET ?').all(limit, offset);
      const total = db.prepare('SELECT COUNT(*) AS n FROM cc_records').get().n;
      return { items: rows.map(norm), total, limit, offset, hasMore: offset + rows.length < total };
    },
    async test() {
      const n = db.prepare('SELECT COUNT(*) AS n FROM cc_records').get().n;
      return { ok: true, driver: 'sqlite', detail: '表可读写，当前 ' + n + ' 条记录', target: dbPath };
    },
    close() { try { db.close(); } catch (e) {} }
  };
}

module.exports = { createSqliteStore };
