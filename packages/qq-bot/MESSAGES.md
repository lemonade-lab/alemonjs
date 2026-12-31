# 消息类型与格式

[返回 README](./README.md) · [框架开发指南](./FRAMEWORK.md) · [Markdown 图片](#markdown-图片的生命周期) · [单聊建议](#单聊自动建议)

## QQ-Bot 消息类型

QQ-Bot 平台支持的消息类型与 `Format` / `DataEnums` 的对应关系，以及平台特有的构造写法。

### Markdown 图片的生命周期

自动准备和手动上传的 Markdown 图片统一参与框架 Media GC，无需配置 S3。100 张平台库存固定预留 10 张，不提供配置项。从 50、60、70、80 张开始，分别以 45、40、35、30 张为目标分批回收。达到 90 张暂停新增，已有缓存仍可复用。默认接管能核验归属的历史素材。主动上传保留到当前事件结束，自动准备随发送结束释放。使用中的素材主动删除返回 `MEDIA_BUSY`，不会排队删除。清单部分漏项时继续保留缓存和容量，已成功删除但仍在清单中的素材不会重复删除。可用 `useMedia(event)[0].gcStats()` 查询进程内统计。事件或发送仍在使用、处于迁移宽限期或管理员明确保留的图片会被跳过。跨事件引用可能失效，请保留原图。旧索引缺失时，历史图片可能仍被外部业务引用，删除后旧引用会失效。`mediaGC.protectedIds` 可指定保留项，已有的 `mediaGC.takeoverHistory: false` 继续生效。详见[回收策略与升级注意事项](../alemonjs/docs/media.md#qq-历史素材接管)。

素材配额不足且回收后仍无法上传时，若配置了[外部临时存储](../alemonjs/docs/media.md#外部临时存储)，框架优先尝试用外链保留 Markdown 和按钮。没有可用外链时，默认策略会尝试将单图和简单说明改用普通富媒体发送。若必须分开发送，先确认图片成功，再单独尝试发送快捷按钮。新版核心会依次返回图片与按钮的回执，第二条失败时不会重发第一条。普通附件不计入 Markdown 图片池。

### Format → QQ-Bot 类型映射

| Format 构建器                               | DataEnums 类型                          | QQ-Bot 落地                       | 说明                                                 |
| ------------------------------------------- | --------------------------------------- | --------------------------------- | ---------------------------------------------------- |
| `Format.create().addText(text)`             | `Text`                                  | 纯文本 `msg_type: 0`              | 最常用                                               |
| `addMention(userId)`                        | `Mention`                               | `<@user_id>` / `<@everyone>`      | 群聊/单聊有效，频道无 @ 语法                         |
| `Format.createMarkdown().addLink()` 等      | `Markdown`                              | Markdown 消息 `msg_type: 2`       | 需要平台 MD 权限，否则可降级                         |
| `addMarkdownOriginal('**raw**')`            | `MarkdownOriginal`                      | Markdown 原始字符串 `msg_type: 2` | 平台侧直接渲染 raw 文本                              |
| `addImage(url)` / `addImage(buffer)`        | `Image` / `ImageFile` / `ImageURL`      | 富媒体图片 `msg_type: 7`          | 群/单聊先上传富媒体（file_type 1）；频道走 multipart |
| `addAudio(url)`                             | `Audio`                                 | 富媒体语音 `msg_type: 7`          | 群/单聊支持（file_type 3）；频道不支持降级           |
| `addVideo(url)`                             | `Video`                                 | 富媒体视频 `msg_type: 7`          | 群/单聊支持（file_type 2）；频道降级                 |
| `addAttachment(url, options?)`              | `Attachment`                            | 富媒体文件 `msg_type: 7`          | 群/单聊支持（file_type 4）；上传失败时降级           |
| `Format.createButtonGroup().addButton(...)` | `BT.group`                              | 按钮（keyboard）随正文发送        | 群/单聊最多 5 行 × 每行 5 个                         |
| -（直接传 `DataEnums`）                     | `ButtonTemplate`                        | 平台按钮模板 `keyboard.id`        | value 为平台侧模板 ID                                |
| -（直接传 `DataEnums`）                     | `Ark.list` / `Ark.Card` / `Ark.BigCard` | Ark 卡片 `msg_type: 3`            | QQ-Bot 特有，`Format` 无内置构建器                   |
| -（`content` 结构体）                       | `OutgoingMessage.imageTextCard`         | 官方图文卡片 `msg_type: 8`        | 群/单聊支持，无需申请 Ark 模板                       |

### 文本与 @

```ts
import { useMessage, Format } from 'alemonjs';

export default async () => {
  const [message] = useMessage();

  await message.send({
    format: Format.create().addText('欢迎 ').addMention('USER_OPENID').addText(' 加入！')
  });
};
```

### Markdown（需平台权限）

Markdown 内联按钮的 `autoEnter: true` 仅在 C2C 私聊生成 `<qqbot-cmd-enter text="指令" />`，不携带 `show` 等额外属性；群聊与频道自动使用 `<qqbot-cmd-input text="指令" show="标题" />`，点击后填入输入框。`qqbot-cmd-input` 的 `text` 超过 80 个 UTF-16 单元时自动保留前 80 个以内的内容（不拆开 emoji 代理对），在 URL 编码前截断；不追加省略号。生成标签时，适配器对 `text` 和 `show` 分别进行 URL 编码，`addButton` 接收原始文本。此限制不影响按钮键盘的 `action.enter`。手写 `MarkdownOriginal` / `MD.content` 标签由开发者自行保证符合当前会话的平台限制。

使用 `Format.createMarkdown()` 链式构建：

```ts
import { useMessage, Format } from 'alemonjs';

export default async () => {
  const [message] = useMessage();

  const md = Format.createMarkdown()
    .addTitle('今日推荐')
    .addSubtitle('副标题')
    .addText('正文内容')
    .addBold('加粗')
    .addItalic('斜体')
    .addLink('显示文本', 'https://example.com')
    .addImage('https://img.url', { width: 200, height: 100 })
    .addCode('console.log(1)', { language: 'ts' })
    .addList('选项一', '选项二')
    .addBlockquote('引用')
    .addDivider();

  await message.send({ format: Format.create().addMarkdown(md) });
};
```

> 未开通 MD 权限时发送会失败，可在配置中开启 `markdownToText: true` 强制降级为纯文本。

### QQ 专用 Markdown 扩展

任务列表、LaTeX 和相关文字效果属于 QQ 特殊 Markdown，不扩展通用 `Format` API。使用平台专用入口，通过已有的原始内容方法接入：

```ts
import { QQMarkdown } from '@alemonjs/qq-bot/markdown';

const md = Format.createMarkdown()
  .addContent(QQMarkdown.taskList({ text: '已完成', checked: true }))
  .addContent(QQMarkdown.math(String.raw`\frac{a}{b}`, { block: true }))
  .addContent(QQMarkdown.color('提示', 'red'));
await message.send({ format: Format.create().addMarkdown(md) });
```

详见 [QQ 专用扩展说明](./MARKDOWN_EXTENSIONS.md)。仅用于支持该语法的 QQ Markdown 会话；跨平台与纯文本内容由业务自行选择，不提供自动降级承诺。

### 按钮（BT.group）

群聊和私聊会合并同一条消息中的按钮组，最多 **5 行**，每行最多 **5 个**按钮。超限在上传前返回 `MESSAGE_COMBINATION_UNSUPPORTED`。旧版 `ButtonGroup` 和 `BT.group` 均可用。

| 消息组合                        | 默认发送计划                             |
| ------------------------------- | ---------------------------------------- |
| 单张普通图片                    | 保留普通富媒体                           |
| 文字、链接或提及 + 按钮         | Markdown + 键盘                          |
| 普通图片或 Markdown 素材 + 按钮 | Markdown 图片 + 键盘                     |
| 音频、视频或文件 + 按钮         | 保留富媒体，按钮显示为文字，回执标记降级 |
| Markdown 正文 + 普通图片        | 将图片嵌入 Markdown                      |

群聊与私聊使用 `message.inspect(format)` 即可查看发送计划。默认策略从第一条起就按上表准备，避免先上传普通附件再被拒。要求保留原消息类型时使用 `strict`，需要转换的组合将在准备阶段返回错误。音视频或文件需要可点击按钮时，请将按钮与附件分开发送。

如果平台明确拒绝 Markdown 搭配键盘，当前机器人客户端会按群聊或私聊记住限制 30 分钟。期间相同组合在准备阶段失败，重启或缓存过期后重新判断。只有最终请求明确返回组合不支持且没有投递凭据时才能学习限制。

超时、断连、服务端异常、按钮权限不足、通用参数错误、无法识别的错误文案或响应携带消息 ID 时均不自动重发。原生请求成功但客户端没有显示按钮时，框架无法据此判定限制。

`markdownToText: true` 优先，按钮按原有配置转成文字。下拉选择和卡片在 QQ 群聊和私聊中以可读文字展示，不触发选择回调。图片转换优先复用已有 Markdown 素材，公网 URL 直接嵌入，本地图片可能占用素材额度。普通富媒体凭据无法还原为原图。

#### 数据结构

每个按钮最终发送到 QQ 平台的结构如下（适配器自动生成，`rawData` 可透传覆盖任意字段）：

```jsonc
{
  "keyboard": {
    "content": {
      // 小按钮样式（可选）：整个键盘使用小号按钮
      "style": { "font_size": "small" },
      "rows": [
        {
          "buttons": [
            {
              "id": "1",
              "render_data": {
                "label": "按钮文字",
                "visited_label": "点击后文字",
                "style": 0 // 0 灰色线框 / 1 蓝色线框 / 3 红框 / 4 蓝底白字
              },
              "action": {
                "type": 2, // 0 跳转链接 / 1 回调 / 2 指令
                "permission": { "type": 2, "specify_user_ids": [], "specify_role_ids": [] },
                "data": "指令或链接",
                "enter": false, // 指令按钮点击后自动发送
                "reply": false, // 指令按钮带引用回复
                "anchor": 0, // 1 唤起选图器（仅单聊）
                "click_limit": undefined, // 可操作点击次数限制
                "at_bot_show_channel_list": false, // 弹出子频道选择器
                "unsupport_tips": "当前客户端不支持此操作",
                // 点击确认弹窗（可选）
                "modal": { "content": "是否确认操作?", "confirm_text": "是", "cancel_text": "否" }
              }
            }
          ]
        }
      ]
    }
  }
}
```

#### 基本用法

```ts
import { useMessage, Format } from 'alemonjs';

export default async () => {
  const [message] = useMessage();

  const bt = Format.createButtonGroup()
    .addRow()
    .addButton('指令按钮', '/command', { type: 'command' })
    .addButton('跳转链接', 'https://example.com', { type: 'link' })
    .addRow()
    .addButton('自动回车', '/auto', { type: 'command', autoEnter: true });

  await message.send({ format: Format.create().addText('请选择').addButtonGroup(bt) });
};
```

#### 按钮样式（4 种）

`render_data.style` 对应关系，通过 `options.style` 设置（样式名或数字均可）：

| 样式名        | 样式编号 | 说明             |
| ------------- | -------- | ---------------- |
| `'gray'`      | `0`      | 灰色线框（默认） |
| `'blue'`      | `1`      | 蓝色线框         |
| `'red'`       | `3`      | 红框             |
| `'blue-fill'` | `4`      | 蓝底白字         |

```ts
await message.send({
  format: Format.create().addButtonGroup(
    Format.createButtonGroup()
      .addRow()
      .addButton('灰框', '/a', { style: 'gray' })
      .addButton('蓝框', '/b', { style: 'blue' })
      .addButton('红框', '/c', { style: 'red' })
      .addButton('蓝底白字', '/d', { style: 'blue-fill' })
  )
});
```

#### 小按钮样式

小按钮是**整个按钮消息的全局配置**（`keyboard.content.style = { font_size: 'small' }`），在按钮组上调用一次 `.smallButton()` 即可让整组按钮全部变小，按钮本身仍按普通按钮书写，无需逐按钮设置：

```ts
// 只需在按钮组上设置一次 .smallButton()
const bt = Format.createButtonGroup()
  .smallButton() // 全局小按钮样式
  .addRow()
  .addButton('选项一', '/opt1')
  .addButton('选项二', '/opt2');

await message.send({ format: Format.create().addText('小按钮键盘').addButtonGroup(bt) });
```

> 等效的原始协议写法：`keyboard.content.style = { font_size: 'small' }`（放在 `keyboard.content` 层级，对整个键盘生效）。

#### 点击确认弹窗

按钮点击后弹出确认框（`action.modal`），确认后才继续执行：

```ts
await message.send({
  format: Format.create().addButtonGroup(
    Format.createButtonGroup()
      .addRow()
      .addButton('领取奖励', '/reward', {
        type: 'command',
        modal: { content: '确定要领取奖励吗？', confirmText: '领取', cancelText: '取消' }
      })
  )
});
```

#### options 说明

| 选项                   | 类型                                             | 说明                                                                  |
| ---------------------- | ------------------------------------------------ | --------------------------------------------------------------------- |
| `type`                 | `'command'` \| `'link'` \| `'call'`              | 指令按钮（默认，点击在输入框插入指令）/ 跳转链接 / 回调按钮           |
| `data`                 | string                                           | 按钮携带的数据（`type=command` 为指令文本，`type=link` 为跳转 URL）   |
| `autoEnter`            | boolean                                          | 指令按钮点击后自动发送                                                |
| `style`                | `'gray'` \| `'blue'` \| `'red'` \| `'blue-fill'` | 按钮样式（见上表）                                                    |
| `modal`                | `{ content?, confirmText?, cancelText? }`        | 点击确认弹窗，确认后继续执行                                          |
| `permission`           | `{ type?, userIds?, roleIds? }`                  | 操作权限：`type` 0 指定用户 / 1 仅管理 / 2 全部（默认）/ 3 指定身份组 |
| `toolTip`              | string                                           | 无权限点击时的提示                                                    |
| `reply`                | boolean                                          | 指令按钮带引用回复本消息                                              |
| `anchor`               | number                                           | `1` 点击后唤起选图器（仅单聊场景客户端支持）                          |
| `clickLimit`           | number                                           | 可操作点击次数限制（默认不限）                                        |
| `atBotShowChannelList` | boolean                                          | 指令按钮点击后弹出子频道选择器                                        |
| `rawData`              | object                                           | 透传的原始按钮数据（可覆盖 `render_data` / `action` 任意字段）        |

> 兼容旧写法：`data` 传对象 `{ click, confirm, cancel }` 也会转换为确认弹窗（`content=click`、`confirm_text=confirm`、`cancel_text=cancel`）。

点击按钮后触发 `INTERACTION_CREATE` 事件（`interaction.create`），`data.resolved.button_data` 即按钮的 `data`，适配器已自动回应（解除 loading）。

### Ark 卡片（QQ-Bot 特有）

`Format` 没有内置 Ark 构建器，直接以 `DataEnums` 传入：

```ts
import { useMessage } from 'alemonjs';

export default async () => {
  const [message] = useMessage();

  await message.send({
    format: [
      {
        type: 'Ark.Card',
        value: {
          title: '标题',
          cover: 'https://example.com/cover.png',
          link: 'https://example.com',
          subtitle: '副标题',
          decs: '描述',
          prompt: '提示语',
          metadecs: '元描述'
        }
      }
    ]
  });
};
```

| 类型          | 对应模板 | 说明                            |
| ------------- | -------- | ------------------------------- |
| `Ark.list`    | 模板 23  | 列表（`[tip, content]`）        |
| `Ark.Card`    | 模板 24  | 图文卡片（标题/封面/链接/描述） |
| `Ark.BigCard` | 模板 37  | 大卡片                          |

> 模板详情参考官方文档 `server-inter/message/type/template/template_23.md`、`template_24.md`、`template_37.md`。

### 图文卡片（msg_type: 8）

官方图文卡片（“标题 + 描述 + 图片 + 跳转链接”），无需申请 Ark 模板，群聊与单聊均支持。通过 `message.send` 的 `content` 结构体发送：

```ts
import { useMessage } from 'alemonjs';

export default async () => {
  const [message] = useMessage();

  await message.send({
    content: {
      imageTextCard: {
        title: 'iPhone 17 Pro 正式发布',
        description: '全新 A20 芯片 / 钛金属机身 / 支持卫星通信',
        url: 'https://example.com/page',
        picUrl: 'https://example.com/cover.png'
      }
    }
  });
};
```

字段要求（适配器发送前本地校验）：

| 字段          | 必填 | 说明                                      |
| ------------- | ---- | ----------------------------------------- |
| `title`       | ✅   | 卡片标题，1~50 字符                       |
| `description` | ✅   | 卡片描述，1~200 字符                      |
| `url`         | ✅   | 点击跳转链接，必须 `https://`，≤1024 字符 |
| `picUrl`      | ✅   | 封面图链接，必须 `https://`，≤1024 字符   |

> - 图文卡片与 `text`、`markdown`、`media`、`card`（Ark）互斥，一次发送只能选择其中一种正文
> - 属于被动回复消息，适配器自动携带 `msg_id` / `event_id`
> - Ark 模板卡片（`card` / `Ark.*`）仍按 `msg_type: 3` 发送，不受影响

### 富媒体（图片 / 视频 / 音频 / 文件）

群聊与单聊支持图片、视频、语音、文件富媒体消息（`msg_type: 7`，先上传获取 `file_info`）。适配器按类型自动选择 `file_type` 并上传：

| 类型                                    | `file_type` | 格式     | 软限制 | 群聊 | 单聊 | 频道            |
| --------------------------------------- | ----------- | -------- | ------ | ---- | ---- | --------------- |
| 图片 `Image` / `ImageFile` / `ImageURL` | 1           | png、jpg | 20 MB  | ✅   | ✅   | ✅（multipart） |
| 视频 `Video`                            | 2           | mp4      | 30 MB  | ✅   | ✅   | ❌ 降级         |
| 语音 `Audio`                            | 3           | silk     | 20 MB  | ✅   | ✅   | ❌ 降级         |
| 文件 `Attachment`                       | 4           | 不限     | 200 MB | ✅   | ✅   | ❌ 降级         |

```ts
import { useMessage, Format } from 'alemonjs';

export default async () => {
  const [message] = useMessage();

  // 图片（URL / Buffer）
  await message.send({ format: Format.create().addImage('https://example.com/a.png') });
  // 视频（URL / file:// / base64:// / Buffer）
  await message.send({ format: Format.create().addVideo('https://example.com/a.mp4') });
  // 语音（silk 格式）
  await message.send({ format: Format.create().addAudio('https://example.com/a.silk') });
  // 文件
  await message.send({ format: Format.create().addAttachment('https://example.com/a.zip', { filename: 'a.zip' }) });
};
```

> 说明：
>
> - 富媒体消息（`msg_type: 7`）无法携带原生 Markdown/按钮，适配器会将 MD/按钮降级为文本合入 `content`，并移除已作为富媒体发送的占位符
> - 值支持 `https://` / `http://`（自动拉取转 base64）、`file://` 本地路径、`base64://`、Buffer
> - 超过软限制时降级为文件类型，超过 200 MB 硬限制返回错误
> - 大于 10MB 的文件自动走分片上传流程
> - 频道（Guild）接口仅支持图片（`file_image`），视频/音频/文件在频道场景降级为 `[视频]` / `[音频]` / `[附件]` 占位文本

### 降级策略

`markdownToText` 与 `hideUnsupported` 两个配置项控制不支持类型的降级行为（见 [配置](./README.md#配置)）：

- `markdownToText: true`：Markdown 与按钮全部转为纯文本发送，适合没有 MD 权限的机器人
- `hideUnsupported: 1~4`：按级别隐藏不支持的占位符（`[视频]`、`[音频]` 等），转换后内容为空则跳过发送

### 提及用户与全体成员

沿用框架构造器，适配器生成 QQ 文本交互标签：

```ts
const [message] = useMessage(event);

// 群聊或文字子频道全体提及：需要机器人拥有相应权限。
await message.send({
  format: Format.create().addMention('everyone').addText('公告')
});

// Markdown 中同样使用标准提及节点。
await message.send({
  format: Format.create().addMarkdown(Format.createMarkdown().addMention('everyone').addText('公告'))
});

// 群聊或文字子频道提及指定用户。
await message.send({
  format: Format.create().addMention('USER_ID', { belong: 'user' }).addText('通知')
});
```

群聊及频道全体提及输出 `<qqbot-at-everyone />`，群聊及频道用户提及输出 `<qqbot-at-user id="USER_ID" />`，替换即将弃用的旧协议。普通文本、原生 Markdown 和混合正文均支持；C2C 不生成群专用的全体提及标签。Markdown 降级时，其提及节点显示为可读文本 `@全体成员`。

依据 [2026-10-26 官方更新记录](https://bot.q.qq.com/wiki/develop/api-v2/changelog.html)，群聊文本及 Markdown 支持全体提及，机器人必须为群管理员，每群每天仅可发送 1 次；权限和次数由 QQ 平台校验，适配器不做本地配额推算或自动重试。C2C 不支持群全体提及；手写 Markdown 标签仍按原文传递。参见 [官方文本交互说明](https://bot.q.qq.com/wiki/develop/api-v2/server-inter/message/trans/text-chain.html#使用-能力)。

<a id="suggestions"></a>

## 单聊自动建议

```ts
const [message] = useMessage(event);
await message.send({ content: { text: '已完成查询' }, suggestions: ['查看详情', '重新查询'] });
```

[单聊文本和 Markdown](https://bot.q.qq.com/wiki/develop/api-v2/autogen/api/v2_users_user_openid_messages.post.html)可附带 1 至 3 条非空建议，每条最多 20 个 Unicode 码点。不需要时省略 `suggestions`。SDK 使用 `suggest_prompt: [{ text: '查看详情' }]`。

[流式消息](https://bot.q.qq.com/wiki/develop/api-v2/autogen/api/v2_users_user_openid_stream_messages.post.html)在同一条流内复用回复 ID 和序号，分片索引递增。普通结束沿用 `complete`（10）。需要建议时可先发 `suggesting`（11），最终用 `finished` 或带建议的 `complete`（20），不能提前发送 10。只有 20 能携带建议。

```ts
const first = await message.stream({ text: '已完成查询', mode: 'replace', state: 'generating', index: 0, sequence: 1 });
if (first.code === ResultCode.Ok) {
  await message.stream({ text: '', state: 'finished', index: 1, sequence: 1, streamId: first.data.id, suggestions: ['继续查询'] });
}
```

使用 SDK 管理流时可调用 `streamComplete(streamId, ['继续查询'])`，省略第二个参数保留原结束方式。
