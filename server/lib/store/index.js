'use strict';
const { createSqliteStore } = require('./sqlite.js');
const { createFeishuStore } = require('./feishu.js');
const { SERVER_DIR } = require('../config.js');

function createStore(cfg) {
  if (cfg.storage.driver === 'sqlite') return createSqliteStore(cfg, SERVER_DIR);
  if (cfg.storage.driver === 'feishu') return createFeishuStore(cfg);
  throw new Error('未知存储驱动：' + cfg.storage.driver);
}

module.exports = { createStore };
