# ALemonJS 2.1.154 升级说明

`alemonc publish --no-tag` 只推送产物分支。连续发布时会同时参考已有版本标签和产物分支的版本号。默认发布方式不变，详见 [CLI 发布说明](../packages/alemonjs/bin/README.md#publish--智能发布当前包)。

新项目模板的发布工作流在 `main` 分支手动触发，通过 `npm run release` 更新 `release` 分支。已有项目升级框架不会自动改写工作流。

# ALemonJS 2.1.153 升级说明

修复首次读取配置或保存空对象时创建空 YAML 文件的问题。首次写入有效配置项时才创建文件。已有文件仍可清空，更新分文件无需补建主文件。仅需升级核心包，无需迁移数据。详见[配置分文件与迁移](./console.md#配置分文件与迁移)。

# ALemonJS 2.1.152 升级说明

| 包 | 上一版 | 目标版本 |
| --- | --- | --- |
| alemonjs | 2.1.151 | 2.1.152 |
| @alemonjs/discord | 2.1.29 | 2.1.30 |
| @alemonjs/telegram | 2.1.19 | 2.1.20 |
| @alemonjs/onebot | 2.1.25 | 2.1.26 |
| @alemonjs/qq-bot | 2.1.65 | 2.1.66 |

核心新增运行和调度摘要、机器人权限查询、成员禁言截止时间及引用消息查询。成员列表默认结构不变，按需传入 includeDetails。详见[群管理与监控 Hook](../packages/alemonjs/README.md#群管理和运行监控-hook)。

Discord 开始接收回复消息，Telegram 提供同会话引用，OneBot 统一回复编号，QQ WebSocket 增加实测心跳延迟。先升级核心，再升级使用中的适配器并重启。无需迁移数据库。回退时先停用依赖新 Hook 的插件或恢复对应旧版，再按上表还原依赖。已完成本地模拟测试，真实平台权限和网络表现需按账号验收。

# ALemonJS 2.1.151 升级说明

控制台随核心包发布。适配器独立升级，按所用平台选择安装。维护者请查看[发布清单](../README_PUSH.md)。

<details>
<summary>本次发布范围与版本</summary>

| 包 | 上一版 | 目标版本 |
| --- | --- | --- |
| alemonjs | 2.1.150 | 2.1.151 |
| @alemonjs/discord | 2.1.28 | 2.1.29 |
| @alemonjs/douyin | 2.1.3 | 2.1.4 |
| @alemonjs/feishu | 2.1.0 | 2.1.1 |
| @alemonjs/google-chat | 2.1.0 | 2.1.1 |
| @alemonjs/heybox | 2.1.1 | 2.1.2 |
| @alemonjs/icqq | 2.1.1 | 2.1.2 |
| @alemonjs/irc | 2.1.1 | 2.1.2 |
| @alemonjs/kook | 2.1.16 | 2.1.17 |
| @alemonjs/line | 2.1.0 | 2.1.1 |
| @alemonjs/matrix | 2.1.1 | 2.1.2 |
| @alemonjs/mattermost | 2.1.1 | 2.1.2 |
| @alemonjs/milky | 2.1.2 | 2.1.3 |
| @alemonjs/onebot | 2.1.24 | 2.1.25 |
| @alemonjs/qq-bot | 2.1.64 | 2.1.65 |
| @alemonjs/slack | 2.1.1 | 2.1.2 |
| @alemonjs/telegram | 2.1.18 | 2.1.19 |
| @alemonjs/twitch | 2.1.1 | 2.1.2 |
| @alemonjs/wechat | 2.1.2 | 2.1.3 |
| @alemonjs/wechat-official | 2.1.1 | 2.1.2 |
| @alemonjs/zulip | 2.1.1 | 2.1.2 |

</details>

## 已有机器人怎么升级

1. 记录当前核心包、适配器和插件版本，备份主 YAML、拆分配置、同名 `.console` 目录、插件数据和数据库。确认备份可以恢复。
2. 在独立环境按原包管理方式更新依赖。更新核心包或适配器后重启机器人，核对启动日志、控制台登录、插件状态和平台连接。
3. 用测试会话验证接收、匹配和回复。需要图片与按钮时按[平台能力表](../packages/alemonjs/docs/adapter-combinations.md)核对实际展示。登录成功、心跳正常和消息送达要分别确认。
4. 出现异常时停止继续升级。核心包与适配器按原锁文件恢复依赖并重启。插件按[更新与回退](./console.md#更新与回退)处理，发生数据迁移时先核验数据兼容性。

## 哪些变化需要关注

| 使用场景 | 变化与操作 |
| --- | --- |
| 更新单个插件 | 支持的插件可独立重载。先检查更新来源和数据兼容性。自建连接、监听器等需由插件登记或释放，详见[生命周期](../packages/alemonjs/README.md#应用包热插拔与热更新)。 |
| 管理后台 | 系统管理与运营页面分开。旧规则和工作流继续执行。编辑、社交管理等入口取决于已安装应用，见[运营功能](./console-operations.md)。 |
| 接入管理页面 | 旧静态管理令牌已移除。检查[角色和应用授权](./console.md#角色与权限)，服务端按[插件前端接入](./console.md#插件前端接入)校验会话。 |
| 处理故障 | 可按消息追踪关联日志、检查任务与告警。外部守护需主动启用，安全模式仅供[本机修复](./console.md#故障恢复)。 |
| 多账号与消息 | 检查 [QQ Bot 多账号](../packages/qq-bot/README.md)和 [OneBot 12](../packages/onebot/README.md)的账号路由。发送前可[预检素材和组合](../packages/alemonjs/docs/media.md#读取限制和预判)。 |
| 开发新插件 | 优先显式注册。旧版消息和 HTTP 文件发现保持兼容，见[维护决策](../packages/alemonjs/docs/file-router-decision.md)。 |

## 验收边界

本地模拟可检查账号隔离、重连与收发记录。真实 QQ 双账号仍待验收。后续需在获准的测试会话中确认一个账号断线、重连并恢复双向消息期间，另一个账号可持续收发。记录版本、时间和结果，凭据与消息原文不写入发布材料。
