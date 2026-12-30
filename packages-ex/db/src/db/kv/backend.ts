import type { serialQueue } from './queue.js';
export type Kind = 'kv' | 'cache';
export type Entry = { data: string; version: string };
export type Mutation = {
  op: 'set' | 'increment';
  data: string;
  version: string;
  ttl: number;
  keepTTL: boolean;
  condition: 'any' | 'nx' | 'xx' | 'match';
  expected?: string;
};
export type Backend = {
  schedule: ReturnType<typeof serialQueue>;
  read: (key: string) => Promise<Entry | null>;
  ttl: (key: string) => Promise<number>;
  remove: (key: string) => Promise<boolean>;
  expire: (key: string, seconds: number, version: string) => Promise<boolean>;
  mutate: (key: string, request: Mutation) => Promise<boolean | number>;
};

export class KVStoreError extends Error {
  constructor(readonly code: 'VERSION_CONFLICT' | 'INVALID_DATA' | 'INVALID_COUNTER' | 'CLOSED' | 'STORAGE_ERROR' | 'REENTRANT_UPDATE') {
    super('KV Store ' + code);
    this.name = 'KVStoreError';
  }
}
