import { step, simulation, tracing } from './diagnostics.js';
import { commandId, permissionReason, denied } from './permission.js';
import { resolveValues } from './variables.js';
import { composeBlocks } from './blocks.js';
import { runtimeScope } from '../../../common/runtime-scope.js';
import { logger } from '../../../common/logger.js';
import type { EventKeys, Events, ResponseRoute } from '../../../types/index.js';
import { getCommandPolicy } from '../../command-policy.js';
import { Format } from '../../format/message-format.js';
import { Media } from '../../media.js';
import { useMessage } from '../../hooks/message.js';
import { ResponseRouter } from '../store.js';
import { mentionReplayTargets, skipConfiguredEvent } from '../event-access.js';
import { assetFile, assetPattern, content, type Rule } from './storage.js';
type Event = Events[EventKeys];
type Entry = { id: string; app: string; trigger: string; kind: string; description?: string };
type Meta = {
  event: string;
  path: string;
  description?: string;
  platforms?: string[];
  routeText?: { prefixes?: string[]; stripPrefix?: boolean; space?: boolean; byPlatform?: Record<string, object> };
};
const router = new ResponseRouter();
const messages = ['message.create', 'private.message.create'];

export function catalog(event?: Event, select?: EventKeys) {
  const entries: Entry[] = [];

  function visit(nodes: ResponseRoute[]) {
    for (const node of nodes) {
      const app = node.appName;

      if (event && (skipConfiguredEvent(select, event, app, true) || (node.platform && ![node.platform].flat().includes(event.Platform)))) {
        continue;
      }
      const events = node.selects ? [node.selects].flat() : messages;

      if (select ? !events.includes(select) : !events.some(e => messages.includes(e))) {
        continue;
      }
      const inspect = node[Symbol.for('alemonjs.console.routes')] as (() => Meta[]) | undefined;

      for (const m of inspect?.() ?? []) {
        if (select ? m.event !== select : !messages.includes(m.event)) {
          continue;
        }
        if (event && m.platforms?.length && !m.platforms.includes(event.Platform)) {
          continue;
        }
        const policy = getCommandPolicy(app);
        const rule = { ...m.routeText, ...m.routeText?.byPlatform?.[event?.Platform] };
        const prefix = policy?.prefix ?? rule.prefixes?.[0] ?? '/';
        const trigger = prefix ? prefix + (policy?.space ?? (!policy && rule.space) ? ' ' : '') + m.path : m.path;

        const id = commandId(app, 'dsl', m.path);

        if (!event || !denied(event, app, id, true)) {
          entries.push({ id, app, trigger, kind: '路由', description: m.description });
        }
      }
      const trigger = node.exact ?? node.prefix ?? node.regular?.toString();

      if (trigger) {
        const kind = node.exact !== undefined ? 'exact' : node.prefix !== undefined ? 'prefix' : 'regular';
        const id = commandId(app, kind, trigger);

        if (event && denied(event, app, id, true)) {
          continue;
        }
        if (!event || !node.regular) {
          entries.push({ id, app, trigger, kind: node.exact !== undefined ? '精确' : node.prefix !== undefined ? '前缀' : '正则' });
        }
      }
      if (node.children) {
        visit(node.children);
      }
    }
  }
  visit(router.value);

  return [...new Map(entries.map(e => [JSON.stringify(e), e])).values()];
}

export function matchReply(event: Event, select: EventKeys) {
  if (
    !messages.includes(select) ||
    (runtimeScope.getStore() && !simulation.getStore()) ||
    mentionReplayTargets.has(event) ||
    typeof event['MessageText'] !== 'string'
  ) {
    return;
  }
  try {
    const { lookup, rules } = content();
    const text = event['MessageText'].trim();
    const rule = lookup.get(text);

    if (tracing(event)) {
      if (rule) {
        step(event, '自定义指令', rule.trigger, 'Console');
      } else if (rules.some(r => !r.enabled && (r.trigger === text || r.aliases.includes(text)))) {
        step(event, '自定义指令', '自定义指令未启用', 'Console', 'deny');
      } else {
        step(event, '自定义指令', '没有匹配的触发词', 'Console', 'skip');
      }
    }

    return rule;
  } catch {
    logger.error('[console] 无法载入自定义指令，已继续插件分发');
  }
}

export function helpText(rules: Rule[], entries: Entry[]) {
  const labels = new Map<string, string>();

  for (const r of rules) {
    if (r.enabled && !r.help) {
      labels.set(r.trigger, r.trigger);
    }
  }
  for (const e of entries) {
    if (!labels.has(e.trigger)) {
      labels.set(e.trigger, e.trigger + (e.description ? '  ' + e.description : ''));
    }
  }

  return [...labels.values()].join('\n') || '暂无可用指令';
}
export async function sendReply(rule: Rule, event: Event, select: EventKeys) {
  try {
    const blocked = permissionReason(rule.permission, event);

    if (blocked) {
      step(event, '指令权限', blocked, 'Console', 'deny');

      return;
    }
    step(event, '指令权限', '允许执行', 'Console');
    let format = Format.create();
    const directory = () =>
      helpText(
        content().rules.filter(r => !permissionReason(r.permission, event)),
        catalog(event, select)
      );
    const image = (source: string) => format.addImage(Media.image(assetPattern.test(source) ? { filePath: assetFile(source) } : { url: source }));

    if (rule.blocks) {
      const values = await resolveValues(rule.blocks, event as Events['message.create' | 'private.message.create'], directory);

      format = (
        await composeBlocks(rule.blocks, values, {
          userId: event['UserId'],
          fallback: () => {
            step(event, '渲染', '设计图失败，改用文字', 'Console', 'skip');
            logger.warn('[console] 设计图生成失败，使用文字回复');
          }
        })
      ).format;
    } else {
      const text = [rule.text, rule.automatic ? directory() : ''].filter(Boolean).join('\n');

      if (text) {
        format.addText(text);
      }
      if (rule.image) {
        image(rule.image);
      }
    }
    await useMessage(event)[0].send({ format });
  } catch {
    step(event, '回复', '自定义指令发送失败', 'Console', 'error');
    logger.error('[console] 自定义指令发送失败');
  }
}
