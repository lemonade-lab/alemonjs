import type { MediaGCConfig } from './config.js';
import * as framework from 'alemonjs';
import { qqErrorCode, responseStatus } from './sdk/instance.js';
import axios from 'axios';
import { createHash } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import { basename, extname } from 'node:path';
import { fileTypeFromBuffer } from 'file-type';
import type { DataEnums, DataMarkDown, MediaResource, MediaSourceInput, MediaResourcePage } from 'alemonjs';
import type { QQBotAPI } from './sdk/api.js';

export class MaterialError extends Error {
  constructor(readonly reason: 'MEDIA_FORMAT_UNSUPPORTED' | 'MEDIA_TOO_LARGE' | 'MEDIA_USAGE_UNSUPPORTED', message: string) {
    super(message);
  }
}

const materialReasons: Partial<Record<number, string>> = {
  40034004: 'MEDIA_TRANSFER_FAILED',
  40035001: 'MEDIA_FORMAT_UNSUPPORTED',
  40035002: 'MEDIA_TOO_LARGE',
  40035007: 'MEDIA_QUOTA_EXCEEDED',
  40035008: 'MEDIA_EXPIRED',
  40035009: 'MEDIA_EXPIRED',
  40035010: 'MEDIA_SCOPE_MISMATCH'
};

export const materialReason = (error: any) => error?.code === 'MEDIA_VERIFICATION_FAILED'
  || error?.code === 'MEDIA_BUSY'
  || error?.code === 'MEDIA_SCOPE_MISMATCH'
  || error?.code === 'MEDIA_QUOTA_EXCEEDED'
  || error?.code === 'MEDIA_EXPIRED'
    ? String(error.code)
    : error instanceof MaterialError
    ? error.reason
    : materialReasons[qqErrorCode(error)] ?? materialReasons[Number((error?.response?.data ?? error)?.data?.error_code)];

export const MATERIAL_LIMIT = 100;
const LIMIT = 10 * 1024 * 1024;

export const markdownStorage = {
  upload: true,
  list: true,
  delete: true,
  maxBytes: LIMIT,
  maxItems: MATERIAL_LIMIT,
  scope: 'bot',
  expiration: { mode: 'sliding', windowSeconds: 90 * 86400 }
} as const;
const supported: Record<string, string[]> = { 'image/png': ['.png'], 'image/jpeg': ['.jpg', '.jpeg'], 'image/gif': ['.gif'], 'image/webp': ['.webp'] };

// QQ may encode int64/uint64 fields as decimal strings. Reject coercions
// such as null, empty strings, exponents and unsafe integers before GC.
function unsignedInteger(value: unknown): number | undefined {
  const n = typeof value === 'string' && /^[0-9]+$/.test(value) ? Number(value) : value;

  return typeof n === 'number' && Number.isSafeInteger(n) && n >= 0 ? n : undefined;
}

function inventoryError(code: string) {
  return Object.assign(new Error('Invalid material inventory: ' + code), { code });
}

function positiveSeconds(value: unknown): number | undefined {
  const seconds = unsignedInteger(value);

  return seconds && Number.isSafeInteger(seconds * 1000) ? seconds : undefined;
}

/** Bot-scoped Markdown image materials. No access token is forwarded to COS. */
export class QQImageMaterials {
  #cache = new Map<string, { resource: MediaResource; until: number }>();
  #pending = new Map<string, Promise<MediaResource>>();
  readonly gc?: framework.MediaGC<MediaResource>;
  constructor(private readonly client: QQBotAPI, private readonly botId: string, directory?: string, policy: MediaGCConfig = {}) {
    // Legacy cores still use the in-memory cache below.
    if (!botId || !framework.MediaGC) { return; }
    const lastWarning = new Map<string, number>();
    let recoveries = 0,
      recovered = 0;

    this.gc = new framework.MediaGC<MediaResource>({
      namespace: ['qq-bot', botId, 'markdown', 'image'],
      directory,
      maxItems: markdownStorage.maxItems, // Older cores read this field directly.
      capability: markdownStorage,
      owns: r => r.kind === 'media-resource'
        && r.type === 'image'
        && r.usage === 'markdown'
        && r.owner?.platform === 'qq-bot'
        && r.owner.botId === botId
        && typeof r.id === 'string'
        && !!r.id
        && typeof r.reference === 'string'
        && r.reference.startsWith('qqbot-media://image/v1/'),
      validUntil: (r, now) => Math.min(now + (r.expiration?.windowSeconds ?? 90 * 86400) * 1000, r.expiration?.expiresAt ?? Infinity),
      isQuota: error => materialReason(error) === 'MEDIA_QUOTA_EXCEEDED',
      reconcile: {
        takeoverHistory: policy.takeoverHistory !== false,
        // The app-scoped ID and reference must agree across observations even if
        // one timestamp is missing, inverted or outside the sliding window.
        observeUndated: r => r.id.startsWith(botId + '_') && r.id.length > botId.length + 1,
        rejected: error => responseStatus(error) >= 400 && responseStatus(error) < 500 && responseStatus(error) !== 408,
        rateLimited: error => responseStatus(error) === 429,
        unavailable: error => responseStatus(error) >= 500 || ['ETIMEDOUT', 'ECONNRESET', 'ECONNREFUSED', 'EAI_AGAIN'].includes((error as NodeJS.ErrnoException)?.code),
        protectedIds: policy.protectedIds,
        emergencyGraceMs: 5000,
        lastUsedAt: r => {
          const expires = r.expiration?.expiresAt;

          if (!expires || !r.createdAt || expires <= r.createdAt || !r.id.startsWith(botId + '_')) { return; }

          return Math.max(r.createdAt, expires - (r.expiration?.windowSeconds ?? 90 * 86400) * 1000);
        }
      },
      inventory: async () => {
        const all: MediaResource[] = [];
        const seen = new Set<string>();
        let cursor: string | undefined;
        let total: number | undefined;

        do {
          const page = await this.#page(cursor);

          if (total !== undefined && total !== page.Total) {
            throw inventoryError('TOTAL_CHANGED');
          }
          total = page.Total;
          all.push(...page.Items);
          if (all.length > total) {
            throw inventoryError('PAGE_OVERFLOW');
          }
          cursor = page.NextCursor;
          if (cursor) {
            if (seen.has(cursor)) {
              throw inventoryError('REPEATED_CURSOR');
            }
            if (seen.size >= MATERIAL_LIMIT) {
              throw inventoryError('PAGE_LIMIT');
            }
            seen.add(cursor);
          } else if (all.length !== total) {
            throw inventoryError('INCOMPLETE_PAGE');
          }
        } while (cursor);

        return all;
      },
      remove: r => this.#remove(r),
      onRecovery: stats => {
        recoveries++;
        if (stats.recovered) { recovered++; }
        framework.logger.info('[qq-bot][MediaGC]', { stage: 'recovery', ...stats, recoveries, recoveryRate: recovered / recoveries });
      },
      onCollection: stats => {
        if (stats.mode === 'emergency' || stats.attempted > 0) { framework.logger.info('[qq-bot][MediaGC]', stats); }
      },
      onError: (error, stage = 'unknown', reason) => {
        const status = responseStatus(error);
        const apiCode = qqErrorCode(error);
        const transport = (error as NodeJS.ErrnoException)?.code;
        const code
          = Number.isSafeInteger(apiCode) && apiCode > 0
            ? apiCode
            : status || reason || (typeof transport === 'string' && /^E[A-Z_]{2,24}$/.test(transport) ? transport : 'UNKNOWN');
        // Throttle each bounded reason independently. Never log bodies, cursors or URLs.
        const key = reason ? stage + ':' + reason : stage;

        if (Date.now() - (lastWarning.get(key) ?? -Infinity) < 10000) {
          return;
        }
        lastWarning.set(key, Date.now());
        framework.logger.warn('[qq-bot][MediaGC]', { stage, code, ...(reason && { reason }), ...(status && { status }) });
      }
    });
  }

  #resource(raw: any): MediaResource {
    if (typeof raw?.image_id !== 'string' || !raw.image_id || typeof raw.url !== 'string' || !raw.url.startsWith('qqbot-media://image/v1/')) {
      throw Object.assign(new Error('QQ returned an invalid Markdown image resource'), { code: 'INVALID_ITEM' });
    }

    const created = positiveSeconds(raw.created_at);
    const expires = positiveSeconds(raw.expires_at);
    const ttl = positiveSeconds(raw.ttl);

    return {
      kind: 'media-resource',
      type: 'image',
      id: raw.image_id,
      owner: { platform: 'qq-bot', botId: this.botId },
      usage: 'markdown',
      reference: raw.url,
      name: raw.file_name,
      ...(created && { createdAt: created * 1000 }),
      expiration: {
        mode: 'sliding',
        ...(ttl && { windowSeconds: ttl }),
        ...(expires && (!created || expires > created) && { expiresAt: expires * 1000 })
      }
    };
  }

  async upload(source: MediaSourceInput, onReuse?: () => void, _temporary = false, scopeId?: string, eventScopeId?: string): Promise<MediaResource> {
    const values = [source?.url, source?.data, source?.filePath].filter(value => value !== undefined);

    if (values.length !== 1 || values.some(value => typeof value !== 'string' || !value)) {
      throw new Error('Provide exactly one image source');
    }
    let bytes: Buffer;
    let name = source.name;

    if (source.filePath) {
      const info = await stat(source.filePath);

      if (!info.isFile()) { throw new MaterialError('MEDIA_FORMAT_UNSUPPORTED', 'Markdown image must be a regular file'); }
      if (info.size > LIMIT) {
        throw new MaterialError('MEDIA_TOO_LARGE', 'Markdown image must be a regular file no larger than 10 MiB');
      }
      bytes = await readFile(source.filePath);
      name ??= basename(source.filePath);
    } else if (source.url) {
      const url = new URL(source.url);

      if (!['http:', 'https:'].includes(url.protocol)) {
        throw new Error('Image URL must use HTTP or HTTPS');
      }
      const response = await axios.get<ArrayBuffer>(source.url, {
        responseType: 'arraybuffer',
        timeout: 20000,
        maxContentLength: LIMIT,
        headers: { Authorization: null, Cookie: null }
      });

      bytes = Buffer.from(response.data);
      name ??= basename(url.pathname) || undefined;
    } else {
      const data = source.data.replace(/^base64:\/\//, '');

      if (data.length > Math.ceil(LIMIT / 3) * 4) { throw new MaterialError('MEDIA_TOO_LARGE', 'Markdown image exceeds 10 MiB'); }
      if (!/^[a-z\d+/]*={0,2}$/i.test(data) || data.length % 4 !== 0) {
        throw new MaterialError('MEDIA_FORMAT_UNSUPPORTED', 'Invalid base64 image');
      }
      bytes = Buffer.from(data, 'base64');
    }
    if (!bytes.length || bytes.length > LIMIT) {
      throw new MaterialError('MEDIA_TOO_LARGE', 'Markdown image must contain at most 10 MiB of image data');
    }
    const detected = await fileTypeFromBuffer(bytes);

    if (!detected || !supported[detected.mime]) {
      throw new MaterialError('MEDIA_FORMAT_UNSUPPORTED', 'QQ Markdown materials support PNG, JPEG, GIF and WebP images');
    }
    if (!name || (!source.name && !extname(name))) {
      name = `${name || 'image'}.${detected.ext}`;
    }
    if (!supported[detected.mime].includes(extname(name).toLowerCase())) {
      throw new MaterialError('MEDIA_FORMAT_UNSUPPORTED', 'Image filename extension must match its actual MIME type');
    }
    const key = `${createHash('sha256').update(bytes).digest('hex')}:${name}:${detected.mime}`;

    if (this.gc) { return this.gc.resolve(key, () => this.#upload(bytes, name, detected.mime), false, onReuse, scopeId, eventScopeId); }
    const cached = this.#cache.get(key);

    if (cached && cached.until > Date.now()) {
      onReuse?.();

      return structuredClone(cached.resource);
    }
    const pending = this.#pending.get(key);

    if (pending !== undefined) {
      onReuse?.();

      return structuredClone(await pending);
    }
    if (this.#pending.size >= 100) {
      throw new Error('Too many concurrent material uploads');
    }
    const task = this.#upload(bytes, name, detected.mime).then(resource => {
      // A conservative validity bound, not a claim about the sliding server expiry.
      const lifetime = resource.expiration?.windowSeconds ?? 0;

      const now = Date.now();
      const until = Math.min(now + lifetime * 1000, resource.expiration?.expiresAt ?? Infinity);

      if (until > now) {
        if (this.#cache.size >= 100 && !this.#cache.has(key)) { this.#cache.delete(this.#cache.keys().next().value); }
        this.#cache.set(key, { resource, until });
      }

      return resource;
    });

    this.#pending.set(key, task);
    try {
      return structuredClone(await task);
    } finally {
      this.#pending.delete(key);
    }
  }

  async #upload(bytes: Buffer, name: string, mime: string): Promise<MediaResource> {
    const prepared = await this.client.groupService({
      method: 'POST',
      url: '/v2/media-images/prepare',
      data: {
        file_name: name,
        file_size: bytes.length,
        content_type: mime,
        md5: createHash('md5').update(bytes).digest('hex'),
        sha1: createHash('sha1').update(bytes).digest('hex')
      }
    });
    const uploadUrl = new URL(prepared.presigned_url);

    if (!['http:', 'https:'].includes(uploadUrl.protocol) || !prepared.upload_id) {
      throw new Error('QQ returned an invalid material upload task');
    }
    const uploaded = await axios
      .put(prepared.presigned_url, bytes, {
        timeout: 20000,
        maxBodyLength: LIMIT,
        maxRedirects: 0,
        headers: { 'Content-Type': mime, Authorization: null, Cookie: null }
      })
      .catch(() => {
        throw new Error('Markdown image binary upload failed');
      });
    const md5 = String(uploaded.headers.etag ?? '')
      .replace(/^"|"$/g, '')
      .toLowerCase();

    if (md5 !== createHash('md5').update(bytes).digest('hex')) {
      throw new Error('Markdown image upload returned an invalid ETag');
    }
    const completed = await this.client.groupService({ method: 'POST', url: '/v2/media-images/complete', data: { upload_id: prepared.upload_id, md5 } });

    return { ...this.#resource(completed), name };
  }

  async list(cursor?: string): Promise<MediaResourcePage> {
    const page = await this.#page(cursor);

    this.gc?.observe(page.Total);

    return page;
  }

  async #page(cursor?: string) {
    const raw = await this.client.groupService({ method: 'GET', url: '/v2/media-images', params: { cursor } });
    const total = unsignedInteger(raw?.total);

    if (total === undefined) {
      throw inventoryError('INVALID_TOTAL');
    }
    if (!Array.isArray(raw.images) && !((raw.images === null || raw.images === undefined) && total === 0)) {
      throw inventoryError('INVALID_ITEMS');
    }
    if (raw.next_cursor !== undefined && raw.next_cursor !== null && typeof raw.next_cursor !== 'string') {
      throw inventoryError('INVALID_CURSOR');
    }
    const items: MediaResource[] = (raw.images ?? []).map(item => this.#resource(item));

    if (items.length > total) {
      throw inventoryError('PAGE_OVERFLOW');
    }

    return { Items: items, NextCursor: raw.next_cursor || undefined, Total: total };
  }

  // Invalidate local reuse only. A multi-image rejection may not identify the bad item.
  async forgetExpired(items: DataEnums[]) {
    const references = new Set<string>();
    let ambiguous = false;

    function visit(nodes: DataMarkDown['value']) {
      for (const node of nodes) {
        if (node.type === 'MD.image') {
          if (node.value.startsWith('qqbot-media://')) {
            references.add(node.value);
          } else {
            ambiguous = true;
          }
        }
        if (node.type === 'MD.blockquote' && Array.isArray(node.value)) {
          visit(node.value);
        }
      }
    }
    for (const item of items) {
      if (item.type === 'MarkdownOriginal' || item.type === 'Image') {
        ambiguous = true;
      }
      if (item.type === 'Markdown') {
        visit(item.value);
      }
    }
    if (!references.size) {
      return;
    }
    const batch = ambiguous || references.size > 1;
    const invalid = batch ? await this.gc?.reconcileRejected?.(references) : references;

    if (!invalid?.size) {
      return;
    }
    if (!batch && this.gc) {
      for (const ref of invalid) {
        await this.gc.forget(ref);
      }
    }
    for (const [key, entry] of this.#cache) {
      if (invalid.has(entry.resource.reference)) {
        this.#cache.delete(key);
      }
    }
  }

  async hold(items: DataEnums[]) {
    if (!this.gc) { return; }
    const refs = new Set<string>();
    const visit = (item: DataEnums | DataMarkDown['value'][number]) => {
      if (item.type === 'Markdown' || item.type === 'MD.blockquote') {
        if (Array.isArray(item.value)) { item.value.forEach(visit); }
      }
      if ('value' in item && typeof item.value === 'string' && item.value.includes('qqbot-media://')) {
        for (const ref of item.value.match(/qqbot-media:\/\/image\/v1\/[^)\s<>"]+/g) ?? []) { refs.add(ref); }
      }
    };

    items.forEach(visit);
    if (!refs.size) { return; }
    const release = await this.gc.hold(refs);

    try {
      await this.gc.verifyReferences?.(refs);

      return release;
    } catch (error) {
      await release();
      throw error;
    }
  }

  async delete(resource: MediaResource) {
    if (this.gc?.delete) { await this.gc.delete(resource); } else {
      await this.#remove(resource);
      await this.gc?.forget(resource.reference);
    }

    return {};
  }

  async #remove(resource: MediaResource) {
    if (
      resource.owner?.platform !== 'qq-bot'
      || resource.owner.botId !== this.botId
      || resource.usage !== 'markdown'
      || !resource.id
      || resource.id === '.'
      || resource.id === '..'
    ) {
      throw new Error('Image resource does not belong to this bot and usage');
    }
    await this.client.groupService({ method: 'DELETE', url: `/v2/media-images/${encodeURIComponent(resource.id)}/delete` });
    for (const [key, entry] of this.#cache) {
      if (entry.resource.id === resource.id) {
        this.#cache.delete(key);
      }
    }
  }
}
