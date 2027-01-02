# ALemonJS

<p align="center">
  <a href="https://alemonjs.com">Website</a>
  ·
  <a href="./README.en.md">English</a>
  ·
  <a href="https://www.npmjs.com/package/alemonjs">npm</a>
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/alemonjs">
    <img src="https://img.shields.io/npm/v/alemonjs.svg" alt="npm version">
  </a>
  <a href="https://github.com/lemonade-lab/alemonjs/blob/main/LICENSE">
    <img src="https://img.shields.io/npm/l/alemonjs.svg" alt="license">
  </a>
</p>

ALemonJS 是 Node.js 聊天机器人框架。用控制台管理插件、排查连接问题，用 Router、Hook 和 Format 编写消息处理逻辑。

[文档首页](./docs/README.md) · [控制台](./docs/console.md) · [消息组合](./packages/alemonjs/docs/adapter-combinations.md) · [离线测试](./packages/alemonjs/docs/testing.md)

## 快速开始

需要 Node.js 22.19.0 或更高版本。安装 Node.js、Yarn 及 Agent 自动安装步骤见 [安装指南](./docs/agent-install.md)。先完成环境准备，再在项目父目录执行：

```bash
npm create alemonjs@latest --yes
cd alemonjs
yarn install
yarn dev
```

已有机器人请先备份 YAML、同名 `.console` 目录和插件数据，再按[更新与回退](./docs/console.md#更新与回退)操作。

## 核心能力

### 声明式路由

- 支持前缀匹配、精确匹配、嵌套路由与懒加载
- 适合命令型机器人、菜单型交互和模块化业务组织

```ts
import { defineChildren, Router } from 'alemonjs';

const router = Router.create({
  events: ['message.create', 'private.message.create']
});

const app = router.group(
  {
    routeText: {
      prefixes: ['/', '#', '＃', '!', '！'],
      stripPrefix: true,
      allowBare: true
    },
    keyPolicy: {
      maxWords: 2
    }
  },
  () => import('@src/response/mw')
);

app.use(['帮助'], () => import('@src/response/help'));

export default defineChildren({
  async register() {
    return {
      responseRouter: app.define
    };
  }
});
```

### Hook 系统

| Hook                                     | 用途                                  |
| ---------------------------------------- | ------------------------------------- |
| `useMessage`                             | 发送文本、图片、按钮、Markdown 等消息 |
| `useMention`                             | 获取 @ 提及用户                       |
| `useSubscribe`                           | 处理跨阶段订阅与等待回复              |
| `useChannel` / `useGuild` / `useMember`  | 频道、群组、成员相关操作              |
| `usePermission` / `useRole` / `useUser`  | 权限、角色、用户能力                  |
| `useHistory` / `useMedia` / `useRequest` | 历史消息、媒体、请求处理              |
| `useClient` / `useMe` / `useEvent`       | 客户端、当前机器人、事件上下文        |

`useMe().isAtMe()` 可用于判断当前消息是否 @ 了机器人：

```ts
const [me] = useMe();

if (me.isAtMe()) {
  // 处理 @ 机器人的消息
}
```

### 消息组合

下面的处理器只响应群聊或私聊中的 `/hello`。其他消息继续传递。

```ts
import { Format, useEvent, useMessage } from 'alemonjs';

export default async () => {
  const [event, next] = useEvent({
    selects: ['message.create', 'private.message.create'],
    exact: '/hello'
  });

  if (!event.match.selects || !event.match.exact) {
    next();
    return;
  }

  const [message] = useMessage();
  const format = Format.create();

  format.addText('Hello!');
  format.addImage('https://alemonjs.com/me.png');
  format.addButtonGroup(Format.createButtonGroup().addButton('帮助', '/帮助'));

  await message.send({ format });
};
```

支持文本、图片、按钮组、Markdown、@提及、链接、附件、音视频等消息结构。

请另外注册 `/帮助` 指令。部分适配器会把按钮显示为文字，或分开发送图片与正文。需要保留交互时，先用 `message.inspect(format, { strategy: 'strict' })` 检查已知限制，发送时也指定同一策略。详见[发送策略](./packages/alemonjs/docs/media.md#默认发送与可选策略)。

## 软件包

[核心包](./packages/alemonjs/README.md) · [平台适配器](./docs/README.md#平台适配器) · [数据库](./packages-ex/db/README.md) · [脚手架](./packages-cl/create-alemonjs/README.md)

## 生态

| Project                                                                   | Description            |
| ------------------------------------------------------------------------- | ---------------------- |
| [`lvyjs`](https://github.com/lemonade-lab/lvyjs/tree/main/packages/lvyjs) | Node.js 开发与打包工具 |
| [`jsxp`](https://github.com/lemonade-lab/lvyjs/tree/main/packages/jsxp)   | 截图工具               |
| [`alemonre`](https://github.com/lemonade-lab/alemonapp)                   | 手机端                 |
| [`alemonx`](https://github.com/lemonade-lab/alemonx)                      | 开发运维工作台         |

## 仓库结构

```text
packages/      核心包与平台适配器
packages-ex/   扩展能力
packages-cl/   脚手架
frontends/     前端与桌面相关界面
```

## 参与贡献

欢迎提交 issue、讨论与 PR。

修改会话、游标、通知队列或配置写入前，请查阅[文件持久化缺陷记录与回归检查](./docs/file-persistence.md)。

<a href="https://github.com/lemonade-lab/alemonjs/graphs/contributors">
  <img src="https://contrib.rocks/image?repo=lemonade-lab/alemonjs" alt="contributors" />
</a>
