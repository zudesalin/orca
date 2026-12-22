# 微信面板监听

给 Orca bot 页右侧栏的「微信」tab 提供待回复私聊数据。本目录有两个监听，实现同一套本机 HTTP 接口（`http://127.0.0.1:47823` + `X-Panel-Token`），Orca 面板读取端不需要随监听变化改写：

- **监控本机微信桌面客户端**（推荐）：`local-weixin-listener.py`，从本机已登录的 Windows 微信（Weixin 4.x）只读提取私聊会话与新消息，同步成待回复草稿；面板点「发送到微信」时通过 UI 自动化在微信里定位目标会话、粘贴并发送，确认数据库出现新的发出消息后才算成功。不用扫码、不走 iLink。
- **iLink Bot 监听**（备选）：`index.mjs`，通过个人微信 iLink Bot API（`ilinkai.weixin.qq.com/ilink/bot/*`）收消息并发送。

AI 回复建议不在本地监听里生成：Orca 面板向主进程请求当前可用的 Agent/模型目录（`wecomDrafts:aiCatalog`）并生成建议（`wecomDrafts:suggest`），生成结果通过 `/api/drafts/<id>/save` 写回草稿；回复预设和所选模型保存在 Orca 渲染层的本机 `localStorage`。监听本身不需要任何模型凭据。

## 监控本机微信桌面客户端（`local-weixin-listener.py`）

适用 Windows，本机已安装并登录微信桌面客户端（Weixin 4.x，实测 4.2.0.13 / Qt 5.15）。运行需要 Python 3.11（或 3.10+）及 `cryptography`、`zstandard`；发送还需要 Windows 10/11 自带的 PowerShell 5.1 WinRT OCR（`zh-Hans-CN` 语言包，中文系统默认可用）：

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
- 文本之外的媒体只给文本占位，不解码加密原图：`[图片]`、`[语音]`、`[视频]`、`[表情]`、`[名片]`、`[位置]`、`[语音通话]`；链接/文件/小程序类从 XML 取 `<title>` 显示为 `[链接/文件] 标题`。

### 图片与表情

- **接收**：监听在微信自己的明文缓存里查找每条来信对应的缩略图（`cache/<月>/Message/<md5(对方)>/Thumb/<localId>_<createTime>_thumb.(jpg|png|gif|webp)`），确认是真实图片字节后复制到状态目录 `images/<conversationId>-<时间戳>-<序号>.<ext>`，并在消息的 `imageFileNames` 里返回；面板在气泡中显示缩略图，点击看大图。缓存里找不到的图片/表情保持 `[图片]`/`[表情]` 占位；语音仍不转写。
- **发送**：在面板草稿卡片点「添加图片」选择本机图片（PNG/JPEG/GIF/WebP），随文字一起点「发送到微信」。文字先发，图片按顺序逐张以文件剪贴板粘贴并发送；图片可在输入框上方预览和移除。
- **限制**：单次最多 `MAX_SEND_IMAGES=4` 张、每张最大 `MAX_SEND_IMAGE_BYTES=8MB`、请求体最大 `MAX_SEND_BODY_BYTES=36MB`；只支持上述图片格式。GIF/WebP 作为图片文件发送，不会变成微信原生表情包/贴纸（不驱动表情面板）；也不能发送文件、语音、视频。

### 发送：UI 自动化（会短暂占用桌面）

`GET /api/drafts` 返回 `isSendToWecomEnabled: true`，面板的「发送到微信」按钮可直接发送。实现位于 `WeixinUiSender`：

1. 发送前从数据库重新读取联系人：目标必须是私聊好友、有可搜索的备注/昵称（不能是 `wxid_...`）、名称标准化后至少 2 个字符、全集无同名联系人，且与草稿记录的 `senderName` 一致；任一条不满足都拒绝（HTTP `409`，草稿保留）。
2. 找到微信主窗口（`Qt51514QWindowIcon`，`Weixin.exe`）并还原/置前；窗口尺寸小于参考布局（1022×718 减去约 160×140 的安全边距）时拒绝并提示放大窗口。发送期间每一步输入前都复核微信窗口仍在前台，否则立即取消。
3. 逐次截图并用 Windows OCR 核对联系人名称：搜索框里输入的文本、搜索结果里点中的项、会话顶部标题、发送前输入框清空后和粘贴后的标题。首次切到目标会话时如果当前会话标题已经是目标名称，会直接复用当前会话；否则点击搜索框输入联系人名并点选唯一匹配结果。
4. 清空目标会话输入框（`Ctrl+A`、`Backspace`）——微信里该会话尚未发出的输入内容会被清掉。然后文字通过系统剪贴板 `Ctrl+V` 粘贴，截图+OCR 确认输入框变化后按 `Enter`，再回读本地数据库确认出现新的本人发出文本消息（允许 2 秒；若输入框仍有内容且仍停留在已核对会话，会再试 `Ctrl+Enter`，最多等 8 秒）。确认不到就返回 `504` 并保留草稿，请到微信里人工核对，不要直接重发。
5. 图片逐张通过 `CF_HDROP` 文件剪贴板粘贴、确认输入框像素变化并按 `Enter`，同样在数据库确认新的本人图片消息。
6. 成功后在下一轮替换前先把草稿标记完成（`record_sent`）：移除草稿、把回复及对应来信写入 `sentReplies`（每个会话保留最近 5 条），返回 `{"ok": true}`。文字优先于图片发送；如果文字已发出、图片中途失败，错误里会带「已发出：文字；其余内容未发送，草稿已保留」。

注意：

- 发送会**显示/激活微信窗口、移动鼠标并注入键盘事件**。发送期间不要动鼠标键盘、不要切走微信窗口，也不要在微信里手动操作；面板同一时间只允许一条发送（并发请求返回 `409`「已有另一条消息正在发送，请稍后再试」）。
- 演示或实机测试请只发给安全对象（如「文件传输助手」或老板指定的联系人），不要给无关联系人发消息。
- 发送前会暂存系统剪贴板文本并在结束时尽量恢复；文件剪贴板内容（图片路径）可能不会恢复。
- 需要工作站未锁屏、微信保持登录且窗口可还原/显示；最小化到托盘时脚本会尝试显示窗口。远程桌面断开时不能发送。
- 找不到唯一目标、窗口太小、OCR 无法确认、粘贴未生效、数据库无法确认时都会拒绝（HTTP `409` 或 `504`，草稿保留），宁可不发也不发错人。

### 面板接口

- `GET /api/drafts` → `{ drafts, sentReplies, isSendToWecomEnabled: true }`。草稿含 `id`（`wx_<16位hash>_<序号>`）、`conversationId`、`senderName`、`receivedAt`、`question`（首条来信文本）、`messages`（按时间正序，每项 `{receivedAt, text, imageFileNames?}`）、`draft`。
- `POST /api/drafts/<id>/save`（body `{"draft":"..."}`）、`POST /api/drafts/<id>/done`。
- `POST /api/drafts/<id>/send`（body `{"draft":"...", "imageDataUrls":["data:image/png;base64,..."]}`；`imageDataUrls` 可省略，兼容旧的单张字段 `imageDataUrl`）。校验：草稿 id 合法、文字与图片不能同时为空（`400`「草稿内容为空，请先填写回复或添加图片」）、最多 4 张、单张 ≤ 8MB、只接受 PNG/JPEG/GIF/WebP data URL、请求体 ≤ 36MB（超出 `413`）；草稿不存在 `404`；失败状态见上。成功返回 `{"ok": true}`，草稿删除并记入 `sentReplies`。
- `GET /api/images/<name>`：读取状态目录下 `images/` 中的接收缩略图，文件名必须匹配 `^[A-Za-z0-9_]{1,80}-[0-9]{14}-[0-9]{1,3}\.(jpg|png|gif|webp)$`，不合法 `400`、不存在 `404`。
- 所有接口要求请求头 `X-Panel-Token` 与状态目录的 `panel-token.txt` 一致，否则 `401`；状态保存在 `local-weixin-state.json`（不覆盖 iLink 的 `state.json`），图片缓存在状态目录 `images/`。

### 参数与环境变量

| 项                                                    | 说明                                                                                 |
| ----------------------------------------------------- | ------------------------------------------------------------------------------------ |
| `--port <port>` / `ORCA_WECHAT_PANEL_PORT`            | 监听端口，默认 47823                                                                 |
| `--bot <name>` / `ORCA_WECHAT_BOT_NAME`               | bot 目录名，默认 `wechat`                                                            |
| `--state-dir <dir>` / `ORCA_WECHAT_LISTENER_DIR`      | 覆盖状态目录（默认 `~/.orca/bots/<bot>/wecom-listener`）                             |
| `--data-dir <dir>` / `ORCA_WECHAT_DATA_DIR`           | 覆盖微信数据根目录（含账号子目录）                                                   |
| `--account <dir>` / `ORCA_WECHAT_ACCOUNT`             | 指定账号目录名，默认取最近更新的账号                                                 |
| `--poll-ms <ms>` / `ORCA_WECHAT_POLL_MS`              | 轮询间隔，默认 1500                                                                  |
| `--backfill-hours <h>` / `ORCA_WECHAT_BACKFILL_HOURS` | 首次回填小时数，默认 24；`0` 表示不回填                                              |
| `--dump [--dump-limit N]`                             | 只读诊断：打印账号、密钥提取统计、私聊会话和待回复消息的 JSON 后退出，不写状态和口令 |

### 启动与常驻（Windows）

- 微信客户端必须保持运行并已登录（密钥从运行中的进程读取；切换微信账号或重新登录后重启监听）。
- 后台常驻建议用 `pythonw.exe` 或任务计划程序（登录时触发，隐藏窗口），不要弹出控制台窗口：

在 cmd.exe 中创建登录时自动启动的任务（路径换成实际 `pythonw.exe` 与脚本位置）：

```cmd
schtasks /Create /TN "OrcaWechatLocalListener" /SC ONLOGON /RL LIMITED ^
  /TR "\"C:\Users\zero\AppData\Local\hermes\hermes-agent\venv\Scripts\pythonw.exe\" \"C:\Users\zero\orca\workspaces\orca\wechat-local\config\scripts\wechat-panel-listener\local-weixin-listener.py\""
```

- 只读诊断（不影响运行中的监听；如果另起临时实例自测，用 `--port` 和 `--state-dir` 避免覆盖正式状态与口令，例如 `--port 47824 --state-dir %TEMP%\wecom-selftest --backfill-hours 0`）：

```powershell
python config/scripts/wechat-panel-listener/local-weixin-listener.py --dump --dump-limit 10
```

- 手动启动时保持前台运行即可看日志（账号、数据库路径、密钥提取 `N/N`、待回复草稿数量）；微信暂不可用时会继续提供上次草稿并在恢复后重试。

### 在 47823 上替换正在运行的监听

Orca 每 3 秒轮询一次并从 `~/.orca/bots/*/wecom-listener/panel-token.txt` 取修改时间最新的口令，因此**只切换监听不需要重启 Orca**；但监听启动时若端口已被占用会直接失败退出（`WinError 10048`），且**不会**改写口令文件。先确认占用 47823 的进程确实是要替换的监听：

```powershell
Get-NetTCPConnection -LocalPort 47823 -State Listen | Select-Object OwningProcess
Get-CimInstance Win32_Process -Filter "ProcessId=<PID>" | Select-Object ProcessId,CommandLine
```

- **替换 iLink 监听**：确认命令行是 `wechat-panel-listener/index.mjs` 后只停这一个 PID（iLink 的 `state.json`、`ilink-credentials.json` 保留不动），再启动本地微信监听（默认端口 47823）。回退时停掉本地监听，重新运行 `node config/scripts/wechat-panel-listener/index.mjs`（凭据过期才需要 `--login`）。本地微信状态保存在 `local-weixin-state.json`，来回切换不丢。
- **替换旧版本机微信监听**：确认命令行是本目录的 `local-weixin-listener.py` 后只停这一个 PID（不要停 `Weixin.exe`），再在仓库根目录用新脚本启动（默认端口和状态目录不变，`local-weixin-state.json` 里的草稿、已读位置和已发送历史会沿用）。只重启监听即可生效发送能力；**面板/主进程的新功能（AI 模型选择、预设、图片附件与展示）还需要重新构建并安装/替换 Orca 包后再重启 Orca**，见 `docs/wecom-tab-local-patch.md`。

### 限制

- 仅私聊好友；不监控群聊、公众号、服务号。好友过滤和名称核对是启发式，极少数联系人可能被误判或拒绝发送。
- 自动发送依赖微信 4.2.0.13 的窗口布局、Qt 窗口类名和中文 OCR；微信升级后可能要重新标定坐标或 OCR 裁剪区。发送要求桌面可见、微信窗口可还原、工作站未锁屏，且会短暂抢焦点/移动鼠标。
- 接收图片/表情缩略图只在微信自己保留了明文缓存时可用；多数原图、表情包、语音、视频只显示占位。
- 发送图片只支持 PNG/JPEG/GIF/WebP，单次最多 4 张、单张 ≤ 8MB；不支持微信原生表情包、文件、语音、视频。
- 只检测会话表变化并回看每个会话最近 200 行消息；如果会话摘要未更新或在没有会话变化的情况下积压超大量未读，可能漏消息。
- 联系人名称取备注、昵称或 `wxid`；版本依赖较强，只验证了 Weixin 4.2.0.13。
- 监听不生成 AI 建议，AI 生成依赖 Orca 主进程可用的已启用 Agent 和模型；Orca 面板改动需要重新打包/重启 Orca 才生效。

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

| 项                                               | 说明                                   |
| ------------------------------------------------ | -------------------------------------- |
| `--port <port>` / `ORCA_WECHAT_PANEL_PORT`       | 监听端口，默认 47823                   |
| `--bot <name>` / `ORCA_WECHAT_BOT_NAME`          | bot 目录名，默认 `wechat`              |
| `--state-dir <dir>` / `ORCA_WECHAT_LISTENER_DIR` | 覆盖状态目录                           |
| `--mock-ilink <url>`                             | 仅测试用，覆盖 iLink 接口地址          |
| `WECHAT_ILINK_BOT_TOKEN` 等                      | 也可用环境变量提供凭据，跳过 `--login` |

### 限制

- 不会调用模型生成 AI 草稿，草稿初始为空，需要手动输入或粘贴。
- 联系人显示为微信 `from_user_id`（`wxid_...`）。
- 出站仅支持文本。
