# 版本变更

## alemonjs 2.2.9 与 30 个平台适配器

核心包优化事件窗口、请求清理、热切换和媒体回收，保留旧插件的路由与事件回调类型兼容。适配器更新依赖，改进连接恢复、消息去重与并发处理。

框架、平台适配器、开发工具和项目模板统一要求 Node.js 22.19.0 或更高版本。升级前请运行 `node --version` 检查运行环境。维护源码时可在仓库根目录执行 `nvm install` 和 `nvm use`。

### HTTP 路由迁移

核心 HTTP 服务、CBP、QQ Bot Webhook 和开发模板已改用 `@koa/router` 16。插件仍通过 `register()` 返回 `koaRouter`，支持单个路由和路由数组。`onHttpError` 的 `kind` 继续使用 `koa-router`。

默认调用 `getRuntimeAppKoaRouters(name)` 或 `listRuntimeAppKoaRouters()` 可取得支持 `get`、`post` 等注册方法的路由实例。仅提供中间件的包装器仍参与 HTTP 分发。需要同时读取包装器时，使用 `getRuntimeAppKoaRouters(name, true)` 或 `listRuntimeAppKoaRouters(true)`，返回值只保证提供分发接口。

自行创建路由的插件应直接声明路由依赖。迁移时安装 `@koa/router`，使用 `import Router, { type RouterContext } from '@koa/router'`，将 `Router.RouterContext` 改为 `RouterContext`。新版自带类型声明。暂未迁移的插件需在自己的依赖中保留 `koa-router`。

### 本次发布版本

| npm 包 | 原版本 | 新版本 |
|---|---|---|
| `alemonjs` | 2.2.8 | 2.2.9 |
| `@alemonjs/bubble` | 2.1.16 | 2.1.17 |
| `@alemonjs/dingtalk` | 2.1.2 | 2.1.3 |
| `@alemonjs/discord` | 2.1.30 | 2.1.31 |
| `@alemonjs/douyin` | 2.1.4 | 2.1.5 |
| `@alemonjs/douyinbot` | 2.1.2 | 2.1.3 |
| `@alemonjs/feishu` | 2.1.2 | 2.1.3 |
| `@alemonjs/google-chat` | 2.1.2 | 2.1.3 |
| `@alemonjs/heybox` | 2.1.3 | 2.1.4 |
| `@alemonjs/icqq` | 2.1.3 | 2.1.4 |
| `@alemonjs/instagram` | 2.1.1 | 2.1.2 |
| `@alemonjs/irc` | 2.1.3 | 2.1.4 |
| `@alemonjs/kook` | 2.1.17 | 2.1.18 |
| `@alemonjs/line` | 2.1.2 | 2.1.3 |
| `@alemonjs/matrix` | 2.1.3 | 2.1.4 |
| `@alemonjs/mattermost` | 2.1.3 | 2.1.4 |
| `@alemonjs/messenger` | 2.1.1 | 2.1.2 |
| `@alemonjs/milky` | 2.1.3 | 2.1.4 |
| `@alemonjs/onebot` | 2.1.27 | 2.1.28 |
| `@alemonjs/qq-bot` | 2.1.66 | 2.1.67 |
| `@alemonjs/slack` | 2.1.3 | 2.1.4 |
| `@alemonjs/teams` | 2.1.1 | 2.1.2 |
| `@alemonjs/telegram` | 2.1.20 | 2.1.21 |
| `@alemonjs/twitch` | 2.1.3 | 2.1.4 |
| `@alemonjs/wechat-clawbot` | 2.1.4 | 2.1.5 |
| `@alemonjs/wechat-kf` | 2.1.3 | 2.1.4 |
| `@alemonjs/wechat-official` | 2.1.3 | 2.1.4 |
| `@alemonjs/wechat` | 2.1.3 | 2.1.4 |
| `@alemonjs/wecom` | 2.1.2 | 2.1.3 |
| `@alemonjs/whatsapp` | 2.1.1 | 2.1.2 |
| `@alemonjs/zulip` | 2.1.3 | 2.1.4 |

## alemonjs 2.2.8、@alemonjs/db 0.0.29 与 18 个平台适配器

核心包优化会话缓存、限流桶过期扫描和本地媒体淘汰。数据库包优化同键更新队列，保留跨键并行和关闭时拒绝等待任务的行为。适配器修复空闲后过期消息被拦截、发送回调同步重入时重复投递的问题。各包独立声明所需依赖，原有接口和配置保持不变。

以下适配器均使用 @alemonjs 作用域。

| 版本 | 适配器 |
| --- | --- |
| 2.1.1 | instagram、messenger、teams、whatsapp |
| 2.1.2 | dingtalk、feishu、google-chat、line |
| 2.1.3 | heybox、icqq、irc、matrix、mattermost、slack、twitch、wechat-kf、wechat-official、zulip |

按需升级已安装的包并重启机器人，无需迁移数据。回退时恢复升级前的依赖版本和锁文件，重新安装并重启。数据库使用本地 SQLite 和 Redis 实例验证，平台使用模拟传输验证，尚未接入真实平台账号。

## alemonjs 2.2.7 与 @alemonjs/onebot 2.1.27

框架新增 observeSentMessages 发送观察接口，供插件按账号、目标会话和平台回执记录机器人发出的消息。useSocial 的 send 方法支持第三个参数传入 replyId。OneBot 群聊和私聊按 v11、v12 协议附加引用。原有两参数发送方式继续可用。

升级时先更新框架，再更新 OneBot 和 Console 并重启机器人。回退时先停用新操作并备份记录，再恢复上一套版本。框架本地回执和 OneBot WebSocket 集成使用模拟平台，本轮未接入真实账号。


自定义事件和指令改用标准插件中间件，按插件顺序执行。移除 `registerPanelRuntime` 和单一接管者限制。请同步升级运营插件。框架的事件开始和结束回调仍会执行。

插件可以在 `koaRouter` 数组中提供专用 Webhook 路由。独立 Router 只能有一条名为 `alemonjs.public-webhook` 的 POST 路由，路径为 `/api/<命名空间>/hooks/:hookId`。包名 `alemonjs-abc` 使用 `abc`，普通包 `abc` 使用 `~abc`。仅就绪、启用且具备 httpApi 能力的插件可接收。安全模式禁用。此路由不使用后台登录会话，插件须自行校验请求凭据、限制请求体并在提交前复查授权。其余 HTTP 路由仍受会话保护。

# ALemonJS 2.2.1 升级说明

控制台在有效期内支持刷新和重新打开时恢复登录。切换账号会撤销同一浏览器中该机器人的旧会话。主动退出、改密或撤权后，页面停留在登录界面。插件更新和迁移前会再次检查管理权限。

升级重启后需重新登录。自建代理须转发 Cookie 和 Set-Cookie，并按机器人隔离。ALemonX 工作台账号隔离需要配套的代理更新，单独升级框架不会更新工作台。详见[控制台登录说明](./console.md#管理登录与密码找回)。

## 2.2.0 升级说明

运营插件接管自定义指令、事件回复、定时任务和 Webhook。核心移除旧执行器及对应的 panel 业务读写接口。使用旧接口的插件需要配套更新。

先备份配置、同名 .console 目录和业务数据库，停止旧实例后一起升级框架与运营插件。管理员分别在自定义指令和事件响应页面点击「识别并迁移」。迁移前旧气泡暂停，迁移后只读取新规则。工作流沿用已有文件并随插件启动。保留旧文件便于回退，验证后可在迁移记录中确认删除。请勿同时启动新旧实例。

## 兼容性检查

- 只使用框架管理面板的项目可以单独升级。使用运营功能的项目应先准备好配套插件 1.0.0 和 Node.js 22.19.0 或更高版本，再切换运行实例。
- `alemonjs/panel` 不再提供旧的规则读写、事件响应、工作流执行和历史订阅接口，包括 `content`、`eventReplies`、`flows`、`previewFlow` 和 `onWorkflowFinished`。旧调用方需迁移到运营插件的公开接口，不能再从框架内部目录加载这些模块。
- 自行实现接管的插件通过 `registerPanelRuntime` 注册事件、指令和 Webhook 处理器，在卸载时调用返回的释放函数。每个运行时只允许一个接管者。普通业务插件无需注册。
- 配置内容为空时不创建缺失的配置文件。已有文件仍允许清空。

## 切换失败时

先停止新实例并保存当前台账，核对已经发出的消息和在途任务。恢复原框架、插件版本和原配置后，仅启动一个实例。旧版调度器不识别新台账，避开已执行任务的触发分钟，禁止直接回滚台账后重跑。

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
