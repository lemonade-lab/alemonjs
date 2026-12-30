import { createServer } from 'node:net';
import { once } from 'node:events';
import { spawn } from 'node:child_process';
import { closeAllInstances } from '@alemonjs/db';
export async function startRedis(t, dir) {
  const listener = createServer();
  listener.listen(0, '127.0.0.1');
  await once(listener, 'listening');
  const port = listener.address().port;
  await new Promise(resolve => listener.close(resolve));
  const child = spawn(
    process.env.REDIS_SERVER,
    ['--port', String(port), '--bind', '127.0.0.1', '--dir', dir, '--save', '', '--appendonly', 'no', '--daemonize', 'no'],
    { stdio: ['ignore', 'pipe', 'ignore'] }
  );
  const stopped = once(child, 'exit');
  t.after(async () => {
    try {
      await closeAllInstances();
    } finally {
      child.kill('SIGTERM');
      await stopped;
    }
  });
  await Promise.race([
    new Promise(resolve =>
      child.stdout.on('data', data => {
        if (data.toString().includes('Ready to accept connections')) resolve();
      })
    ),
    stopped.then(() => {
      throw Error('temporary Redis exited before startup');
    })
  ]);
  return port;
}
