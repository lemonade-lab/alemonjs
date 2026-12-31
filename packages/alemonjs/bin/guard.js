import { fork } from 'node:child_process';
import { fileURLToPath } from 'node:url';
const cli = fileURLToPath(new URL('./alemonc.js', import.meta.url));
/** One supervisor owns a detached POSIX process group. Never signal an unrelated PID. */
export function supervise({
  safe = false,
  entry = cli,
  interval = 10000,
  grace = 90000,
  backoff = [5000, 15000, 30000, 60000],
  killGrace = 3000,
  onState = () => {}
} = {}) {
  if (process.platform === 'win32') throw Error('Windows 请使用系统服务管理器');
  if (process.env.ALEMON_GUARDED === '1' || process.env.pm_id !== undefined) throw Error('已由外部守护管理，拒绝嵌套启动');
  let child,
    timer,
    poll,
    stopping = false,
    reason = '',
    failures = [],
    attempt = 0,
    started,
    seen;
  const shutdown = () => {
    stopping = true;
    clearTimeout(timer);
    if (child) terminate('stop');
    else cleanup();
  };
  function cleanup() {
    clearInterval(poll);
    process.off('SIGTERM', shutdown);
    process.off('SIGINT', shutdown);
  }
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
  function terminate(cause) {
    if (!child || child.ending) return;
    const current = child;
    current.ending = cause;
    clearInterval(poll);
    function signal(sig) {
      if (current.pid)
        try {
          process.kill(-current.pid, sig);
        } catch (e) {
          if (e.code !== 'ESRCH') throw e;
        }
    }
    signal('SIGTERM');
    current.force = setTimeout(() => signal('SIGKILL'), killGrace);
  }
  function launch() {
    if (stopping) return;
    const current = (child = fork(entry, ['start', ...(safe ? ['--safe'] : [])], {
      detached: true,
      execArgv: [],
      env: { ...process.env, ALEMON_GUARDED: '1', ALEMON_SAFE_MODE: safe ? '1' : '0', ALEMON_GUARD_REASON: reason }
    }));
    started = performance.now();
    seen = 0;
    onState({ safe, reason, pid: child.pid });
    current.on('message', m => {
      if (current !== child || current.ending) return;
      if (m?.type === 'alemon.heartbeat' && m.phase === (safe ? 'safe' : 'ready')) seen = performance.now();
      if (m?.type === 'alemon.resume' && safe) terminate('resume');
      if (m?.type === 'alemon.module-exit' && !safe) terminate('module-exit');
    });
    poll = setInterval(() => {
      const now = performance.now();
      if (seen ? now - seen >= interval * 3 : now - started >= grace) terminate(seen ? 'heartbeat-timeout' : 'startup-timeout');
    }, interval);
    current.once('error', () => {
      if (!current.pid) exit();
      else terminate('error');
    });
    current.once('exit', exit);
    function exit() {
      if (child !== current) return;
      clearTimeout(current.force);
      clearInterval(poll);
      if (current.pid)
        try {
          process.kill(-current.pid, 'SIGKILL');
        } catch (e) {
          if (e.code !== 'ESRCH') throw e;
        }
      child = undefined;
      if (stopping) {
        cleanup();
        return;
      }
      reason = current.ending || 'exit';
      if (reason === 'resume') {
        safe = false;
        failures = [];
        attempt = 0;
        timer = setTimeout(launch, 100);
        return;
      }
      if (safe) {
        cleanup();
        process.stderr.write('安全模式启动失败，已停止守护，请人工检查\n');
        process.exitCode = 1;
        return;
      }
      const now = performance.now();
      failures = failures.filter(t => now - t < 300000);
      if (!failures.length) attempt = 0;
      failures.push(now);
      safe = failures.length >= 3;
      const delay = backoff[Math.min(attempt++, backoff.length - 1)];
      process.stderr.write('守护恢复 ' + reason + '，' + delay + 'ms 后' + (safe ? '进入安全模式' : '重启') + '\n');
      timer = setTimeout(launch, delay);
    }
  }
  launch();
  return shutdown;
}
