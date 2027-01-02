import path from 'path';

export const safePath = (root: string, untrusted: string): string | null => {
  const resolved = path.resolve(root, untrusted);

  if (resolved !== root && !resolved.startsWith(root + path.sep)) {
    return null;
  }

  return resolved;
};

export const isValidPackageName = (name: string): boolean => {
  return /^(?:@[a-z0-9\-~][a-z0-9\-._~]*\/)?[a-z0-9\-~][a-z0-9\-._~]*$/.test(name);
};

export { findApiModule as getModuelFile } from '../../../api-router/discovery.js';

export const formatPath = (pathValue: string) => {
  const normalizedPath = String(pathValue || '')
    .replace(/\\/g, '/')
    .replace(/^\/+/, '')
    .replace(/\/{2,}/g, '/')
    .trim();

  if (!normalizedPath) {
    return 'index.html';
  }

  if (normalizedPath === 'index' || normalizedPath === 'index.html') {
    return 'index.html';
  }

  if (normalizedPath.endsWith('/')) {
    return `${normalizedPath}index.html`;
  }

  const parts = normalizedPath.split('/');
  const lastPath = parts[parts.length - 1];

  if (lastPath === 'index' || lastPath === 'index.html') {
    parts[parts.length - 1] = 'index.html';

    return parts.join('/');
  }

  if (lastPath.includes('.')) {
    return normalizedPath;
  }

  return `${normalizedPath}.html`;
};
