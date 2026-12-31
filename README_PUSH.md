# 打包与发布

[新版升级说明](./docs/release-notes.md) · [文档目录](./docs/README.md)

这里说明按包发布到 npm 的流程。`alemonc publish` 用于[推送 Git 产物分支](./packages/alemonjs/bin/README.md#publish--智能发布当前包)。根目录 `yarn push` 也会执行发布，勿用于本地验证。

## 确认范围

在仓库根目录核对 `git status -sb`、`git fetch origin main` 和 `git diff --stat origin/main`。检查未跟踪文件，确认发布范围。用 `npm whoami --registry=https://registry.npmjs.org/` 核对账号，逐包选择未发布的版本号。

- 对照各包 `package.json` 确认版本、依赖范围和标签。检查新文档、生成表和测试是否纳入本次提交，排除本机配置、审计日志和临时产物。
- 更新升级说明中的变更、迁移与回退步骤，分开记录本地模拟和真实平台结果。发布前再确定版本号，未验证的范围保留待验收标记。

## 本地检查与打包

以下以核心包为例。控制台随核心包发布，其他适配器按需单独构建和打包。

```sh
yarn docs:check
yarn test:social
yarn test:media
yarn workspace alemonjs build
yarn workspace @alemonjs/core-frontend build
yarn workspace @alemonjs/core-frontend test:browser
node --test packages/alemonjs/tests/console-assets.test.mjs
node scripts/console-platform-local.mjs
release_dir="$(mktemp -d)"
npm pack ./packages/alemonjs --pack-destination "$release_dir" --json
```

`docs:check` 检查仓库内 Markdown 链接、锚点、代码围栏和适配器动作表。动作表过期时运行 `node scripts/audit-social-apis.mjs --write`，复核差异后重新检查。平台脚本只运行本地模拟。

核对版本、integrity、运行入口、类型声明、网页资源和文档。排除凭据、配置和日志。提交前运行 `git diff --cached --check`。若提交钩子修改了文件，重新打包受影响的包。

## 发布与核验

推送后核对 `git rev-parse HEAD` 与 `git ls-remote origin refs/heads/main`。获得发布授权后，先发核心包，再发适配器。在同一终端将 `tarball` 设为已验收压缩包的完整路径。

```sh
registry=https://registry.npmjs.org/
npm publish "$tarball" --access public --tag latest --registry="$registry"
```

如果收到 HTTP 202，请等待处理并查询仓库状态，勿重复发布。将 `name` 和 `version` 设为实际包名和版本号，核对 latest、integrity 和下载内容。

```sh
npm view "$name@latest" version --registry="$registry"
npm view "$name@$version" dist.integrity --registry="$registry"
url="$(npm view "$name@$version" dist.tarball --registry="$registry")"
curl -fsSL "$url" -o "$release_dir/download.tgz" && cmp "$tarball" "$release_dir/download.tgz"
```

已有机器人需更新依赖并重启后才会使用新版本。
