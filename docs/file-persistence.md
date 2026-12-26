# 文件持久化缺陷记录与回归检查

记录日期为 2026-12-26。修改会话、同步游标、消息队列或配置文件时，先判断数据能否合并，再选择写入方式。

| 数据用途 | 必须保持的行为 | 参考实现 |
| --- | --- | --- |
| 可恢复的会话进度 | 忙时只保留最新值，失效时取消旧值，正常断开时等待刷新 | [QQ Bot 会话](../packages/qq-bot/src/sdk/session.ts) |
| 同一文件的多个字段 | 把读取、合并、替换放入同一个队列，保留其他字段 | [ClawBot 上下文](../packages/wechat-clawbot/src/client.ts) |
| 需要向上游确认的通知 | 保存成功后才确认接收，移除待办也要先写成功 | [微信客服](../packages/wechat-kf/src/driver.ts) |
| 必须同步返回的配置或状态 | 限制阻塞时间，失败时保留旧文件并向调用方报告 | [配置](../packages/alemonjs/src/common/config-files.ts)、[控制台](../packages/alemonjs/src/application/runtime/console/storage.ts)、[CBP](../packages/alemonjs/src/core/cbp/file-transport.ts)、[抖音](../packages/douyin/src/sdk/store/account.ts) |

## 1. Windows 上 QQ Bot 替换会话文件时报 EPERM

**现场现象**　日志包含 `[ws-qqbot] session persistence failed`、`code: 'EPERM'` 和 `syscall: 'rename'`。临时文件已写入，替换 `.data/qq-bot/sessions/<botId>.json` 失败。当前连接仍可处理消息，重启后可能读到旧进度。

**已确认的代码问题**　旧版每次收到带进度的事件都排队写文件。串行队列仍会积压过时进度，替换失败后也可能留下临时文件。日志没有指明哪个进程或权限设置导致 Windows 拒绝替换。持续报错时按 [QQ Bot FAQ 第 8 项](../packages/qq-bot/FAQ.md) 排查。

**修复**　`READY` 立即保存，普通更新按秒合并并去重。文件操作重试耗尽后保留最新进度，30 秒后再试，每分钟最多告警一次。会话失效时清除待写旧值。正常退出应等待 `client.disconnect()` 或 `registry.disconnect()`，强制退出或持续拒写仍可能丢失最近进度。

## 2. ClawBot 并发保存时丢失字段

轮询写入 `syncBuf`，消息处理写入 `contextToken`。两次保存可能读到同一份旧 JSON，各自合并一个字段，再先后覆盖文件。即使两次替换都成功，最后一次仍会覆盖另一次更新。

用两个存储实例对同一机器人执行下列操作，换一个新 ID 重复 100 轮。修复前本地 0 轮保留两个字段，修复后 100 轮全部保留。这是刻意制造的并发条件，不能据此推算线上发生率。

```js
await Promise.all([a.save(id, { syncBuf: 'a' }), b.save(id, { contextToken: 'b' })]);
assert.deepEqual(await a.load(id), { syncBuf: 'a', contextToken: 'b' });
```

现在整个读改写过程按文件路径串行执行。读取失败时只有 `ENOENT` 可以按新文件处理。解析失败或无权读取时保留原件，避免用空对象覆盖已有数据。轮询期间的待写更新按字段合并，较新的值优先。

## 3. 微信客服保存失败后内存与文件不一致

旧实现先修改内存游标或移除待处理通知，再写文件。写入失败后，内存可能已经跳过磁盘上仍待处理的通知。此风险来自代码审查，未确认线上发生过漏单。

现在在队列内复制已提交状态，修改副本并写入，成功后才替换内存状态。回调保存失败时返回失败响应，不能提前返回成功。回归测试将目标文件位置临时设为目录，验证请求返回 500、未派发通知，恢复后只派发随后成功保存的通知。上游重送仍可能产生重复消息，业务处理需考虑幂等。

## 提交前检查

- [ ] 使用 [公共工具](../packages/alemonjs/src/file-storage.ts) 时先创建父目录。用 `writeAtomicFile` 在同目录写临时文件并替换，禁止先删除正式文件或失败后直接截断重写。失败时尽力清理本次临时文件。
- [ ] 多处修改同一文件时，用 `withFileQueue(file, task)` 包住整个读改写过程，删除操作也走同一队列。不要在任务内再次等待同一路径的队列。队列只覆盖同进程内同一模块实例，跨进程共用状态时需指定唯一写入方或使用支持事务的存储。
- [ ] 核对总重试时间。异步替换遇到 `EPERM`、`EACCES`、`EBUSY` 时按 50、100、200、400、800 毫秒最多重试 5 次。同步替换只等待 10、20 毫秒。不要在高频事件处理里调用同步重试。
- [ ] 模拟临时拒写、持续拒写、恢复、并发更新和会话失效。验证旧 JSON 仍可读、新状态不回退、失败不阻塞后续任务。Windows 错误码通过注入模拟，真实目录权限和文件占用需在目标机另行验证。

### 从仓库根目录运行回归

```sh
yarn workspace alemonjs build
yarn workspace @alemonjs/qq-bot test:ws
node --import tsx --import ./tests/platforms/setup.mjs --test tests/platforms/persistence.test.mjs tests/platforms/webhooks.test.mjs
```

[QQ 回归](../packages/qq-bot/tests/session.persistence.mjs)覆盖重试、清理和失效时序。[存储回归](../tests/platforms/persistence.test.mjs)覆盖并发合并和同步替换。[回调回归](../tests/platforms/webhooks.test.mjs)覆盖微信客服确认时机和重启恢复。

### 首次包含修复的 npm 版本

公共入口 `alemonjs/file-storage` 从 `alemonjs@2.1.134` 提供。对应适配器为 `@alemonjs/qq-bot@2.1.51`、`@alemonjs/wechat-clawbot@2.1.3`、`@alemonjs/wechat-kf@2.1.1` 和 `@alemonjs/douyin@2.1.2`。发布时先确认新核心包能从 npm 下载并导入公共入口，再发布依赖它的适配器。上传命令成功后仍需回查公开版本和归档完整性。
