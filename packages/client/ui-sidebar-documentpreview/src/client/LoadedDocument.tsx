/** Preview authorized content without retaining or creating a Session. */
import { useCallback, useMemo, useState, type CSSProperties, type ReactNode } from 'react'
import type { FactoryComponentPropsOf, PropsLocale } from '@moonweaveai/orsus-client-ui-slots'
import { EmptyState, Button, CodeBlock, IconDownloadOutlineRegular, IconPlusOutlineRegular, Tooltip, languageForPath } from '@moonweaveai/orsus-client-ui-primitives'
import { BasicHtmlFrame } from './html/HtmlBody.tsx'
import { decodeText } from './html/bytes.ts'
import { MarkdownContent } from './markdown/MarkdownBody.tsx'
import { LoadingIndicator } from './LoadingIndicator.tsx'
import { ZoomViewport, zoomSurfaceClass } from './zoom/ZoomViewport.tsx'
import type { ZoomPreference } from './zoom/types.ts'
import { LazyPdfContent } from './pdf/LazyPdfBody.tsx'
import css from './LoadedDocument.module.css'

const MIN_ZOOM_PERCENT = 60
const MAX_ZOOM_PERCENT = 200
const ZOOM_STEP_PERCENT = 20

function PdfViewContent({ data, signal, zoom, setZoom, t }: PropsLocale<'sidebarPdf'> & {
  readonly data: Uint8Array<ArrayBuffer>
  readonly signal: AbortSignal
  readonly zoom: number
  readonly setZoom: (zoom: number) => void
}): ReactNode {
  const [page, setPage] = useState(1)
  const setPreference = useCallback((preference: ZoomPreference): void => {
    if (preference.kind === 'fixed') setZoom(Math.round(preference.scale * 100))
  }, [setZoom])
  const loading = <LoadingIndicator label={t('loading')} />
  return <LazyPdfContent data={data} loading={loading} view={{ page, zoom: { kind: 'fixed', scale: zoom / 100 } }}
    signal={signal} pageVisible={setPage} setPreference={setPreference} t={t}
    ZoomViewport={ZoomViewport} zoomSurfaceClass={zoomSurfaceClass} scrollportRef={ignoreScrollport}
    zoomLimits={INLINE_ZOOM_LIMITS} paginated />
}

function ignoreScrollport(): void {
  // The embedded viewer owns scrolling and the Files explorer never drives it.
}

function loadedBytes(source: { readonly text: string } | { readonly data: string }): Uint8Array<ArrayBuffer> | undefined {
  try {
    if ('text' in source) return new TextEncoder().encode(source.text)
    return Uint8Array.from(atob(source.data), character => character.charCodeAt(0))
  } catch (_error: unknown) {
    // Invalid base64 surfaces as a preview failure with the download still available.
    return undefined
  }
}

function htmlText(data: Uint8Array<ArrayBuffer> | undefined): string | undefined {
  if (data === undefined) return undefined
  try {
    return decodeText(data)
  } catch (_error: unknown) {
    // Invalid UTF-8 is also rejected by the rendered HTML preview.
    return undefined
  }
}

const INLINE_ZOOM_LIMITS = { min: MIN_ZOOM_PERCENT / 100, max: MAX_ZOOM_PERCENT / 100 }
const RASTER_AND_SVG = /^image\/(?:avif|bmp|gif|jpeg|png|svg\+xml|webp|x-icon)$/u

function LogContent({ text }: { readonly text: string }) {
  return <pre className={css.log}><code>{text.split('\n').map((line, index) => <span key={index}
    className={css.logLine} data-level={/\bWARN\b/u.test(line) ? 'warn' : /\bOK\b/u.test(line) ? 'ok' : undefined}>
    <span aria-hidden="true">{index + 1}</span><span>{line}</span>
  </span>)}</code></pre>
}

/**
 * Choose the built-in presentation for a mounted file's original or converted content.
 * @param props - Authorized content already read by the caller and labels from the document registration.
 * @returns A preview, retaining the original download when a conversion fails.
 */
export function LoadedDocument({ path, file, signal, markdown, html, pdf, code, t, renderFactorySlot }: FactoryComponentPropsOf<'document.loaded'>): ReactNode {
  const source = file.kind === 'bytes' ? file.preview ?? file : file
  const mediaType = 'mediaType' in source ? source.mediaType.split(';')[0]?.toLowerCase() : undefined
  const name = path.split('/').at(-1) ?? path
  const suffix = name.includes('.') ? name.split('.').at(-1)?.toLowerCase() : undefined
  const formatLabel = suffix?.toUpperCase() || t('formatText')
  const format = suffix === 'csv' || suffix === 'tsv' || suffix === 'xlsx' || suffix === 'xls' ? suffix : undefined
  const isHtml = mediaType === 'text/html' || suffix === 'html' || suffix === 'htm'
  const isMarkdown = file.kind === 'text' && (suffix === 'md' || suffix === 'markdown')
  const isPdf = mediaType === 'application/pdf'
  const isImage = file.kind === 'bytes' && mediaType !== undefined && RASTER_AND_SVG.test(mediaType)
  const data = useMemo(() => {
    if (file.kind === 'unavailable' || (format === undefined && !isHtml && !isPdf)) return undefined
    return loadedBytes(file.kind === 'text' ? file : file.preview ?? file)
  }, [file, format, isHtml, isPdf])
  const [failedData, setFailedData] = useState<typeof source>()
  const [raw, setRaw] = useState(false)
  const [zoom, setZoom] = useState(100)
  const canToggleSource = isMarkdown || isHtml
  const canZoom = isMarkdown || isPdf || isImage
  const zoomStyle = { '--loaded-document-zoom': zoom / 100 } as CSSProperties
  const notice = (line: string) => <div role="alert">
    <EmptyState compact illustration="docs" title={t('noPreviewTitle')} body={line} />
  </div>
  const unavailable = notice(t(file.kind === 'bytes' && file.previewError !== undefined ? 'previewConversionFailed' : 'unsupportedFile'))
  let body: ReactNode = unavailable
  if (file.kind === 'unavailable') {
    body = notice(t(file.reason === 'too-large' ? 'previewTooLarge' : 'unsupportedFile'))
  } else if (data !== undefined && format !== undefined) {
    body = renderFactorySlot('document.spreadsheet', { data, format }, { fallback: unavailable })
  } else if (data !== undefined && isPdf) {
    body = <PdfViewContent data={data} signal={signal} zoom={zoom} setZoom={setZoom} t={pdf} />
  } else if (data !== undefined && isHtml && !raw) {
    body = <div className={css.html}><BasicHtmlFrame data={data} t={html} /></div>
  } else if (isMarkdown && !raw) {
    body = <div className={css.markdown} style={zoomStyle}><MarkdownContent text={file.text} t={markdown} /></div>
  } else if (isImage) {
    const image = file.preview ?? file
    body = failedData === source ? unavailable : <div className={css.image} style={zoomStyle}>
      <img alt={name} src={`data:${mediaType};base64,${image.data}`} onError={() => { setFailedData(source) }} />
    </div>
  } else {
    const text = file.kind === 'text' ? file.text : isHtml ? htmlText(data) : undefined
    if (text !== undefined) {
      body = suffix === 'log' ? <LogContent text={text} /> : <CodeBlock className={css.code} code={text} lang={raw ? undefined : languageForPath(path)}
        showHeader={false} lineNumbers copyLabel={code('copy')} copiedLabel={code('copied')} />
    }
  }

  return <div className={css.document}>
    <div className={css.toolbar}>
      <span className={css.path} title={path}>{path}</span>
      <span className={css.format} title={formatLabel}>{formatLabel}</span>
      {canToggleSource && <Button size="sm" onClick={() => { setRaw(value => !value) }}>{t(raw ? 'showPreview' : 'showSource')}</Button>}
      {canZoom && !raw && <div className={css.zoomControls} role="group" aria-label={pdf('zoomControls')}>
        <Tooltip label={pdf('zoomOut')}>
          <Button size="sm" className={css.iconButton} aria-label={pdf('zoomOut')} disabled={zoom <= MIN_ZOOM_PERCENT}
            onClick={() => { setZoom(value => Math.max(MIN_ZOOM_PERCENT, value - ZOOM_STEP_PERCENT)) }}><span aria-hidden="true">−</span></Button>
        </Tooltip>
        <span className={css.zoomValue}>{pdf('zoomValue', { percent: zoom })}</span>
        <Tooltip label={pdf('zoomIn')}>
          <Button size="sm" className={css.iconButton} aria-label={pdf('zoomIn')} disabled={zoom >= MAX_ZOOM_PERCENT}
            icon={<IconPlusOutlineRegular size={14} />}
            onClick={() => { setZoom(value => Math.min(MAX_ZOOM_PERCENT, value + ZOOM_STEP_PERCENT)) }} />
        </Tooltip>
      </div>}
      {file.kind === 'bytes' && <Tooltip label={t('downloadOriginal')}>
        <a className={css.download} aria-label={t('downloadOriginal')} download={name}
          href={`data:application/octet-stream;base64,${file.data}`}><IconDownloadOutlineRegular size={14} /></a>
      </Tooltip>}
    </div>
    <div className={css.body}>{body}</div>
  </div>
}
