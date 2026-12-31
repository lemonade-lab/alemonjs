# @alemonjs/mattermost API 与框架对应

核对范围：当前本地驱动、框架标准动作声明和安装的依赖，核对日期 2026-10-15。这里区分原生 API 可达、框架动作注册和内容/结果真正支持；不把 SDK 导出认定为全部平台 API 已审计。

## 原生入口

Client4，直接引用 SDK 公共类型。

主要入口：createPost/patchPost/getPost、uploadFile、getMyTeams/getMyChannels、频道管理、成员、表情、历史。

依赖版本：`@mattermost/client@11.9.0`, `ws@^8.18.1`, `@mattermost/types@11.9.0`。

通过框架 `useClient<API>(event)` 的点分方法调用会进入 `client.api` 通道，参数必须可跨进程序列化，响应外层为框架 `Result[]`。SDK 需要 Stream、callback、异步迭代器或对象句柄的方法，应在平台进程直接使用 SDK；通用代理不等于所有 SDK 方法可以无损远程调用。

## 内容和语义边界

team_id 与 channel_id 分开；成员操作使用频道 ID。上传先获得 file_ids 再创建帖子；频道管理仍受服务器权限限制。

统一发送兼容 `params.format` 以及 `params.content.text` / `params.content.markdown.content`。模板 ID、结构化 keyboard/media/card 尚未通过新 content 接口映射，明确拒绝而不是丢弃字段；已有按钮/媒体可使用驱动支持的 format 或原生 API。Markdown 在部分驱动中按纯文本发送，不保证平台原生富文本渲染。

查询结果按可用字段整理用户、群、频道等信息并保留原始 value；消息、历史、反应和回执不能仅凭动作名称视为已完整标准化。下方逐动作表明确保留未映射项，完整平台端点覆盖率尚无经过审计的分母。

## 核对来源与验证

- [上游 SDK / 官方接口文档](https://github.com/mattermost/mattermost/tree/master/webapp/platform/client)
- 当前安装依赖的公共声明或 SDK 源码；框架声明位于 `packages/alemonjs/src/types/actions.ts`、`messaging.ts`。
- `yarn test:social` 使用 SDK 注入及本地回调验证，不包含真实账号端到端验证。
- `node scripts/audit-social-apis.mjs` 检查下方表与当前源码是否一致；修改动作后使用 `--write` 更新。

## 原生方法清单

清单中的 `httpOperations` 另记录驱动实际使用的 HTTP 路径模板和方法；动态请求保留 dynamic 标记，不推断为固定端点。

[api-inventory.json](api-inventory.json) 记录当前 API 对象的 634 个可调用方法路径、参数名称和上游声明位置；参数及返回值的详细类型以 SDK 声明为准。这不是平台所有 HTTP 端点的分母，也不保证所有方法都能经过 IPC 代理调用。

<!-- social-api-audit:start -->

## 框架动作逐项核对（自动生成）

本包注册 32 / 123 个标准动作，含连接状态、发送别名与媒体包装。注册数量不能衡量平台 API 覆盖率。

| 框架动作                      | 源码状态             | 对应入口                                                    |
| ----------------------------- | -------------------- | ----------------------------------------------------------- |
| `channel.create`              | 已注册               | client.createChannel                                        |
| `channel.delete`              | 已注册               | client.deleteChannel                                        |
| `channel.info`                | 已注册               | client.getChannel                                           |
| `channel.list`                | 已注册               | client.getMyChannels                                        |
| `channel.update`              | 已注册               | client.patchChannel                                         |
| `connection.status`           | 已注册               | index.ts                                                    |
| `file.send.channel`           | 包装注册，按内容受限 | withMedia → message.send.channel（内容受驱动限制）          |
| `file.send.user`              | 包装注册，按内容受限 | withMedia → message.send.user（内容受驱动限制）             |
| `guild.info`                  | 已注册               | client.getTeam                                              |
| `guild.list`                  | 已注册               | client.getMyTeams                                           |
| `history.list`                | 已注册               | client.getPostsBefore, client.getPosts                      |
| `me.info`                     | 已注册               | client.getMe                                                |
| `media.resource.capabilities` | 已注册               | utils.ts → portable.capabilities                            |
| `media.send`                  | 包装注册，按内容受限 | withMedia → message.send.target（内容受驱动限制）           |
| `media.send.channel`          | 包装注册，按内容受限 | withMedia → message.send.channel（内容受驱动限制）          |
| `media.send.user`             | 包装注册，按内容受限 | withMedia → message.send.user（内容受驱动限制）             |
| `member.kick`                 | 已注册               | client.removeFromChannel                                    |
| `member.list`                 | 已注册               | client.getChannelMembers                                    |
| `message.delete`              | 已注册               | client.deletePost                                           |
| `message.edit`                | 已注册               | client.patchPost                                            |
| `message.get`                 | 已注册               | client.getPost                                              |
| `message.pin`                 | 已注册               | client.pinPost                                              |
| `message.send`                | 已注册               | utils.ts → portable.capabilities                            |
| `message.send.channel`        | 已注册               | utils.ts → portable.capabilities                            |
| `message.send.target`         | 已注册               | utils.ts → portable.capabilities                            |
| `message.send.user`           | 已注册               | utils.ts → portable.capabilities                            |
| `message.unpin`               | 已注册               | client.unpinPost                                            |
| `reaction.add`                | 已注册               | client.addReaction                                          |
| `reaction.list`               | 已注册               | client.getReactionsForPost                                  |
| `reaction.remove`             | 已注册               | client.removeReaction                                       |
| `social.directory`            | 已注册               | client.getProfiles, client.getMyTeams, client.getMyChannels |
| `user.info`                   | 已注册               | client.getUser                                              |

<details>
<summary>未映射的标准动作（91）</summary>

以下动作未找到框架注册，平台原生 API 仍可能支持。

- **audio** `audio.control`、`audio.join`、`audio.leave`、`audio.online`
- **channel** `channel.announce`、`channel.api-permission.list`、`channel.api-permission.request`、`channel.direct-session.open`、`channel.legacy-announcement.remove`、`channel.legacy-announcement.set`、`channel.message-rate.get`
- **connection** `connection.gateway`、`connection.reconnect`
- **forum** `forum.create`、`forum.delete`、`forum.get`、`forum.list`
- **guild** `guild.announcements.list`、`guild.bot.info`、`guild.capabilities`、`guild.leave`、`guild.mute`、`guild.mute.get`、`guild.update`
- **interaction** `interaction.ack`
- **me** `me.friends`、`me.guilds`、`me.share`、`me.threads`
- **media** `media.complete`、`media.part.finish`、`media.prepare`、`media.resource.delete`、`media.resource.list`、`media.resource.releaseScope`、`media.resource.renewScope`、`media.resource.resolve`、`media.resource.stats`、`media.resource.upload`、`media.upload`
- **member** `member.admin`、`member.ban`、`member.blacklist.list`、`member.blacklist.update`、`member.card`、`member.info`、`member.kick.batch`、`member.mute`、`member.mute.batch`、`member.search`、`member.title`、`member.unban`、`member.voice.mute`
- **mention** `mention.get`
- **menu** `menu.get`、`menu.set`
- **message** `message.forward.channel`、`message.forward.user`、`message.intent`、`message.stream`、`message.typing`
- **panel** `panel.create`、`panel.delete`、`panel.get`、`panel.list`、`panel.targets.update`、`panel.update`
- **permission** `permission.get`、`permission.set`
- **request** `request.friend`、`request.guild`、`request.guild.decide`、`request.guild.invitation`、`request.guild.list`、`request.policy.create`、`request.policy.delete`、`request.policy.execute`、`request.policy.list`、`request.policy.update`、`request.policy.whitelist`
- **role** `role.assign`、`role.create`、`role.delete`、`role.list`、`role.remove`、`role.update`
- **schedule** `schedule.create`、`schedule.delete`、`schedule.get`、`schedule.list`、`schedule.update`

</details>

<!-- social-api-audit:end -->
