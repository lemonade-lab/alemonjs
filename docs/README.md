# ALemonJS 文档

[项目首页](../README.md) · [English](../README.en.md) · [新版升级说明](./release-notes.md)

## 使用机器人

| 任务 | 从这里开始 |
| --- | --- |
| 创建项目 | [环境安装](./agent-install.md) · [脚手架](../packages-cl/create-alemonjs/README.md) · [CLI](../packages/alemonjs/bin/README.md) |
| 连接平台 | [全部适配器](#平台适配器) · [QQ Bot 入门](../packages/qq-bot/GETTING_STARTED.md) · [OneBot](../packages/onebot/README.md) |
| 管理控制台 | [登录](./console.md#启动与登录) · [角色与权限](./console.md#角色与权限) · [配置迁移](./console.md#配置分文件与迁移) |
| 管理插件 | [安装](./console.md#应用市场与安装记录) · [更新与回退](./console.md#更新与回退) · [运营功能兼容参考](./console-operations.md) |
| 排查问题 | [日志、追踪与账号重连](./console.md#运行诊断与账号重连) · [故障恢复](./console.md#故障恢复) · [QQ Bot 常见问题](../packages/qq-bot/FAQ.md) |

## 开发插件

- **处理消息**　[路由与 Hook](../README.md#核心能力) · [核心包](../packages/alemonjs/README.md) · [会话上下文](../packages/alemonjs/docs/message-context.md) · [离线测试](../packages/alemonjs/docs/testing.md)
- **发送消息**　[平台组合能力](../packages/alemonjs/docs/adapter-combinations.md) · [图片、素材与发送策略](../packages/alemonjs/docs/media.md) · [QQ 消息格式](../packages/qq-bot/MESSAGES.md)
- **扩展应用**　[插件间调用](../packages/alemonjs/docs/expose.md) · [插件前端接入](./console.md#插件前端接入) · [React 组件](../frontends/react-ui/README.md) · [进程扩展](../packages-ex/process/README.md)
- **保存数据**　[文件持久化](./file-persistence.md) · [数据库与缓存](../packages-ex/db/README.md)
- **对接平台**　[适配器 API](./social-api-progress.md) · [QQ Bot 文档目录](../packages/qq-bot/README.md#文档目录) · [CBP v1](../packages/alemonjs/docs/cbp-v1.md) · [协议兼容](../packages/alemonjs/docs/cbp-compatibility.md)

## 平台适配器

以下包名均省略 `@alemonjs/` 前缀。点击包名查看配置与能力边界。

- **QQ** [qq-bot](../packages/qq-bot/README.md) · [icqq](../packages/icqq/README.md) · [onebot](../packages/onebot/README.md) · [milky](../packages/milky/README.md)
- **微信** [wechat](../packages/wechat/README.md) · [wechat-clawbot](../packages/wechat-clawbot/README.md) · [wechat-kf](../packages/wechat-kf/README.md) · [wechat-official](../packages/wechat-official/README.md) · [wecom](../packages/wecom/README.md)
- **协作** [dingtalk](../packages/dingtalk/README.md) · [feishu](../packages/feishu/README.md) · [google-chat](../packages/google-chat/README.md) · [mattermost](../packages/mattermost/README.md) · [slack](../packages/slack/README.md) · [teams](../packages/teams/README.md) · [zulip](../packages/zulip/README.md)
- **社区** [bubble](../packages/bubble/README.md) · [discord](../packages/discord/README.md) · [heybox](../packages/heybox/README.md) · [irc](../packages/irc/README.md) · [kook](../packages/kook/README.md) · [matrix](../packages/matrix/README.md) · [telegram](../packages/telegram/README.md)
- **社交与直播** [douyin](../packages/douyin/README.md) · [douyinbot](../packages/douyinbot/README.md) · [instagram](../packages/instagram/README.md) · [line](../packages/line/README.md) · [messenger](../packages/messenger/README.md) · [twitch](../packages/twitch/README.md) · [whatsapp](../packages/whatsapp/README.md)

## 维护与发布

[本地验收](./console.md#控制台操作与本地验收) · [打包与发布](../README_PUSH.md) · [文件发现维护范围](../packages/alemonjs/docs/file-router-decision.md)

按需查阅控制台实现与测试记录，包括[在线更新与诊断](./console-roadmap.md)、[运行管理](./console-round-two.md)、[资源回收、迁移与恢复](./console-round-three.md)。真实 QQ 双账号收发仍待验收。

<details>
<summary>历史记录与设计资料</summary>

- [控制台验收](./console-acceptance.md) · [界面复审](./console-ux-review.md) · [轻量组件复审](./console-ux-review-lightweight.md)
- [路由归档](../packages/alemonjs/docs/router-roadmap.md) · [路由压测](../packages/alemonjs/docs/api-router-soak.md) · [素材回收压测](../packages/alemonjs/docs/media-gc-benchmark.md)
- [应用前缀设计](../packages/alemonjs/docs/app-command-prefix-design.md) · [研究方向](../packages/alemonjs/docs/research-directions.md) · [复盘方法](../packages/alemonjs/docs/research-retrospective-design.md)

</details>
