import { KeyboardRejected, nativeKeyboard, submitKeyboard } from './keyboard-capabilities.js';
import { materialReason } from './materials.js';
import { qqFailure, responseStatus } from './sdk/instance.js';
import { promptsFor } from './sdk/suggestions';
import type { MessageDelivery } from 'alemonjs';
import { readFileSync } from 'fs';
import { QQBotAPI } from './sdk/api';
import { FileType } from './sdk/typing';
import { DataButtonRow, DataButtonGroup, ClientAPIMessageResult, createResult, DataMention, ResultCode, logger, type DataEnums } from 'alemonjs';
import axios from 'axios';
import { prepareC2C, c2cMention, dataEnumToText, createMarkdownText, formatQQContent, type QQMarkdownContext } from './format';
import { getQQBotConfig } from './config';
import type { DataArkBigCard, DataArkCard, DataArkList } from './types';

type Client = typeof QQBotAPI.prototype;

// ==================== 数据构造器 ====================

/** QQ Bot 平台按钮限制：最多 5 行，每行最多 5 个按钮 */
export const MAX_BUTTON_ROWS = 5;
export const MAX_BUTTONS_PER_ROW = 5;

/**
 * QQ-Bot 按钮样式（render_data.style）：
 * 0 灰色线框 / 1 蓝色线框 / 3 红框 / 4 蓝底白字
 */
const BUTTON_STYLE_MAP: Record<string, number> = {
  gray: 0,
  blue: 1,
  red: 3,
  'blue-fill': 4
};

/** 解析按钮样式：支持样式名与数字（含数字字符串），默认灰框 0 */
const resolveButtonStyle = (style?: string | number): number => {
  if (typeof style === 'number') {
    return style;
  }
  if (typeof style === 'string') {
    if (BUTTON_STYLE_MAP[style] !== undefined) {
      return BUTTON_STYLE_MAP[style];
    }
    // 兼容数字字符串透传
    if (style.trim() !== '' && !Number.isNaN(Number(style))) {
      return Number(style);
    }
  }

  return 0;
};

const createButtonsData = (rows: DataButtonRow[], startId = 0) => {
  let id = startId;

  // 裁剪行数，每行裁剪按钮数
  const clippedRows = rows.slice(0, MAX_BUTTON_ROWS);

  return {
    rows: clippedRows.map(row => ({
      buttons: row.value.slice(0, MAX_BUTTONS_PER_ROW).map(button => {
        const value = button.value;
        const options = button.options;

        id++;
        const typing = options?.type ?? 'command';
        const typeMap = { command: 2, link: 0, call: 1 };

        // 透传的原始数据
        const rowData = options?.rawData ?? {};

        // 点击确认弹窗：优先 options.modal，兼容 data 对象写法 { click, confirm, cancel }
        const data = options?.data as string | { click: string; confirm: string; cancel: string } | undefined;
        const modal
          = options?.modal
          ?? (typeof data === 'object' && data
            ? {
                content: data.click,
                confirmText: data.confirm,
                cancelText: data.cancel
              }
            : undefined);

        const action: Record<string, any> = {
          type: typeMap[typing],
          permission: {
            type: typeof options.permission?.type === 'undefined' ? 2 : options?.permission?.type,
            specify_user_ids: options?.permission?.userIds,
            specify_role_ids: options?.permission?.roleIds
          },
          unsupport_tips: options?.toolTip ?? '',
          // 弹窗时 data 置空，确认后按弹窗配置继续
          data: typeof data === 'string' ? data : '',
          at_bot_show_channel_list: options?.atBotShowChannelList ?? false,
          enter: options?.autoEnter ?? false,
          reply: options?.reply ?? false,
          anchor: options?.anchor ?? 0,
          click_limit: options?.clickLimit
        };

        // 按钮点击后弹出确认框（action.modal）
        if (modal) {
          action.modal = {
            content: modal.content ?? '是否确认操作?',
            confirm_text: modal.confirmText ?? '是',
            cancel_text: modal.cancelText ?? '否'
          };
        }

        return {
          id: String(id),
          render_data: {
            label: value,
            visited_label: value,
            style: resolveButtonStyle(options?.style)
          },
          action,
          ...rowData
        };
      })
    })),
    nextId: id
  };
};

const createArkCardData = (value: DataArkCard['value']) => ({
  template_id: 24,
  kv: [
    { key: '#DESC#', value: value.decs },
    { key: '#PROMPT#', value: value.prompt },
    { key: '#TITLE#', value: value.title },
    { key: '#METADESC#', value: value.metadecs },
    { key: '#IMG#', value: value.cover },
    { key: '#LINK#', value: value.link },
    { key: '#SUBTITLE#', value: value.subtitle }
  ]
});

const createArkBigCardData = (value: DataArkBigCard['value']) => ({
  template_id: 37,
  kv: [
    { key: '#PROMPT#', value: value.prompt },
    { key: '#METATITLE#', value: value.title },
    { key: '#METASUBTITLE#', value: value.subtitle },
    { key: '#METACOVER#', value: value.cover },
    { key: '#METAURL#', value: value.link }
  ]
});

const createArkListData = (value: DataArkList['value']) => {
  const [tip, data] = value;

  return {
    template_id: 23,
    kv: [
      { key: '#DESC#', value: tip.value.desc },
      { key: '#PROMPT#', value: tip.value.prompt },
      {
        key: '#LIST#',
        obj: data.value.map(item => {
          const v = item.value;

          if (typeof v === 'string') {
            return { obj_kv: [{ key: 'desc', value: v }] };
          }

          return {
            obj_kv: [
              { key: 'desc', value: v.title },
              { key: 'link', value: v.link }
            ]
          };
        })
      }
    ]
  };
};

// ==================== 公共提取器 ====================

type MentionMode = 'group' | 'group-media' | 'c2c' | 'guild-direct' | 'guild-public';

const formatMention = (item: DataMention, mode: MentionMode): string => {
  if (mode === 'guild-direct') {
    return '';
  }

  const value = item.value;
  const isEmptyMention = value === 'everyone' || value === 'all' || value === '' || typeof value !== 'string';

  if (mode === 'guild-public') {
    if (isEmptyMention) {
      return '<qqbot-at-everyone />';
    }
    if (item.options?.belong === 'user') {
      return `<qqbot-at-user id="${value}" />`;
    }
    if (item.options?.belong === 'channel') {
      return `<#${value}>`;
    }

    return '';
  }

  if (mode === 'c2c') {
    return item.options?.belong === 'user' ? c2cMention(value) : '';
  }

  // 群聊支持 @全体成员；C2C 不生成群专用标签。
  if (isEmptyMention) {
    return mode === 'group' ? '<qqbot-at-everyone />' : '';
  }
  if (item.options?.belong === 'user') {
    return `<qqbot-at-user id="${value}" />`;
  }

  return '';
};

/** 从消息数据中提取文本内容 */
const extractContent = (val: DataEnums[], mode: MentionMode): string => {
  const { hideUnsupported } = getQQBotConfig();

  return val
    .map(item => {
      if (item.type === 'Link') { return `[${item.value}](${item.options?.link})`; }
      if (item.type === 'Mention') { return formatMention(item, mode); }
      if (item.type === 'Text') { return item.value; }
      if (item.type === 'Embed' || item.type === 'Select') { return dataEnumToText(item, hideUnsupported); }

      return '';
    })
    .join('');
};

/**
 * notice 事件中平台支持以 event_id 被动回复的 tag
 * （群聊：GROUP_ADD_ROBOT / GROUP_BOT_RECV_SCOPE_CHANGE；单聊：C2C_MSG_RECEIVE / FRIEND_ADD）
 */
const NOTICE_EVENT_REPLY_TAGS = new Set(['GROUP_ADD_ROBOT', 'GROUP_BOT_RECV_SCOPE_CHANGE', 'GROUP_MSG_RECEIVE', 'C2C_MSG_RECEIVE', 'FRIEND_ADD']);

/** 构建 baseParams（event_id 或 msg_id） */
const buildBaseParams = (tag: string | undefined, messageId: string | undefined, interactionTag: string): Record<string, any> => {
  if ((tag && NOTICE_EVENT_REPLY_TAGS.has(tag)) || tag === interactionTag) {
    return { event_id: messageId };
  }

  return { msg_id: messageId };
};

/** 构建 Markdown 和按钮参数 */
const buildMdAndButtonsParams = (val: DataEnums[], context: QQMarkdownContext = 'group'): Record<string, any> | null => {
  const items = (val as any[]).filter(
    item => item.type === 'Markdown' || item.type === 'MarkdownOriginal' || item.type === 'BT.group' || item.type === 'ButtonGroup' || item.type === 'ButtonTemplate'
  );

  if (items.length === 0) {
    return null;
  }

  const params: Record<string, any> = {};

  // 小按钮 / 键盘级配置（BT.group.options）
  let keyboardExtra: DataButtonGroup['options'] | undefined;

  for (const item of items) {
    if (item.type === 'ButtonTemplate') {
      if (item?.value) {
        params['keyboard'] = { id: item.value };
      }
    } else if ((item.type === 'BT.group' || item.type === 'ButtonGroup') && typeof item?.value !== 'string') {
      // 键盘级全局配置：小按钮样式 / 原始字段透传
      // （item 类型为 DataEnums 联合，此处按 DataButtonGroup 读取 options）
      const groupOptions = (item as DataButtonGroup)?.options ?? {};

      if (groupOptions.smallButton || groupOptions.rawData) {
        keyboardExtra = {
          smallButton: keyboardExtra?.smallButton || groupOptions.smallButton,
          rawData: groupOptions.rawData
        };
      }
      // 追加模式：合并多个 BT.group 的行，并裁剪到 5×5
      if (params['keyboard']?.content?.rows) {
        const existingRows = params['keyboard'].content.rows;
        const currentId = params['keyboard'].content.nextId ?? existingRows.length;
        const remaining = MAX_BUTTON_ROWS - existingRows.length;

        if (remaining > 0) {
          const { rows: newRows, nextId } = createButtonsData(item.value.slice(0, remaining), currentId);

          existingRows.push(...newRows);
          params['keyboard'].content.nextId = nextId;
        }
      } else {
        const result = createButtonsData(item.value);

        params['keyboard'] = { content: result };
      }
    } else if (item.type === 'Markdown' && typeof item?.value !== 'string') {
      const content = createMarkdownText(item.value, context);

      if (content) {
        // 应该是追加模式，所以如果已经存在 markdown 内容，则追加到 content 后面
        if (params['markdown']?.content) {
          params['markdown'].content += content;
        } else {
          params['markdown'] = { content };
        }
      }
    } else if (item.type === 'MarkdownOriginal' && typeof item?.value === 'string') {
      if (params['markdown']?.content) {
        params['markdown'].content += '\n' + item.value;
      } else {
        params['markdown'] = { content: item.value };
      }
    }
  }

  // 小按钮样式 / 键盘级原始字段透传（keyboard.content.style）
  if (keyboardExtra && params['keyboard']?.content) {
    if (keyboardExtra.smallButton) {
      params['keyboard'].content.style = { font_size: 'small' };
    }
    if (keyboardExtra.rawData) {
      Object.assign(params['keyboard'].content, keyboardExtra.rawData);
    }
  }

  if (context === 'c2c' && !params.markdown?.content?.trim()) {
    delete params.markdown;
    if (!params.keyboard) {
      return null;
    }
  }

  // 清理内部辅助字段，避免发送到 API
  if (params['keyboard']?.content?.nextId !== undefined) {
    delete params['keyboard'].content.nextId;
  }

  return params;
};

/** 构建 Ark 参数 */
const buildArkParams = (val: DataEnums[]): Record<string, any> | null => {
  const items = (val as any[]).filter(item => item.type === 'Ark.BigCard' || item.type === 'Ark.Card' || item.type === 'Ark.list');

  if (items.length === 0) {
    return null;
  }

  const params: Record<string, any> = {};

  for (const item of items) {
    if (item.type === 'Ark.Card' && typeof item?.value !== 'string') {
      params['ark'] = createArkCardData(item.value);
    } else if (item.type === 'Ark.BigCard' && typeof item?.value !== 'string') {
      params['ark'] = createArkBigCardData(item.value);
    } else if (item.type === 'Ark.list' && typeof item?.value !== 'string') {
      params['ark'] = createArkListData(item.value);
    }
  }

  return params;
};

/**
 * 富媒体类型 → QQ file_type 映射
 * 1 图片 / 2 视频 / 3 语音 / 4 文件
 */
const MEDIA_FILE_TYPE: Record<string, FileType> = {
  Image: 1,
  ImageFile: 1,
  ImageURL: 1,
  Video: 2,
  Audio: 3,
  Attachment: 4
};

/** 过滤富媒体数据（图片/视频/音频/文件） */
const filterMedia = (val: DataEnums[]) => {
  return val.filter(item => MEDIA_FILE_TYPE[item.type] !== undefined);
};

/** 过滤图片数据（仅图片，频道路径使用） */
const filterImages = (val: DataEnums[]) => {
  return val.filter(item => item.type === 'Image' || item.type === 'ImageFile' || item.type === 'ImageURL');
};

// ==================== Open API 发送（群组/私聊） ====================

/** 将媒体数据解析为 base64（支持 URL / file:// / base64:// / buffer:// / Buffer / 裸 base64） */
const resolveFileData = async (item: any): Promise<string | undefined> => {
  if (item.type === 'ImageURL') {
    return await axios.get(item.value, { responseType: 'arraybuffer' }).then(res => Buffer.from(res.data, 'binary').toString('base64'));
  }
  if (item.type === 'ImageFile') {
    return readFileSync(item.value, 'base64');
  }

  const value = item.value;

  if (typeof value === 'string') {
    if (value.startsWith('https://') || value.startsWith('http://')) {
      // URL 资源：拉取后转 base64
      return await axios.get(value, { responseType: 'arraybuffer' }).then(res => Buffer.from(res.data, 'binary').toString('base64'));
    }
    if (value.startsWith('buffer://')) {
      return value.replace('buffer://', '');
    }
    if (value.startsWith('file://')) {
      return readFileSync(value.replace('file://', ''), 'base64');
    }
    if (value.startsWith('base64://')) {
      return value.replace('base64://', '');
    }

    return value; // 兜底：裸 base64
  }
  if (Buffer.isBuffer(value)) {
    return value.toString('base64');
  }

  return undefined;
};

/**
 * 通过富媒体上传获取 file_info（图片/视频/音频/文件）
 * 按 MEDIA_FILE_TYPE 自动选择 file_type，超出 10MB 的文件自动走分片上传
 */
const resolveMediaUrl = async (media: DataEnums[], uploadMedia: (data: { file_type: FileType; file_data: string }) => Promise<any>): Promise<string> => {
  for (const item of media) {
    if (item.type === 'Image' && item.media?.kind === 'media-resource') {
      return item.media.reference;
    }
    const fileData = await resolveFileData(item);

    if (fileData) {
      const fileInfo = await uploadMedia({ file_type: MEDIA_FILE_TYPE[item.type] ?? 1, file_data: fileData }).then(res => res?.file_info);

      if (fileInfo) {
        return fileInfo;
      }
    }
  }

  return undefined;
};

/** 移除富媒体占位符（dataEnumToText 降级产生的 [视频]/[音频]/[附件]） */
const stripMediaPlaceholders = (text: string): string => text
    .replace(/\[附件[^\]]*\]/g, '')
    .replace(/\[音频\]/g, '')
    .replace(/\[视频\]/g, '')
    .trim();

/** Open API 通用发送逻辑（群组 / C2C） */
const sendOpenApiMessage = async (
  client: Client,
  content: string,
  val: DataEnums[],
  baseParams: Record<string, any>,
  uploadMedia: (data: { file_type: FileType; file_data: string }) => Promise<any>,
  sendMessage: (data: any) => Promise<any>,
  label: string,
  context: 'group' | 'c2c',
  options?: MessageDelivery & { forceVerifyImageResource?: boolean }
): Promise<ClientAPIMessageResult[]> => {
  if ((options?.wakeup && (options.replyId || options.eventId)) || (options?.replyId && options?.eventId)) {
    return [createResult(ResultCode.FailParams, 'wakeup, replyId and eventId are mutually exclusive', null)];
  }
  if (options?.wakeup || options?.replyId || options?.eventId) {
    baseParams = {};
    if (options.wakeup) {
      baseParams.is_wakeup = true;
    } else if (options.eventId) {
      baseParams.event_id = options.eventId;
    } else {
      baseParams.msg_id = options.replyId;
    }
  }
  if (options?.sequence !== undefined) {
    baseParams.msg_seq = options.sequence;
  }
  if (options?.referenceId) {
    baseParams.message_reference = { message_id: options.referenceId };
  }
  const config = getQQBotConfig();
  const mdToText = config.markdownToText === true;

  // 富媒体：图片 / 视频 / 音频 / 文件（群聊、单聊支持）
  const media = filterMedia(val);
  const rows = val.flatMap(item => (item.type === 'BT.group' || item.type === 'ButtonGroup' ? item.value : []));
  const oversized = !mdToText && (rows.length > MAX_BUTTON_ROWS || rows.some(row => row.value.length > MAX_BUTTONS_PER_ROW));

  if (media.length > 1 || oversized) {
    const rejected = {
      ...createResult(ResultCode.FailParams, oversized ? '按钮组最多 5 行，每行最多 5 个按钮' : 'QQ 每条富媒体消息只能包含一个附件，请分开发送', null),
      media: { stage: 'prepare', reason: 'MESSAGE_COMBINATION_UNSUPPORTED', resources: [] }
    };

    return [rejected];
  }

  if (options?.suggestions !== undefined) {
    if (context !== 'c2c' || media.length) {
      throw new Error('Suggestions require C2C text or Markdown');
    }
    Object.assign(baseParams, promptsFor(options.suggestions));
  }
  if (media.length > 0) {
    const fileInfo = await resolveMediaUrl(media, uploadMedia);

    if (!fileInfo) {
      return [createResult(ResultCode.Fail, '媒体上传失败', null)];
    }
    // 富媒体不能携带 Markdown 正文，但可以附加独立的原生键盘。
    const isKeyboard = (item: { type: string }) => item.type === 'BT.group' || item.type === 'ButtonGroup' || item.type === 'ButtonTemplate';
    const keyboard = mdToText ? undefined : buildMdAndButtonsParams(val.filter(isKeyboard), context)?.keyboard;
    const textItems = keyboard ? val.filter(item => !isKeyboard(item)) : val;
    const mediaContent = stripMediaPlaceholders(
      formatQQContent(textItems, item => extractContent([item], context === 'group' ? 'group-media' : context), true, config.hideUnsupported)
    );
    const kind = media[0].type;
    const body = kind === 'Audio' ? 'audio' : kind === 'Video' ? 'video' : kind === 'Attachment' ? 'attachment' : 'image';
    const res = await submitKeyboard(
      client,
      context,
      body,
      {
        ...(mediaContent ? { content: mediaContent } : {}),
        ...(keyboard ? { keyboard } : {}),
        media: { file_info: fileInfo },
        msg_type: 7,
        ...baseParams
      },
      sendMessage
    );

    return [
      createResult(ResultCode.Ok, label, {
        id: res.id,
        ...(res.timestamp !== undefined && { timestamp: res.timestamp }),
        ...(res.ext_info?.ref_idx !== undefined && { referenceId: res.ext_info.ref_idx })
      })
    ];
  }

  // hideUnsupported 模式：检查转换后内容是否为空
  if (config.hideUnsupported === true && !content && !buildMdAndButtonsParams(val, context) && !buildArkParams(val)) {
    logger.info('[qq-bot] hideUnsupported: 消息内容转换后为空，跳过发送');

    return [];
  }

  // markdownToText 模式：跳过原生 MD，全部降级为纯文本
  if (mdToText) {
    const textContent = formatQQContent(val, item => extractContent([item], context), true, config.hideUnsupported);

    if (textContent) {
      const res = await sendMessage({ content: textContent, msg_type: 0, ...baseParams });

      return [
        createResult(ResultCode.Ok, label, {
          id: res.id,
          ...(res.timestamp !== undefined && { timestamp: res.timestamp }),
          ...(res.ext_info?.ref_idx !== undefined && { referenceId: res.ext_info.ref_idx })
        })
      ];
    }

    return [];
  }

  // Markdown & 按钮
  const mdParams = buildMdAndButtonsParams(val, context);

  if (mdParams) {
    if (mdParams.keyboard && !mdParams.markdown && content && !nativeKeyboard(client, context, 'text')) {
      mdParams.markdown = { content };
    }
    // 规则 2：Text 合并进 Markdown — 将 content 合入 markdown.content 使其在消息体中可见
    if (mdParams.markdown?.content) {
      mdParams.markdown.content = formatQQContent(val, item => extractContent([item], context), false, undefined, context);
    }
    if (mdParams.markdown?.content?.includes('![') || mdParams.markdown?.content?.includes('qqbot-media://')) {
      mdParams.markdown.force_verify_image_resource = true;
    } else if (mdParams.markdown && options?.forceVerifyImageResource !== undefined) {
      mdParams.markdown.force_verify_image_resource = options.forceVerifyImageResource;
    }
    const res = await submitKeyboard(
      client,
      context,
      'text',
      mdParams.keyboard && !mdParams.markdown && content
        ? { msg_type: 0, content, keyboard: mdParams.keyboard, ...baseParams }
        : { msg_type: 2, ...mdParams, ...baseParams },
      sendMessage
    );

    return [
      createResult(ResultCode.Ok, label, {
        id: res.id,
        ...(res.timestamp !== undefined && { timestamp: res.timestamp }),
        ...(res.ext_info?.ref_idx !== undefined && { referenceId: res.ext_info.ref_idx })
      })
    ];
  }

  // Ark
  const arkParams = buildArkParams(val);

  if (arkParams) {
    const res = await sendMessage({ content, msg_type: 3, ...arkParams, ...baseParams });

    return [
      createResult(ResultCode.Ok, label, {
        id: res.id,
        ...(res.timestamp !== undefined && { timestamp: res.timestamp }),
        ...(res.ext_info?.ref_idx !== undefined && { referenceId: res.ext_info.ref_idx })
      })
    ];
  }

  // 纯文本
  if (content) {
    const res = await sendMessage({ content, msg_type: 0, ...baseParams });

    return [
      createResult(ResultCode.Ok, label, {
        id: res.id,
        ...(res.timestamp !== undefined && { timestamp: res.timestamp }),
        ...(res.ext_info?.ref_idx !== undefined && { referenceId: res.ext_info.ref_idx })
      })
    ];
  }

  return [];
};

// ==================== Guild API 发送（频道公聊/私聊） ====================

/** 将图片数据解析为 Buffer */
const resolveImageBuffer = async (images: DataEnums[]): Promise<Buffer | null> => {
  for (const item of images) {
    if (item.type === 'ImageURL') {
      return await axios.get(item.value, { responseType: 'arraybuffer' }).then(res => res?.data);
    }

    if (item.type === 'ImageFile') {
      return readFileSync(item.value);
    }

    if (typeof item.value === 'string') {
      if (item.value.startsWith('https://') || item.value.startsWith('http://')) {
        return await axios.get(item.value, { responseType: 'arraybuffer' }).then(res => res?.data);
      }

      if (item.value.startsWith('base64://')) {
        return Buffer.from(item.value.replace('base64://', ''), 'base64');
      }

      if (item.value.startsWith('file://')) {
        return readFileSync(item.value.replace('file://', ''));
      }

      return Buffer.from(item.value, 'base64');
    }

    if (Buffer.isBuffer(item.value)) {
      return item.value;
    }
  }

  return null;
};

/** Guild API 通用发送逻辑（频道公聊 / 频道私聊） */
const sendGuildMessage = async (
  content: string,
  val: DataEnums[],
  baseParams: Record<string, any>,
  sendMessage: (data: any, buffer?: Buffer) => Promise<any>,
  label: string,
  mode: MentionMode
): Promise<ClientAPIMessageResult[]> => {
  const config = getQQBotConfig();
  const mdToText = config.markdownToText === true;

  // 图片
  const images = filterImages(val);

  if (images.length > 0) {
    const imageBuffer = await resolveImageBuffer(images);
    // 图片消息无法携带原生 markdown，始终将 MD/Buttons 降级为文本合入 content
    const imgContent = formatQQContent(val, item => extractContent([item], mode), true, config.hideUnsupported);
    const res = await sendMessage({ content: imgContent, ...baseParams }, imageBuffer);

    return [createResult(ResultCode.Ok, label, { id: res?.id })];
  }

  // hideUnsupported 模式：检查转换后内容是否为空
  if (config.hideUnsupported && !content && !buildMdAndButtonsParams(val, 'guild') && !buildArkParams(val)) {
    logger.info('[qq-bot] hideUnsupported: 消息内容转换后为空，跳过发送');

    return [];
  }

  // markdownToText 模式：跳过原生 MD，全部降级为纯文本
  if (mdToText) {
    const textContent = formatQQContent(val, item => extractContent([item], mode), true, config.hideUnsupported);

    if (textContent) {
      const res = await sendMessage({ content: textContent, ...baseParams });

      return [createResult(ResultCode.Ok, label, { id: res?.id })];
    }

    return [];
  }

  // Markdown & 按钮
  const mdParams = buildMdAndButtonsParams(val, 'guild');

  if (mdParams) {
    // 规则 2：Text 合并进 Markdown — 将 content 合入 markdown.content 使其在消息体中可见
    if (mdParams.markdown?.content) {
      mdParams.markdown.content = formatQQContent(val, item => extractContent([item], mode), false, undefined, 'guild');
    }
    const res = await sendMessage({ content: '', ...mdParams, ...baseParams });

    return [
      createResult(ResultCode.Ok, label, {
        id: res.id,
        ...(res.timestamp !== undefined && { timestamp: res.timestamp }),
        ...(res.ext_info?.ref_idx !== undefined && { referenceId: res.ext_info.ref_idx })
      })
    ];
  }

  // Ark
  const arkParams = buildArkParams(val);

  if (arkParams) {
    const res = await sendMessage({ content, ...arkParams, ...baseParams });

    return [
      createResult(ResultCode.Ok, label, {
        id: res.id,
        ...(res.timestamp !== undefined && { timestamp: res.timestamp }),
        ...(res.ext_info?.ref_idx !== undefined && { referenceId: res.ext_info.ref_idx })
      })
    ];
  }

  // 纯文本
  if (content) {
    const res = await sendMessage({ content, ...baseParams });

    return [createResult(ResultCode.Ok, label, { id: res?.id })];
  }

  return [];
};

// ==================== 导出函数 ====================

const sendFailure = (error: any) => {
  if (error instanceof KeyboardRejected) {
    const media = {
      stage: 'send',
      reason: 'MESSAGE_COMBINATION_UNSUPPORTED',
      resources: [],
      failure: qqFailure(error.failure),
      ...(error.body === 'image' || error.body === 'text' ? { rejectedBeforeDelivery: true } : {})
    };

    return { ...createResult(ResultCode.Fail, error.message, null), media };
  }
  const result = createResult(ResultCode.Fail, error?.response?.data ?? error?.message ?? error, null);
  const reason = materialReason(error);
  const failure = qqFailure(error);
  const rejected
    = responseStatus(error) === 400
    && ['MEDIA_EXPIRED', 'MEDIA_TRANSFER_FAILED'].includes(reason)
    && ![failure, failure?.data].some(obj => obj && typeof obj === 'object' && ['id', 'message_id', 'messageId', 'MessageId', 'msg_id'].some(key => key in obj));

  return reason ? { ...result, media: { stage: 'send', resources: [], reason, failure, ...(rejected && { rejectedBeforeDelivery: true }) } } : result;
};

/**
 * 群组消息
 */
export const GROUP_AT_MESSAGE_CREATE = async (
  client: Client,
  event: { ChannelId: string; MessageId?: string; _tag?: string },
  val: DataEnums[],
  options?: MessageDelivery & { forceVerifyImageResource?: boolean }
): Promise<ClientAPIMessageResult[]> => {
  const baseParams = buildBaseParams(event._tag, event.MessageId, 'INTERACTION_CREATE_GROUP');
  const content = extractContent(val, 'group');

  try {
    return await sendOpenApiMessage(
      client,
      content,
      val,
      baseParams,
      data => client.postRichMediaByGroup(event.ChannelId, data),
      data => client.groupOpenMessages(event.ChannelId, data),
      'client.groupOpenMessages',
      'group',
      options
    );
  } catch (err) {
    return [sendFailure(err)];
  }
};

/**
 * 私聊消息
 */
export const C2C_MESSAGE_CREATE = async (
  client: Client,
  event: { UserId: string; UserName?: string; MessageId?: string; _tag?: string },
  val: DataEnums[],
  options?: MessageDelivery & { forceVerifyImageResource?: boolean }
): Promise<ClientAPIMessageResult[]> => {
  const baseParams = buildBaseParams(event._tag, event.MessageId, 'INTERACTION_CREATE_C2C');
  const prepared = prepareC2C(val, event);
  const content = extractContent(prepared, 'c2c');

  try {
    return await sendOpenApiMessage(
      client,
      content,
      prepared,
      baseParams,
      data => client.postRichMediaByUser(event.UserId, data),
      data => client.usersOpenMessages(event.UserId, data),
      'client.usersOpenMessages',
      'c2c',
      options
    );
  } catch (err) {
    return [sendFailure(err)];
  }
};

/**
 * 频道私聊
 */
export const DIRECT_MESSAGE_CREATE = async (
  client: Client,
  event: { UserId: string; MessageId?: string; _tag?: string },
  val: DataEnums[]
): Promise<ClientAPIMessageResult[]> => {
  const baseParams = buildBaseParams(event._tag, event.MessageId, 'INTERACTION_CREATE_GUILD');
  const content = extractContent(val, 'guild-direct');

  try {
    return await sendGuildMessage(content, val, baseParams, (data, buf) => client.dmsMessages(event.UserId, data, buf), 'client.dmsMessage', 'guild-direct');
  } catch (err) {
    return [createResult(ResultCode.Fail, err?.response?.data ?? err?.message ?? err, null)];
  }
};

/**
 * 频道公聊
 */
export const MESSAGE_CREATE = async (
  client: Client,
  event: { ChannelId: string; MessageId?: string; _tag?: string },
  val: DataEnums[]
): Promise<ClientAPIMessageResult[]> => {
  const baseParams = buildBaseParams(event._tag, event.MessageId, 'INTERACTION_CREATE_GUILD');
  const content = extractContent(val, 'guild-public');

  try {
    return await sendGuildMessage(
      content,
      val,
      baseParams,
      (data, buf) => client.channelsMessages(event.ChannelId, data, buf),
      'client.channelsMessagesPost',
      'guild-public'
    );
  } catch (err) {
    return [createResult(ResultCode.Fail, err?.response?.data ?? err?.message ?? err, null)];
  }
};

/**
 * 频道公聊 @
 */
export const AT_MESSAGE_CREATE = (
  client: Client,
  event: { ChannelId: string; MessageId?: string; _tag?: string },
  val: DataEnums[]
): Promise<ClientAPIMessageResult[]> => {
  return MESSAGE_CREATE(client, event, val);
};
