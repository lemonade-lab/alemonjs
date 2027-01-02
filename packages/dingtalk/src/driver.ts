import { logger } from 'alemonjs';
import { LRUCache } from 'lru-cache';
import pMemoize from 'p-memoize';
import * as ding from 'dingtalk-stream';
import { RestClient, isContextTarget, required, sendActions, text, type Context } from './utils.js';
import { createRobotApi, type RobotApi } from './api.js';

export type DingTalkClient = {
  stream: ding.DWClient;
  robot: RobotApi;
  request: (path: string, body?: unknown, method?: string) => Promise<unknown>;
};

export function createDriver(ctx: Context, SDK: any = ding) {
  const c = ctx.config;

  required(c, 'client_id', 'client_secret', 'robot_code');
  const createStream = () => new SDK.DWClient({ clientId: c.client_id, clientSecret: c.client_secret, autoReconnect: true });
  let stream = createStream();
  const api = new RestClient('https://api.dingtalk.com/v1.0/');
  // Share only the in-flight credential request, never business calls or failures.
  let credential: { token: string; expires: number } | undefined;
  const refresh = pMemoize(async () => {
    const r = await api.request('oauth2/accessToken', 'POST', { appKey: c.client_id, appSecret: c.client_secret });

    if (!r.accessToken) {
      throw new Error('DingTalk access token missing');
    }
    credential = { token: r.accessToken, expires: Date.now() + (Number(r.expireIn) - 60) * 1000 };

    return credential.token;
  }, { cache: false });
  const request = async (path: string, body?: unknown, method = 'POST') => {
    const token = credential && credential.expires > Date.now() ? credential.token : await refresh();

    return new RestClient(api.base, { 'x-acs-dingtalk-access-token': token }).request(path, method, body);
  };
  // Session webhooks are bearer credentials. Do not place them in exported event.value.
  let stopped = false;
  const sessions = new LRUCache<string, { url: string; expires: number }>({ max: 2000, ttlAutopurge: true });

  const bind = (owner: ding.DWClient) => {
    // The SDK dispatches synchronously. Only acknowledge frames after successful delivery.
    const listen = (topic: string, deliver: (event: any, messageId: string) => void) => {
      owner.registerCallbackListener(topic, (frame: any) => {
        if (owner !== stream || stopped || ctx.active?.() === false || !frame?.headers?.messageId) { return; }
        try {
          deliver(JSON.parse(frame.data), frame.headers.messageId);
        } catch {
          // Neither frame contents nor parse errors are safe to log (session credentials).
          logger.error('[DingTalk] 回调处理失败');
        }
      });
    };

    listen(SDK.TOPIC_ROBOT, (e, messageId) => {
      const expires = Number(e.sessionWebhookExpiredTime);
      const ttl = expires - Date.now();

      if (e.msgId && e.sessionWebhook && Number.isSafeInteger(ttl) && ttl > 0) {
        sessions.set(e.msgId, { url: e.sessionWebhook, expires }, { ttl });
      } else if (e.msgId) {
        sessions.delete(e.msgId);
      }
      const { sessionWebhook: _sessionWebhook, ...safe } = e;
      const richText = e.msgtype === 'richText' ? e.content?.richText ?? [] : [];
      const images = e.msgtype === 'picture' ? [e.content] : richText.filter((item: any) => item.downloadCode);

      ctx.emit({
        user: e.senderStaffId ?? e.senderId,
        username: e.senderNick,
        id: e.msgId,
        channel: e.conversationId,
        private: e.conversationType === '1',
        text: e.text?.content ?? richText.map((item: any) => item.text ?? '').join(''),
        media: images.filter((item: any) => item?.downloadCode).map((item: any) => ({ Type: 'image', FileId: item.downloadCode })),
        bot: e.chatbotUserId,
        atMe: Boolean(e.isInAtList),
        raw: safe
      });
      owner.socketCallBackResponse(messageId, { status: 'SUCCESS' });
      ctx.ready(e.chatbotUserId);
    });
    listen(SDK.TOPIC_CARD, (e, messageId) => {
      ctx.emit({
        name: 'interaction.create',
        user: e.userId ?? e.operatorId,
        id: messageId,
        channel: e.openConversationId,
        text: JSON.stringify(e.value ?? {}),
        interaction: e.value,
        raw: e
      });
      owner.socketCallBackResponse(messageId, { status: 'SUCCESS' });
    });
  };

  bind(stream);
  const robot = createRobotApi(request);
  const client: DingTalkClient = { stream, request, robot };
  const actions = sendActions(async (target, format, p) => {
    const inline = format.some(n => n.type === 'ImageURL');
    const content = inline
      ? format
          .map(n => {
            if (n.type === 'ImageURL') { return '\n\n![图片](' + n.value.replaceAll('(', '%28').replaceAll(')', '%29') + ')\n\n'; }

            // An automatic image conversion must not turn plain text into active Markdown.
            return text([n])
              .replace(/[\\!#*_\x60[\]<>~|]/g, '\\$&')
              .replace(/\n/g, '  \n');
          })
          .join('')
          .trim()
      : text(format);
    const markdown = { title: '图片消息', text: content };

    if (!content) {
      throw new Error('Empty message');
    }
    const session = isContextTarget(p, target) ? sessions.peek(p.event?.MessageId) : undefined;

    if (session && session.expires > Date.now()) {
      const url = new URL(session.url);

      if (url.protocol !== 'https:' || !['oapi.dingtalk.com', 'api.dingtalk.com'].includes(url.hostname)) {
        throw new Error('Invalid DingTalk session webhook');
      }
      const r = await new RestClient(`${url.origin}/`).request(
        `${url.pathname}${url.search}`,
        'POST',
        inline ? { msgtype: 'markdown', markdown } : { msgtype: 'text', text: { content } }
      );

      return { value: r }; // The session webhook does not return a message ID.
    }
    const body = {
      robotCode: c.robot_code,
      msgKey: inline ? 'sampleMarkdown' : 'sampleText',
      msgParam: JSON.stringify(inline ? markdown : { content }),
      ...(target.private ? { userIds: [target.id] } : { openConversationId: target.id })
    };
    const r = target.private
      ? await robot.batchSendOTO({ ...body, userIds: [target.id] })
      : await robot.orgGroupSend({ ...body, openConversationId: target.id });

    if (!r.processQueryKey) {
      throw new Error('DingTalk send response missing processQueryKey');
    }

    return { processQueryKey: r.processQueryKey, value: r };
  });

  // A recall requires a send receipt's processQueryKey, not the incoming msgId.
  // Keep it explicit rather than registering an incompatible message.delete.
  actions['reaction.add'] = async (p: any) => {
    const result = await robot.robotReplyEmotion({
      robotCode: c.robot_code,
      openConversationId: p.ChannelId ?? p.event?.ChannelId,
      openMsgId: p.MessageId,
      emotionName: p.EmojiId
    });

    if (result.success !== true) {
      throw new Error('DingTalk reaction rejected');
    }

    return result;
  };
  actions['reaction.remove'] = async (p: any) => {
    const result = await robot.robotRecallEmotion({
      robotCode: c.robot_code,
      openConversationId: p.ChannelId ?? p.event?.ChannelId,
      openMsgId: p.MessageId,
      emotionName: p.EmojiId
    });

    if (result.success !== true) {
      throw new Error('DingTalk reaction removal rejected');
    }

    return result;
  };

  let opening: Promise<void> | undefined;
  let cancel: (() => void) | undefined;
  let replaceStream = false;

  return {
    client,
    actions,
    start: () => {
      if (opening !== undefined) { return opening; }
      if (replaceStream) {
        stream = createStream();
        bind(stream);
        client.stream = stream;
        replaceStream = false;
      }
      if (!stopped && (stream.connected || stream.reconnecting)) { return Promise.resolve(); }
      stopped = false;
      const owner = stream;
      const cancelled = new Promise<void>(resolve => { cancel = resolve; });
      const connect = async () => {
        await owner.connect();
        if (owner === stream && !stopped && owner.connected) {
          ctx.ready(c.robot_code);
        }
      };

      opening = Promise.race([connect(), cancelled]).finally(() => {
        if (owner === stream) {
          opening = undefined;
          cancel = undefined;
        }
      });

      return opening;
    },
    stop: () => {
      if (stopped) { return; }
      stopped = true;
      sessions.clear();
      // dingtalk-stream 2.1.6-beta.1 removes all listeners before terminating
      // a connecting socket. Its connect promise can then remain pending.
      const socket = stream.socket;

      replaceStream = opening !== undefined || stream.reconnecting || socket?.readyState === 0;
      cancel?.();
      cancel = undefined;
      opening = undefined;
      try {
        return stream.disconnect();
      } finally {
        // ws reports an interrupted handshake on the next tick.
        socket?.once?.('error', () => {});
      }
    }
  };
}
