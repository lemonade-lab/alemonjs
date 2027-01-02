# @alemonjs/zulip

Zulip 平台适配器。运行环境 Node.js 22.19.0 或更高版本。

## 接入

创建 Zulip Bot；配置 email、API Key、服务器地址，轮询事件队列接收消息。

```yaml
zulip:
  realm: https://zulip.example.com
  email: bot@example.com
  api_key: replace-with-api-key
  default_topic: AlemonJS
```

```ts
import { start } from 'alemonjs';
import platform from '@alemonjs/zulip';
start({ platform: [platform] });
```

## 已实现范围

私聊/频道消息。

频道发送必须提供 params.topic、原事件 subject 或 default_topic。标准发送为文本/Markdown；上传、额外事件类型及其他 API 使用原生 SDK。队列失效会重新注册，断线期间不保证无损补发。

`connection.status` 返回当前状态和标准动作的 `capabilities`。未注册动作明确失败，不会静默超时。查询结果保留原始 `value` 并按可用字段映射 UserId / ChannelId / GuildId；分页字段接受框架 Limit / Cursor / Before / After。

逐项 API 入口、框架动作和未映射范围见 [API.md](API.md)。

## 原生 API

通过 `useClient` 获取客户端，使用 `client.api` 调用公开方法。支持点分路径并保留 `this`。参数遵循平台 SDK，接口响应不代表消息已送达。

使用的开源 SDK：`zulip-js`；依赖通过 npm 引用，没有复制 SDK 源码。完整平台接口可以从 `SDK` 导出直接使用；适配器未将全部 SDK API 逐个映射成统一动作。

## 验证

`yarn test:social` 在框架仓库内离线运行。登录、权限、风控和实际投递需用测试账号另行验证。

## 来源

- [SDK / 平台文档](https://github.com/zulip/zulip-js)
