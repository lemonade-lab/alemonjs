import type { Server } from 'node:http';

// A process can load multiple framework copies and install several exit handlers.
// They must all wait on the same deadline before any of them exits.
const key = Symbol.for('alemonjs.runtime.httpDrain');

type State = { servers: Set<Server>; pending?: Promise<void> };
const host = process as NodeJS.Process & { [key]?: State };
const state: State = (host[key] ??= { servers: new Set<Server>() });

export function canStartHttpServer() {
  return state.pending === undefined;
}

export function trackHttpServer(server: Server) {
  state.servers.add(server);
  const forget = () => {
    state.servers.delete(server);
    server.off('listening', ready);
    server.off('error', forget);
    server.off('close', forget);
  };
  const ready = () => server.off('error', forget);

  server.once('listening', ready);
  server.once('error', forget);
  server.once('close', forget);
}

export function drainHttpServers(): Promise<void> | undefined {
  if (state.pending !== undefined) {
    return state.pending;
  }
  const timeout = Number(process.env.ALEMON_HTTP_DRAIN_MS);

  if (!Number.isInteger(timeout) || timeout <= 0 || timeout > 2147483647) {
    return;
  }
  const servers = Array.from(state.servers);

  state.pending = new Promise<void>(resolve => {
    if (!servers.length) {
      resolve();

      return;
    }
    let remaining = servers.length;
    const timer = setTimeout(() => {
      for (const server of servers) {
        server.closeAllConnections();
      }
      resolve();
    }, timeout);

    for (const server of servers) {
      server.close(() => {
        if (--remaining === 0) {
          clearTimeout(timer);
          resolve();
        }
      });
    }
  });

  return state.pending;
}
