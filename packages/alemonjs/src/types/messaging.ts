import type { MediaImage, MediaResource, MediaUsage, MediaSourceInput, MediaResourcePage, MediaCapabilities } from './media-resource';
import type { ActionTarget } from './actions';
import type { PaginationParams, PaginatedResult } from './standard';

/** Hooks accept either an event or an explicit context for scheduled/proactive work. */
export type ActionContext = {
  ReplyId?: string;
  ReplyUserId?: string;
  Platform?: string;
  BotId?: string;
  GuildId?: string;
  ChannelId?: string;
  UserId?: string;
  MessageId?: string;
  InteractionId?: string;
  SpaceId?: string;
  IsPrivate?: boolean;
  Target?: ActionTarget;
};
export type MenuItem = {
  name: string;
} & (
  | { type: 'message'; text: string }
  | { type: 'link'; url: string }
  | { type: 'switch'; id: string; default?: boolean }
  | { type: 'menu'; items: ({ name: string } & ({ type: 'message'; text: string } | { type: 'link'; url: string }))[] }
);
export type Menu = { items: MenuItem[] };
/** 群聊和单聊范围，保留既有类型兼容性。 */
export type NonChannelConversationScope = 'group' | 'c2c';
/** 通用指令面板场景；频道私信使用 direct，由适配器转换平台字段。 */
export type CommandPanelScope = NonChannelConversationScope | 'channel' | 'direct';
export type CommandPanel = {
  items: { name: string; description?: string; type: 'command' | 'link'; adminOnly?: boolean; url?: string }[];
  remark?: string;
  version?: number;
};
export type PanelCreateParams = {
  scope: CommandPanelScope;
  audience?: 'all' | 'specific';
  userIds?: string[];
  guildIds?: string[];
  panel: CommandPanel;
};
export type PanelInfo = PanelCreateParams & { id: string; createdAt?: string; updatedAt?: string; version?: number };
export type JoinRequestInfo = {
  id: string;
  guildId: string;
  userId: string;
  userName?: string;
  unionId?: string;
  isBot?: boolean;
  risk?: string;
  appliedAt?: string;
  source?: string;
  inviterId?: string;
  verification?: { method: string; message?: string; questions?: { question: string; answer: string }[] };
  approvedByStrategyId?: string;
};
export type JoinRequestDecision = { guildId?: string; userId: string; requestId?: string; approve: boolean; reason?: string; blacklist?: boolean };
export type JoinPolicyParams = { guildIds?: string[]; guildNumbers?: string[]; enabled?: boolean; expiresAt?: string; remark?: string };
export type JoinPolicyCreate = Omit<JoinPolicyParams, 'guildIds' | 'guildNumbers'> &
  ({ guildIds: string[]; guildNumbers?: never } | { guildNumbers: string[]; guildIds?: never });
export type JoinPolicyUpdate = Omit<JoinPolicyParams, 'guildIds' | 'guildNumbers'> & {
  guilds?: { operation: 'add' | 'remove'; ids?: string[]; numbers?: string[] };
};
export type JoinPolicyInfo = JoinPolicyParams & { id: string; whitelistCount?: number; createdAt?: string; updatedAt?: string };
export type MemberMuteChange = { userId: string; operation: 'add' | 'update' | 'remove'; expiresAt?: string };
export type GuildMuteState = {
  global?: {
    mode: 'none' | 'always' | 'schedule';
    schedules?: { id: string; start: string; end: string; enabled: boolean }[];
    recurring?: { id: string; weekdays: number[]; start: string; end: string; enabled: boolean }[];
  };
  members: { userId: string; userName?: string; unionId?: string; expiresAt: string }[];
};
export type GuildAnnouncement = {
  content: string;
  publishedAt: string;
  pinned: boolean;
  publisherId: string;
  publisherName: string;
  readCount: number;
  images: string[];
  type: 'announcement' | 'instruction';
};
export type GuildBotState = {
  adminPermissions?: { permission: string; authorized: boolean }[];
  userId: string;
  joinedAt?: string;
  role?: string;
  allowsProactiveMessages?: boolean;
  receiveMode?: string;
};
export type BlacklistMember = { userId: string; userName?: string; unionId?: string; isBot?: boolean; bannedAt?: string };
export type MessageButton = {
  id: string;
  label: string;
  visitedLabel?: string;
  style?: number;
  groupId?: string;
  action: {
    type: 'link' | 'callback' | 'command';
    data: string;
    permission?: { type: 'users' | 'admins' | 'everyone' | 'roles'; userIds?: string[]; roleIds?: string[] };
    autoSend?: boolean;
    reply?: boolean;
    hint?: string;
    anchor?: number;
    clickLimit?: number;
    modal?: { content?: string; confirmText?: string; cancelText?: string };
  };
};
/** Complete structured message representation, independent of any SDK. */
export type OutgoingMessage = {
  text?: string;
  markdown?: { content?: string; templateId?: string; legacyTemplateId?: number; params?: { key: string; values: string[] }[]; verifyImages?: boolean };
  keyboard?: { templateId?: string; rows?: MessageButton[][] };
  media?: { fileId: string };
  card?: { templateId: number; fields: { key: string; value?: string; objects?: { fields: { key: string; value: string }[] }[] }[] };
  /** 平台图文卡片（如 QQ msg_type=8），与 card（Ark 模板）互斥 */
  imageTextCard?: { title: string; description: string; url: string; picUrl: string };
};
export type MessageDelivery = {
  target?: ActionTarget;
  replyId?: string;
  eventId?: string;
  referenceId?: string;
  sequence?: number;
  /** C2C text, Markdown and final stream messages. */
  suggestions?: string[];
  wakeup?: boolean;
};
export type MessageReceipt = { id: string; timestamp?: string; referenceId?: string };
export type StreamMessageParams = MessageDelivery & {
  text: string;
  mode?: 'append' | 'replace';
  state?: 'generating' | 'complete' | 'suggesting' | 'finished';
  contentType?: 'text' | 'markdown';
  index?: number;
  streamId?: string;
};
export type StreamReceipt = MessageReceipt & { remainingLength?: number };
export type MediaUploadPrepare = {
  target?: ActionTarget;
  type: 'image' | 'video' | 'audio' | 'file';
  name: string;
  size: string;
  hashes: { md5: string; sha1: string; headMd5: string };
};
export type MediaUploadSession = {
  id: string;
  blockSize: string;
  parts: { index: number; url: string; size: string }[];
  config: { concurrency: number; retryTimeout: number; retryDelay: number };
};
export type MediaUploadComplete = { target?: ActionTarget; uploadId: string; type: MediaUploadPrepare['type']; name?: string; send?: boolean };
export type MediaReceipt = { fileId: string; uuid?: string; ttl?: number; messageId?: string; url?: string; expiresAt?: number; reused?: boolean };
export type MessageSubscription = {
  templateId?: number;
  customTemplateId?: string;
  allowed: boolean;
  subscriptionId: string;
  subscribedAt?: number;
  updatedAt?: number;
};
export type InteractionDetails = {
  type: 'button' | 'menu' | 'feedback' | 'clear-session' | 'story' | 'model' | 'authorization' | 'authorization-status' | 'unknown';
  buttonId?: string;
  data?: string;
  featureId?: string;
  messageId?: string;
  feedback?: 'like' | 'dislike';
  checked?: boolean;
  action?: string;
  authorization?: { scene?: string; scope?: string };
  context?: Record<string, string>;
  requiresAck: boolean;
  acknowledged: boolean;
};
export type ReceivedMessage = {
  type?: number;
  referenceId?: string;
  replyReferenceId?: string;
  source?: string;
  context?: Record<string, string>;
  card?: { type?: string; name?: string; prompt?: string; fields?: Record<string, unknown> };
  elements?: {
    referenceId?: string;
    userId?: string;
    userName?: string;
    author?: import('./event/base/user').User;
    text?: string;
    content: ReceivedMessage;
    attachments?: import('./event/base/message').MessageMediaItem[];
  }[];
};
export type StandardEventDetails = {
  /** Protocol text before optional adapter sanitization. */
  RawMessageText?: string;
  Target?: ActionTarget;
  Notice?:
    | { type: 'join-request'; request: JoinRequestInfo }
    | { type: 'subscription'; subscriptions: MessageSubscription[] }
    | { type: 'receive-scope'; operatorId: string; mode: string; previousMode: string }
    | { type: 'proactive-messages'; operatorId: string; enabled: boolean; previouslyEnabled: boolean }
    | { type: 'member-role'; operatorId: string; role: string; previousRole: string; adminPermissions?: GuildBotState['adminPermissions'] }
    | { type: 'bot-permissions'; operatorId: string; changes: { permission: string; enabled: boolean }[] }
    | { type: 'message-permission'; enabled: boolean };
  Interaction?: InteractionDetails;
  MessageContent?: ReceivedMessage;
  MessageMentions?: import('./event/base/user').User[];
  FriendSource?: { scene?: number; data?: string; code?: string; unionId?: string };
  EventId?: string;
  OccurredAt?: number;
};

/** Semantic actions used by hooks; adapters translate wire formats. */
export type MessagingActionMap = {
  'media.resource.stats': [{ usage: 'markdown' }, ReturnType<import('../platform/media-gc.js').MediaGC<{ id: string; reference: string }>['stats']>];
  'media.resource.releaseScope': [{ scopeId: string }, boolean];
  'media.resource.renewScope': [{ scopeId: string }, boolean];
  'media.resource.resolve': [{ image: MediaImage; usage: MediaUsage; target?: ActionTarget }, MediaResource];
  'media.resource.upload': [{ type: 'image'; source: MediaSourceInput; usage: MediaUsage; target?: ActionTarget }, MediaResource];
  'media.resource.list': [{ usage: MediaUsage; cursor?: string }, MediaResourcePage];
  'media.resource.delete': [{ resource: MediaResource }, unknown];
  'media.resource.capabilities': [Record<string, never>, MediaCapabilities];
  'menu.get': [Record<string, never>, { menu?: Menu; version: number }];
  'menu.set': [{ menu: Menu }, { version: number }];
  'panel.list': [{ scope: CommandPanelScope; pagination?: PaginationParams }, PaginatedResult<PanelInfo>];
  'panel.create': [PanelCreateParams, { id: string }];
  'panel.get': [{ id: string }, PanelInfo];
  'panel.update': [{ id: string; panel: CommandPanel }, { version: number }];
  'panel.delete': [{ id: string }, unknown];
  'panel.targets.update': [{ id: string; operation: 'add' | 'remove'; userIds?: string[]; guildIds?: string[] }, unknown];
  'me.share': [{ data?: string }, { url: string }];
  'connection.gateway': [Record<string, never>, { url: string }];
  'guild.announcements.list': [{ guildId?: string; pagination?: PaginationParams }, PaginatedResult<GuildAnnouncement>];
  'social.directory': [
    { kind: 'friends' | 'groups'; after?: string },
    { items: { id: string; name?: string; note?: string }[]; next?: string; partial?: boolean }
  ];
  'guild.capabilities': [{ guildId?: string }, { rename: boolean; muteAll?: boolean }];
  'member.voice.mute': [{ guildId: string; userId: string; enable: boolean }, unknown];
  'guild.bot.info': [{ guildId?: string }, GuildBotState];
  'guild.mute.get': [{ guildId?: string }, GuildMuteState];
  'member.kick.batch': [{ guildId?: string; userIds: string[]; blacklist?: boolean }, { status: string; failedBlacklistIds: string[] }];
  'member.blacklist.list': [{ guildId?: string; pagination?: PaginationParams }, PaginatedResult<BlacklistMember>];
  'member.blacklist.update': [{ guildId?: string; operation: 'add' | 'remove'; userIds: string[] }, { failedUserIds: string[] }];
  'member.mute.batch': [{ guildId?: string; members: MemberMuteChange[] }, unknown];
  'request.guild.invitation': [{ flag: string; guildId: string; approve: boolean }, unknown];
  'request.guild.list': [{ guildId?: string; pagination?: PaginationParams }, PaginatedResult<JoinRequestInfo>];
  'request.guild.decide': [JoinRequestDecision, unknown];
  'request.policy.list': [{ pagination?: PaginationParams }, PaginatedResult<JoinPolicyInfo>];
  'request.policy.create': [JoinPolicyCreate, Pick<JoinPolicyInfo, 'id' | 'enabled' | 'expiresAt'>];
  'request.policy.update': [{ id: string } & JoinPolicyUpdate, Pick<JoinPolicyInfo, 'enabled' | 'expiresAt'>];
  'request.policy.delete': [{ id: string }, unknown];
  'request.policy.execute': [{ id: string }, unknown];
  'request.policy.whitelist': [{ id: string; operation: 'add' | 'remove'; userIds: string[] }, Pick<JoinPolicyInfo, 'id' | 'whitelistCount' | 'updatedAt'>];
  'message.typing': [MessageDelivery & { duration?: number }, MessageReceipt];
  'message.stream': [StreamMessageParams, StreamReceipt];
  'media.prepare': [MediaUploadPrepare, MediaUploadSession];
  'media.part.finish': [{ target?: ActionTarget; uploadId: string; index: number; size: string; md5: string }, unknown];
  'media.complete': [MediaUploadComplete, MediaReceipt];
};
export type MessagingActions = {
  [K in keyof MessagingActionMap]: { action: K; payload: { event?: ActionContext; BotId?: string; target?: ActionTarget; params: MessagingActionMap[K][0] } };
}[keyof MessagingActionMap];
