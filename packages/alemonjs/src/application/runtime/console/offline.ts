import { execFile } from 'node:child_process';
import { existsSync, mkdtempSync, realpathSync, rmSync, writeFileSync, readFileSync, statSync } from 'node:fs';
import { join, resolve, basename } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { check, ConsoleError } from './storage.js';

const sandbox = '/usr/bin/sandbox-exec';
const library = fileURLToPath(new URL('../../../', import.meta.url));
let running = false;

export function offlineStatus() {
  return { available: process.platform === 'darwin' && existsSync(sandbox), custom: !!process.env.ALEMON_TEST_HANDLER };
}

// Only the operator may select a trusted, standalone test handler. No executable
// source, paths, configuration or environment variables come from the HTTP client.
export async function offlineRun(input: Record<string, unknown>) {
  check(offlineStatus().available, '当前系统未配置隔离环境，仅支持查看样本', 409);
  check(
    typeof input.kind === 'string'
      && typeof input.text === 'string'
      && input.text.length <= 1000
      && ['group', 'private', 'mention'].includes(String(input.kind)),
    '无效的测试消息'
  );
  check(!running, '已有调试任务', 409);
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'alemon-offline-')));

  running = true;
  try {
    const custom = process.env.ALEMON_TEST_HANDLER;

    if (custom) { check(statSync(custom).size < 128 * 1024 && basename(custom).endsWith('.mjs'), '测试处理器应为单文件 .mjs'); }
    const handler = custom
      ? readFileSync(custom, 'utf8')
      : `export default async (event, next, { Format, useMessage }) => {
      await useMessage()[0].send(Format.create().addText((event.IsAtMe ? '@ ' : '') + event.MessageText).value);
    };`;

    writeFileSync(join(dir, 'handler.mjs'), handler);
    writeFileSync(join(dir, 'sample.json'), JSON.stringify({ kind: input.kind, text: input.text }));
    writeFileSync(join(dir, 'test.yaml'), 'apps: []\n');
    const main = new URL('../../../index.js', import.meta.url).href;
    const testing = new URL('../../../testing/index.js', import.meta.url).href;

    writeFileSync(
      join(dir, 'run.mjs'),
      `
      import { readFileSync } from 'node:fs';
      import { createConnection } from 'node:net';
      import { once } from 'node:events';
      const socket = createConnection(1,'127.0.0.1');
      const [error] = await once(socket, 'error');
      if (!['EPERM','EACCES'].includes(error.code)) throw Error('network probe failed');
      try { readFileSync('/etc/hosts'); throw Error('read probe failed'); }
      catch (e) { if (!['EPERM','EACCES'].includes(e.code)) throw e; }
      const framework = await import(${JSON.stringify(main)});
      const { createTestApp } = await import(${JSON.stringify(testing)});
      const { kind, text } = JSON.parse(readFileSync('sample.json','utf8'));
      const app = createTestApp();
      const event = kind === 'private' ? app.events.privateMessage({ text }) : app.events.groupMessage({ text }, { IsAtMe: kind === 'mention' });
      const start = performance.now();
      const handler = await app.run(() => import('./handler.mjs'));
      const loaded = performance.now();
      const selected = typeof handler.default === 'function' ? (e,next) => handler.default(e,next,framework) : handler.default;
      const result = await app.runHandler(selected, event, 'offline');
      const done = performance.now();
      const output = { handler: ${JSON.stringify(
        custom ? basename(custom) : '内置回声示例'
      )}, event: { name: event.name, IsAtMe: event.IsAtMe, MessageText: event.MessageText },
        messages: result.messages.slice(0,10).map(m => m.text.slice(0,1024)), steps: [
          {label:'标准化测试事件',ms:0}, {label:'载入测试处理器',ms:loaded-start},
          {label:'处理结束，平台动作已接管',ms:done-start}] };
      await app.dispose();
      await framework.shutdownLogger();
      process.stdout.write('\\nOFFLINE_RESULT=' + JSON.stringify(output) + '\\n');
    `
    );
    const deps = [resolve(library, '../node_modules'), resolve(library, '../../../node_modules')].filter(p => existsSync(p) && basename(p) === 'node_modules');
    const profile = `(version 1)(deny default)
      (allow process-exec (literal ${JSON.stringify(realpathSync(process.execPath))}))
      (allow sysctl-read mach-lookup)
      (allow file-read-metadata)
      (allow file-read* (literal "/") (subpath "/System") (subpath "/usr/lib") (subpath "/usr/share") (literal "/dev/urandom")
      ${[realpathSync(process.execPath), realpathSync(library), ...deps.map(p => realpathSync(p)), dir]
        .map(p => '(subpath ' + JSON.stringify(p) + ')')
        .join(' ')})
      (allow file-write* (subpath ${JSON.stringify(dir)}) (literal "/dev/null"))`;
    const { stdout } = await promisify(execFile)(sandbox, ['-p', profile, process.execPath, '--max-old-space-size=128', 'run.mjs'], {
      cwd: dir,
      timeout: 15000,
      killSignal: 'SIGKILL',
      maxBuffer: 128 * 1024,
      env: { HOME: dir, TMPDIR: dir, CFG_PATH: join(dir, 'test.yaml'), LOG_FILE: 'false', LOG_LEVEL: 'off' }
    });
    const line = stdout.trim().split('\n').at(-1);

    check(line.startsWith('OFFLINE_RESULT='), '没有可用的调试结果', 409);

    return JSON.parse(line.slice('OFFLINE_RESULT='.length));
  } catch (error) {
    if (error instanceof ConsoleError) { throw error; }
    throw new ConsoleError('隔离验证或测试处理器执行失败，已停止调试', 409);
  } finally {
    running = false;
    rmSync(dir, { recursive: true, force: true });
  }
}
