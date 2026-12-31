// Run only the mock transport contracts. No external endpoint or user credentials are accepted.
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
const root = fileURLToPath(new URL('../', import.meta.url));
const dir = mkdtempSync(join(tmpdir(), 'alemon-local-platform-'));
const config = join(dir, 'alemon.config.yaml');
try {
  writeFileSync(config, 'apps: {}\n');
  for (const [label, args] of [
    ['双账号重连与心跳', ['packages/qq-bot/tests/console-reconnect.mjs']],
    ['账号路由与实例隔离', ['packages/qq-bot/tests/routing.contract.mjs']],
    ['收发证据、认证、限流及重连', ['--test', '--test-name-pattern=account readiness|offline alert reconnects', 'packages/alemonjs/tests/console-stability.test.mjs', 'packages/alemonjs/tests/console-operations.test.mjs']]
  ]) {
    const result = spawnSync(process.execPath, args, {
      cwd: root, timeout: 45000, encoding: 'utf8',
      env: { PATH: process.env.PATH, HOME: dir, TMPDIR: dir, CFG_PATH: config, NODE_ENV: 'test' }
    });
    if (result.status !== 0 || (args[0] === '--test' && !result.stdout.includes('# pass 2'))) {
      console.error(label, result.error?.message || result.signal || result.status);
      console.error((result.stdout + result.stderr).split('\n').filter(line => /not ok|Error:|error:/.test(line)).slice(0,5).join('\n'));
      process.exitCode = 1;
      break;
    }
    console.log(label + ' 通过');
  }
} finally {
  rmSync(dir, { recursive: true, force: true });
}
console.log('仅本地模拟，真实平台待验收');
