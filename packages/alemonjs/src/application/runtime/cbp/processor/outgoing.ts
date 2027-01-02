import { runtimeExecution, scopedSet } from '../../../../common/runtime-scope.js';
import { ResultCode } from '../../../../common/variable.js';
import type { Result } from '../../../../common/result.js';
import type { Actions } from '../../../../types/index.js';
import { currentAppContext, withAppContext } from '../../app-context.js';
import { getCurrentEvent } from '../../hook-event-context.js';
import { observedSender } from '../../console/connections.js';
import { socialConversation, type SocialDestination } from '../../../hooks/social.js';

export type SentMessage = {
  platform: string;
  botId: string;
  destination: SocialDestination;
  requestId: string;
  messageId?: string;
  receiptIds: string[];
  app?: string;
  at: number;
  text: string;
  media: { Type: string; Url?: string }[];
};

type Observer = (message: SentMessage) => void | Promise<void>;
const observers = scopedSet<{ name?: string; receive: Observer }>();

/** Only confirmed outgoing messages. Dispose the subscription on plugin unload. */
export function observeSentMessages(receive: Observer) {
  const entry = { name: currentAppContext()?.name, receive };

  observers.add(entry);

  return () => {
    observers.delete(entry);
  };
}

function destinationFor(action: string, p: any, platform: string, botId: string): SocialDestination | undefined {
  const event = p.event;
  const original = event && socialConversation(event);
  const target = p.target;
  const rawId = String(target?.targetId ?? p.UserId ?? p.ChannelId ?? '');
  const legacy = !target && platform === 'qq-bot' && /^(GROUP|C2C|GUILD|DIRECT):(.+)$/.exec(rawId);
  const id = legacy ? legacy[2] : rawId;

  if (
    original
    && String(event.BotId) === botId
    && event.Platform === platform
    && action === 'message.send'
    && (!target || (original.id === id && (original.scope === 'user' ? 'c2c' : original.scope) === target.scope))
  ) { return original; }
  if (!id || (platform === 'qq-bot' && !legacy && !target)) { return; }
  // Explicit proactive destinations must never inherit an unrelated incoming conversation.
  if (!target && action === 'message.send' && event && !original) { return; }
  const scope
    = target?.scope
    ?? (legacy
      ? ({ GROUP: 'group', C2C: 'c2c', GUILD: 'channel', DIRECT: 'direct' } as const)[legacy[1]]
      : p.UserId
      ? 'c2c'
      : ['discord', 'kook', 'heybox'].includes(platform)
      ? 'channel'
      : 'group');

  if (scope === 'c2c') { return { scope: 'user', id }; }
  if (scope === 'direct') { return { scope: 'direct', id }; }
  if (scope === 'channel') {
    const guildId = p.GuildId ?? (original?.id === id ? original.guildId : undefined);

    return { scope, id, ...(guildId && { guildId: String(guildId) }) };
  }
  if (scope === 'group') {
    if (platform === 'zulip' && !p.params?.topic) { return; }

    return { scope, id, ...(p.params?.topic && { topic: String(p.params.topic) }) };
  }
}

function preview(params: any, file: boolean) {
  let text = '';
  const media: SentMessage['media'] = [];

  // Never expose event payloads, credentials, binary resources or local paths to subscribers.
  function append(parts: any[], depth = 0) {
    if (depth > 5) { return; }
    for (const part of parts.slice(0, 256)) {
      if (text.length >= 16000) { break; }
      const value = typeof part?.value === 'string' ? part.value : '';

      switch (part?.type) {
        case 'Text':
        case 'MarkdownOriginal':
        case 'Link':
        case 'MD.text':
        case 'MD.content':
        case 'MD.title':
        case 'MD.subtitle':
        case 'MD.code':
        case 'MD.bold':
        case 'MD.italic':
        case 'MD.italicStar':
        case 'MD.strikethrough':
        case 'MD.listItem':
          text += value;
          break;
        case 'MD.link':
          text += value || String(part.value?.text || '[链接]');
          break;
        case 'MD.list':
        case 'MD.blockquote':
          if (Array.isArray(part.value)) { append(part.value, depth + 1); } else { text += value; }
          break;
        case 'MD.divider':
          text += '\n——\n';
          break;
        case 'Markdown':
          if (Array.isArray(part.value)) { append(part.value, depth + 1); } else { text += value || '[Markdown]'; }
          break;
        case 'MD.newline':
          text += '\n';
          break;
        case 'Mention':
        case 'MD.mention':
          text += '@' + (value || '成员') + ' ';
          break;
        case 'Image':
        case 'ImageFile':
        case 'ImageURL':
        case 'MD.image':
          media.push({ Type: 'image', ...(part.type === 'ImageURL' && /^https:\/\//i.test(value) && value.length <= 2048 ? { Url: value } : {}) });
          break;
        case 'Audio':
          media.push({ Type: 'audio' });
          break;
        case 'Video':
          media.push({ Type: 'video' });
          break;
        case 'Attachment':
          media.push({ Type: 'file' });
          break;
        case 'MD.button':
        case 'Button':
        case 'ButtonGroup':
        case 'ButtonRow':
        case 'BT.group':
        case 'BT.row':
          text += '[按钮]';
          break;
        default:
          text += '[消息卡片]';
      }
    }
  }
  if (file) { media.push({ Type: 'file' }); } else if (Array.isArray(params?.format)) { append(params.format); } else {
    const content = params?.content;

    text = String(content?.text || content?.markdown?.content || '');
    if (content?.media) { media.push({ Type: 'file' }); }
    if (content?.keyboard) { text += '[按钮]'; }
  }

  return { text: text.slice(0, 16000) || (media.length ? '' : '[消息卡片]'), media: media.slice(0, 9) };
}

function receiptId(data: any) {
  const value
    = data?.message_id
    ?? data?.MessageId
    ?? data?.messageId
    ?? data?.id
    ?? data?.data?.message_id
    ?? data?.data?.messageId
    ?? data?.data?.MessageId
    ?? data?.data?.id;

  if (typeof value === 'number' && !Number.isSafeInteger(value)) { return; }
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'bigint') { return String(value) || undefined; }
}

export function captureOutgoing(data: Actions, requestId: string) {
  if (!observers.size || !/^(message\.send(\.(target|user|channel))?|file\.send\.(user|channel))$/.test(data.action)) { return; }
  const p = data.payload as any;
  const event = p.event ?? getCurrentEvent();
  const bot = p.target?.BotId || p.BotId || event?.BotId;
  const platform = event?.BotId && bot && String(event.BotId) !== String(bot) ? undefined : event?.Platform;
  const sender = observedSender(platform, bot);

  if (!sender) { return; }
  const destination = destinationFor(data.action, p, sender.platform, sender.botId);

  if (!destination) { return; }
  const message = {
    ...sender,
    destination,
    requestId,
    app: currentAppContext()?.name ?? runtimeExecution.getStore()?.appName,
    ...preview(p.params, data.action.startsWith('file.'))
  };
  const listeners = [...observers];

  return (results: Result[]) => {
    const successes = results.filter(r => r.code === ResultCode.Ok && r.data !== false);

    if (!successes.length) { return; }
    const at = Date.now();
    const receiptIds = [...new Set(successes.map(r => receiptId(r.data)).filter((id): id is string => !!id))];
    const messageId = receiptIds[0];

    for (const listener of listeners) {
      if (!observers.has(listener)) { continue; }
      try {
        const copy = { ...message, at, messageId, receiptIds: [...receiptIds], destination: { ...destination }, media: message.media.map(m => ({ ...m })) };

        Promise.resolve(withAppContext(listener.name, () => listener.receive(copy))).catch(() => console.warn('[alemonjs] 发送记录订阅处理失败'));
      } catch {
        console.warn('[alemonjs] 发送记录订阅处理失败');
      }
    }
  };
}
