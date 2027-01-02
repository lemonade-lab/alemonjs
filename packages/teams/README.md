# @alemonjs/teams

Microsoft Teams 平台适配器。运行环境 Node.js 22.19.0 或更高版本。

## 接入

在 Teams 注册机器人和应用，配置 SDK 的 /api/messages HTTPS 接收地址。身份验证和会话记录由 Teams SDK 管理。

```yaml
teams:
  client_id: replace-with-client-id
  client_secret: replace-with-client-secret
  tenant_id: replace-with-tenant-id
  port: 18082
```

```ts
import { start } from 'alemonjs';
import platform from '@alemonjs/teams';
start({ platform: [platform] });
```

## 已实现范围

消息；消息中的提交载荷保留于 value。

支持已知会话发送、回复、HTTPS 附件、Adaptive Card 按钮、编辑/删除和成员查询。direct scope 指 conversation_id；向 user ID 发送需当前进程已见过该私聊。原生 app.api/app.graph 覆盖其他接口。

`connection.status` 返回当前状态和标准动作的 `capabilities`。未注册动作明确失败，不会静默超时。查询结果保留原始 `value` 并按可用字段映射 UserId / ChannelId / GuildId；分页字段接受框架 Limit / Cursor / Before / After。

逐项 API 入口、框架动作和未映射范围见 [API.md](API.md)。

## 原生 API

通过 `useClient` 获取客户端，使用 `client.api` 调用公开方法。支持点分路径并保留 `this`。参数遵循平台 SDK，接口响应不代表消息已送达。

使用的开源 SDK：`@microsoft/teams.apps`；依赖通过 npm 引用，没有复制 SDK 源码。完整平台接口可以从 `SDK` 导出直接使用；适配器未将全部 SDK API 逐个映射成统一动作。

## 验证

`yarn test:social` 在框架仓库内离线运行。登录、权限、风控和实际投递需用测试账号另行验证。

## 来源

- [SDK / 平台文档](https://microsoft.github.io/teams-sdk/)
