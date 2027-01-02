import type { AxiosInstance, AxiosRequestConfig } from 'axios';
import { logger } from 'alemonjs';
import { debugSend } from './debug-send.js';

/** Log an allowlist of diagnostics. Axios config/request objects may contain
 * credentials, signed URLs, message bodies, buffers and circular references. */
const loggerError = (err: any) => {
  const config = err?.config;
  let path: string | undefined;

  try {
    // Never log URL credentials, query parameters or fragments.
    path = new URL(config?.url ?? '', config?.baseURL || 'http://localhost').pathname;
  } catch {
    path = undefined;
  }
  const headers = err?.response?.headers;
  const data = err?.response?.data;
  const scalarCode = (value: unknown) => (typeof value === 'number' || (typeof value === 'string' && /^[\w-]{1,64}$/.test(value)) ? value : undefined);

  logger.error('[qq-bot] HTTP request failed', {
    method: typeof config?.method === 'string' ? config.method.toUpperCase() : undefined,
    path,
    status: err?.response?.status,
    code: scalarCode(data?.code ?? data?.err_code),
    transportCode: scalarCode(err?.code),
    traceId: headers?.['x-tps-trace-id'] ?? headers?.['x-trace-id']
  });
};

// Preserve HTTP evidence without adding fields to public QQ errors.
const responses = new WeakMap<object, { status?: number; nonReplayable: boolean }>();

export const responseStatus = (error: any): number | undefined => responses.get(error)?.status;

/** Preserve native platform failure payloads for existing SDK and Action callers. */
export const createAxiosInstance = async (service: AxiosInstance, options: AxiosRequestConfig): Promise<any> => {
  const debug = debugSend(service, options);
  let received = false;

  try {
    const res = await service(debug?.options ?? options);

    received = true;
    debug?.report(res);

    if (res?.data?.err_code && Number(res.data.err_code) !== 0) {
      throw res.data;
    }

    return res?.data ?? {};
  } catch (err) {
    if (!received) {
      debug?.report(err?.response, err);
    }
    const body = err?.response?.data;
    const failure = body ?? err;

    // Quota is a recoverable signal here. The pool reports recovery, and
    // the action boundary reports terminal failures with their original code.
    if (!/^\/v2\/media-images\/(prepare|complete)$/.test(options.url ?? '') || qqErrorCode(failure) !== 40035007) { loggerError(err); }
    if (failure && typeof failure === 'object') {
      responses.set(failure, {
        status: err?.response?.status,
        nonReplayable: Boolean(
          (options.data?.keyboard || options.data?.markdown?.force_verify_image_resource)
            && options.method?.toLowerCase() === 'post'
            && options.url?.endsWith('/messages')
        )
      });
    }
    throw failure;
  }
};

const recallReasons = {
  40064004: 'expired',
  40064007: 'disabled',
  40064008: 'not_authorized',
  40064009: 'recalled_by_other',
  40064010: 'recalled_by_bot'
} as const;

export function qqErrorCode(error: any): number {
  const data = error?.response?.data ?? error;

  return Number(data?.err_code ?? data?.code);
}

export function qqFailure(error: any) {
  const data = error?.response?.data ?? error;
  const code = qqErrorCode(data);

  if (data?.code === 'QQ_API_RETIRED') {
    return { code: data.code, message: data.message, method: data.method };
  }
  if (Object.hasOwn(recallReasons, code)) {
    return { ...data, reason: recallReasons[code as keyof typeof recallReasons] };
  }

  return Number.isInteger(code) ? data : data?.message ?? data;
}

/** Retry only QQ business codes. A signed object-store PUT uses separate HTTP semantics. */
export async function requestQQ<T>(send: () => Promise<T>, refresh?: () => Promise<void>, replayable = true): Promise<T> {
  let refreshed = false;

  for (let attempt = 0; ; attempt++) {
    try {
      return await send();
    } catch (error) {
      const code = qqErrorCode(error);

      if (!replayable || attempt >= 2) {
        throw error;
      }
      if (code === 40011027 && refresh && !refreshed) {
        refreshed = true;
        await refresh();
      } else if (responses.get(error)?.nonReplayable) {
        // Refreshing an explicitly rejected credential is safe. A server failure
        // after submitting a keyboard or verified Markdown image does not establish non-delivery.
        throw error;
      } else if (Number.isInteger(code) && code >= 50000000 && code <= 59999999) {
        await new Promise(resolve => setTimeout(resolve, 1000 * 2 ** attempt + Math.random() * 250));
      } else {
        throw error;
      }
    }
  }
}
