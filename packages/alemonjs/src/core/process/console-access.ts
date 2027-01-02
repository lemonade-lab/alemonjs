import type { ChildProcess } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';

let owner: ChildProcess | undefined;

type AccessCallback = (allowed: boolean) => void;
const pending = new Map<string, AccessCallback>();

// The CBP listener and the panel run in separate processes. Only the current
// module child can answer, and only a digest crosses the IPC boundary.
export function bindConsoleOwner(child: ChildProcess) {
  owner = child;
  child.on('message', message => {
    if (child !== owner || !message || typeof message !== 'object') {
      return;
    }
    const { type, id, allowed } = message as { type?: string; id?: string; allowed?: boolean };

    if (type === 'console:result' && typeof id === 'string') {
      pending.get(id)?.(allowed === true);
    }
  });
}

export function checkConsoleAccess(header: string): Promise<boolean> {
  const child = owner;

  if (!child?.connected || !/^Bearer [\w-]{43}$/.test(header) || pending.size >= 128) {
    return Promise.resolve(false);
  }

  return new Promise(resolve => {
    const id = randomUUID();
    const digest = createHash('sha256').update(header).digest('hex');
    const finish = (allowed: boolean) => {
      clearTimeout(timer);
      pending.delete(id);
      resolve(allowed && owner === child && child.connected);
    };
    const timer = setTimeout(() => finish(false), 2000);

    pending.set(id, finish);
    try {
      child.send({ type: 'console:check', id, digest }, error => {
        if (error) {
          finish(false);
        }
      });
    } catch {
      finish(false);
    }
  });
}
