# alemonc

[版本管理](#版本管理) · [项目诊断](#项目诊断) · [平台管理](#平台管理) · [登录配置](#登录配置)

`alemonc` 管理项目配置和依赖。启动机器人使用 `alemonjs start`，修复入口见[控制台指南](https://github.com/lemonade-lab/alemonjs/blob/main/docs/console.md#故障恢复)。

### 帮助

```sh
npx alemonc -h
```

---

### 分支管理

```sh
alemonc branch soul-path-v1
```

使用当天本地日期，从当前 HEAD 创建并切换到 `dev-YYYYMMDD-<name>` 分支。
例如在 2026 年 4 月 6 日执行上述命令，会得到 `dev-20260406-soul-path-v1`。
底层执行 `git checkout -b <生成的分支名>`；分支已存在或名称不合法时会报错，不覆盖已有分支。

---

### 配置管理

编辑 `alemon.config.yaml`

#### add — 添加配置项

```sh
alemonc add apps alemonjs-xianyu alemonjs-openai
```

```yaml
apps:
  - 'alemonjs-xianyu'
  - 'alemonjs-openai'
```

#### remove — 移除配置项

```sh
alemonc remove apps alemonjs-openai
```

```yaml
apps:
  - 'alemonjs-xianyu'
```

#### set — 设置配置值

```sh
alemonc set login qq
```

```yaml
login: 'qq'
```

支持嵌套路径：

```sh
alemonc set discord.token 123456
```

```yaml
discord:
  token: 123456
```

#### get — 获取配置值

```sh
alemonc get discord.token
```

#### del — 删除配置项

```sh
alemonc del discord
```

---

### 运行

#### run — 运行指定脚本

```sh
alemonc run [script]
```

#### start — 启动主入口

```sh
alemonc start
```

读取 `package.json` 中的 `main` 入口并启动。

---

### 版本管理

#### version update — 更新 alemonjs 相关包

```sh
alemonc version update
```

读取本地 `package.json`，查找所有 `alemonjs` 和 `@alemonjs/*` 依赖，检查并更新到最新版本。

#### publish — 智能发布当前包

以下是可选命令，任选其一。默认会推送 Git 产物分支，预演请使用 `--dry-run`。仓库 npm 发包流程见[发布清单](https://github.com/lemonade-lab/alemonjs/blob/main/README_PUSH.md)。

```sh
alemonc publish
alemonc publish patch
alemonc publish prepatch --preid beta
alemonc publish v1.0.33-rc.0
alemonc publish --no-tag
alemonc publish --dry-run
```

命令从当前 HEAD 创建隔离工作树，保留本地未提交和已暂存的修改。未提交的发布配置不会生效。

- `main` 和 `master` 默认发布到 `release`。其他分支将斜杠替换成连字符并追加 `-release`，例如 `feature/login` 对应 `feature-login-release`。
- `--branch <branch>` 指定产物分支，不能与源码分支相同。目标为 `release` 或以 `-release` 结尾时一并推送版本标签，其他目标只推送分支。
- 使用 `--no-tag` 时只更新产物分支，不推送任何标签。版本计算同时考虑该分支根目录 package.json 中的版本，连续发布可正常递增。
- 从本地和远端的版本标签确定基线。默认递增最新正式版本的 patch，首次发布为 `0.0.1`。可指定版本（可带 v 前缀）或 `patch/minor/major/prepatch/preminor/premajor/prerelease`。预发布标识用 `--preid` 指定，默认 beta。
- 按锁文件安装依赖。构建脚本优先使用 `alemonjs.build` 指定的名称，然后依次查找 `bundle`、`build`。`--skip-build` 仅使用提交中已有的文件。
- 默认选择 lib、package.json、README.md。有 .npmignore 或非空 files 时使用 npm 的打包清单。保留源码中的 .gitignore 规则并添加 node_modules 和 **pycache**。
- 只修改产物中的版本和 gitHead，移除开发依赖、工作区配置和构建生命周期脚本。默认保留其他脚本。需要全部移除或检查额外文件时，可在项目 package.json 中声明以下配置。

```json
{
  "alemonjs": {
    "publish": {
      "stripScripts": true,
      "requiredFiles": ["lib/index.js", ".puppeteerrc.cjs"]
    }
  }
}
```

声明的 main 和 requiredFiles 必须在最终产物中存在且非空。requiredFiles 只检查包内相对路径，不会将 files 排除的文件加入产物。`--dry-run` 也检查文件，但不会推送。发布期间若产物分支或自动计算的目标版本发生变化，重新确认版本后再执行。分支和标签原子推送，已有标签不会被覆盖。

##### GitHub Actions

使用具有仓库写权限的 checkout，准备 Node.js 和项目包管理器，然后执行 `alemonc publish`。GitHub Actions 自动启用 CI 模式，使用机器人提交身份，检查 GITHUB_REF、GITHUB_SHA 和远端源码分支，允许匹配的 detached HEAD。成功后写入步骤摘要及 name、version、source_branch、source_commit、release_branch、release_commit、tag 输出。

其他 CI 可用 `--ci` 禁用 Git 提示并在构建前和推送前核对远端源码。工作流检出其他仓库或从标签触发时，可用 `--source-branch main` 指定实际源码分支，当前 HEAD 仍须与该远端分支最新提交一致。普通本地发布保持当前分支和 Git 身份，无需 CI 参数。

---

### 项目诊断

#### info — 输出项目信息

```sh
alemonc info
```

输出内容包括：

- Node.js 版本、系统平台
- 项目名称、版本
- 已安装的 alemonjs 相关包及版本
- `alemon.config.yaml` 配置摘要
- `.env` 环境变量概览
- 包管理器检测

---

### 平台管理

#### platform add — 安装并注册平台

```sh
alemonc platform add discord
alemonc platform add kook
alemonc platform add qq-bot
```

自动安装 `@alemonjs/<name>` 并注册到 `alemon.config.yaml` 的 `platforms` 列表。

#### platform remove — 卸载并移除平台

```sh
alemonc platform remove discord
```

卸载包并从配置中清理。

#### platform list — 列出已安装平台

```sh
alemonc platform list
```

显示所有已安装的 `@alemonjs/*` 平台包及其注册状态。

---

### 登录配置

#### login — 引导式配置平台凭证

```sh
alemonc login discord
alemonc login kook
alemonc login qq-bot
alemonc login onebot
alemonc login telegram
```

根据平台交互式提示输入所需字段：

| 平台     | 必填字段              | 可选字段 |
| -------- | --------------------- | -------- |
| discord  | token                 | —        |
| kook     | token                 | —        |
| qq-bot   | app_id, token, secret | —        |
| onebot   | url                   | token    |
| telegram | token                 | proxy    |

配置保存到 `alemon.config.yaml`，已有值回车可保留。
