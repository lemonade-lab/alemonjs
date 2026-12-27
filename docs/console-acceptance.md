# ALemonJS 控制台验收记录

本轮使用 macOS、Node.js 22.22.3 和本地构建的控制台。机器人配置、素材、登录会话及测试插件均与正式环境分离。Chrome 通过控制台登录页连接 Koa，核心与 OneBot 或 Milky 适配器分别在独立进程运行，通过 IPC 转发框架消息。平台远端由回环地址上的 WebSocket 和 HTTP 服务模拟。

## 事件响应

两个适配器分别接入两个测试插件，向同一群连续投递四次不同成员的入群事件。按每个事件的追踪结束状态、协议端实际收到的群 ID、文本和插件调用顺序验收。

| 规则状态 | 群消息数 | 插件调用数 | 结束状态 |
| --- | ---: | ---: | --- |
| 启用并阻止传递 | 1 | 0 | consumed |
| 启用并继续传递 | 1 | 2 | completed |
| 空消息并阻止传递 | 0 | 0 | consumed |
| 停用规则 | 0 | 2 | completed |

首轮 OneBot 收到成员事件后停止了插件分发，但平台端没有收到欢迎消息。修复了 OneBot 和 Milky 的成员事件群发送路径。Milky 的成员进退事件标识现在包含方向和用户 ID，避免同时入群的不同成员被去重。网页模拟对话也会应用同一套消息事件规则，模拟发送不经过平台。

## 控制台覆盖范围

桌面与 375 × 812 视口均逐页访问 16 个入口。桌面巡检未观察到页面脚本异常，手机巡检未检测到整页横向溢出。以下区分浏览器交互和自动化接口验证。

| 页面 | 验证内容 |
| --- | --- |
| 运行概览、性能监控 | 浏览器读取实际 Node.js CPU、内存、趋势、事件循环延迟及测试机器人连接状态 |
| 应用管理、应用市场、安装记录 | 浏览器读取官网目录 22 项及一个 Git 插件的 9 个版本选项。接口测试用本地 Git 插件验证启停、安装、更新、故障恢复、回退和卸载 |
| 好友管理、群聊管理、申请管理 | 网页查询好友、群及成员，模拟端核对禁言目标、600 秒时长及好友申请同意参数 |
| 事件响应、指令中心、帮助菜单、素材库 | 浏览器保存四种传递状态、自定义指令、自动帮助及上传 PNG。协议端收到指令回复和含该指令的帮助目录 |
| 自动化工作流 | 浏览器模拟条件分支、保存并启用消息任务，模拟平台发送 /问候 后收到正确分支的回复 |
| 模拟对话、事件追踪 | 对比接管消息的模拟和实际处理结果，核对回复成功回执和静默拦截。自动测试验证模拟时无平台发送 |
| 框架配置、登录及退出 | 验证码登录、语言设置写入临时 YAML、切换页面后重新读取、退出回到登录页 |

本轮未向真实账号发消息或执行管理操作，未安装官网第三方代码。平台实际授权、账号风控、所有版本及各平台的完整兼容性仍需在目标环境确认。

## 复测

在仓库根目录执行。协议测试需要三个包都已构建，使用系统分配的本地端口和临时配置。

~~~sh
yarn workspace alemonjs build
yarn workspace @alemonjs/core-frontend build
yarn workspace @alemonjs/onebot build
yarn workspace @alemonjs/milky build
node packages/alemonjs/tests/console-platform.integration.mjs
node --test packages/alemonjs/tests/console*.test.mjs
node packages/onebot/tests/ws.integration.mjs
~~~

本轮核心测试 209 项、Markdown 89 项、社交平台 87 项、成员事件协议 2 项，合计 387 项通过。另行运行的 OneBot WebSocket 集成脚本通过。Markdown 用例依赖 TypeScript 源码加载器，使用项目的 `node --import tsx --test packages/alemonjs/tests/markdown*.test.mjs` 单独执行，不与核心测试重复计数。
