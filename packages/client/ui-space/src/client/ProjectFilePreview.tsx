/** Authorized project bytes retain a download when a rich preview is unavailable or fails. */
import { useMemo, useState } from 'react'
import { FileTypeIcon, Modal } from '@moonweaveai/dsh-client-ui-primitives'
import type { PropsRenderFactories } from '@moonweaveai/dsh-client-ui-slots'
import type { SpaceBodyValue } from '@moonweaveai/dsh-api-space-controller/types'
import type { SpaceTranslate } from './SpacePage.tsx'
import css from './SpaceProjectWorkbench.module.css'

/**
 * Show supported document/media bytes and an explicit original-file fallback.
 * @param props - authorized original bytes, optional derived preview, filename and shared renderers.
 * @returns a rich preview or downloadable file details; scripts and executables are never launched.
 */
export function ProjectFilePreview({ body, name, nativeOpenAvailable = false, t, renderFactorySlot }: {
  readonly body: Extract<SpaceBodyValue, { kind: 'bytes' }>
  readonly name: string
  readonly nativeOpenAvailable?: boolean
  readonly t: SpaceTranslate
} & PropsRenderFactories) {
  const [expanded, setExpanded] = useState(false)
  const [failed, setFailed] = useState(false)
  const preview = body.preview ?? body
  const bytes = useMemo(() => Uint8Array.from(atob(preview.data), character => character.charCodeAt(0)), [preview.data])
  const src = `data:${preview.mediaType};base64,${preview.data}`
  const type = preview.mediaType
  const extension = name.split('.').at(-1)?.toLowerCase()
  const spreadsheet = extension === 'xlsx' || extension === 'xls' ? extension : null
  const supported = spreadsheet !== null || type === 'application/pdf' || /^(?:image|video|audio)\//u.test(type)
  const fail = (): void => { setFailed(true); setExpanded(false) }
  return <div className={css.viewer} data-project-file-preview={failed ? 'failed' : supported ? 'rich' : 'download'}>
    <div className={css.download}>
      <a download={name} href={`data:application/octet-stream;base64,${body.data}`}>
        <FileTypeIcon path={name} size={16} />{t('file.download')}
      </a>
    </div>
    {body.previewError === undefined ? null : <p role="alert" className={css.error}>{body.previewError}</p>}
    {failed || !supported ? <div className={css.empty}>
      <FileTypeIcon path={name} size={48} /><p className={css.fileName}>{name}</p>
      <p role={failed ? 'alert' : undefined}>{t(failed
        ? nativeOpenAvailable ? 'project.filePreviewFailedNative' : 'project.filePreviewFailed'
        : nativeOpenAvailable ? 'project.fileNoPreviewNative' : 'project.fileNoPreview')}</p>
    </div> : spreadsheet !== null ? <div className={css.spreadsheet}>{renderFactorySlot('document.spreadsheet', {
      data: bytes, format: spreadsheet,
    })}</div> : type === 'application/pdf' ? <iframe title={name} src={src} className={css.pdf} onError={fail} />
      : type.startsWith('image/') ? <>
        <Modal open={expanded} onClose={() => { setExpanded(false) }} title={name} closeLabel={t('confirm.cancel')}>
          <img alt={name} src={src} onError={fail} />
        </Modal>
        <button type="button" className={css.image} aria-label={t('editor.imageExpand')} onClick={() => { setExpanded(true) }}>
          <img alt={name} src={src} onError={fail} />
        </button>
      </> : type.startsWith('video/') ? <video controls preload="metadata" src={src} aria-label={name} onError={fail} />
        : <div className={css.audio}><FileTypeIcon path={name} size={48} /><p>{name}</p>
          <audio controls preload="metadata" src={src} aria-label={name} onError={fail} />
        </div>}
  </div>
}
