# @alemonjs/twitch API 与框架对应

核对范围：当前本地驱动、框架标准动作声明和安装的依赖，核对日期 2026-10-15。这里区分原生 API 可达、框架动作注册和内容/结果真正支持；不把 SDK 导出认定为全部平台 API 已审计。

## 原生入口

包含类型化 api、chat、可选 events 三个客户端。

主要入口：api.chat/users/channels/moderation/whispers、chat、EventSub。

依赖版本：`@twurple/chat@8.2.0`, `@twurple/auth@8.2.0`, `@twurple/api@8.2.0`, `@twurple/eventsub-ws@8.2.0`。

通过框架 `useClient<API>(event)` 的点分方法调用会进入 `client.api` 通道，参数必须可跨进程序列化，响应外层为框架 `Result[]`。SDK 需要 Stream、callback、异步迭代器或对象句柄的方法，应在平台进程直接使用 SDK；通用代理不等于所有 SDK 方法可以无损远程调用。

## 内容和语义边界

频道配置用 login，发送使用 broadcaster ID；检查 isSent。whisper 返回 accepted 而不编造消息 ID。静态令牌不自动刷新。

统一发送兼容 `params.format` 以及 `params.content.text` / `params.content.markdown.content`。模板 ID、结构化 keyboard/media/card 尚未通过新 content 接口映射，明确拒绝而不是丢弃字段；已有按钮/媒体可使用驱动支持的 format 或原生 API。Markdown 在部分驱动中按纯文本发送，不保证平台原生富文本渲染。

查询结果按可用字段整理用户、群、频道等信息并保留原始 value；消息、历史、反应和回执不能仅凭动作名称视为已完整标准化。下方逐动作表明确保留未映射项，完整平台端点覆盖率尚无经过审计的分母。

## 核对来源与验证

- [上游 SDK / 官方接口文档](https://twurple.js.org/)
- 当前安装依赖的公共声明或 SDK 源码；框架声明位于 `packages/alemonjs/src/types/actions.ts`、`messaging.ts`。
- `yarn test:social` 使用 SDK 注入及本地回调验证，不包含真实账号端到端验证。
- `node scripts/audit-social-apis.mjs` 检查下方表与当前源码是否一致；修改动作后使用 `--write` 更新。

## 原生方法清单

清单中的 `httpOperations` 另记录驱动实际使用的 HTTP 路径模板和方法；动态请求保留 dynamic 标记，不推断为固定端点。

[api-inventory.json](api-inventory.json) 记录当前 API 对象的 509 个可调用方法路径、参数名称和上游声明位置；参数及返回值的详细类型以 SDK 声明为准。这不是平台所有 HTTP 端点的分母，也不保证所有方法都能经过 IPC 代理调用。

<!-- social-api-audit:start -->

## 框架动作逐项核对（自动生成）

本包注册 14 / 123 个标准动作，含连接状态、发送别名与媒体包装。注册数量不能衡量平台 API 覆盖率。

| 框架动作                      | 源码状态 | 对应入口                          |
| ----------------------------- | -------- | --------------------------------- |
| `channel.info`                | 已注册   | api.channels.getChannelInfoById   |
| `connection.status`           | 已注册   | index.ts                          |
| `me.info`                     | 已注册   | api.users.getUserById             |
| `media.resource.capabilities` | 已注册   | utils.ts → portable.capabilities  |
| `member.ban`                  | 已注册   | api.moderation.banUser            |
| `member.list`                 | 已注册   | api.chat.getChatters              |
| `member.unban`                | 已注册   | api.moderation.unbanUser          |
| `message.delete`              | 已注册   | api.moderation.deleteChatMessages |
| `message.send`                | 已注册   | utils.ts → portable.capabilities  |
| `message.send.channel`        | 已注册   | utils.ts → portable.capabilities  |
| `message.send.target`         | 已注册   | utils.ts → portable.capabilities  |
| `message.send.user`           | 已注册   | utils.ts → portable.capabilities  |
| `social.directory`            | 已注册   | api.users.getUsersByNames         |
| `user.info`                   | 已注册   | api.users.getUserById             |

<details>
<summary>未映射的标准动作（109）</summary>

以下动作未找到框架注册，平台原生 API 仍可能支持。

- **audio** `audio.control`、`audio.join`、`audio.leave`、`audio.online`
- **channel** `channel.announce`、`channel.api-permission.list`、`channel.api-permission.request`、`channel.create`、`channel.delete`、`channel.direct-session.open`、`channel.legacy-announcement.remove`、`channel.legacy-announcement.set`、`channel.list`、`channel.message-rate.get`、`channel.update`
- **connection** `connection.gateway`、`connection.reconnect`
- **file** `file.send.channel`、`file.send.user`
- **forum** `forum.create`、`forum.delete`、`forum.get`、`forum.list`
- **guild** `guild.announcements.list`、`guild.bot.info`、`guild.capabilities`、`guild.info`、`guild.leave`、`guild.list`、`guild.mute`、`guild.mute.get`、`guild.update`
- **history** `history.list`
- **interaction** `interaction.ack`
- **me** `me.friends`、`me.guilds`、`me.share`、`me.threads`
- **media** `media.complete`、`media.part.finish`、`media.prepare`、`media.resource.delete`、`media.resource.list`、`media.resource.releaseScope`、`media.resource.renewScope`、`media.resource.resolve`、`media.resource.stats`、`media.resource.upload`、`media.send`、`media.send.channel`、`media.send.user`、`media.upload`
- **member** `member.admin`、`member.blacklist.list`、`member.blacklist.update`、`member.card`、`member.info`、`member.kick`、`member.kick.batch`、`member.mute`、`member.mute.batch`、`member.search`、`member.title`、`member.voice.mute`
- **mention** `mention.get`
- **menu** `menu.get`、`menu.set`
- **message** `message.edit`、`message.forward.channel`、`message.forward.user`、`message.get`、`message.intent`、`message.pin`、`message.stream`、`message.typing`、`message.unpin`
- **panel** `panel.create`、`panel.delete`、`panel.get`、`panel.list`、`panel.targets.update`、`panel.update`
- **permission** `permission.get`、`permission.set`
- **reaction** `reaction.add`、`reaction.list`、`reaction.remove`
- **request** `request.friend`、`request.guild`、`request.guild.decide`、`request.guild.invitation`、`request.guild.list`、`request.policy.create`、`request.policy.delete`、`request.policy.execute`、`request.policy.list`、`request.policy.update`、`request.policy.whitelist`
- **role** `role.assign`、`role.create`、`role.delete`、`role.list`、`role.remove`、`role.update`
- **schedule** `schedule.create`、`schedule.delete`、`schedule.get`、`schedule.list`、`schedule.update`

</details>

<!-- social-api-audit:end -->
