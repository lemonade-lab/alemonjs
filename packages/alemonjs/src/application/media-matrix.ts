import type { ActionContext, ActionTarget, DataEnums } from '../types/index.js';
import type { MediaCapabilities, PortableMedia } from '../types/media-resource.js';
import { createPortableFormat } from './format/markdown-render.js';

type Rules = NonNullable<MediaCapabilities['combinations']>;
type Body = 'text' | 'markdown' | PortableMedia;
const media: PortableMedia[] = ['image', 'audio', 'video', 'attachment'];
const nonImages: PortableMedia[] = ['audio', 'video', 'attachment'];
const readable = { select: { asText: true }, embed: { asText: true } };
const native: Rules = { image: { buttonGroup: true }, text: { buttonGroup: true }, buttonGroup: { placement: 'inline' } };
const separate: Rules = { ...native, ...readable, buttonGroup: { placement: 'separate' } };
const labels: Rules = { buttonGroup: { asText: true, placement: 'text' }, select: { asText: true }, embed: { asText: true } };
const https: Rules = { ...native, ...readable, httpsOnly: ['image'] };
const quick = (maxButtons: number): Rules => ({ ...separate, buttonGroup: { placement: 'separate', maxButtons, links: false } });
const portable = (kinds: PortableMedia[], md = false): Rules => ({ ...labels, portable: { native: kinds, markdownImageUrl: md } });
const files = portable(media);
const links = portable([]);

// These are the built-in adapters' Format paths, not guesses about every API
// the underlying services may expose. Unspecified pairings stay unknown.
const matrix: Record<string, Rules> = {
  'qq-bot': {
    text: { buttonGroup: false },
    image: { buttonGroup: false, markdown: false },
    audio: { buttonGroup: false, markdown: false },
    video: { buttonGroup: false, markdown: false },
    attachment: { buttonGroup: false, markdown: false },
    markdown: { buttonGroup: true },
    buttonGroup: { placement: 'markdown', maxRows: 5, maxColumns: 5, textFor: ['audio', 'video', 'attachment'] }
  },
  discord: { ...native, maxImages: 10, linkOnly: nonImages },
  telegram: {
    ...native,
    ...readable,
    linkOnly: nonImages,
    maxImages: 10,
    buttonGroup: { placement: 'inline', maxImages: 1, callbackBytes: 64, permissions: false }
  },
  bubble: { ...native, ...readable, linkOnly: nonImages },
  'google-chat': { ...https, linkOnly: nonImages },
  teams: { ...https, httpsOnly: media },
  slack: separate,
  feishu: separate,
  line: { ...https, linkOnly: nonImages, maxParts: 5, buttonGroup: { placement: 'separate', maxButtons: 4 } },
  instagram: { ...quick(13), httpsOnly: media },
  messenger: quick(13),
  whatsapp: quick(3),
  onebot: labels,
  milky: labels,
  kook: { ...labels, linkOnly: nonImages },
  wechat: { ...labels, linkOnly: nonImages },
  'wechat-clawbot': labels,
  douyin: labels,
  douyinbot: links,
  wecom: links,
  icqq: files,
  matrix: files,
  mattermost: files,
  'wechat-kf': files,
  'wechat-official': portable(['image', 'audio']),
  dingtalk: portable([], true),
  heybox: links,
  irc: links,
  twitch: links,
  zulip: links
};

// Avoid a capability RPC on simple legacy messages. Only check single items
// if this built-in driver has a conversion or validation for them.
export function needsMatrix(items: DataEnums[], platform?: string) {
  if (!platform || !Object.hasOwn(matrix, platform)) { return false; }
  const rules = matrix[platform];

  if (rules.maxParts !== undefined && items.length > rules.maxParts) { return true; }

  return items.some(item => {
    if (item.type === 'Select' || item.type === 'Embed' || item.type === 'ButtonGroup' || item.type === 'BT.group') { return true; }
    const mediaKind
      = item.type === 'Audio'
        ? 'audio'
        : item.type === 'Video'
        ? 'video'
        : item.type === 'Attachment'
        ? 'attachment'
        : ['Image', 'ImageURL', 'ImageFile'].includes(item.type)
        ? 'image'
        : undefined;

    if (!mediaKind) { return false; }

    return rules.linkOnly?.includes(mediaKind) || rules.httpsOnly?.includes(mediaKind) || (rules.portable && !rules.portable.native.includes(mediaKind));
  });
}

const negative = new Map<string, number>();
const ttl = 30 * 60_000;

function scopeKey(context: ActionContext, target?: ActionTarget) {
  const bot = target?.BotId ?? context.BotId;

  if (context.Platform && bot && target?.scope) { return JSON.stringify([context.Platform, bot, target.scope]); }
}

// Only called for a single definitive pre-delivery rejection. Do not retain IDs
// of recipients, file names, button data or message text.
export function learnKeyboardLimit(items: DataEnums[], context: ActionContext, target?: ActionTarget) {
  const scope = scopeKey(context, target);

  if (!scope || !items.some(i => i.type === 'BT.group' || i.type === 'ButtonGroup')) { return; }
  const markdown = items.some(i => i.type === 'Markdown' || i.type === 'MarkdownOriginal');
  const files = items.filter(i => ['Image', 'ImageURL', 'ImageFile', 'Audio', 'Video', 'Attachment'].includes(i.type));

  if (files.length > 1 || (markdown && files.length)) { return; }
  const type = files[0]?.type;

  if (!markdown && !type && !items.some(i => ['Text', 'Link', 'Mention'].includes(i.type))) { return; }
  const body: Body = markdown
    ? 'markdown'
    : !type
    ? 'text'
    : type === 'Audio'
    ? 'audio'
    : type === 'Video'
    ? 'video'
    : type === 'Attachment'
    ? 'attachment'
    : 'image';
  const key = scope + body;

  negative.delete(key);
  if (negative.size >= 1024) { negative.delete(negative.keys().next().value); }
  negative.set(key, Date.now() + ttl);

  return body;
}

export function effectiveCapabilities(context: ActionContext, target?: ActionTarget, reported?: MediaCapabilities): MediaCapabilities | undefined {
  const platform = context.Platform;
  let defaults = platform && Object.hasOwn(matrix, platform) ? matrix[platform] : undefined;

  // Old QQ adapters without a combination contract and guild channels retain
  // their own routing. The markdownToText switch must take precedence.
  if (platform === 'qq-bot' && (!reported?.combinations || !target || !['group', 'c2c'].includes(target.scope) || reported.combinations.buttonGroup?.asText)) { defaults = undefined; }
  const scope = scopeKey(context, target);
  const rules: Rules = structuredClone({ ...defaults, ...reported?.combinations });

  if (defaults?.buttonGroup) { rules.buttonGroup = { ...defaults.buttonGroup, ...reported?.combinations?.buttonGroup }; }
  if (platform === 'qq-bot' && defaults) {
    // Keep conservative defaults for older adapters, but honor explicit native keyboard support.
    for (const body of ['text', ...media] as Body[]) {
      const native = (body === 'text' || body === 'image') && reported?.combinations?.[body]?.buttonGroup === true;

      rules[body] = { ...rules[body], ...defaults[body], ...(native && { buttonGroup: true }) };
    }
  }
  if (scope) {
    for (const body of ['text', 'markdown', ...media] as Body[]) {
      const until = negative.get(scope + body);

      if (until === undefined) { continue; }
      if (until <= Date.now()) { negative.delete(scope + body); } else { rules[body] = { ...rules[body], buttonGroup: false }; }
    }
  }
  if (!Object.keys(rules).length) { return reported; }
  const fallback = rules.portable ? createPortableFormat(rules.portable.native, rules.portable.markdownImageUrl).capabilities.usages : {};

  return { ...reported, usages: { ...fallback, ...reported?.usages }, combinations: rules };
}
