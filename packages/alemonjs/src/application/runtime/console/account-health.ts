import { runtimeScope } from '../../../common/runtime-scope.js';
export type AccountCapabilities = {
  healthCheck?: boolean;
  reconnectByBotId?: boolean;
  refreshToken?: boolean;
  sendPrivate?: boolean;
  sendChannel?: boolean;
  deliveryReceipt?: boolean;
};
type Status = {
  state: string;
  heartbeat?: boolean;
  received?: number;
  sent?: number;
  failure?: number;
  capabilities: AccountCapabilities;
  instance?: string;
  session?: string;
};
const accounts = new Map<string, Status>();
const inFlight = new WeakMap<object, Status>();
const idOf = (e: any) => JSON.stringify([String(e.Platform), String(e.BotId)]);

function save(id: string, value: Status) {
  if (!accounts.has(id) && accounts.size >= 128) { accounts.delete(accounts.keys().next().value); }
  accounts.set(id, value);

  return value;
}
export function reportAccount(id: string, info: any) {
  const prior = accounts.get(id);
  const reset
    = !prior
    || info.state !== 'ready'
    || (prior.state !== 'ready' && prior.state !== 'observed')
    || (prior.instance && info.reconnectInstance !== prior.instance)
    || (prior.session && info.sessionId && prior.session !== info.sessionId);
  const capabilities: AccountCapabilities = {};

  for (const k of ['healthCheck', 'refreshToken', 'sendChannel', 'sendPrivate', 'deliveryReceipt', 'reconnectByBotId']) { if (typeof info.capabilities?.[k] === 'boolean') { capabilities[k] = info.capabilities[k]; } }
  const current: Status = reset ? { state: info.state, capabilities } : prior;

  Object.assign(current, {
    state: info.state,
    capabilities,
    heartbeat: typeof info.heartbeatAcknowledged === 'boolean' ? info.heartbeatAcknowledged : undefined,
    instance: info.reconnectInstance,
    session: info.sessionId
  });
  save(id, current);
}
export function recordReceipt(event: any) {
  if (runtimeScope.getStore() || !event.Platform || !event.BotId || !['message.create', 'private.message.create'].includes(event.name)) { return; }
  const id = idOf(event);
  const state = accounts.get(id) ?? save(id, { state: 'observed', capabilities: {} });

  state.received = Date.now();
  inFlight.set(event, state);
}
export function recordReply(event: any) {
  const state = inFlight.get(event);

  if (!state || state !== accounts.get(idOf(event))) { return; }
  inFlight.delete(event);
  if (event._sendSucceeded || event._has_send_success) {
    state.sent = Date.now();
    state.failure = undefined;
  } else if (event._sendAttempted || event._has_send_attempt) { state.failure = Date.now(); }
}
export function accountHealth(id: string) {
  const current = accounts.get(id);

  if (!current) { return; }
  const { capabilities, heartbeat, received, sent, failure, state } = current;

  return { capabilities, heartbeat, received, sent, failure, exchange: state === 'ready' && !!received && !!sent && !failure };
}
