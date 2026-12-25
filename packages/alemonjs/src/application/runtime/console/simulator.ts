import { randomUUID } from 'node:crypto';
import { getConfigValue } from '../../../common/config.js';
import type { MessageTrace, TestReply } from '../../../types/console-debug.js';
import type { TestMessage } from '../../../testing/index.js';
import { getChildrenApp, isRuntimeAppEventReady, listChildrenApps } from '../store.js';
import { simulation, explain, step } from './diagnostics.js';
import { assetPattern, check, home, ConsoleError } from './storage.js';

export function testPlugins() {
  return (process.env.ALEMONJS_CONSOLE_SIMULATE_APPS ?? '')
    .split(',')
    .map(v => v.trim())
    .filter(Boolean);
}
const children = () => listChildrenApps().filter(c => isRuntimeAppEventReady(c.name));

async function setup(apps: ReturnType<typeof children>, execute: Set<string>) {
  const { createTestApp } = await import('../../../testing/index.js');
  const app = createTestApp({
    config: { ...getConfigValue(), logs: { channel_id: [] } },
    timeoutMs: 6000,
    clock: false,
    failOnError: false,
    retainCalls: false
  });

  try {
    for (const child of apps) {
      const { response, responseRouter, middleware, middlewareRouter, consoleVariables, middlewareContent, responseContent } = child.register ?? {};
      const enabled = execute.has(child.name);
      const variables = Object.fromEntries(Object.entries(consoleVariables ?? {}).map(([key, v]) => [key, { ...v, resolve: () => v.example }]));

      await app.mount(
        { response, responseRouter, middleware, middlewareRouter, consoleVariables: variables, ...(enabled ? { middlewareContent, responseContent } : {}) },
        {},
        child.name
      );
      if (enabled) {
        app.run(() => {
          const copy = getChildrenApp(child.name);

          copy.response = [...child.response];
          copy.middleware = [...child.middleware];
          copy.middlewareResponse = { ...child.middlewareResponse };
        });
      }
    }

    return app;
  } catch (error) {
    await app.dispose();
    throw error;
  }
}
type Session = {
  id: string;
  runner: Awaited<ReturnType<typeof setup>>;
  apps: ReturnType<typeof children>;
  key: string;
  busy: boolean;
  timer?: ReturnType<typeof setTimeout>;
};
const sessions = new Map<string, Session>();

async function end(session: Session) {
  sessions.delete(session.id);
  clearTimeout(session.timer);
  await session.runner.dispose();
}
function replies(messages: TestMessage[], directory: string) {
  const output: TestReply[][] = [];
  const prefix = 'file://' + joinAssets(directory);
  let size = 0;

  for (const message of messages.slice(0, 12)) {
    const parts: TestReply[] = [];

    for (const node of message.nodes) {
      const value = String(node.value ?? '');

      if (node.type === 'Text') {
        parts.push({ type: 'text', value: value.slice(0, 16000) });
      }
      if (node.type === 'Mention') {
        parts.push({ type: 'text', value: '@' + value });
      }
      if (node.type === 'Image') {
        size += value.length;
        const id = value.slice(prefix.length);

        if (value.startsWith(prefix) && assetPattern.test(id)) {
          parts.push({ type: 'asset', value: id });
        } else if (size <= 8000000 && /^base64:\/\/iVBOR/.test(value)) {
          parts.push({ type: 'image', value: 'data:image/png;base64,' + value.slice(9) });
        } else if (/^https?:\/\//i.test(value)) {
          parts.push({ type: 'text', value: '[在线图片 · ' + new URL(value).hostname + ']' });
        } else {
          parts.push({ type: 'text', value: '[图片未展示]' });
        }
      }
    }
    if (!parts.length) {
      parts.push({ type: 'text', value: message.text.slice(0, 16000) || '[平台消息]' });
    }
    output.push(parts);
  }

  return output;
}
function joinAssets(dir: string) {
  return dir + '/assets/';
}
let running = 0;

export async function simulate(data: Record<string, unknown>, revision: string) {
  check(data && typeof data === 'object', '请输入模拟消息');
  const field = (key: string, max = 128) => {
    const v = data[key];

    check(typeof v === 'string' && v.trim() && v.length <= max, '请检查模拟消息和身份字段');

    return v.trim();
  };
  const text = field('text', 2000),
    userId = field('userId'),
    platform = field('platform'),
    botId = field('botId');
  const scope = field('scope');

  check(['private', 'group', 'channel'].includes(scope), '未知会话类型');
  const channelId = scope === 'private' ? undefined : field('channelId');
  const directory = home();
  const execute = new Set(data.execute === true ? testPlugins() : []);
  const key = JSON.stringify([directory, revision, [...execute]]);
  const apps = children();
  let session = typeof data.session === 'string' ? sessions.get(data.session) : undefined;

  check(!session?.busy && running < 4, '模拟会话繁忙，请稍后再试', 409);
  running++;
  try {
    if (session && (session.key !== key || session.apps.length !== apps.length || apps.some((a, i) => session.apps[i] !== a))) {
      await end(session);
      session = undefined;
    }
    if (!session) {
      const runner = await setup(apps, execute);

      if (sessions.size >= 12) {
        const idle = [...sessions.values()].find(s => !s.busy);

        if (idle) {
          void end(idle).catch(() => {});
        }
      }
      session = { id: randomUUID(), runner, apps, key, busy: false };
      sessions.set(session.id, session);
    }
    session.busy = true;
    clearTimeout(session.timer);
    const { runner } = session;
    const factory = scope === 'private' ? runner.events.privateMessage : scope === 'group' ? runner.events.groupMessage : runner.events.channelMessage;
    const event = factory(
      { text, userId, platform, botId, channelId, messageId: randomUUID() },
      { IsAtMe: data.mention === true, UserName: field('userName') }
    );
    const context: { home: string; execute: Set<string>; trace?: MessageTrace } = { home: directory, execute };
    const result = await simulation.run(context, () => runner.dispatch(event));
    const trace = context.trace;

    check(trace, '模拟未生成事件记录', 500);
    if (result.errors.length) {
      step(event, '模拟', '执行发生错误或调用了未模拟的平台动作', undefined, 'error');
    }
    if (!trace.reason) {
      step(event, '模拟', '分发未正常结束，请检查 next 调用', undefined, 'error');
    }
    const skipped = apps.filter(c => !execute.has(c.name) && (c.response.length || c.middleware.length)).map(c => c.name);

    return { session: session.id, trace: { ...trace, summary: explain(trace) }, messages: replies(result.messages, directory), skipped };
  } catch (error) {
    if (session) {
      await end(session);
    }
    if (error instanceof ConsoleError) {
      throw error;
    }
    throw new ConsoleError('模拟执行超时或出错，已释放会话', 422);
  } finally {
    running--;
    if (session && sessions.has(session.id)) {
      session.busy = false;
      const current = session;

      current.timer = setTimeout(() => void end(current).catch(() => {}), 300000);
      current.timer.unref();
    }
  }
}
