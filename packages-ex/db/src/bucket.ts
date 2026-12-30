import { AmbiguousHead, BucketError, MissingObject, parsePage, schedule, transport } from './bucket-request.js';
import { getConfigValue } from 'alemonjs';
import { name as dbName, storeBinding, type StoreOptions } from './config.js';
import { pluginNamespace } from './files.js';

export { BucketError };

export type BucketConfig = {
  endpoint: string;
  bucket: string;
  region?: string;
  accessKeyId: string;
  secretAccessKey: string;
  publicUrl?: string;
};

export type BucketS3Config = {
  persistent?: BucketConfig;
  temporary?: BucketConfig | false;
};

type BucketMode = 'persistent' | 'temporary';

function address(value: string, field: string) {
  const url = typeof value === 'string' && URL.canParse(value) && new URL(value);

  if (!url || !['https:', 'http:'].includes(url.protocol) || url.username || url.password || /[?#]/.test(value)) {
    throw new Error(`${field} 必须是无凭据、查询参数和片段的 HTTP(S) 地址`);
  }

  return url.href.replace(/\/+$/, '');
}

function settings(mode: BucketMode, instance: ReturnType<typeof storeBinding>['instance']) {
  const config = getConfigValue();
  function select() {
    if (instance) {
      const block = instance.config.s3;
      if (!block || typeof block !== 'object' || Array.isArray(block) || !block[mode]) throw new Error(instance.source + '.s3.' + mode + ' 未配置或已禁用');
      return { source: instance.source + '.s3.' + mode, raw: block[mode] };
    }
    for (const name of ['db', dbName]) {
      const section = config[name];
      if (section === undefined) continue;
      if (!section || typeof section !== 'object' || Array.isArray(section)) throw new Error(name + ' 配置无效');
      const block: BucketS3Config = section.s3;
      if (block === undefined) continue;
      if (!block || typeof block !== 'object' || Array.isArray(block)) throw new Error(name + '.s3 配置无效');
      if (block[mode] !== undefined) return { source: `${name}.s3.${mode}`, raw: block[mode] };
    }
    return mode === 'temporary' ? { source: 'media.storage', raw: config.media?.storage } : { source: 'db.s3.persistent', raw: undefined };
  }
  const { source, raw } = select();
  const inherit = source === 'media.storage';

  if (!raw) {
    if (mode === 'persistent') {
      throw new Error('持久存储必须显式配置 db.s3.persistent，不能使用临时存储');
    }
    throw new Error('临时存储未启用，请配置 db.s3.temporary 或 media.storage');
  }
  const { bucket, region = 'auto', accessKeyId, secretAccessKey } = raw;

  if (
    ![bucket, region, accessKeyId, secretAccessKey].every(value => typeof value === 'string' && value.trim()) ||
    !/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(bucket) ||
    !/^[\w-]+$/.test(region)
  ) {
    throw new Error(`${source} 的存储桶、区域或凭据无效`);
  }
  const endpoint = address(raw.endpoint, source + '.endpoint') + '/' + bucket;
  const publicUrl = !inherit && raw.publicUrl === undefined ? undefined : address(raw.publicUrl, source + '.publicUrl');

  return { source, publicUrl, client: { endpoint, region, accessKeyId, secretAccessKey } };
}

/** Persistent plugin files. Requires db.s3.persistent and never inherits media.storage. */
export function createPersistentBucketStore(name?: string | StoreOptions) {
  return bindBucket('persistent', name);
}

/** Disposable plugin files. Uses db.s3.temporary first, then media.storage when omitted. */
export function createTemporaryBucketStore(name?: string | StoreOptions) {
  return bindBucket('temporary', name);
}

export type BucketPutOptions = {
  contentType?: string;
  ifMatch?: string;
  ifNoneMatch?: '*';
};
type Data = string | Uint8Array;
type WriteResult = { key: string; size: number; etag: string | null };

function snapshot(data: Data) {
  if (typeof data === 'string') return Buffer.from(data, 'utf8');
  if (!(data instanceof Uint8Array)) throw new TypeError('存储桶数据必须是字符串或 Uint8Array');
  return Buffer.from(data);
}

function validETag(value: unknown): value is string {
  return typeof value === 'string' && /^"[!#-~]+"$/.test(value);
}

function bindBucket<Mode extends BucketMode>(mode: Mode, input?: string | StoreOptions) {
  const { name, instance } = storeBinding(input);
  const config = settings(mode, instance);
  const factory = mode === 'temporary' ? 'createTemporaryBucketStore' : 'createPersistentBucketStore';
  const plugin = pluginNamespace(name, factory).join('/');
  const root = (mode === 'temporary' ? 'alemonjs/temp/db/' : 'alemonjs/db/') + (instance ? '~instances/' + instance.key + '/' : '') + plugin + '/';

  function objectKey(key: string) {
    if (
      typeof key !== 'string' ||
      key.split('/').some(part => !part || part.trim() !== part || part === '.' || part === '..') ||
      /\\|%2e|%2f|%5c|^[a-z]:/i.test(key) ||
      Array.from(key).some(c => c.charCodeAt(0) < 32 || (c.length === 1 && c.charCodeAt(0) >= 0xd800 && c.charCodeAt(0) <= 0xdfff)) ||
      Buffer.byteLength(root + key) > 1024
    ) {
      throw new Error('无效的存储桶相对路径');
    }

    return root + key;
  }

  const request = transport(config.client);
  const id = (path: string) => config.client.endpoint + '/' + path;

  async function read(path: string): Promise<{ data: Buffer; etag: string | null } | null> {
    return request('GET', async s3 => {
      try {
        const response = await s3.getObjectRaw(path);
        return { data: Buffer.from(await response.arrayBuffer()), etag: response.headers.get('etag') };
      } catch (error) {
        if (error instanceof MissingObject) return null;
        throw error;
      }
    });
  }

  function write(key: string, path: string, body: Buffer, options: BucketPutOptions): Promise<WriteResult> {
    const { contentType = 'application/octet-stream', ifMatch, ifNoneMatch } = options;
    const headers: Record<string, string> = {};
    if ('ifMatch' in options) {
      if ('ifNoneMatch' in options || !validETag(ifMatch)) throw new Error('无效的 ifMatch 或条件冲突');
      headers['if-match'] = ifMatch;
    }
    if ('ifNoneMatch' in options) {
      if (ifNoneMatch !== '*') throw new Error('ifNoneMatch 必须是 *');
      headers['if-none-match'] = '*';
    }
    return request('PUT', async s3 => {
      const response = await s3.putObject(path, body, contentType, undefined, headers);
      return { key, size: body.length, etag: response.headers.get('etag') };
    });
  }

  return {
    mode,
    source: config.source,
    prefix: root,
    async put(key: string, data: Data, options: string | BucketPutOptions = {}): Promise<WriteResult> {
      const path = objectKey(key);
      const body = snapshot(data);
      const params = typeof options === 'string' ? { contentType: options } : { ...options };
      if (Object.keys(params).some(field => !['contentType', 'ifMatch', 'ifNoneMatch'].includes(field))) throw new TypeError('无效的写入选项');
      return schedule(id(path), 'PUT', () => write(key, path, body, params));
    },
    async get(key: string): Promise<Buffer | null> {
      const path = objectKey(key);
      return schedule(id(path), 'GET', async () => (await read(path))?.data ?? null);
    },
    async getWithETag(key: string): Promise<{ data: Buffer; etag: string | null } | null> {
      const path = objectKey(key);
      return schedule(id(path), 'GET', () => read(path));
    },
    async update(key: string, change: (current: Buffer | null) => Data, contentType?: string): Promise<WriteResult> {
      const path = objectKey(key);
      return schedule(id(path), 'UPDATE', async () => {
        const current = await read(path);
        if (current && !validETag(current.etag)) throw new BucketError('INVALID_RESPONSE', 'GET', 200);
        const data = change(current?.data ?? null);
        if (data instanceof Promise) {
          // A JavaScript caller may accidentally supply an async callback.
          void data.catch(() => {});
          throw new TypeError('update 必须同步返回字符串或 Uint8Array');
        }
        const body = snapshot(data);
        return write(key, path, body, current ? { contentType, ifMatch: current.etag } : { contentType, ifNoneMatch: '*' });
      });
    },
    async exists(key: string): Promise<boolean> {
      const path = objectKey(key);
      return schedule(id(path), 'HEAD', () =>
        request('HEAD', async s3 => {
          try {
            return await s3.objectExists(path);
          } catch (error) {
            if (error instanceof MissingObject) return false;
            if (!(error instanceof AmbiguousHead)) throw error;
            // S3 HEAD errors often omit the error code. Confirm with GET without consuming the object.
            try {
              const response = await s3.getObjectRaw(path);
              await response.body?.cancel();
              return true;
            } catch (cause) {
              if (cause instanceof MissingObject) return false;
              throw cause;
            }
          }
        })
      );
    },
    async delete(key: string) {
      const path = objectKey(key);
      return schedule(id(path), 'DELETE', () => request('DELETE', s3 => s3.deleteObject(path)));
    },
    async list({ prefix = '', limit = 100, cursor }: { prefix?: string; limit?: number; cursor?: string } = {}) {
      const path = prefix === '' ? root : objectKey(prefix.replace(/\/$/, '')) + (prefix.endsWith('/') ? '/' : '');
      if (!Number.isInteger(limit) || limit < 1 || limit > 1000) throw new Error('limit 必须为 1 到 1000 的整数');
      if (cursor !== undefined && (typeof cursor !== 'string' || !cursor.trim())) throw new Error('无效的分页游标');
      return schedule(Symbol(), 'LIST', () =>
        request('LIST', async s3 => {
          const response = await s3.getObjectRaw('/', true, 0, undefined, {
            'list-type': '2',
            prefix: path,
            'max-keys': String(limit),
            ...(cursor ? { 'continuation-token': cursor } : {})
          });
          return parsePage(await response.text(), root, path, limit, cursor, objectKey);
        })
      );
    },
    /** The caller must configure public read access or a CDN for this address. */
    publicUrl(key: string) {
      if (!config.publicUrl) {
        throw new Error(`${config.source} 未配置 publicUrl，请使用 signedUrl()`);
      }

      return config.publicUrl + '/' + objectKey(key).split('/').map(encodeURIComponent).join('/');
    },
    /** A short-lived download link does not change the object's lifetime. */
    async signedUrl(key: string, seconds = 900) {
      const path = objectKey(key);

      if (!Number.isInteger(seconds) || seconds < 1 || seconds > 604800) {
        throw new Error('签名有效期必须为 1 到 604800 秒的整数');
      }

      return request('SIGN', s3 => s3.getPresignedUrl('GET', path, seconds));
    }
  } as const;
}

export type BucketStore = ReturnType<typeof createPersistentBucketStore> | ReturnType<typeof createTemporaryBucketStore>;
