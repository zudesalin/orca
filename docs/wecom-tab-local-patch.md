# 企微 tab（本地补丁）

本仓库相对官方 Orca 的唯一功能改动：bot 页右侧栏多一个「企微」tab（tab id `bot-wecom`），显示本机企微监听服务里的待回复私聊和 AI 草稿。官方每出新版都要手动合入，这份文档列出全部改动点。

## 新增文件（独立模块，合并时不会冲突）

| 位置                                                                     | 内容                                                                       |
| ------------------------------------------------------------------------ | -------------------------------------------------------------------------- |
| `src/shared/wecom/wecom-drafts-contract.ts`                              | IPC 频道名、草稿类型、结果类型、draft id 校验正则                          |
| `src/main/wecom/wecom-service-config.ts`                                 | **服务地址和口令文件路径的唯一配置处**，超时也在这里                       |
| `src/main/wecom/wecom-drafts-service.ts`                                 | 服务桥：读口令、带 `X-Panel-Token` 调本机服务、校验 id、整理返回           |
| `src/main/wecom/wecom-drafts-ipc.ts`                                     | 注册 4 个 IPC 频道                                                         |
| `src/main/wecom/wecom-drafts-service.test.ts`                            | 服务桥单测                                                                 |
| `src/preload/api/wecom/wecom-drafts-api.ts`、`wecom-drafts-bridge.ts`    | `window.api.wecomDrafts` 的类型和实现                                      |
| `src/renderer/src/components/wecom/wecom-copy.ts`                        | 全部界面文案（中文，不进官方多语言目录）                                   |
| `src/renderer/src/components/wecom/wecom-conversations.ts`               | 按 conversationId 聚合、排序、时间格式化                                   |
| `src/renderer/src/components/wecom/wecom-drafts-store.ts`                | 状态、轮询、保存/复制/发送/已处理                                          |
| `src/renderer/src/components/wecom/wecom-activity-item.ts`               | tab 条目（图标、名字、角标）                                               |
| `src/renderer/src/components/wecom/WecomPanel.tsx`、`WecomDraftCard.tsx` | 面板和草稿卡片                                                             |
| `src/renderer/src/components/wecom/WecomPanel.fixture.tsx`               | 截图用 fixture（仅开发期）                                                 |
| `src/renderer/src/components/wecom/WecomMessageImage.tsx`                | 来信图片缩略图（经 main 进程取图），点开复用 `PanZoomImageDialog` 看大图   |
| `config/scripts/wechat-panel-listener/local-weixin-listener.py`            | 本机微信桌面客户端只读监听，提供同一套 47823 面板接口（见下文）          |
| `config/scripts/wechat-panel-listener/index.mjs`、`README.md`            | 个人微信 iLink 监听（备选），提供同一套 47823 面板接口（见下文）          |

## 挂载点（改了官方文件，合并时逐个核对）

| 文件                                                                                         | 改动                                                                                                                                               |
| -------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/shared/ui-chrome/ui-chrome-types.ts`                                                    | `STATIC_RIGHT_SIDEBAR_TABS` 末尾加 `'bot-wecom'`                                                                                                   |
| `src/renderer/src/store/slices/right-sidebar/right-sidebar-route.ts`                         | `normalizeRightSidebarRoute` 的 tab 白名单加 `'bot-wecom'`                                                                                         |
| `src/main/persistence/applying-settings/ui-selection-normalization.ts`                       | `normalizeRightSidebarTab` 的持久化白名单加 `'bot-wecom'`                                                                                          |
| `src/renderer/src/components/right-sidebar/activity-bar/use-right-sidebar-activity-items.ts` | 2 行 import；调 `useWecomPendingMessageCount(isBot)`；把 `getWecomActivityItem(...)` 追加到内置条目数组末尾；依赖数组加 `wecomPendingMessageCount` |
| `src/renderer/src/components/right-sidebar/right-sidebar-panel-content.tsx`                  | 懒加载 `WecomPanel`；加一行 `effectiveTab === 'bot-wecom'` 的渲染分支                                                                              |
| `src/main/ipc/register-core-handlers/lazy-rare-ipc-handlers.ts`                              | 1 行 import；`registerLazyRareIpcHandlers` 开头注册 `WECOM_DRAFTS_IPC_CHANNELS` 懒加载组                                                           |
| `src/preload/index.ts`                                                                       | 1 行 import；`wecomDrafts: wecomDraftsApi`                                                                                                         |
| `src/preload/api-types.ts`                                                                   | 1 行 import；`PreloadApi` 加 `wecomDrafts: WecomDraftsApi`                                                                                         |

tab 的可见性不用单独改：条目标了 `botPageOnly`，`right-sidebar-activity-visibility.ts` 已有的规则会把它排在「聊天」之后、「文件」之前，且只在 bot 页显示。

查全部改动：`git diff v<官方 tag>..HEAD --stat`。

## 行为约定

- 口令只在 main 进程读取和使用，不进渲染层、不写日志；服务桥返回的内容里不含口令。
- 口令文件每次请求都重新找：`~/.orca/bots/*/wecom-listener/panel-token.txt`，有多个时取修改时间最新的，所以 bot 目录叫什么都行。
- draft id 不匹配 `^[A-Za-z0-9_.-]{1,120}$`（或是 `.`、`..`）一律拒绝，不发请求。
- 发送是一键发送，没有二次确认；发送最长等 110 秒，超时提示「可能已发出，请到企微确认」。
- 每 3 秒刷新；只在 bot 页右侧栏可见且窗口可见时轮询（角标要用，所以不限于企微 tab 打开时）。
- 面板宽度 ≥ 560px 双栏，否则单栏。
- 一份草稿可以对应多条来信（草稿的 `messages`）：每条来信一个气泡、各带自己的时间，下面一份合并回复。旧草稿没有 `messages` 时按一条来信显示。
- 对话里在待回复消息上方显示该联系人最近 5 次从本 tab 发出的回复（本机服务的 `sentReplies`，只读）；打开对话时定位到待回复处。只有已发送历史、没有待回复消息的联系人不进列表；历史不计入数字。
- 来信带 `imageFileNames` 时气泡里显示缩略图，点击看大图；图片经 IPC `wecomDrafts:image` 由 main 进程带口令向本机服务 `/api/images/<文件名>` 取回，转成 data URL 交给界面。文件名必须匹配 `<conversationId>-<yyyyMMddHHmmss>-<n>.(jpg|png|gif|webp)`。
- 三处数字（tab 角标、列表标题「N 条待回复」、联系人头像角标）都按来信条数算，不按草稿份数。

## 改用个人微信

「企微」tab（tab id 仍保留 `bot-wecom`）本身只是一个面板：它只通过本机 HTTP 接口 `http://127.0.0.1:47823` 读取 `~/.orca/bots/*/wecom-listener/panel-token.txt`，不包含企微协议。原来给它供数的外部企微监听服务不在本仓库里。

仓库里有两个可替换数据源的监听（接口相同，Orca 读取端不用改）：

### 1. 监控本机微信桌面客户端（推荐）

`config/scripts/wechat-panel-listener/local-weixin-listener.py`：只读监控本机已登录的 Windows 微信（Weixin 4.x，实测 4.2.0.13），从运行中的 `Weixin.exe` 只读提取数据库密钥、在内存中解密会话/联系人/消息库，把私聊未回复消息同步成面板草稿，不扫码、不走 iLink。

1. 环境：Windows + 已登录的微信桌面客户端；Python 3.10+ 且装有 `cryptography`、`zstandard`。
2. 启动：`python config/scripts/wechat-panel-listener/local-weixin-listener.py`（默认端口 47823；状态写到 `~/.orca/bots/wechat/wecom-listener/local-weixin-state.json`，口令重新写到同一目录的 `panel-token.txt`；Orca 每 3 秒轮询并重新读取最新口令，不需要重启）。
3. 首次启动默认回填最近 24 小时的未回复私聊；`--backfill-hours 0` 只跟踪启动后的新消息。`--dump` 可只读诊断（账号、密钥提取、会话与待回复消息）。
4. 发送是只读接入：`isSendToWecomEnabled: false`，面板发送按钮提示「发送功能未开通」；用复制按钮把草稿复制到剪贴板再粘贴到微信发送（**复制按钮始终可用**），在微信里回复后监听会自动关闭对应草稿。隐藏的 Qt 微信窗口没有可用无障碍树，自动发送需要显示/聚焦窗口并按版本改进程内存开关，本版本不做。
5. 切换前若 47823 正被 iLink 监听占用，需先只停掉那个 iLink 进程（本地监听遇到端口占用会直接退出且不会改写口令文件）；iLink 的凭据与 `state.json` 保留，可随时切回。当前占用 PID 用 `Get-NetTCPConnection -LocalPort 47823 -State Listen` 查。

限制：只读、不自动发送；仅私聊好友（群聊/公众号过滤掉，启发式可能误判极少数联系人）；非文本消息只显示 `[图片]`/`[语音]` 等占位文本，无图片缩略图；微信需保持运行并登录，换账号或重登后重启监听；对微信 4.2.0.13 的内部格式有版本依赖，升级微信后可能失效，需更新适配或退回 iLink。详见 `config/scripts/wechat-panel-listener/README.md`。

### 2. iLink 监听（备选）

`config/scripts/wechat-panel-listener/index.mjs`：用个人微信 iLink Bot API（扫码拿 `ilink_bot_token`，长轮询 `getupdates`，发送 `sendmessage`）实现同一套面板接口：

1. 如果本机还在跑旧企微监听或本地微信监听，先由使用者停掉（占用 47823 端口的进程；监听不主动结束其它进程）。
2. 首次扫码登录：`node config/scripts/wechat-panel-listener/index.mjs --login`，打开终端打印的二维码地址，用微信扫码并确认。
3. 启动监听：`node config/scripts/wechat-panel-listener/index.mjs`。口令写到 `~/.orca/bots/wechat/wecom-listener/panel-token.txt`，Orca 每 3 秒轮询一次，不需要重启正在运行的 Orca。

限制：出站只支持文本（按 1500 字节分片）；不会自动生成 AI 草稿（草稿初始为空）；联系人显示为微信 `from_user_id`；入站图片尽力下载，出站不支持图片/文件/语音。详见 `config/scripts/wechat-panel-listener/README.md`。

面板文案：本分支已把 tab 文案从「企微」改为「微信」（`wecom-copy.ts` 与主进程提示文案）；需要重新构建并替换 `out/`（或已装应用）后生效。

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
