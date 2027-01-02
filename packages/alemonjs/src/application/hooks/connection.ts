import { translate } from '../../common/i18n.js';
import type { ActionContext } from '../../types';
import { createActionCaller, resolveActionContext } from './action-context';
import { ConnectionStatus } from '../../types';
import { Result, ResultCode, createResult, sendAction } from './common';

/** Read the current transport state without coupling applications to a platform SDK. */
export const useConnection = (context?: ActionContext) => {
  const event = resolveActionContext(context);
  const call = createActionCaller(event);
  const getStatus = async (params?: { BotId?: string }): Promise<Result<ConnectionStatus>> => {
    try {
      const results = await sendAction({
        action: 'connection.status',
        payload: { BotId: params?.BotId ?? event.BotId }
      });
      const result = results.find(item => item.code === ResultCode.Ok);

      return result || results[0] || createResult(ResultCode.Warn, translate('result.connection.status.is.not.supported'), null);
    } catch {
      return createResult(ResultCode.Fail, translate('result.failed.to.get.connection.status'), null);
    }
  };

  async function accounts() {
    const results = await sendAction({ action: 'connection.status', payload: { BotId: event.BotId } });
    const sources = results.filter(r => r.code === ResultCode.Ok).map(r => r.data);
    const multiple = sources.filter(d => d?.Platform === 'onebot' && Array.isArray(d.bots)).length > 1;
    const milky = sources.filter(d => d?.selfId && d.apiBaseUrl).length > 1;

    return sources
      .flatMap(connectionAccounts)
      .map(a => ((a.platform === 'onebot' && multiple) || (a.platform === 'milky' && milky) ? { ...a, ready: false, canRouteByBotId: false } : a));
  }

  return [{ accounts, getStatus, gateway: () => call('connection.gateway', {}) }] as const;
};

/** Normalize connection.status including the legacy single-account Milky response. */
export function connectionAccounts(status: unknown): { platform: string; botId: string; ready: boolean; canRouteByBotId?: boolean; heartbeatRttMs?: number }[] {
  const d = status as any;

  if (d?.selfId && d.apiBaseUrl) { return [{ platform: 'milky', botId: String(d.selfId), ready: (d.state === null || d.state === undefined) || d.state === 'ready' }]; }
  if (!d?.Platform || !Array.isArray(d.bots)) { return []; }

  return d.bots
    .filter((b: any) => b?.BotId ?? b?.id)
    .map((b: any) => ({
      platform: String(d.Platform),
      botId: String(b.BotId ?? b.id),
      ready: (b.state ?? d.state) === 'ready',
      ...((b.state ?? d.state) === 'ready' && Number.isFinite(b.heartbeatRttMs) && b.heartbeatRttMs >= 0 ? { heartbeatRttMs: b.heartbeatRttMs } : {}),
      ...(b.canRouteByBotId === true ? { canRouteByBotId: true } : {})
    }));
}
