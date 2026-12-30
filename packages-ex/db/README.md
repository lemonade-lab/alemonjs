# [https://alemonjs.com/](https://alemonjs.com/)

提供 Redis、Sequelize、本地文件和 S3 兼容对象存储。插件需要长期保存文件时，见[持久桶与临时桶](#持久桶与临时桶)。

当前 SQL 方言支持：

- `pgsql`
- `mysql`
- `sqlite`

```ts
import { getIoRedis, getSequelize } from '@alemonjs/db';

export const Redis = getIoRedis();
export const sequelize = getSequelize();
```

## 安装

```sh
yarn add @alemonjs/db -W
```

`@alemonjs/db` 不再内置 SQL 驱动。  
如果你要使用 SQL 能力，需要按实际方言额外安装对应包：

```sh
# PostgreSQL
yarn add pg -W

# MySQL
yarn add mysql2 -W

# SQLite
yarn add sqlite3 -W
```

## 多实例

已有配置和调用方式可以继续使用。只有需要连接多套存储时才添加 `db.instances`。每个实例可以只配置用到的服务，也可以同时配置 SQL、Redis、本地文件和两个 S3 桶。

```yaml
db:
  # 默认实例继续使用原有配置
  dialect: sqlite
  sqlite:
    storage: ./data/default.sqlite
  instances:
    game:
      dialect: mysql
      mysql:
        host: 127.0.0.1
        port: 3306
        database: game
        user: game
        password: "替换为数据库密码"
      filesDir: ./data/files
    user:
      dialect: pgsql
      pgsql:
        host: 127.0.0.1
        database: users
        user: app
        password: "替换为数据库密码"
    cache:
      redis:
        host: 127.0.0.1
        port: 6379
        db: 1
    assets:
      s3:
        persistent:
          endpoint: https://s3.example.com
          bucket: game-archive
          region: us-east-1
          accessKeyId: "替换为持久桶密钥 ID"
          secretAccessKey: "替换为持久桶密钥"
        temporary:
          endpoint: https://s3.example.com
          bucket: game-cache
          region: us-east-1
          accessKeyId: "替换为临时桶密钥 ID"
          secretAccessKey: "替换为临时桶密钥"
```

```ts
import {
  getSequelize, getIoRedis, createFileStore,
  createPersistentBucketStore, createTemporaryBucketStore
} from '@alemonjs/db';

const main = getSequelize();           // 默认实例
const game = getSequelize('game');     // 具名 MySQL 连接池
const user = getSequelize('user');     // 具名 PostgreSQL 连接池
const cache = getIoRedis('cache');
await game.authenticate();
await cache.ping();

const files = createFileStore({ instance: 'game', name: '@demo/game' });
const archive = createPersistentBucketStore({ instance: 'assets', name: '@demo/game' });
const previews = createTemporaryBucketStore({ instance: 'assets', name: '@demo/game' });
```

### 配置选择与隔离

- `getSequelize()`、`getIoRedis()` 和原有的配置对象参数都使用默认实例。首次初始化决定其配置，后续调用复用连接。指定具名实例请直接传字符串。
- 文件和桶工厂的字符串参数仍表示插件名。对象参数中的 `instance` 选择存储实例，`name` 选择插件。在插件上下文中可以省略 `name`。例如 `createFileStore({ instance: 'game' })`。
- 实例名区分大小写，限 1 到 64 位英文字母、数字、下划线和连字符，首位不能是连字符，禁止原型属性名。无参调用才选择默认实例，字符串 `'default'` 表示名为 default 的独立实例。
- 按名称先查 `db.instances`，缺少该名称才查 `'@alemonjs/db'.instances`，选中后整项使用。缺少实例、服务或必填字段会抛错。具名实例不会借用默认密码、顶层配置、其他实例或框架 `media.storage`。原有临时桶继承规则仅适用于默认实例。
- 具名 SQL 需明确指定 `dialect` 和对应配置。SQLite 要求 `storage`，MySQL 和 PostgreSQL 要求 `database` 或包含库名的 `uri`。缺驱动直接报错。下文自动推断与回退仅针对默认实例。
- 具名 Redis 至少指定 `host` 或 `db`，省略时分别使用 127.0.0.1 和 0，端口默认 6379。按需填写 `username` 和 `password`。具名连接默认不执行服务端持久化配置或关闭前的 SAVE。只有明确配置 `redis.persistence.enabled: true` 才会尝试调整整台 Redis 的持久化策略。手动调用 `manualSave('cache')` 也会影响整个 Redis 服务。
- SQL 和 Redis 隔离连接对象。要隔离数据，请配置不同的数据库、SQLite 文件或 Redis 逻辑库。两个实例指向同一数据库时仍会共享其中的数据。
- 具名文件要求显式配置 `filesDir`。目录为 `<filesDir>/~instances/<实例名的 UTF-8 十六进制>/<插件名>/`。具名桶在原有 `alemonjs/db/` 或 `alemonjs/temp/db/` 之后加入 `~instances/<实例名>/`，再拼接插件名。默认目录和对象键保持不变。切换到具名实例前，如需沿用旧数据，请自行迁移。

### 初始化与关闭

同一进程同一份 DB 模块内，SQL 和 Redis 各自按名称延迟创建。并发获取同名实例会复用同一个对象。构造失败不缓存，修正配置后可重试。客户端创建成功仅表示对象已创建，服务是否可用请用 `authenticate()`、`ping()` 或 `checkRedisHealth('cache')` 检查。健康检查不会创建连接。多个进程各自维护连接池。

| 操作 | 作用 |
| --- | --- |
| `closeSequelize('game')` / `closeRedis('cache')` | 仅关闭指定类型的具名连接 |
| `closeInstance('game')` | 关闭同名 SQL 和 Redis，省略参数只关闭默认实例 |
| `closeAllSequelize()` / `closeAllRedis()` | 按类型关闭默认和全部具名连接 |
| `closeAllInstances()` | 关闭全部 SQL 和 Redis，适合应用停机时调用 |

关闭前先停止接收相关业务请求，等待正在使用连接的任务完成。并发关闭同一连接只释放一次，关闭期间获取目标实例会抛错。批量关闭会等待所有目标完成，失败时抛出 `AggregateError`。关闭完成后可重新获取实例并读取新配置。请用以上 API 管理共享连接，避免插件单独调用底层连接的 `close()` 或 `quit()`。文件和桶实例没有长期持有的数据库连接，修改配置后重新创建即可。

## 默认实例的方言选择规则

### 1. 代码显式传入 `dialect`

```ts
const sequelize = getSequelize({
  dialect: 'pgsql'
});
```

优先级最高。

- 如果对应驱动已安装，直接使用该方言
- 如果对应驱动未安装，不会立即中断
- 会打印 `warn`
- 然后尝试回退到 `sqlite`
- 如果 `sqlite3` 也未安装，则提示当前环境无法使用 SQL 能力

### 2. 配置文件显式写了 `db.dialect`

```yaml
db:
  dialect: pgsql
```

语义与代码显式指定一致：

- 缺驱动时打印 `warn`
- 尝试回退到 `sqlite`
- 如果 `sqlite3` 也不可用，则提示无法使用

### 3. 完全未指定 `dialect`

框架会自动探测：

1. 已配置且可用的 `pgsql`
2. 已配置且可用的 `mysql`
3. `sqlite`

如果一个可用 SQL 驱动都没有，则提示安装：

- `pg`
- `mysql2`
- `sqlite3`

## 配置示例

### PostgreSQL

```yaml
db:
  dialect: pgsql
  pgsql:
    host: '127.0.0.1'
    port: 5432
    user: 'postgres'
    password: 'Postgres123456!'
    database: 'alemonjs'
  redis:
    host: '127.0.0.1'
    port: 6379
    password: ''
    db: 0
```

### MySQL

```yaml
db:
  dialect: mysql
  mysql:
    host: '127.0.0.1'
    port: 3306
    user: 'root'
    password: 'Mysql123456!'
    database: 'alemonjs'
```

### SQLite

```yaml
db:
  dialect: sqlite
  sqlite:
    storage: './data/alemonapp.db'
```

## 使用示例

```ts
import { getSequelize } from '@alemonjs/db';

export const sequelize = getSequelize({
  dialect: 'pgsql'
});
```

如果你明确写了 `dialect: 'pgsql'`，但没有安装 `pg`，框架会：

1. 打印 warning
2. 尝试使用 `sqlite`
3. 若 `sqlite3` 也未安装，则提示无法使用 SQL 能力

## Redis 说明

Redis 仍然内置使用 `ioredis`，不需要额外安装驱动。

## 插件文件存储

在插件的 `register` 或消息处理函数中调用 `createFileStore()`，默认使用框架 `getCurrentAppName()` 返回的应用名。目录在创建时绑定，之后跨上下文使用也不会改变。流方法直接返回 Node.js 原生流，其他文件操作返回 Promise。首次写入自动创建父目录，无需连接 SQL 或 Redis。

```ts
import { createFileStore } from '@alemonjs/db';

// 在 @demo/game 的消息处理函数中
const files = createFileStore();
await files.writeFile('players/42.json', JSON.stringify({ level: 1 }));
const player = JSON.parse(await files.readFile('players/42.json', 'utf8'));
```

默认写入工作目录下的 `data/files/@demo/game/players/42.json`。可以通过 `db.filesDir` 指定统一根目录，变更目录前自行迁移已有文件。省略编码时 `readFile` 返回 Buffer。还提供 `appendFile`、`mkdir`、`readdir`、`exists`、`stat`、`rename`、`unlink`。

独立脚本或没有插件上下文时，请使用 `createFileStore('@demo/game')`。显式名称优先，无法自动获取名称时无参调用会抛错。若已有数据使用自定义名称，请继续传入原名称以沿用原目录。

路径使用以插件目录为起点的相对路径，层级用 `/` 分隔。拒绝绝对路径、上级目录和链接。请勿直接使用玩家输入指定插件名。目录划分用于统一存放文件，同进程插件仍需相互信任。

### 目录、独占创建与时间戳

```ts
const files = createFileStore();
await files.mkdir('jobs/42', { exclusive: true });
await files.mkdir('jobs/42/chunks', { recursive: false });
await files.writeFile('jobs/42/state.json', '{}', { flag: 'wx', encoding: 'utf8' });
const now = new Date();
await files.utimes('jobs/42/state.json', now, now);
await files.rmdir('jobs/42/chunks');
await files.rm('jobs/42', { recursive: true, force: true });
```

- `mkdir(path)` 默认递归创建目录，已存在的目录可以复用。`recursive: false` 只创建末级目录，缺少业务父目录会报 `ENOENT`。插件自身的根目录仍会自动初始化。`exclusive: true` 保留自动补齐父目录的能力，要求目标目录首次创建。两种方式在目标目录已存在时均报 `EEXIST`。
- `writeFile(path, data, options?)` 接受编码字符串或包含 `encoding`、`mode`、`flag`、`signal`、`atomic`、`cleanupOnError` 的选项。默认覆盖写入，`a` 追加，`wx` 和 `ax` 独占创建，目标已存在时返回 `EEXIST`。还支持 `r+`、`w+`、`wx+`、`a+`、`ax+`。新文件默认权限为 `0o600`，新目录为 `0o700`，实际权限受系统 umask 影响。
- 文件和目录的独占创建由文件系统执行，无需预先调用 `exists()`。独占仅约束创建动作，后续普通写入仍可覆盖文件。
- `utimes(path, atime, mtime)` 依次修改访问时间和修改时间，可传 Date、Unix 秒数或相应数字字符串。
- `rmdir(path)` 仅删除空目录，传 `{ recursive: true }` 可删除整棵目录树。`rm(path)` 默认删除文件，支持 `recursive`、`force`、`maxRetries` 和 `retryDelay`。`force: true` 忽略目标不存在的错误。两种方法均禁止删除插件根目录。递归清理时子目录内的符号链接只删除链接本身。

### 流式读写

```ts
import { pipeline } from 'node:stream/promises';

const files = createFileStore();
await pipeline(
  files.createReadStream('video.bin', { start: 0, end: 1023 }),
  files.createWriteStream('chunks/first.bin', { flags: 'wx' })
);
```

`start` 和 `end` 是从 0 开始的字节偏移，包含结束位置。上例最多复制 1024 字节。两个流均支持 `encoding` 和正整数 `highWaterMark`。偏移必须是非负安全整数，结束位置不能小于开始位置。追加模式不能指定 `start`。局部覆盖已有文件时使用 `{ flags: 'r+', start: 128 }`。

### 写入与失败处理

`writeFile()` 和 `createWriteStream()` 都接受 `flag` 或 `flags`。两个值冲突、未知选项或非法范围会在打开文件前报错。流的参数校验错误会同步抛出，打开、传输和提交错误通过流的 `error` 传递。建议在同一个 `try` 块内创建流并等待 `pipeline()`。

| 写入方式 | 目标文件何时可见 | 出错时的行为 |
| --- | --- | --- |
| 默认覆盖 `w`、`w+` | 同目录临时文件写完后原子替换，流在替换成功后才发出 `finish` | 提交前失败或取消会保留旧内容，并清理临时文件 |
| 独占 `wx`、`ax` 及其 `+` 形式 | 打开时立即占用文件名，其他读取者可能看见部分内容 | 默认清理本次创建的文件，若需断点续传可设 `cleanupOnError: false` |
| 独占加 `atomic: true` | 写完后通过同目录硬链接提交，要求文件系统支持硬链接 | 并发提交只有一个成功，其他调用收到 `EEXIST`，请以最终结果判断成功 |
| 追加、`r+` 或覆盖时显式设 `atomic: false` | 原地写入，覆盖时打开即截断 | 已写入的内容无法自动回滚，普通追加和 `r+` 不支持原子替换 |

```ts
// 只在完整下载后公开新文件，已有文件不覆盖
await pipeline(source, files.createWriteStream('downloads/archive.zip', { flags: 'wx', atomic: true }));
```

原子替换需要父目录写权限，会改变文件身份。需要保留原文件身份或原地修改时可显式使用 `atomic: false`。原子替换不保证断电持久性，也不为多次读改写提供事务。

同一份 DB 模块中，共享根目录的实例会协调路径检查、打开、删除、重命名和提交。递归删除或移动含活动临时文件的目录会报 `EBUSY`。`rm()` 在调用时固定删除选项。路径拒绝未配对的 Unicode 代理字符。在大小写不敏感的文件系统上，插件目录名必须与磁盘实际大小写一致。

请将 `filesDir` 放在受信任的目录中。FileStore 在打开和提交时复核目录及文件身份，但无法阻止其他进程直接替换目录。若外部移动目录、强制结束进程或移除写权限，可能留下需要人工确认的临时文件。

## 持久桶与临时桶

在插件事件处理函数里调用 `createPersistentBucketStore()` 或 `createTemporaryBucketStore()` 会绑定当前插件和配置。独立脚本可传入 `createPersistentBucketStore('@demo/game')`，临时桶用 `createTemporaryBucketStore('@demo/game')`。已有实例不会随配置变化切换存储桶，修改配置后请重新创建实例。

| 调用 | 配置选择 | 插件对象前缀 |
| --- | --- | --- |
| `createPersistentBucketStore()` | 必须独立配置 `db.s3.persistent` | `alemonjs/db/@demo/game/` |
| `createTemporaryBucketStore()` | 优先 `db.s3.temporary`，仅省略该项时复用框架 `media.storage` | `alemonjs/temp/db/@demo/game/` |

### 持久桶

在 `alemon.config.yaml` 中填写下列配置。只使用 SQL、Redis、本地文件或临时桶时无需配置持久桶。创建持久桶实例时，缺少配置或凭据不完整会直接报错，不会向任何临时桶写入。

```yaml
db:
  s3:
    persistent:
      endpoint: https://s3.example.com
      bucket: game-archive
      region: us-east-1
      accessKeyId: "替换为持久桶访问密钥 ID"
      secretAccessKey: "替换为持久桶访问密钥"
```

```ts
import { createPersistentBucketStore } from '@alemonjs/db';

const archive = createPersistentBucketStore();
const key = 'players/42/avatar.png';
await archive.put(key, imageBuffer, 'image/png');
const saved = await archive.get(key); // Buffer 或 null
const url = await archive.signedUrl(key, 900); // 私有桶的限时下载链接
```

持久对象不参与框架 Media GC，事件结束、机器人重启和下载链接过期都不会触发框架删除。请在存储服务端排除持久前缀的自动过期规则，重要数据建议启用版本控制和备份。同名写入会替换当前对象。长期保存相对 key 和插件名，重新访问时再生成链接。

### 临时桶

```ts
import { createTemporaryBucketStore } from '@alemonjs/db';

const temp = createTemporaryBucketStore();
await temp.put('previews/42.png', preview, 'image/png');
const link = await temp.signedUrl('previews/42.png', 300);
```

已配置框架 `media.storage` 时，省略 `db.s3.temporary` 即可复用其 S3 连接和公网地址。要明确使用独立的临时桶，将以下配置合并到同一个 `db.s3` 下。

```yaml
db:
  s3:
    temporary:
      endpoint: https://s3.example.com
      bucket: game-cache
      region: us-east-1
      accessKeyId: "替换为临时桶访问密钥 ID"
      secretAccessKey: "替换为临时桶访问密钥"
      publicUrl: https://cdn.example.com
```

将 `db.s3.temporary` 设为 `false` 可禁止继承框架配置并禁用临时桶。显式配置不完整、无权限或服务故障都会报错，不会切换桶。临时对象可能随时过期，请在 S3 服务端为 `alemonjs/temp/db/` 设置生命周期。复用框架桶时，已有的 `alemonjs/temp/` 规则也会覆盖该前缀。只有链接过期并不会删除文件。

### 方法与部署

| 方法 | 行为 |
| --- | --- |
| `getWithETag(key)` | 从同一次读取中返回 `{ data, etag }`，缺失对象返回 `null` |
| `update(key, change, contentType?)` | 串行读取并按 ETag 条件写入。同步回调接收 Buffer 或 null，返回字符串或 Uint8Array |
| `put(key, data, contentTypeOrOptions?)` | 单次 PUT，接受字符串、Buffer 或 Uint8Array，返回 `{ key, size, etag }` |
| `get(key)` / `exists(key)` | 读取二进制或检查存在性。只有确认 `NoSuchKey` 才返回 `null` / `false`。HEAD 返回无错误码的 404 时会用 GET 确认 |
| `list({ prefix, limit, cursor }?)` | 列举插件前缀下的对象，返回 `{ items, cursor }`。默认 100 条，最多 1000 条。传回 cursor 读取下一页 |
| `delete(key)` | 删除指定对象，返回 S3 是否接受删除请求 |
| `signedUrl(key, seconds?)` | 签名 GET 链接，默认 900 秒，范围 1 至 604800 秒 |
| `publicUrl(key)` | 拼接已配置的公开地址，不会修改对象访问权限 |
| `mode` / `source` / `prefix` | 查看实例的模式、配置来源和存储前缀 |

- 使用支持路径式寻址的 S3 API。`endpoint` 不含桶名，`region` 默认为 `auto`。两个 DB 桶都可省略 `publicUrl`，若填写则应指向桶根目录。按 `persistent` 和 `temporary` 分别选择配置。每种桶先查 `db.s3`，该项缺省才查 `'@alemonjs/db'.s3`。两处均缺省时，只有临时桶可继承 `media.storage`。同一桶的字段和凭据始终来自同一处。
- 请预先创建桶并按实际调用授权。列举需要桶的 ListBucket 权限，读写和删除分别需要相应对象权限。密钥不要提交到版本库。插件前缀用于组织文件，同进程插件仍需相互信任，不要让外部输入指定插件名。
- 方法使用插件内相对路径，拒绝绝对路径、上级目录和路径段首尾空白。每次 `list()` 只请求一页，异常 XML、越界或重复的键、截断但缺失下一页游标、原样重复的游标都会报错。单次请求超时为 30 秒，读写会把完整文件放入内存。写入超时可能发生在服务已接受对象之后，重试前应先核对目标对象。

### 并发写入和故障处理

同一进程中共享同一份 DB 模块的实例按 endpoint、桶和完整对象路径排队。同一个对象的读、写、更新和删除遵循调用顺序。不同对象和列表请求合计最多同时执行 8 个操作，最多再等待 128 个。队列满时返回 `QUEUE_FULL`，请求尚未发送。列表不保证跨页快照一致。

普通 `put` 会覆盖已有内容。分开的 `get` 和 `put` 之间可能插入其他操作。计数等读改写场景可使用 `update`，需要自行处理旧版本时用条件写入。

```ts
await archive.update('counter', current => String(Number(current?.toString() ?? '0') + 1));

const key = 'players/42/profile.json';
const current = await archive.getWithETag(key);
if (current && !current.etag) throw new Error('存储服务未提供 ETag');
await archive.put(key, JSON.stringify(profile), {
  contentType: 'application/json',
  ...(current ? { ifMatch: current.etag! } : { ifNoneMatch: '*' })
});
```

条件写入要求服务端支持并执行 `If-Match` 和 `If-None-Match: *`。跨进程并发保护依赖该能力，所有写入方都应配合使用条件写入。现有对象缺少有效的强 ETag 时，`update` 会停止。回调只执行一次，遇到冲突不会自动重试。

可从 `@alemonjs/db` 导入 `BucketError`，按 `code` 处理错误，并通过 `action` 和可选的 HTTP `status` 排查。

- `VERSION_CONFLICT` 表示条件冲突，重新读取最新内容后再决定如何合并。
- `WRITE_UNCERTAIN` 表示 PUT 或 DELETE 可能已生效，例如连接中断、超时或服务端返回 5xx。框架不会重放写请求。请先核对内容或版本，避免重复扣款、重复计数等副作用。
- `BUCKET_NOT_FOUND`、`ACCESS_DENIED`、`INVALID_RESPONSE` 分别表示桶缺失、权限不足、响应不符合预期。未能确认原因的 404 也会报错。
- `REQUEST_TIMEOUT`、`NETWORK_ERROR`、`SERVICE_ERROR`、`REQUEST_ERROR` 分别用于超时、网络故障、服务错误和其他请求失败。配置或参数错误、业务回调抛出的异常单独处理。
