import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Events, EventKeys, ReplyBlock } from '../../../types/index.js';
import { logger } from '../../../common/logger.js';
import { ResultCode } from '../../../common/variable.js';
import { useMessage } from '../../hooks/message.js';
import { avatarSource } from './avatar.js';
import { composeBubbles } from './blocks.js';
import { atomic, check, ConsoleError, home, validateBlocks } from './storage.js';

export const eventNames = {
  'member.add': '群成员加入',
  'member.remove': '群成员退出',
  'member.ban': '成员封禁',
  'member.unban': '成员解封',
  'member.update': '成员更新',
  'message.create': '群聊消息',
  'private.message.create': '私聊消息',
  'message.update': '群消息更新',
  'message.delete': '群消息删除',
  'private.message.update': '私聊消息更新',
  'private.message.delete': '私聊消息删除',
  'message.reaction.add': '添加表情回应',
  'message.reaction.remove': '移除表情回应',
  'message.pin': '消息置顶',
  'interaction.create': '群聊交互',
  'private.interaction.create': '私聊交互',
  'channel.create': '频道创建',
  'channel.update': '频道更新',
  'channel.delete': '频道删除',
  'guild.join': '加入群组',
  'guild.exit': '退出群组',
  'guild.update': '群组更新',
  'notice.create': '群聊通知',
  'private.notice.create': '私聊通知',
  'private.friend.add': '好友申请',
  'private.friend.remove': '好友移除',
  'private.guild.add': '群邀请'
} satisfies Partial<Record<EventKeys, string>>;

type Rule = { event: keyof typeof eventNames; enabled: boolean; forward: boolean; blocks: ReplyBlock[] };
let cache: { path: string; rules: Map<string, Rule> };

export function validateEventReply(item: unknown, hasAsset?: (id: string) => boolean): Rule {
  check(item && typeof item === 'object' && 'event' in item && typeof item.event === 'string' && Object.hasOwn(eventNames, item.event), '未知事件');
  check('enabled' in item && typeof item.enabled === 'boolean' && 'forward' in item && typeof item.forward === 'boolean', '请设置启用和传递开关');
  check('blocks' in item && Array.isArray(item.blocks), '无效响应内容');

  return { event: item.event as Rule['event'], enabled: item.enabled, forward: item.forward, blocks: item.blocks.length ? validateBlocks(item.blocks, hasAsset) : [] };
}

export function eventReplies(refresh = false) {
  const path = join(home(), 'event-replies.json');

  if (!refresh && cache?.path === path) {
    return cache.rules;
  }
  const rules = new Map<string, Rule>();

  try {
    if (existsSync(path)) {
      const stored = JSON.parse(readFileSync(path, 'utf8'));

      check(stored.version === 1 && Array.isArray(stored.rules), '无效事件响应文件');
      for (const entry of stored.rules) {
        const rule = validateEventReply(entry);

        check(!rules.has(rule.event), '重复事件');
        rules.set(rule.event, rule);
      }
    }
  } catch {
    cache = { path, rules: new Map() };
    throw new ConsoleError('事件响应文件异常，请检查 event-replies.json，已禁止覆盖', 409);
  }
  cache = { path, rules };

  return rules;
}

export function saveEventReply(input: unknown) {
  saveEventReplies([input]);
}

export function saveEventReplies(items: unknown[]) {
  check(Array.isArray(items) && items.length > 0 && items.length <= Object.keys(eventNames).length, '无效事件响应列表');
  const rules = new Map(eventReplies(true));
  const seen = new Set<string>();
  for (const item of items) {
    const rule = validateEventReply(item);
    check(!seen.has(rule.event), '事件响应重复');
    seen.add(rule.event);
    rules.set(rule.event, rule);
  }

  atomic(cache.path, JSON.stringify({ version: 1, rules: [...rules.values()] }, null, 2));
  cache.rules = rules;
}

export function matchEventReply(name: EventKeys) {
  if (!Object.hasOwn(eventNames, name)) {
    return;
  }
  try {
    const rule = eventReplies().get(name);

    return rule?.enabled ? rule : undefined;
  } catch {
    logger.error('[console] 无法加载事件响应，继续传递事件');
  }
}

export async function respondToEvent(rule: Rule, event: Events[EventKeys]) {
  if (!rule.blocks.length) {
    return;
  }
  // Avoid responding to our own outbound messages echoed by an adapter.
  if ((rule.event === 'message.create' || rule.event === 'private.message.create') && (event['IsBot'] || (event.BotId && event.BotId === event['UserId']))) {
    return;
  }
  try {
    const userId = String(event['UserId'] ?? '');
    const messages = await composeBubbles(
      rule.blocks,
      {
        'user.name': String(event['UserName'] || userId || '访客'),
        'user.id': userId,
        'bot.id': String(event.BotId ?? ''),
        platform: String(event.Platform ?? ''),
        'message.text': String(event['MessageText'] ?? ''),
        'time.date': new Date().toLocaleDateString('zh-CN')
      },
      { platform: event.Platform, userId, avatar: avatarSource(event['UserAvatar'], true) }
    );
    for (const { format } of messages) {
      const results = await useMessage(event)[0].send({ format });

      if (!results?.some(r => r.code === ResultCode.Ok)) {
        throw new Error('发送失败');
      }
    }
  } catch {
    logger.warn('[console] 事件响应发送失败', rule.event);
  }
}
