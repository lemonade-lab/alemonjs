const API_BASE = String(import.meta.env.VITE_ALEMONJS_API_BASE ?? '').replace(/\/$/, '');

export const resolveAPIUrl = (path: string) => {
  if (API_BASE) {
    return `${API_BASE}/${path.replace(/^\/+/, '')}`;
  }

  // Keep the proxy path when the frontend is mounted below a path prefix.
  const currentURL = new URL(window.location.href);
  if (!currentURL.pathname.endsWith('/')) {
    currentURL.pathname += '/';
  }

  return new URL(path.replace(/^\/+/, ''), currentURL).toString();
};

export type RuntimeApp = {
  name: string;
  kind: 'main' | 'plugin';
  status: 'discovered' | 'loading' | 'ready' | 'failed' | 'disposed';
  enabled: boolean;
  capabilities: { event?: boolean; web?: boolean; panelTitle?: string; httpApi?: boolean; schedule?: boolean; expose?: boolean };
  error?: { message?: string };
};
