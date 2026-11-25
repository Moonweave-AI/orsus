/** Preview or download a file stored with one channel message. */
import { useEffect, useState } from 'react'
import { Button, IconDownloadOutlineRegular, IconPaperclipOutlineRegular, Sheet } from '@moonweaveai/dsh-client-ui-primitives'
import { failureNotice, type Notice, type SpaceChatTranslate } from './model.ts'
import type { SpaceChatPort } from './port.ts'
import type { ChatAttachmentView } from './types.ts'
import css from './SpaceChat.module.css'

interface Props {
  readonly channelId: string
  readonly messageId: string
  readonly files: readonly ChatAttachmentView[]
  readonly port: Pick<SpaceChatPort, 'getAttachment'>
  readonly accessSignal: AbortSignal | undefined
  readonly t: SpaceChatTranslate
}

const imageTypes = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/avif', 'image/bmp'])

/**
 * Show file metadata and fetch file bytes only for the selected attachment.
 * @param props - Authorized channel, message, and retained file metadata.
 * @returns Download rows and the currently selected preview.
 */
export function MessageAttachments({ channelId, messageId, files, port, accessSignal, t }: Props) {
  const [selected, setSelected] = useState<ChatAttachmentView>()
  const [view, setView] = useState<
    | { readonly id: string; readonly url: string; readonly name: string; readonly image: boolean }
    | { readonly id: string; readonly problem: Notice }
  >()
  useEffect(() => {
    if (selected === undefined) return
    const request = new AbortController()
    const signal = accessSignal === undefined ? request.signal : AbortSignal.any([request.signal, accessSignal])
    if (signal.aborted) return
    let url: string | undefined
    const revoke = () => {
      if (url === undefined) return
      URL.revokeObjectURL(url)
      url = undefined
    }
    const closeOnRevocation = () => {
      revoke()
      setSelected(undefined)
      setView(undefined)
    }
    accessSignal?.addEventListener('abort', closeOnRevocation, { once: true })
    const fail = (problem: Notice): void => { if (!signal.aborted) setView({ id: selected.id, problem }) }
    void port.getAttachment({ channelId, messageId, attachmentId: selected.id }, signal).then((response) => {
      if (signal.aborted) return
      if (!response.ok) { fail(failureNotice(response.error)); return }
      const { fileName, mediaType, data } = response.value
      const image = imageTypes.has(mediaType)
      const bytes = Uint8Array.from(atob(data), character => character.charCodeAt(0))
      url = URL.createObjectURL(new Blob([bytes], { type: image ? mediaType : 'application/octet-stream' }))
      setView({ id: selected.id, url, name: fileName, image })
    }).catch(() => { fail({ key: 'composer.filesFailed' }) })
    return () => {
      accessSignal?.removeEventListener('abort', closeOnRevocation)
      request.abort()
      revoke()
    }
  }, [accessSignal, channelId, messageId, port, selected])

  return <>
    <ul className={css.messageAttachments} aria-label={t('composer.attachments')}>
      {files.map(file => <li key={file.id}>
        <Button variant="ghost" size="sm" icon={<IconPaperclipOutlineRegular size={14} />}
          aria-label={t('composer.openAttachment', { name: file.fileName })}
          onClick={() => { setView(undefined); setSelected(file) }}>{file.fileName}</Button>
      </li>)}
    </ul>
    {selected !== undefined && <Sheet open title={selected.fileName} closeLabel={t('composer.closeAttachment')} onClose={() => { setSelected(undefined); setView(undefined) }}>
      <div className={css.attachmentPreview}>
        {view?.id !== selected.id ? <p role="status">{t('page.loading')}</p> : 'problem' in view ?
          <p role="alert" className={css.problem}>{t(view.problem.key, view.problem.params)}</p> : <>
            {view.image && <img src={view.url} alt={view.name} />}
            <a href={view.url} download={view.name}><IconDownloadOutlineRegular size={14} />{t('composer.downloadAttachment', { name: view.name })}</a>
          </>}
      </div>
    </Sheet>}
  </>
}
