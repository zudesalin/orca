import type { AppState } from '@/store/types'
import { useAppStore } from '@/store'
import type { ActivateAndRevealResult } from './worktree-activation-outcome'
import { signalWorkspaceActivation } from './workspace-activation-signal'
import { noteUserWorkspaceOpen } from './workspace-switch-user-act'
import { workspaceHasSleepingAgentSessions } from './worktree-agent-activation-gate'
import { resumeSleepingAgentSessionsForWorktree } from '@/lib/agent-session/resume/resume-sleeping-agent-session'
import { shouldAutoCreateInitialTerminal } from './initial-surface/initial-terminal'
import { gateAndReseedEmptyWorkspace } from './worktree-activation-gated-empty-reseed'
import { ensureWorktreeHasInitialTerminal } from './initial-surface/worktree-initial-terminal-seeding'
import { ensureFolderWorkspaceInitialTerminal } from './initial-surface/folder-workspace-initial-terminal'
import {
  activationProvidesInitialSurface,
  activationSeedsUserDefaultSurface
} from './worktree-activation-surface-selection'
import { recordShownTabFocus } from './worktree-activation-visit'
import { ensureWebRuntimeWorktreeTerminalAfterWake } from '@/runtime/hosted-terminals/restoration/web-runtime-worktree-terminal-after-wake'
import { isTuiAgent } from '#shared/agent-launch/catalog/tui-agent-config'
import { activateWebRuntimeSessionWorktree } from '@/runtime/web-session-tabs-sync/actions/web-runtime-worktree-activation'
import { isWebRuntimeSessionActive } from '@/runtime/web-session-tabs-sync/identity/web-runtime-session-environment'
import { runtimeEnvironmentIdOrLocalUnlessTwin } from '../ownership/worktree-runtime-owner'
import { getRuntimeEnvironmentIdForFolderWorkspace } from '../ownership/folder-workspace-runtime-owner'
import type { BotWorkerHomeTarget, EmbeddedBotWorkerOptions } from './bot-worker-home-target'

export function ensureEmbeddedWorkerSurface(
  state: AppState,
  target: BotWorkerHomeTarget,
  homeKey: string,
  opts: EmbeddedBotWorkerOptions | undefined
): ActivateAndRevealResult {
  const workspaceKey = target.workspaceKey
  signalWorkspaceActivation(workspaceKey)
  noteUserWorkspaceOpen(workspaceKey, opts?.navigationIntent)
  state.markWorktreeVisited(workspaceKey)
  if (!state.isNavigatingHistory) {
    state.recordWorktreeVisit(workspaceKey)
  }
  const postActivationState = useAppStore.getState()
  const canInspectInventory =
    typeof window !== 'undefined' &&
    typeof window.api?.runtime?.call === 'function' &&
    typeof window.api?.pty?.listSessions === 'function'
  const hasActivationWork = Boolean(
    opts?.startup || opts?.setup || opts?.issueCommand || opts?.defaultTabs
  )
  const providesInitialSurface = activationProvidesInitialSurface(opts)
  const seedUserDefaultSurface = activationSeedsUserDefaultSurface(opts)

  if (target.kind === 'worktree') {
    const ownerRuntimeEnvironmentId =
      opts && 'runtimeEnvironmentId' in opts
        ? (opts.runtimeEnvironmentId ?? null)
        : runtimeEnvironmentIdOrLocalUnlessTwin(postActivationState, workspaceKey)
    if (opts?.notifyHostRuntime !== false && isWebRuntimeSessionActive(ownerRuntimeEnvironmentId)) {
      void activateWebRuntimeSessionWorktree({
        worktreeId: workspaceKey,
        environmentId: ownerRuntimeEnvironmentId
      })
    }
    const shouldGate =
      !hasActivationWork &&
      (workspaceHasSleepingAgentSessions(postActivationState, workspaceKey) ||
        (canInspectInventory &&
          shouldAutoCreateInitialTerminal(
            postActivationState.reconcileWorktreeTabModel(workspaceKey).renderableTabCount
          )))
    if (!shouldGate) {
      resumeSleepingAgentSessionsForWorktree(workspaceKey)
    } else {
      gateAndReseedEmptyWorkspace(workspaceKey, {
        callerProvidesSurface: opts?.providesInitialSurface === true,
        seedUserDefaultSurface,
        ...(opts?.initialCwd ? { initialCwd: opts.initialCwd } : {}),
        ...(opts?.executionHostId ? { executionHostId: opts.executionHostId } : {}),
        embeddedIn: homeKey
      })
    }
    const primaryTabId =
      shouldGate || (providesInitialSurface && !hasActivationWork)
        ? null
        : ensureWorktreeHasInitialTerminal(
            useAppStore.getState(),
            workspaceKey,
            opts?.startup,
            opts?.setup,
            opts?.issueCommand,
            opts?.defaultTabs,
            {
              ...(opts?.worktreeCreationId ? { worktreeCreationId: opts.worktreeCreationId } : {}),
              ...(opts?.backendStartupTerminalSpawned
                ? { backendStartupTerminalSpawned: true }
                : {}),
              ...(opts?.createNewTerminalForStartup ? { createNewTerminalForStartup: true } : {}),
              ...(providesInitialSurface ? { callerProvidesSurface: true } : {}),
              ...(seedUserDefaultSurface ? { seedUserDefaultSurface: true } : {}),
              ...(opts?.initialCwd ? { initialCwd: opts.initialCwd } : {}),
              ...(opts?.executionHostId ? { executionHostId: opts.executionHostId } : {}),
              reseedEmptiedWorkspace: !providesInitialSurface
            }
          )
    if (primaryTabId && opts?.initialCwd) {
      useAppStore.getState().queueTabInitialCwd(primaryTabId, opts.initialCwd)
    }
    const startupAccepted =
      opts?.notifyHostRuntime !== false &&
      !opts?.backendStartupTerminalSpawned &&
      opts?.providesInitialSurface !== true &&
      ensureWebRuntimeWorktreeTerminalAfterWake(workspaceKey, {
        ...(opts && 'runtimeEnvironmentId' in opts
          ? { runtimeEnvironmentId: ownerRuntimeEnvironmentId }
          : {}),
        startup: opts?.startup,
        agent: isTuiAgent(opts?.agent) ? opts.agent : null
      })
    recordShownTabFocus(useAppStore.getState(), workspaceKey, false)
    return { primaryTabId, ...(startupAccepted ? { startupAccepted } : {}) }
  }

  const folderWorkspace = target.folderWorkspace
  const shouldGate =
    !opts?.startup &&
    !opts?.setup &&
    !opts?.backendStartupTerminalSpawned &&
    (workspaceHasSleepingAgentSessions(postActivationState, workspaceKey) ||
      (canInspectInventory &&
        shouldAutoCreateInitialTerminal(
          postActivationState.reconcileWorktreeTabModel(workspaceKey).renderableTabCount
        )))
  if (!shouldGate) {
    resumeSleepingAgentSessionsForWorktree(workspaceKey)
  } else {
    gateAndReseedEmptyWorkspace(workspaceKey, {
      callerProvidesSurface: opts?.providesInitialSurface === true,
      seedUserDefaultSurface,
      ...(opts?.executionHostId ? { executionHostId: opts.executionHostId } : {}),
      embeddedIn: homeKey
    })
  }
  const primaryTabId = shouldGate
    ? null
    : ensureFolderWorkspaceInitialTerminal(folderWorkspace, opts?.startup, providesInitialSurface, {
        seedUserDefaultSurface,
        setup: opts?.setup,
        backendStartupTerminalSpawned: opts?.backendStartupTerminalSpawned
      })
  if (opts?.providesInitialSurface !== true && !opts?.backendStartupTerminalSpawned) {
    const runtimeEnvironmentId =
      opts && 'runtimeEnvironmentId' in opts
        ? (opts.runtimeEnvironmentId ?? null)
        : getRuntimeEnvironmentIdForFolderWorkspace(
            postActivationState,
            folderWorkspace.id,
            opts?.executionHostId
          )
    ensureWebRuntimeWorktreeTerminalAfterWake(workspaceKey, {
      runtimeEnvironmentId,
      startup: opts?.startup,
      agent: isTuiAgent(opts?.agent) ? opts.agent : null
    })
  }
  recordShownTabFocus(useAppStore.getState(), workspaceKey, false)
  return { primaryTabId }
}
