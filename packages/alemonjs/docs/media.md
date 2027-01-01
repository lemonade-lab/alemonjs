# 图片来源、平台资源与 Markdown 素材

[常用写法](#最常用的写法) · [组合能力](#组合能力和按钮组) · [预检](#读取限制和预判) · [存储](#外部临时存储) · [回收](#media-gc-与临时图片)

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

QQ Bot 素材额度不足且自动回收未能解决时，可通过[外部临时存储](#外部临时存储)保留排版。没有可用外链时沿用原发送策略，无法恢复则返回 `MEDIA_QUOTA_EXCEEDED`。需要保留 Markdown 排版时可使用公网 URL。适配器声明支持公网引用后，`md.addImage(Media.image({ url }))` 和 `md.addImage(url)` 均直接嵌入。显式调用 `media.upload({ type: 'image', usage: 'markdown', url })` 仍会上传。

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
- QQ 在准备图片遇到配额不足时，`auto` 和 `fallback` 可将单张图片与简单说明转成普通富媒体。原生消息支持按钮时一起发送。若只能用 Markdown 键盘，收到图片成功回执后单独尝试发送快捷操作，结果数组按图片、快捷操作的顺序保留两条回执。请检查第二条的状态，按钮失败时不要重发已送达的图片。多图、无法保留内容的复杂排版和 `strict` 不做这种降级。发送结果不确定时不重发。

内置适配器按[组合能力矩阵](./adapter-combinations.md)预检。可从 `useMedia(event)[0].capabilities()` 的返回值读取 `data.combinations`。QQ 群聊和私聊默认将带按钮的文本、图片和简单图文转换为 Markdown。音视频或文件配按钮时保留附件，按钮降级为文字。需要保留可点击操作请检查 `plan.degraded`。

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
// 临时素材由框架回收。当前事件仍持有手动上传的引用时，主动删除会返回 MEDIA_BUSY。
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

## 外部临时存储

> **开发提示**　此存储仅供框架内部临时中转图片，不保证文件可靠保存或链接持续可用。请勿将 `useMedia` 等 Hook 当作持久化存储桶。需要长期保留的文件，请在业务侧独立保存。配置有效时，开发模式（`NODE_ENV=development`）会在启动时打印这条警告。

在应用进程读取的 `alemon.config.yaml` 顶层配置 `media.storage` 即开启。所有机器人共享该配置。删除整个 `storage` 节点即可关闭，无需启用 `serverPort` 或修改插件。仅支持外部 S3 兼容服务。

```yaml
media:
  storage:
    endpoint: https://s3.example.com
    bucket: bot-images
    region: us-east-1
    accessKeyId: '替换为访问密钥 ID'
    secretAccessKey: '替换为访问密钥'
    publicUrl: https://cdn.example.com
```

- `endpoint` 为 S3 API 地址，不含桶名。客户端使用路径式寻址和 SigV4，向 `https://s3.example.com/bot-images/alemonjs/temp/<随机 ID>` 发起 PUT。服务需支持路径式寻址。`region` 默认 `auto`，要求具体区域的服务应填写实际签名区域。
- `publicUrl` 直接指向桶根目录，可填写 CDN 域名或含桶名的公开地址。上例的图片地址为 `https://cdn.example.com/alemonjs/temp/<随机 ID>`。目标平台必须能免登录读取，建议使用 HTTPS。框架不修改桶权限，不生成预签名链接。
- 预先创建桶，给机器人凭据授予该前缀下的 `s3:PutObject` 权限即可。配置文件含密钥，请勿提交到版本库。仅开放临时图片的读取权限，持有链接的人可查看图片，请勿用于私密内容。
- 在存储服务中对 **`alemonjs/temp/` 前缀**设置生命周期，例如创建 7 天后过期。请根据历史消息的可见期限调整。机器人不会列举或删除桶中对象，上传成功后即使消息发送失败，也由存储服务到期清理。重启机器人不影响已有链接，过期后历史图片可能失效。

启动时日志列出服务地址、桶名、访问地址，并提醒配置过期规则。启动只校验配置格式，不探测权限或公网连通性。配置无效会发出警告并沿用原有流程。未配置时不打印存储提示。

### 什么时候会上传

- 仅支持通过 URL 展示图片的平台，或 Markdown 明确允许外链但禁止上传、原图超过已知上传上限时，框架先预检整条消息，再将需要中转的图片上传。
- QQ Markdown 优先复用原生素材和执行 Media GC。若素材准备仍返回额度不足、图片过大或不支持该上传用途，并且平台允许外链，框架会尝试用外链保留原排版和按钮。S3 失败时沿用原错误和降级策略，不重发已发送的消息。
- 已有 HTTP(S) 地址直接沿用。正常原生发送、显式 `useMedia().upload()`、平台资源引用和 `message.inspect()` 不会写入存储桶。预检中的上传估算针对平台素材，不验证文件或 S3 可用性。
- 当前支持本地文件及 Base64 图片（PNG、JPEG、GIF、WebP），单张最多 32 MiB，单次 PUT 超时 10 秒。框架按文件内容识别类型，使用随机对象名，不公开本地文件名。音频、视频和其他附件沿用平台原有处理。

### 并发与失败回退

每个应用进程最多同时处理 4 个临时上传任务，另可排队 64 个。相同配置下并发提交的相同图片按内容合并，排队中的文件也会核对实际字节。每条消息独立发送，后续新请求不会使用已完成的上传地址。

队列已满时沿用原有发送策略。同一配置连续 3 次 PUT 失败后暂停尝试 3 秒。原生素材或外链已准备好、但适配器返回空回执时，框架返回发送阶段失败（`media.stage = 'send'`）。此时平台可能已经收到消息，框架不会自动重发。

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

- 默认无需 S3。自动准备和 `useMedia().upload` 主动上传的 Markdown 图片共用临时池，手动命中缓存不会获得永久保护。开发模式首次调用 Hook 会提示资源仅供框架内部临时使用，不能当作可靠的持久存储。长期使用请保存原始数据或自行维护稳定 URL。
- 手动上传使用事件租约，覆盖处理链及框架跟踪的异步操作。同一事件内重复使用同一手动引用只登记一次。自动准备使用独立的发送租约，从开始取得素材到消息提交及允许的组合重试结束。准备中断、发送失败和成功都触发释放。独立的后续按钮请求不延长图片租约。
- 并发发送共享同一图片时各自持有，手动上传和自动发送也分别持有。只有最后一个持有者释放，素材才可成为回收候选。租约每分钟续期，丢失释放通知后由适配器在最后一次续租约 5 分钟后清理。没有发送上下文的旧式自动准备沿用 5 分钟预留。实际发送保护到适配器请求结束。平台仍可能主动使图片失效。
- 释放后按等待时间和发送后保护期参与 GC。跨事件复用只在缓存和平台仍有效时成功。遇到 `MEDIA_EXPIRED` 请在下一次操作时提供原图。框架不会自动重发已提交的消息。
- 下表适用于默认 QQ 临时素材。累计创建和命中达到 3 次的素材按热点处理。成功发送后独立记录保护期，按当前占用调整。只有租约已释放、发送后保护与回收等待时间都已结束，才允许自动回收。管理员保留项不参与。平台提前报告配额不足时会进入紧急回收，仍须遵守租约和发送后保护。

| 平台占用  | 普通素材等待 | 热点素材等待 | 成功发送后保护 |
| --------- | ------------ | ------------ | -------------- |
| 0 ～ 49   | 24 小时      | 72 小时      | 10 分钟        |
| 50 ～ 59  | 30 分钟      | 2 小时       | 10 分钟        |
| 60 ～ 69  | 10 分钟      | 1 小时       | 10 分钟        |
| 70 ～ 79  | 2 分钟       | 10 分钟      | 3 分钟         |
| 80 ～ 89  | 30 秒        | 2 分钟       | 60 秒          |
| 90 及以上 | 5 秒         | 30 秒        | 30 秒          |

发送成功后，框架把保护截止时间和租约保存在同一份账号记录中。读取或写入短暂失败时，当前进程保留待写记录并退避重试。共享同一目录的进程会合并保护时间，取较晚值。若写入完成前进程崩溃，尚未落盘的保护时间可能丢失。

低库存按闲置时间清理。高水位触发的批次可以继续向原回收目标推进。上述时间不构成素材有效期保证。手动上传和自动准备都使用临时资源。

- QQ 按机器人共享素材池。平台上限为 100 张时，框架最多占用 90 张，手动上传、自动上传和配额重试都遵守同一限制。固定预留 10%，向上取整且为正容量的平台至少留 1 个可用名额。没有配置开关。`gcPolicy()` 的 `maxItems` 表示平台声明上限，`capacity` 表示框架可用上限。`quota()` 的 `remaining` 仍是平台报告的剩余量。
- 一轮回收中，冷启动得到的完整清单可在同一把锁内复用。核实库存达到平台上限的 80% 时，首张删除前开始计算 1.5 秒的追加请求窗口，且整轮开始满 6 秒后不再追加。低于 80% 时保留原有的 1 秒预算。两者均须等待已发出的请求全部结束，单轮总耗时可能超过窗口。清单不可用时的单张应急尝试不享受扩展窗口。
- 回收先尝试一项，再按每组最多 3 项删除。每批最多释放 10 项。达到时间预算后让出队列，后续请求或后台继续向目标回收。未确认删除的图片仍按占用计数。已有空位足够时，合并到下一次清单核验。需要使用删除释放的名额、申请最后一个名额、上次核验已超过 30 秒或有待确认删除的配额重试，仍会读取完整清单。保护期、候选数量与限流可能使实际释放量低于目标。

| QQ 占用数量 | 回收目标       | 新上传并发上限 |
| ----------- | -------------- | -------------- |
| 0 ～ 49     | 按闲置时间清理 | 8              |
| 50 ～ 59    | 45             | 8              |
| 60 ～ 69    | 40             | 6              |
| 70 ～ 79    | 35             | 4              |
| 80 ～ 89    | 30             | 2              |
| 90 及以上   | 30             | 0              |

- 相同来源在进程内合并上传。缓存命中不占新名额。接近上限时重新核对完整清单，满额先回收，不能安全回收时返回 `MEDIA_QUOTA_EXCEEDED`。QQ 的 `auto` 和 `fallback` 可将符合条件的单图消息转换为普通富媒体，`strict` 不自动降低格式要求。直接调用上传 Hook 不会代发消息。
- 同机进程在索引锁内登记上传名额，网络传输期间释放锁。明确拒绝会退还名额，上传超时、结果未知或发现持有进程退出时，名额隔离至少 30 秒，之后经完整清单核验才可复用。冷启动无法读取清单时暂停新增，等待服务恢复。外部写入、独立容器及平台状态同步延迟仍可能使实际库存超过框架上限。
- 收到 `40035007` 后，优先核对上一批删除是否生效。必要时发起紧急回收，已登记低频临时素材的保护期缩短为 5 秒。每个回收名额只分配一次。仅对明确的配额错误重试素材准备，每轮最多 5 次，累计退避 1.56 秒，另计网络和排队时间。成功后才采信核验过的较低库存上限，有效期 10 分钟。失败后短暂冷却。存在同进程其他任务持有的引用时，允许在 3 秒预算内等待释放后重新尝试。等待其他事件释放引用时不占上传槽位或索引锁。只有自身租约时直接返回配额错误。该预算不包含已发起的网络请求。
- 分页不一致或归属冲突时不接管。尚未从清单消失的删除项单独隔离，整批未生效时暂停下一批。清单服务超时或出现服务端错误时，仅允许在配额报错后尝试一个已登记的临时素材。删除结果不明确时重新核对，限流后暂停回收 30 秒。
- `[qq-bot][MediaGC]` 记录回收目标、候选数、实际删除、重试、等待时间及当前池恢复比例。`[qq-bot][MediaDelivery]` 在拆分时报告进程内已送达的 QQ 普通图片加按钮组合数量、拆分率和后续按钮失败数。统计不包含手写 Markdown。

适配器可从 `alemonjs/platform` 导入 `MediaGC`，按平台、账号、用途及必要的目标范围划分资源池，提供归属校验、过期时间和配额错误识别。未提供删除能力时只淘汰本地缓存。通过可选的 `reconcile` 配置启用完整库存核对。

索引默认保存在工作目录的 `.data/media-gc/`，包含资源标识和使用记录，不保存图片字节和预签名地址。QQ 首次准备素材时同步远端清单，清除失效引用并重建历史记录。远端没有原图哈希，无法从文件名恢复按内容复用的缓存。同机、同一 PID 命名空间、使用同一个本地索引目录的新版进程通过目录锁协调索引写入和删除。事件租约和发送计数同步到独立的 `.leases` 文件，释放失败按 1 至 30 秒退避重试，重新读取时排除已退出进程。上传排队和容量唤醒在进程内协调。跨机器、独立容器和不同目录没有分布式互斥保证。

升级时请一起更新核心与 QQ 适配器，避免新旧进程同时操作同一目录。只有明确确认支持事件租约的适配器会收到续租和释放动作。旧版受保护记录及独立的 `.json.pins` 文件迁移为一次性 24 小时宽限期，重启不会续期。新版索引版本为 2，迁移前保留备份。

索引内容损坏会先备份再从清单恢复。租约损坏或新版索引缺少租约文件时，暂停新增上传和删除至少 5 分钟，已有有效缓存仍可复用，给仍在运行的任务留出重新登记的时间。无法识别的版本、命名空间冲突或无法可靠写入租约时会拒绝相应操作。请保留索引目录，排查日志和目录读写权限。

### 库存漏项与删除安全

每个机器人按素材 ID 合并远端清单与本地仍需保留的记录，再加上在途名额。平台漏报已知图片时，不会仅凭单次库存下降归还容量。清单部分漏项时保留容量占用，但不直接发送缺失引用。再次核验发现素材仍在时可继续复用。仍然缺失时，有原图的请求重新申请名额，只有失效引用的请求会被拦截。

- 缺失且没有明确删除回执时，至少两次完整清单核验相隔 5 分钟仍然缺失，并且没有租约，才能释放名额。只要仍被持有就继续计入占用。外部手工清理库存后，框架可能晚一些才恢复新增上传。
- 整池连续两次返回空清单时，为避免向已清空的账号发送失效图片，停止复用未持有的旧引用。其容量仍需经过观察期。收到明确的过期错误时，仍按原流程使引用失效。
- 平台确认删除后，如果清单继续显示该图片，框架保持隔离并退避核验，不会因为超过 30 秒而再次删除。清单确认消失后归还名额，至少再保留 5 分钟删除记录，以过滤回退的旧清单。
- `media.delete(resource)` 与自动回收使用同一账号锁。仍在准备、发送、被事件持有、处于上表的成功发送后保护期或保护恢复期时，返回失败结果，`result.media?.reason` 为 `MEDIA_BUSY`。框架不会排队延迟删除。常规临时图片交给 GC 即可。引用与平台 ID 不匹配时返回 `MEDIA_SCOPE_MISMATCH`。

这些保护依赖同一索引目录。请同时升级核心和 QQ 适配器，避免旧进程继续写入不包含观察记录的旧格式。

### 查看运行统计

QQ 适配器和核心同时升级后，可通过以下调用读取当前机器人的统计快照。查询只读取内存，不向 QQ 请求库存，不上传素材，也不触发 GC。

```ts
const [media] = useMedia(event);
const { data } = await media.gcStats();
if (data) {
  const { requests, reuseRate, lists, collectionBatches, capacityRejected, platformQuotaErrorRate, delivery } = data;
  console.log({ requests, reuseRate, lists, collectionBatches, capacityRejected, platformQuotaErrorRate, delivery });
}
```

| 指标                                                                                                   | 统计口径                                                                                                                           |
| ------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------- |
| `requests`、`cacheHits`、`joined`                                                                      | 进入库存池的准备请求、成功命中已有缓存、成功合并在途上传。复用率按后两项之和除以请求数计算                                         |
| `uploads`、`uploadAttempts`、`platformQuotaErrors`                                                     | 原生上传成功数、尝试次数（包含重试）、平台实际返回的配额错误。平台错误率以尝试次数为分母                                           |
| `capacityRejected`、`capacityWaits`、`waitMs`                                                          | 本地安全容量或无法核验导致的拒绝、等待其他事件释放的次数及累计毫秒数                                                               |
| `lists`、`listFailures`、`skippedChecks`                                                               | 完整库存读取尝试、失败、已有空间足够而延后删除核验的次数。一次完整读取可能包含多次分页请求                                         |
| `resourceVerifyCount`、`resourceVerifyFailed`                                                          | 为复用引用额外发起的库存核验次数及无法完成核验的请求数                                                                             |
| `unknownReferenceChecked`、`staleReferenceBlocked`                                                     | 未知或存疑引用检查次数、拦截次数                                                                                                   |
| `postSendProtected`、`reuploads1h`                                                                     | 当前有效发送后保护数、最近一小时内发生的回收后重传累计次数。重传仅跟踪最近 512 个内容哈希                                          |
| `delivery.imageTransferFailed`、`delivery.imageTransferRecovered`、`delivery.expiredResourceRecovered` | 首次投递报告转存失败的次数、转存重试恢复次数、失效引用重试恢复次数                                                                 |
| `collectionReasons`                                                                                    | 已发起删除的批次按原因计数。包括 `pressure` 水位压力、`idle` 闲置、`major` 主动大回收、`emergency` 紧急清理和 `quota` 配额恢复     |
| `deleteWaves`、`peakDeleteConcurrency`                                                                 | 删除请求分组次数、单组最大并行请求数，包含首张探测                                                                                 |
| `deleteMs`、`meanDeleteMs`、`deleteWallMs`                                                             | 单次删除请求耗时总和、平均耗时、各组等待时间之和，单位毫秒。并行请求的耗时会重叠                                                   |
| `reuploads5m`                                                                                          | 本进程 GC 成功删除后 5 分钟内再次成功上传相同内容的次数。只跟踪最近至多 512 个内容哈希，历史无哈希素材和显式删除不计入             |
| `inventoryFailures`、`lastInventoryFailure`                                                            | 按原因累计库存核验失败次数和最近一次原因。恢复成功后仍保留历史计数                                                                 |
| `collectionBatches`、`deleted`、`deleteFailures`                                                       | 实际发起删除的回收批次、适配器删除调用成功和失败次数。删除成功仍需清单确认后才能归还名额                                           |
| `activeScopes`、`activeReferences`、`expiredScopes`                                                    | 本进程正在持有的租约数、去重后的在用引用数、超时清理的租约数                                                                       |
| `missingItems`、`pendingDeletes`                                                                       | 本实例最近读取的待确认漏项数和删除后仍待清单确认的数量                                                                             |
| `estimatedUsed`、`lastInventory`、`peakInventory`                                                      | 本地占用估计、最近及最高完整清单数量，均不保证实时性                                                                               |
| `delivery`                                                                                             | 应用进程中进入媒体规划的消息主体尝试、成功、降级成功和失败数。降级率按降级成功数除以成功数计算，组合重试只计一次，独立按钮回执另查 |

以上比例范围为 0 到 1。适配器指标从资源池创建时间 `since` 开始累计。应用侧发送统计按平台和账号分开，最多保留 256 组。重启或池被重新创建后计数可能重置。同机多个进程共享容量记录，各自统计运行数据。跨进程汇总时先合计原始计数再求比率。统计不包含图片、链接、文件名或消息正文。

测试方法和数据见[无 S3 的 30 天模拟](https://github.com/lemonade-lab/alemonjs/blob/main/packages/alemonjs/docs/media-gc-benchmark.md#无-s3-的-30-天模拟)。

### 排查 QQ 库存核验和回收耗时

`[qq-bot][MediaGC]` 中的 `mode` 是调度入口，`reason` 是本轮原因。例如后台 `minor` 也可能因库存压力执行 `pressure` 回收。观察 `inventoryChecks` 和 `inventoryMs` 可以判断清单核验耗时，单次核验可能读取多个分页。`waves`、`peakConcurrency`、`deleteWallMs` 和 `failed` 反映本轮删除分组、峰值并发、实际等待时间及失败请求数。`cacheHitRate` 和 `reuploads5m` 是进程累计指标。`used` 是本轮回收前的清单数量，删除成功后仍需核验才能归还名额。

`stage=inventory` 的告警按原因分别限频，每个原因 10 秒最多记录一次。统计仍逐次累计。QQ 返回的数值错误码和 HTTP 状态在可用时分别记入 `code` 和 `status`。不输出响应正文、图片地址和游标。

| 原因                                                | 检查方向                                         |
| --------------------------------------------------- | ------------------------------------------------ |
| `INVALID_TOTAL`、`INVALID_ITEMS`、`INVALID_ITEM`    | 总数格式、列表类型、单项标识或引用无效           |
| `TOTAL_CHANGED`、`PAGE_OVERFLOW`、`INCOMPLETE_PAGE` | 分页中总数发生变化、返回项过多、终页数量不足     |
| `INVALID_CURSOR`、`REPEATED_CURSOR`、`PAGE_LIMIT`   | 游标类型异常、重复游标或超过翻页保护上限         |
| `DUPLICATE_ID`、`DUPLICATE_REFERENCE`               | 同一完整清单包含重复标识或引用                   |
| `OWNER_MISMATCH`、`LEASE_CONFLICT`                  | 素材归属未通过验证，或在用标识的引用发生冲突     |
| `RATE_LIMITED`、`UNAVAILABLE`、`ETIMEDOUT` 等       | 限流、服务不可用或已识别的网络错误               |
| `INVENTORY_REQUEST_FAILED`                          | 未归类的核验失败，结合 HTTP 状态和平台错误码排查 |

### QQ 历史素材接管

默认自动接管可核验归属的 QQ 历史图片，无需新增配置。优先清理低频临时素材，历史素材按到期时间排序。只有在容量压力或紧急回收时才处理历史图片。能核验机器人 ID 但时间信息缺失、不完整或相互矛盾的条目，需要在间隔至少 10 分钟的多次清单中观察到同一引用。仍在迁移宽限期、使用中、近期使用或明确保护的素材会被跳过。

**升级注意**：QQ 远端清单不区分手工上传、其他服务上传和旧框架生成的图片。旧版本尚未迁移的索引丢失、或索引和独立保护文件同时丢失后，旧手动上传记录也可能进入历史候选。回收会使未登记的长期引用失效。共享机器人的长期素材可通过 `qq-bot.mediaGC.protectedIds` 保留。原有 `takeoverHistory: false` 仍可排除历史图片。多机器人可用 `qq-bot.bots.<AppID>.mediaGC` 覆盖公共配置。

资源标记 `expiration.mode: 'sliding'`，不会伪造固定过期时间。本地缓存只在已知有效窗口内保守复用；服务端查询返回的 expires_at 才作为当前过期快照。外部删除、权限变化等仍可能使发送失败，缓存命中不代表在线有效性保证。

## 上传成功、发送失败

新模型的发送结果在有资源准备时增加可选字段：

```ts
result.media?.stage; // prepare 或 send
result.media?.resources; // 已经完成准备、可供后续复用的资源
result.media?.failure; // 准备/请求异常的原始失败信息（有时存在）
```

准备失败时不发送半条消息；此前成功的资源仍随结果返回。重试时优先使用原图来源，临时引用可能已被回收。框架不会重发可能已经投递的消息。没有新资源的旧发送结果保持原有结构。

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

QQ 群聊与私聊中，含图片的 Markdown 自动启用 `force_verify_image_resource`。平台明确返回 HTTP 400 且错误为素材已删除或过期（40035008、40035009）、图片转存失败（40034004）时，单张可定位的 QQ 素材会被标记为失效。多张不同图片、混合外链或含原始 Markdown 时，适配器会重新核验库存，只清理未通过核验的本地缓存。若核验失败或所有图片都仍有效，保留正常缓存，无法保证重试能恢复。标准发送 Hook 保留原图时最多重新准备并投递一次。只有旧引用、原始 Markdown 文本、返回消息 ID、超时、断线或投递不确定时不做该重试。拒绝转存会报告 `MEDIA_TRANSFER_FAILED`。

引用复用前检查所属机器人、资源 ID、引用和有效期。清单仍列出已过期图片时，它继续占用配额。有效期到达后即使清单缓存未满 60 秒也须重新核验，只有平台确认续期才可继续使用。近期已核验且没有删除、失效或漏项记录的引用可在 60 秒内复用。未知引用或陈旧清单需要核验。无法核验时返回 `MEDIA_VERIFICATION_FAILED`，已失效且没有原图时返回 `MEDIA_EXPIRED`。管理员或其他系统刚删除的素材仍可能在窗口内被提交，由 QQ 转存校验提供额外检查。平台确认投递不能证明每台客户端已经加载图片。
