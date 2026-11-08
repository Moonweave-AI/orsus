/** User-initiated original-file downloads use disk streaming or a bounded browser buffer. */
import { useEffect, useRef, useState } from 'react'
import { Button } from '@moonweaveai/dsh-client-ui-primitives'
import { bytesToBase64 } from '@moonweaveai/dsh-util-crypto'
import type { SpaceProjectDownloadFrame } from '@moonweaveai/dsh-api-space-controller/types'
import type { SpaceTranslate } from './SpacePage.tsx'
import css from './SpaceProjectWorkbench.module.css'

interface SaveTarget {
  createWritable(): Promise<{
    write(bytes: Uint8Array<ArrayBuffer>): Promise<void>
    close(): Promise<void>
    abort(): Promise<void>
  }>
}
interface SaveWindow extends Window {
  showSaveFilePicker?: (options: { suggestedName: string }) => Promise<SaveTarget>
}
class DownloadMemoryLimitError extends Error {}

const FRAME_BYTES = 64 * 1024

/**
 * Transfer a file after a deliberate gesture and commit the destination only after verified completion.
 * @param props - filename, current authorized transfer and localized copy.
 * @returns a download/cancel control and a visible operation failure.
 */
export function ProjectFileDownload({ name, open, t }: {
  readonly name: string
  readonly open: (signal: AbortSignal) => AsyncIterable<SpaceProjectDownloadFrame>
  readonly t: SpaceTranslate
}) {
  const current = useRef<AbortController | null>(null)
  const url = useRef<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<'failed' | 'too-large' | null>(null)
  useEffect(() => () => {
    current.current?.abort()
    if (url.current !== null) URL.revokeObjectURL(url.current)
  }, [])
  const download = async (): Promise<void> => {
    if (current.current !== null) return
    const abort = new AbortController()
    current.current = abort
    setBusy(true); setError(null)
    let writer: Awaited<ReturnType<SaveTarget['createWritable']>> | undefined
    try {
      const target: SaveWindow = window
      // The browser picker must be called before awaiting a Host response, while the click is active.
      const selected = await target.showSaveFilePicker?.({ suggestedName: name })
      abort.signal.throwIfAborted()
      writer = await selected?.createWritable()
      const parts: ArrayBuffer[] = []
      let size = 0, limit = 0, complete = false
      for await (const frame of open(abort.signal)) {
        abort.signal.throwIfAborted()
        if (frame.kind === 'start') {
          limit = frame.memoryLimit
          if (writer === undefined && frame.byteSize > limit) throw new DownloadMemoryLimitError()
        } else if (frame.kind === 'data') {
          if (frame.data.length > Math.ceil(FRAME_BYTES / 3) * 4) throw new Error('Project download frame exceeded its limit')
          const bytes = Uint8Array.from(atob(frame.data), character => character.charCodeAt(0))
          if (bytes.byteLength > FRAME_BYTES || bytesToBase64(bytes) !== frame.data) throw new Error('Invalid project download frame')
          if (writer !== undefined) await writer.write(bytes)
          else {
            size += bytes.byteLength
            if (size > limit) throw new DownloadMemoryLimitError()
            parts.push(bytes.buffer)
          }
        } else complete = true
      }
      abort.signal.throwIfAborted()
      if (!complete) throw new Error('Project download was interrupted')
      if (writer !== undefined) { await writer.close(); writer = undefined }
      else {
        if (url.current !== null) URL.revokeObjectURL(url.current)
        url.current = URL.createObjectURL(new Blob(parts, { type: 'application/octet-stream' }))
        const link = document.createElement('a')
        link.href = url.current; link.download = name; link.click()
      }
    } catch (failure) {
      if (!abort.signal.aborted && !(failure instanceof DOMException && failure.name === 'AbortError')) {
        setError(failure instanceof DownloadMemoryLimitError ? 'too-large' : 'failed')
      }
    } finally {
      if (writer !== undefined) {
        try { await writer.abort() }
        catch (failure) { console.error('Project download destination could not be aborted', failure) }
      }
      if (current.current === abort) current.current = null
      if (!abort.signal.aborted) setBusy(false)
    }
  }
  return <div>
    <div className={css.download}>
      {busy ? <Button size="sm" variant="ghost" onClick={() => { current.current?.abort(); setBusy(false) }}>
        {t('confirm.cancel')}
      </Button> : <Button size="sm" variant="ghost" onClick={() => { void download() }}>{t('file.download')}</Button>}
    </div>
    {error === null ? null : <p role="alert" className={css.error}>
      {t(error === 'too-large' ? 'project.fileDownloadMemoryLimit' : 'project.fileDownloadFailed')}
    </p>}
  </div>
}
