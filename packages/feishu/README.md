# @alemonjs/feishu

飞书 / Lark 平台适配器。运行环境 Node.js 22.19.0 或更高版本。

## 接入

长连接应用；订阅 im.message.receive_v1 和需要的卡片/成员事件，申请 IM 收发及群管理权限。domain=lark 使用国际版。

```yaml
feishu:
  app_id: replace-with-app-id
  app_secret: replace-with-app-secret
  # domain: lark
  # bot_id: bot-open-id
```

```ts
import { start } from 'alemonjs';
import platform from '@alemonjs/feishu';
start({ platform: [platform] });
```

## 已实现范围

消息、卡片交互、成员进出。

支持文本、图片上传、文件上传、Opus 音频及按钮卡片。视频按文件发送；音频输入必须已是 Opus。使用 OpenID 主动发私聊，chat_id 发群聊。

`media.upload` 返回可复用的 `fileId`（image_key / file_key），可传给 `media.send*` 再发送，避免重复上传。表情移除会查找当前应用自己的 reaction_id。

`connection.status` 返回当前状态和标准动作的 `capabilities`。未注册动作明确失败，不会静默超时。查询结果保留原始 `value` 并按可用字段映射 UserId / ChannelId / GuildId；分页字段接受框架 Limit / Cursor / Before / After。

逐项 API 入口、框架动作和未映射范围见 [API.md](API.md)。

## 原生 API

通过 `useClient` 获取客户端，使用 `client.api` 调用公开方法。支持点分路径并保留 `this`。参数遵循平台 SDK，接口响应不代表消息已送达。

使用的开源 SDK：`@larksuiteoapi/node-sdk`；依赖通过 npm 引用，没有复制 SDK 源码。完整平台接口可以从 `SDK` 导出直接使用；适配器未将全部 SDK API 逐个映射成统一动作。

## 验证

`yarn test:social` 在框架仓库内离线运行。登录、权限、风控和实际投递需用测试账号另行验证。

## 来源

- [SDK / 平台文档](https://github.com/larksuite/node-sdk)
