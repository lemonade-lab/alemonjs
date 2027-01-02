import { getConfig } from '../../common/config.js';
import { markPhase } from './health.js';
import { createServer } from './http-server.js';
export function startSafe() {
  process.env.ALEMON_SAFE_MODE = '1';
  process.env.autoPort = 'false';
  const port = Number(process.env.serverPort || getConfig().value.serverPort || 17118);

  if (!Number.isInteger(port) || port < 1 || port > 65535) { throw Error('安全模式端口无效'); }
  createServer(port, () => {
    markPhase('safe');
    process.stderr.write('安全模式，业务未启动 http://127.0.0.1:' + port + '\n');
  });
}
