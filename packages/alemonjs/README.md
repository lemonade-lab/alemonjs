# [ALemonJS](https://alemonjs.com)

Node.js 聊天机器人框架，要求 Node.js 22.19.0 或更高版本。新插件优先使用显式注册，已有插件可继续使用文件发现。

[应用加载](#应用启用与加载顺序) · [热重载](#应用包热插拔与热更新) · [路由前缀](#router-dsl-前缀空格) · [消息访问范围](#消息访问范围) · [CLI](./bin/README.md)

[图片、素材与发送策略](./docs/media.md) · [跨平台消息组合](./docs/adapter-combinations.md) · [离线测试](./docs/testing.md) · [插件能力与 AI 工具调用](./docs/expose.md)

[完整项目文档](https://github.com/lemonade-lab/alemonjs/blob/main/docs/README.md)

## 从 2.1.x 升级至 2.2.0

使用自定义指令、事件气泡、定时任务或 Webhook 的项目需要配套安装并启用 `alemonjs-console` 1.0.0。只使用框架管理功能的项目无需安装。切换前停掉旧实例，备份实际配置文件、对应的 `.console` 目录和业务数据库。升级后由管理员在「自定义指令」和「事件响应」分别点击「识别并迁移」。旧规则在迁移前暂停，已有工作流随插件启动。避免新旧实例同时连接同一账号。

插件开发者请检查 [2.2.0 接口变更和回退说明](https://github.com/lemonade-lab/alemonjs/blob/main/docs/release-notes.md)。

## 内置应用管理面板

1. 在现有 YAML 配置中指定管理端口，例如 `serverPort: 17117`。仅向可信网络开放该端口。
2. 按原方式启动机器人，打开 [本地控制台](http://127.0.0.1:17117/)，实际地址以启动日志为准。首次使用时，直接在验证登录页点击「获取验证码」，输入机器人终端显示的 8 位验证码。
3. 临时访问有效期 30 分钟。可在「账户与安全」设置 8–32 个字符的固定密码，下次直接用密码登录。忘记密码时点击「切换至验证登录」，用终端验证码进入后重新设置。

已移除环境令牌登录。控制台的运行状态和应用列表接口也需要登录会话。请限制终端和进程日志的访问权限，远程访问使用 HTTPS。升级前同时备份 YAML 文件及同路径追加 `.console` 的目录。插件页面沿用控制台会话，业务路由仍需检查会话与操作权限。

[控制台使用指南与兼容说明](https://github.com/lemonade-lab/alemonjs/blob/main/docs/console.md#启动与登录)

## 应用启用与加载顺序

新配置以模块名作为唯一 key，在模块内部设置启用状态和加载序号：

```yaml
apps:
  '@example/database':
    enabled: true
    order: 10
  '@example/business':
    enabled: true
    order: 20
  '@example/optional':
    enabled: false
    order: 30
```

`enabled` 默认 `true`，`order` 为安全整数，省略时使用声明位置（从 0 开始）。建议所有模块显式填写序号，按 10、20、30 留出插入空间。序号越小越先加载，同序号保持声明顺序。框架等待前一个模块初始化结束再加载下一个；主应用仍先于这些模块加载。序号不代表依赖检查，也不保证失败的模块已就绪。

旧版 `模块名: true/false` 和名称数组仍可读取，后续新增配置统一使用上述模块映射。禁用模块保留序号，桌面管理入口启用、禁用时不会丢失其他模块配置。无效条目警告并跳过，字符串 `"false"` 不会被当作启用。`alemonc add/remove apps` 同步使用模块映射，保留已有模块的序号；精确调整序号请编辑 YAML。

## 应用包热插拔与热更新

在机器人应用进程内调用下列 API，参数是已安装的应用包名，支持 `@scope/name`。

```ts
import { loadAppPackage, reloadAppPackage, unloadAppPackage } from 'alemonjs';

await loadAppPackage('@example/business');
await reloadAppPackage('@example/business'); // 构建产物写入磁盘后调用
await unloadAppPackage('@example/business');
```

这些操作即时生效，重启后仍按 `apps` 配置加载。每次热插拔或重载都会按当前 `apps.order` 更新事件处理顺序。启动时禁用的包也可以手动加载，并按配置插入对应位置。同序号按配置声明顺序，主应用排在最前，未配置的包排在配置项之后并保持首次挂载顺序。同一包的操作按调用顺序执行，重复加载已就绪的包会返回当前应用。卸载会移除框架登记的响应、中间件、HTTP 路由、定时任务、事件订阅、交互上下文和 Expose 注册，并等待 `onDispose` 和旧版 `unMounted` 完成。应用自行创建的连接、原生定时器等资源可用 `trackResource` 登记，未登记的资源需自行在 `onDispose` 中关闭。

热更新和卸载后的重新挂载要求支持 `module.registerHooks` 的 Node.js（22.19.0 或更高版本）及 ESM 应用包。更新会重新加载包内代码，外部依赖沿用进程已有的模块实例。重载期间该应用会短暂停服，已开始执行的请求可以继续。新版在 `onReady` 完成后才开始接收新事件。若新版本初始化失败，API 会抛出错误，应用进入 `failed` 状态；修正文件后可再次加载。调用方负责触发更新，例如在构建成功后由开发工具调用 API。

[控制台更新与回退](https://github.com/lemonade-lab/alemonjs/blob/main/docs/console.md#更新与回退) · [资源登记、切换缓冲与数据迁移](https://github.com/lemonade-lab/alemonjs/blob/main/docs/console-round-three.md)

<details>
<summary>旧版插件兼容参考 · 消息和 HTTP 文件发现</summary>

## 文件约定路由

**消息和 HTTP API 文件发现仅保留旧版插件兼容。** 现有插件无需迁移，默认发现行为和 `alemonjs/router` 入口保持不变。新插件优先使用显式注册。详见[维护范围与设计决策](https://github.com/lemonade-lab/alemonjs/blob/main/packages/alemonjs/docs/file-router-decision.md)。

对于消息路由，应用没有提供 `register` 时，框架继续在 `onCreated` 之后自动扫描入口文件所在目录。已有 `register` 的应用只加载显式注册的内容，即使返回空值也不会自动扫描。消息注册不会关闭 HTTP API 的默认发现。需要同时使用两种路由时，可以直接从框架子路径导入工具。

```ts
import { defineChildren } from 'alemonjs';
import { createFileRouter } from 'alemonjs/router';

export default defineChildren({
  register() {
    return createFileRouter(import.meta.url);
  }
});
```

传入入口文件 URL 或文件路径（例如 `__filename`）。扫描的是运行中的入口所在目录，构建时需保留相对目录结构。工具不会在扫描时执行处理器。

| 递归扫描范围         | 用途                                     |
| -------------------- | ---------------------------------------- |
| `apps/**/res.*`      | 兼容早期响应器                           |
| `response/**/res.*`  | 响应器                                   |
| `response/**/mw.*`   | 当前目录和子目录的中间件，每层只执行一次 |
| `middleware/**/mw.*` | 应用中间件                               |

文件名支持 `res.js`、`mw.auth.ts` 等形式，扩展名为 `js`、`jsx`、`ts` 或 `tsx`，运行环境需支持对应格式。响应器和目录中间件仍按模块的 `default.select`、`default.current` 和具名导出 `regular` 匹配。

同一 `response` 目录中若有多个 `mw.*` 文件，注册时会提示冲突并列出两个文件路径。沿用旧版行为，仅最后注册的文件生效。自动发现保留原扫描顺序，手动传入清单时以清单顺序为准。不同目录的中间件及 `middleware/` 下的应用中间件不受此规则影响。

文件路由和显式路由的 `regular` 对每条消息独立匹配。使用 `g` 或 `y` 时，框架从文本开头开始测试，结束后恢复正则对象原有的 `lastIndex`。未注册文件的阶段会跳过文件树遍历，保留 `next(true)` 的传递行为。

需要筛选文件或混合注册时，可在 `register()` 中使用以下写法。每个阶段先运行显式路由，调用 `next()` 放行后才继续文件链。每次注册时重新发现文件，热重载才能纳入新增的文件。

```ts
import { defineChildren, defineRouter } from 'alemonjs';
import { createFileRouterFromFiles, discoverFiles } from 'alemonjs/router';

export default defineChildren({
  register() {
    const files = discoverFiles(import.meta.url).filter(file => file.kind !== 'middleware');
    return {
      ...createFileRouterFromFiles(files),
      responseRouter: defineRouter([]) // 在这里添加显式路由
    };
  }
});
```

### 自定义扫描目录与文件名

`createFileRouter(entry, options)` 与 `discoverFiles(entry, options)` 接受相同的 `FileRouterOptions`。例如把处理器放在 `features/account/action.login.js`，同级的 `guard.auth.js` 控制该目录及子目录，`guards/guard.js` 作为应用中间件。

```ts
import { defineChildren } from 'alemonjs';
import { createFileRouter, type FileRouterOptions } from 'alemonjs/router';

const options = {
  response: ['features', 'commands'],
  middleware: 'guards',
  responsePattern: /^action(?:\..+)?\.js$/,
  middlewarePattern: /^guard(?:\..+)?\.js$/
} satisfies FileRouterOptions;

export default defineChildren({
  register: () => createFileRouter(import.meta.url, options)
});
```

| 选项                | 默认值                 | 行为                                                                       |
| ------------------- | ---------------------- | -------------------------------------------------------------------------- |
| `response`          | `['apps', 'response']` | 一个或多个响应目录。旧版 `apps` 默认只收响应器，其他响应目录也收局部中间件 |
| `middleware`        | `['middleware']`       | 一个或多个应用中间件目录                                                   |
| `responsePattern`   | 现有 `res.*` 规则      | 匹配含扩展名的文件名                                                       |
| `middlewarePattern` | 现有 `mw.*` 规则       | 同时用于局部和应用中间件                                                   |

- 每个选项单独覆盖默认值。传 `[]` 关闭对应扫描，目录相对于入口文件解析。`.` 表示递归扫描入口所在目录，建议优先指定业务子目录。
- 同一路径只扫描一次，嵌套目录按最具体的配置归类，按配置顺序生成文件清单。目录同时列入两类时，中间件按应用级处理。文件同时命中两个规则时优先作为响应器。
- 正则支持 `g`、`y`。每次匹配后恢复原来的 `lastIndex`。自定义扩展名需由运行环境支持。
- `discoverFiles` 只生成清单。使用 `createFileRouterFromFiles` 时，需在重新注册前刷新清单，才能发现文件增删。

### 执行顺序与热重载

文件清单决定目录首次出现的顺序。执行沿用旧版深度优先规则，每层先运行一次目录中间件，再运行本层响应器，最后依次访问子目录。例如配置 `response: ['commands/sub', 'other', 'commands']` 时，若三个目录各有一个响应器，执行顺序为 `commands`、`commands/sub`、`other`。需要精确控制跨目录优先级时可使用显式路由。

每个路由或文件处理器的 `next` 最多推进一次，以第一次调用的参数为准。函数参数和 `useEvent()[1]` 共用这次放行机会。放行后再抛错仍会通知异常处理器，即使它返回 `'continue'` 也不会再次推进。处理器数组中，返回 `true` 交给下一成员后，之前保存的 `next` 会失效。

外部回调调用保存的 `next` 时，框架会恢复原消息的运行环境和挂载快照。订阅继续沿用旧规则，`next()` 仅恢复订阅，`next(true, ...flags)` 才推进并传递其余标记。

处理消息时，框架记录当时可用的应用实例。若插件在消息处理中重载或卸载，已进入的处理器可自行结束，框架不会强制取消它已发起的操作。原消息继续传递时，跳过该插件尚未进入的路由、文件处理器和后续回调，其他未变更的应用仍可处理。新消息在插件就绪后使用新版本。已启动的模块导入也可能完成，应避免在模块顶层执行不可重复的业务操作。

### 旧版接口与回归测试

在同一应用实例上重复调用 `ChildrenApp.register()` 会替换上次注册的文件集合。`register({})` 可清空该集合，通过 `pushResponse`、`pushMiddleware` 或 `pushResponseMiddleware` 追加的内容会保留。使用底层 `ChildrenApp` 时，调用 `on()` 后更新才会生效。

在仓库根目录运行 `yarn test:file-router` 可检查子路径类型声明、自动与手动注册、热重载和路由执行顺序。运行 `yarn test:file-router:stress` 可分别验证 1,000、5,000、10,000 个不匹配文件后的响应器在首次加载和缓存路径都只执行一次。

## HTTP API 文件发现

主应用的 `/app/api/user` 和插件的 `/apps/<应用名>/api/user` 都会在各自入口旁查找 `route/api/user.js`、`route/api/user/index.js` 等文件。文件按请求查找，按 HTTP 方法选择同名导出，例如 `export const GET = ctx => { ctx.body = 'ok' }`。显式 Koa 路由优先，未处理的请求继续走文件发现。已有 `register()` 的应用也保留这个默认行为。

如需手动注册，可以在同一入口同时启用消息路由和 API 文件路由。

```ts
import { defineChildren } from 'alemonjs';
import { createApiRouter, createFileRouter } from 'alemonjs/router';

export default defineChildren({
  register: () => ({
    ...createFileRouter(import.meta.url),
    ...createApiRouter(import.meta.url)
  })
});
```

已有 `register()` 时只需在返回值中展开 `...createApiRouter(import.meta.url)`。参数可以是入口文件路径、文件 URL 字符串或 URL 对象。手动注册仍由框架处理鉴权、热重载和 `onHttpError`。

- `discoverApiFiles(import.meta.url, '/user')` 接收去掉挂载前缀和查询参数的路径，只查找文件。命中时返回 `status: 200`、`modulePath` 和从外到内的 `middlewarePaths`。沿用旧版规则，向上查找 `_middleware` 直到文件系统根目录，包括 `route/api` 之外的祖先目录。
- 独立使用时，`await createApiRouter(import.meta.url).apiRouter.dispatch(ctx, '/user')` 返回的 `status` 表示分发结果。200 代表已执行中间件链，实际 HTTP 状态由中间件或处理函数设置。403、404、405 分别表示路径非法、未找到路由、缺少对应方法。503 表示中间件不可用、模块版本冲突或分发期间匹配结果发生变化。独立调用方负责鉴权、错误处理和响应。

### API 兼容规则

- 根接口仍优先匹配 `route/api.js` 等同名文件，再匹配 `route/api/index.js`。这两种写法现在都执行 `route/api/_middleware`。如果项目同时存在两者，请检查根接口是否需要调整业务鉴权。只有同名文件时也会启用 HTTP 能力。应用启动后首次添加 API，在下一次已授权的文件路由请求时会重新检测。
- `createApiRouter(entry, { middlewareBoundary: 'entry' })` 将中间件查找限制在入口文件所在目录及其子目录。`'api'` 限制在 `route/api` 内，默认的 `'filesystem'` 保留旧版向上查找行为。边界目录本身参与查找。`discoverApiFiles(entry, pathname, options)` 接受相同选项。
- 每层中间件仅允许推进一次。重复调用 `next()` 复用同一任务，中间件退出后新发起的调用不再推进。框架等待已启动的下游任务，建议仍使用 `await next()` 或 `return next()` 来控制执行顺序及捕获异常。
- 框架热重载时，显式注册的外部 API 入口目录下的 ESM 依赖也随当前应用更新，继续排除其下的 `node_modules`。独立调用 `dispatch` 默认沿用 Node.js 模块缓存。
- 应用被替换或卸载后，已进入处理函数的请求可以完成。等待进入下一层的旧请求会停止推进，未发送响应头时重载返回 503，卸载返回 410。框架不会撤销已执行的业务操作。

### 失效的中间件链接

没有 `_middleware` 文件时仍可正常分发。如果文件是失效或循环的软链接，或同名路径变成目录，默认会停止分发。`discoverApiFiles` 和 `dispatch` 均可能返回 `{ status: 503, reason: 'changed' }`，使用穷举判断的调用方需要处理 503。修复链接后下一次请求会重新检查。

旧应用如果有意将失效链接用作可选中间件，可以显式使用 `createApiRouter(entry, { brokenMiddlewareLink: 'ignore' })`。该选项会跳过失效的链接，涉及业务鉴权时请保留默认的 `'reject'`。指向目录或其他非普通文件的链接仍会阻止分发。请求推进期间修改 `middlewareBoundary` 或 `brokenMiddlewareLink` 会使下一次校验返回 503，新请求读取更新后的选项。

### API 文件发现缓存

主应用的 API 优先使用已挂载的入口路径，保留 `process.env.input` 作为兼容回退。每次挂载复用一个默认路由实例，重载或卸载会释放原来的默认实例。接口文件仍按优先级逐次查找，未命中的 URL 不占缓存。

`createApiRouter` 仅缓存最多 256 个目录的中间件候选路径。每次匹配都重新检查文件是否存在，目录时间戳相同也会检测新增或删除的中间件。`cache: false` 可关闭候选路径复用，`apiRouter.clearCache()` 可清空候选路径。两者均不清理 Node.js 的模块缓存。

框架 HTTP 层默认在每次请求时通过 Node.js 解析模块，兼容按请求改变模块 URL 的加载钩子。若已确认同一次挂载期间相同路径始终解析到同一 URL，可显式启用模块复用。

```ts
createApiRouter(import.meta.url, { moduleCache: true });
```

启用后，每个应用挂载最多复用 128 个成功加载的原生模块对象。每次请求仍校验文件和中间件，软链接走原有导入流程。热重载会切换缓存。动态解析场景请保留默认设置或显式传入 `moduleCache: false`。该选项独立于候选路径缓存，不改变第三方加载函数的参数和调用方式。

### 同路径模块更新

框架按原生模块对象记录首次稳定观察到的接口和中间件版本。首次加载及文件属性变化时读取内容摘要，普通热请求只比较文件属性。相同内容重新写入可以继续使用。若旧模块对应的文件已改为不同内容，分发返回 503，避免继续调用旧函数。首次导入期间文件发生变化、无法建立可靠基线时，也需要加载新版本。

请通过框架热重载或重启更新代码。独立调用方也可使用能提供新版本的加载器。仅清空候选路径缓存或重建路由实例不能刷新已加载的代码。版本检查覆盖路由直接观察到的原生模块，不追溯首次观察前其他代码已经缓存的内容，也不递归检查间接依赖。自定义加载器返回普通对象时，由加载器负责其版本一致性。

### 请求期间文件发生变化

分发前记录接口和中间件的逻辑路径、实际目标和文件版本。在进入每层中间件和处理函数前，框架复查文件、优先级及中间件顺序。已匹配文件消失时停止推进并返回 404。发现文件被替换、链接改指或中间件集合变化时返回 503。框架不会自动重试或撤销已发生的副作用。响应头已经发出后无法改写 HTTP 状态。模块内部依赖缺失和业务异常继续走原有错误处理。

软链接仍按逻辑目录继承中间件。默认加载器导入真实目标，框架热重载会为链接到外部目录的局部 ESM 依赖附加本次应用版本。传给 `dispatch` 的自定义加载函数仍收到原逻辑路径，自行负责模块解析。

文件校验发生在执行边界，无法锁住其他进程的写入，也无法刷新已导入的同路径模块。更新同名代码或依赖时仍应使用框架热重载。涉及多个文件时，建议先准备完整版本，再切换并重载应用。

在仓库根目录执行 `yarn test:file-router` 跑路由回归，执行 `yarn test:api-router:stress` 检查深层中间件、并发请求及热重载和卸载。热重载场景需要支持 `module.registerHooks` 的 Node.js 版本。

历史故障复现与压测数据见[路由实验记录](https://github.com/lemonade-lab/alemonjs/blob/main/packages/alemonjs/docs/api-router-soak.md)。

</details>

## Router DSL 前缀空格

```ts
const commands = router.group({
  routeText: {
    prefixes: ['/修仙'],
    stripPrefix: true,
    allowBare: false,
    space: true
  }
});
commands.use('签到', () => import('./response/sign'));
```

`space` 默认为 `false`，要求直接拼接（`/修仙签到`）；设为 `true` 时要求前缀与指令之间存在空格或 Tab（`/修仙 签到`），不接受换行分隔。`byPlatform` 可覆盖此字段，省略时继承外层值。`allowBare` 仍独立控制无前缀输入。多个前缀重叠时优先匹配最长前缀。

兼容性注意：以前前缀后的空白会被自动去除；现在省略 `space` 会拒绝带分隔空格的写法，需要该写法的应用请显式设置 `space: true`。此能力只影响路由输入，不自动修改 Format 输出；应用级覆盖与按钮转换见下节。

运行验证：`yarn test:router-space`。

`Router.create()` 可设置默认 `routeText`，供直接 `use()`、分组和 `res()` 继承。分组或 `res()` 显式提供的 `routeText` 整体替换默认规则（`{}` 表示不限制前缀）。

```ts
const router = Router.create({
  events: ['message.create'],
  routeText: {
    prefixes: ['/修仙'],
    space: true,
    stripPrefix: true,
    allowBare: false
  }
});
router.res({ regular: /^签到$/ }, () => import('./response/sign'));
```

上述 `res` 接受 `/修仙 签到`，先处理前缀，再用 `签到` 匹配正则。处理器读取的 `MessageText` 仍是原始消息，路由上下文的 `text` 是归一化文本。无文本的非消息事件不受前缀限制；未配置 `routeText` 的 `res` 保持原有行为。`res` 也支持单独设置 `routeText` 和其中的 `byPlatform`。

## 消息访问范围

`processor.access` 设置框架范围，`apps.<模块名>.access` 设置单个应用范围。两层都须通过。规则适用于消息和按钮交互，通知和生命周期事件继续分发。

```yaml
processor:
  access:
    deny:
      - { platform: onebot, channelId: '999999' }
apps:
  xiuxian:
    enabled: true
    access:
      allow:
        - { platform: onebot, botId: '12345', channelId: '123456' }
        - { scope: private, platform: onebot, botId: '12345' }
```

每条规则可匹配 `platform`、`botId`、`channelId` 和 `scope`。同一条规则内的字段均须匹配，每个列表内匹配任意一条即可。`scope` 可用 `channel` 或 `private`。指定 `channelId` 时必须指定平台，ID 请写成字符串。同一平台的多台机器人可以用 `botId` 进一步区分。

每层先检查 `deny`，再检查 `allow`。省略 `allow` 时默认放行，空 `allow: []` 拒绝该层所有消息和按钮交互。通过范围检查后，消息仍需满足配置的 @ 条件。

```sh
alemonc config check
alemonc config explain --platform onebot --bot-id 12345 --channel-id 123456 --app xiuxian
```

`check` 检查 YAML、访问规则和 @ 配置字段。访问规则的错误会给出字段路径，运行时会拒绝无效的热更新并保留此前配置。两个命令都支持 `--file`。`explain` 根据文件模拟框架和模块的访问及 @ 规则决策，可用 `--private`、`--mentioned` 或 `--interaction` 指定事件形态。限流、实际模块加载状态和启动参数覆盖由运行时决定。

设置 `processor.accessDiagnostics: true` 可在运行时记录被拒事件的消息 ID、目标、模块和规则路径，诊断条目省略消息正文。

## 子频道仅 @ 机器人时回复

在 `alemon.config.yaml` 中配置。按以下顺序检查，遇到 `true` 就启用限制。所有字段默认 `false`，显式设为 `false` 和省略字段都会继续检查下一层。

1. 框架级 `processor.channelMentionOnly`
2. 指定子频道 `processor.channelMentionOnlyByChannel.<子频道 ID>`
3. 模块级 `apps.<模块名>.channelMentionOnly`
4. 指定模块的指定子频道 `apps.<模块名>.channelMentionOnlyByChannel.<子频道 ID>`

```yaml
processor:
  channelMentionOnlyByChannel:
    '123456789': true
    '987654321': false
apps:
  xiuxian:
    enabled: true
    channelMentionOnly: true
  assistant:
    enabled: true
    channelMentionOnlyByChannel:
      '111222333': true
```

框架的子频道包含平台上的群聊和频道消息目标。指定子频道时使用目标 ID，例如 QQ 官方机器人的群 OpenID，Discord 则使用子频道 ID。示例中，`123456789` 对所有应用要求 @，`987654321` 继续检查各模块的配置。在其他子频道，`xiuxian` 始终要求 @，`assistant` 只在 `111222333` 要求 @。主应用可用模块名 `main`。启用后，子频道消息只有被平台标记为 @ 本机器人时才会派给受限应用。私聊和按钮交互照常分发。

如果普通消息已通过入站检查，随后在去重窗口内收到同一消息 ID 的 @ 事件，框架只向此前因 @ 条件被跳过的应用补发一次。补发沿用原消息的入站额度。被框架访问规则或旧版文本、事件类型、用户禁用规则拦下的事件不会进入应用的开始和完成回调。

## 应用强制前缀与按钮转换

```yaml
apps:
  xiuxian:
    enabled: true
    command:
      prefix: /修仙
      space: false
      format:
        enabled: true
        match: '^[/#＃!！]\s*'
        replacement: ''
```

应用 `command` 覆盖 Router、分组、res 的文本前缀规则，禁止旧前缀和裸指令；`space` 默认 false。不配置 command 时保持原有规则。配置错误会抛出包含应用名的错误，不能静默回退。

`format.enabled` 默认为 false。开启时必须提供有效正则 match，replacement 默认空字符串，支持 JavaScript 替换捕获组语法。仅匹配位置为开头时，先替换一次，再添加 prefix 和可选空格；未匹配则保持原样。上述配置将 `/签到`、`#签到` 转为 `/修仙签到`。可用 `match: '^启动游戏::'` 适配特殊格式。

转换覆盖发送管线中的 Format Button 和 MD.button（含结构化嵌套），只处理 command 类型或默认类型的 data；link、call、标题、文本、rawData 不变。对消息副本操作，重复发送同一个 Format 不累加前缀。已经完整编码的按钮可设置 `commandTarget: false` 保持原样；跨应用按钮设置 `commandTarget: '目标模块名'` 使用目标应用的配置。目标未配置转换时保持原样。无需 sourcePrefixes。

规则按发送和匹配时的应用上下文读取；无应用上下文时不猜测应用。配置输出转换正则时，应覆盖该应用实际使用的旧按钮格式；普通说明文本中的命令不会自动改写。

验证：`yarn test:command-policy`。

强制前缀校验始终依据当前原始 MessageText，旧 `__route` 不作为跳过校验的凭据。调用 `router.dispatch()` 重新派发消息时，MessageText 也必须符合当前应用的完整前缀规则。res 在前缀与正则匹配成功后才加载处理器；非文本事件沿用框架事件分类，不执行文本匹配。框架参数错误及 fallback 提示会使用应用级完整前缀，普通业务文案仍不自动改写。

路由控制流：res 中参数 next 与 useEvent() 返回的 next 共用放行状态，保留布尔参数且重复调用只放行一次。DSL 中参数 next 推进内部处理链；Hook next 在未改写消息时保留外层放行语义，改写后推进重新派发。最后一个 importer 改写 MessageText 并调用 next 时，框架等待下游完成后重新解析当前消息，并遵循 redispatch.maxDepth；强制前缀仍需满足，不使用旧 \_\_route 绕过校验。

直接 match/dispatch、挂载派发与自动重新派发共用目标分组的事件、平台、routeText 和参数匹配。重新派发使用剩余次数：入口 maxDepth 设置初始预算（默认 3），每次跳转减 1；后续分组只可收紧剩余预算，不能增加。maxDepth: 0 允许当前处理器执行但禁止继续跳转，maxDepth: 5 允许最多五次跳转，不再被默认值 3 截断。

## 群管理和运行监控 Hook

```ts
import { useGuild, useMember, useMessage, type ActionContext } from 'alemonjs';

async function inspectGroup(event: ActionContext, userId: string) {
  const [guild] = useGuild(event);
  const capabilities = await guild.capabilities();
  const bot = await guild.botAccess();
  const member = await useMember(event)[0].profile({ userId });
  const reference = useMessage(event)[0].replyReference();
  return { capabilities, bot, member, reference };
}
```

- 传入原事件或含 Platform、BotId、GuildId 和目标范围的上下文。capabilities 表示适配器能力。botAccess 只读取机器人身份和平台明确返回的授权项，verified 表示读到了匹配的身份，不能直接作为处置许可。QQ 普通群需要 group 目标。平台没返回的授权项保持未知。
- profile 的 joinedAt 为加入时间，0 表示未知。mutedUntil 为平台上报的绝对截止时间，单位毫秒。0 表示明确无截止禁言，null 表示未知。useGuildDirectory(event)[0].members({ includeDetails: true }) 同时提供 joinedAt 和 protected。名单可能不完整，应检查 partial。
- replyReference() 读取当前事件的 ReplyId 和可选 ReplyUserId，返回 { messageId, userId } 或 null。调用方应核对当前群、作者及双方权限。查询失败时不要调用无参数 delete()，它会删除触发消息。Discord 与 Telegram 需要配套适配器，跨频道转发不作为回复。QQ 的引用索引不能直接用作撤回消息 ID。
- useRuntimeStatus() 返回版本、进程资源、当前分钟处理异常、应用和调度器汇总。cpu 以单核百分比计，rss、heap 单位字节，uptime 单位秒。loopP99 单位毫秒，首个采样周期前为 null。schedules 只统计框架调度器任务，不含插件内部队列。
- await useConnection({})[0].accounts() 返回账号状态。heartbeatRttMs 仅在在线且有网关心跳实测数据时提供，当前由 QQ WebSocket 适配器提供。缺省时不要以零值或读取缓存耗时替代。
- 发言计数、分时排行和隐私设置由插件按平台、机器人、群、成员和统计时区维护。可使用事件的 Timestamp、MessageId 和 IsBot，消息正文不需要写入统计库。

## 共享联系人与主动消息权限

从 2.2.2 起，框架在事件分发前记录可识别的好友和普通群。无需安装 Console。联系人按平台、机器人和目标类型隔离，保存在宿主工作目录的 `data/alemonjs/contacts.sqlite`，使用 Node.js 内置 SQLite，要求 Node.js 22.19.0 或更高版本。部署时请持久化该目录。记录目标 ID、名称、互动时间和次数、关系、权限、去重标识摘要与最新推送状态，不保存消息正文。

```ts
import { socialContacts, useSocial } from 'alemonjs';

const account = { platform: 'qq-bot', botId: '42' };
const to = { scope: 'user', id: 'person' } as const;
const contact = socialContacts.get(account, to);
const friends = socialContacts.list(account, 'friends');
const stats = socialContacts.summarize(friends);
const reason = socialContacts.reason(account, to);
if (!reason) {
  const [api] = useSocial({ Platform: account.platform, BotId: account.botId });
  await api.sendText(to, '通知');
}
```

`reason` 返回空字符串表示没有已知禁发依据。明确删除好友、退群或拒收时，`useSocial` 在每次主动发送前拦截。权限未知时仍可尝试，收到过消息或发送成功不会产生授权。普通回复、频道、频道私信和直接调用适配器的底层操作不走这项检查。QQ 关系事件、主动消息开关和 `useGuild().botInfo` 的明确查询结果更新状态。

`useSocial().directory` 同步框架联系人。需要自行提交事务的导入程序可使用 `fetchDirectory` 读取原始列表，事务成功后调用 `socialContacts.recordSnapshot`。插件卸载时不要关闭共享存储。

## 订阅机器人发件记录

安装了历史记录插件的应用可在启动时调用 `observeSentMessages`。同一运行实例中，插件的标准回复、主动发送和定时任务共用此入口。订阅者能读取跨插件的发件内容，请在受信任的插件中启用，卸载时调用返回的清理函数。

```ts
import { observeSentMessages } from 'alemonjs';

const unsubscribe = observeSentMessages(({ platform, botId, destination, messageId, requestId, text, media, app }) => {
  // 以平台、账号、会话及回执 ID 关联本次发送。持久化时遵循插件自己的记录开关和保存期限。
});

// 插件卸载时执行
unsubscribe();
```

每次有成功回执的消息或文件发送动作对应一个事件。适配器返回的多个消息编号在 `receiptIds` 中，`requestId` 标识这次框架调用。订阅者异步处理，发送调用方依原接口获取平台结果。媒体以安全预览和类型摘要提供，来源插件名取自调用上下文。缺少唯一账号或目标时跳过记录。直接调用平台 SDK、第三方 HTTP 发送以及启动订阅前的历史消息需要平台另行提供数据。
