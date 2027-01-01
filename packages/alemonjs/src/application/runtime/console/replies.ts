import { commandId, denied } from './permission.js';
import type { EventKeys, Events, ResponseRoute } from '../../../types/index.js';
import { getCommandPolicy } from '../../command-policy.js';
import { ResponseRouter } from '../store.js';
import { skipConfiguredEvent } from '../event-access.js';
type Event = Events[EventKeys];
type Entry = { events?: string[]; platforms?: string[]; id: string; app: string; trigger: string; kind: string; description?: string };
type Meta = {
  event: string;
  path: string;
  description?: string;
  platforms?: string[];
  routeText?: { prefixes?: string[]; stripPrefix?: boolean; space?: boolean; byPlatform?: Record<string, object> };
};
const router = new ResponseRouter();
const messages = ['message.create', 'private.message.create'];

export function catalog(event?: Event, select?: EventKeys, diagnostic = false) {
  const entries: Entry[] = [];

  function visit(nodes: ResponseRoute[]) {
    for (const node of nodes) {
      const app = node.appName;

      if (event && (skipConfiguredEvent(select, event, app) || (node.platform && ![node.platform].flat().includes(event.Platform)))) {
        continue;
      }
      const events = node.selects ? [node.selects].flat() : messages;

      if (select ? !events.includes(select) : !events.some(e => messages.includes(e))) {
        continue;
      }
      const inspect = node[Symbol.for('alemonjs.console.routes')] as (() => Meta[]) | undefined;

      const platforms = node.platform ? [node.platform].flat() : [];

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

        if (!event || !denied(event, app, id)) {
          const allowed = m.platforms?.length ? m.platforms.filter(p => !platforms.length || platforms.includes(p)) : platforms;

          if (diagnostic && (m.platforms?.length && !allowed.length || !events.includes(m.event))) { continue; }
          entries.push({ id, app, trigger, kind: '路由', description: m.description, ...(diagnostic ? { events: [m.event], platforms: allowed } : {}) });
        }
      }
      const trigger = node.exact ?? node.prefix ?? node.regular?.toString();

      if (trigger) {
        const kind = node.exact !== undefined ? 'exact' : node.prefix !== undefined ? 'prefix' : 'regular';
        const id = commandId(app, kind, trigger);

        if (event && denied(event, app, id)) {
          continue;
        }
        if (!event || !node.regular) {
          entries.push({ id, app, trigger, ...(diagnostic ? { events: events.filter(e => messages.includes(e)), platforms } : {}), kind: node.exact !== undefined ? '精确' : node.prefix !== undefined ? '前缀' : '正则' });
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
