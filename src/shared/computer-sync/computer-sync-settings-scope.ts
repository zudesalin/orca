import { stripCredentialsFromUrl } from './computer-sync-credentials'

export const SAFE_SETTING_KEYS = [
  // Appearance and chrome
  'theme',
  'uiLanguage',
  'appFontFamily',
  'reduceVisualEffects',
  'leftSidebarAppearanceMode',
  'leftSidebarTintColor',
  'leftSidebarTintOpacity',
  'rightSidebarOpenByDefault',
  'compactWorktreeCards',
  'showPinnedWorktreesInGroups',
  'showGitIgnoredFiles',
  'showArtifactsButton',
  'showAutomationsButton',
  'showMobileButton',
  'showPluginsButton',
  'showSkillsButton',
  'showTasksButton',
  'showTitlebarAppName',
  'ctrlTabOrderMode',
  'tabAutoGenerateTitle',
  'markdownDefaultViewMode',
  // Branch and editor behaviour
  'branchPrefix',
  'branchPrefixCustom',
  'autoRenameBranchFromWork',
  'editorAutoSave',
  'editorAutoSaveDelayMs',
  'editorEndOfLine',
  'editorFontFamily',
  'editorFormatOnSave',
  'editorInsertFinalNewline',
  'editorMinimapEnabled',
  'editorPreviewTabsEnabled',
  'editorThemeDark',
  'editorThemeLight',
  'editorWordWrap',
  'editorInlineBlame',
  'diffCollapseUnchangedRegions',
  'diffDefaultView',
  'diffFileEncoding',
  'diffGuessFileEncoding',
  'diffShowWhitespace',
  'diffWordWrap',
  // Terminal appearance and input
  'terminalFontFamily',
  'terminalFontSize',
  'terminalFontWeight',
  'terminalFontWeightBold',
  'terminalLineHeight',
  'terminalCursorStyle',
  'terminalCursorBlink',
  'terminalScrollbackRows',
  'terminalScrollSensitivity',
  'terminalThemeDark',
  'terminalThemeLight',
  'terminalUseSeparateLightTheme',
  'terminalCopyTrimsGutter',
  'terminalScrollOnUserInput',
  'terminalLigatures',
  'terminalInlineImages',
  'terminalMouseHideWhileTyping',
  'terminalAllowOsc52Clipboard',
  'terminalRightClickToPaste',
  'terminalFocusFollowsMouse',
  'terminalInactivePaneOpacity',
  'terminalActivePaneOpacity',
  // Native chat UI preferences
  'nativeChatComposerDetails',
  'nativeChatInlineVisuals',
  'nativeChatLinkPreviews',
  'nativeChatMarkNewMessages',
  'nativeChatScrollToLatestOnSend',
  'nativeChatTurnDiffSummary',
  'nativeChatContinueInTerminalButton',
  'nativeChatOpenedPullRequests',
  'nativeChatIdleCompaction',
  'nativeChatIdleStopMinutes',
  'nativeChatBackgroundCompaction',
  'nativeChatAutoCompactThresholdPercent',
  'nativeChatContextWindowSize',
  'nativeChatQueueFollowUps',
  'nativeChatCiResultLines',
  'botFollowUps',
  'nativeChatPermissionMode',
  // Confirmations, source control view and workspace visibility
  'confirmClosePinnedTab',
  'skipDeleteWorktreeConfirm',
  'skipDeleteChatConfirm',
  'skipDeleteArtifactConfirm',
  'skipDeleteAutomationConfirm',
  'prAutoRefresh',
  'sourceControlGroupOrder',
  'sourceControlViewMode',
  'sourceControlCompareAgainstUpstream',
  'worktreeVisibilityDefaults'
] as const

const SAFE_SETTING_KEY_SET = new Set<string>(SAFE_SETTING_KEYS)

/**
 * Second line of defence: even if a key were added to the allowlist above, anything that names
 * credentials, machine state or local paths is refused.
 */
export const FORBIDDEN_SETTING_KEY_PATTERN =
  /(secret|credential|password|passwd|cookie|oauth|token|apikey|api_?key|private_?key|account|pairing|proxy|path|dir\b|directory|shell|environment|env$|machine|hostname|mobilepairing|mobileemulator|mobileauto|ssh|wsl|runtime|devplugin|pluginpath|pluginupdate|pluginsystem|plugincatalog|pluginappearance|plugin.*path|update|telemetry|provider|login|session|header|managed|dev|workspaceDir|worktreeBase)/iu

export function isSyncableSettingKey(key: string): boolean {
  return (
    SAFE_SETTING_KEY_SET.has(key) &&
    key !== 'crossComputerSyncEnabled' &&
    !FORBIDDEN_SETTING_KEY_PATTERN.test(key)
  )
}

export function settingSyncKey(key: string): string {
  return `setting:${key}`
}

export function parseSettingSyncKey(key: string): string | null {
  return key.startsWith('setting:') && key.length > 8 ? key.slice(8) : null
}

export function sanitizeSettingValue(key: string, value: unknown): unknown {
  if (!isSyncableSettingKey(key) || value === undefined) {
    return undefined
  }
  if (typeof value === 'string' && /^(?:https?|ssh):\/\//iu.test(value)) {
    return stripCredentialsFromUrl(value)
  }
  return value
}
