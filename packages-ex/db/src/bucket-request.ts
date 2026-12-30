import type { S3mini } from 's3mini';

type ErrorCode =
  | 'QUEUE_FULL'
  | 'BUCKET_NOT_FOUND'
  | 'ACCESS_DENIED'
  | 'VERSION_CONFLICT'
  | 'INVALID_RESPONSE'
  | 'REQUEST_TIMEOUT'
  | 'WRITE_UNCERTAIN'
  | 'NETWORK_ERROR'
  | 'SERVICE_ERROR'
  | 'REQUEST_ERROR';

export class BucketError extends Error {
  constructor(readonly code: ErrorCode, readonly action: string, readonly status?: number) {
    super(`S3 ${action} 失败 (${code}${status ? ', HTTP ' + status : ''})`);
    this.name = 'BucketError';
  }
}

// One shared queue so creating another store cannot bypass limits or key ordering.
const active = new Set<string | symbol>();
const waiting: { key: string | symbol; start: () => void }[] = [];

function drain() {
  while (active.size < 8) {
    const index = waiting.findIndex(job => !active.has(job.key));
    if (index < 0) return;
    const [job] = waiting.splice(index, 1);
    active.add(job.key);
    job.start();
  }
}

export function schedule<T>(key: string | symbol, action: string, run: () => Promise<T>): Promise<T> {
  if (waiting.length >= 128) return Promise.reject(new BucketError('QUEUE_FULL', action));
  return new Promise((resolve, reject) => {
    waiting.push({
      key,
      start() {
        Promise.resolve()
          .then(run)
          .finally(() => {
            active.delete(key);
            drain();
          })
          .then(resolve, reject);
      }
    });
    drain();
  });
}

async function xml(text: string) {
  const { XMLParser, XMLValidator } = await import('fast-xml-parser');
  if (/<!DOCTYPE|<!ENTITY/i.test(text) || XMLValidator.validate(text) !== true) throw new Error();
  return new XMLParser({ trimValues: false, htmlEntities: true, parseTagValue: false, ignoreAttributes: true, ignoreDeclaration: true }).parse(text);
}

export async function parsePage(
  text: string,
  root: string,
  path: string,
  limit: number,
  cursor: string | undefined,
  objectKey: (key: string) => string
): Promise<{
  items: Array<{ key: string; size: number; etag: string; lastModified: Date }>;
  cursor?: string;
}> {
  try {
    const page = (await xml(text)).ListBucketResult;
    const next = page?.NextContinuationToken;
    const rows = page?.Contents === undefined ? [] : [page.Contents].flat();
    if (
      !page ||
      !['true', 'false'].includes(page.IsTruncated) ||
      (page.IsTruncated === 'true' ? !rows.length || typeof next !== 'string' || !next.trim() || next === cursor : next !== undefined) ||
      rows.length > limit ||
      (page.KeyCount !== undefined && page.KeyCount !== String(rows.length)) ||
      (page.Prefix !== undefined && page.Prefix !== path) ||
      page.CommonPrefixes !== undefined
    )
      throw new Error();
    const seen = new Set<string>();
    const items = rows.map(row => {
      const key = row.Key.slice(root.length);
      const size = Number(row.Size);
      const lastModified = new Date(row.LastModified);
      if (
        !row.Key.startsWith(path) ||
        objectKey(key) !== row.Key ||
        seen.has(key) ||
        typeof row.Size !== 'string' ||
        !/^\d+$/.test(row.Size) ||
        !Number.isSafeInteger(size) ||
        typeof row.ETag !== 'string' ||
        !row.ETag.trim() ||
        typeof row.LastModified !== 'string' ||
        !Number.isFinite(lastModified.getTime())
      )
        throw new Error();
      seen.add(key);
      return { key, size, etag: row.ETag, lastModified };
    });
    return { items, cursor: next };
  } catch {
    throw new BucketError('INVALID_RESPONSE', 'LIST', 200);
  }
}

export class MissingObject extends Error {}
export class AmbiguousHead extends Error {}

async function checkedFetch(input: Parameters<typeof fetch>[0], init?: RequestInit) {
  const method = init?.method ?? 'GET';
  const action = method === 'GET' && new URL(String(input)).searchParams.has('list-type') ? 'LIST' : method;
  const write = method === 'PUT' || method === 'DELETE';
  let response: Response;
  try {
    response = await fetch(input, { ...init, redirect: 'error' });
  } catch {
    throw new BucketError(write ? 'WRITE_UNCERTAIN' : init?.signal?.aborted ? 'REQUEST_TIMEOUT' : 'NETWORK_ERROR', action);
  }
  const { status } = response;
  if (status === 200 || (method === 'DELETE' && status === 204)) {
    if (write) await response.body?.cancel().catch(() => {});
    return response;
  }
  try {
    if (status === 404) {
      let code = response.headers.get('x-amz-error-code');
      if (!code && method !== 'HEAD') {
        const text = await response.text();
        code = (await xml(text).catch(() => undefined))?.Error?.Code;
      }
      if (code === 'NoSuchBucket') throw new BucketError('BUCKET_NOT_FOUND', action, status);
      if (action === 'GET' || action === 'HEAD') {
        if (code === 'NoSuchKey') throw new MissingObject();
        if (action === 'HEAD' && !code) throw new AmbiguousHead();
      }
    }
    if (status === 401 || status === 403) throw new BucketError('ACCESS_DENIED', action, status);
    if (status === 409 || status === 412) throw new BucketError('VERSION_CONFLICT', action, status);
    if (write && (status >= 500 || status === 408 || response.ok)) throw new BucketError('WRITE_UNCERTAIN', action, status);
    throw new BucketError(response.ok || status === 404 ? 'INVALID_RESPONSE' : 'SERVICE_ERROR', action, status);
  } finally {
    await response.body?.cancel().catch(() => {});
  }
}

export function transport(options: { endpoint: string; region: string; accessKeyId: string; secretAccessKey: string }) {
  let client: S3mini;
  return async function request<T>(action: string, run: (s3: S3mini) => Promise<T>): Promise<T> {
    try {
      if (!client) {
        const { S3mini } = await import('s3mini');
        client ??= new S3mini({ ...options, requestAbortTimeout: 30000, fetch: checkedFetch });
      }
      return await run(client);
    } catch (error) {
      if (error instanceof BucketError || error instanceof MissingObject || error instanceof AmbiguousHead) throw error;
      // Never expose SDK messages, signed URLs or response bodies.
      const timeout = error instanceof Error && ['AbortError', 'TimeoutError'].includes(error.name);
      throw new BucketError(timeout ? 'REQUEST_TIMEOUT' : error instanceof TypeError ? 'NETWORK_ERROR' : 'REQUEST_ERROR', action);
    }
  };
}
