# 微信个人号面板监听（iLink）

给 Orca bot 页右侧栏提供「微信」tab 数据的本地监听服务。它实现了与企微监听相同的本机 HTTP 接口（`http://127.0.0.1:47823` + `X-Panel-Token`），所以 Orca 侧不需要改协议；只是数据源从企微换成了个人微信 iLink Bot API（`ilinkai.weixin.qq.com/ilink/bot/*`）。

## 使用

首次登录（扫码）：

```sh
node config/scripts/wechat-panel-listener/index.mjs --login
```

终端会打印二维码图片地址（`qrcode_img_content`），用浏览器打开后用微信扫码并在手机上确认。凭据保存到 `~/.orca/bots/wechat/wecom-listener/ilink-credentials.json`（权限 600）。

启动监听：

```sh
node config/scripts/wechat-panel-listener/index.mjs
```

- 监听 `127.0.0.1:47823`，口令写到 `~/.orca/bots/wechat/wecom-listener/panel-token.txt`（沿用 `wecom-listener` 目录名，旧版 Orca 编译包也能直接发现）。
- 收到私聊消息后生成待回复草稿；在 Orca 面板里修改、保存、发送、已处理。
- 发送走 iLink `sendmessage`，单条文本按 1500 字节分片；会话凭据过期（错误码 -2）时会自动重试一次不带 `context_token` 的发送。
- 图片：入站图片在带 `full_url` 时尝试下载并解密到状态目录 `images/`，失败则显示 `[图片]` 占位；不支持发送图片/文件/语音。

## 参数与环境变量

| 项                                               | 说明                                   |
| ------------------------------------------------ | -------------------------------------- |
| `--port <port>` / `ORCA_WECHAT_PANEL_PORT`       | 监听端口，默认 47823                   |
| `--bot <name>` / `ORCA_WECHAT_BOT_NAME`          | bot 目录名，默认 `wechat`              |
| `--state-dir <dir>` / `ORCA_WECHAT_LISTENER_DIR` | 覆盖状态目录                           |
| `--mock-ilink <url>`                             | 仅测试用，覆盖 iLink 接口地址          |
| `WECHAT_ILINK_BOT_TOKEN` 等                      | 也可用环境变量提供凭据，跳过 `--login` |

## 限制

- 不会调用模型生成 AI 草稿，草稿初始为空，需要手动输入或粘贴。
- 联系人显示为微信 `from_user_id`（`wxid_...`）。
- 出站仅支持文本。
