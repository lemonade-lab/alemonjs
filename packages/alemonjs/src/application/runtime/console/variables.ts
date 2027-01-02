import { imagesIn } from './bubbles.js';
import type { ConsoleVariable, ReplyBlock, Events } from '../../../types/index.js';
import { listChildrenApps, isRuntimeAppEventReady } from '../store.js';
import { withAppContext } from '../app-context.js';
import { skipConfiguredEvent } from '../event-access.js';
import { logger } from '../../../common/logger.js';

type Message = Events['message.create' | 'private.message.create'];
export type Values = Record<string, string>;
const builtins = () => [
  ['user.name', '发送者昵称', '小柠檬'],
  ['user.id', '发送者 ID', '10001'],
  ['bot.id', '机器人 ID', '90001'],
  ['platform', '平台', 'QQ'],
  ['time.date', '当前日期', new Date().toLocaleDateString('zh-CN')],
  ['message.text', '触发消息', '你好']
];

export function providers(event?: Message) {
  const result = new Map<string, { app: string; provider: ConsoleVariable }>();

  for (const child of listChildrenApps()) {
    const app = child.name;

    if (!isRuntimeAppEventReady(app) || (event && skipConfiguredEvent(event.name, event, app))) {
      continue;
    }
    for (const [key, provider] of Object.entries<ConsoleVariable>(child.register?.consoleVariables ?? {})) {
      if (
        !/^[\w.-]{1,80}$/.test(key)
        || typeof provider?.resolve !== 'function'
        || typeof provider.title !== 'string'
        || !['string', 'number', 'boolean'].includes(typeof provider.example)
      ) {
        continue;
      }
      result.set('plugin:' + app + ':' + key, { app, provider });
    }
  }

  return result;
}
export function variableList() {
  return [
    ...builtins().map(([key, title, example]) => ({ key, title, example })),
    ...Array.from(providers(), ([key, { app, provider }]) => ({ key, title: app + ' · ' + provider.title, example: String(provider.example).slice(0, 1000) }))
  ];
}
export const token = /\{\{([\w.:@/-]{1,300})\}\}/g;

export function substitute(template: string, values: Values) {
  // Single pass: provider output is data, never another expression.
  let remaining = 16000;

  return template
    .replace(token, (_, key) => {
      const value = Object.hasOwn(values, key) ? values[key] : '—';
      const out = value.slice(0, remaining);

      remaining -= out.length;

      return out;
    })
    .slice(0, 16000);
}
export async function resolveValues(blocks: ReplyBlock[], event: Message, extra: Record<string, () => string> = {}) {
  const values: Values = {
    'user.name': String(event.UserName || event.UserId || '访客'),
    'user.id': String(event.UserId ?? ''),
    'bot.id': String(event.BotId ?? ''),
    platform: String(event.Platform ?? ''),
    'message.text': event.MessageText ?? '',
    'time.date': new Date().toLocaleDateString('zh-CN')
  };
  const texts = blocks.flatMap(block => block.type === 'embed'
      ? [block.title, block.text]
      : block.type === 'markdown'
      ? block.items
        ? block.items.flatMap(p => ('text' in p ? [p.text] : []))
        : [block.text]
      : block.type === 'text' || block.type === 'link'
      ? [block.text]
      : []
  );

  for (const image of blocks.flatMap(imagesIn)) {
    if (image.type === 'canvas') { for (const layer of image.canvas.layers) { if (layer.type === 'text') { texts.push(layer.text); } } }
  }
  const keys = new Set(texts.flatMap(text => Array.from(text.matchAll(token), m => m[1])));

  for (const [key, resolve] of Object.entries(extra)) {
    if (keys.has(key) && !Object.hasOwn(values, key) && !key.startsWith('plugin:') && key !== '__proto__') { values[key] = resolve(); }
  }
  if (!Array.from(keys).some(k => k.startsWith('plugin:'))) {
    return values;
  }
  const available = providers(event);

  await Promise.all(
    Array.from(keys, async key => {
      const entry = available.get(key);

      if (!entry) {
        return;
      }
      const { app, provider } = entry;
      const controller = new AbortController();
      let timer: ReturnType<typeof setTimeout>;

      try {
        const value = await Promise.race([
          new Promise<never>((_, reject) => {
            timer = setTimeout(() => {
              reject(new Error('timeout'));
              controller.abort();
            }, 1500);
          }),
          withAppContext(app, () => provider.resolve(event, controller.signal))
        ]);

        if (['string', 'number', 'boolean'].includes(typeof value)) {
          values[key] = String(value).slice(0, 4000);
        }
      } catch {
        logger.warn('[console] 变量不可用', key);
      } finally {
        clearTimeout(timer);
      }
    })
  );

  return values;
}
