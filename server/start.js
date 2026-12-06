'use strict';
/* 启动：node server/start.js   配置：server/config.json（复制 config.example.json） */
const cfgLib = require('./lib/config.js');
const { createApp, VERSION } = require('./lib/http.js');

const cfg = cfgLib.loadConfig();
const app = createApp(cfg);

app.server.listen(cfg.port, cfg.host, () => {
  console.log('[CrossCheck Server] v' + VERSION);
  console.log('  监听      http://' + cfg.host + ':' + cfg.port);
  console.log('  存储驱动  ' + cfg.storage.driver);
  console.log('  管理页    http://' + cfg.host + ':' + cfg.port + '/admin');
  console.log('  配置来源  ' + cfgLib.CONFIG_PATH);
  if (cfg.storage.driver === 'feishu') {
    const s = cfgLib.secrets();
    console.log('  飞书凭证  ' + (s.FEISHU_APP_ID && s.FEISHU_APP_SECRET ? '已设置（环境变量）' : '未设置 → 落库会明确报错'));
  }
  console.log('  按 Ctrl+C 停止');
});

function shutdown() {
  app.close().then(() => { console.log('[CrossCheck Server] 已停止'); process.exit(0); });
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
