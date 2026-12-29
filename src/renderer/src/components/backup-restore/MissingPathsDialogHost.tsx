import type React from 'react'
import { useCallback, useEffect, useState } from 'react'
import { AlertTriangle, FolderOpen, Loader2, RefreshCw } from 'lucide-react'
import type {
  BackupMissingPathEntry,
  BackupMissingPathsResult,
  BackupRelocatePathResult
} from '../../../../shared/backup-restore/backup-restore-contract'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { DialogCancel } from '@/components/ui/dialog-parts'
import { useMountedRef } from '@/hooks/useMountedRef'
import { useTranslate } from '@/i18n/use-translate'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { OPEN_MISSING_PATHS_DIALOG_EVENT } from './missing-paths-events'

function messageOf(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause)
}

function entryKey(entry: BackupMissingPathEntry): string {
  return `${entry.kind}:${entry.hostId ?? ''}:${entry.id}`
}

export function MissingPathsDialogHost(): React.JSX.Element | null {
  const t = useTranslate()
  const mountedRef = useMountedRef()
  const [entries, setEntries] = useState<BackupMissingPathEntry[]>([])
  const [open, setOpen] = useState(false)
  const [checking, setChecking] = useState(true)
  const [relocatingKey, setRelocatingKey] = useState<string | null>(null)
  const [relocatedCount, setRelocatedCount] = useState(0)
  const [error, setError] = useState<string | null>(null)
  const [relaunching, setRelaunching] = useState(false)
  const [restartFailed, setRestartFailed] = useState(false)

  const checkMissingPaths = useCallback(
    async (options: { showWhenFound: boolean }): Promise<void> => {
      if (mountedRef.current) {
        setChecking(true)
      }
      try {
        const result = await callRuntimeRpc<BackupMissingPathsResult>(
          { kind: 'local' },
          'backupRestore.missingPaths',
          null
        )
        if (!mountedRef.current) {
          return
        }
        setEntries(result.entries)
        if (result.entries.length > 0 && options.showWhenFound) {
          setOpen(true)
        }
      } catch {
        // Missing-path checks are a prompt, not a startup blocker.
      } finally {
        if (mountedRef.current) {
          setChecking(false)
        }
      }
    },
    [mountedRef]
  )

  useEffect(() => {
    void checkMissingPaths({ showWhenFound: true })
  }, [checkMissingPaths])

  useEffect(() => {
    const handleOpen = () => {
      void checkMissingPaths({ showWhenFound: true })
      setOpen(true)
      setError(null)
    }
    window.addEventListener(OPEN_MISSING_PATHS_DIALOG_EVENT, handleOpen)
    return () => window.removeEventListener(OPEN_MISSING_PATHS_DIALOG_EVENT, handleOpen)
  }, [checkMissingPaths])

  const handlePickFolder = async (entry: BackupMissingPathEntry): Promise<void> => {
    if (relocatingKey) {
      return
    }
    setError(null)
    let picked: string | null = null
    try {
      picked = await window.api.repos.pickFolder()
    } catch (cause) {
      if (mountedRef.current) {
        setError(messageOf(cause))
      }
      return
    }
    if (!picked) {
      return
    }
    const key = entryKey(entry)
    setRelocatingKey(key)
    try {
      await callRuntimeRpc<BackupRelocatePathResult>(
        { kind: 'local' },
        'backupRestore.relocatePath',
        {
          kind: entry.kind,
          id: entry.id,
          ...(entry.hostId ? { hostId: entry.hostId } : {}),
          path: picked
        }
      )
      if (mountedRef.current) {
        setEntries((current) => current.filter((candidate) => entryKey(candidate) !== key))
        setRelocatedCount((count) => count + 1)
      }
    } catch (cause) {
      if (mountedRef.current) {
        setError(
          `${t('settings.general.backupRestore.relocateFailed', 'Could not relocate this folder.')} ${messageOf(cause)}`
        )
      }
    } finally {
      if (mountedRef.current) {
        setRelocatingKey(null)
      }
    }
  }

  const handleReload = async (): Promise<void> => {
    if (relaunching) {
      return
    }
    setRelaunching(true)
    setRestartFailed(false)
    try {
      await window.api.app.relaunch()
    } catch {
      if (mountedRef.current) {
        setRelaunching(false)
        setRestartFailed(true)
      }
    }
  }

  if (!open && !checking && entries.length === 0) {
    return null
  }

  const busy = relocatingKey !== null || relaunching
  const showDialog = open && (!checking || entries.length > 0 || relocatedCount > 0)

  return (
    <Dialog
      open={showDialog}
      onOpenChange={(nextOpen) => {
        if (!nextOpen && !busy) {
          setOpen(false)
          setError(null)
          setRestartFailed(false)
        }
      }}
    >
      <DialogContent size="form" busy={busy} initialFocus="cancel" scrollable>
        <DialogHeader>
          <DialogTitle>
            {t(
              'settings.general.backupRestore.missingPathsTitle',
              'Some folders on this computer could not be found'
            )}
          </DialogTitle>
          <DialogDescription>
            {t(
              'settings.general.backupRestore.missingPathsDescription',
              'Workspaces or projects restored from another computer point to folders that are not on this machine. Choose where each folder is now, then reload Orca so workspaces, sessions and attachments load again. Your data has not been deleted.'
            )}
          </DialogDescription>
        </DialogHeader>
        {entries.length === 0 ? (
          <p className="text-[13px] text-muted-foreground">
            {t(
              'settings.general.backupRestore.missingPathsAllRelocated',
              'All folders are in place. Reload Orca to load your workspaces, sessions and attachments.'
            )}
          </p>
        ) : (
          <ul className="space-y-2">
            {entries.map((entry) => {
              const key = entryKey(entry)
              const relocating = relocatingKey === key
              return (
                <li
                  key={key}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border px-3 py-2"
                >
                  <div className="min-w-0 flex-1 space-y-0.5">
                    <p className="flex flex-wrap items-center gap-1.5 text-[13px] font-medium text-foreground">
                      <AlertTriangle className="size-3.5 shrink-0 text-status-warning-text" />
                      <span>{entry.name}</span>
                      <span className="text-xs font-normal text-muted-foreground">
                        {entry.kind === 'folderWorkspace'
                          ? t(
                              'settings.general.backupRestore.missingPathsKindWorkspace',
                              'Workspace'
                            )
                          : t('settings.general.backupRestore.missingPathsKindProject', 'Project')}
                      </span>
                    </p>
                    <p className="font-mono text-2xs break-all text-muted-foreground">
                      {entry.path}
                    </p>
                  </div>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    className="h-7 shrink-0"
                    disabled={busy}
                    onClick={() => void handlePickFolder(entry)}
                  >
                    {relocating ? (
                      <Loader2 className="size-3.5 animate-spin" />
                    ) : (
                      <FolderOpen className="size-3.5" />
                    )}
                    {t('settings.general.backupRestore.missingPathsChooseFolder', 'Choose folder…')}
                  </Button>
                </li>
              )
            })}
          </ul>
        )}
        {error ? (
          <p role="alert" className="text-[13px] break-words text-destructive">
            {error}
          </p>
        ) : null}
        {restartFailed ? (
          <p role="alert" className="text-[13px] break-words text-destructive">
            {t(
              'settings.general.backupRestore.missingPathsReloadFailed',
              'Orca could not reload automatically. Quit Orca completely, then open it again.'
            )}
          </p>
        ) : null}
        <p className="text-xs text-muted-foreground">
          {t(
            'settings.general.backupRestore.missingPathsReloadHint',
            'Reload Orca after choosing folders to apply the new locations to workspaces, sessions and attachments.'
          )}
        </p>
        <DialogFooter>
          <DialogCancel disabled={busy}>
            {t('settings.general.backupRestore.missingPathsReloadLater', 'Later')}
          </DialogCancel>
          <Button type="button" size="sm" disabled={busy} onClick={() => void handleReload()}>
            {relaunching ? (
              <Loader2 className="size-3.5 animate-spin" />
            ) : (
              <RefreshCw className="size-3.5" />
            )}
            {relaunching
              ? t('settings.general.backupRestore.missingPathsReloading', 'Reloading…')
              : t('settings.general.backupRestore.missingPathsReloadNow', 'Reload Orca')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
