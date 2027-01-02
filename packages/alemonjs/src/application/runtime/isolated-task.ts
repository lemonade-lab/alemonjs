import { Worker } from 'node:worker_threads';
import { fork } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { realpathSync } from 'node:fs';
import { runtimeScope } from '../../common/runtime-scope.js';

export type TaskOptions = {
  name: string;
  intervalMs?: number;
  cron?: string;
  timeout?: number;
  graceMs?: number;
  idempotent?: boolean;
  retries?: number;
  pauseAfter?: number;
} & ({ mode: 'main'; handler: (ctx: { signal: AbortSignal }) => void | Promise<void> } | { mode: 'worker' | 'process'; handler: string | URL; data?: unknown });

export function isolatedTask(opt: Extract<TaskOptions, { mode: 'worker' | 'process' }>, signal: AbortSignal) {
  if (runtimeScope.getStore()) { throw Error('隔离测试运行时禁止启动外部任务'); }
  const entry = new URL('./task-runner.js', import.meta.url);
  const handler = pathToFileURL(realpathSync(opt.handler)).href;
  const input = { handler, data: structuredClone(opt.data) };

  return new Promise<void>((resolve, reject) => {
    const worker = opt.mode === 'worker' ? new Worker(entry, { workerData: input, execArgv: [] }) : undefined;
    const child = worker
      ? undefined
      : fork(fileURLToPath(entry), [], { execArgv: [], serialization: 'advanced', stdio: ['ignore', 'ignore', 'ignore', 'ipc'] });
    let timer: NodeJS.Timeout,
      ok = false,
      failed = false,
      ended = false;
    const terminate = () => {
      if (worker) { void worker.terminate(); } else { child.kill('SIGKILL'); }
    };
    const abort = () => {
      if (ended) { return; }
      timer = setTimeout(terminate, opt.graceMs ?? 3000);
      if (worker) { worker.postMessage({ abort: true }); } else if (child.connected) { child.send({ abort: true }, () => {}); }
    };
    const finish = () => {
      if (ended) { return; }
      ended = true;
      clearTimeout(timer);
      signal.removeEventListener('abort', abort);
      if (signal.aborted) { reject(signal.reason); } else if (ok && !failed) { resolve(); } else { reject(Error('隔离任务退出异常')); }
    };
    const message = (msg: any) => {
      ok = msg?.ok === true;
      if (worker) { terminate(); }
    };

    signal.addEventListener('abort', abort, { once: true });
    if (worker) {
      worker.once('message', message);
      worker.once('error', () => {
        failed = true;
      });
      worker.once('exit', finish);
    } else {
      child.once('message', message);
      child.on('error', () => {
        failed = true;
        if (!child.pid) { finish(); }
      });
      child.once('exit', finish);
      child.send(input, err => {
        if (err) {
          failed = true;
          terminate();
        }
      });
    }
    if (signal.aborted) { abort(); }
  });
}
