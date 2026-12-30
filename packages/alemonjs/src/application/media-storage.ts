import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import { getConfigValue } from '../common/config.js';
import { logger } from '../common/logger.js';
import type { MediaSourceInput } from '../types/media-resource.js';

export type MediaStorageConfig = {
  endpoint: string;
  bucket: string;
  region?: string;
  accessKeyId: string;
  secretAccessKey: string;
  publicUrl: string;
};

function base(value: string) {
  const url = new URL(value);

  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
    throw new Error();
  }

  return url.href.replace(/\/+$/, '');
}

export function mediaStorage(announce = false) {
  const raw = getConfigValue().media?.storage;

  if (raw === undefined) {
    return;
  }
  try {
    const { bucket, region = 'auto', accessKeyId, secretAccessKey } = raw;

    if (
      ![bucket, region, accessKeyId, secretAccessKey].every(s => typeof s === 'string' && s.trim()) ||
      !/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(bucket) ||
      !/^[\w-]+$/.test(region)
    ) {
      throw new Error();
    }
    const endpoint = base(raw.endpoint);
    const publicUrl = base(raw.publicUrl);

    if (announce) {
      logger.info('[Media] 外部临时存储已开启（S3 兼容协议）', { endpoint, bucket, publicUrl });
      logger.info('[Media] 仅在平台媒体能力受限时使用。请确保外链可访问，并为 alemonjs/temp/ 配置过期清理规则。');
      if (process.env.NODE_ENV === 'development') {
        logger.warn(
          '[Media] 开发提示：此存储仅供框架内部临时中转图片，不保证文件可靠保存或链接持续可用。请勿将 useMedia 等 Hook 当作持久化存储桶，需长期保留的文件请自行保存。'
        );
      }
    }

    return { endpoint: endpoint + '/' + bucket, region, accessKeyId, secretAccessKey, publicUrl };
  } catch {
    if (announce) {
      logger.warn('[Media] media.storage 配置无效，已保留平台原生媒体处理。请检查服务地址、存储桶、区域、凭据和公网地址。');
    }
  }
}

// Bound the extra memory used by the single-PUT fallback, including file-backed sources.
const maxBytes = 32 * 1024 * 1024;

async function readImage(source: MediaSourceInput) {
  if (source.filePath) {
    const file = await open(source.filePath, constants.O_RDONLY | constants.O_NONBLOCK);

    try {
      const info = await file.stat();

      if (!info.isFile() || !info.size || info.size > maxBytes) {
        throw new Error();
      }
      const buffer = Buffer.alloc(info.size);
      let offset = 0;

      while (offset < buffer.length) {
        const { bytesRead } = await file.read(buffer, offset, buffer.length - offset);

        if (!bytesRead) {
          throw new Error();
        }
        offset += bytesRead;
      }

      return buffer;
    } finally {
      await file.close();
    }
  }
  const data = source.data?.replace(/^base64:\/\//, '');

  if (!data || data.length > Math.ceil(maxBytes / 3) * 4 || !/^[A-Za-z0-9+/]+={0,2}$/.test(data)) {
    throw new Error();
  }
  const bytes = Buffer.from(data, 'base64');

  if (bytes.length > maxBytes) {
    throw new Error();
  }

  return bytes;
}

type Storage = NonNullable<ReturnType<typeof mediaStorage>>;

// Bound reads as well as PUTs. A queue slot is transferred directly to its
// successor, so a burst cannot bypass callers that are already waiting.
const readers = 4;
const maxWaiting = 64;
let sequence = 0;
// A read queued before a PUT settled may discover the same bytes later.
// Only those overlapping requests may join the completed transfer.
const settled = new Map<string, { through: number; result: Promise<string> }>();
const waiting: Array<() => void> = [];
let active = 0;
const sources = new Map<string, Promise<string>>();
const uploads = new Map<string, Promise<string>>();
const failures = new Map<string, { count: number; until: number }>();

async function admit<T>(task: (ticket: number) => Promise<T>) {
  const ticket = ++sequence;

  if (active < readers) {
    active++;
  } else {
    if (waiting.length >= maxWaiting) {
      throw new Error('Temporary storage queue full');
    }
    await new Promise<void>(resume => waiting.push(resume));
  }
  try {
    return await task(ticket);
  } finally {
    const next = waiting.shift();

    if (next) {
      next();
    } else if (--active === 0) {
      settled.clear();
    }
  }
}

function share(pool: Map<string, Promise<string>>, key: string, task: () => Promise<string>) {
  const pending = pool.get(key);

  if (pending !== undefined) {
    return pending;
  }
  const result = task().finally(() => {
    pool.delete(key);
    if (pool === uploads) {
      if (settled.size >= readers + maxWaiting) {
        settled.delete(settled.keys().next().value);
      }
      settled.set(key, { through: sequence, result });
    }
  });

  pool.set(key, result);

  return result;
}

async function put(config: Storage, scope: string, bytes: Buffer) {
  const { fileTypeFromBuffer } = await import('file-type');
  const type = await fileTypeFromBuffer(bytes);

  if (!type || !['image/png', 'image/jpeg', 'image/gif', 'image/webp'].includes(type.mime)) {
    throw new Error();
  }
  const { S3mini } = await import('s3mini');
  const client = new S3mini({ ...config, requestAbortTimeout: 10000, fetch: (input, init) => fetch(input, { ...init, redirect: 'error' }) });
  const key = 'alemonjs/temp/' + randomUUID();

  try {
    const response = await client.putObject(key, bytes, type.mime);

    await response.body?.cancel();
    if (!response.ok) {
      throw new Error();
    }
    failures.delete(scope);

    return config.publicUrl + '/' + key;
  } catch (error) {
    const previous = failures.get(scope);
    const count = previous && previous.until > Date.now() ? previous.count + 1 : 1;

    if (!previous && failures.size >= 128) {
      failures.delete(failures.keys().next().value);
    }
    failures.set(scope, { count, until: Date.now() + (count >= 3 ? 3000 : 10000) });
    throw error;
  }
}

export function temporaryImages(config: ReturnType<typeof mediaStorage>) {
  if (!config) {
    return;
  }
  const pending: MediaSourceInput[] = [];
  const scope = createHash('sha256').update(JSON.stringify(config)).digest('hex');
  const cooling = () => {
    const state = failures.get(scope);

    return state && state.count >= 3 && state.until > Date.now();
  };

  // Share concurrent transfers only. Completed URLs never become a durable cache.
  const upload = async (source: MediaSourceInput) => {
    if (cooling()) {
      return;
    }
    try {
      const work = () =>
        admit(async ticket => {
          if (cooling()) {
            throw new Error('Temporary storage cooling down');
          }
          const bytes = await readImage(source);
          const digest = createHash('sha256').update(bytes).digest('hex');

          const key = scope + digest;
          const prior = settled.get(key);

          if (prior && ticket <= prior.through) {
            return prior.result;
          }

          return share(uploads, key, () => put(config, scope, bytes));
        });

      // Merge identical Base64 payloads before decoding. File paths can be
      // overwritten, so compare actual bytes for file-backed sources.
      if (!source.data) {
        return await work();
      }
      const identity = createHash('sha256')
        .update(source.data.replace(/^base64:\/\//, ''))
        .digest('hex');

      return await share(sources, scope + identity, work);
    } catch {
      logger.warn('[Media] 临时图片准备或 S3 上传失败，沿用原有媒体处理策略。');

      return undefined;
    }
  };

  return {
    upload,
    get pending() {
      return pending.length;
    },
    // Probe the plan with temporary URLs first. No I/O during inspect.
    stage(source: MediaSourceInput) {
      pending.push(source);

      return config.publicUrl + '/alemonjs/temp/' + randomUUID();
    },
    async commit() {
      const urls: string[] = [];

      for (const source of pending) {
        const url = await upload(source);

        if (!url) {
          return;
        }
        urls.push(url);
      }
      let index = 0;

      return () => {
        const url = urls[index++];

        if (!url) {
          throw new Error('Unexpected temporary image placement');
        }

        return url;
      };
    }
  };
}
