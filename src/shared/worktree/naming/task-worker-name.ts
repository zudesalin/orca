import { buildOrchestrationTaskDisplayMetadata } from '../../orchestration/orchestration-task-display'
import { foldLatinAccents } from '../../text/latin-accent-folding'

const MAX_TASK_WORKER_NAME_LENGTH = 48
const MAX_TASK_WORKER_NAME_WORDS = 5
const MAX_SPEC_FALLBACK_SCAN_LENGTH = 2_000
const HASH_SUFFIX_LENGTH = 6
const RESERVED_WINDOWS_DEVICE_NAMES = new Set([
  'con',
  'prn',
  'aux',
  'nul',
  'com1',
  'com2',
  'com3',
  'com4',
  'com5',
  'com6',
  'com7',
  'com8',
  'com9',
  'lpt1',
  'lpt2',
  'lpt3',
  'lpt4',
  'lpt5',
  'lpt6',
  'lpt7',
  'lpt8',
  'lpt9'
])

const ENGLISH_STOP_WORDS = new Set([
  'a',
  'an',
  'and',
  'are',
  'as',
  'at',
  'be',
  'by',
  'can',
  'for',
  'from',
  'in',
  'into',
  'is',
  'it',
  'no',
  'not',
  'of',
  'on',
  'or',
  'please',
  'should',
  'that',
  'the',
  'then',
  'this',
  'to',
  'when',
  'will',
  'with'
])

/** Common Chinese task words translated to short English slug tokens; longer terms match first. */
const HAN_TERMS: readonly (readonly [string, string])[] = [
  ['修复', 'fix'],
  ['修正', 'fix'],
  ['修改', 'update'],
  ['更新', 'update'],
  ['更改', 'update'],
  ['改动', 'update'],
  ['添加', 'add'],
  ['新增', 'add'],
  ['增加', 'add'],
  ['删除', 'remove'],
  ['移除', 'remove'],
  ['去掉', 'remove'],
  ['创建', 'create'],
  ['新建', 'create'],
  ['实现', 'implement'],
  ['重构', 'refactor'],
  ['优化', 'improve'],
  ['改进', 'improve'],
  ['调试', 'debug'],
  ['调查', 'investigate'],
  ['排查', 'debug'],
  ['测试', 'test'],
  ['验证', 'validate'],
  ['校验', 'validate'],
  ['审查', 'review'],
  ['评审', 'review'],
  ['检查', 'check'],
  ['清理', 'clean'],
  ['支持', 'support'],
  ['兼容', 'compat'],
  ['启动', 'start'],
  ['开启', 'enable'],
  ['停止', 'stop'],
  ['关闭', 'close'],
  ['打开', 'open'],
  ['保存', 'save'],
  ['读取', 'read'],
  ['加载', 'load'],
  ['写入', 'write'],
  ['重命名', 'rename'],
  ['同步', 'sync'],
  ['预览', 'preview'],
  ['会话', 'session'],
  ['机器人', 'bot'],
  ['任务', 'task'],
  ['工作树', 'worktree'],
  ['工作区', 'workspace'],
  ['工作流', 'workflow'],
  ['文件夹', 'folder'],
  ['文件', 'file'],
  ['目录', 'dir'],
  ['路径', 'path'],
  ['分支', 'branch'],
  ['名称', 'name'],
  ['命名', 'name'],
  ['标题', 'title'],
  ['标签页', 'tab'],
  ['标签', 'tag'],
  ['窗口', 'window'],
  ['按钮', 'button'],
  ['页面', 'page'],
  ['界面', 'ui'],
  ['侧边栏', 'sidebar'],
  ['对话框', 'dialog'],
  ['弹窗', 'dialog'],
  ['菜单', 'menu'],
  ['表单', 'form'],
  ['输入框', 'input'],
  ['选择器', 'selector'],
  ['列表', 'list'],
  ['数量', 'count'],
  ['计数', 'count'],
  ['个数', 'count'],
  ['状态', 'status'],
  ['进度', 'progress'],
  ['结果', 'result'],
  ['报告', 'report'],
  ['错误', 'error'],
  ['异常', 'error'],
  ['报错', 'error'],
  ['问题', 'issue'],
  ['缺陷', 'bug'],
  ['失败', 'fail'],
  ['成功', 'success'],
  ['警告', 'warn'],
  ['权限', 'permission'],
  ['授权', 'auth'],
  ['用户', 'user'],
  ['设置', 'settings'],
  ['配置', 'config'],
  ['数据库', 'db'],
  ['数据', 'data'],
  ['命令', 'command'],
  ['工具', 'tool'],
  ['服务器', 'server'],
  ['服务', 'service'],
  ['客户端', 'client'],
  ['智能体', 'agent'],
  ['代理', 'agent'],
  ['模型', 'model'],
  ['消息', 'message'],
  ['邮件', 'mail'],
  ['队列', 'queue'],
  ['调度', 'dispatch'],
  ['编排', 'orchestration'],
  ['插件', 'plugin'],
  ['技能', 'skill'],
  ['文档', 'docs'],
  ['代码', 'code'],
  ['构建', 'build'],
  ['编译', 'build'],
  ['发布', 'release'],
  ['部署', 'deploy'],
  ['安装', 'install'],
  ['卸载', 'uninstall'],
  ['登录', 'login'],
  ['退出', 'logout'],
  ['注册', 'register'],
  ['认证', 'auth'],
  ['搜索', 'search'],
  ['过滤', 'filter'],
  ['筛选', 'filter'],
  ['排序', 'sort'],
  ['分页', 'page'],
  ['缓存', 'cache'],
  ['日志', 'log'],
  ['监控', 'monitor'],
  ['重试', 'retry'],
  ['超时', 'timeout'],
  ['确认', 'confirm'],
  ['取消', 'cancel'],
  ['复制', 'copy'],
  ['粘贴', 'paste'],
  ['导入', 'import'],
  ['导出', 'export'],
  ['上传', 'upload'],
  ['下载', 'download'],
  ['推送', 'push'],
  ['拉取', 'pull'],
  ['合并', 'merge'],
  ['提交', 'commit'],
  ['终端', 'terminal'],
  ['浏览器', 'browser'],
  ['编辑器', 'editor'],
  ['通知', 'notify'],
  ['等待', 'wait'],
  ['请求', 'request'],
  ['响应', 'response'],
  ['连接', 'connection'],
  ['断开', 'disconnect'],
  ['网络', 'network'],
  ['模板', 'template'],
  ['参数', 'param'],
  ['选项', 'option'],
  ['解析', 'parse'],
  ['格式', 'format'],
  ['类型', 'type'],
  ['接口', 'api'],
  ['索引', 'index'],
  ['仓库', 'repo'],
  ['差异', 'diff'],
  ['版本', 'version'],
  ['升级', 'upgrade'],
  ['性能', 'perf'],
  ['安全', 'security'],
  ['内存', 'memory'],
  ['进程', 'process'],
  ['线程', 'thread'],
  ['主机', 'host'],
  ['环境', 'env'],
  ['远程', 'remote'],
  ['本地', 'local'],
  ['图片', 'image'],
  ['图像', 'image'],
  ['视频', 'video'],
  ['音频', 'audio'],
  ['表格', 'table'],
  ['图表', 'chart'],
  ['卡片', 'card'],
  ['面板', 'panel'],
  ['导航', 'nav'],
  ['路由', 'route'],
  ['主题', 'theme'],
  ['样式', 'style'],
  ['布局', 'layout'],
  ['语言', 'lang'],
  ['翻译', 'translate'],
  ['快捷键', 'shortcut'],
  ['焦点', 'focus'],
  ['滚动', 'scroll'],
  ['处理', 'handle']
]

const SORTED_HAN_TERMS = [...HAN_TERMS].sort((a, b) => b[0].length - a[0].length)
const HAN_CHARACTER = /\p{Script=Han}/u

export type TaskWorkerNameInput = {
  /** Explicit --name; used unchanged when present. */
  name?: string | null
  taskTitle?: string | null
  taskDisplayName?: string | null
  displayName?: string | null
  spec?: string | null
}

export type TaskWorkerNameOptions = {
  /** Existing workspace basenames that the derived name must not repeat. */
  taken?: Iterable<string>
}

export type ResolvedTaskWorkerName = {
  name: string
  nameWasGenerated: boolean
}

/** Name a worker worktree from the caller's explicit name or a readable task slug. */
export function resolveTaskWorkerName(
  input: TaskWorkerNameInput,
  options: TaskWorkerNameOptions = {}
): ResolvedTaskWorkerName {
  if (input.name) {
    return { name: input.name, nameWasGenerated: false }
  }
  return {
    name: uniqueTaskWorkerName(deriveTaskWorkerSlug(input), options.taken),
    nameWasGenerated: true
  }
}

export function deriveTaskWorkerSlug(input: TaskWorkerNameInput): string {
  const explicitTitle = firstNonBlank(input.taskTitle, input.taskDisplayName, input.displayName)
  const specTitle = input.spec?.trim()
    ? buildOrchestrationTaskDisplayMetadata({ spec: input.spec }).taskTitle
    : ''
  const title = explicitTitle || specTitle
  const titleTokens = title ? collectTokens(title) : []
  if (titleTokens.length > 0) {
    return buildSlug(titleTokens)
  }
  if (input.spec?.trim()) {
    const specTokens = collectSpecIdentifierTokens(input.spec)
    if (specTokens.length > 0) {
      return buildSlug(specTokens)
    }
  }
  return title ? `task-${shortHash(title)}` : 'worker-task'
}

export function uniqueTaskWorkerName(base: string, taken: Iterable<string> = []): string {
  const used = new Set<string>()
  for (const name of taken) {
    const normalized = name.trim().toLowerCase()
    if (normalized) {
      used.add(normalized)
    }
  }
  const slug = sanitizeTaskWorkerSlug(base)
  if (!used.has(slug.toLowerCase())) {
    return slug
  }
  for (let suffix = 2; suffix <= 99; suffix += 1) {
    const candidate = `${slug}-${suffix}`
    if (!used.has(candidate.toLowerCase())) {
      return candidate
    }
  }
  const hashed = `${slug}-${shortHash(slug)}`
  if (!used.has(hashed.toLowerCase())) {
    return hashed
  }
  let suffix = 2
  while (used.has(`${hashed}-${suffix}`.toLowerCase())) {
    suffix += 1
  }
  return `${hashed}-${suffix}`
}

function sanitizeTaskWorkerSlug(input: string): string {
  const slug = foldLatinAccents(input)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, MAX_TASK_WORKER_NAME_LENGTH)
    .replace(/-+$/g, '')
  if (!slug) {
    return 'worker-task'
  }
  return RESERVED_WINDOWS_DEVICE_NAMES.has(slug) ? `worker-${slug}` : slug
}

function buildSlug(tokens: readonly string[]): string {
  const limited =
    tokens.length <= MAX_TASK_WORKER_NAME_WORDS
      ? tokens
      : [...tokens.slice(0, MAX_TASK_WORKER_NAME_WORDS - 2), ...tokens.slice(-2)]
  return sanitizeTaskWorkerSlug(limited.join('-'))
}

function collectTokens(text: string): string[] {
  const normalized = foldLatinAccents(text)
    .replace(/[\u2018\u2019']/g, '')
    // "X 为 0" is a count being zero; keep the meaning instead of dropping the zero.
    .replace(/为\s*0(?!\d)/g, ' 数量 ')
  const tokens: string[] = []
  const seen = new Set<string>()
  let index = 0
  while (index < normalized.length) {
    const char = normalized[index]
    if (HAN_CHARACTER.test(char)) {
      const matched = matchHanTerm(normalized, index)
      if (matched) {
        for (const token of matched.tokens) {
          pushToken(tokens, seen, token)
        }
        index += matched.length
      } else {
        index += 1
      }
      continue
    }
    if (/^[A-Za-z0-9]$/.test(char)) {
      const match = /^[A-Za-z0-9]+(?:[._-][A-Za-z0-9]+)*/.exec(normalized.slice(index))
      const raw = match?.[0] ?? char
      const token = normalizeLatinToken(raw)
      if (token) {
        pushToken(tokens, seen, token)
      }
      index += raw.length
      continue
    }
    index += 1
  }
  return tokens
}

function collectSpecIdentifierTokens(spec: string): string[] {
  const bounded = foldLatinAccents(spec).slice(0, MAX_SPEC_FALLBACK_SCAN_LENGTH)
  const strongIdentifier =
    /[A-Za-z][A-Za-z0-9]*(?:[_-][A-Za-z0-9]+)+|[a-z][a-z0-9]*[A-Z][A-Za-z0-9]*|[A-Za-z][A-Za-z0-9]*\.[A-Za-z][A-Za-z0-9]*/g
  const tokens: string[] = []
  const seen = new Set<string>()
  for (const match of bounded.matchAll(strongIdentifier)) {
    const token = normalizeLatinToken(match[0])
    if (token) {
      pushToken(tokens, seen, token)
      if (tokens.length >= 3) {
        return tokens
      }
    }
  }
  if (tokens.length > 0) {
    return tokens
  }
  return collectTokens(bounded).slice(0, 3)
}

function matchHanTerm(
  text: string,
  index: number
): { tokens: readonly string[]; length: number } | null {
  for (const [term, translation] of SORTED_HAN_TERMS) {
    if (text.startsWith(term, index)) {
      return { tokens: translation.split(' '), length: term.length }
    }
  }
  return null
}

function normalizeLatinToken(raw: string): string | undefined {
  const token = raw
    .replace(/([a-z0-9])([A-Z])/g, '$1-$2')
    .toLowerCase()
    .replace(/\.(?:tsx?|jsx?|mjs|cjs|json|md|css|scss|html|ya?ml)$/g, '')
    .replace(/[._]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-+|-+$/g, '')
  if (token.length < 2 || /^\d+$/.test(token) || ENGLISH_STOP_WORDS.has(token)) {
    return undefined
  }
  return token
}

function pushToken(tokens: string[], seen: Set<string>, token: string): void {
  if (seen.has(token)) {
    return
  }
  seen.add(token)
  tokens.push(token)
}

function firstNonBlank(...values: readonly (string | null | undefined)[]): string {
  for (const value of values) {
    const trimmed = value?.trim()
    if (trimmed) {
      return trimmed
    }
  }
  return ''
}

function shortHash(text: string): string {
  let hash = 0x811c9dc5
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index)
    hash = Math.imul(hash, 0x01000193)
  }
  return (hash >>> 0).toString(16).padStart(8, '0').slice(0, HASH_SUFFIX_LENGTH)
}
