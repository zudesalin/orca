// Validation for images attached to a WeCom reply before they are sent to the listener.
import {
  WECOM_SEND_IMAGE_DATA_URL_PATTERN,
  WECOM_SEND_MAX_IMAGES,
  WECOM_SEND_MAX_IMAGE_BYTES
} from '../../../../shared/wecom/wecom-drafts-contract'

export { WECOM_SEND_MAX_IMAGES }

export function outboundImageError(dataUrl: string): 'type' | 'size' | null {
  if (!WECOM_SEND_IMAGE_DATA_URL_PATTERN.test(dataUrl)) {
    return 'type'
  }
  const base64 = dataUrl.slice(dataUrl.indexOf(',') + 1).replace(/\s+/g, '')
  const padding = base64.endsWith('==') ? 2 : base64.endsWith('=') ? 1 : 0
  const bytes = Math.floor((base64.length * 3) / 4) - padding
  if (bytes <= 0) {
    return 'type'
  }
  return bytes > WECOM_SEND_MAX_IMAGE_BYTES ? 'size' : null
}

export async function readFileAsDataUrl(file: File): Promise<string> {
  return await new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        resolve(reader.result)
      } else {
        reject(new Error('not a data URL'))
      }
    }
    reader.onerror = () => reject(reader.error ?? new Error('read failed'))
    reader.readAsDataURL(file)
  })
}

export type WecomOutboundImageEntry = { key: string; dataUrl: string; index: number }

export function buildOutboundImageEntries(images: readonly string[]): WecomOutboundImageEntry[] {
  const occurrences = new Map<string, number>()
  return images.map((dataUrl, index) => {
    const occurrence = (occurrences.get(dataUrl) ?? 0) + 1
    occurrences.set(dataUrl, occurrence)
    const key = `${dataUrl.length}:${dataUrl.slice(0, 48)}:${dataUrl.slice(-48)}:${occurrence}`
    return { key, dataUrl, index }
  })
}

export async function attachOutboundImageFiles(options: {
  files: FileList | null
  addImage: (dataUrl: string) => boolean
  onReadFailed: () => void
  resetInput: () => void
}): Promise<void> {
  if (!options.files || options.files.length === 0) {
    return
  }
  try {
    for (const file of Array.from(options.files)) {
      let dataUrl: string
      try {
        dataUrl = await readFileAsDataUrl(file)
      } catch {
        options.onReadFailed()
        break
      }
      if (!options.addImage(dataUrl)) {
        break
      }
    }
  } finally {
    options.resetInput()
  }
}
