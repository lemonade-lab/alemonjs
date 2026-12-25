import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { getAccessTarget } from '../../../common/access-policy.js';
import { runtimeScope } from '../../../common/runtime-scope.js';
import type { CommandPermission } from '../../../types/console-debug.js';
import { step, simulation } from './diagnostics.js';
import { check, atomic, home, ConsoleError } from './storage.js';
export function validatePermission(input: unknown): CommandPermission {
  const p = input as CommandPermission;

  check(p && ['all', 'channel', 'private'].includes(p.scope) && [p.enabled, p.master, p.mention].every(v => typeof v === 'boolean'), '指令权限选项无效');
  const ids = (list: string[]) => {
    check(Array.isArray(list) && list.length <= 200 && list.every(v => typeof v === 'string' && v.trim() && v.length <= 128), '每项最多 200 个有效标识');

    return [...new Set(list.map(v => v.trim()))];
  };

  return {
    enabled: p.enabled,
    scope: p.scope,
    master: p.master,
    mention: p.mention,
    users: ids(p.users),
    deniedUsers: ids(p.deniedUsers),
    platforms: ids(p.platforms),
    bots: ids(p.bots),
    channels: ids(p.channels),
    deniedChannels: ids(p.deniedChannels)
  };
}
export function permissionReason(p: CommandPermission | undefined, event: object): string {
  if (!p) {
    return '';
  }
  const target = getAccessTarget(event['name'], event);

  if (!target) {
    return '';
  }
  if (!p.enabled) {
    return '指令已禁用';
  }
  if (p.scope !== 'all' && target.scope !== p.scope) {
    return p.scope === 'private' ? '仅允许私聊' : '仅允许群聊';
  }
  const user = String(event['UserId'] ?? '');

  if (p.deniedUsers.includes(user)) {
    return '用户在拒绝名单';
  }
  if (p.master && event['IsMaster'] !== true) {
    return '仅限机器人主人';
  }
  if (p.users.length && !p.users.includes(user)) {
    return '用户不在允许名单';
  }
  if (p.platforms.length && !p.platforms.includes(String(target.platform ?? ''))) {
    return '平台不在允许名单';
  }
  if (p.bots.length && !p.bots.includes(String(target.botId ?? ''))) {
    return '机器人不在允许名单';
  }
  if (target.scope === 'channel') {
    if (p.mention && !event['IsAtMe']) {
      return '需要 @机器人';
    }
    const channel = String(target.channelId ?? '');

    if (p.deniedChannels.includes(channel)) {
      return '群或频道在拒绝名单';
    }
    if (p.channels.length && !p.channels.includes(channel)) {
      return '群或频道不在允许名单';
    }
  }

  return '';
}
export const commandId = (app: string, kind: string, path: string) => JSON.stringify([app, kind, path]);
type Policies = Record<string, CommandPermission>;
let cache: { path: string; value: Policies };

export function policies(refresh = false): Policies {
  if (runtimeScope.getStore() && !simulation.getStore()) {
    return {};
  }
  const path = join(home(), 'permissions.json');

  if (!refresh && cache?.path === path) {
    return cache.value;
  }
  try {
    const data = existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : { version: 1, commands: {} };

    check(data.version === 1 && data.commands && typeof data.commands === 'object' && !Array.isArray(data.commands), '权限文件无效');
    const value = Object.fromEntries(Object.entries(data.commands).map(([k, v]) => [k, validatePermission(v)]));

    cache = { path, value };

    return value;
  } catch {
    throw new ConsoleError('permissions.json 无法读取，请恢复权限文件', 409);
  }
}
export function setPolicy(id: string, input: unknown) {
  const next = { ...policies(true) };

  if (input === null) {
    Reflect.deleteProperty(next, id);
  } else {
    next[id] = validatePermission(input);
  }
  atomic(join(home(), 'permissions.json'), JSON.stringify({ version: 1, commands: next }, null, 2));
  policies(true);
}
export function denied(event: object, app: string, id: string, visibleOnly = false) {
  if (!app || !['message.create', 'private.message.create'].includes(event['name'])) {
    return false;
  }
  let reason: string;

  try {
    reason = permissionReason(policies()[id], event);
  } catch {
    reason = '权限文件异常，暂停此指令';
  }
  if (reason && !visibleOnly) {
    step(event, '指令权限', reason, app, 'deny');
  }

  return !!reason;
}
