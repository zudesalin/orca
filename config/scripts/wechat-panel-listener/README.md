# 微信面板监听

给 Orca bot 页右侧栏提供「微信」tab 数据的本地监听服务。两个监听都实现同一套本机 HTTP 接口（`http://127.0.0.1:47823` + `X-Panel-Token`），Orca 侧不需要改协议：

- **监控本机微信桌面客户端**（推荐）：`local-weixin-listener.py`，只读读取本机已登录的 Windows 微信（Weixin 4.x）的私聊会话与新消息，同步成面板待回复草稿；不用扫码、不走 iLink。
- **iLink Bot 监听**（备选）：`index.mjs`，通过个人微信 iLink Bot API（`ilinkai.weixin.qq.com/ilink/bot/*`）收消息并发送。

## 监控本机微信桌面客户端（`local-weixin-listener.py`）

适用 Windows，本机已安装并登录微信桌面客户端（Weixin 4.x，实测 4.2.0.13 / Qt 5.15）。运行需要 Python 3.11（或 3.10+）及 `cryptography`、`zstandard`：

```powershell
python -c "import cryptography, zstandard"
python config/scripts/wechat-panel-listener/local-weixin-listener.py --backfill-hours 24
```

首次启动会回填最近 `--backfill-hours` 小时（默认 24）内未回复的私聊入站消息；不想回填历史，用 `--backfill-hours 0`（只记录当前会话基线，之后的新消息才生成草稿）。

### 数据读取方式与风险

- **账号与数据目录**：从 `%APPDATA%\Tencent\xwechat\config\*.ini` 自动找到数据根目录（本机为 `D:\wechat-content\xwechat_files`），取数据库最近更新的账号目录（本机 `lizudan_7989`）；可用 `--data-dir`、`--account` 覆盖。
- **密钥提取**：只读打开运行中的 `Weixin.exe` 进程（`OpenProcess` 只请求查询与读内存权限 + `ReadProcessMemory`），扫描 `com.Tencent.WCDB.Config.Cipher` 结构取每个库的密钥。不注入 DLL、不写目标进程、不需要管理员权限、不把任何密钥或解密文件写到磁盘。
- **数据库解密**：在内存中按 SQLCipher4 页格式解密 `session/session.db`、`contact/contact.db`、`message/message_<n>.db`，并合并 `-wal` 中带当前 salt 的有效帧，再加载到内存 SQLite 查询。微信数据库文件只读，不会被修改。
- **版本依赖**：密钥结构、表结构和消息类型都是微信 4.2.0.13 的实测结果，属于未公开内部格式；微信升级后可能提取失败或解析不到会话。提取失败时日志会报“数据库密钥未提取到（N/M）”并保留 HTTP 服务（继续提供上次草稿）；可先用 `--dump` 诊断，降级/保留已验证版本，或等监听适配。

### 同步规则

- 每 `--poll-ms`（默认 1500ms）读一次会话表；只处理私聊好友（`wxid_...` 且不带 `@`，群聊不处理），并过滤公众号/服务号等非好友会话（按 `contact` 表的 `verify_flag`/`flag` 启发式判断，建议用 `--dump` 核对）。
- 每个会话的未回复入站消息（最后一条本人消息之后、跳过系统消息）合并成一条草稿，最多保留最近 20 条来信；面板里一条草稿有多个来信气泡。
- 在微信里于该草稿之后回复了（检测到本人消息），自动关闭草稿并记下已读位置；在面板点「已处理」或保存也会写入 `local-weixin-state.json`，重启不丢。
- 媒体/非文本消息只给文本占位，不解码原文件：`[图片]`、`[语音]`、`[视频]`、`[表情]`、`[名片]`、`[位置]`、`[语音通话]`；链接/文件/小程序类从 XML 取 `<title>` 显示为 `[链接/文件] 标题`。

### 发送：只读接入，面板复制后到微信手动发送

本机微信窗口启动后隐藏在系统托盘（通知区域），Qt 客户端在 4.2.0.13 里没有可用的无障碍/UI Automation 树；要自动激活会话、输入并回车，需要先显示并聚焦微信窗口、以及按版本修改其进程内的无障碍开关，既不稳定也违反不抢焦点的桌面约定，本版本不做自动发送。

- `GET /api/drafts` 返回 `isSendToWecomEnabled: false`，Orca 面板发送按钮显示「发送功能未开通」。
- 面板「复制」按钮始终可用：复制草稿文本后提示「已复制，去微信粘贴发送」，在微信对应聊天里粘贴发送即可；你在微信发送后，监听会在下一轮轮询自动关掉这条草稿。
- `POST /api/drafts/:id/send` 对存在的草稿返回 `501` 和 `{"error":"本地微信监听只读接入，未开通自动发送；请点击“复制”后到微信里粘贴发送"}`，不存在的草稿返回 `404`；不会发送任何消息。

### 面板接口（与 iLink 监听一致）

- `GET /api/drafts` → `{ drafts, sentReplies: [], isSendToWecomEnabled: false }`，草稿含 `id`（`wx_<16位hash>_<序号>`）、`conversationId`、`senderName`、`receivedAt`、`question`（首条来信文本）、`messages`（按时间正序）、`draft`。
- `POST /api/drafts/<id>/save`（body `{ "draft": "..." }`）、`POST /api/drafts/<id>/done`、`POST /api/drafts/<id>/send`。
- `GET /api/images/<name>`：本版本不提供图片，合法文件名返回 `404`，非法返回 `400`。
- 所有接口要求请求头 `X-Panel-Token` 与 `panel-token.txt` 一致，否则 `401`；状态目录里新产生 `local-weixin-state.json`（不覆盖 iLink 的 `state.json`）。

### 参数与环境变量

| 项 | 说明 |
| --- | --- |
| `--port <port>` / `ORCA_WECHAT_PANEL_PORT` | 监听端口，默认 47823 |
| `--bot <name>` / `ORCA_WECHAT_BOT_NAME` | bot 目录名，默认 `wechat` |
| `--state-dir <dir>` / `ORCA_WECHAT_LISTENER_DIR` | 覆盖状态目录（默认 `~/.orca/bots/<bot>/wecom-listener`） |
| `--data-dir <dir>` / `ORCA_WECHAT_DATA_DIR` | 覆盖微信数据根目录（含账号子目录） |
| `--account <dir>` / `ORCA_WECHAT_ACCOUNT` | 指定账号目录名，默认取最近更新的账号 |
| `--poll-ms <ms>` / `ORCA_WECHAT_POLL_MS` | 轮询间隔，默认 1500 |
| `--backfill-hours <h>` / `ORCA_WECHAT_BACKFILL_HOURS` | 首次回填小时数，默认 24；`0` 表示不回填 |
| `--dump [--dump-limit N]` | 只读诊断：打印账号、密钥提取统计、私聊会话和待回复消息的 JSON 后退出，不写状态和口令 |

### 启动与常驻（Windows）

- 微信客户端必须保持运行并已登录（密钥从运行中的进程读取；切换微信账号或重新登录后重启监听）。
- 后台常驻建议用 `pythonw.exe` 或任务计划程序（登录时触发，隐藏窗口），不要弹出控制台窗口：

在 cmd.exe 中创建登录时自动启动的任务（路径换成实际 `pythonw.exe` 与脚本位置）：

```cmd
schtasks /Create /TN "OrcaWechatLocalListener" /SC ONLOGON /RL LIMITED ^
  /TR "\"C:\Users\zero\AppData\Local\hermes\hermes-agent\venv\Scripts\pythonw.exe\" \"C:\Users\zero\orca\workspaces\orca\wechat-local\config\scripts\wechat-panel-listener\local-weixin-listener.py\""
```

- 只读诊断（不影响运行中的监听）：

```powershell
python config/scripts/wechat-panel-listener/local-weixin-listener.py --dump --dump-limit 10
```

- 手动启动时保持前台运行即可看日志（账号、数据库路径、密钥提取 `N/N`、待回复草稿数量）；微信暂不可用时会继续提供上次草稿并在恢复后重试。

### 在 47823 上替换 iLink 监听

当前 iLink 监听（`node config/scripts/wechat-panel-listener/index.mjs`）占用 47823 时，本地微信监听启动会直接失败退出（`WinError 10048`），且**不会**改写口令文件。确认要切换时：

1. 查出占用 47823 的 PID 并核对其命令行确实是 `wechat-panel-listener/index.mjs`：`Get-NetTCPConnection -LocalPort 47823 -State Listen | Select-Object OwningProcess`，再 `Get-CimInstance Win32_Process -Filter "ProcessId=<PID>"`。
2. 停掉该 iLink 进程（只停这一个 PID；iLink 的 `state.json`、`ilink-credentials.json` 保留不动）。
3. 启动本地微信监听（默认端口 47823），它写入新的 `~/.orca/bots/wechat/wecom-listener/panel-token.txt`；Orca 每次请求都重新找最新口令文件，每 3 秒轮询，不需要重启 Orca。
4. 回退：停掉本地监听，重新运行 `node config/scripts/wechat-panel-listener/index.mjs`（凭据过期才需要 `--login`）。本地微信草稿保存在独立的 `local-weixin-state.json`，来回切换不会丢。

### 限制

- 只读接入，不支持自动发送（见上）；出站走面板复制 + 微信粘贴。
- 仅私聊好友；不监控群聊、公众号、服务号。过滤是启发式，极少数联系人可能被误判。
- 非文本消息只显示占位文本，不提供图片缩略图/查看大图/语音转写。
- 只检测会话表变化并回看每个会话最近 200 行消息；如果会话摘要未更新或在没有会话变化的情况下积压超大量未读，可能漏消息。
- 不生成 AI 草稿（草稿初始为空）；联系人名称取备注、昵称或 `wxid`。
- 版本依赖较强：只验证了 Weixin 4.2.0.13；升级微信后若密钥或表结构变化需更新监听。

## iLink 监听（备选）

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

### 参数与环境变量

| 项 | 说明 |
| --- | --- |
| `--port <port>` / `ORCA_WECHAT_PANEL_PORT` | 监听端口，默认 47823 |
| `--bot <name>` / `ORCA_WECHAT_BOT_NAME` | bot 目录名，默认 `wechat` |
| `--state-dir <dir>` / `ORCA_WECHAT_LISTENER_DIR` | 覆盖状态目录 |
| `--mock-ilink <url>` | 仅测试用，覆盖 iLink 接口地址 |
| `WECHAT_ILINK_BOT_TOKEN` 等 | 也可用环境变量提供凭据，跳过 `--login` |

### 限制

- 不会调用模型生成 AI 草稿，草稿初始为空，需要手动输入或粘贴。
- 联系人显示为微信 `from_user_id`（`wxid_...`）。
- 出站仅支持文本。
