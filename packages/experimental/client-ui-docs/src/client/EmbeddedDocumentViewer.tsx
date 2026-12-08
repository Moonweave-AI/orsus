/**
 * Inline document viewer for uploaded or linked PDFs, Office files (.docx, .xlsx, .pptx),
 * CSV/TSV tables, Markdown, JSON, and plain text. Renders a floating top-right hover toolbar,
 * floating bottom PDF page/zoom bar, and drag-to-resize width & height handles.
 * @module @moonweaveai/orsus-experimental-client-ui-docs/EmbeddedDocumentViewer
 */

import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import {
  ChevronLeft, ChevronRight, Download, ExternalLink, FileSpreadsheet, FileText, Loader2,
  Maximize2, Minus, Plus, Presentation,
} from 'lucide-react'
import { MarkdownText, defaultIntelligentMarkdownLabels } from '@moonweaveai/orsus-client-ui-primitives'
import type { DocsController } from './controller.ts'
import type { DocsT } from './locales.ts'
import type { DocumentAssetPreview } from './types.ts'
import css from './Docs.module.css'

/** Props of {@link EmbeddedDocumentViewer}. */
export interface EmbeddedDocumentViewerProps {
  /** Source URL, `orsus://doc_asset/<id>`, or `data:` URL. */
  readonly url: string
  /** Resolved browser-safe `data:` or HTTP(S) URL for PDF/iframe/download rendering. */
  readonly resolvedUrl: string
  /** Display filename. */
  readonly name: string
  /** Optional MIME media type. */
  readonly mime?: string
  /** Stored container height in pixels. */
  readonly height?: number
  /** Stored container width percentage (40..100). */
  readonly widthPct?: number
  /** Docs controller (or minimal asset preview bridge) for Host-side Office/CSV/text preview extraction. */
  readonly commands?: Pick<DocsController, 'previewDocAsset'> | undefined
  /** Bound translator. */
  readonly t: DocsT
  /** Optional hover toolbar actions rendered in the top-right floating pill. */
  readonly toolbarExtra?: ReactNode
  /** Persists resized dimensions back onto the owning block. */
  readonly onResize?: (next: { readonly height?: number; readonly widthPct?: number }) => void
}

const PDF_RE = /\.pdf(?:[?#]|$)/i
const OFFICE_RE = /\.(?:docx|xlsx|pptx)(?:[?#]|$)/i
const TEXT_PREVIEW_RE = /\.(?:md|markdown|txt|csv|tsv|json|log|ya?ml|xml|ts|tsx|js|jsx|py|go|rs|css|html)(?:[?#]|$)/i

function isPdfDocument(name: string, mime: string | undefined, url: string): boolean {
  if (mime !== undefined && mime.toLowerCase().includes('pdf')) return true
  if (/^data:application\/pdf/i.test(url)) return true
  return PDF_RE.test(name) || PDF_RE.test(url)
}

function isOfficeDocument(name: string, mime: string | undefined): boolean {
  const m = (mime ?? '').toLowerCase()
  if (
    m.includes('wordprocessingml')
    || m.includes('spreadsheetml')
    || m.includes('presentationml')
    || m.includes('msword')
    || m.includes('ms-excel')
    || m.includes('ms-powerpoint')
  ) {
    return true
  }
  return OFFICE_RE.test(name)
}

function decodeDataUrlText(dataUrl: string): string | null {
  const comma = dataUrl.indexOf(',')
  if (comma < 0) return null
  const header = dataUrl.slice(0, comma)
  const payload = dataUrl.slice(comma + 1)
  try {
    if (header.includes(';base64')) {
      const bin = atob(payload)
      const bytes = Uint8Array.from(bin, ch => ch.charCodeAt(0))
      return new TextDecoder('utf-8', { fatal: false }).decode(bytes)
    }
    return decodeURIComponent(payload)
  } catch (err) {
    void err
    return null
  }
}

function parseCsvPreviewRows(text: string, delimiter: string): readonly (readonly string[])[] {
  return text
    .replaceAll('\r\n', '\n')
    .split('\n')
    .filter(line => line.trim() !== '')
    .slice(0, 80)
    .map(line => line.split(delimiter).map(cell => cell.trim().replace(/^"|"$/g, '')))
}

function buildClientFallbackPreview(name: string, mime: string | undefined, resolvedUrl: string): DocumentAssetPreview | null {
  if (!resolvedUrl.startsWith('data:')) return null
  const lowerName = name.toLowerCase()
  const lowerMime = (mime ?? '').toLowerCase()
  if (!TEXT_PREVIEW_RE.test(lowerName) && !lowerMime.startsWith('text/') && !lowerMime.includes('json') && !lowerMime.includes('csv')) {
    return null
  }
  const text = decodeDataUrlText(resolvedUrl)
  if (text === null) return null
  if (lowerName.endsWith('.csv') || lowerName.endsWith('.tsv') || lowerMime.includes('csv')) {
    const delimiter = lowerName.endsWith('.tsv') ? '\t' : ','
    return { format: 'csv', sheets: [{ name, rows: parseCsvPreviewRows(text, delimiter) }], text }
  }
  if (lowerName.endsWith('.md') || lowerName.endsWith('.markdown') || lowerMime.includes('markdown')) {
    return { format: 'markdown', text }
  }
  if (lowerName.endsWith('.json') || lowerMime.includes('json')) {
    try {
      return { format: 'json', text: JSON.stringify(JSON.parse(text), null, 2) }
    } catch (err) {
      void err
      return { format: 'json', text }
    }
  }
  return { format: 'text', text }
}

/**
 * Render an inline PDF or Office/CSV/Markdown/JSON/text document viewer with floating hover controls,
 * PDF page & zoom bar, and draggable width/height resize handles.
 * @param props - document source URL, display name, controller, translator, and resize handler.
 * @returns interactive embedded document viewer.
 */
export function EmbeddedDocumentViewer(props: EmbeddedDocumentViewerProps): ReactNode {
  const {
    url, resolvedUrl, name, mime, height: propHeight, widthPct: propWidthPct,
    commands, t, toolbarExtra, onResize,
  } = props

  const isPdf = isPdfDocument(name, mime, resolvedUrl || url)
  const isOffice = !isPdf && isOfficeDocument(name, mime)
  const [page, setPage] = useState(1)
  const [totalPages] = useState(1)
  const [zoom, setZoom] = useState(100)
  const [activeSheet, setActiveSheet] = useState(0)
  const [preview, setPreview] = useState<DocumentAssetPreview | null>(() =>
    isPdf ? null : buildClientFallbackPreview(name, mime, resolvedUrl),
  )
  const [loading, setLoading] = useState(false)
  const [liveHeight, setLiveHeight] = useState<number>(propHeight ?? (isPdf ? 460 : 340))
  const [liveWidthPct, setLiveWidthPct] = useState<number>(propWidthPct ?? 100)
  const wrapRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (propHeight !== undefined) setLiveHeight(propHeight)
  }, [propHeight])
  useEffect(() => {
    if (propWidthPct !== undefined) setLiveWidthPct(propWidthPct)
  }, [propWidthPct])

  useEffect(() => {
    if (isPdf) return
    const localFallback = buildClientFallbackPreview(name, mime, resolvedUrl)
    if (localFallback !== null) {
      setPreview(localFallback)
      return
    }
    const isAssetUri = /^(?:orsus|cantilune|dsh):\/\/(?:workspace\/)?doc_asset\//i.test(url)
    if (!isAssetUri || typeof commands?.previewDocAsset !== 'function') return
    let cancelled = false
    setLoading(true)
    void commands.previewDocAsset(url).then((result) => {
      if (!cancelled && result !== null) setPreview(result)
    }).finally(() => {
      if (!cancelled) setLoading(false)
    })
    return () => { cancelled = true }
  }, [commands, isPdf, mime, name, resolvedUrl, url])

  const pdfIframeSrc = useMemo(() => {
    if (!isPdf || resolvedUrl === '') return ''
    if (resolvedUrl.startsWith('data:')) return resolvedUrl
    const base = resolvedUrl.split('#')[0] ?? resolvedUrl
    return `${base}#page=${page}&zoom=${zoom}&toolbar=0`
  }, [isPdf, page, resolvedUrl, zoom])

  const startResizeHeight = (e: React.PointerEvent): void => {
    e.preventDefault()
    e.stopPropagation()
    const startY = e.clientY
    const originH = liveHeight
    let latestH = originH
    const onMove = (ev: PointerEvent): void => {
      latestH = Math.max(220, Math.min(920, Math.round(originH + (ev.clientY - startY))))
      setLiveHeight(latestH)
    }
    const onUp = (): void => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      onResize?.({ height: latestH, widthPct: liveWidthPct })
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
  }

  const startResizeWidth = (e: React.PointerEvent): void => {
    e.preventDefault()
    e.stopPropagation()
    const parentW = wrapRef.current?.parentElement?.getBoundingClientRect().width ?? 720
    if (parentW <= 0) return
    const startX = e.clientX
    const originPct = liveWidthPct
    let latestPct = originPct
    const onMove = (ev: PointerEvent): void => {
      const deltaPct = ((ev.clientX - startX) / parentW) * 100
      latestPct = Math.max(40, Math.min(100, Math.round(originPct + deltaPct)))
      setLiveWidthPct(latestPct)
    }
    const onUp = (): void => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      onResize?.({ height: liveHeight, widthPct: latestPct })
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
  }

  const downloadHref = resolvedUrl || url
  const sheetList = preview?.sheets ?? []
  const currentSheet = sheetList[Math.min(activeSheet, Math.max(0, sheetList.length - 1))]

  return (
    <div
      ref={wrapRef}
      className={css.nbDocViewer}
      data-doc-viewer={isPdf ? 'pdf' : (preview?.format ?? (isOffice ? 'office' : 'file'))}
      style={{ width: `${liveWidthPct}%` }}
    >
      <div className={css.nbHoverToolbar} data-hover-toolbar="">
        {toolbarExtra}
        {downloadHref !== '' && (
          <a
            href={downloadHref}
            download={name}
            className={css.nbHoverToolBtn}
            title={t('block.download')}
            aria-label={t('block.download')}
          >
            <Download size={13} />
          </a>
        )}
        {downloadHref !== '' && !downloadHref.startsWith('data:') && (
          <a
            href={downloadHref}
            target="_blank"
            rel="noreferrer noopener"
            className={css.nbHoverToolBtn}
            title={t('block.embed.openOriginal')}
            aria-label={t('block.embed.openOriginal')}
          >
            <ExternalLink size={13} />
          </a>
        )}
      </div>

      <div className={css.nbDocViewerBody} style={{ height: liveHeight }}>
        {isPdf ? (
          pdfIframeSrc === '' ? (
            <div className={css.nbMediaLoading}><Loader2 size={16} className={css.spin} /><span>{t('loading')}</span></div>
          ) : (
            <>
              <iframe
                src={pdfIframeSrc}
                title={name}
                className={css.nbDocViewerFrame}
                style={{ transform: zoom === 100 ? undefined : `scale(${zoom / 100})`, transformOrigin: 'top center' }}
              />
              <div className={css.nbPdfBar} data-pdf-controls="">
                <button
                  type="button"
                  className={css.nbPdfBarBtn}
                  disabled={page <= 1}
                  aria-label={t('block.viewer.prevPage')}
                  onClick={() => { setPage(p => Math.max(1, p - 1)) }}
                >
                  <ChevronLeft size={13} />
                </button>
                <span className={css.nbPdfBarText}>{t('block.viewer.pageOf', { page, total: totalPages })}</span>
                <button
                  type="button"
                  className={css.nbPdfBarBtn}
                  disabled={page >= totalPages}
                  aria-label={t('block.viewer.nextPage')}
                  onClick={() => { setPage(p => Math.min(totalPages, p + 1)) }}
                >
                  <ChevronRight size={13} />
                </button>
                <span className={css.nbPdfBarSep} aria-hidden="true" />
                <button
                  type="button"
                  className={css.nbPdfBarBtn}
                  aria-label={t('block.viewer.zoomOut')}
                  onClick={() => { setZoom(z => Math.max(50, z - 15)) }}
                >
                  <Minus size={13} />
                </button>
                <span className={css.nbPdfBarText}>{`${zoom}%`}</span>
                <button
                  type="button"
                  className={css.nbPdfBarBtn}
                  aria-label={t('block.viewer.zoomIn')}
                  onClick={() => { setZoom(z => Math.min(200, z + 15)) }}
                >
                  <Plus size={13} />
                </button>
                <button
                  type="button"
                  className={css.nbPdfBarBtn}
                  aria-label={t('block.viewer.fitWidth')}
                  title={t('block.viewer.fitWidth')}
                  onClick={() => { setZoom(100) }}
                >
                  <Maximize2 size={12} />
                </button>
              </div>
            </>
          )
        ) : loading ? (
          <div className={css.nbMediaLoading}><Loader2 size={16} className={css.spin} /><span>{t('loading')}</span></div>
        ) : preview !== null && preview.format !== 'unsupported' ? (
          <div className={css.nbOfficePreview}>
            {(preview.format === 'xlsx' || preview.format === 'csv') && sheetList.length > 0 && currentSheet !== undefined ? (
              <div className={css.nbOfficeSheetWrap}>
                {sheetList.length > 1 && (
                  <div className={css.nbOfficeSheetTabs} role="tablist">
                    {sheetList.map((sheet, idx) => (
                      <button
                        key={`${sheet.name}-${idx}`}
                        type="button"
                        role="tab"
                        aria-selected={idx === activeSheet}
                        className={css.nbModeBtn}
                        data-on={idx === activeSheet || undefined}
                        onClick={() => { setActiveSheet(idx) }}
                      >
                        <FileSpreadsheet size={12} />
                        <span>{sheet.name}</span>
                      </button>
                    ))}
                  </div>
                )}
                <div className={css.nbOfficeTableScroll}>
                  <table className={css.nbOfficeTable}>
                    <tbody>
                      {currentSheet.rows.map((row, ri) => (
                        <tr key={ri}>
                          {row.map((cell, ci) => (ri === 0 ? <th key={ci}>{cell}</th> : <td key={ci}>{cell}</td>))}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            ) : preview.format === 'pptx' && preview.slides !== undefined && preview.slides.length > 0 ? (
              <div className={css.nbOfficeSlides}>
                {preview.slides.map(slide => (
                  <section key={slide.index} className={css.nbOfficeSlideCard}>
                    <div className={css.nbOfficeSlideHead}>
                      <Presentation size={13} />
                      <span>{`#${slide.index}`}</span>
                    </div>
                    {slide.lines.map((line, li) => (
                      <p key={li} className={li === 0 ? css.nbOfficeSlideTitle : css.nbOfficeSlideLine}>{line}</p>
                    ))}
                  </section>
                ))}
              </div>
            ) : preview.format === 'markdown' && preview.text !== undefined ? (
              <div className={css.nbFileDocPreview}>
                <MarkdownText text={preview.text} labels={defaultIntelligentMarkdownLabels} variant="compact" />
              </div>
            ) : preview.text !== undefined && preview.text.trim() !== '' ? (
              <div className={css.nbFileDocPreview}>
                {preview.format === 'json' ? (
                  <pre className={css.nbOfficePre}>{preview.text}</pre>
                ) : (
                  <div className={css.nbOfficeDocText}>
                    {preview.text.split('\n').map((para, pi) => (
                      <p key={pi} className={css.nbOfficePara}>{para}</p>
                    ))}
                  </div>
                )}
              </div>
            ) : (
              <div className={css.nbMediaLoading}><FileText size={15} /><span>{t('block.viewer.emptyPreview')}</span></div>
            )}
            {preview.truncated === true && <div className={css.nbOfficeTruncated}>{t('block.viewer.truncated')}</div>}
          </div>
        ) : (
          <div className={css.nbMediaLoading}>
            <FileText size={16} />
            <span>{t('block.file.embedUnavailable')}</span>
          </div>
        )}
      </div>

      {onResize !== undefined && (
        <>
          <div
            role="separator"
            aria-orientation="horizontal"
            aria-label={t('block.viewer.resizeHeight')}
            className={css.nbResizeHandleH}
            onPointerDown={startResizeHeight}
          />
          <div
            role="separator"
            aria-orientation="vertical"
            aria-label={t('block.viewer.resizeWidth')}
            className={css.nbResizeHandleW}
            onPointerDown={startResizeWidth}
          />
        </>
      )}
    </div>
  )
}
