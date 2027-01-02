# @alemonjs/matrix

Matrix 平台适配器。运行环境 Node.js 22.19.0 或更高版本。

## 接入

配置 homeserver、账号访问令牌和已加入的房间。初始同步/历史回填不重新触发业务消息。

```yaml
matrix:
  base_url: https://matrix.example.com
  access_token: replace-with-access-token
  user_id: '@bot:example.com'
  # device_id: bot-device
```

```ts
import { start } from 'alemonjs';
import platform from '@alemonjs/matrix';
start({ platform: [platform] });
```

## 已实现范围

房间消息、撤回、表情回应。

支持房间文本/媒体、回复、编辑、撤回、成员管理及历史。主动目标为 room_id，可用 channel/direct scope。端到端加密未初始化，密文不会冒充文本；加密房间需要持久化 crypto store 并通过原生 SDK 配置。

`connection.status` 返回当前状态和标准动作的 `capabilities`。未注册动作明确失败，不会静默超时。查询结果保留原始 `value` 并按可用字段映射 UserId / ChannelId / GuildId；分页字段接受框架 Limit / Cursor / Before / After。

逐项 API 入口、框架动作和未映射范围见 [API.md](API.md)。

## 原生 API

通过 `useClient` 获取客户端，使用 `client.api` 调用公开方法。支持点分路径并保留 `this`。参数遵循平台 SDK，接口响应不代表消息已送达。

使用的开源 SDK：`matrix-js-sdk`；依赖通过 npm 引用，没有复制 SDK 源码。完整平台接口可以从 `SDK` 导出直接使用；适配器未将全部 SDK API 逐个映射成统一动作。

## 验证

`yarn test:social` 在框架仓库内离线运行。登录、权限、风控和实际投递需用测试账号另行验证。

## 来源

- [SDK / 平台文档](https://github.com/matrix-org/matrix-js-sdk)
