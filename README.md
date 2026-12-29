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

ALemonJS 是支持 30 个平台的 Node.js 聊天机器人框架。可在控制台配置指令和回复，也可用 Router、Hook 和 Format 编写插件。

[文档首页](./docs/README.md) · [控制台](./docs/console.md) · [消息组合](./packages/alemonjs/docs/adapter-combinations.md) · [离线测试](./packages/alemonjs/docs/testing.md)

## 快速开始

安装 Node.js、Yarn 及 Agent 自动安装步骤见 [安装指南](./docs/agent-install.md)。先完成环境准备，再在项目父目录执行：

```bash
npm create alemonjs@latest --yes
cd alemonjs
yarn install
yarn dev
```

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

### 平台适配器

以下包名均省略 `@alemonjs/` 前缀。

- **QQ** [qq-bot](https://www.npmjs.com/package/@alemonjs/qq-bot) · [icqq](https://www.npmjs.com/package/@alemonjs/icqq) · [onebot](https://www.npmjs.com/package/@alemonjs/onebot) · [milky](https://www.npmjs.com/package/@alemonjs/milky)
- **微信** [wechat](https://www.npmjs.com/package/@alemonjs/wechat) · [wechat-clawbot](https://www.npmjs.com/package/@alemonjs/wechat-clawbot) · [wechat-kf](https://www.npmjs.com/package/@alemonjs/wechat-kf) · [wechat-official](https://www.npmjs.com/package/@alemonjs/wechat-official) · [wecom](https://www.npmjs.com/package/@alemonjs/wecom)
- **协作** [dingtalk](https://www.npmjs.com/package/@alemonjs/dingtalk) · [feishu](https://www.npmjs.com/package/@alemonjs/feishu) · [google-chat](https://www.npmjs.com/package/@alemonjs/google-chat) · [mattermost](https://www.npmjs.com/package/@alemonjs/mattermost) · [slack](https://www.npmjs.com/package/@alemonjs/slack) · [teams](https://www.npmjs.com/package/@alemonjs/teams) · [zulip](https://www.npmjs.com/package/@alemonjs/zulip)
- **社区** [bubble](https://www.npmjs.com/package/@alemonjs/bubble) · [discord](https://www.npmjs.com/package/@alemonjs/discord) · [heybox](https://www.npmjs.com/package/@alemonjs/heybox) · [irc](https://www.npmjs.com/package/@alemonjs/irc) · [kook](https://www.npmjs.com/package/@alemonjs/kook) · [matrix](https://www.npmjs.com/package/@alemonjs/matrix) · [telegram](https://www.npmjs.com/package/@alemonjs/telegram)
- **社交与直播** [douyin](https://www.npmjs.com/package/@alemonjs/douyin) · [douyinbot](https://www.npmjs.com/package/@alemonjs/douyinbot) · [instagram](https://www.npmjs.com/package/@alemonjs/instagram) · [line](https://www.npmjs.com/package/@alemonjs/line) · [messenger](https://www.npmjs.com/package/@alemonjs/messenger) · [twitch](https://www.npmjs.com/package/@alemonjs/twitch) · [whatsapp](https://www.npmjs.com/package/@alemonjs/whatsapp)

### 扩展

| Package                                                                | Description        |
| ---------------------------------------------------------------------- | ------------------ |
| [`@alemonjs/db`](https://www.npmjs.com/package/@alemonjs/db)           | 数据库模块         |
| [`@alemonjs/process`](https://www.npmjs.com/package/@alemonjs/process) | 桌面端进程通信模块 |
| [`create-alemonjs`](https://www.npmjs.com/package/create-alemonjs)     | 项目脚手架         |

## 生态

| Project                                                                   | Description            |
| ------------------------------------------------------------------------- | ---------------------- |
| [`lvyjs`](https://github.com/lemonade-lab/lvyjs/tree/main/packages/lvyjs) | Node.js 开发与打包工具 |
| [`jsxp`](https://github.com/lemonade-lab/lvyjs/tree/main/packages/jsxp)   | 截图工具               |
| [`alemondesk`](https://github.com/lemonade-lab/alemondesk)                | 桌面端项目             |
| [`alemongo`](https://github.com/lemonade-lab/alemongo)                    | 服务端项目             |
| [`alemonapp`](https://github.com/lemonade-lab/alemonapp)                  | 手机端项目             |
| [`alemonx`](https://github.com/lemonade-lab/alemonx)                      | Agent 开发运维         |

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
