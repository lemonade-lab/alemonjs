// Only install in a dedicated soak process. Never patch the application at runtime.
import fs from 'node:fs';
import { join, sep } from 'node:path';
import { setImmediate } from 'node:timers';
import { syncBuiltinESMExports } from 'node:module';
import { performance } from 'node:perf_hooks';

export function installProbe(pkg) {
  const entryPrefix = fs.realpathSync.native(pkg) + sep;
  const apiPrefix = join(entryPrefix, 'route', 'api') + sep;
  const breakdown = process.env.ALEMON_SOAK_BREAKDOWN === '1';
  const restore = [];
  let sample;
  for (const [owner, key] of [
    [fs, 'lstatSync'],
    [fs, 'statSync'],
    [fs.realpathSync, 'native']
  ]) {
    const original = owner[key];
    restore.push(() => {
      owner[key] = original;
    });
    owner[key] = function (...args) {
      if (!sample) return original.apply(this, args);
      const start = performance.now();
      let missing = false;
      try {
        const result = original.apply(this, args);
        missing = result === undefined;
        return result;
      } finally {
        const ms = performance.now() - start;
        sample.calls++;
        const guardMiss = missing && key === 'lstatSync' && typeof args[0] === 'string' && args[0].includes('_middleware.');
        if (sample.groups) {
          let group;
          if (guardMiss) {
            const path = args[0];
            group = path.startsWith(apiPrefix) ? 'apiMiss' : path.startsWith(entryPrefix) ? 'entryMiss' : 'outerMiss';
          } else if (key === 'native') group = 'realpath';
          else if (missing) group = 'otherMiss';
          else group = args[1]?.bigint ? 'revision' : 'otherHit';
          const stats = (sample.groups[group] ??= { calls: 0, ms: 0 });
          stats.calls++;
          stats.ms += ms;
        }
        if (guardMiss) {
          sample.absent++;
          sample.absentMs += ms;
        }
        if (key === 'native') sample.realpaths++;
        sample.fs += ms;
        sample.longest = Math.max(sample.longest, ms);
      }
    };
  }
  syncBuiltinESMExports();
  return {
    start() {
      sample = {
        groups: breakdown ? {} : undefined,
        absent: 0,
        absentMs: 0,
        calls: 0,
        realpaths: 0,
        fs: 0,
        longest: 0,
        before: [],
        inside: [],
        finish: [],
        bursts: []
      };
    },
    request(ctx, start) {
      const window = sample;
      const entered = start;
      if (!window.burst) {
        const burst = (window.burst = { n: 0, fs: window.fs });
        setImmediate(() => {
          burst.ms = performance.now() - entered;
          burst.fs = window.fs - burst.fs;
          window.bursts.push(burst);
          window.burst = undefined;
        });
      }
      window.burst.n++;
      ctx.state.mark = phase => {
        const now = performance.now();
        window[phase].push(now - start);
        start = now;
      };
      ctx.res.once('finish', () => ctx.state.mark('finish'));
    },
    stop(n, pct, round, successes = n) {
      const { groups, absent, absentMs, calls, realpaths, fs, longest, before, inside, finish, bursts } = sample;
      sample = undefined;
      const p99 = values =>
        !values.length
          ? null
          : pct(
              values.sort((a, b) => a - b),
              0.99
            );
      // Rejected requests can finish before a guard or handler is entered.
      if (finish.length !== n || inside.length !== successes || before.length < successes || before.length > n) {
        throw Error('Incomplete phase timing');
      }
      const costs = {};
      if (groups) {
        let total = 0;
        for (const [name, value] of Object.entries(groups)) {
          total += value.calls;
          costs[name] = { calls: round(value.calls / n), us: round((value.ms * 1000) / n) };
        }
        if (total !== calls) throw Error('Incomplete file query breakdown');
      }
      const slowest = bursts.sort((a, b) => b.ms - a.ms)[0];
      return {
        ...(groups ? { costs } : {}),
        absentPerRequest: round(absent / n),
        absentUsPerRequest: round((absentMs * 1000) / n),
        realpathsPerRequest: round(realpaths / n),
        fsCallsPerRequest: round(calls / n),
        fsUsPerRequest: round((fs * 1000) / n),
        maxFsMs: round(longest),
        toMiddlewareP99: p99(before),
        toHandlerP99: p99(inside),
        toFinishP99: p99(finish),
        longestBurst: slowest ? { n: slowest.n, ms: round(slowest.ms), fsMs: round(slowest.fs) } : null
      };
    },
    close() {
      for (const undo of restore) undo();
      syncBuiltinESMExports();
    }
  };
}
