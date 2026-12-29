import { uiDateTimeFormat } from '@/i18n/ui-intl-formatters'

export function formatBackupMoment(value: string | number): string {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) {
    return String(value)
  }
  try {
    return uiDateTimeFormat({ dateStyle: 'medium', timeStyle: 'medium' }).format(date)
  } catch {
    return date.toISOString()
  }
}
