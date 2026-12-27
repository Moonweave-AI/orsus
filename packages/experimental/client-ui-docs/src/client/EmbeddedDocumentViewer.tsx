/**
 * Inline document viewer for uploaded or linked PDFs, Office files (.docx, .xlsx, .pptx),
 * CSV/TSV tables, Markdown, JSON, and plain text. Renders a floating top-right hover toolbar,
 * floating bottom PDF page/zoom bar, and drag-to-resize width & height handles.
 * @module @moonweaveai/orsus-experimental-client-ui-docs/EmbeddedDocumentViewer
 */

import { useEffect, useRef, useState, type ReactNode } from 'react'
import Papa from 'papaparse'
import {
  Download, ExternalLink, FileSpreadsheet, FileText, Loader2, Presentation,
} from 'lucide-react'
import { Button, MarkdownText, defaultIntelligentMarkdownLabels } from '@moonweaveai/orsus-client-ui-primitives'
import { parseEntityUri } from '@moonweaveai/orsus-entity-ref/types'
import type { DocsController } from './controller.ts'
import type { DocsT } from './locales.ts'
import type { DocumentAssetPreview } from './types.ts'
import { normalizeEmbedUrl } from './embed-providers.ts'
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
  return Papa.parse<string[]>(text, { delimiter, preview: 80, skipEmptyLines: 'greedy' }).data
    .map(cells => cells.map(cell => cell.trim()))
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
    const isAssetUri = parseEntityUri(url)?.kind === 'doc_asset'
    if (!isAssetUri || typeof commands?.previewDocAsset !== 'function') {
      setPreview(null)
      return
    }
    let cancelled = false
    setPreview(null)
    setLoading(true)
    void commands.previewDocAsset(url).then((result) => {
      if (!cancelled) setPreview(result)
    }).finally(() => {
      if (!cancelled) setLoading(false)
    })
    return () => { cancelled = true }
  }, [commands, isPdf, mime, name, resolvedUrl, url])

  // A web address is framed only where an embed of it would be.
  const pdfIframeSrc = isPdf && (!/^https?:/iu.test(resolvedUrl) || normalizeEmbedUrl(resolvedUrl) !== null) ? resolvedUrl : ''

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
            <Download size={14} />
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
            <ExternalLink size={14} />
          </a>
        )}
      </div>

      <div className={css.nbDocViewerBody} style={{ height: liveHeight }}>
        {isPdf ? (
          pdfIframeSrc === '' ? (
            <div className={css.nbMediaLoading}><Loader2 size={16} className={css.spin} /><span>{t('loading')}</span></div>
          ) : (
            <iframe
              src={pdfIframeSrc}
              title={name}
              className={css.nbDocViewerFrame}
            />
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
                      <Button variant="ghost" size="xs"
                        key={`${sheet.name}-${idx}`}
                        role="tab"
                        aria-selected={idx === activeSheet}
                        className={css.nbModeBtn}
                        data-on={idx === activeSheet || undefined}
                        onClick={() => { setActiveSheet(idx) }}
                      >
                        <FileSpreadsheet size={12} />
                        <span>{sheet.name}</span>
                      </Button>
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
                      <Presentation size={14} />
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
              <div className={css.nbMediaLoading}><FileText size={16} /><span>{t('block.viewer.emptyPreview')}</span></div>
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
