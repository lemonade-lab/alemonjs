import { readFileSync } from 'fs';
import { dirname, join } from 'path';
import { fileURLToPath } from 'url';
import { getConfig, getConfigValue } from 'alemonjs';
import { getRedisConfig } from './config.js';
import { type Context } from '@alemonjs/process';
// 当前目录
const __dirname = dirname(fileURLToPath(import.meta.url));

// 被激活的时候。
export const activate = (context: Context) => {
  // 创建一个 webview。
  const webView = context.createSidebarWebView(context);

  // 当命令被触发的时候。
  context.onCommand('open.db', () => {
    const dir = join(__dirname, '../', 'dist', 'index.html');
    const scriptReg = /<script.*?src="(.+?)".*?>/;
    const styleReg = /<link.*?rel="stylesheet".*?href="(.+?)".*?>/;
    const iconReg = /<link.*?rel="icon".*?href="(.+?)".*?>/g;
    // 创建 webview 路径
    const styleUri = context.createExtensionDir(join(__dirname, '../', 'dist', 'assets', 'index.css'));
    const scriptUri = context.createExtensionDir(join(__dirname, '../', 'dist', 'assets', 'index.js'));
    // 确保路径存在
    const html = readFileSync(dir, 'utf-8')
      .replace(iconReg, '')
      .replace(scriptReg, `<script type="module" crossorigin src="${scriptUri}"></script>`)
      .replace(styleReg, `<link rel="stylesheet" crossorigin href="${styleUri}">`);

    // 立即渲染 webview
    webView.loadWebView(html);
  });

  // 监听 webview 的消息。
  webView.onMessage(data => {
    try {
      if (data.type === 'dialect.form.save') {
        const config = getConfig();
        const value = config.value ?? {};

        if (!value.db) {
          value.db = {};
        }
        value.db.dialect = data.data ?? 'mysql';
        config.saveValue(value);
        context.notification('Dialect 配置保存成功～');
      } else if (data.type === 'dialect.init') {
        const config = getConfigValue() ?? {};

        webView.postMessage({
          type: 'dialect.init',
          data: config.db?.dialect ?? config.dialect ?? 'mysql'
        });
      } else if (data.type === 'redis.form.save') {
        const db = data.data;
        const config = getConfig();
        const value = config.value ?? {};

        if (!value.db) {
          value.db = {};
        }
        const port = Number(db.port ?? 6379);
        const index = Number(db.db ?? 0);
        if (!Number.isInteger(port) || port < 1 || port > 65535 || !Number.isSafeInteger(index) || index < 0) {
          context.notification('Redis 端口或数据库索引无效');
          return;
        }
        value.db.redis = {
          ...getRedisConfig(),
          host: db.host ?? '127.0.0.1',
          port,
          password: db.password ?? '',
          db: index
        };
        config.saveValue(value);
        context.notification('Redis 配置保存成功～');
      } else if (data.type === 'redis.init') {
        const { host = '127.0.0.1', port = 6379, password = '', db = 0 } = getRedisConfig();
        webView.postMessage({
          type: 'redis.init',
          data: { host, port, password, db }
        });
      } else if (data.type === 'mysql.form.save') {
        const db = data.data;
        const config = getConfig();
        const value = config.value ?? {};

        if (!value.db) {
          value.db = {};
        }
        value.db.mysql = {
          host: db.host ?? '127.0.0.1',
          port: db.port ?? 3306,
          user: db.user ?? 'root',
          password: db.password ?? '',
          database: db.database ?? 'alemonjs'
        };
        config.saveValue(value);
        context.notification('MySQL 配置保存成功～');
      } else if (data.type === 'mysql.init') {
        const config = getConfigValue() ?? {};

        webView.postMessage({
          type: 'mysql.init',
          data: config.db?.mysql ?? config.mysql ?? {}
        });
      }
    } catch (e) {
      logger.error(e);
    }
  });
};
