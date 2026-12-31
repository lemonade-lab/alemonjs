# 文件发现决策：仅保留旧版插件兼容

**已采纳。** 消息和 HTTP API 文件发现仅用于维持旧版插件可用。新插件和框架新增能力优先采用显式注册。现有默认发现行为不变，保留框架内的 `alemonjs/router` 手动入口，不独立发包，也没有移除时间表。

## 维护范围

- 仅在出现具体的旧插件兼容故障时，复现问题、修复受影响的路径并做针对性回归。例如原有消息不再响应、API 无法访问或鉴权中间件未执行。
- 停止主动扩展发现规则、重构发现机制、优化性能、追加专项压测及定期复盘。已有测试和历史证据保留供故障排查使用。
- [原跟进清单已归档](router-roadmap.md)。历史风险和实验建议不再自动产生任务。只有以后明确改变维护决策时，才重新评估文件发现的演进或移除。

## 为什么保留

自动发现和手动注册调用同一个 `createFileRouter`。保留默认行为只需维护加载器中的一个分支，旧插件也不必修改入口。现在取消会让依赖隐式扫描的应用仍能启动，却不再响应消息，原有的应用中间件和目录中间件也不会执行。

## 当前行为与实现边界

[主应用和插件加载入口](../src/application/runtime/load-modules/load.ts)最终进入 [loadChild.ts 的 `loadChildrenInContext`](../src/application/runtime/load-modules/loadChild.ts)。在 `onCreated` 完成后，加载器选择注册来源。

```ts
const res: childrenCallbackRes = app?.register ? await app.register() : createFileRouter(mainPath)
```

| 应用入口 | 文件发现行为 |
| --- | --- |
| 没有 `register` | 以实际入口文件为基准，自动扫描 `apps/`、`response/`、`middleware/` |
| 提供 `register`，包括返回 `undefined` 或 `{}` | 只处理显式返回的内容，不再兜底扫描 |
| 在 `register` 中返回或展开 `createFileRouter(import.meta.url)` | 使用同一套文件发现逻辑，也可以混合显式 Router |

加载器从 [discovery.ts](../src/application/file-router/discovery.ts) 直接导入函数。[公开入口 router.ts](../src/router.ts) 从该文件重新导出同一实现，[package.json](../package.json) 的 `exports["./router"]` 负责子路径映射。

两条路径都经过 `App.register(res)`。注册结果中的 `fileRouter` 在挂载时绑定实际应用名。[store.ts](../src/application/runtime/store.ts) 对接应用生命周期和旧版接口，[storage.ts](../src/application/file-router/storage.ts) 管理注册快照与缓存，[tree.ts](../src/application/file-router/tree.ts) 构建目录树，[dispatch.ts](../src/application/file-router/dispatch.ts) 负责遍历和懒加载。显式路由放行后才进入相应文件链。详细规则见[目录约定、执行顺序与热重载](../README.md#文件约定路由)。

**未来取消自动发现只改变缺省注册来源。** 手动注册仍依赖 `fileRouter` 字段和文件调度能力。删除这些能力会破坏手动兼容入口，需要另行决策。

## 未来决定取消时的迁移清单

以下步骤仅供未来明确决定移除自动发现时参考，当前没有迁移任务。

1. **先迁移依赖方。** 盘点主应用和插件中使用约定目录、入口却没有 `register` 的项目。检查实际运行的构建产物是否保留目录。旧项目可提前按下方示例迁移，保留原有生命周期回调。已有显式路由的项目按需展开文件注册结果，避免重复注册。当前[脚手架模板](../../../packages-cl/create-alemonjs/template/alemonjs/src/index.ts) 已提供 `register`，切换时复核即可。
2. **切换加载器。** 在 `loadChildrenInContext` 搜索 `createFileRouter(mainPath)`，将上面的选择逻辑改为下方代码。移除该文件不再使用的 `createFileRouter` 导入。保留注册校验、能力判断、`App.register`、`App.on()`、`onMounted` 和 `onReady`。保留子路径导出、文件路由模块和旧版 `push*` 接口。
3. **调整测试和示例。** 按下表更新预期。同步修改包 README 中的默认行为说明、本决策状态和发布说明，明确这是一项破坏性变更，并给出旧插件迁移示例。
4. **验证后再发布。** 从仓库根目录运行 `yarn test:file-router` 和 `yarn test:file-router:stress`，再跑框架全量回归。分别验证主应用启动、插件加载、热重载与卸载。若需恢复旧默认行为，恢复加载器导入与原选择分支，并同步恢复默认行为测试。已迁移的显式入口可继续使用。

旧项目可以提前使用的入口写法如下。

```ts
import { defineChildren } from 'alemonjs'
import { createFileRouter } from 'alemonjs/router'

export default defineChildren({
  register: () => createFileRouter(import.meta.url)
})
```

未来切换时，加载器只需将注册来源改为以下表达式。

```ts
const res: childrenCallbackRes = await app?.register?.()
```

### 测试改动与验收标准

| 位置 | 切换后的要求 |
| --- | --- |
| [file-router.test.mjs](../tests/file-router.test.mjs) | 将 `auto` 用例改为验证没有 `register` 时不扫描、不执行文件，挂载和就绪回调仍收到空文件集合。保留 `explicit-only` 和 `manual`。把自动与手动混合排序用例改为两个显式注册，保留顺序和卸载隔离断言。 |
| [app-hot-reload.test.mjs](../tests/app-hot-reload.test.mjs) | 首个热重载用例的 `defineChildren` 和热插拔排序用例的空 `callback` 都依赖自动扫描。两处生成的插件入口需显式注册文件路由，保留原消息、版本和顺序断言。 |
| [testing/index.ts](../src/testing/index.ts) | `createTestApp().mount()` 已按显式注册处理。默认行为必须用真实入口经 `loadChildren` 或插件加载接口验证，单测直接挂载无法证明自动扫描已关闭。 |
| [重载并发](../tests/file-router-reload.test.mjs)、[公开类型](../tests/file-router.types.ts)、[压力测试](../tests/file-router.stress.mjs) | 继续验证手动兼容入口、旧版查询接口、跨版本隔离及大量文件遍历。手动模式下响应器、应用中间件和目录中间件仍需按原顺序执行且只执行一次。 |

## HTTP API 的独立决策

消息路由和 API 文件路由都保留默认发现。API 按请求解析，应用提供 `register()` 也会默认启用。加载器用 `hasApiFiles` 探测初始能力，注册后优先使用显式 `apiRouter`。缺省时，加载器和 HTTP 层通过 `runtime/api-router.ts` 的 `defaultApiRouter` 复用同一个 `createApiRouter` 实例。实例按应用挂载记录隔离，避免同名应用和新旧版本共用缓存。

缓存仅记录中间件候选路径，每个实例最多 256 个目录。目录元数据可能延迟更新，所以不复用文件存在性或空集合。每次分发重新探测文件，以更多同步文件查询换取及时发现业务中间件。框架停用应用时解除默认实例的引用，显式实例由注册方管理。

请求在首次导入前记录逻辑路径、软链接真实目标和文件属性。导入中间件前检查对应文件，进入中间件和处理函数时用 `snapshot.ts` 重新校验。删除返回 404，版本冲突返回 503，不重放请求。已进入处理函数的业务允许完成。模块缓存仍由热重载版本控制，文件系统并发写入不具备事务隔离。

每次分发只解析一次请求路径，同时记下直接文件冲突路径、更高优先级的候选文件和未出现的中间件路径。进入下一层前，已选文件的真实路径和文件属性由快照复核，其他候选逐个复查。框架加载器沿用刚校验的真实路径，自定义加载器仍只收到原逻辑路径。读取自定义对象的 HTTP 方法或中间件默认导出前，重新核对当前文件和发现策略，防止加载期间文件被替换后触发旧对象的 getter。读取 HTTP 方法前先检查挂载，读取后再检查自定义加载器的挂载、策略和文件，因为请求方法也可能是会执行代码的 getter。加载器自身执行的代码无法回滚。请求结束后丢弃本次记录。这样不会用不同请求之间的时间间隔或目录时间戳推断文件是否变化。

同一次同步校验中，多个同目录文件可以共用一次父目录真实路径解析。初次快照仍逐文件解析完整路径。之后每轮先用 `lstat` 确认单链接普通文件的身份、类型、大小和纳秒级时间，复查缺失候选后再次检查每个文件，最后从深到浅解析共享父目录。普通文件也可能在查询中被换成同目录软链接，仅检查目录无法识别这种变化。若真实父目录与预期不符，逐文件完整复核，以兼容同名外部软链接。硬链接始终走完整路径检查。文件名映射不同、叶节点为软链接或属性不匹配时，走完整路径检查。Windows 保留逐文件解析。独立导入前的单文件检查也保留。共享结果仅在当前同步校验内有效，不能跨过 `await`、`next()` 或请求。即使同步调用 `next()`，前一个中间件也可能已经增加父目录鉴权文件。

不能用最深目录的真实路径证明上级鉴权中间件的身份。上级目录切换后，新目录仍可以通过软链接指向原来的子目录。每个声明中间件的逻辑目录均独立复核，顺序为从最深处向上，避免先验证上级后在子目录解析时发生上级切换。一个逻辑目录内的文件映射到多个真实目录时，逐文件重新解析。单目录请求不创建额外的目录索引或连续目录链集合。

校验发生在进入每个中间件和处理器之前。跨进程的文件系统操作无法形成原子快照，最后一次校验之后的修改和两次检查之间切换又恢复的情况仍可能无法观测。已进入处理器的请求不重放。

默认策略下，先前缺失的中间件只要出现目录项就停止推进，无需再跟随新链接。设置 `brokenMiddlewareLink: 'ignore'` 时仍检查链接目标，避免错过已修复的链接。

子目录可通过链接继续指向旧树。若原先没有父级守卫，切换后的父目录可能已经新增守卫，已选文件没有任何变化。逻辑目录与目标目录不一致时，按路径组件找到首次分歧处，在叶节点和目录检查结束后，再查该分支内原本缺失的候选。只使用本次发现记录的候选，不越过调用方设置的边界。默认模式保留向上发现到文件系统根的行为。此机制不能将多次文件系统调用变为原子事务。

不使用目录时间、TTL 或监听通知来跳过缺失候选的检查。性能对照见 [API 路由压测](./api-router-soak.md#同目录真实路径复用)。

失效的中间件软链接默认阻止分发，防止链接目标暂时消失时跳过业务权限检查。仅在显式设置 `brokenMiddlewareLink: 'ignore'` 时沿用旧行为。首次快照和后续校验均确认目标是普通文件。中间件范围或链接策略在请求期间变化时停止推进，下一请求使用新选项。

`revision.ts` 用弱引用按原生模块对象记录直接加载文件的版本。文件属性变化时校验内容，相同内容可恢复，不同内容返回 503，等待框架热重载或重启。不会为每个请求构造新的导入 URL。自定义加载器的普通对象、间接依赖及首次观察前已缓存的代码不具备同样的版本证据。

热重载按运行作用域管理模块版本。卸载或替换后，框架保留旧版本的目录信息，直到正在执行的 HTTP 请求、受应用上下文管理的异步回调和模块导入结束。加载器按挂载对象弱引用复用，每次分发仍检查应用记录和版本。目录释放不代表 Node.js 已卸载对应 ESM，详见 [持续负载与回收测试](api-router-soak.md)。

文件路由和显式 Koa 路由在响应结束、连接关闭或响应报错时释放对应版本。只经过而未接管请求的显式路由在返回时立即释放。这样可以覆盖返回后才开始传输的 Node 流、Web 流、Response 和手动写入。客户端收到错误时，服务端可能还未触发关闭事件。压力测试需等待服务端释放完成。

`yarn test:api-router:stress` 包含 `tests/generation-lifetime.test.mjs`。测试在传输过程中重载或卸载插件，检查再次导入同一依赖的版本、客户端取消和流失败后的引用数，并覆盖延迟后台回调与 Promise 异常传播。版本标记无法还原从未加载且已被覆盖的旧文件。

如以后取消 API 自动发现，需要同时移除 `loadChild.ts` 的两处默认能力判断、HTTP 层 `denyRuntimeAppAccess` 对首次新增 API 的默认探测，以及 `dispatchFileApi` 的默认实例回退逻辑。保留显式 `apiRouter`、`koaRouter` 及其鉴权和错误处理。用 `tests/api-router.test.mjs`、`tests/api-router-reload.test.mjs` 和 `tests/api-router.stress.mjs` 验证主应用、插件、自定义入口、热重载与缓存失效。仅取消消息自动发现时无需改这条链路。

## 高频热重载与进程退出

保留原有自动发现、默认不限重载次数和原有退出时序。需要控制长期重载版本数时，可配置正安全整数 `ALEMON_APP_RELOAD_LIMIT`，达到上限后拒绝新版本预留，并通过同名错误码通知调用方。卸载不会回收 Node 已缓存的 ESM。由部署方启动并验证替代进程，再切换流量。

旧进程可配置 `ALEMON_HTTP_DRAIN_MS` 等待框架 HTTP 响应完成。超过期限会中断剩余 HTTP 连接。没有接管外部 Koa 服务器、WebSocket 或部署控制器。重载上限和退出等待可独立设置，均默认关闭。配置限制与测试证据见[重载上限](api-router-soak.md#可选-esm-重载次数上限)和[退出排空](api-router-soak.md#http-退出排空与流式交接)。
