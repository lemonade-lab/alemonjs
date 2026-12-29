# 打包与发布

## 发布前

在仓库根目录核对 `git status -sb`、`git fetch origin main` 和 `git diff --stat origin/main`。检查未跟踪文件，确认发布范围。用 `npm whoami --registry=https://registry.npmjs.org/` 核对账号，逐包选择未发布的版本号。

以下以核心包为例。控制台随核心包发布，其他适配器按需单独构建和打包。

```sh
yarn audit:social
yarn test:social
yarn test:media
yarn workspace alemonjs build
yarn workspace @alemonjs/core-frontend build
yarn workspace @alemonjs/core-frontend test:browser
release_dir="$(mktemp -d)"
npm pack ./packages/alemonjs --pack-destination "$release_dir" --json
```

核对版本、integrity、运行入口、类型声明、网页资源和文档。排除凭据、配置和日志。提交前运行 `git diff --cached --check`。若提交钩子修改了文件，重新打包受影响的包。

## 发布与核验

推送后核对 `git rev-parse HEAD` 与 `git ls-remote origin refs/heads/main`。获得发布授权后，先发核心包，再发适配器。在同一终端将 `tarball` 设为已验收压缩包的完整路径。

```sh
registry=https://registry.npmjs.org/
npm publish "$tarball" --access public --tag latest --registry="$registry"
```

HTTP 202 表示已受理，请等待处理，勿重复发布。将 `name` 和 `version` 设为实际包名和版本号，核对 latest、integrity 和下载内容。

```sh
npm view "$name@latest" version --registry="$registry"
npm view "$name@$version" dist.integrity --registry="$registry"
url="$(npm view "$name@$version" dist.tarball --registry="$registry")"
curl -fsSL "$url" -o "$release_dir/download.tgz" && cmp "$tarball" "$release_dir/download.tgz"
```

已有机器人需更新依赖并重启后才会使用新版本。
