# 企微 tab（本地补丁）

本仓库相对官方 Orca 的功能改动：bot 页右侧栏多一个「微信」tab（tab id `bot-wecom`），显示本机微信监听服务里的待回复私聊，可管理多组回复预设、在输入框下方选择模型生成 AI 回复建议、添加本机图片并直接发送到本机微信。官方每出新版都要手动合入，这份文档列出全部改动点。

> 当前分支的改动尚未重新打包/安装；替换 `out/`（或已装应用）并重启 Orca 后，发送按钮、图片附件、模型选择、回复预设和 AI 建议界面才会生效。只重启监听脚本即可启用新的本地发送/图片能力，Orca 侧不重启也能继续读取草稿。

## 新增文件（独立模块，合并时不会冲突）

| 位置                                                                                                                  | 内容                                                                                                                            |
| --------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| `src/shared/wecom/wecom-drafts-contract.ts`                                                                           | IPC 频道名、草稿/发送/图片/AI 目录与建议类型、失败码、draft id 校验正则、发送图片上限常量                                       |
| `src/main/wecom/wecom-service-config.ts`                                                                              | **服务地址和口令文件路径的唯一配置处**，超时也在这里（发送 110 秒）                                                             |
| `src/main/wecom/wecom-drafts-service.ts`                                                                              | 服务桥：读口令、带 `X-Panel-Token` 调本机服务、校验 id/文字/图片参数、整理返回                                                  |
| `src/main/wecom/wecom-drafts-ai-service.ts`                                                                           | AI 建议：按 Orca 的 commit-message Agent 目录构造可用模型目录，调用无工具文本生成并返回结果（提示词与参数校验拆在下面两个文件） |
| `src/main/wecom/wecom-drafts-ai-prompt.ts`、`wecom-drafts-ai-request.ts`                                              | AI 建议的提示词构造、输出清理和参数校验（限制长度、Agent/模型与消息列表）                                                       |
| `src/main/wecom/wecom-drafts-ipc.ts`                                                                                  | 注册 7 个 IPC 频道（list/save/done/send/image/aiCatalog/suggest）                                                               |
| `src/main/wecom/wecom-drafts-service.test.ts`、`wecom-drafts-ai-service.test.ts`                                      | 服务桥和 AI 建议服务的单测                                                                                                      |
| `src/preload/api/wecom/wecom-drafts-api.ts`、`wecom-drafts-bridge.ts`                                                 | `window.api.wecomDrafts` 的类型和实现                                                                                           |
| `src/renderer/src/components/wecom/wecom-copy.ts`                                                                     | 全部界面文案（中文，不进官方多语言目录）                                                                                        |
| `src/renderer/src/components/wecom/wecom-conversations.ts`                                                            | 按 conversationId 聚合、排序、时间格式化                                                                                        |
| `src/renderer/src/components/wecom/wecom-ai-settings.ts`、`wecom-ai-settings.test.ts`                                 | 回复预设和所选模型的 localStorage 读写、校验、默认值与解析                                                                      |
| `src/renderer/src/components/wecom/wecom-outbound-images.ts`                                                          | 出站图片文件读取为 data URL、类型和 8MB 上限校验、附图列表 key 与读取流程                                                       |
| `src/renderer/src/components/wecom/wecom-drafts-store.ts`、`wecom-drafts-bridge-client.ts`、`wecom-drafts-polling.ts` | 草稿主状态、保存/复制/发送/已处理、bridge 调用与轮询 hook                                                                       |
| `src/renderer/src/components/wecom/wecom-draft-ai-actions.ts`                                                         | 模型目录加载、模型选择、预设增删改、草稿附图、AI 建议生成与保存                                                                 |
| `src/renderer/src/components/wecom/wecom-activity-item.ts`                                                            | tab 条目（图标、名字、角标）                                                                                                    |
| `src/renderer/src/components/wecom/WecomPanel.tsx`、`WecomDraftCard.tsx`                                              | 面板和草稿卡片（预设选择、输入框下模型选择、AI 生成、图片附件、发送）                                                           |
| `src/renderer/src/components/wecom/WecomPresetManagerDialog.tsx`                                                      | 回复预设管理弹窗（新增/改名/编辑提示词/删除）                                                                                   |
| `src/renderer/src/components/wecom/WecomPanel.fixture.tsx`                                                            | 截图用 fixture（仅开发期；含预设管理、生成建议、附图草稿等场景）                                                                |
| `src/renderer/src/components/wecom/WecomMessageImage.tsx`                                                             | 来信图片缩略图（经 main 进程取图），点开复用 `PanZoomImageDialog` 看大图                                                        |
| `config/scripts/wechat-panel-listener/local-weixin-listener.py`                                                       | 本机微信桌面客户端监听：只读同步草稿，UI 自动化发送文字/图片，尽力读取缓存缩略图（见下文）                                      |
| `config/scripts/wechat-panel-listener/index.mjs`、`README.md`                                                         | 个人微信 iLink 监听（备选），提供同一套 47823 面板接口（见下文）                                                                |

## 挂载点（改了官方文件，合并时逐个核对）

| 文件                                                                                         | 改动                                                                                                                                               |
| -------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/shared/ui-chrome/ui-chrome-types.ts`                                                    | `STATIC_RIGHT_SIDEBAR_TABS` 末尾加 `'bot-wecom'`                                                                                                   |
| `src/renderer/src/store/slices/right-sidebar/right-sidebar-route.ts`                         | `normalizeRightSidebarRoute` 的 tab 白名单加 `'bot-wecom'`                                                                                         |
| `src/main/persistence/applying-settings/ui-selection-normalization.ts`                       | `normalizeRightSidebarTab` 的持久化白名单加 `'bot-wecom'`                                                                                          |
| `src/renderer/src/components/right-sidebar/activity-bar/use-right-sidebar-activity-items.ts` | 2 行 import；调 `useWecomPendingMessageCount(isBot)`；把 `getWecomActivityItem(...)` 追加到内置条目数组末尾；依赖数组加 `wecomPendingMessageCount` |
| `src/renderer/src/components/right-sidebar/right-sidebar-panel-content.tsx`                  | 懒加载 `WecomPanel`；加一行 `effectiveTab === 'bot-wecom'` 的渲染分支                                                                              |
| `src/main/ipc/register-core-handlers/lazy-rare-ipc-handlers.ts`                              | 1 行 import；`registerLazyRareIpcHandlers` 开头注册 `WECOM_DRAFTS_IPC_CHANNELS` 懒加载组，并传入 `getSettings` 与 `commitMessageAgentEnv`          |
| `src/main/ipc/register-core-handlers.ts`                                                     | 把 `commitMessageAgentEnv` 传给 `registerLazyRareIpcHandlers`（AI 建议生成环境）                                                                   |
| `src/preload/index.ts`                                                                       | 1 行 import；`wecomDrafts: wecomDraftsApi`                                                                                                         |
| `src/preload/api-types.ts`                                                                   | 1 行 import；`PreloadApi` 加 `wecomDrafts: WecomDraftsApi`                                                                                         |

tab 的可见性不用单独改：条目标了 `botPageOnly`，`right-sidebar-activity-visibility.ts` 已有的规则会把它排在「聊天」之后、「文件」之前，且只在 bot 页显示。

查全部改动：`git diff v<官方 tag>..HEAD --stat`。

## 行为约定

- 口令只在 main 进程读取和使用，不进渲染层、不写日志；服务桥返回的内容里不含口令。
- 口令文件每次请求都重新找：`~/.orca/bots/*/wecom-listener/panel-token.txt`，有多个时取修改时间最新的，所以 bot 目录叫什么都行。
- draft id 不匹配 `^[A-Za-z0-9_.-]{1,120}$`（或是 `.`、`..`）一律拒绝，不发请求。
- 发送是一键发送，没有二次确认；发送会调用本机监听 `/api/drafts/<id>/send`，传入当前草稿文字和附件图片（`imageDataUrls`），最长等 110 秒，超时提示「可能已发出，请到微信确认」。主进程发送前校验：草稿 id 合法、文字与图片不能同时为空、图片最多 4 张、单张不超过 8MB、只接受 PNG/JPEG/GIF/WebP 的 base64 data URL、请求体上限 36MB；校验失败不发请求。
- 每 3 秒刷新；只在 bot 页右侧栏可见且窗口可见时轮询（角标要用，所以不限于企微 tab 打开时）。
- 面板宽度 ≥ 560px 双栏，否则单栏。
- 一份草稿可以对应多条来信（草稿的 `messages`）：每条来信一个气泡、各带自己的时间，下面一份合并回复。旧草稿没有 `messages` 时按一条来信显示。
- 对话里在待回复消息上方显示该联系人最近 5 次从本 tab 发出的回复（本机服务的 `sentReplies`，只读）；打开对话时定位到待回复处。只有已发送历史、没有待回复消息的联系人不进列表；历史不计入数字。
- 来信带 `imageFileNames` 时气泡里显示缩略图，点击看大图；图片经 IPC `wecomDrafts:image` 由 main 进程带口令向本机服务 `/api/images/<文件名>` 取回，转成 data URL 交给界面。文件名必须匹配 `<conversationId>-<时间戳>-<n>.(jpg|png|gif|webp)`（14 位时间戳 + 序号）。
- AI 模型目录与建议：`wecomDrafts:aiCatalog` 由主进程按 Orca 设置过滤已启用的 commit-message Agent，列出各自可用模型，并给出默认 Agent/模型（优先采用 Orca commit-message 当前选择，否则回退到首个可用 Agent 的默认模型）；`wecomDrafts:suggest` 校验联系人、预设提示词、当前草稿、消息条数和所选 Agent/模型后，以 `dictation-cleanup` 无工具方式运行 Orca 已有的文本生成，清理外层引号/“回复：”前缀/代码围栏后返回文本、Agent 标签、模型和耗时。生成失败返回 `ai-unavailable`（没有可用 Agent、环境准备失败）或 `ai-failed`（模型失败/空回复），面板显示原因；成功后通过 `wecomDrafts:save` 把建议写回草稿，若用户期间手动改过草稿则保留用户内容。
- 回复预设：面板提供默认回复、简短口语、礼貌正式、热情友好 4 个预设；「管理预设」可新增、改名、改提示词、删除（至少保留 1 个），选择预设即持久保存并立即影响下一次 AI 生成的提示词。预设与所选模型的持久化都在渲染层 `localStorage`（`wecom-ai-settings.ts`），保存在本机当前用户配置下，不写入监听状态、不进主进程。
- 模型选择：草稿卡片回复输入框下方有「模型」下拉，按 Agent 分组列出模型，选择后立即生效并持久保存；监听不可用或没有可用 Agent 时给出原因且生成按钮禁用，首次加载或切换 Agent 时刷新目录。
- 附图发送：卡片可添加本机图片（文件选择 PNG/JPEG/GIF/WebP，最多 4 张、单张 ≤ 8MB），输入框上方显示缩略图和移除按钮；发送时把图片 data URL 一并传给监听，面板发送/已处理按钮在发送或生成期间禁用。
- 三处数字（tab 角标、列表标题「N 条待回复」、联系人头像角标）都按来信条数算，不按草稿份数。

## 改用个人微信

「企微」tab（tab id 仍保留 `bot-wecom`）本身只是一个面板：它只通过本机 HTTP 接口 `http://127.0.0.1:47823` 读取 `~/.orca/bots/*/wecom-listener/panel-token.txt`，不包含企微协议。原来给它供数的外部企微监听服务不在本仓库里。

仓库里有两个可替换数据源的监听（接口相同，Orca 读取端不用改）：

### 1. 监控本机微信桌面客户端（推荐）

`config/scripts/wechat-panel-listener/local-weixin-listener.py`：监控本机已登录的 Windows 微信（Weixin 4.x，实测 4.2.0.13），从运行中的 `Weixin.exe` 只读提取数据库密钥、在内存中解密会话/联系人/消息库，把私聊未回复消息同步成面板草稿，不扫码、不走 iLink；面板可一键发送文字和图片回微信。

1. 环境：Windows + 已登录的微信桌面客户端；Python 3.10+ 且装有 `cryptography`、`zstandard`；发送还需要 Windows 10/11 自带 PowerShell 5.1 WinRT OCR（`zh-Hans-CN`）。
2. 启动：`python config/scripts/wechat-panel-listener/local-weixin-listener.py`（默认端口 47823；状态写到 `~/.orca/bots/wechat/wecom-listener/local-weixin-state.json`，口令写到同一目录的 `panel-token.txt`；Orca 每 3 秒轮询并重新读取最新口令，切换监听不需要重启 Orca）。
3. 首次启动默认回填最近 24 小时的未回复私聊；`--backfill-hours 0` 只跟踪启动后的新消息。`--dump` 可只读诊断（账号、密钥提取、会话与待回复消息）。临时自测另起实例时用 `--port`、`--state-dir` 指向临时位置，避免覆盖正式状态和口令。
4. 发送：`isSendToWecomEnabled: true`，面板「发送到微信」调用 `POST /api/drafts/<id>/send`。监听通过 UI 自动化把微信窗口还原/置前，OCR 核对目标联系人（搜索框文本、搜索结果项、会话标题、粘贴后的输入框标题），清空输入框后通过剪贴板粘贴文字/图片，按 Enter 并回读数据库确认出现新的本人发出消息，成功后才删除草稿并记入 `sentReplies`（每会话最近 5 条）；无法唯一确认目标、窗口过小、OCR/粘贴/数据库确认失败时返回 `409`/`504` 并保留草稿。发送会短暂占用桌面（抢焦点、移动鼠标、注入键盘事件），同一时刻只允许一条发送（`409`）。
5. 图片/表情：来信消息若在微信明文缓存中有对应缩略图，会复制到状态目录 `images/` 并通过 `messages[].imageFileNames` 返回，面板气泡显示缩略图并可点开看大图；缓存中没有的图片/表情仍显示 `[图片]`/`[表情]` 占位。出站可在卡片「添加图片」选择 PNG/JPEG/GIF/WebP，最多 4 张、单张 ≤ 8MB，随文字逐张发送；不支持把图片发成微信原生表情包/贴纸，也不支持文件/语音/视频。
6. AI 建议与模型选择在 Orca 侧：监听不生成 AI 建议，也不保存模型配置。Orca 主进程从本机设置读取已启用 Agent 与模型列表（`wecomDrafts:aiCatalog`），面板输入框下方选择模型，按所选回复预设调用 `wecomDrafts:suggest` 生成并保存回草稿；预设和模型选择持久化在面板 `localStorage`。这些改动在 Orca 主进程/渲染层，需要重新构建并替换 `out/`（或已装应用）并重启 Orca 后生效。
7. 切换前若 47823 正被另一个监听占用（iLink 或旧版本机监听），先查 PID 并核对命令行，只停掉那一个进程（本地监听遇到端口占用会直接退出且不会改写口令文件）；再启动新的 `local-weixin-listener.py`。若替换的是旧版本机监听，状态目录不变时 `local-weixin-state.json` 里的草稿、已读位置和已发送历史继续沿用。

限制：仅私聊好友（群聊/公众号过滤掉，启发式可能误判极少数联系人）；自动发送依赖微信 4.2.0.13 的窗口布局与中文 OCR，要求微信已登录、窗口可还原、工作站未锁屏且微信可显示到前台；发送前会清空目标会话输入框里的未发送内容，文件剪贴板内容可能不恢复；接收图片只有命中微信缓存缩略图时才有缩略图，语音不转写；微信需保持运行并登录，换账号或重登后重启监听；对微信 4.2.0.13 的内部格式有版本依赖，升级微信后可能失效，需更新适配或退回 iLink。详见 `config/scripts/wechat-panel-listener/README.md`。

### 2. iLink 监听（备选）

`config/scripts/wechat-panel-listener/index.mjs`：用个人微信 iLink Bot API（扫码拿 `ilink_bot_token`，长轮询 `getupdates`，发送 `sendmessage`）实现同一套面板接口：

1. 如果本机还在跑旧企微监听或本地微信监听，先由使用者停掉（占用 47823 端口的进程；监听不主动结束其它进程）。
2. 首次扫码登录：`node config/scripts/wechat-panel-listener/index.mjs --login`，打开终端打印的二维码地址，用微信扫码并确认。
3. 启动监听：`node config/scripts/wechat-panel-listener/index.mjs`。口令写到 `~/.orca/bots/wechat/wecom-listener/panel-token.txt`，Orca 每 3 秒轮询一次，不需要重启正在运行的 Orca。

限制：出站只支持文本（按 1500 字节分片）；不会自动生成 AI 草稿（草稿初始为空）；联系人显示为微信 `from_user_id`；入站图片尽力下载，出站不支持图片/文件/语音。详见 `config/scripts/wechat-panel-listener/README.md`。

面板文案：本分支已把 tab 文案从「企微」改为「微信」（`wecom-copy.ts` 与主进程提示文案），并新增模型选择、回复预设管理、图片附件和 AI 建议界面；这些都在 Orca 渲染层/主进程，需要重新构建并替换 `out/`（或已装应用）并重启 Orca 后生效（本工作分支尚未打包）。监听侧新增发送与图片能力只需重启 `local-weixin-listener.py` 即可生效。相关单测：`src/main/wecom/wecom-drafts-service.test.ts`、`src/main/wecom/wecom-drafts-ai-service.test.ts`、`src/renderer/src/components/wecom/wecom-ai-settings.test.ts`。

## 合入官方新版

```sh
git fetch --depth 1 origin tag v<新版本>
git rebase --onto v<新版本> v<旧版本> wecom-tab-v<旧版本>   # 或新建分支后 cherry-pick
```

冲突只会出现在上表的挂载点文件里，按表重做即可。之后重跑类型检查和 `src/main/wecom` 的单测。

## 构建、签名（本机做法）

企微 tab 只改了 JS，所以不从源码编原生助手（它们要 Swift 6 和 Rust，本机没有），而是把本仓库编出的 JS 嫁接到同版本的官方 `Orca.app` 上，再用固定的自签名证书整包重签。

```sh
source /Users/shally.xu/orca/toolchain/env.sh          # Node 24 + pnpm，不动全局 Node
pnpm install --frozen-lockfile --registry=https://registry.npmmirror.com
pnpm run build:electron-vite                            # 末尾编 provider-exec 会失败，可忽略：JS 已产出，助手用官方的
pnpm run build:web-from-renderer
node config/scripts/wecom-local-build/graft-into-official-app.mjs \
  --official <解压出的官方 Orca.app> --dest /Users/shally.xu/orca/wecom-build/dist/Orca.app
bash config/scripts/wecom-local-build/resign-app.sh /Users/shally.xu/orca/wecom-build/dist/Orca.app \
  3D9520DDA664778C3910E126A76CB7980B81C3C0 \
  ~/Library/Keychains/orca-local-signing.keychain-db \
  /Users/shally.xu/orca/toolchain/signing/keychain-password
```

- 官方包从 `https://github.com/stablyai/orca/releases/download/v<版本>/Orca-<版本>-arm64-mac.zip` 下载，核对发布页的 sha256；嫁接脚本会拒绝版本号与本仓库 `package.json` 不一致的官方包。
- 嫁接只替换 `out/main`、`out/preload`、`out/renderer`，其余文件（CLI、原生助手、Orca Agents.app、node_modules）保持官方原样。
- 重签不带 hardened runtime：自签名证书没有 Team ID，带上它主程序会加载不了 Electron Framework。
- 发给别人的包用 ad-hoc 签名（`codesign --sign -`，按 `resign-app.sh` 的由内向外顺序），不用本机证书；嫁接底包从发布页下载并核对 `latest-mac.yml` 里的 sha512，不要用 /Applications 里已重签的包。
- 签名后 app 和 `Orca Agents.app` 的身份要求都是 `identifier "com.stablyai.orca" and certificate leaf = H"3d9520dd…"`，只要证书不换，重编后系统授权不失效。
