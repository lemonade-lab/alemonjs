import { effectiveCapabilities } from '../media-matrix';
import { useMedia } from './media';
import type { ReplyBlock } from '../../types/console-design';
import { socialCapabilities, type SocialDestination } from './social';

export type PushFormats = Awaited<ReturnType<typeof getPushFormats>>;
export async function getPushFormats(platform: string, botId: string, scope: SocialDestination['scope']) {
  const social = socialCapabilities(platform);
  const channel = ['discord', 'kook', 'heybox'].includes(platform);
  const supported
    = scope === 'direct'
      ? platform === 'qq-bot'
      : scope === 'user'
      ? social.sendUser
      : scope === 'channel'
      ? channel || platform === 'qq-bot'
      : scope === 'group' && social.sendGroup && !channel;
  const Target = { BotId: botId, scope: scope === 'user' ? ('c2c' as const) : scope, targetId: '' };
  const context = { Platform: platform, BotId: botId, Target };
  const caps = platform === 'qq-bot' && supported ? (await useMedia(context)[0].capabilities()).data : effectiveCapabilities(context, Target);
  const rules = caps?.combinations;
  const keyboard = rules?.buttonGroup;
  const native
    = supported && !!keyboard?.placement && keyboard.placement !== 'text' && !keyboard.asText && (platform !== 'qq-bot' || rules?.markdown?.buttonGroup === true);
  const buttons = native ? (keyboard.links === false ? 'command' : 'both') : 'none';
  const mode = (kind: 'image' | 'audio' | 'video' | 'attachment') => {
    if (!supported) { return 'none'; }
    if (rules?.httpsOnly?.includes(kind)) { return 'https'; }
    if (rules?.linkOnly?.includes(kind)) { return 'link'; }
    if (rules?.portable && !rules.portable.native.includes(kind)) { return kind === 'image' && rules.portable.markdownImageUrl ? 'https' : 'link'; }
    if (platform === 'douyin' && ['audio', 'video'].includes(kind)) { return 'link'; }

    return 'native';
  };
  const image = mode('image');
  const types = supported ? ['text', 'link', 'markdown'] : [];

  if (supported) {
    if (
      scope !== 'direct'
      && scope !== 'user'
      && ['qq-bot', 'onebot', 'milky', 'icqq', 'discord', 'kook', 'wechat', 'douyin', 'feishu', 'slack', 'telegram'].includes(platform)
    ) { types.push('mention'); }
    if (image === 'native' || image === 'https') { types.push('image'); }
    if (image === 'native') { types.push('canvas'); }
    if (native) { types.push('buttons'); }
    if (platform === 'discord') { types.push('select', 'embed'); }
    for (const kind of ['audio', 'video', 'attachment'] as const) { if (mode(kind) !== 'link') { types.push(kind); } }
  }

  return {
    platform,
    botId,
    scope,
    supported,
    types,
    image,
    audio: mode('audio'),
    video: mode('video'),
    attachment: mode('attachment'),
    buttons,
    placement: native ? keyboard.placement : 'text',
    maxButtons: keyboard?.maxButtons,
    maxRows: keyboard?.maxRows,
    maxColumns: keyboard?.maxColumns,
    callbackBytes: keyboard?.callbackBytes,
    maxImages: rules?.maxImages,
    maxParts: rules?.maxParts,
    markdown:
      platform === 'qq-bot' && scope !== 'direct' && scope !== 'channel' && keyboard?.placement === 'markdown' && !keyboard.asText ? 'rich' : 'converted',
    inlineButtons: platform === 'qq-bot' && native,
    mixed: platform === 'kook' ? 'separate' : 'adapter'
  } as const;
}

export function checkPushFormats(c: PushFormats, blocks: ReplyBlock[]) {
  const fail = (reason: string) => {
    throw Error(c.platform + ' · ' + reason);
  };
  let rows = 0,
    count = 0,
    images = 0,
    parts = 0;

  for (const b of blocks) {
    if (b.newBubble) {
      rows = count = images = parts = 0;
    }
    if (!c.types.includes(b.type)) { fail('不支持该消息类型 ' + b.type); }
    if (c.maxParts && ++parts > c.maxParts) { fail('单个气泡最多 ' + c.maxParts + ' 个内容块'); }
    if (b.type === 'image' || b.type === 'canvas') {
      if (c.image === 'https' && (b.type !== 'image' || !/^https:\/\//i.test(b.image))) { fail('需要 HTTPS 图片地址'); }
      if (c.platform !== 'telegram' && c.maxImages && ++images > c.maxImages) { fail('单个气泡图片数量超限'); }
    }
    if ((b.type === 'audio' || b.type === 'video' || b.type === 'attachment') && c[b.type] === 'https' && !/^https:\/\//i.test(b.url)) { fail('需要 HTTPS 媒体地址'); }
    if (b.type === 'markdown') {
      for (const p of b.items ?? []) {
        if (p.kind === 'image' && (!c.types.includes('image') || (c.image === 'https' && (!('url' in p) || !/^https:\/\//i.test(p.url))))) { fail('不支持该图文图片来源'); }
        if (p.kind === 'image' && c.maxImages && c.platform !== 'telegram' && ++images > c.maxImages) { fail('单个气泡图片数量超限'); }
        if (p.kind === 'button' && !c.inlineButtons) { fail('不支持图文内指令按钮'); }
        if (p.kind === 'mention' && !c.types.includes('mention')) { fail('不支持提及'); }
      }
    }
    if (b.type === 'buttons') {
      count += b.items.length;
      if (c.maxButtons && count > c.maxButtons) { fail('单个气泡最多 ' + c.maxButtons + ' 个按钮'); }
      const sizes = b.rowSizes ?? [b.items.length];

      rows += sizes.length;
      if (c.maxRows && rows > c.maxRows) { fail('按钮行数超限'); }
      if (c.maxColumns && sizes.some(n => n > c.maxColumns)) { fail('按钮列数超限'); }
      for (const x of b.items) {
        if (x.kind === 'link' && c.buttons !== 'both') { fail('仅支持指令按钮'); }
        if (x.kind === 'command' && c.callbackBytes && Buffer.byteLength(x.value) > c.callbackBytes) { fail('按钮指令超过 ' + c.callbackBytes + ' 字节'); }
      }
    }
  }
}
