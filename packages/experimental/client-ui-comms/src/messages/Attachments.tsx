/** Cards of the files stored on a message. A card reads its file only when the member asks for it. */

import { createContext, useContext, useEffect, useRef, useState } from 'react'
import { FileTypeIcon, ImageLightbox, fileSizeText } from '@moonweaveai/orsus-client-ui-primitives'
import { failureText } from './failure.ts'
import type { ActOutcome, MessagesT } from './types.ts'
import css from './Messages.module.css'

/** Reads the bytes of one attachment of one message. */
export type ReadAttachment = (messageId: string, attachmentId: string) => Promise<ActOutcome>

/** The page's attachment reader; cards without one only describe their file. */
export const AttachmentReader = createContext<ReadAttachment | undefined>(undefined)

/** One file as a message lists it. */
export interface AttachmentItem {
  /** Id within the message; absent when the message only names the file. */
  readonly id?: string | undefined
  readonly name: string
  readonly mediaType?: string | undefined
  readonly size: number
}

/** Raster types an `<img>` shows. Every other type, SVG and HTML included, is only ever downloaded. */
const IMAGE_TYPES: ReadonlySet<string> = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/avif', 'image/bmp'])

/**
 * A byte count with a space before its unit.
 * @param bytes - the size.
 * @returns for example `4 KB`.
 */
export function formatBytesSpaced(bytes: number): string {
  return fileSizeText(bytes).replace(/(?=[KMGT]?B$)/, ' ')
}

function bytesOf(value: unknown): Uint8Array<ArrayBuffer> | undefined {
  if (value === null || typeof value !== 'object' || !('data' in value) || typeof value.data !== 'string') return undefined
  try {
    const binary = atob(value.data)
    const bytes = new Uint8Array(binary.length)
    for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index)
    return bytes
  } catch (failure) {
    void failure // InvalidCharacterError: the stored data is not base64, reported as an unreadable file.
    return undefined
  }
}

function save(bytes: Uint8Array<ArrayBuffer>, name: string): void {
  // The generic type keeps the browser from ever rendering another member's file in this origin.
  const url = URL.createObjectURL(new Blob([bytes], { type: 'application/octet-stream' }))
  const link = document.createElement('a')
  link.href = url
  link.download = name
  link.click()
  setTimeout(() => { URL.revokeObjectURL(url) }, 0)
}

/**
 * Card of one attached file: opens a raster image in the lightbox and downloads any other file.
 * @param props - translate, the message holding the file, and the file.
 * @returns the card, with its failure beside it.
 */
export function AttachmentCard({ t, messageId, file }: {
  readonly t: MessagesT
  readonly messageId: string
  readonly file: AttachmentItem
}) {
  const read = useContext(AttachmentReader)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [image, setImage] = useState<string>()
  const alive = useRef(true)
  useEffect(() => {
    alive.current = true
    return () => { alive.current = false }
  }, [])
  useEffect(() => image === undefined ? undefined : () => { URL.revokeObjectURL(image) }, [image])
  const size = file.size > 0
    ? formatBytesSpaced(file.size)
    : file.mediaType !== undefined && file.mediaType !== '' && file.mediaType !== 'application/octet-stream'
      ? file.mediaType
      : ''
  const meta = busy ? t('attachmentOpening') : size
  const body = (
    <>
      <span className={css.attachmentIcon}>
        <FileTypeIcon path={file.name} size={20} />
      </span>
      <span className={css.attachmentInfo}>
        <span className={css.attachmentName}>{file.name}</span>
        {meta !== '' && <span className={css.attachmentMeta}>{meta}</span>}
      </span>
    </>
  )
  const id = file.id
  if (read === undefined || id === undefined) {
    return <div className={css.attachmentCard} data-attachment-card="">{body}</div>
  }
  const viewable = IMAGE_TYPES.has(file.mediaType ?? '')
  const open = async (): Promise<void> => {
    setBusy(true)
    setError('')
    const outcome = await read(messageId, id)
    if (!alive.current) return
    setBusy(false)
    if (!outcome.ok) {
      const gone = outcome.reason.key === 'message.not-found' || outcome.reason.key === 'message.gone'
      setError(gone ? t('attachmentGone') : failureText(t, outcome))
      return
    }
    const bytes = bytesOf(outcome.value)
    if (bytes === undefined) setError(t('attachmentOpenFailed'))
    else if (viewable) setImage(URL.createObjectURL(new Blob([bytes], { type: file.mediaType ?? '' })))
    else save(bytes, file.name)
  }
  return (
    <div className={css.attachmentItem}>
      <button type="button" className={css.attachmentCard} data-attachment-card="" disabled={busy} aria-busy={busy}
        aria-label={t(viewable ? 'attachmentView' : 'attachmentDownload', { name: file.name })}
        onClick={() => {
          void open().catch((failure: unknown) => {
            void failure // The read or the browser download threw; the card reports it and stays usable.
            setBusy(false)
            setError(t('attachmentOpenFailed'))
          })
        }}>
        {body}
      </button>
      {error !== '' && <span className={css.attachmentError} role="alert">{error}</span>}
      {image !== undefined && (
        <ImageLightbox src={image} alt={file.name} labels={{ dialog: t('attachmentPreview'), close: t('close') }}
          onClose={() => { setImage(undefined) }} />
      )}
    </div>
  )
}
