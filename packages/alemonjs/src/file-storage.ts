import { randomUUID } from 'node:crypto';
import { closeSync, openSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { open, rename, unlink } from 'node:fs/promises';
import { resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const queues = new Map<string, Promise<unknown>>();

/** Serialize the entire read/modify/write transaction in this process, including across store instances. */
export function withFileQueue<T>(file: string, task: () => Promise<T>): Promise<T> {
  const key = resolve(file);
  const previous = queues.get(key) ?? Promise.resolve();
  const next = previous.then(task, task);

  queues.set(key, next);
  const release = () => {
    if (queues.get(key) === next) { queues.delete(key); }
  };

  void next.then(release, release);

  return next;
}

function retryable(error: unknown) {
  const code = (error as NodeJS.ErrnoException)?.code;

  return code === 'EPERM' || code === 'EBUSY' || code === 'EACCES';
}

export async function retryFileOperation(operation: () => Promise<void>) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await operation();
    } catch (error) {
      if (attempt >= 5 || !retryable(error)) { throw error; }
      await delay(50 * 2 ** attempt);
    }
  }
}

/** Caller creates the parent and queues related mutations. Never delete the old file to force replacement. */
export async function writeAtomicFile(file: string, data: string | Uint8Array, mode = 0o600) {
  const temp = file + '.' + randomUUID() + '.tmp';
  const handle = await open(temp, 'wx', mode);

  try {
    try {
      await handle.writeFile(data);
    } finally {
      await handle.close();
    }
    await retryFileOperation(() => rename(temp, file));
  } catch (error) {
    await unlink(temp).catch(() => undefined);
    throw error;
  }
}

/** Existing synchronous APIs cannot yield. Limit blocking to 30ms of backoff per replacement. */
export function writeAtomicFileSync(file: string, data: string | Uint8Array, mode = 0o600) {
  const temp = file + '.' + randomUUID() + '.tmp';
  const fd = openSync(temp, 'wx', mode);

  try {
    try {
      writeFileSync(fd, data);
    } finally {
      closeSync(fd);
    }
    for (let attempt = 0; ; attempt++) {
      try {
        return renameSync(temp, file);
      } catch (error) {
        if (attempt >= 2 || !retryable(error)) { throw error; }
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10 * 2 ** attempt);
      }
    }
  } catch (error) {
    try {
      unlinkSync(temp);
    } catch {
      // Preserve the original write or replacement error.
    }
    throw error;
  }
}
