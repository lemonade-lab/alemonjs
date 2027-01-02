import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { atomic, home, check } from './storage.js';
import { fields, settings, restoreConfiguration } from './settings.js';
import { mapping } from '../../../common/config-files.js';

type Snapshot = { id: string; time: number; actor: string; action: string; data: Record<string, any> };
const file = () => join(home(), 'config-history.json');

function snapshots(): Snapshot[] {
  return existsSync(file()) ? JSON.parse(readFileSync(file(), 'utf8')) : [];
}
export function backup(action: string, actor: string, config = settings(), preserve?: string) {
  const previous = snapshots();
  const row = { id: randomUUID(), time: Date.now(), action, actor, data: config.data };
  const records = [row, ...previous];

  if (records.length > 30) { records.splice(records.at(-1).id === preserve ? 29 : 30, 1); }
  atomic(file(), JSON.stringify(records));

  return row.id;
}
export const history = () => snapshots().map(({ id, time, actor, action }) => ({ id, time, actor, action }));
function snapshot(id: string) {
  const item = snapshots().find(v => v.id === id);

  check(item, '备份不存在或已轮换', 409);

  return item.data;
}
function paths(before: any, after: any, parent: string[] = []): string[][] {
  if (isDeepStrictEqual(before, after)) { return []; }
  if ((mapping(before) || before === undefined) && (mapping(after) || after === undefined)) {
    const keys = [...new Set([...Object.keys(before ?? {}), ...Object.keys(after ?? {})])];

    if (keys.length) { return keys.flatMap(k => paths(before?.[k], after?.[k], [...parent, k])); }
  }

  return [parent];
}
export function differences(id: string, s = settings()) {
  const data = snapshot(id);

  return paths(s.data, data).map(path => {
    const field = fields.find(f => f.path === path.join('.'));
    const display = (root: object) => {
      const value = path.reduce((v, key) => v?.[key], root);

      if (value === undefined) { return '未设置'; }
      if (!field || typeof value !== typeof field.initial) { return '已设置（隐藏）'; }

      return String(value);
    };

    return { path, now: display(s.data), saved: display(data), effect: field?.restart ? '需重启' : field ? '即时生效' : '检查插件重载或重启要求' };
  });
}
export function restore(s: ReturnType<typeof settings>, id: string, path?: string[]) {
  const saved = snapshot(id);

  if (path === undefined) { return restoreConfiguration(s, saved); }
  check(
    Array.isArray(path)
      && path.length
      && path.every(k => typeof k === 'string' && !['constructor', 'prototype', '__proto__'].includes(k))
      && differences(id, s).some(d => isDeepStrictEqual(d.path, path)),
    '请重新选择差异项',
    409
  );
  const next = structuredClone(s.data);
  let current = next;
  let prior = saved;

  for (const key of path.slice(0, -1)) {
    if (!Object.hasOwn(current, key)) { current[key] = {}; }
    current = current[key];
    prior = prior?.[key];
  }
  const key = path.at(-1);

  if (prior && Object.hasOwn(prior, key)) { current[key] = prior[key]; } else { Reflect.deleteProperty(current, key); }
  restoreConfiguration(s, next);
}
