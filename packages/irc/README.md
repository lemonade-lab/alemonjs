# @alemonjs/irc

IRCv3 平台适配器。运行环境 Node.js 22.19.0 或更高版本。

## 接入

IRC 网络，默认 TLS；支持配置 SASL account 和服务器 password。网络各自决定可协商的 IRCv3 能力。

```yaml
irc:
  host: irc.example.com
  port: 6697
  tls: true
  nick: AlemonBot
  channels: ['#alemon']
  # account:
  #   account: bot-account
  #   password: replace-with-sasl-password
```

```ts
import { start } from 'alemonjs';
import platform from '@alemonjs/irc';
start({ platform: [platform] });
```

## 已实现范围

频道/私聊消息、加入/离开。

文本、JOIN/PART、KICK、MODE、TOPIC。返回 queued 表示写入发送队列，IRC 没有强制送达 ACK。文件/音视频、编辑和撤回无统一标准，不能假报支持。

`connection.status` 返回当前状态和标准动作的 `capabilities`。未注册动作明确失败，不会静默超时。查询结果保留原始 `value` 并按可用字段映射 UserId / ChannelId / GuildId；分页字段接受框架 Limit / Cursor / Before / After。

逐项 API 入口、框架动作和未映射范围见 [API.md](API.md)。

## 原生 API

通过 `useClient` 获取客户端，使用 `client.api` 调用公开方法。支持点分路径并保留 `this`。参数遵循平台 SDK，接口响应不代表消息已送达。

使用的开源 SDK：`irc-framework`；依赖通过 npm 引用，没有复制 SDK 源码。完整平台接口可以从 `SDK` 导出直接使用；适配器未将全部 SDK API 逐个映射成统一动作。

## 验证

`yarn test:social` 在框架仓库内离线运行。登录、权限、风控和实际投递需用测试账号另行验证。

## 来源

- [SDK / 平台文档](https://github.com/kiwiirc/irc-framework)
