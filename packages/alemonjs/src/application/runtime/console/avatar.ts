import { readFile } from 'node:fs/promises';
import { assetFile, assetPattern } from './storage.js';

// Only platform event URLs may use the network. Previews accept uploaded assets.
const hosts = new Set([
  'q.qlogo.cn',
  'q1.qlogo.cn',
  'q2.qlogo.cn',
  'q4.qlogo.cn',
  'thirdqq.qlogo.cn',
  'cdn.discordapp.com',
  'cdn.kookapp.cn',
  'img.kookapp.cn',
  'img.kaiheila.cn'
]);

export function avatarSource(source?: string, live = false) {
  let pending: Promise<Buffer | undefined>;

  return () => (pending ??= readAvatar(source, live).catch(() => undefined));
}
async function readAvatar(source: string, live: boolean) {
  if (!source) {
    return;
  }
  if (assetPattern.test(source)) {
    return readFile(assetFile(source));
  }
  if (!live) {
    return;
  }
  if (/^data:image\/(png|jpeg|webp|gif);base64,/.test(source) && source.length <= 2800000) {
    return Buffer.from(source.slice(source.indexOf(',') + 1), 'base64');
  }
  const url = new URL(source);

  if (url.protocol !== 'https:' || url.port || url.username || url.password || !hosts.has(url.hostname)) {
    return;
  }
  const res = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(2500) });
  const max = 2 * 1024 * 1024;

  if (!res.ok || !res.body || Number(res.headers.get('content-length')) > max) {
    await res.body?.cancel();

    return;
  }
  const chunks: Buffer[] = [];
  let size = 0;
  const reader = res.body.getReader();

  while (true) {
    const { done, value } = await reader.read();

    if (done) {
      break;
    }
    size += value.length;
    if (size > max) {
      await reader.cancel();

      return;
    }
    chunks.push(Buffer.from(value));
  }

  return Buffer.concat(chunks);
}
