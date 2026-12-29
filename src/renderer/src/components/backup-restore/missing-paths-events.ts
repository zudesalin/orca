export const OPEN_MISSING_PATHS_DIALOG_EVENT = 'orca:open-missing-paths-dialog'

export function requestOpenMissingPathsDialog(): void {
  window.dispatchEvent(new Event(OPEN_MISSING_PATHS_DIALOG_EVENT))
}
