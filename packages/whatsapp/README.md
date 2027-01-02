# @alemonjs/whatsapp

WhatsApp 平台适配器。运行环境 Node.js 22.19.0 或更高版本。

## 接入

使用 WhatsApp Cloud API / Business Platform，订阅对应 WABA 的消息。个人 WhatsApp Web 接入不在本包范围；发送受会话窗口、模板和账号权限约束。

```yaml
whatsapp:
  phone_number_id: replace-with-phone-number-id
  access_token: replace-with-access-token
  app_secret: replace-with-app-secret
  verify_token: replace-with-verify-token
  api_version: v25.0
  callback:
    host: 127.0.0.1
    port: 18115
    path: /events
```

```ts
import { start } from 'alemonjs';
import platform from '@alemonjs/whatsapp';
start({ platform: [platform] });
```

将 `callback` 监听地址经 HTTPS 反向代理后注册到平台；不同适配器同时运行时必须使用不同端口。

## 已实现范围

客户私聊消息及消息中的按钮/列表载荷。

文本、图片/音频/视频/文件与 reaction；支持 HTTPS 来源或上传本地/base64 媒体后用返回 ID 发送。支持最多 3 个回复按钮。验证 Meta HMAC、校验 phone_number_id。模板及其他复杂消息通过原生 Graph request。

`connection.status` 返回当前状态和标准动作的 `capabilities`。未注册动作明确失败，不会静默超时。查询结果保留原始 `value` 并按可用字段映射 UserId / ChannelId / GuildId；分页字段接受框架 Limit / Cursor / Before / After。

逐项 API 入口、框架动作和未映射范围见 [API.md](API.md)。

## 原生 API

通过 `useClient` 获取客户端，使用 `client.api` 调用公开方法。支持点分路径并保留 `this`。参数遵循平台 SDK，接口响应不代表消息已送达。

客户端公开 `request(path, method, body)`；路径相对于固定的平台 API 基址，不接受外部域名或跳转。

## 验证

`yarn test:social` 在框架仓库内离线运行。登录、权限、风控和实际投递需用测试账号另行验证。

## 来源

- [SDK / 平台文档](https://www.postman.com/meta/whatsapp-business-platform/documentation/wlk6lh4/whatsapp-cloud-api)
