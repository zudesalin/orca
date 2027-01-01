import { useTranslate } from '@/i18n/use-translate'
import { useBotsEnabled } from '@/lib/bot-catalog'
import { useFocusedChatWorkers } from '@/lib/focused-chat-workers'
import { useOpensAgentAt } from '@/lib/bots/use-bot-member-limit'
import { openOrchestrationWorker } from '@/lib/open-orchestration-worker'
import { ensureBotWorkerTabInChatHome } from '@/lib/workspace/activation/bot-worker-chat-tab'
import { canStopOrchestrationWorker } from '@/lib/stop-orchestration-worker'
import { sessionWorkerLook } from '@/lib/orchestration-session-worker-status'
import { findWorktreeById } from '@/store/github/refresh/worktree-refresh'
import { useAppStore } from '@/store'
import {
  sessionWorkerIsRunning,
  sessionWorkerNeverStarted,
  type OrchestrationSessionWorker
} from '#shared/orchestration-session-workers'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import { ActivitySection, workersHeading } from './ActivitySection'
import { WorkerActivityRow } from './WorkerActivityRow'
import { handToBotWorkerDetails, openWorkerHandToBot } from '../hand-to-bot/hand-to-bot-open'

/** The focused chat's workers: open ones (counted only while working), then those that ended; all under "Workers" once none is open. */
export function ChatWorkersActivity(): React.JSX.Element | null {
  const t = useTranslate()
  const { tab, target, workers } = useFocusedChatWorkers(true)
  const opensAt = useOpensAgentAt(tab?.worktreeId ?? null)
  if (!tab || workers.length === 0) {
    return null
  }
  const chatName = tab.customLabel ?? tab.label
  const origin = t('bots.activity.startedIn', 'Started in {{name}}', { name: chatName })
  const running = workers.filter(sessionWorkerIsRunning)
  const ended = workers.filter((worker) => !sessionWorkerIsRunning(worker))
  const row = (worker: OrchestrationSessionWorker): React.JSX.Element => (
    <ChatWorkerRow
      key={worker.dispatchId}
      worker={worker}
      target={target}
      origin={origin}
      chatName={chatName}
      onOpen={
        sessionWorkerNeverStarted(worker) ||
        !opensAt({ worktreeId: worker.worktreeId, sessionId: worker.chatSessionId })
          ? undefined
          : () => {
              const openInHome = () => {
                if (worker.worktreeId) {
                  ensureBotWorkerTabInChatHome(tab.entityId, worker.worktreeId)
                }
              }
              openInHome()
              void Promise.resolve(openOrchestrationWorker(worker, target)).then(
                openInHome,
                openInHome
              )
            }
      }
    />
  )
  return (
    <div className="scrollbar-sleek flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-2 py-3">
      {running.length > 0 ? (
        <>
          <ActivitySection
            title={workersHeading(
              running.filter((worker) => sessionWorkerLook(worker).group === 'working').length
            )}
          >
            {running.map(row)}
          </ActivitySection>
          {ended.length > 0 ? (
            <ActivitySection title={t('bots.activity.completed', 'Completed')}>
              {ended.map(row)}
            </ActivitySection>
          ) : null}
        </>
      ) : (
        <ActivitySection title={workersHeading(0)}>{ended.map(row)}</ActivitySection>
      )}
    </div>
  )
}

function ChatWorkerRow({
  worker,
  target,
  origin,
  chatName,
  onOpen
}: {
  worker: OrchestrationSessionWorker
  target: RuntimeClientTarget
  origin: string
  chatName: string
  onOpen?: () => void
}): React.JSX.Element {
  const botsEnabled = useBotsEnabled()
  const worktree = useAppStore((state) =>
    worker.worktreeId ? (findWorktreeById(state, worker.worktreeId) ?? null) : null
  )
  const onHandToBot =
    botsEnabled && worktree
      ? () =>
          openWorkerHandToBot(
            worktree,
            handToBotWorkerDetails({
              dispatchId: worker.dispatchId,
              title: worker.title,
              agent: worker.agent,
              state: worker.state,
              branch: worktree.branch,
              progress: worker.progressNote,
              summary: worker.summary
            })
          )
      : undefined
  return (
    <WorkerActivityRow
      dispatchId={worker.dispatchId}
      title={worker.title}
      dot={null}
      running={sessionWorkerIsRunning(worker)}
      origin={origin}
      coordinator={chatName}
      workspaceId={worker.worktreeId}
      worker={worker}
      canStop={canStopOrchestrationWorker(target)}
      target={target}
      onHandToBot={onHandToBot}
      onOpen={onOpen}
    />
  )
}
