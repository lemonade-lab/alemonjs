# @alemonjs/mattermost

Mattermost 平台适配器。运行环境 Node.js 22.19.0 或更高版本。

## 接入

配置 Bot Access Token；HTTP API 和 WebSocket 使用同一服务器，权限由团队/频道成员身份决定。

```yaml
mattermost:
  base_url: https://mattermost.example.com
  token: replace-with-bot-token
```

```ts
import { start } from 'alemonjs';
import platform from '@alemonjs/mattermost';
start({ platform: [platform] });
```

## 已实现范围

消息新增/编辑/删除。

支持 DM、频道消息、媒体上传、编辑/删除/置顶、表情、团队及成员查询。team_id 和 channel_id 不可互换；成员动作使用频道 ID。

`connection.status` 返回当前状态和标准动作的 `capabilities`。未注册动作明确失败，不会静默超时。查询结果保留原始 `value` 并按可用字段映射 UserId / ChannelId / GuildId；分页字段接受框架 Limit / Cursor / Before / After。

逐项 API 入口、框架动作和未映射范围见 [API.md](API.md)。

## 原生 API

通过 `useClient` 获取客户端，使用 `client.api` 调用公开方法。支持点分路径并保留 `this`。参数遵循平台 SDK，接口响应不代表消息已送达。

使用的开源 SDK：`@mattermost/client`；依赖通过 npm 引用，没有复制 SDK 源码。完整平台接口可以从 `SDK` 导出直接使用；适配器未将全部 SDK API 逐个映射成统一动作。

## 验证

`yarn test:social` 在框架仓库内离线运行。登录、权限、风控和实际投递需用测试账号另行验证。

## 来源

- [SDK / 平台文档](https://github.com/mattermost/mattermost/tree/master/webapp/platform/client)
