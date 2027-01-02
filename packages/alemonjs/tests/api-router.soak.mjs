// Run as a separate process with --expose-gc. Forced collections are outside measured intervals.
import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { performance, PerformanceObserver, monitorEventLoopDelay, constants } from 'node:perf_hooks';
import { setImmediate as tick } from 'node:timers/promises';
import { promiseHooks } from 'node:v8';
import Koa from 'koa';
import { loadAppPackage, reloadAppPackage, unloadAppPackage, shutdownLogger } from 'alemonjs';
import { createTestApp } from 'alemonjs/testing';
import router from '../lib/application/runtime/http/routers/router.js';
import { getChildrenApp } from '../lib/application/runtime/store.js';
import { generationStats } from '../lib/application/runtime/load-modules/app-import.js';
import { consoleSession } from './console-session.mjs';

assert.ok(global.gc, 'run node --expose-gc');
const [count = 30000, parallel = 64, reloads = 300, afterCount = Math.min(count, 5000)] = process.argv.slice(2).map(Number);
for (const n of [count, parallel, reloads, afterCount]) assert.ok(Number.isSafeInteger(n) && n > 0);
const log = (phase, details) => console.log('SOAK', phase, JSON.stringify(details));
const round = n => Number(n.toFixed(2));
const pct = (sorted, p) => round(sorted[Math.max(0, Math.ceil(sorted.length * p) - 1)] || 0);
const events = [];
const observer = new PerformanceObserver(list => {
  for (const e of list.getEntries()) events.push({ at: e.startTime, ms: e.duration, kind: e.detail.kind });
});
const gcStats = (start, end) => {
  const batch = events.filter(e => e.at >= start && e.at < end);
  const ms = batch.map(e => e.ms).sort((a, b) => a - b);
  return {
    count: ms.length,
    major: batch.filter(e => e.kind === constants.NODE_PERFORMANCE_GC_MAJOR).length,
    totalMs: round(ms.reduce((x, y) => x + y, 0)),
    p99: pct(ms, 0.99),
    max: pct(ms, 1)
  };
};
const memory = async () => {
  for (let i = 0; i < 2; i++) {
    await tick();
    global.gc();
  }
  await tick();
  const { heapUsed, rss, external } = process.memoryUsage();
  return { heapMiB: round(heapUsed / 1048576), rssMiB: round(rss / 1048576), externalMiB: round(external / 1048576), ...generationStats() };
};
const modules = fileURLToPath(new URL('../node_modules/', import.meta.url));
await mkdir(modules, { recursive: true });
const name = 'api-soak-' + randomUUID();
const pkg = join(modules, name);
await mkdir(pkg);
const app = createTestApp();
let server, client, clientExit;
let serverTimes, queueTimes;
let completed = 0;
const isolated = process.env.ALEMON_ISOLATED === '1';
const rate = Number(process.env.ALEMON_SOAK_RATE ?? 0);
assert.ok(Number.isSafeInteger(rate) && rate >= 0 && (!rate || isolated));
const overlap = Number(process.env.ALEMON_SOAK_OVERLAP ?? 0);
assert.ok(Number.isSafeInteger(overlap) && overlap >= 0 && (!overlap || isolated));
const followParallel = Number(process.env.ALEMON_SOAK_FOLLOW_PARALLEL ?? 0);
assert.ok(Number.isSafeInteger(followParallel) && followParallel >= 0 && (!followParallel || overlap > parallel));
const paired = process.env.ALEMON_SOAK_PAIRED === '1';
assert.ok(!paired || followParallel > 0);
const resetClock = process.env.ALEMON_SOAK_RESET_CLOCK === '1';
const traceImports = process.env.ALEMON_SOAK_IMPORT_TIMING === '1';
assert.ok(!resetClock || (paired && rate));
assert.ok(!traceImports || paired);
let trace;
let enter;
let followProbe;
const queue = isolated && process.env.ALEMON_QUEUE_PROBE === '1';
const lag = monitorEventLoopDelay({ resolution: 10 });
const refs = [];
const probe = isolated && process.env.ALEMON_API_PROBE === '1' ? (await import('./api-router.probe.mjs')).installProbe(pkg) : undefined;
try {
  const depth = Number(process.env.ALEMON_API_DEPTH ?? 0);
  assert.ok(Number.isInteger(depth) && depth >= 0 && depth <= 32);
  const stride = Number(process.env.ALEMON_API_STRIDE ?? 1);
  assert.ok(Number.isInteger(stride) && stride >= 1 && stride <= 32);
  const marker = label => (traceImports ? `globalThis[${JSON.stringify(name)}](v,${JSON.stringify(label)});` : '');
  if (traceImports) {
    globalThis[name] = (version, label) => {
      if (trace) trace.modules.push({ version, label, at: performance.now() });
    };
  }
  const suffix = 'd/'.repeat(depth);
  const dir = join(pkg, 'route', 'api');
  await mkdir(dir, { recursive: true });
  await writeFile(join(pkg, 'package.json'), JSON.stringify({ type: 'module', main: 'index.js' }));
  const moduleCache = process.env.ALEMON_MODULE_CACHE === '1';
  const middlewareBoundary = process.env.ALEMON_API_BOUNDARY === 'api' ? 'api' : undefined;
  const registration =
    moduleCache || middlewareBoundary ? 'register:()=>createApiRouter(import.meta.url,' + JSON.stringify({ moduleCache, middlewareBoundary }) + ')' : '';
  await writeFile(
    join(pkg, 'index.js'),
    `import {defineChildren} from '${import.meta.resolve('alemonjs')}';
    import {createApiRouter} from '${import.meta.resolve('alemonjs/router')}';
    export default defineChildren({${registration}})`
  );
  await writeFile(
    join(dir, '_middleware.js'),
    `import {v} from '../../v.js';${marker('guard0')}export default async(c,n)=>{${traceImports ? 'c.state.onGuard?.();' : ''}${
      probe ? "c.state.mark?.('before');" : ''
    }c.state.v=v;c.state.layer=0;${overlap ? 'if(c.state.enter)await c.state.enter(v);' : ''}await n()}`
  );
  for (let i = 1; i <= depth; i++) {
    const child = join(dir, 'd/'.repeat(i));
    await mkdir(child);
    if (i % stride) continue;
    await writeFile(
      join(child, '_middleware.js'),
      `import {v} from '${'../'.repeat(i + 2)}v.js';${marker('guard' + i)}export default async(c,n)=>{if(c.state.v!==v||++c.state.layer!==${
        i / stride
      })throw Error('Mixed middleware versions');await n()}`
    );
  }
  await writeFile(
    join(dir, suffix, 'check.js'),
    `import {v} from '${'../'.repeat(depth + 2)}v.js';${marker('handler')}export const GET=c=>{${
      probe ? "c.state.mark?.('inside');" : ''
    }if(c.state.layer!==${Math.floor(depth / stride)})throw Error('Missing middleware');c.body=c.state.v+'-'+v}`
  );
  const links = process.env.ALEMON_SOAK_LINKS === '1';
  if (links) {
    const files = [join(dir, suffix, 'check.js')];
    for (let i = 0; i <= depth; i += stride) files.push(join(dir, 'd/'.repeat(i), '_middleware.js'));
    for (const file of files) {
      const target = file + '.target.js';
      await rename(file, target);
      await symlink(basename(target), file, 'file');
    }
  }
  const directoryLink = process.env.ALEMON_SOAK_DIRECTORY_LINK === '1';
  if (directoryLink) {
    await rename(dir, join(pkg, 'route', 'api-target'));
    await symlink('api-target', dir, 'dir');
  }
  const update = i => writeFile(join(pkg, 'v.js'), 'export const v=' + i);
  await update(0);
  await app.run(() => loadAppPackage(name));
  const routes = router.routes();
  if (isolated) {
    client = fork(new URL('./api-router.client.mjs', import.meta.url), [], { serialization: 'advanced', execArgv: [] });
    clientExit = once(client, 'exit');
  }
  server = new Koa()
    .use((ctx, next) => {
      const start = queue || serverTimes || followProbe || trace ? performance.now() : 0;
      if (queue) ctx.set('x-soak-entered', String(performance.timeOrigin + start));
      if (enter) ctx.state.enter = enter;
      else if (followProbe) {
        if (followProbe.count === 0) probe.start();
        followProbe.count++;
        probe.request(ctx, start);
      }
      if (trace && !ctx.state.enter && !trace.guard) {
        trace.entry ??= start;
        trace.arrivals++;
        const sample = trace;
        ctx.state.onGuard = () => {
          sample.guard ??= performance.now();
        };
      }
      if (serverTimes) {
        probe?.request(ctx, start);
        ctx.res.once('finish', () => {
          serverTimes[completed++] = performance.now() - start;
        });
      }
      return app.run(() => routes(ctx, next));
    })
    .listen(0, '127.0.0.1');
  await once(server, 'listening');
  const headers = { Authorization: 'Bearer ' + (await consoleSession()) };
  const url = 'http://127.0.0.1:' + server.address().port + '/apps/' + name + '/api/' + suffix + 'check';
  const request = async v => {
    const result = await fetch(url, { headers });
    const body = await result.text();
    assert.equal(result.status, 200);
    assert.equal(body, v + '-' + v);
  };
  const batch = async (n, v, times, crossing = false, control = false) => {
    if (client) {
      const result = await new Promise((resolve, reject) => {
        const cleanup = () => {
          client.off('exit', exit);
          client.off('message', receive);
          client.off('error', fail);
        };
        const fail = error => {
          cleanup();
          reject(error);
        };
        const exit = () => fail(Error('Client exited early'));
        const receive = value => {
          cleanup();
          resolve(value);
        };
        client.once('exit', exit);
        client.once('message', receive);
        client.once('error', fail);
        client.send(
          {
            url,
            headers,
            n,
            parallel,
            v,
            followParallel,
            control,
            resetClock,
            rate: times || crossing ? rate : 0,
            overlap: crossing,
            queue: queue && (crossing || Boolean(times))
          },
          error => {
            if (error) fail(error);
          }
        );
      });
      if (result.error) throw Error(result.error);
      assert.equal(result.times.length, n);
      if (queue && times && !crossing) {
        assert.ok(result.phases);
        queueTimes = result.phases;
      }
      times?.set(result.times);
      return crossing ? result : undefined;
    }
    let j = 0;
    await Promise.all(
      Array.from({ length: Math.min(n, parallel) }, async () => {
        while (j < n) {
          const i = j++;
          const t = performance.now();
          await request(v);
          if (times) times[i] = performance.now() - t;
        }
      })
    );
  };
  const traffic = async (label, total, v, steps) => {
    const allClient = client ? new Float64Array(total) : undefined;
    const allServer = client ? new Float64Array(total) : undefined;
    let offset = 0;
    for (let step = 1; step <= steps; step++) {
      const n = Math.floor((total * step) / steps) - Math.floor((total * (step - 1)) / steps);
      if (!n) continue;
      const times = new Float64Array(n);
      if (client) {
        completed = 0;
        serverTimes = new Float64Array(n);
      }
      events.length = 0;
      lag.reset();
      lag.enable();
      probe?.start();
      let created = 0;
      const stopCounting =
        process.env.ALEMON_COUNT_PROMISES === '1'
          ? promiseHooks.onInit(() => {
              created++;
            })
          : undefined;
      const cpuStart = process.cpuUsage();
      const start = performance.now();
      try {
        await batch(n, v, times);
      } finally {
        stopCounting?.();
      }
      const end = performance.now();
      const cpu = process.cpuUsage(cpuStart);
      lag.disable();
      await tick();
      await tick();
      const gc = gcStats(start, end);
      // Match the actual P99 request before sorting. Independent phase
      // percentiles cannot be added to reconstruct a single request.
      let queueStats;
      if (queueTimes) {
        const ordered = times.slice().sort();
        const index = times.indexOf(ordered[Math.ceil(n * 0.99) - 1]);
        queueStats = {};
        for (const [name, values] of Object.entries(queueTimes)) {
          assert.equal(values.length, n);
          queueStats[name] = { atP99: round(values[index]), p99: pct(values.sort(), 0.99) };
        }
        queueTimes = undefined;
      }
      times.sort();
      if (serverTimes) {
        assert.equal(completed, n);
        allClient.set(times, offset);
        allServer.set(serverTimes, offset);
        offset += n;
        serverTimes.sort();
      }
      log(label, {
        step,
        n,
        ...(stopCounting ? { promisesPerRequest: round(created / n) } : {}),
        cpuUsPerRequest: round((cpu.user + cpu.system) / n),
        seconds: round((end - start) / 1000),
        rps: Math.round((n * 1000) / (end - start)),
        ...(serverTimes ? { serverP99: pct(serverTimes, 0.99) } : {}),
        p50: pct(times, 0.5),
        p95: pct(times, 0.95),
        p99: pct(times, 0.99),
        max: pct(times, 1),
        ...(probe ? { probe: probe.stop(n, pct, round) } : {}),
        ...(queueStats ? { queueStats } : {}),
        loopP99: round(lag.percentile(99) / 1e6),
        gc,
        ...(await memory())
      });
      serverTimes = undefined;
    }
    if (client) {
      assert.equal(offset, total);
      log('pooled', { phase: label, n: total, p99: pct(allClient.sort(), 0.99), serverP99: pct(allServer.sort(), 0.99) });
    }
  };
  log('setup', {
    isolated,
    observation: process.env.ALEMON_PROMISE_OBSERVATION === 'scoped' ? 'scoped' : 'compat',
    node: process.version,
    count,
    parallel,
    reloads,
    afterCount,
    depth,
    stride,
    links,
    directoryLink,
    rate,
    overlap,
    followParallel,
    paired,
    resetClock,
    traceImports,
    moduleCache,
    middlewareBoundary,
    queue,
    probe: Boolean(probe)
  });
  observer.observe({ entryTypes: ['gc'] });
  await batch(Math.min(1000, count), 0);
  log('warm', await memory());
  await traffic('steady', count, 0, 5);
  let since = performance.now();
  events.length = 0;
  const crossingBatch = async (i, control, pair) => {
    // Hold a full wave at the old guard until reload starts. Never wait
    // for the reload to finish inside the guard: disposal may need it.
    const wave = Math.min(parallel, overlap);
    let pending = 0;
    let start;
    const entered = new Promise(resolve => {
      start = resolve;
    });
    enter = async version => {
      assert.equal(version, control ? i : i - 1);
      if (++pending === wave) {
        enter = undefined;
        start();
      }
      await entered;
      await tick();
    };
    if (traceImports) trace = { arrivals: 0, modules: [] };
    const waveStart = performance.now();
    lag.reset();
    lag.enable();
    const requests = batch(overlap, i, undefined, true, control);
    try {
      await Promise.race([entered, requests.then(() => assert.fail('No guard entered'))]);
      if (paired && probe) followProbe = { count: 0 };
      const begin = performance.now();
      const [result, ready] = await Promise.all([
        requests,
        control
          ? null
          : app.run(async () => {
              await reloadAppPackage(name);

              return performance.now() - begin;
            })
      ]);
      const waveEnd = performance.now();
      lag.disable();
      await tick();
      await tick();
      const { times, statuses, successes, first, firstAt, phases } = result;
      assert.equal(pending, wave);
      assert.ok(Number.isFinite(result.batchMs) && result.batchMs > 0);
      if (followParallel) assert.ok(Number.isFinite(result.followMs) && result.followMs > 0);
      assert.equal(statuses.current + statuses.unavailable, overlap);
      if (control) assert.equal(statuses.unavailable, 0);
      else assert.ok(statuses.unavailable >= wave);
      assert.equal(successes.length, overlap);
      assert.equal(first === -1, statuses.current === (control ? wave : 0));
      if (first !== -1) assert.equal(successes[first], 1);
      if (queue) assert.ok(phases);
      let queries;
      if (followProbe) {
        assert.equal(followProbe.count, overlap - wave);
        queries = probe.stop(followProbe.count, pct, round, statuses.current - (control ? wave : 0));
        followProbe = undefined;
      }
      const groups = { held: [], extra503: [], subsequent: [] };
      for (let j = 0; j < overlap; j++) {
        if (j < wave) groups.held.push(j);
        else if (!successes[j]) groups.extra503.push(j);
        else if (j !== first) groups.subsequent.push(j);
      }
      const breakdown = {};
      for (const [label, indices] of Object.entries(groups)) {
        if (!indices.length) continue;
        indices.sort((a, b) => times[a] - times[b]);
        const index = indices[Math.ceil(indices.length * 0.99) - 1];
        const atP99 = {};
        if (phases) {
          let sum = 0;
          for (const [phase, values] of Object.entries(phases)) {
            sum += values[index];
            atP99[phase] = round(values[index]);
          }
          assert.ok(Math.abs(sum - times[index]) < 0.001);
        }
        breakdown[label] = { n: indices.length, p99: round(times[index]), ...(phases && { atP99 }) };
      }
      let imports;
      if (trace) {
        const expected = ['handler'];
        for (let j = depth - (depth % stride); j >= 0; j -= stride) expected.push('guard' + j);
        if (control || statuses.current) {
          assert.deepEqual(
            trace.modules.map(m => m.label),
            control ? [] : expected
          );
          assert.ok(trace.guard >= trace.entry);
        }
        for (const m of trace.modules) {
          assert.equal(m.version, i);
          assert.ok(m.at >= trace.entry, 'Module evaluated before follow-up traffic');
        }
        imports = {
          ingressMs: round(trace.entry - begin),
          arrivals: trace.arrivals,
          guardMs: trace.guard ? round(trace.guard - trace.entry) : null,
          evaluations: trace.modules.map(m => [m.label, round(m.at - trace.entry)])
        };
      }
      log(control ? 'control' : 'overlap', {
        i,
        pair,
        wave,
        queries,
        imports,
        ...statuses,
        readyMs: control ? null : round(ready),
        batchMs: round(result.batchMs),
        ...(followParallel && { followMs: round(result.followMs), followRps: round(((overlap - wave) * 1000) / result.followMs) }),
        completedRps: round((overlap * 1000) / result.batchMs),
        successRps: round((statuses.current * 1000) / result.batchMs),
        loopMaxMs: lag.count ? round(lag.max / 1e6) : null,
        gc: gcStats(waveStart, waveEnd),
        firstSuccessMs: first === -1 ? null : round(firstAt - performance.timeOrigin - begin),
        firstRequestMs: first === -1 ? null : round(times[first]),
        breakdown,
        p99: pct(times.sort(), 0.99)
      });
    } finally {
      lag.disable();
      trace = undefined;
      enter = undefined;
      followProbe = undefined;
      start();
    }
  };
  for (let i = 1; i <= reloads; i++) {
    // Alternate order to avoid always giving one side a warmer server.
    if (paired && i % 2) await crossingBatch(i - 1, true, i);
    refs.push(new WeakRef(app.run(() => getChildrenApp(name))));
    await update(i);
    if (overlap) {
      await crossingBatch(i, false, i);
      if (paired && !(i % 2)) await crossingBatch(i, true, i);
    } else {
      await app.run(() => reloadAppPackage(name));
    }
    if (client) await batch(1, i);
    else await request(i);
    assert.equal(generationStats().generations, 1);
    if (refs.length >= Math.min(200, Math.ceil(reloads / 5)) || i === reloads) {
      const end = performance.now();
      const sample = await memory();
      log('reload', { i, ...sample, oldMounts: refs.filter(ref => ref.deref()).length, gc: gcStats(since, end) });
      refs.length = 0;
      events.length = 0;
      since = performance.now();
    }
  }
  const overflow = Number(process.env.ALEMON_SOAK_OVERFLOW ?? 0);
  assert.ok(Number.isSafeInteger(overflow) && overflow >= 0);
  if (overflow) {
    assert.equal(Number(process.env.ALEMON_APP_RELOAD_LIMIT), reloads);
    const mounted = app.run(() => getChildrenApp(name));
    await update(reloads + 1);
    for (let i = 1; i <= overflow; i++) {
      await assert.rejects(
        app.run(() => reloadAppPackage(name)),
        { code: 'ALEMON_APP_RELOAD_LIMIT' }
      );
      assert.equal(
        app.run(() => getChildrenApp(name)),
        mounted
      );
      if (i % 200 === 0 || i === overflow) {
        if (client) await batch(1, reloads);
        else await request(reloads);
        log('overflow', { i, ...(await memory()) });
      }
    }
  }
  if (client) await batch(Math.min(2000, afterCount), reloads);
  await traffic('after', afterCount, reloads, process.argv[5] ? 5 : 1);
  await app.run(() => unloadAppPackage(name));
  log('unloaded', await memory());
  assert.deepEqual(generationStats(), { generations: 0, directories: 0, retired: 0, users: 0 });
} finally {
  if (traceImports) Reflect.deleteProperty(globalThis, name);
  probe?.close();
  observer.disconnect();
  lag.disable();
  if (client?.connected) client.disconnect();
  if (clientExit) await clientExit;
  if (server) await new Promise(resolve => server.close(resolve));
  await app.dispose();
  await shutdownLogger();
  await rm(pkg, { recursive: true, force: true });
}
log('disposed', await memory());
