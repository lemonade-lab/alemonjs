import { accountHealth, recordReceipt, reportAccount } from './account-health.js';
import { check } from './storage.js';
import { sendAction } from '../cbp/processor/actions.js';
import { ResultCode } from '../../../common/variable.js';
import { runtimeScope } from '../../../common/runtime-scope.js';
import type { EventsEnum } from '../../../types/index.js';

type Bot = { Platform: string; BotId: string; seen: number; state: string; canRouteByBotId?: boolean; reconnects?: number; heartbeatRttMs?: number };
const instances = new Map<string, string>();
const bots = new Map<string, Bot>();

function remember(Platform: string, BotId: string, state?: string, reconnects?: number, canRouteByBotId = false) {
  if (!Platform || !BotId) {
    return;
  }
  const key = JSON.stringify([Platform, BotId]);
  const last = bots.get(key);

  if (last && !state) {
    last.seen = Date.now();
    if (last.state === 'offline' || last.state === 'stopped') {
      last.state = 'observed';
    }

    return key;
  }
  if (!last && bots.size >= 128) {
    bots.delete(bots.keys().next().value);
  }
  bots.set(key, {
    Platform,
    BotId,
    seen: Date.now(),
    state: state || last?.state || 'observed',
    canRouteByBotId: state ? canRouteByBotId : last?.canRouteByBotId,
    reconnects: reconnects ?? last?.reconnects
  });

  return key;
}
// Resolve legacy proactive calls from the existing roster without issuing another action.
export function observedSender(platform?: string, botId?: string) {
  if (platform && botId) { return { platform, botId: String(botId) }; }
  if (runtimeScope.getStore()) { return; }
  const candidates = [...bots.values()].filter(
    bot => (!platform || platform === bot.Platform) && (!botId || String(botId) === bot.BotId) && (bot.state === 'ready' || bot.state === 'observed')
  );

  if (candidates.length === 1) { return { platform: candidates[0].Platform, botId: candidates[0].BotId }; }
}

export function observeConnection(event: EventsEnum) {
  if (runtimeScope.getStore() || !event.BotId || !event.Platform) {
    return;
  }
  if (event.name === 'connection.ready') {
    reportAccount(JSON.stringify([String(event.Platform), String(event.BotId)]), { state: 'connecting' });
  }
  recordReceipt(event);
  remember(String(event.Platform), String(event.BotId), event.name === 'connection.ready' ? 'ready' : undefined);
}
// Once an adapter reports its roster, a failed probe must not revive a cached route.
const rosterPlatforms = new Set<string>();
let discovering: Promise<void> | undefined;

function discoverAccounts() {
  return (discovering ??= discoverOnce().finally(() => {
    discovering = undefined;
  }));
}
async function discoverOnce() {
  const statuses = await sendAction({ action: 'connection.status', payload: {} }).catch(() => []);

  const oneBotSources = statuses.filter(r => r.code === ResultCode.Ok && r.data?.Platform === 'onebot' && Array.isArray(r.data.bots));
  const multipleMilky = statuses.filter(r => r.code === ResultCode.Ok && r.data?.selfId && r.data?.apiBaseUrl).length > 1;
  const reported = new Set<string>();

  instances.clear();
  for (const r of statuses) {
    if (r.code !== ResultCode.Ok) {
      continue;
    }
    if (Array.isArray(r.data?.bots)) {
      if (r.data.Platform) {
        rosterPlatforms.add(r.data.Platform);
      }
      for (const b of r.data.bots) {
        const duplicate = r.data.Platform === 'onebot' && oneBotSources.length > 1;
        const key = remember(
          r.data.Platform,
          String(b.BotId ?? b.id ?? ''),
          duplicate ? 'offline' : b.state ?? r.data.state,
          b.reconnectAttempts,
          !duplicate && b.canRouteByBotId === true
        );

        if (key) {
          if (!duplicate && (b.state ?? r.data.state) === 'ready' && Number.isFinite(b.heartbeatRttMs) && b.heartbeatRttMs >= 0) {
            bots.get(key).heartbeatRttMs = b.heartbeatRttMs;
          }
          reportAccount(key, { ...b, state: duplicate ? 'offline' : b.state ?? r.data.state });
          reported.add(key);
        }
        if (key && !duplicate && b.capabilities?.reconnectByBotId !== false && typeof b.reconnectInstance === 'string' && b.reconnectInstance) {
          instances.set(key, instances.has(key) ? '' : b.reconnectInstance);
        }
      }
    } else if (r.data?.selfId && r.data?.apiBaseUrl) {
      rosterPlatforms.add('milky');
      const key = remember('milky', String(r.data.selfId), multipleMilky ? 'offline' : r.data.state ?? 'ready');

      if (key) {
        reportAccount(key, { state: multipleMilky ? 'offline' : r.data.state ?? 'ready', capabilities: { healthCheck: true } });
        reported.add(key);
      }
    }
  }
  for (const [key, bot] of bots) {
    if (rosterPlatforms.has(bot.Platform) && !reported.has(key)) {
      reportAccount(key, { state: 'offline' });
      bot.state = 'offline';
      delete bot.heartbeatRttMs;
      bot.canRouteByBotId = false;
    }
  }
}

export async function connectionSnapshot(refresh = false) {
  if (refresh || !bots.size) {
    await discoverAccounts();
  }

  return [...bots].map(([key, b]) => ({ ...b, key, health: accountHealth(key), canReconnect: !!instances.get(key) }));
}

export async function reconnectAccount(Platform: string, BotId: string) {
  check(typeof Platform === 'string' && typeof BotId === 'string' && !!BotId, '请选择账号');
  await discoverAccounts();
  const key = JSON.stringify([Platform, BotId]);
  const instance = instances.get(key);

  check(instance && bots.has(key), '当前连接不支持独立重连或账号不唯一', 409);
  const results = await sendAction({ action: 'connection.reconnect', payload: { Platform, BotId, instance } });

  check(
    results.some(r => r.code === ResultCode.Ok && r.data?.instance === instance && r.data.BotId === BotId && r.data.Platform === Platform),
    '重连未确认，请检查登录状态并刷新连接',
    409
  );
  reportAccount(key, { state: 'connecting' });
  remember(Platform, BotId, 'connecting');
}

// Only publish account identity and timing. Never expose events, message
// content, routing keys or adapter credentials through the local status API.
export function workbenchAccounts() {
  return [...bots].map(([key, bot]) => {
    const health = accountHealth(key);

    return {
      platform: bot.Platform.slice(0, 64),
      botId: bot.BotId.slice(0, 128),
      state: bot.state,
      received: health?.received,
      sent: health?.sent,
      failure: health?.failure
    };
  });
}

let lastProbe = 0;

export async function workbenchHealth() {
  // Coalesce requests from multiple windows. A slow adapter must never
  // block application control or the message processing loop.
  if (process.env.login && Date.now() - lastProbe > 4500) {
    lastProbe = Date.now();
    await Promise.race([discoverAccounts(), new Promise(resolve => setTimeout(resolve, 900).unref())]);
  }

  return { configured: !!process.env.login, accounts: workbenchAccounts() };
}
