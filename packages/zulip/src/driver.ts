import pRetry from 'p-retry';
import zulipInit from 'zulip-js';
import { messageId, required, sendActions, text, type Context } from './utils.js';

export async function createDriver(ctx: Context, init: any = zulipInit) {
  const c = ctx.config;

  required(c, 'realm', 'email', 'api_key');
  const client = await init({ realm: c.realm, username: c.email, apiKey: c.api_key });

  type Session = {
    controller: AbortController;
    queue?: { queue_id: string; last_event_id: number };
    bot: string;
    opening?: Promise<void>;
  };
  let current: Session | undefined;
  const check = (r: any) => {
    if (r.result !== 'success') {
      throw new Error(`Zulip: ${r.msg}`);
    }

    return r;
  };
  const request = async (path: string, method = 'GET', params: any = {}) => check(await client.callEndpoint(path, method, params));
  const actions = {
    'social.directory': async ({ params: { kind } }: any) => {
      if (kind === 'friends') {
        const r = await request('/users');

        return { items: r.members.filter((u: any) => u.is_active !== false && !u.is_bot).map((u: any) => ({ id: String(u.user_id), name: u.full_name })) };
      }
      const r = await request('/users/me/subscriptions');

      return { items: r.subscriptions.map((x: any) => ({ id: x.name, name: x.name })) };
    },
    ...sendActions(async (t, f, p) => {
      const topic = p.params?.topic ?? p.event?.value?.subject ?? c.default_topic;

      if (!t.private && !topic) {
        throw new Error('Zulip channel messages require params.topic or default_topic');
      }
      const r = check(
        await client.messages.send({
          type: t.private ? 'private' : 'stream',
          to: t.private ? JSON.stringify([Number(t.id)]) : t.id,
          topic: t.private ? undefined : topic,
          content: text(f)
        })
      );

      return messageId(r, r.id);
    }),
    'me.info': () => request('/users/me'),
    'user.info': (p: any) => request(`/users/${p.UserId ?? p.params?.userId}`),
    'member.list': () => request('/users'),
    'channel.list': () => request('/users/me/subscriptions'),
    'channel.info': (p: any) => request(`/streams/${p.ChannelId}`),
    'message.get': (p: any) => request(`/messages/${p.MessageId}`),
    'message.delete': (p: any) => request(`/messages/${p.MessageId}`, 'DELETE'),
    'message.edit': (p: any) => request(`/messages/${p.MessageId}`, 'PATCH', { content: text(p.params?.format), topic: p.params?.topic }),
    'reaction.add': (p: any) => request(`/messages/${p.MessageId}/reactions`, 'POST', { emoji_name: p.EmojiId }),
    'reaction.remove': (p: any) => request(`/messages/${p.MessageId}/reactions`, 'DELETE', { emoji_name: p.EmojiId }),
    'history.list': (p: any) => request('/messages', 'GET', {
        anchor: p.params?.before ?? 'newest',
        num_before: p.params?.limit ?? 20,
        num_after: 0,
        narrow: JSON.stringify([{ operator: 'stream', operand: p.ChannelId }])
      })
  };
  const release = async (session: Session) => {
    const queue = session.queue;

    session.queue = undefined;
    if (queue) {
      await client.queues.deregister({ queue_id: queue.queue_id });
    }
  };
  const register = async (session: Session) => {
    const queue = check(await client.queues.register({ event_types: ['message'], apply_markdown: false }));

    if (!queue.queue_id) { throw new Error('Zulip: missing event queue'); }
    session.queue = queue;
    // The SDK doesn't accept an AbortSignal. Retire a late registration here.
    if (current !== session) { await release(session); }
  };
  const receive = async (session: Session) => {
    const { signal } = session.controller;

    if (!session.queue) { await register(session); }
    signal.throwIfAborted();
    const queue = session.queue;

    // A transport failure leaves the current cursor intact.
    const response = await client.events.retrieve({
      queue_id: queue.queue_id, last_event_id: queue.last_event_id, dont_block: false
    });

    signal.throwIfAborted();
    if (response?.result !== 'success') {
      if (response?.code === 'BAD_EVENT_QUEUE_ID' || !response?.code) {
        await release(session);
      }
      throw new Error('Zulip: event retrieval failed');
    }

    for (const e of response.events ?? []) {
      signal.throwIfAborted();
      if (!Number.isSafeInteger(e?.id) || e.id <= queue.last_event_id) { continue; }
      const m = e.message;

      if (e.type === 'message' && m && String(m.sender_id) !== session.bot) {
        ctx.emit({
          user: String(m.sender_id),
          username: m.sender_full_name,
          id: String(m.id),
          channel: m.type === 'stream' ? String(m.stream_id) : undefined,
          private: m.type !== 'stream',
          text: m.content,
          raw: m
        });
      }
      // Leave a failed delivery unacknowledged so the next poll can replay it.
      queue.last_event_id = e.id;
    }
  };

  const poll = async (session: Session) => {
    const { signal } = session.controller;

    while (!signal.aborted) {
      await pRetry(async () => {
        try {
          await receive(session);
        } catch (cause) {
          signal.throwIfAborted();
          // SDK failures can be TypeErrors or non-Error values.
          throw new Error('Zulip: polling failed', { cause });
        }
      }, {
        signal, retries: Infinity, minTimeout: 1000, maxTimeout: 30000,
        onFailedAttempt: () => {
          if (!signal.aborted) { ctx.state('reconnecting'); }
        }
      });

      if (!signal.aborted) { ctx.state('ready'); }
    }
  };

  const open = async (session: Session) => {
    const me = await request('/users/me');

    if (current !== session) { return; }
    session.bot = String(me.user_id);
    await register(session);
    if (current !== session) { return; }
    ctx.ready(session.bot);
    void poll(session).catch(() => {
      if (current === session) { ctx.state('failed'); }
    });
  };

  return {
    client,
    actions,
    start: () => {
      if (current) { return current.opening; }
      const session: Session = { controller: new AbortController(), bot: '' };

      current = session;
      session.opening = open(session).catch(async error => {
        if (current !== session) { return; }
        current = undefined;
        session.controller.abort();
        await release(session);
        throw error;
      });

      return session.opening;
    },
    stop: async () => {
      const session = current;

      if (!session) { return; }
      current = undefined;
      session.controller.abort();
      await release(session);
    }
  };
}
