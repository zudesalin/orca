// A received image: fetched through the main process (which holds the token), shown as a thumbnail that opens full size.
import { useEffect, useState } from 'react'
import { ExpandableMarkdownImage } from '@/components/comment-markdown/MarkdownImageLightbox'
import { WECOM_COPY } from './wecom-copy'

// The panel re-renders every poll; keep loaded images so a conversation does not refetch them.
const MAX_CACHED_IMAGES = 30
const fileNameToDataUrlRequestMap = new Map<string, Promise<string | null>>()

function loadWecomImage(fileName: string): Promise<string | null> {
  const cachedRequest = fileNameToDataUrlRequestMap.get(fileName)
  if (cachedRequest) {
    return cachedRequest
  }
  const request = window.api.wecomDrafts
    .image({ fileName })
    .then((result) => (result.ok ? result.data : null))
    .catch(() => null)
    .then((dataUrl) => {
      if (dataUrl === null) {
        // A failure is not remembered: the service may come back.
        fileNameToDataUrlRequestMap.delete(fileName)
      }
      return dataUrl
    })
  fileNameToDataUrlRequestMap.set(fileName, request)
  if (fileNameToDataUrlRequestMap.size > MAX_CACHED_IMAGES) {
    const oldestFileName = fileNameToDataUrlRequestMap.keys().next().value
    if (oldestFileName !== undefined) {
      fileNameToDataUrlRequestMap.delete(oldestFileName)
    }
  }
  return request
}

export function WecomMessageImage({ fileName }: { fileName: string }): React.JSX.Element {
  const [loaded, setLoaded] = useState<{ fileName: string; dataUrl: string | null } | null>(null)
  useEffect(() => {
    let isCurrent = true
    void loadWecomImage(fileName).then((dataUrl) => {
      if (isCurrent) {
        setLoaded({ fileName, dataUrl })
      }
    })
    return () => {
      isCurrent = false
    }
  }, [fileName])

  if (loaded?.fileName !== fileName) {
    return (
      <div
        aria-label={WECOM_COPY.imageLoading}
        className="h-24 w-32 animate-pulse rounded-md bg-foreground/10"
      />
    )
  }
  if (loaded.dataUrl === null) {
    return <div className="text-2xs text-muted-foreground">{WECOM_COPY.imageUnavailable}</div>
  }
  return (
    <ExpandableMarkdownImage
      src={loaded.dataUrl}
      alt={WECOM_COPY.image}
      triggerLabel={WECOM_COPY.viewFullImage}
      triggerClassName="my-0"
      className="max-h-48 max-w-full rounded-md object-contain"
    />
  )
}
