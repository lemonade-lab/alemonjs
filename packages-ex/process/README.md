# @alemonjs/process

桌面进程通信扩展。以下为扩展包的 `package.json` 示例。保留 `./package` 供宿主读取包信息，并用 `./desktop` 指向扩展脚本。

```json
{
  "name": "@alemonjs/desktop",
  "type": "module",
  "version": "0.0.2",
  "description": "阿柠檬桌面交互协议",
  "main": "lib/index.js",
  "exports": {
    ".": "./lib/index.js",
    "./package": "./package.json",
    "./desktop": "./desktop.js"
  }
}
```
