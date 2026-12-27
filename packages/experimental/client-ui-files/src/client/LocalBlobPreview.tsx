/** Local binary previews use browser decoders and never send original bytes to a workspace. */
import { useEffect, useState } from 'react'
import { classifyFilePreview, OfficePreviewBody } from './FilePeek.tsx'
import { localOffice } from './local-office.ts'
import { useT, type FileOfficePreview } from './runtime.tsx'
import css from './LocalFileEditor.module.css'

function kindOf(name: string, type: string) {
  const kind = classifyFilePreview(name)
  if (kind === 'image' || kind === 'audio' || kind === 'video' || kind === 'pdf' || kind === 'office') return kind
  if (kind !== 'binary') return undefined
  if (type.startsWith('image/')) return 'image'
  if (type.startsWith('audio/')) return 'audio'
  if (type.startsWith('video/')) return 'video'
  return type === 'application/pdf' ? 'pdf' : undefined
}

/**
 * Check the file type against the supported local viewers.
 * @param name - Original basename including its extension.
 * @param type - MIME type, or an empty string for unknown types.
 * @returns Whether this file has a local binary viewer.
 */
export function canPreviewBlob(name: string, type: string): boolean {
  return kindOf(name, type) !== undefined
}

type Content = { blob: Blob; name: string; url?: string; office?: FileOfficePreview }

/**
 * Display the selected media or office document inside the editor group.
 * @param props - A user-selected file or bytes already read from its authorized mount.
 * @returns A read-only viewer that releases its object URL on replacement or dismissal.
 */
export function LocalBlobPreview({ blob, name }: { blob: Blob; name: string }) {
  const t = useT()
  const [content, setContent] = useState<Content>()
  const kind = kindOf(name, blob.type)
  useEffect(() => {
    let active = true
    let url: string | undefined
    const load = async () => {
      if (!kind) return { blob, name }
      if (kind === 'office') return { blob, name, office: await localOffice(blob, name) }
      // Never navigate an app-origin frame to caller-supplied HTML or SVG.
      if (kind === 'pdf' && await blob.slice(0, 5).text() !== '%PDF-') return { blob, name }
      if (!active) return { blob, name }
      const source = kind === 'pdf' ? blob.slice(0, blob.size, 'application/pdf')
        : kind === 'image' && /\.svg$/i.test(name) ? blob.slice(0, blob.size, 'image/svg+xml') : blob
      url = URL.createObjectURL(source)
      return { blob, name, url }
    }
    void load().then((value) => { if (active) setContent(value) }, () => { if (active) setContent({ blob, name }) })
    return () => {
      active = false
      if (url !== undefined) URL.revokeObjectURL(url)
    }
  }, [blob, name, kind])
  if (content?.blob !== blob || content.name !== name) return <div role="status">{t('editor.loading')}</div>
  if (content.office) return <div className={css.office}><OfficePreviewBody preview={content.office} t={t} /></div>
  const failed = () => { setContent({ blob, name }) }
  if (!content.url) return <div role="alert">{t(kind === 'image' ? 'peek.imageUnavailable'
    : kind === 'audio' || kind === 'video' ? 'peek.mediaFailed' : 'peek.binaryUnavailable')}</div>
  if (kind === 'image') return <img className={css.media} src={content.url} alt={name} onError={failed} />
  if (kind === 'audio') return <audio className={css.media} controls preload="metadata" aria-label={name} src={content.url} onError={failed} />
  if (kind === 'video') return <video className={css.media} controls preload="metadata" aria-label={name} src={content.url} onError={failed} />
  return <iframe className={css.pdf} title={name} src={content.url} onError={failed} />
}
