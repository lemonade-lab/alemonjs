# ALemonJS

<p align="center">
  <a href="https://alemonjs.com">Website</a>
  ·
  <a href="./README.md">中文</a>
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

ALemonJS is a Node.js chatbot framework. Use the console to manage plugins and diagnose connections. Build handlers with Router, Hooks and Format.

[Guides in Chinese](./docs/README.md) · [Console](./docs/console.md) · [Message compatibility](./packages/alemonjs/docs/adapter-combinations.md) · [Testing](./packages/alemonjs/docs/testing.md) · [Upgrade notes (Chinese)](./docs/release-notes.md)

## Quick Start

Requires Node.js 22.19.0 or later. See the [installation guide for agents (Chinese)](./docs/agent-install.md) for Node.js and Yarn setup. After preparing the environment, run in the parent directory of your new project:

```bash
npm create alemonjs@latest --yes
cd alemonjs
yarn install
yarn dev
```

For an existing bot, back up its YAML, adjacent `.console` directory and plugin data before upgrading. See [plugin reload and rollback](./docs/console.md#更新与回退).

## Core Capabilities

### Declarative Router

- Supports prefix matching, exact matching, nested groups, and lazy handlers
- Works well for command bots, menu-driven interactions, and modular applications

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

app.use(['help'], () => import('@src/response/help'));

export default defineChildren({
  async register() {
    return {
      responseRouter: app.define
    };
  }
});
```

### Hook System

| Hook                                     | Purpose                                             |
| ---------------------------------------- | --------------------------------------------------- |
| `useMessage`                             | Send text, image, button, and markdown messages     |
| `useMention`                             | Read and filter mentions                            |
| `useSubscribe`                           | Handle cross-stage subscriptions and replies        |
| `useChannel` / `useGuild` / `useMember`  | Channel, guild, and member operations               |
| `usePermission` / `useRole` / `useUser`  | Permission, role, and user access                   |
| `useHistory` / `useMedia` / `useRequest` | History, media, and request handling                |
| `useClient` / `useMe` / `useEvent`       | Client access, current bot state, and event context |

Use `useMe().isAtMe()` to check whether the current message mentioned the bot:

```ts
const [me] = useMe();

if (me.isAtMe()) {
  // Handle a message that mentioned the bot.
}
```

### Message Formatting

This handler replies to `/hello` in group and private chats. Other messages pass to the next handler.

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
  format.addButtonGroup(Format.createButtonGroup().addButton('Help', '/help'));

  await message.send({ format });
};
```

Supports text, images, button groups, markdown, mentions, links, attachments, audio, and video payloads.

Register `/help` separately. An adapter may render buttons as text or send the image separately. Use `message.inspect(format)` to check known limits before sending. [Delivery strategies](./packages/alemonjs/docs/media.md)

## Packages


## Ecosystem

| Project                                                                   | Description                  |
| ------------------------------------------------------------------------- | ---------------------------- |
| [`lvyjs`](https://github.com/lemonade-lab/lvyjs/tree/main/packages/lvyjs) | Node.js tooling and bundling |
| [`jsxp`](https://github.com/lemonade-lab/lvyjs/tree/main/packages/jsxp)   | Screenshot tooling           |
| [`alemondesk`](https://github.com/lemonade-lab/alemondesk)                | Desktop product              |
| [`alemongo`](https://github.com/lemonade-lab/alemongo)                    | Server product               |

## Monorepo Layout

```text
packages/      core packages and platform adapters
packages-ex/   extension packages
packages-cl/   scaffolding tools
frontends/     UI and desktop-related frontends
```

## Contributing

Issues, discussions, and pull requests are welcome.

<a href="https://github.com/lemonade-lab/alemonjs/graphs/contributors">
  <img src="https://contrib.rocks/image?repo=lemonade-lab/alemonjs" alt="contributors" />
</a>
