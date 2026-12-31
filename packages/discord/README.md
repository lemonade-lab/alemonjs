# @alemonjs/discord

在 [Discord 开发者后台](https://discord.com/developers/applications/) 创建应用并获取机器人令牌。权限配置参见[平台文档](https://discord.com/developers/docs/intro)。

```sh
yarn add @alemonjs/discord
```

将以下配置合入 `alemon.config.yaml`，替换示例值并移除不用的选项。请勿提交令牌。

```yaml
discord:
  # 令牌
  token: ''
  # 前缀（非必填）
  intent: null
  # 活动（非必填）
  shard: null
  # 使用 user_key
  master_key:
    - 'xxx'
  # 使用 user_id
  master_id:
    - 'yyy'
  # 请求代理（推荐使用）配置参考 axios
  request_config:
    proxy:
      protocol: 'http'
      host: 'localhost'
      port: 7890
  # ws 代理
  websocket_proxy: 'http://localhost:7890'
  # request_proxy: 'http://localhost:7890'
  # 隐藏不支持的消息类型（可选，默认: false）
  # 1：一级隐藏，不可读占位符（[视频]、[音频]、[图片]、[附件]等）被置空，可读内容保留
  # 2：二级隐藏，按钮仅显示指令数据（如 /挑战），链接仅显示 URL
  # 3：三级隐藏，按钮和链接的 data 也不保留，完全隐藏
  # 4：四级隐藏，不进行任何转换，降级数据直接丢弃
  # 转换后内容为空时，将跳过发送并输出 info 日志
  hideUnsupported: 1

```
