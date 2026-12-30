# 图片来源、平台资源与 Markdown 素材

日常开发只需描述图片来源，再把它放进普通消息或 Markdown。构造素材和消息时不上传；`useMessage().send()` 根据节点位置准备资源，随后发送。

## 图片展示尺寸

`Format.create().addImage(buffer)` 会读取可识别图片的像素宽高。框架将图片和按钮自动转换为 Markdown 时会保留这些尺寸，不改变图片内容。对于 URL、文件路径和已上传的资源，可用 `addImage(image, { width: 1000, height: 1203 })` 显式指定两个正整数。显式尺寸优先。无法识别尺寸时由适配器决定展示方式。

## 最常用的写法

```ts
import { Media, Format, useMessage, useMedia, ResultCode } from 'alemonjs';

const image = Media.image({ filePath: '/absolute/path/chart.png' });
const markdown = Format.createMarkdown().addText('今日统计').addImage(image, { width: 800, height: 400 });

const results = await useMessage(event)[0].send(Format.create().addMarkdown(markdown).value);
```

同一来源放进普通消息，即走普通图片链路：

```ts
await useMessage(event)[0].send(Format.create().addImage(image).value);
```

`image` 是可重复使用的来源描述。发送不会把它原地改成某个平台的资源，因此可以用于其他机器人或不同消息位置。资源准备属于发送过程，构造器仍然同步且没有网络副作用。

## 三种来源

```ts
Media.image({ filePath: '/absolute/path/chart.png' });
Media.image({ url: 'https://example.com/chart.png' });
Media.image({ data: base64Text, name: 'chart.png' });
```

三者必须且只能提供一个。URL 来源使用 HTTP/HTTPS。文件路径必须在适配器进程所在机器可读。也可使用 `useMedia(event)[0].create(source)` 创建同样的图片描述。

当前结构化来源和资源模型首先覆盖图片；音频、视频、文件仍使用原有消息节点及媒体 Hook，没有宣称这些类型已获得新的资源管理能力。

## 来源与已上传资源

| 对象               | 含义                                                    | 能否跨平台或机器人复用                   |
| ------------------ | ------------------------------------------------------- | ---------------------------------------- |
| `Media.image(...)` | URL、路径或 Base64 来源描述                             | 可以重新处理，前提是来源仍可访问         |
| `MediaResource`    | 已上传资源，包含 owner、usage、reference 和可选目标范围 | 必须匹配归属和用途；不自动跨平台重新上传 |

`usage` 描述已上传资源的原生用途。普通图片使用 `message`，Markdown 素材使用 `markdown`。请直接传入资源对象，保留归属信息。QQ Bot 群聊和私聊可以把普通图片位置的 Markdown 素材转换为内嵌图片，复用原引用。反方向无法从普通资源的 `file_info` 推导出公网 URL。

发送前会检查整条结构化消息中的资源归属和用途，包括嵌套引用块。已知资源属于另一个平台、机器人或会话时，准备阶段即失败，不先上传其他图片再发现冲突。

## 默认发送与可选策略

已有两种调用方式均可继续使用。假设 `resource` 是同一个机器人已上传的 Markdown 图片。

```ts
const [message] = useMessage(event);
const format = Format.create().addText('帮助').addImage(resource);
const [result] = await message.send(format.value);
console.log(result.code, result.delivery?.actual, result.media?.reason);
```

下面是另一种调用方式。仅在需要预判或指定策略时使用，避免重复发送。

```ts
const plan = await message.inspect(format, { strategy: 'strict' });
if (plan.supported === true) {
  await message.send({ format, replyId: event.MessageId, strategy: 'strict' });
}
```

| 策略           | 发送前的处理                                                                                       |
| -------------- | -------------------------------------------------------------------------------------------------- |
| `auto`（默认） | 优先使用原生能力。按适配器声明转换图片和交互组件，部分平台会把按钮、选择器和卡片显示为文字         |
| `strict`       | 已知需要转换时拒绝发送。若业务要求保留原生交互，先确认预检结果为 `true`，再以相同策略发送          |
| `fallback`     | 在自动转换之外，允许符合条件的单张 Markdown 图片及简单说明改用普通图片发送，可能失去样式和显示尺寸 |

策略作用于 Format 组合检查和图片准备。原始 `content` 和 Markdown 源码不参与结构化拆解。需要自动处理图片时，请使用 `Format.createMarkdown().addImage(...)`。一组 Format 在不同平台上可能生成一条或多条消息。部分消息已经送达或请求结果不明时，重发整组可能造成重复。

QQ Bot 素材额度不足且自动回收未能解决时，返回 `MEDIA_QUOTA_EXCEEDED`。需要保留 Markdown 排版时可使用公网 URL。适配器声明支持公网引用后，`md.addImage(Media.image({ url }))` 和 `md.addImage(url)` 均直接嵌入。显式调用 `media.upload({ type: 'image', usage: 'markdown', url })` 仍会上传。

## 组合能力和按钮组

[查看其他 29 个平台的图片与按钮组合支持情况](./adapter-combinations.md)

```ts
const keys = Format.createButtonGroup().addButton('菜单', '/菜单');
const bubble = Format.create().addImage(image).addButtonGroup(keys);
const check = await message.inspect(bubble);
if (check.supported !== false) await message.send(bubble.value);
```

`media.capabilities()` 返回的 `data.combinations` 为可选字段。缺少声明时沿用旧适配器行为。检查不会上传文件，`supported` 只反映本地已知限制，无法保证账号线上权限。

- `image.buttonGroup` 指普通图片能否直接配键盘。值为 `false` 时，需要目标支持 `markdown.buttonGroup` 和图片转换。公网 URL 可直接引用，本地图片按素材准备，普通文件凭据不能反向转换。
- `text / audio / video / attachment` 的 `buttonGroup` 表示相应类型能否搭配按钮。附件的 `markdown` 表示能否保留 Markdown 正文。无法完整发送的组合会在准备阶段失败。
- `buttonGroup.maxRows` 限制合并后的总行数，`maxColumns` 限制每行按钮数。`select.asText`、`embed.asText`、`buttonGroup.asText` 表示按平台设置显示文字，`strict` 会拒绝这种转换。
- QQ 在准备图片遇到配额不足时，`auto` 和 `fallback` 可将单张图片与简单说明转成普通富媒体。原生消息支持按钮时一起发送。若只能用 Markdown 键盘，收到图片成功回执后单独尝试发送快捷操作，返回值仍表示图片的投递结果。多图、无法保留内容的复杂排版和 `strict` 不做这种降级。发送结果不确定时不重发。

内置适配器按[组合能力矩阵](./adapter-combinations.md)预检。可从 `useMedia(event)[0].capabilities()` 的返回值读取 `data.combinations`。QQ 群聊和私聊优先使用适配器声明支持的原生文字或图片按钮组合。音视频或文件配按钮时保留附件，按钮降级为文字。需要保留可点击操作请检查 `plan.degraded`。

- `buttonGroup.placement` 表示常规图片和按钮布局。可取 `inline`（同条）、`separate`（分项或分条）、`markdown`（转 Markdown）、`text`（文字展示）。`textFor` 列出只能配文字按钮的附件类型。
- `maxImages` 限制图片总数，`buttonGroup.maxImages` 限制带按钮时的图片数。`maxParts` 限制内容项数。`buttonGroup.maxButtons` 限制每个按钮组，`callbackBytes` 按 UTF-8 计算回调长度。
- `httpsOnly` 要求 HTTPS 来源，`linkOnly` 表示该类附件只能作为公开链接发送。无法安全转换的本地内容会在发送前报错。
- 未知组合沿用原发送路径。适配器只有在能确认整条消息未投递、且拒绝原因确为组合不支持时，才可在唯一失败结果的 `media` 中设置 `stage: 'send'`、`reason: 'MESSAGE_COMBINATION_UNSUPPORTED'`、`rejectedBeforeDelivery: true`。框架按平台、机器人、会话类型和正文类型记忆按钮限制 30 分钟。仅当文字或图片有保留原内容和按钮的 Markdown 方案时才允许一次转换重试。部分成功、带消息 ID、超时和普通网络故障都不重发。`strict` 只学习，不转换重试。

## 读取限制和预判

```ts
const [media] = useMedia(event);
const caps = await media.capabilities();
const spec = caps.data?.usages?.markdown;
if (spec?.list) {
  const quota = await media.quota({ usage: 'markdown' });
  if (quota.code === ResultCode.Ok) console.log(quota.data.remaining);
}
const inspection = await useMessage(event)[0].inspect(format.value);
console.log(inspection.estimated.quotaCost, inspection.warnings);
```

| 字段                      | 解释                                                                           |
| ------------------------- | ------------------------------------------------------------------------------ |
| `upload / list / delete`  | 能否上传、查询和删除                                                           |
| `available / externalUrl` | 当前是否允许该用途、能否直接引用公网图片                                       |
| `scope`                   | `bot` 绑定机器人，`conversation` 绑定会话                                      |
| `compatibleWith`          | 该类资源可尝试放入的其他位置，还需要检查同一消息中的其他节点                   |
| `mixedAttachments`        | 能否与独立附件混发                                                             |
| `maxBytes / formats`      | 每张上传图片的字节上限、允许的扩展名                                           |
| `maxAttachments`          | 单条消息可携带的独立附件数量，与素材库总量分开计算                             |
| `maxItems`                | 当前作用域的素材总量上限                                                       |
| `expiration`              | `mode` 为固定、滑动或未知，`windowSeconds` 单位为秒，`expiresAt` 为 Unix 毫秒  |
| `quota().data`            | `limit` 上限、`used` 已用、`remaining` 剩余、`checkedAt` 查询时间（Unix 毫秒） |

未声明的限制为未知，零仍然是有效数值。额度查询使用平台返回的总数，不用当前页长度推断。预判仅查询能力和检查消息，不读文件、不下载、不上传、不投递。`supported` 为 `null` 表示能力未知。预估上传量和名额成本按未命中缓存计算。平台可能在预判后改变额度或拒绝图片。

发送时可读 `delivery` 的 `requested / actual`、`converted / degraded`、`uploaded / reused`。未确认的字段可省略。失败时检查 `media.stage` 和 `media.reason`。常见原因包括 `MEDIA_TOO_LARGE`、`MEDIA_FORMAT_UNSUPPORTED`、`MEDIA_QUOTA_EXCEEDED`、`MEDIA_EXPIRED`、`MEDIA_SCOPE_MISMATCH`、`MEDIA_USAGE_UNSUPPORTED`、`MESSAGE_COMBINATION_UNSUPPORTED`、`MESSAGE_CONVERSION_FAILED`。原有 `code` 判断方式保留。

## 显式提前上传与素材管理

兼容已有 API：不传 `usage` 的 `useMedia().upload()` 仍走旧 `media.upload` Action，返回原有 `MediaReceipt/fileId`。

需要新资源对象时，明确指定用途：

```ts
const [media] = useMedia({ Platform: 'qq-bot', BotId: 'APP_ID' });
const uploaded = await media.upload({
  type: 'image',
  filePath: '/absolute/path/chart.png',
  usage: 'markdown'
});
if (uploaded.code === ResultCode.Ok) {
  const markdown = Format.createMarkdown().addImage(uploaded.data);
  // 在同一机器人的消息上下文发送 markdown。
}

const page = await media.list({ usage: 'markdown', cursor: undefined });
const capabilities = await media.capabilities();
// capabilities.data.usages.markdown?.list / delete / maxBytes / maxItems
// await media.delete(uploaded.data); // 仅在确认不再复用时删除
```

QQ Markdown 素材属于机器人，提前上传、查询、删除不要求群或用户目标。QQ 普通图片资源则需要明确目标，且记录目标范围。`upload({ usage: ... })` 只准备资源，不接受 send、replyId 等消息投递参数；投递由 `message.send` 完成。

## 平台支持与扩展

通用核心不识别 QQ 私有协议。它根据图片位置发送 `media.resource.resolve`，适配器返回标准资源引用；普通图片来源可直接转换为现有图片字符串来源，沿用已接入平台的发送逻辑。

当前 QQ 适配器完整实现图片资源的 message/markdown 两种用途，以及 Markdown 素材查询和删除。声明 `combinations.portable` 的适配器可在素材解析前将结构化 Markdown 图片转换为原生附件或公开链接。`native` 列出原生附件种类，`markdownImageUrl` 表示可把图片网址写入 Markdown。这些能力不代表支持素材库的上传、查询和删除。详见[平台组合表](./adapter-combinations.md)。

旧的 `addImage(string)`、`addImage(Buffer)` 和 Markdown 图片 URL 字符串保持原有行为。原始 Markdown 字符串不会被框架扫描并偷偷上传；管理资源应通过结构化图片节点传入。

扩展适配器时按以下语义接入，直接使用框架标准字段：

| Action                        | 作用                                              |
| ----------------------------- | ------------------------------------------------- |
| `media.resource.resolve`      | 根据 image 来源/资源及 usage 准备适合该位置的引用 |
| `media.resource.upload`       | 显式提前上传，返回资源对象                        |
| `media.resource.list`         | 按用途分页查询平台托管资源                        |
| `media.resource.delete`       | 校验归属后删除平台资源                            |
| `media.resource.capabilities` | 按用途报告上传、查询、删除及平台限制              |

资源必须返回实际 platform/BotId；不支持的用途或操作明确失败。不要用普通附件 ID 冒充 Markdown 图片 URL，也不要把临时预览地址当作持久引用。新增能力需在适配器中实际实现后再报告支持。

## QQ 素材细节

依据[官方素材管理文档](https://bot.q.qq.com/wiki/develop/api-v2/server-inter/message/material-management.html)，QQ Markdown 素材上传是 prepare → 预签名 URL PUT → complete，最终引用为 `qqbot-media://image/v1/...`。

适配器读取有界图片字节，识别 PNG/JPEG/GIF/WebP 文件签名，校验文件名扩展名与识别到的 MIME 一致；提交 MD5/SHA1，并核对 PUT 返回的 ETag 后完成上传。文件签名识别不等于完整图片解码，平台发送时仍可能拒绝损坏文件。COS 直传不携带机器人鉴权或 Cookie，短期预览链接不进入持久资源对象。

## Media GC 与临时图片

开发者继续使用原有的 `Format`、`useMessage` 和 `useMedia`。通过 `await media.gcPolicy({ usage: 'markdown' })` 可查询当前平台声明对应的策略。查询不会上传、列举或删除资源。

| 资源条件                                                  | 远端策略   | 行为                                                                 |
| --------------------------------------------------------- | ---------- | -------------------------------------------------------------------- |
| 支持上传、删除且有正整数 `maxItems`                       | `pressure` | 按闲置时间回收临时资源，预计容量不足时提前腾位                       |
| 支持上传、删除，未声明数量上限                            | `adaptive` | 平时不删除，只有适配器确认存储配额不足时才尝试释放一项并重试一次上传 |
| 明确 `unlimitedItems: true`、数量上限为零或无安全删除能力 | `off`      | 不删除远端资源，按有效期清理本地引用。上限为零时不创建新资源         |

单文件大小、单条消息附件数量、有效期都不能用来推断库存上限。适配器必须提供安全的 `remove` 实现才能实际删除。未知限额时，只有完整库存核对通过、释放成功且重试上传成功，才将当次库存数作为临时上限，限当前资源池使用 10 分钟。无法核对完整库存时不推算上限。学习期间仍不接管历史资源。普通限流、超时和文件过大不应被 `isQuota` 识别为库存不足。

适配器将对应用途的 `MediaCapability` 作为 `new MediaGC({ capability, ... })` 的可选参数传入，使用 `pool.policy` 查看运行时策略、上限和学习到期时间。旧版仅传 `maxItems` 的构造方式保留原行为。仅有临时回执的适配器可使用 `MediaReceiptCache`，按 `expiresAt` 清理，最多保留 256 条内存记录。

QQ Bot 的 Markdown 图片走库存回收，普通附件按回执有效期清理本地缓存。其他内置适配器尚未提供可安全回收的远端资源池，框架不会主动删除这些平台上的文件。

### QQ Markdown 图片回收

- 发送时自动准备的图片属于临时资源。发送结果中的引用可在有效期内复用，建议保留图片来源。长期使用请优先提供稳定的图床 URL。
- 通过 `useMedia` 主动上传的素材受保护。手动上传命中已有临时图片时也会将其转为受保护状态。平台仍可能使其过期。
- 默认保留最近 30 秒内使用过的图片。准备阶段最多预留 5 分钟，进入发送后保护到请求结束。后台分批检查，普通图片闲置 10 分钟、累计命中或创建达 3 次的图片闲置 1 小时后可回收。
- QQ 按机器人共享素材池，每个进程最多同时准备 8 个不同来源，相同内容的并发请求复用一次上传。预留量参考等待中的上传和近期到达速度。使用率达到 60% 后，低频图片的闲置时间缩短为 5 分钟。达到 75%、85%、95% 时分别以 65%、60%、55% 为目标。目标受保护期、实际候选数量和当前需求限制。
- 收到 `40035007` 后核对库存，即使清单数量低于声明容量，也会尝试紧急回收。已登记临时素材的紧急保护期缩短为 5 秒。单批最多处理容量的 10%（向上取整，最多 10 张），有效释放后优先恢复等待中的上传，剩余任务由后续请求或后台继续。一次请求最多重试一次上传。低于声明值的容量只有在核验清单、回收并重试成功后才采用，10 分钟后重新评估。
- 分页不一致、归属冲突或刚删除的图片仍出现在清单时停止该轮删除。清单服务超时或出现服务端错误时，仅允许在配额报错后尝试一个已登记的临时素材。删除结果不明确时重新核对，遇到限流则暂停回收。日志按阶段和错误码记录，不打印素材链接或上传凭据。

适配器可从 `alemonjs/platform` 导入 `MediaGC`，按平台、账号、用途及必要的目标范围划分资源池，提供归属校验、过期时间和配额错误识别。未提供删除能力时只淘汰本地缓存。通过可选的 `reconcile` 配置启用完整库存核对。

索引默认保存在工作目录的 `.data/media-gc/`，包含资源标识和使用记录，不保存图片字节和预签名地址。QQ 首次准备素材时同步远端清单，清除失效引用并重建历史记录。远端没有原图哈希，无法从文件名恢复按内容复用的缓存。同机、同一 PID 命名空间、使用同一个本地索引目录的新版进程通过目录锁协调索引写入和删除，并登记发送中的引用。进程内共享并发队列。跨机器、独立容器和不同目录没有分布式互斥保证。新旧组件混用时沿用原有缓存行为，自动回收需要核心与适配器同时支持。

### QQ 历史素材接管

默认自动接管可核验归属的 QQ 历史图片，无需新增配置。优先清理低频临时素材，历史素材按到期时间排序。只有在容量压力或紧急回收时才处理历史图片。能核验机器人 ID 但缺少时间信息的条目，需要在间隔至少 10 分钟的多次清单中观察到同一引用。手动登记、使用中、近期使用或明确保护的素材会被跳过。

**升级注意**：QQ 远端清单不区分手工上传、其他服务上传和旧框架生成的图片。本地索引丢失后，旧手动上传记录也可能进入历史候选。回收会使未登记的长期引用失效。共享机器人的长期素材可通过 `qq-bot.mediaGC.protectedIds` 保留。原有 `takeoverHistory: false` 仍可排除历史图片。多机器人可用 `qq-bot.bots.<AppID>.mediaGC` 覆盖公共配置。

资源标记 `expiration.mode: 'sliding'`，不会伪造固定过期时间。本地缓存只在已知有效窗口内保守复用；服务端查询返回的 expires_at 才作为当前过期快照。外部删除、权限变化等仍可能使发送失败，缓存命中不代表在线有效性保证。

## 上传成功、发送失败

新模型的发送结果在有资源准备时增加可选字段：

```ts
result.media?.stage; // prepare 或 send
result.media?.resources; // 已经完成准备、可供后续复用的资源
result.media?.failure; // 准备/请求异常的原始失败信息（有时存在）
```

准备失败时不发送半条消息；此前成功的资源仍随结果返回。发送失败时也保留资源，重试可以直接使用它们，或由 QQ 缓存复用原始来源；框架不会重发可能已经投递的消息。没有新资源的旧发送结果保持原有结构。

## 验证

```sh
yarn test:media
yarn test:markdown
yarn workspace @alemonjs/qq-bot test:non-channel
yarn workspace @alemonjs/qq-bot test:channel
```

新增测试覆盖公开类型、纯构造、嵌套解析、归属与用途校验、旧字符串引用块、失败阶段与资源保留；QQ 测试使用真实本地 HTTP 验证 API/二进制请求、哈希与 MIME/ETag、鉴权隔离、配额失败、并发复用及删除。不使用真实 QQ 凭证，尚未完成官方在线验收。

## 多图和失效引用

QQ Bot 的群聊和私聊每条富媒体消息只发送一个独立附件。插件一次传入多个独立附件会收到 `MESSAGE_COMBINATION_UNSUPPORTED`，请自行分条发送。控制台按积木顺序拆分并在气泡预览里显示实际条数。多张内嵌 Markdown 图片使用另一套规则。

平台明确报告单个 Markdown 素材引用失效时，QQ 适配器会移除对应的本地缓存。已发出的请求不会自动重试。下次使用原始图片来源可以重新准备素材，仅持有失效引用时需要重新提供来源。
