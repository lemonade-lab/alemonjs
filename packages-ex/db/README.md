# @alemonjs/db

提供 KV、Cache、Redis、Sequelize、本地文件和 S3 兼容对象存储。插件需要长期保存文件时，见[持久桶与临时桶](#持久桶与临时桶)。

[安装](#安装) · [多实例](#多实例) · [配置示例](#配置示例) · [插件文件存储](#插件文件存储)

SQL 方言支持 `pgsql`、`mysql` 和 `sqlite`。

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
| `closeInstance('game')` | 关闭同名 SQL、Redis 和 KV / Cache 的 SQLite 连接，省略参数只关闭默认实例 |
| `closeAllSequelize()` / `closeAllRedis()` | 按类型关闭默认和全部具名连接 |
| `closeAllInstances()` | 关闭全部 SQL、Redis 和 KV / Cache 的 SQLite 连接，适合应用停机时调用 |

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

## KV Store 和 Cache Store（0.0.28）

KV 适合插件设置、用户状态等小型 JSON 数据，默认使用 SQLite，写入时默认不过期。Cache 适合验证码、去重和限流，默认使用 Redis，默认有效期 300 秒。两者接口一致，按存储类型、实例和插件隔离，即使共用同一个文件或 Redis 逻辑库也不会互相覆盖。数据能否跨重启保留取决于所选后端、持久化和淘汰策略。

```yaml
db:
  sqlite:
    storage: ./data/default.sqlite
  redis:
    host: 127.0.0.1
    port: 6379
    db: 0
  kv:
    driver: sqlite
  cache:
    driver: redis
    ttl: 300
  instances:
    game:
      sqlite:
        storage: ./data/game.sqlite
      kv:
        driver: sqlite
      cache:
        driver: sqlite
        ttl: 60
```

- `driver` 支持 `sqlite` 和 `redis`，与 SQL 的 `dialect` 独立。使用 SQLite 需安装 `sqlite3`，可执行 `yarn add sqlite3 -W`。优先使用 `kv.storage` 或 `cache.storage`，其次使用当前实例的 `sqlite.storage`。默认实例未指定路径时使用 `./data/alemonjs-kv.sqlite`。相对路径从进程工作目录解析。`:memory:` 仅在当前连接存活期间有效。
- 默认实例分别查找 `db.kv`、`db.cache` 和 `db.sqlite`。缺少某项时才读取 `'@alemonjs/db'` 下对应的完整配置块，SQLite 还兼容顶层 `sqlite`。不同来源的同名配置块不会逐字段合并，显式错误会报错。
- 同一实例的 KV 和 Cache 共用一条专用 Redis 连接。首次初始化决定连接参数，包括先调用 `getIoRedis(options)` 传入的键前缀。直接使用原生客户端或 RedisStore 时会额外使用一条连接。原生连接的选库和事务状态不会影响 KV 或 Cache。专用连接禁用离线排队及未确认命令重发。`closeRedis(name)` 会同时关闭两条连接。
- Redis 建议使用 6.0 及以上版本，保留过期时间依赖 `SET KEEPTTL`。账号需允许 `EVAL`、`GET`、`SET`、`PTTL` 和 `DEL`。请勿用原始命令更改内部键。
- 具名实例只读取自己的后端配置。缺少配置、驱动或连接失败时直接报错，不自动换库。连接存活期间不能切换 Store 驱动、SQLite 路径、Redis 配置或默认 TTL。修改配置后先 `await closeInstance('game')` 再重新创建 Store。关闭默认实例用 `closeInstance()`，关闭全部用 `closeAllInstances()`，旧句柄随之失效。

```ts
import { createKVStore, createCacheStore } from '@alemonjs/db';

const kv = createKVStore('my-plugin');
const cache = createCacheStore({ instance: 'game', name: 'my-plugin' });
// 插件上下文中可省略插件名，如 createKVStore() 或 createCacheStore({ instance: 'game' })
await kv.set('settings', { enabled: true });
const settings = await kv.get<{ enabled: boolean }>('settings');
const first = await cache.setIfAbsent('event:42', true, { ttl: 30 });
const hits = await cache.increment('user:42', { ttl: 60 });
await kv.increment('balance', -2);
await kv.update<number>('visits', n => (n ?? 0) + 1);

const old = await kv.getWithVersion<{ enabled: boolean }>('settings');
if (old) {
  const saved = await kv.set('settings', { enabled: false }, { ifMatch: old.version });
  if (!saved) console.warn('数据已变化，请重新读取');
}
```

| 方法 | 行为 |
| --- | --- |
| `get<T>(key)`、`has(key)`、`delete(key)` | 缺失或过期返回 `null`、`false`、`false`。存储 JSON 的 `null` 时可用 `has` 或 `getWithVersion` 区分 |
| `set(key, value, options?)` | 默认覆盖并重设为默认 TTL。`nx: true` 或 `ifNoneMatch: '*'` 仅在缺失时写，`xx: true` 仅在存在时写，`ifMatch` 校验版本。条件未满足返回 `false`，原值和过期时间不变 |
| `ttl(key)`、`expire(key, seconds)` | 剩余秒数向上取整，仍有效时至少为 1，永久为 -1，缺失或过期为 -2。修改过期时间会更新版本，缺失时返回 `false` |
| `increment(key, delta?, { ttl }?)` | 原子加减并返回新值，默认加 1。缺失时从 0 开始并设置 TTL，已有键保留原到期时间。仅接受安全整数，类型错误或溢出不修改原值 |
| `update<T>(key, change, options?)` | 回调接收当前值或 `null`，可异步返回新值。默认保留已有 TTL，显式传入 `ttl` 可重设。成功返回新值 |

TTL 统一使用 1 至 2147483647 的整数秒，可在 `kv.ttl`、`cache.ttl` 或单次写入中设置。SQLite 在读时判断过期，写事务中每次回收最多 64 条过期记录。Redis 由服务端管理过期。

写入值支持 `null`、布尔值、字符串、有限数字、连续数组和仅含可枚举字符串数据属性的普通对象。嵌套的 `Date`、`Map`、`Set`、`Promise`、`Buffer`、稀疏数组、访问器和循环引用等会触发 `INVALID_DATA`，不会覆盖原值或重置 TTL。日期可显式转换为 ISO 字符串或时间戳。异步更新回调仍受支持，校验的是回调完成后的值。

同一进程同一连接上的同键 `update` 排队执行，回调不能嵌套调用 KV 或 Cache 的 `update`。回调执行期间不持有数据库锁。写回时原子检查版本，已存在的值被改写、删除或过期时抛出 `KVStoreError`，错误码为 `VERSION_CONFLICT`。原先缺失的键只检查提交时是否仍缺失。回调失败原样抛出，不自动重试。多键操作没有事务保证。关闭实例时，排队中的更新立即以 `CLOSED` 失败。框架不会强制中断已开始的业务回调，关闭后该回调无法再提交结果。

SQLite 使用写事务保证跨进程计数和条件写入，存储错误返回 `STORAGE_ERROR`。Redis 连接和命令错误沿用下节的 `RedisStoreError`，读取命令收到异常响应时返回 `INVALID_RESPONSE`。遇到 `WRITE_UNCERTAIN` 时先核对状态，避免重复计数。

## Redis（0.0.27）

内置 ioredis，无需额外安装驱动。`getIoRedis()`、`getIoRedis(options)` 和 `getIoRedis('cache')` 继续返回原生客户端。插件可以使用 `createRedisStore()` 自动隔离键名。

### 配置与升级

```yaml
db:
  redis:
    host: 127.0.0.1
    port: 6379
    db: 0
    connectTimeout: 3000
    commandTimeout: 3000
    maxRetriesPerRequest: 3
    enableOfflineQueue: true
    autoResendUnfulfilledCommands: false
    persistence:
      enabled: false
      saveOnClose: false
  instances:
    cache:
      redis:
        host: 127.0.0.1
        db: 1
        connectTimeout: 1500
        commandTimeout: 2000
        maxRetriesPerRequest: 2
        enableOfflineQueue: false
```

默认连接依次选择 `db.redis`、`'@alemonjs/db'.redis`、顶层 `redis`。配置块整项选择，显式无效配置会报错。具名连接只读自己的 `redis` 配置。可按需填写 `username` 和 `password`。桌面表单保存基础字段时保留已有高级选项。

| 选项 | 默认值 | 含义 |
| --- | --- | --- |
| `connectTimeout` | 3000 | 连接超时和共享等待就绪的上限，单位毫秒 |
| `commandTimeout` | 3000 | 每个命令的超时，单位毫秒。阻塞式命令或慢操作需要另行调大 |
| `maxRetriesPerRequest` | 3 | ioredis 请求重试上限，0 表示首次断线即清空待处理请求，显式 null 沿用无限重试策略 |
| `enableOfflineQueue` | true | 原生客户端未就绪时允许排队。需要快速拒绝时可设 false，首次使用前先等待就绪 |
| `autoResendUnfulfilledCommands` | false | 重连时是否重发已发送但尚未确认的命令，开启后非幂等写入可能重复发生 |

**从 0.0.26 升级**时请检查默认实例的超时及持久化策略。默认请求由无限重试改为有限重试，默认不再调整整台 Redis 的 RDB/AOF 配置，也不再在关闭前执行阻塞式 SAVE。升级不会撤销服务端已有设置。建议由部署者管理 Redis 持久化。

- 只有 `persistence.enabled: true` 才会在每次连接就绪时尝试执行 CONFIG SET。此时 `rdb`、`aof` 默认为 true，`aofFsync` 默认为 `everysec`，也可选 `always` 或 `no`。没有权限时记录警告，连接就绪不代表配置已生效。
- `persistence.saveOnClose: true` 是独立选项，在关闭就绪连接前请求一次 BGSAVE。`manualSave(name?)` 也只请求 BGSAVE，失败时抛错。返回成功仅表示已发起后台保存。上述管理操作均会影响整个 Redis 服务，包括其他逻辑库。

### 插件命名空间

```ts
import { createRedisStore } from '@alemonjs/db';

const store = createRedisStore(); // 在插件上下文中自动绑定当前插件
const cache = createRedisStore({ instance: 'cache', name: '@demo/game' });
const acquired = await cache.set('refresh:42', '1', { nx: true, ttl: 60 });
if (acquired) await cache.incr('refresh-count');
for await (const key of cache.scanIterator({ prefix: 'refresh:', count: 100 })) {
  console.log(key, await cache.ttl(key));
}
```

字符串参数表示插件名，例如 `createRedisStore('demo')`。默认插件键前缀为 `alemonjs:db:demo:`，具名实例前缀为 `alemonjs:db:~cache:demo:`。`store.prefix` 可查看这部分前缀。若默认原生客户端还有 `keyPrefix`，它会再加在最前面。旧的原生键不会自动改名或迁移。命名空间用于组织数据，同一进程内仍需信任持有原生客户端的插件。

| 接口 | 行为 |
| --- | --- |
| `get(key)` / `getBuffer(key)` | 返回字符串或 Buffer，缺失返回 null |
| `set(key, value, options?)` | 写入字符串或 Buffer。正整数 `ttl` 单位为秒，`nx` 仅首次写入，`xx` 仅更新已存在的键，二者互斥。条件与过期时间由同一条命令执行，条件未满足返回 false |
| `del(...keys)` / `exists(key)` | 返回删除数量或存在性 |
| `expire(key, seconds)` / `ttl(key)` | 设置正整数秒的过期时间，或读取剩余秒数。-1 表示无过期时间，-2 表示不存在 |
| `incr(key, by?)` | 整数原子增减，步长默认为 1 |
| `scan({ prefix, count, cursor }?)` | 返回 `{ keys, cursor }`，前缀按字面匹配，键名已去除命名空间。游标为字符串，返回 '0' 才结束 |
| `scanIterator({ prefix, count }?)` | 自动翻页，遇到循环游标报错。count 默认 100，允许 1 到 1000，仅为扫描提示。迭代可能返回重复键，遍历期间不保证数据快照 |

### 连接与异常

`waitForRedis(name?)` 初始化并等待就绪，返回原生客户端。RedisStore 自动共享首次连接和重连等待，等待超时的操作不会延后提交。`getRedisStatus(name?)` 和 `checkRedisHealth(name?)` 不创建连接，未初始化时分别返回 `uninitialized` 和 false。健康检查仅向已就绪连接发送 PING。

同一实例的插件共用客户端，不要在共享连接上执行 SELECT 或切换为订阅模式。选库被拒绝时会关闭错误连接。临时断线后由 ioredis 重连。主动关闭或连接终止后旧 Store 不会切换到新连接，请重新创建 Store。

RedisStore 抛出的 `RedisStoreError` 可按 `code` 处理。`READY_TIMEOUT` 表示等待就绪超时，`CLOSED`、`UNAVAILABLE` 表示连接已关闭或暂不可用，`COMMAND_TIMEOUT` 表示读命令超时，`COMMAND_FAILED` 表示服务端拒绝，`INVALID_RESPONSE` 表示响应异常。`WRITE_UNCERTAIN` 表示写入可能已经生效，请核对结果后再决定如何处理。原生客户端仍使用 ioredis 的错误和排队语义，超时不会自动撤销已经排队或发送的命令。

Redis 故障时不会自动切换逻辑库、其他实例或本地文件。使用 `REDIS_SERVER=/path/to/redis-server yarn workspace @alemonjs/db test` 可额外运行真实 Redis 集成测试，测试会启动独立的本地临时进程。

## 插件文件存储

在插件的 `register` 或消息处理函数中调用 `createFileStore()`，默认使用框架 `getCurrentAppName()` 返回的应用名。目录在创建时绑定，之后跨上下文使用也不会改变。流方法直接返回 Node.js 原生流，`walk()` 和 `opendir()` 返回异步迭代器，其他文件操作返回 Promise。首次写入自动创建父目录，无需连接 SQL 或 Redis。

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

### FileStore 配置与 JSON 读写（0.0.26）

无需新增配置或依赖。默认实例继续使用 `db.filesDir`，具名实例必须在自身配置中指定目录。以下示例可合并到已有的 `db` 下。

```yaml
db:
  filesDir: ./data/files
  instances:
    game:
      filesDir: ./data/game-files
```

```ts
import { createFileStore } from '@alemonjs/db';

type Player = { level: number };
const files = createFileStore({ instance: 'game', name: '@demo/game' });
const path = 'players/42.json';

const player = await files.readJSON<Player>(path, { defaultValue: { level: 1 } });
await files.writeJSON('exports/player.json', player, { space: 2 });
```

- `readJSON<T>()` 按 UTF-8 解码，只有文件缺失（`ENOENT`）且提供了 `defaultValue` 时才返回默认值，不会自动创建文件。JSON 中的 `false`、`0`、空字符串和 `null` 均原样返回。泛型用于标注类型，业务字段仍需插件自行校验。
- 非法 UTF-8 或 JSON 抛出 `INVALID_JSON`，错误信息不包含文件内容。权限、路径和其他 I/O 错误会向调用方传递。
- `writeJSON()` 按 `JSON.stringify` 规则序列化并原子替换文件。缩进 `space` 默认为 2，可设 0 到 10。循环引用、不能序列化的顶层值等错误会中止写入。支持 `mode`、`signal` 和下文的写入条件。

### 并发更新与条件写入

```ts
// 新玩家从 1 级开始计算。多个指令同时升级时，依次读取上一次的结果。
const next = await files.updateJSON<Player>(
  path,
  current => ({ level: (current?.level ?? 1) + 1 }),
  { defaultValue: { level: 1 } }
);

const count = await files.update('views.txt', current =>
  String(Number(current?.toString() ?? '0') + 1)
);
```

`update()` 的回调接收 Buffer 或 `null`，返回字符串或 Uint8Array，方法最终返回写入的 Buffer。`updateJSON<T>()` 接收解析后的值，文件不存在时使用 `defaultValue` 的副本，省略时传入 `null`，最终返回回调产生的值。回调可以异步执行，不能在回调内嵌套发起其他更新。回调只执行一次。解析、回调、序列化失败或提交前取消均不会写入更新结果。

同一进程同一份 DB 模块中，指向同一文件的多个 FileStore 共享更新队列。不同文件的回调可以并行执行。普通写入不会等待业务回调，更新在提交时检查原内容，遇到冲突抛出 `VERSION_CONFLICT`。需要编辑后保存时，可以自己持有版本。

```ts
const { data, etag } = await files.readJSONWithETag<Player>(path);
await files.writeJSON(path, { ...data, level: 10 }, { ifMatch: etag });

// 只允许首次创建
await files.writeFile('exports/initial.bin', bytes, { ifNoneMatch: '*' });
```

`readWithETag()` 和 `readJSONWithETag()` 从同一份文件内容返回 `{ data, etag }`。版本按原始字节计算，相同内容具有相同版本。JSON 排版发生变化也会改变版本。保存时原样传回版本字符串，无需自行计算。

`writeFile()`、`writeJSON()` 和 `createWriteStream()` 均支持 `ifMatch` 或 `ifNoneMatch: '*'`，二者互斥。条件写入要求原子覆盖模式，不允许追加、偏移原地更新或关闭原子替换。仅首次创建依赖文件系统硬链接。普通 `wx` 遇到已存在文件仍返回 `EEXIST`。冲突后请重新加载数据再决定是否合并，避免直接重试有副作用的业务回调。

版本检查与替换在模块内协调，其他进程直接修改同一文件时无法保证跨进程的原子比较与替换。多进程共享余额等关键数据应使用数据库事务。

### 文件复制与目录遍历

```ts
await files.copyFile('players/42.json', 'backup/42.json', { exclusive: true });
await files.cp('assets', 'backup/assets', { recursive: true });

const names = await files.readdir('assets'); // 保持原有 string[] 返回值
const entries = await files.readdir('assets', { withFileTypes: true });
for await (const entry of files.walk('assets', { maxDepth: 2 })) {
  if (entry.isFile()) console.log(entry.path);
}
```

- `copyFile(from, to)` 使用流式复制，自动创建父目录，目标按文件原子替换。默认允许覆盖，`exclusive: true` 要求目标不存在。复制只传输文件内容，不复制链接和源文件权限。
- `cp()` 复制目录时必须设置 `recursive: true`。支持空目录，默认合并到已有目录，保留目标中的其他文件。独占复制要求目标目录不存在。源与目标必须位于当前插件内，且路径不能相同或互相包含。目录复制中途失败时已提交的文件会保留，整棵目录没有事务回滚。
- `readdir({ withFileTypes: true })` 返回插件根目录的 `FileEntry[]`。`opendir(path?)` 按项迭代直接子项，`walk(path?, options?)` 递归遍历，均可用 `for await`。条目提供 `name`、相对插件根目录的 `path`、`isFile()` 和 `isDirectory()`。遍历不保证顺序或目录快照一致性。
- `maxDepth: 1` 只列直接子项，0 不返回条目，默认不限深度。遍历拒绝链接与特殊文件，隐藏当前模块正在写入的临时文件。复制、更新、`opendir` 和 `walk` 支持通过 `signal` 取消。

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
