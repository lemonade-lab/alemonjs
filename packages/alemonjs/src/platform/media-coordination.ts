import { randomUUID } from 'node:crypto';
import { mkdir, readdir, rename, rmdir, unlink, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

export function localProcessAlive(pid: number) {
  if (!Number.isSafeInteger(pid) || pid < 1) {
    return true;
  }
  try {
    process.kill(pid, 0);

    return true;
  } catch (error) {
    return error.code !== 'ESRCH';
  }
}

// Publish a non-empty directory atomically. Recovery unlinks only the exact dead
// owner's marker; a new owner's directory cannot be removed while non-empty.
export async function withMediaLock<T>(file: string, task: () => Promise<T>) {
  const lock = file + '.lock';
  const owner = process.pid + '-' + randomUUID();
  const staging = lock + '-' + owner;

  await mkdir(dirname(file), { recursive: true, mode: 0o700 });
  await mkdir(staging, { mode: 0o700 });
  let acquired = false;

  try {
    await writeFile(join(staging, owner), '');
    for (let attempt = 0; ; attempt++) {
      try {
        await rename(staging, lock);
        acquired = true;
        break;
      } catch (error) {
        if (!['EEXIST', 'ENOTEMPTY', 'EPERM', 'EACCES'].includes(error.code) || attempt >= 120) {
          throw error;
        }
        const names = await readdir(lock).catch((): string[] => []);
        const marker = names[0];

        if (names.length === 1 && /^\d+-[a-f0-9-]{36}$/.test(marker) && !localProcessAlive(Number(marker.split('-')[0]))) {
          await unlink(join(lock, marker)).catch(() => {});
          await rmdir(lock).catch(() => {});
        }
        await delay(Math.min(100, 5 + attempt * 5));
      }
    }

    return await task();
  } finally {
    const dir = acquired ? lock : staging;

    await unlink(join(dir, owner)).catch(() => {});
    await rmdir(dir).catch(() => {});
  }
}
