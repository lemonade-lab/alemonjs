// Dedicated execution entry. Only receives a file URL and structured-clone data.
import { parentPort, workerData } from 'node:worker_threads';
const controller = new AbortController();

async function run(input: { handler: string; data: unknown }) {
  let ok = false;

  try {
    const module = await import(input.handler);

    if (!controller.signal.aborted) {
      await module.default({ signal: controller.signal, data: input.data });
      ok = true;
    }
  } catch {
    /* Never forward task payloads, credentials or stack traces over IPC. */
  }
  if (parentPort) { parentPort.postMessage({ ok }); } else { process.send?.({ ok }, () => process.exit(ok ? 0 : 1)); }
}
if (parentPort) {
  parentPort.on('message', () => controller.abort());
  void run(workerData);
} else if (process.send) {
  process.on('message', (msg: any) => {
    if (msg?.abort) { controller.abort(); } else { void run(msg); }
  });
  process.once('disconnect', () => process.exit(1));
}
