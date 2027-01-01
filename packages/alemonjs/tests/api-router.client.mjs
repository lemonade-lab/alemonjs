// Standalone load generator. Only batch commands and results travel over IPC.
import { Agent, get } from 'node:http';
import { performance } from 'node:perf_hooks';
import { setTimeout as delay } from 'node:timers/promises';

const agent = new Agent({ keepAlive: true });
process.on('disconnect', () => agent.destroy());
process.on('message', async ({ url, headers, n, parallel, v, queue, overlap, rate, followParallel, control, resetClock }) => {
  try {
    const statuses = overlap ? { current: 0, unavailable: 0 } : undefined;
    const successes = overlap ? new Uint8Array(n) : undefined;
    let first = -1;
    let firstAt;
    const times = new Float64Array(n);
    const phases = queue ? { send: new Float64Array(n), ingress: new Float64Array(n), headers: new Float64Array(n), body: new Float64Array(n) } : undefined;
    if (rate && phases) phases.pending = new Float64Array(n);
    const origin = performance.now();
    let schedule = origin;
    let next = 0;
    const run = (limit, end) =>
      Promise.all(
        Array.from({ length: Math.min(limit, end - next) }, async () => {
          while (next < end) {
            const i = next++;
            // Assign deadlines independently of completion. Keep the initial
            // overlap wave simultaneous so the guard barrier can fill.
            const slot = overlap ? Math.max(0, i - parallel + 1) : i;
            const due = rate ? schedule + (slot * 1000) / rate : undefined;
            if (rate) {
              let remaining;
              while ((remaining = due - performance.now()) > 0) await delay(Math.ceil(remaining));
            }
            const start = performance.now();
            if (phases?.pending) phases.pending[i] = start - due;
            await new Promise((resolve, reject) => {
              const req = get(url, { headers, agent }, res => {
                if (phases) {
                  const entered = Number(res.headers['x-soak-entered']) - performance.timeOrigin;
                  if (!Number.isFinite(entered)) {
                    res.resume();
                    reject(Error('Missing server arrival timestamp'));
                    return;
                  }
                  phases.ingress[i] = entered - start - phases.send[i];
                  phases.headers[i] = performance.now() - entered;
                }
                let body = '';
                res.setEncoding('utf8');
                res.on('data', chunk => {
                  body += chunk;
                });
                res.once('error', reject);
                res.once('end', () => {
                  if (overlap) {
                    if ((control || i >= parallel) && res.statusCode === 200 && body === v + '-' + v) {
                      successes[i] = 1;
                      statuses.current++;
                      if (i >= parallel && first === -1) {
                        first = i;
                        firstAt = performance.timeOrigin + performance.now();
                      }
                    } else if (!control && res.statusCode === 503 && res.headers['content-type']?.includes('application/json')) {
                      try {
                        if (JSON.parse(body).code !== 503) throw Error('Invalid unavailable response');
                        statuses.unavailable++;
                      } catch (error) {
                        reject(error);
                        return;
                      }
                    } else {
                      reject(Error('Unexpected overlap response ' + res.statusCode + ' for generation ' + v + ': ' + body.slice(0, 80)));
                      return;
                    }
                    resolve();
                    return;
                  }
                  if (res.statusCode !== 200 || body !== v + '-' + v) reject(Error('Unexpected version or status ' + res.statusCode));
                  else resolve();
                });
              });
              if (phases)
                req.once('finish', () => {
                  phases.send[i] = performance.now() - start;
                });
              req.once('error', reject);
              req.setTimeout(30000, () => req.destroy(Error('Request timeout')));
            });
            const elapsed = performance.now() - start;
            times[i] = rate ? elapsed + (start - due) : elapsed;
            if (phases) phases.body[i] = elapsed - phases.send[i] - phases.ingress[i] - phases.headers[i];
          }
        })
      );
    let followMs;
    if (overlap && followParallel) {
      // Fix the number of retired requests independently of the load cap.
      // Keep deadlines anchored to the original batch, including this wait.
      await run(parallel, parallel);
      const released = performance.now();
      if (resetClock) schedule = released;
      await run(followParallel, n);
      followMs = performance.now() - released;
    } else {
      await run(parallel, n);
    }
    process.send({ followMs, times, phases, statuses, successes, first, firstAt, batchMs: performance.now() - origin });
  } catch (error) {
    process.send({ error: error.message });
  }
});
