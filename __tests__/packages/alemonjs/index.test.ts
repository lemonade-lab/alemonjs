import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import * as fs from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { logger } from '../../../packages/alemonjs/src/common/logger';

// Drive the directory notification explicitly. Reads and YAML parsing use real files.
let notify: (event: string, file: string) => void;
const close = jest.fn();
const watch = jest.fn((_dir: string, listener: typeof notify) => {
  notify = listener;
  return { close, unref: jest.fn() };
});
jest.unstable_mockModule('fs', () => ({ ...fs, watch }));
const { getConfig } = await import('../../../packages/alemonjs/src/common/config');

describe('getConfig', () => {
  const original = { argv: process.argv, env: process.env };
  let dir: string;
  let path: string;
  let pkg: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(join(tmpdir(), 'alemon-config-'));
    path = join(dir, 'alemon.config.yaml');
    pkg = join(dir, 'package.json');
    process.env = { ...original.env, CFG_PATH: path, PKG_PATH: pkg };
  });

  afterEach(() => {
    getConfig().dispose();
    Reflect.deleteProperty(globalThis, '__config');
    process.argv = original.argv;
    process.env = original.env;
    jest.useRealTimers();
    jest.restoreAllMocks();
    jest.clearAllMocks();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('reads YAML and reuses the configuration instance', () => {
    fs.writeFileSync(path, 'key: value');
    const config = getConfig();
    expect(config.value).toEqual({ key: 'value' });
    expect(getConfig()).toBe(config);
  });

  it('returns an empty mapping when the file is missing', () => {
    expect(getConfig().value).toEqual({});
  });

  it('rejects malformed YAML on initial load', () => {
    fs.writeFileSync(path, 'key: [');
    expect(() => getConfig().value).toThrow(/YAML/);
  });

  it('watches the directory, keeps the last valid value and notifies after recovery', () => {
    jest.useFakeTimers();
    const error = jest.spyOn(logger, 'error').mockImplementation(() => {});
    fs.writeFileSync(path, 'key: initial');
    const config = getConfig();
    const listener = jest.fn();
    config.onWatch(listener);
    expect(watch).toHaveBeenCalledWith(dir, expect.any(Function));
    fs.writeFileSync(path, 'key: [');
    notify('change', 'alemon.config.yaml');
    expect(config.value).toEqual({ key: 'initial' });
    expect(error).toHaveBeenCalledWith(expect.objectContaining({ message: 'Config reload rejected' }));
    fs.writeFileSync(path, 'key: updated');
    notify('rename', 'alemon.config.yaml');
    jest.runOnlyPendingTimers();
    expect(listener).toHaveBeenCalledTimes(1);
    expect(listener).toHaveBeenCalledWith({ key: 'updated' });
    config.dispose();
    expect(close).toHaveBeenCalledTimes(1);
  });

  it('reads CLI values and distinguishes missing arguments from trailing flags', () => {
    process.argv = ['node', 'index.js', '--key', 'value', '--flag'];
    const { argv } = getConfig();
    expect(argv.key).toBe('value');
    expect(argv.flag).toBeUndefined();
    expect(argv.absent).toBeNull();
  });

  it('reads package metadata from PKG_PATH', () => {
    const data = { name: 'test-package', version: '1.0.0' };
    fs.writeFileSync(pkg, JSON.stringify(data));
    expect(getConfig().package).toEqual(data);
  });

  it('returns null and warns for missing package metadata', () => {
    const warning = jest.spyOn(logger, 'warn').mockImplementation(() => {});
    expect(getConfig().package).toBeNull();
    expect(warning).toHaveBeenCalledWith(expect.objectContaining({ message: 'package.json not found' }));
  });

  it('reports malformed package metadata and allows a later retry', () => {
    const error = jest.spyOn(logger, 'error').mockImplementation(() => {});
    fs.writeFileSync(pkg, '{');
    expect(getConfig().package).toBeNull();
    expect(error).toHaveBeenCalledWith(expect.objectContaining({ message: 'package.json parse error' }));
    fs.writeFileSync(pkg, '{"name":"recovered"}');
    expect(getConfig().package?.name).toBe('recovered');
  });
});
