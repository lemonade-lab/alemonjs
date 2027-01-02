# @alemonjs/messenger

Facebook Messenger 平台适配器。运行环境 Node.js 22.19.0 或更高版本。

## 接入

使用 Facebook Page 和 Page Access Token，申请所需权限并订阅消息；发送遵循 Messenger 消息窗口。

```yaml
messenger:
  account_id: replace-with-page-id
  access_token: replace-with-page-access-token
  app_secret: replace-with-app-secret
  verify_token: replace-with-verify-token
  api_version: v25.0
  callback:
    host: 127.0.0.1
    port: 18116
    path: /events
```

```ts
import { start } from 'alemonjs';
import platform from '@alemonjs/messenger';
start({ platform: [platform] });
```

将 `callback` 监听地址经 HTTPS 反向代理后注册到平台；不同适配器同时运行时必须使用不同端口。

## 已实现范围

私聊消息、postback。

文本、HTTPS/本地媒体和 quick reply 按钮，验证 HMAC 和 Page ID，忽略 echo 消息。其他模板、会话查询和 Graph API 通过原生 request。

`connection.status` 返回当前状态和标准动作的 `capabilities`。未注册动作明确失败，不会静默超时。查询结果保留原始 `value` 并按可用字段映射 UserId / ChannelId / GuildId；分页字段接受框架 Limit / Cursor / Before / After。

逐项 API 入口、框架动作和未映射范围见 [API.md](API.md)。

## 原生 API

通过 `useClient` 获取客户端，使用 `client.api` 调用公开方法。支持点分路径并保留 `this`。参数遵循平台 SDK，接口响应不代表消息已送达。

客户端公开 `request(path, method, body)`；路径相对于固定的平台 API 基址，不接受外部域名或跳转。

## 验证

`yarn test:social` 在框架仓库内离线运行。登录、权限、风控和实际投递需用测试账号另行验证。

## 来源

- [SDK / 平台文档](https://www.postman.com/meta/messenger-platform-api/documentation/iyp204x/messenger-platform-api)
