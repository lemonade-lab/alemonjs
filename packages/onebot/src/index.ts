import type { DataEnums, MessageMediaItem, User } from 'alemonjs';
import { cbpPlatform, createResult, definePlatform, ResultCode, FormatEvent } from 'alemonjs';
import { getBufferByURL } from 'alemonjs/utils';
import { readFileSync } from 'fs';
import { platform, getOneBotConfig, getMaster, validateOneBotConfig } from './config';
import { OneBotClient } from './sdk/wss';
import { setConnectionStatusProvider } from './sdk/status';
import { BotMe } from './db';
import { dataEnumToText, markdownToText } from './format';
export { platform } from './config';
export { OneBotClient as API } from './sdk/wss';
export type { OneBotConnectionStatus, OneBotBotStatus } from './sdk/api';
export * from './hook';

const main = () => {
  const config = getOneBotConfig();

  validateOneBotConfig(config);
  const client = new OneBotClient({
    // url
    url: config?.url ?? '',
    // token
    access_token: config?.token ?? '',
    // 是否开启反向连接，正向连接失效
    reverse_enable: config?.reverse_enable ?? false,
    // 反向连接端口
    reverse_port: config?.reverse_port ?? 17158,
    version: config.version,
    default_bot: config.default_bot
  });

  setConnectionStatusProvider(() => client.getConnectionStatus());

  void client.connect();

  const url = `ws://127.0.0.1:${process.env?.port || 17117}`;
  const cbp = cbpPlatform(url);

  const createUserAvatar = (id: string) => {
    return `https://q1.qlogo.cn/g?b=qq&s=0&nk=${id}`;
  };

  const getMessageText = (message: any[]) => {
    let msg = '';

    for (const item of message) {
      if (item.type === 'text') {
        msg += item.data.text;
      } else if (item.type === 'at') {
        //
      }
    }

    return msg.trim();
  };

  const isAtBot = (message: any[], botId: string) => {
    return message.some(item => item.type === 'at' && String(item.data?.qq ?? '') === String(botId));
  };

  const getV12Text = (message: any[] = []) => message
      .filter(item => item.type === 'text')
      .map(item => String(item.data?.text ?? ''))
      .join('')
      .trim();

  const getV12Bot = (event: any) => {
    const self = event.self || {};

    return {
      key: `${String(self.platform ?? 'onebot')}:${String(self.user_id ?? '')}`,
      self: { platform: String(self.platform ?? 'onebot'), user_id: String(self.user_id ?? '') }
    };
  };

  const extractV12Media = (message: any[] = []): MessageMediaItem[] => message
      .filter(item => ['image', 'voice', 'audio', 'video', 'file'].includes(item.type))
      .map(
        item => ({
            Type: item.type === 'voice' ? 'audio' : item.type,
            Url: item.data?.url,
            FileId: item.data?.file_id,
            FileName: item.data?.name ?? item.data?.file_name,
            FileSize: item.data?.file_size ? Number(item.data.file_size) : undefined
          } as MessageMediaItem)
      );

  /**
   * 从 OneBot 消息段中提取媒体信息
   */
  const extractMediaFromMessage = (message: any[]): MessageMediaItem[] => {
    const media: MessageMediaItem[] = [];

    for (const item of message) {
      if (item.type === 'image') {
        media.push({
          Type: 'image',
          Url: item.data?.url,
          FileId: item.data?.file_id,
          FileName: item.data?.file,
          FileSize: item.data?.file_size ? Number(item.data.file_size) : undefined
        });
      } else if (item.type === 'record') {
        media.push({
          Type: 'audio',
          Url: item.data?.url,
          FileId: item.data?.file_id,
          FileName: item.data?.file,
          FileSize: item.data?.file_size ? Number(item.data.file_size) : undefined
        });
      } else if (item.type === 'video') {
        media.push({
          Type: 'video',
          Url: item.data?.url,
          FileId: item.data?.file_id,
          FileName: item.data?.file,
          FileSize: item.data?.file_size ? Number(item.data.file_size) : undefined
        });
      } else if (item.type === 'file') {
        media.push({
          Type: 'file',
          Url: item.data?.url,
          FileId: item.data?.file_id,
          FileName: item.data?.file_name || item.data?.file,
          FileSize: item.data?.file_size ? Number(item.data.file_size) : undefined
        });
      }
    }

    return media;
  };

  // 元组
  client.on('META', event => {
    if (event?.self_id) {
      BotMe.id = String(event.self_id);
    }
  });

  // OneBot 12 keeps generic fields standard and preserves implementation extensions in `value`.
  client.on('V12_EVENT', event => {
    const { key: BotId, self } = getV12Bot(event);
    const detail = `${event.type}.${event.detail_type}`;
    const message = event.message ?? [];
    const UserId = String(event.user_id ?? event.sender?.user_id ?? '');
    const UserAvatar = UserId ? createUserAvatar(UserId) : '';
    const [isMaster, UserKey] = getMaster(UserId);
    const groupId = String(event.group_id ?? '');
    const ReplyId = message.find(item => item.type === 'reply')?.data?.message_id;

    if (detail === 'message.group') {
      const IsAtMe = message.some(item => item.type === 'mention' && String(item.data?.user_id) === self.user_id);

      cbp.send(
        FormatEvent.create('message.create')
          .addPlatform({ Platform: platform, value: event, BotId, IsAtMe, IsPrivate: false })
          .addGuild({ GuildId: groupId, SpaceId: groupId })
          .addChannel({ ChannelId: groupId })
          .addUser({ UserId, UserKey, UserName: event.sender?.nickname ?? event.sender?.user_name ?? '', UserAvatar, IsMaster: isMaster, IsBot: false })
          .addMessage({ MessageId: String(event.message_id ?? ''), ReplyId })
          .addText({ MessageText: getV12Text(message) })
          .addMedia({ MessageMedia: extractV12Media(message) })
          .addOpen({ OpenId: UserId })
          .add({ tag: 'onebot.v12.message.group' }).value
      );
    } else if (detail === 'message.private') {
      cbp.send(
        FormatEvent.create('private.message.create')
          .addPlatform({ Platform: platform, value: event, BotId, IsAtMe: false, IsPrivate: true })
          .addUser({ UserId, UserKey, UserName: event.sender?.nickname ?? event.sender?.user_name ?? '', UserAvatar, IsMaster: isMaster, IsBot: false })
          .addMessage({ MessageId: String(event.message_id ?? ''), ReplyId })
          .addText({ MessageText: getV12Text(message) })
          .addMedia({ MessageMedia: extractV12Media(message) })
          .addOpen({ OpenId: UserId })
          .add({ tag: 'onebot.v12.message.private' }).value
      );
    } else if (detail === 'notice.friend_increase') {
      cbp.send(
        FormatEvent.create('private.friend.add')
          .addPlatform({ Platform: platform, value: event, BotId })
          .addUser({ UserId, UserKey, UserAvatar, IsMaster: isMaster, IsBot: false })
          .addMessage({ MessageId: '' })
          .add({ tag: 'onebot.v12.notice.friend_increase' }).value
      );
    } else if (detail === 'notice.friend_decrease') {
      cbp.send(
        FormatEvent.create('private.friend.remove')
          .addPlatform({ Platform: platform, value: event, BotId })
          .addUser({ UserId, UserKey, UserAvatar, IsMaster: isMaster, IsBot: false })
          .addMessage({ MessageId: '' })
          .add({ tag: 'onebot.v12.notice.friend_decrease' }).value
      );
    } else if (detail === 'notice.group_member_increase' || detail === 'notice.group_member_decrease') {
      cbp.send(
        FormatEvent.create(detail.endsWith('increase') ? 'member.add' : 'member.remove')
          .addPlatform({ Platform: platform, value: event, BotId })
          .addGuild({ GuildId: groupId, SpaceId: groupId })
          .addChannel({ ChannelId: groupId })
          .addUser({ UserId, UserKey, UserAvatar, IsMaster: isMaster, IsBot: false })
          .addMessage({ MessageId: '' })
          .add({ tag: `onebot.v12.${detail}` }).value
      );
    } else if (detail === 'notice.group_message_delete' || detail === 'notice.private_message_delete') {
      const isGroup = detail === 'notice.group_message_delete';
      const formatted = isGroup
        ? FormatEvent.create('message.delete')
            .addPlatform({ Platform: platform, value: event, BotId })
            .addGuild({ GuildId: groupId, SpaceId: groupId })
            .addChannel({ ChannelId: groupId })
        : FormatEvent.create('private.message.delete').addPlatform({ Platform: platform, value: event, BotId });

      cbp.send(formatted.addMessage({ MessageId: String(event.message_id ?? '') }).add({ tag: `onebot.v12.${detail}` }).value);
    }
  });

  // 消息
  client.on('MESSAGES', event => {
    const msg = getMessageText(event.message);
    const IsAtMe = isAtBot(event.message, BotMe.id);
    const UserId = String(event.user_id);
    const UserAvatar = createUserAvatar(UserId);

    const [isMaster, UserKey] = getMaster(UserId);

    const groupId = String(event.group_id);

    const reply = event.message.find(item => item.type === 'reply')?.data?.id;
    const ReplyId = typeof reply === 'string' || Number.isSafeInteger(reply) ? String(reply) : undefined;

    const MessageMedia = extractMediaFromMessage(event.message);

    // 定义消
    cbp.send(
      FormatEvent.create('message.create')
        .addPlatform({ Platform: platform, value: event, BotId: BotMe.id, IsAtMe, IsPrivate: false })
        .addGuild({ GuildId: groupId, SpaceId: groupId })
        .addChannel({ ChannelId: groupId })
        .addUser({ UserId, UserKey, UserName: event.sender.nickname, UserAvatar, IsMaster: isMaster, IsBot: false })
        .addMessage({ MessageId: String(event.message_id), ReplyId })
        .addText({ MessageText: msg.trim() })
        .addMedia({ MessageMedia })
        .addOpen({ OpenId: UserId })
        .add({ tag: 'message.create', replyId: ReplyId }).value
    );
  });

  // 私聊消息
  client.on('DIRECT_MESSAGE', event => {
    const msg = getMessageText(event.message);
    const UserId = String(event.user_id);
    const UserAvatar = createUserAvatar(UserId);

    const [isMaster, UserKey] = getMaster(UserId);

    const reply = event.message.find(item => item.type === 'reply')?.data?.id;
    const ReplyId = typeof reply === 'string' || Number.isSafeInteger(reply) ? String(reply) : undefined;

    const MessageMedia = extractMediaFromMessage(event.message);

    // 定义消
    cbp.send(
      FormatEvent.create('private.message.create')
        .addPlatform({ Platform: platform, value: event, BotId: BotMe.id, IsAtMe: false, IsPrivate: true })
        .addUser({ UserId, UserKey, UserName: event.sender.nickname, UserAvatar, IsMaster: isMaster, IsBot: false })
        .addMessage({ MessageId: String(event.message_id), ReplyId })
        .addText({ MessageText: msg.trim() })
        .addMedia({ MessageMedia })
        .addOpen({ OpenId: String(event.user_id) })
        .add({ tag: 'private.message.create', replyId: ReplyId }).value
    );
  });

  // 群成员增加
  client.on('NOTICE_GROUP_MEMBER_INCREASE', event => {
    const UserId = String(event.user_id);
    const UserAvatar = createUserAvatar(UserId);
    const [isMaster, UserKey] = getMaster(UserId);
    const groupId = String(event.group_id);

    cbp.send(
      FormatEvent.create('member.add')
        .addPlatform({ Platform: platform, value: event, BotId: BotMe.id })
        .addGuild({ GuildId: groupId, SpaceId: groupId })
        .addChannel({ ChannelId: groupId })
        .addUser({ UserId, UserKey, UserAvatar, IsMaster: isMaster, IsBot: false })
        .addMessage({ MessageId: '' })
        .add({ tag: 'NOTICE_GROUP_MEMBER_INCREASE' }).value
    );
  });

  // 群成员减少
  client.on('NOTICE_GROUP_MEMBER_REDUCE', event => {
    const UserId = String(event.user_id);
    const UserAvatar = createUserAvatar(UserId);
    const [isMaster, UserKey] = getMaster(UserId);
    const groupId = String(event.group_id);

    cbp.send(
      FormatEvent.create('member.remove')
        .addPlatform({ Platform: platform, value: event, BotId: BotMe.id })
        .addGuild({ GuildId: groupId, SpaceId: groupId })
        .addChannel({ ChannelId: groupId })
        .addUser({ UserId, UserKey, UserAvatar, IsMaster: isMaster, IsBot: false })
        .addMessage({ MessageId: '' })
        .add({ tag: 'NOTICE_GROUP_MEMBER_REDUCE' }).value
    );
  });

  // 好友添加请求
  client.on('REQUEST_ADD_FRIEND', event => {
    const UserId = String(event.user_id);
    const UserAvatar = createUserAvatar(UserId);
    const [isMaster, UserKey] = getMaster(UserId);

    cbp.send(
      FormatEvent.create('private.friend.add')
        .addPlatform({ Platform: platform, value: event, BotId: BotMe.id })
        .addUser({ UserId, UserKey, UserAvatar, IsMaster: isMaster, IsBot: false })
        .addMessage({ MessageId: String(event.flag ?? '') })
        .add({ tag: 'REQUEST_ADD_FRIEND' }).value
    );
  });

  // 入群请求
  client.on('REQUEST_ADD_GROUP', event => {
    const UserId = String(event.user_id);
    const UserAvatar = createUserAvatar(UserId);
    const [isMaster, UserKey] = getMaster(UserId);

    cbp.send(
      FormatEvent.create('private.guild.add')
        .addPlatform({ Platform: platform, value: event, BotId: BotMe.id })
        .addUser({ UserId, UserKey, UserAvatar, IsMaster: isMaster, IsBot: false })
        .addMessage({ MessageId: String(event.flag ?? '') })
        .add({ tag: 'REQUEST_ADD_GROUP' }).value
    );
  });

  // 群消息撤回
  client.on('NOTICE_GROUP_RECALL', event => {
    const groupId = String(event.group_id);

    cbp.send(
      FormatEvent.create('message.delete')
        .addPlatform({ Platform: platform, value: event, BotId: BotMe.id })
        .addGuild({ GuildId: groupId, SpaceId: groupId })
        .addChannel({ ChannelId: groupId })
        .addMessage({ MessageId: String(event.message_id ?? '') })
        .add({ tag: 'NOTICE_GROUP_RECALL' }).value
    );
  });

  // 好友消息撤回
  client.on('NOTICE_FRIEND_RECALL', event => {
    cbp.send(
      FormatEvent.create('private.message.delete')
        .addPlatform({ Platform: platform, value: event, BotId: BotMe.id })
        .addMessage({ MessageId: String(event.message_id ?? '') })
        .add({ tag: 'NOTICE_FRIEND_RECALL' }).value
    );
  });

  // 群禁言
  client.on('NOTICE_GROUP_BAN', event => {
    const UserId = String(event.user_id);
    const UserAvatar = createUserAvatar(UserId);
    const [isMaster, UserKey] = getMaster(UserId);
    const groupId = String(event.group_id);

    if (event.sub_type === 'ban') {
      cbp.send(
        FormatEvent.create('member.ban')
          .addPlatform({ Platform: platform, value: event, BotId: BotMe.id })
          .addGuild({ GuildId: groupId, SpaceId: groupId })
          .addChannel({ ChannelId: groupId })
          .addUser({ UserId, UserKey, UserAvatar, IsMaster: isMaster, IsBot: false })
          .addMessage({ MessageId: '' })
          .add({ tag: 'NOTICE_GROUP_BAN' }).value
      );
    } else if (event.sub_type === 'lift_ban') {
      cbp.send(
        FormatEvent.create('member.unban')
          .addPlatform({ Platform: platform, value: event, BotId: BotMe.id })
          .addGuild({ GuildId: groupId, SpaceId: groupId })
          .addChannel({ ChannelId: groupId })
          .addUser({ UserId, UserKey, UserAvatar, IsMaster: isMaster, IsBot: false })
          .addMessage({ MessageId: '' })
          .add({ tag: 'NOTICE_GROUP_BAN_LIFT' }).value
      );
    }
  });

  // 群文件上传 —— 映射为 message.create + MessageMedia
  client.on('NOTICE_GROUP_UPLOAD', event => {
    const UserId = String(event.user_id);
    const UserAvatar = createUserAvatar(UserId);
    const [isMaster, UserKey] = getMaster(UserId);
    const groupId = String(event.group_id);

    cbp.send(
      FormatEvent.create('message.create')
        .addPlatform({ Platform: platform, value: event, BotId: BotMe.id, IsAtMe: false, IsPrivate: false })
        .addGuild({ GuildId: groupId, SpaceId: groupId })
        .addChannel({ ChannelId: groupId })
        .addUser({ UserId, UserName: '', UserKey, UserAvatar, IsMaster: isMaster, IsBot: false })
        .addMessage({ MessageId: `upload_${event.user_id}_${event.time}` })
        .addText({ MessageText: '' })
        .addMedia({
          MessageMedia: [
            {
              Type: 'file',
              FileId: event.file?.id,
              FileName: event.file?.name,
              FileSize: event.file?.size,
              Url: event.file?.url
            }
          ]
        })
        .addOpen({ OpenId: UserId })
        .add({ tag: 'NOTICE_GROUP_UPLOAD' }).value
    );
  });

  // 离线文件接收 —— 映射为 private.message.create + MessageMedia
  client.on('NOTICE_OFFLINE_FILE', event => {
    const UserId = String(event.user_id);
    const UserAvatar = createUserAvatar(UserId);
    const [isMaster, UserKey] = getMaster(UserId);

    cbp.send(
      FormatEvent.create('private.message.create')
        .addPlatform({ Platform: platform, value: event, BotId: BotMe.id, IsAtMe: false, IsPrivate: true })
        .addUser({ UserId, UserName: '', UserKey, UserAvatar, IsMaster: isMaster, IsBot: false })
        .addMessage({ MessageId: `offline_${event.user_id}_${event.time}` })
        .addText({ MessageText: '' })
        .addMedia({
          MessageMedia: [
            {
              Type: 'file',
              FileName: event.file?.name,
              FileSize: event.file?.size,
              Url: event.file?.url
            }
          ]
        })
        .addOpen({ OpenId: UserId })
        .add({ tag: 'NOTICE_OFFLINE_FILE' }).value
    );
  });

  // 群管理员变动
  client.on('NOTICE_GROUP_ADMIN', event => {
    const UserId = String(event.user_id);
    const UserAvatar = createUserAvatar(UserId);
    const [isMaster, UserKey] = getMaster(UserId);
    const groupId = String(event.group_id);

    cbp.send(
      FormatEvent.create('member.update')
        .addPlatform({ Platform: platform, value: event, BotId: BotMe.id })
        .addGuild({ GuildId: groupId, SpaceId: groupId })
        .addChannel({ ChannelId: groupId })
        .addUser({ UserId, UserKey, UserAvatar, IsMaster: isMaster, IsBot: false })
        .addMessage({ MessageId: '' })
        .add({ tag: `NOTICE_GROUP_ADMIN_${event.sub_type === 'set' ? 'SET' : 'UNSET'}` }).value
    );
  });

  // 好友已添加通知
  client.on('NOTICE_FRIEND_ADD', event => {
    const UserId = String(event.user_id);
    const UserAvatar = createUserAvatar(UserId);
    const [isMaster, UserKey] = getMaster(UserId);

    cbp.send(
      FormatEvent.create('private.friend.add')
        .addPlatform({ Platform: platform, value: event, BotId: BotMe.id })
        .addUser({ UserId, UserKey, UserAvatar, IsMaster: isMaster, IsBot: false })
        .addMessage({ MessageId: '' })
        .add({ tag: 'NOTICE_FRIEND_ADD' }).value
    );
  });

  // 戳一戳通知 —— 映射为 notice.create
  client.on('NOTICE_NOTIFY', event => {
    if (event.sub_type === 'poke') {
      const UserId = String(event.user_id);
      const UserAvatar = createUserAvatar(UserId);
      const [isMaster, UserKey] = getMaster(UserId);
      const groupId = String(event.group_id);

      cbp.send(
        FormatEvent.create('notice.create')
          .addPlatform({ Platform: platform, value: event, BotId: BotMe.id })
          .addGuild({ GuildId: groupId, SpaceId: groupId })
          .addChannel({ ChannelId: groupId })
          .addUser({ UserId, UserName: '', UserKey, UserAvatar, IsMaster: isMaster, IsBot: false })
          .addMessage({ MessageId: `poke_${event.user_id}_${event.time}` })
          .add({ tag: 'NOTICE_NOTIFY_POKE' }).value
      );
    }
  });

  /**
   * @param val
   * @returns
   */
  const DataToMessage = async (val: DataEnums[] = []) => {
    // 空元素
    const empty = {
      type: 'text',
      data: {
        text: ''
      }
    };

    const message = (
      await Promise.all(
        val.map(async item => {
          if (item.type === 'Text') {
            return {
              type: 'text',
              data: {
                text: item.value
              }
            };
          } else if (item.type === 'Mention') {
            const options = item.options || {};

            if (item.value === 'everyone' || item.value === 'all' || item.value === '' || (typeof item.value !== 'string' && typeof item.value !== 'number')) {
              return {
                type: 'at',
                data: {
                  qq: 'all',
                  nickname: ''
                }
              };
            } else if (options.belong === 'user') {
              return {
                type: 'at',
                data: {
                  qq: String(item.value)
                }
              };
            }

            return empty;
          } else if (item.type === 'Image') {
            // 可能是 Buffer、https://、http://、base64://
            if (Buffer.isBuffer(item.value)) {
              return {
                type: 'image',
                data: {
                  file: `base64://${item.value.toString('base64')}`
                }
              };
            }
            if (typeof item.value === 'string' && (item.value.startsWith('http://') || item.value.startsWith('https://'))) {
              const res = await getBufferByURL(item.value);

              return {
                type: 'image',
                data: {
                  file: `base64://${res.toString('base64')}`
                }
              };
            } else if (item.value.startsWith('base64://')) {
              const base64Str = item.value.replace('base64://', '');

              return {
                type: 'image',
                data: {
                  file: `base64://${base64Str}`
                }
              };
            } else if (item.value.startsWith('buffer://')) {
              const base64Str = item.value.replace('buffer://', '');

              return {
                type: 'image',
                data: {
                  file: `base64://${base64Str}`
                }
              };
            } else if (item.value.startsWith('file://')) {
              const db = readFileSync(item.value.slice(7)); // 剥离 file:// 前缀

              return {
                type: 'image',
                data: {
                  file: `base64://${db.toString('base64')}`
                }
              };
            }

            return {
              type: 'image',
              data: {
                file: `base64://${item.value}`
              }
            };
          } else if (item.type === 'ImageFile') {
            const db = readFileSync(item.value);

            return {
              type: 'image',
              data: {
                file: `base64://${db.toString('base64')}`
              }
            };
          } else if (item.type === 'ImageURL') {
            const db = await getBufferByURL(item.value);

            return {
              type: 'image',
              data: {
                file: `base64://${db.toString('base64')}`
              }
            };
          } else if (item.type === 'Audio') {
            if (item.value.startsWith('http://') || item.value.startsWith('https://')) {
              return {
                type: 'record',
                data: {
                  file: item.value
                }
              };
            } else if (item.value.startsWith('file://')) {
              const db = readFileSync(item.value.slice(7));

              return {
                type: 'record',
                data: {
                  file: `base64://${db.toString('base64')}`
                }
              };
            } else if (item.value.startsWith('base64://')) {
              return {
                type: 'record',
                data: {
                  file: item.value
                }
              };
            }

            return {
              type: 'record',
              data: {
                file: item.value
              }
            };
          } else if (item.type === 'Video') {
            if (item.value.startsWith('http://') || item.value.startsWith('https://')) {
              return {
                type: 'video',
                data: {
                  file: item.value
                }
              };
            } else if (item.value.startsWith('file://')) {
              const db = readFileSync(item.value.slice(7));

              return {
                type: 'video',
                data: {
                  file: `base64://${db.toString('base64')}`
                }
              };
            } else if (item.value.startsWith('base64://')) {
              return {
                type: 'video',
                data: {
                  file: item.value
                }
              };
            }

            return {
              type: 'video',
              data: {
                file: item.value
              }
            };
          } else if (item.type === 'Attachment') {
            if (item.value.startsWith('http://') || item.value.startsWith('https://')) {
              return {
                type: 'file',
                data: {
                  file: item.value,
                  name: item.options?.filename
                }
              };
            } else if (item.value.startsWith('file://')) {
              return {
                type: 'file',
                data: {
                  file: item.value,
                  name: item.options?.filename
                }
              };
            }

            return {
              type: 'file',
              data: {
                file: item.value,
                name: item.options?.filename
              }
            };
          }

          // 降级处理：将 Markdown、Ark、Button、Link 等不支持的类型转为纯文本
          const hide = getOneBotConfig().hideUnsupported;

          // Level 2: Markdown 中的 MD.mention 转为原生 at 段
          if (Number(hide) >= 2 && Number(hide) < 4 && item.type === 'Markdown' && typeof (item as any).value !== 'string') {
            const mdItems = (item as any).value;
            const segments: any[] = [];
            let currentText = '';

            for (const mdItem of mdItems) {
              if (mdItem.type === 'MD.mention') {
                if (currentText) {
                  segments.push({ type: 'text', data: { text: currentText } });
                  currentText = '';
                }

                if (mdItem.value === 'everyone') {
                  segments.push({ type: 'at', data: { qq: 'all', nickname: '' } });
                } else if (mdItem.value) {
                  segments.push({ type: 'at', data: { qq: String(mdItem.value) } });
                }
              } else {
                currentText += markdownToText([mdItem], hide);
              }
            }

            if (currentText) {
              const trimmedText = currentText.replace(/^[^\S\n\r]+|[^\S\n\r]+$/g, '');

              if (trimmedText) {
                segments.push({ type: 'text', data: { text: trimmedText } });
              }
            }

            return segments.length > 0 ? segments : [empty];
          }

          const fallbackText = dataEnumToText(item, hide);
          const trimmedFallback = fallbackText?.replace(/^[^\S\n\r]+|[^\S\n\r]+$/g, '');

          if (trimmedFallback) {
            return {
              type: 'text',
              data: {
                text: trimmedFallback
              }
            };
          }

          return empty;
        })
      )
    ).flat();

    return message;
  };

  /**
   *
   * @param ChannelId
   * @param val
   * @returns
   */
  const sendGroup = async (ChannelId: string, val: DataEnums[], self?: { platform: string; user_id: string }, replyId?: string) => {
    if (!val || val.length <= 0) {
      return [];
    }
    try {
      if (client.isV12) {
        const result = await client.sendV12Message('group', ChannelId, val, item => dataEnumToText(item, getOneBotConfig().hideUnsupported), self, replyId);

        return [createResult(ResultCode.Ok, 'client.groupOpenMessages', result)];
      }
      const socket = client.__ws;
      const message = await DataToMessage(val);

      if (client.__ws !== socket) { throw Error('[OneBot] 消息准备期间连接已更换'); }
      const effectiveMessage = message.filter(m => !(m.type === 'text' && !m.data?.text));

      if (effectiveMessage.length <= 0) {
        if (getOneBotConfig().hideUnsupported) {
          logger.info('[onebot] hideUnsupported: 消息内容转换后为空，跳过发送');
        }

        return [];
      }

      if (replyId) { effectiveMessage.unshift({ type: 'reply', data: { id: replyId } }); }
      const res = await client.sendGroupMessage({ group_id: ChannelId, message: effectiveMessage });

      return [createResult(ResultCode.Ok, 'client.groupOpenMessages', res)];
    } catch (error) {
      return [createResult(ResultCode.Fail, 'client.groupOpenMessages', error)];
    }
  };

  /**
   *
   * @param UserId
   * @param val
   * @returns
   */
  const sendPrivate = async (UserId: string, val: DataEnums[], self?: { platform: string; user_id: string }, replyId?: string) => {
    if (!val || val.length <= 0) {
      return [];
    }
    try {
      if (client.isV12) {
        const result = await client.sendV12Message('private', UserId, val, item => dataEnumToText(item, getOneBotConfig().hideUnsupported), self, replyId);

        return [createResult(ResultCode.Ok, 'client.groupOpenMessages', result)];
      }
      const socket = client.__ws;
      const message = await DataToMessage(val);

      if (client.__ws !== socket) { throw Error('[OneBot] 消息准备期间连接已更换'); }
      const effectiveMessage = message.filter(m => !(m.type === 'text' && !m.data?.text));

      if (effectiveMessage.length <= 0) {
        if (getOneBotConfig().hideUnsupported) {
          logger.info('[onebot] hideUnsupported: 消息内容转换后为空，跳过发送');
        }

        return [];
      }

      if (replyId) { effectiveMessage.unshift({ type: 'reply', data: { id: replyId } }); }
      const res = await client.sendPrivateMessage({ user_id: UserId, message: effectiveMessage });

      return [createResult(ResultCode.Ok, 'client.groupOpenMessages', res)];
    } catch (error) {
      return [createResult(ResultCode.Fail, 'client.groupOpenMessages', error)];
    }
  };

  const api = {
    active: {
      send: {
        channel: (SpaceId: string, val: DataEnums[]) => {
          return sendGroup(String(SpaceId), val);
        },
        user: (OpenId: string, val: DataEnums[]) => {
          return sendPrivate(String(OpenId), val);
        }
      }
    },
    use: {
      send: (
        event: {
          name: string;
          UserId?: string;
          ChannelId?: string;
          BotId?: string;
        },
        val: DataEnums[]
      ) => {
        if (!val || val.length <= 0) {
          return [];
        }
        const BotId = event.BotId ?? (event as any).value?.BotId;
        const self
          = typeof BotId === 'string' && BotId.includes(':')
            ? (() => {
                const platform = BotId.slice(0, BotId.indexOf(':'));
                const userId = BotId.slice(platform.length + 1);

                return { platform, user_id: userId };
              })()
            : undefined;

        if (event['name'] === 'private.message.create') {
          return sendPrivate(String(event.UserId ?? ''), val, self);
        } else if (event['name'] === 'message.create' || (event.ChannelId && event.name?.startsWith('member.'))) {
          return sendGroup(String(event.ChannelId ?? ''), val, self);
        }

        return Promise.all([]);
      },
      mention: event => {
        const e = event.value;
        const names = ['message.create', 'private.message.create'];

        if (names.includes(event.name)) {
          const Mentions: User[] = [];

          for (const item of e.message) {
            if (item.type === 'at' || item.type === 'mention') {
              let isBot = false;
              const UserId = String(item.data.qq ?? item.data.user_id);

              if (UserId === 'all') {
                continue;
              }
              if (UserId === BotMe.id || e.self?.user_id === UserId) {
                isBot = true;
              }
              const [isMaster, UserKey] = getMaster(UserId);
              const avatar = createUserAvatar(UserId);

              Mentions.push({
                UserId: UserId,
                IsMaster: isMaster,
                UserKey: UserKey,
                UserName: item.data?.nickname,
                UserAvatar: avatar,
                IsBot: isBot
              });
            }
          }

          return new Promise<User[]>(resolve => resolve(Mentions));
        }

        return new Promise<User[]>(resolve => resolve([]));
      },
      delete(messageId: string, self?: { platform: string; user_id: string }) {
        if (client.isV12) { return client.deleteV12Message(messageId, self); }

        return client.deleteMsg({ message_id: String(messageId) });
      },
      file: {
        channel: client.uploadGroupFile.bind(client),
        user: client.uploadPrivateFile.bind(client)
      },
      forward: {
        channel: client.sendGroupForward.bind(client),
        user: client.sendPrivateForward.bind(client)
      }
    }
  };

  const onactions = async (data, consume) => {
    const ids = [data.payload?.BotId, data.payload?.event?.BotId, data.payload?.target?.BotId, data.payload?.params?.target?.BotId]
      .filter(id => id !== null && id !== undefined && id !== '')
      .map(String);
    const botId = ids[0];
    const split = typeof botId === 'string' ? botId.indexOf(':') : -1;

    if (data.action !== 'connection.status' && botId !== null && botId !== undefined && botId !== '') {
      const valid = client.isV12 ? split > 0 && split < botId.length - 1 : String(botId) === BotMe.id;

      if (!valid || ids.some(id => id !== botId)) {
        return consume([createResult(ResultCode.FailParams, 'OneBot 目标账号与连接不匹配', null)]);
      }
    }
    const self = client.isV12 && split > 0 ? { platform: botId.slice(0, split), user_id: botId.slice(split + 1) } : undefined;

    if (
      client.isV12
      && [
        'member.ban',
        'member.unban',
        'member.kick',
        'guild.mute',
        'guild.leave',
        'member.mute',
        'member.admin',
        'member.card',
        'member.title',
        'request.guild',
        'request.friend',
        'message.pin',
        'message.unpin',
        'file.send.channel',
        'file.send.user',
        'message.forward.channel',
        'message.forward.user'
      ].includes(data.action)
    ) {
      return consume([createResult(ResultCode.Warn, 'OneBot 12 未接入此管理动作', null)]);
    }
    switch (data.action) {
      case 'guild.capabilities': {
        const rename = await client.supportsGroupRename(self).catch(() => false);

        return consume([createResult(ResultCode.Ok, data.action, { rename })]);
      }
      case 'connection.status': {
        const status = client.getConnectionStatus();
        const bots = status.bots.map(bot => ({
          BotId: bot.id,
          state: status.state === 'ready' && bot.online ? 'ready' : 'offline',
          canRouteByBotId: client.isV12
        }));

        if (!client.isV12 && !bots.length && BotMe.id) { bots.push({ BotId: String(BotMe.id), state: status.state, canRouteByBotId: false }); }

        return consume([createResult(ResultCode.Ok, data.action, { Platform: platform, state: status.state, bots })]);
      }
      case 'me.info': {
        const res = await (client.isV12 ? client.getSelfInfo(self) : client.getLoginInfo());
        const UserId = String(res?.user_id);
        const [isMaster, UserKey] = getMaster(UserId);
        const user: User = {
          UserId: UserId,
          UserName: res?.nickname,
          IsBot: true,
          IsMaster: isMaster,
          UserAvatar: '',
          UserKey: UserKey
        };

        return consume([createResult(ResultCode.Ok, '请求完成', user)]);
      }
      case 'message.send': {
        const event = data.payload.event;
        const paramFormat = data.payload.params.format;
        const res = await api.use.send(botId ? { ...event, BotId: botId } : event, paramFormat);

        return consume(res);
      }
      case 'message.send.channel': {
        const ChannelId = data.payload.ChannelId;
        const val = data.payload.params.format;
        const res = await sendGroup(String(ChannelId), val, self, data.payload.params.replyId);

        return consume(res);
      }
      case 'message.send.user': {
        const UserId = data.payload.UserId;
        const val = data.payload.params.format;
        const res = await sendPrivate(String(UserId), val, self, data.payload.params.replyId);

        return consume(res);
      }
      case 'mention.get': {
        const event = data.payload.event;
        const res = await api.use.mention(event);

        return consume([createResult(ResultCode.Ok, '请求完成', res)]);
      }
      case 'message.delete': {
        const res = await api.use
          .delete(data.payload.MessageId, self)
          .then(res => createResult(ResultCode.Ok, data.action, res))
          .catch(err => createResult(ResultCode.Fail, data.action, err));

        return consume([res]);
      }
      case 'message.pin': {
        const messageId = data.payload.MessageId;
        const res = await client
          .setEssenceMsg({ message_id: String(messageId) })
          .then(r => createResult(ResultCode.Ok, data.action, r))
          .catch(err => createResult(ResultCode.Fail, data.action, err));

        return consume([res]);
      }
      case 'message.unpin': {
        const messageId = data.payload.MessageId;
        const res = await client
          .deleteEssenceMsg({ message_id: String(messageId) })
          .then(r => createResult(ResultCode.Ok, data.action, r))
          .catch(err => createResult(ResultCode.Fail, data.action, err));

        return consume([res]);
      }
      case 'file.send.channel': {
        const res = await api.use.file
          .channel(data.payload.ChannelId, data.payload.params)
          .then(res => createResult(ResultCode.Ok, data.action, res))
          .catch(err => createResult(ResultCode.Fail, data.action, err));

        return consume([res]);
      }
      case 'file.send.user': {
        const res = await api.use.file
          .user(data.payload.UserId, data.payload.params)
          .then(res => createResult(ResultCode.Ok, data.action, res))
          .catch(err => createResult(ResultCode.Fail, data.action, err));

        return consume([res]);
      }
      case 'message.forward.channel': {
        const params = await Promise.all(
          data.payload.params.map(async i => ({
            ...i,
            content: await DataToMessage(i.content)
          }))
        );
        const res = await api.use.forward
          .channel(data.payload.ChannelId, params)
          .then(res => createResult(ResultCode.Ok, data.action, res))
          .catch(err => createResult(ResultCode.Fail, data.action, err));

        return consume([res]);
      }
      case 'message.forward.user': {
        const params = await Promise.all(
          data.payload.params.map(async i => ({
            ...i,
            content: await DataToMessage(i.content)
          }))
        );
        const res = await api.use.forward
          .user(data.payload.UserId, params)
          .then(res => createResult(ResultCode.Ok, data.action, res))
          .catch(err => createResult(ResultCode.Fail, data.action, err));

        return consume([res]);
      }
      // ─── 成员管理 ───
      case 'member.info': {
        const guildId = data.payload.params?.guildId ?? data.payload.GuildId;
        const userId = data.payload.params?.userId ?? data.payload.UserId;
        const res = await (client.isV12
          ? client.getV12GroupMemberInfo(String(guildId), String(userId), self)
          : client.getGroupMemberInfo({ group_id: String(guildId), user_id: String(userId) })
        )
          .then(r => createResult(ResultCode.Ok, data.action, r))
          .catch(err => createResult(ResultCode.Fail, data.action, err));

        return consume([res]);
      }
      case 'member.list': {
        const guildId = data.payload.GuildId;
        const res = await (client.isV12 ? client.getV12GroupMemberList(String(guildId), self) : client.getGroupMemberList({ group_id: String(guildId) }))
          .then(r => createResult(ResultCode.Ok, data.action, r))
          .catch(err => createResult(ResultCode.Fail, data.action, err));

        return consume([res]);
      }
      case 'member.kick': {
        const guildId = data.payload.GuildId;
        const userId = data.payload.UserId;
        const res = await client
          .setGroupKick({ group_id: String(guildId), user_id: String(userId) })
          .then(r => createResult(ResultCode.Ok, data.action, r))
          .catch(err => createResult(ResultCode.Fail, data.action, err));

        return consume([res]);
      }
      case 'member.ban': {
        const guildId = data.payload.GuildId;
        const userId = data.payload.UserId;
        const duration = data.payload.params?.duration ?? 0;
        const res = await client
          .setGroupBan({ group_id: String(guildId), user_id: String(userId), duration: Number(duration) })
          .then(r => createResult(ResultCode.Ok, data.action, r))
          .catch(err => createResult(ResultCode.Fail, data.action, err));

        return consume([res]);
      }
      case 'member.unban': {
        const guildId = data.payload.GuildId;
        const userId = data.payload.UserId;
        const res = await client
          .setGroupBan({ group_id: String(guildId), user_id: String(userId), duration: 0 })
          .then(r => createResult(ResultCode.Ok, data.action, r))
          .catch(err => createResult(ResultCode.Fail, data.action, err));

        return consume([res]);
      }
      // ─── 服务器/群 ───
      case 'guild.info': {
        const guildId = data.payload.GuildId;
        const res = await (client.isV12 ? client.getV12GroupInfo(String(guildId), self) : client.getGroupInfo({ group_id: String(guildId) }))
          .then(r => createResult(ResultCode.Ok, data.action, r))
          .catch(err => createResult(ResultCode.Fail, data.action, err));

        return consume([res]);
      }
      case 'guild.list': {
        const res = await (client.isV12 ? client.getV12GroupList(self) : client.getGroupList())
          .then(r => createResult(ResultCode.Ok, data.action, r))
          .catch(err => createResult(ResultCode.Fail, data.action, err));

        return consume([res]);
      }
      // ─── me ───
      case 'me.friends': {
        const res = await (client.isV12 ? client.getV12FriendList(self) : client.getFriendList())
          .then(r => createResult(ResultCode.Ok, data.action, r))
          .catch(err => createResult(ResultCode.Fail, data.action, err));

        return consume([res]);
      }
      case 'me.guilds': {
        const res = await (client.isV12 ? client.getV12GroupList(self) : client.getGroupList())
          .then(r => createResult(ResultCode.Ok, data.action, r))
          .catch(err => createResult(ResultCode.Fail, data.action, err));

        return consume([res]);
      }
      // ─── 消息获取 ───
      case 'message.get': {
        const messageId = data.payload.MessageId;
        const res = await (client.isV12 ? client.getV12Message(String(messageId), self) : client.getMsg({ message_id: String(messageId) }))
          .then(r => createResult(ResultCode.Ok, data.action, r?.data ?? r))
          .catch(err => createResult(ResultCode.Fail, data.action, err));

        return consume([res]);
      }
      // ─── 服务器/群管理扩展 ───
      case 'guild.update': {
        const guildId = data.payload.GuildId;
        const name = data.payload.params?.name;
        const res = await (client.isV12
          ? client.renameV12Group(String(guildId), name, self)
          : client.setGroupName({ group_id: String(guildId), group_name: name ?? '' })
        )
          .then(r => createResult(ResultCode.Ok, data.action, r))
          .catch(err => createResult(ResultCode.Fail, data.action, err));

        return consume([res]);
      }
      case 'guild.leave': {
        const guildId = data.payload.GuildId;
        const isDismiss = data.payload.params?.isDismiss ?? false;
        const res = await client
          .setGroupLeave({ group_id: String(guildId), is_dismiss: isDismiss })
          .then(r => createResult(ResultCode.Ok, data.action, r))
          .catch(err => createResult(ResultCode.Fail, data.action, err));

        return consume([res]);
      }
      case 'guild.mute': {
        const guildId = data.payload.GuildId;
        const enable = data.payload.params?.enable ?? true;
        const res = await client
          .setGroupWholeBan({ group_id: String(guildId), enable })
          .then(r => createResult(ResultCode.Ok, data.action, r))
          .catch(err => createResult(ResultCode.Fail, data.action, err));

        return consume([res]);
      }
      // ─── 成员管理扩展 ───
      case 'member.mute': {
        const guildId = data.payload.GuildId;
        const userId = data.payload.UserId;
        const duration = data.payload.params?.duration ?? 0;
        const res = await client
          .setGroupBan({ group_id: String(guildId), user_id: String(userId), duration: Number(duration) })
          .then(r => createResult(ResultCode.Ok, data.action, r))
          .catch(err => createResult(ResultCode.Fail, data.action, err));

        return consume([res]);
      }
      case 'member.admin': {
        const guildId = data.payload.GuildId;
        const userId = data.payload.UserId;
        const enable = data.payload.params?.enable ?? true;
        const res = await client
          .setGroupAdmin({ group_id: String(guildId), user_id: String(userId), enable })
          .then(r => createResult(ResultCode.Ok, data.action, r))
          .catch(err => createResult(ResultCode.Fail, data.action, err));

        return consume([res]);
      }
      case 'member.card': {
        const guildId = data.payload.GuildId;
        const userId = data.payload.UserId;
        const card = data.payload.params?.card ?? '';
        const res = await client
          .setGroupCard({ group_id: String(guildId), user_id: String(userId), card })
          .then(r => createResult(ResultCode.Ok, data.action, r))
          .catch(err => createResult(ResultCode.Fail, data.action, err));

        return consume([res]);
      }
      case 'member.title': {
        const guildId = data.payload.GuildId;
        const userId = data.payload.UserId;
        const title = data.payload.params?.title ?? '';
        const duration = data.payload.params?.duration ?? -1;
        const res = await client
          .setGroupSpecialTitle({ group_id: String(guildId), user_id: String(userId), special_title: title, duration })
          .then(r => createResult(ResultCode.Ok, data.action, r))
          .catch(err => createResult(ResultCode.Fail, data.action, err));

        return consume([res]);
      }
      // ─── 请求处理 ───
      case 'request.friend': {
        const params = data.payload.params;
        const res = await client
          .setFriendAddRequest({ flag: params.flag, approve: params.approve, remark: params.remark })
          .then(r => createResult(ResultCode.Ok, data.action, r))
          .catch(err => createResult(ResultCode.Fail, data.action, err));

        return consume([res]);
      }
      case 'request.guild': {
        const params = data.payload.params;
        const res = await client
          .setGroupAddRequest({ flag: params.flag, sub_type: params.subType, approve: params.approve, reason: params.reason })
          .then(r => createResult(ResultCode.Ok, data.action, r))
          .catch(err => createResult(ResultCode.Fail, data.action, err));

        return consume([res]);
      }
      // ─── 用户信息 ───
      case 'user.info': {
        const userId = data.payload.UserId;
        const res = await (client.isV12 ? client.getUserInfo(String(userId), self) : client.getStrangerInfo({ user_id: String(userId) }))
          .then(r => createResult(ResultCode.Ok, data.action, r?.data ?? r))
          .catch(err => createResult(ResultCode.Fail, data.action, err));

        return consume([res]);
      }
      // ─── 成员搜索 ───
      case 'member.search': {
        const guildId = data.payload.GuildId;
        const keyword = data.payload.params?.keyword ?? '';
        const res = await (client.isV12 ? client.getV12GroupMemberList(String(guildId), self) : client.getGroupMemberList({ group_id: String(guildId) }))
          .then(r => {
            const list = r?.data ?? r;
            const filtered = Array.isArray(list) ? list.filter((m: any) => (m.card ?? '').includes(keyword) || (m.nickname ?? '').includes(keyword)) : [];

            return createResult(ResultCode.Ok, data.action, filtered);
          })
          .catch(err => createResult(ResultCode.Fail, data.action, err));

        return consume([res]);
      }
      default: {
        return consume([createResult(ResultCode.Fail, '未知请求，请尝试升级版本', null)]);
      }
    }
  };

  cbp.onactions((data, consume) => {
    void onactions(data, consume).catch(() => consume([createResult(ResultCode.Fail, 'OneBot 账号不可用或请求失败', null)]));
  });

  const onapis = async (data, consume) => {
    const key = data.payload?.key;
    const params = data.payload?.params;

    try {
      // 支持嵌套路径，如 'api.use.send'
      const keys = key.split('.');
      let parent: any = null;
      let target: any = client;

      for (const k of keys) {
        if (target === null || target === undefined || !(k in target)) {
          consume([createResult(ResultCode.Fail, '未知请求，请尝试升级版本', null)]);

          return;
        }

        parent = target;
        target = target[k];
      }

      if (typeof target !== 'function') {
        consume([createResult(ResultCode.Fail, '目标不是可调用方法', null)]);

        return;
      }

      const res = await target.call(parent, ...params);

      consume([createResult(ResultCode.Ok, '请求完成', res)]);
    } catch (error) {
      consume([createResult(ResultCode.Fail, '请求失败', error)]);
    }
  };

  // 处理 api 调用
  cbp.onapis((data, consume) => void onapis(data, consume));
};

export default definePlatform({ main });
