/** PDF page presentation; binary content and tab information come from the document owner. */
import { useCallback, useEffect, useRef, useState, type ComponentType, type CSSProperties, type ReactNode } from 'react'
import { EmptyState, ErrorState, Button, windowOf } from '@moonweaveai/orsus-client-ui-primitives'
import type { PropsLocale, PropsStore } from '@moonweaveai/orsus-client-ui-slots'
import type { TabId } from '@moonweaveai/orsus-client-ui-dockkit'
import type { DocumentPreviewProps } from '../document/contract.ts'
import type { PdfStore, PdfView } from './store.ts'
import { renderPdfPage, type PdfDocument } from './document.ts'
import { openPdf } from './runtime.ts'
import { PdfWorkerFailure } from './errors.ts'
import { pdfTextRenderer } from './text.ts'
import type { ZoomViewportProps } from '../zoom/ZoomViewport.tsx'
import type { ZoomLabels, ZoomPreference } from '../zoom/types.ts'
import type {} from './locales.ts'
import css from './PdfBody.module.css'

/** A record's viewing preferences survive body unmounts and leave with the tab. */
export interface PdfBodyInjected {
  /**
   * Retain viewing preferences until the tab record ends.
   * @param tabId - owning tab.
   * @param signal - tab-record lifetime, not body visibility.
   */
  readonly retainTab: (tabId: TabId, signal: AbortSignal) => void
  /** Main-bundle viewport reused by the lazy PDF body. */
  readonly ZoomViewport: ComponentType<ZoomViewportProps>
  /** Main-bundle class implementing fit-width and fixed-size surfaces. */
  readonly zoomSurfaceClass: string
}

/** Standard document props plus the PDF entry's locale, viewing store, and lifetime callback. */
export type PdfBodyProps = DocumentPreviewProps & PropsLocale<'sidebarPdf'> & PropsStore<PdfStore> & PdfBodyInjected

type LoadState =
  | { readonly kind: 'loaded'; readonly data: Uint8Array<ArrayBuffer>; readonly document: PdfDocument }
  | { readonly kind: 'failed'; readonly data: Uint8Array<ArrayBuffer>; readonly error: unknown }

const DEFAULT_PDF_VIEW: PdfView = { page: 1 }
const FIT_WIDTH: ZoomPreference = { kind: 'fit-width' }
/**
 * Present a PDF with tab-local viewing preferences and component-owned rendering resources.
 * @param props - complete bytes, framework-owned tab/store/locale seats, and main-bundle loading content.
 * @returns the PDF reader.
 */
export function PdfBody(props: PdfBodyProps & { readonly loading: ReactNode }): ReactNode {
  const { tab } = props.useTabInfo()
  const view = props.useStore(state => state.byTab[tab.id] ?? DEFAULT_PDF_VIEW)
  const data = props.content.kind === 'bytes' ? props.content.data : undefined
  const { retainTab, actions } = props
  const pageVisible = useCallback((page: number): void => {
    actions.page(tab.id, page)
  }, [actions, tab.id])
  const setPreference = useCallback((value: ZoomPreference): void => {
    actions.zoom(tab.id, value)
  }, [actions, tab.id])
  useEffect(() => { retainTab(tab.id, tab.signal) }, [retainTab, tab.id, tab.signal])
  return <PdfContent {...props} data={data} signal={tab.signal} view={view}
    pageVisible={pageVisible} setPreference={setPreference} />
}

/** Presentation options independent of a sidebar tab's lifetime. */
export type PdfContentProps = PropsLocale<'sidebarPdf'> & Omit<PdfBodyInjected, 'retainTab'> & {
  readonly data: Uint8Array<ArrayBuffer> | undefined
  readonly signal: AbortSignal
  readonly view: PdfView
  readonly pageVisible: (page: number) => void
  readonly setPreference: (value: ZoomPreference) => void
  readonly scrollportRef: DocumentPreviewProps['scrollportRef']
  readonly loading: ReactNode
  /** Render one page at a time when the caller owns an inline preview header. */
  readonly paginated?: boolean
  /** Limits supplied by a caller-owned zoom toolbar. */
  readonly zoomLimits?: ZoomViewportProps['zoomLimits']
}

/**
 * Render authorized PDF bytes with caller-owned view preferences.
 * @param props - content, lifetime, view controls and localized loading.
 * @returns The PDF reader.
 */
export function PdfContent({ data, signal: ownerSignal, view, pageVisible, setPreference,
  scrollportRef, loading, t, ZoomViewport, zoomSurfaceClass, paginated = false, zoomLimits }: PdfContentProps): ReactNode {
  const [load, setLoad] = useState<LoadState>()
  const [attempt, setAttempt] = useState(0)
  const [pageWidth, setPageWidth] = useState<number>()
  const [renderZoom, setRenderZoom] = useState(1)
  const preference = view.zoom ?? FIT_WIDTH
  const labels: ZoomLabels = {
    controls: t('zoomControls'), menu: t('zoomMenu'), out: t('zoomOut'), into: t('zoomIn'),
    fitWidth: t('zoomFitWidth'), value: percent => t('zoomValue', { percent }),
  }
  useEffect(() => {
    if (data === undefined || ownerSignal.aborted) return
    const lifetime = new AbortController()
    const signal = AbortSignal.any([lifetime.signal, ownerSignal])
    setLoad(undefined)
    const session = openPdf(data, signal, (error) => {
      if (!signal.aborted) setLoad({ kind: 'failed', data, error })
    })
    void session.document.then(
      (document) => { if (!signal.aborted) setLoad({ kind: 'loaded', data, document }) },
      (error: unknown) => { if (!signal.aborted) setLoad({ kind: 'failed', data, error }) },
    )
    return () => {
      lifetime.abort()
      void session.dispose()
    }
  }, [data, ownerSignal, attempt])
  if (data === undefined) {
    return <div role="alert">
      <EmptyState compact centered illustration="docs" title={t('failedTitle')} body={t('unsupported')} />
    </div>
  }
  if (load?.data !== data) return loading
  if (load.kind === 'failed') {
    return <ErrorState compact centered illustration="docs" title={t('failedTitle')} desc={failureText(load.error, t)}
      retryLabel={t('retry')} onRetry={() => { setAttempt(value => value + 1) }} />
  }
  const pageCount = load.document.numPages
  const selectedPage = Math.min(view.page, pageCount)
  const pageNumbers = paginated ? [selectedPage] : Array.from({ length: pageCount }, (_, index) => index + 1)
  const pages = <section className={css.body} data-pdf-preview data-paginated={paginated || undefined}>
    {pageNumbers.map(page => (
      <PdfPage key={page} document={load.document} page={page}
        requested={paginated || page === 1 || view.page === page} onVisible={paginated ? ignoreVisiblePage : pageVisible}
        signal={ownerSignal}
        onWidth={page === 1 || paginated ? setPageWidth : undefined} zoom={renderZoom} zoomSurfaceClass={zoomSurfaceClass} t={t} />
    ))}
  </section>
  const viewport = <ZoomViewport key={paginated ? selectedPage : undefined} preference={preference}
    intrinsicWidth={paginated ? undefined : pageWidth} horizontalInset={24} labels={labels}
    signal={ownerSignal} scrollportRef={scrollportRef} zoomLimits={zoomLimits} onPreference={setPreference} onRenderZoom={setRenderZoom}>
    {pages}
  </ZoomViewport>
  if (!paginated) return viewport
  return <div className={css.paginated}>
    {viewport}
    {pageCount > 1 && <div className={css.pagination}>
      <Button size="sm" disabled={selectedPage <= 1} onClick={() => { pageVisible(selectedPage - 1) }}>{t('previousPage')}</Button>
      <output>{t('pageCount', { page: selectedPage, total: pageCount })}</output>
      <Button size="sm" disabled={selectedPage >= pageCount} onClick={() => { pageVisible(selectedPage + 1) }}>{t('nextPage')}</Button>
    </div>}
  </div>
}

function ignoreVisiblePage(): void {
  // The paginated preview changes page only through its navigation controls.
}

function PdfPage({ document, page, requested: initiallyRequested, onVisible, signal, onWidth, zoom, zoomSurfaceClass, t }: {
  readonly document: PdfDocument
  readonly page: number
  readonly requested: boolean
  readonly onVisible: (page: number) => void
  readonly signal: AbortSignal
  readonly onWidth: ((width: number) => void) | undefined
  readonly zoom: number
  readonly zoomSurfaceClass: string
} & PropsLocale<'sidebarPdf'>): ReactNode {
  const host = useRef<HTMLDivElement>(null)
  const canvas = useRef<HTMLCanvasElement>(null)
  const text = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState<number>()
  const [requested, setRequested] = useState(initiallyRequested)
  const [visible, setVisible] = useState(initiallyRequested)
  const renderedZoom = useRef<number>()
  const pendingRender = useRef(Promise.resolve())
  const textTask = useRef<ReturnType<ReturnType<typeof pdfTextRenderer>>>()
  const [state, setState] = useState<'loading' | 'ready'>('loading')
  const [failure, setFailure] = useState<{ readonly error: unknown }>()
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    // A zoomed canvas can remain visible after its narrower page wrapper has
    // scrolled out horizontally. Observe the displayed page once it is ready.
    const node = state === 'ready' ? canvas.current as HTMLCanvasElement : host.current as HTMLDivElement
    if (typeof IntersectionObserver === 'undefined') {
      setRequested(true)
      setVisible(true)
      return
    }
    let disposed = false
    const observer = new IntersectionObserver((entries) => {
      if (disposed) return
      const intersects = entries.some(entry => entry.isIntersecting)
      setVisible(intersects)
      if (!intersects) return
      setRequested(true)
      onVisible(page)
    }, { rootMargin: '100% 0px' })
    observer.observe(node)
    return () => {
      disposed = true
      observer.disconnect()
    }
  }, [page, onVisible, state])
  useEffect(() => () => { textTask.current?.cancel() }, [])
  useEffect(() => {
    if (!requested) return
    setFailure(undefined)
    if (renderedZoom.current !== undefined && (!visible || renderedZoom.current === zoom)) return
    const node = canvas.current as HTMLCanvasElement
    const lifetime = new AbortController()
    const renderSignal = AbortSignal.any([lifetime.signal, signal])
    let newText: typeof textTask.current
    // PDF.js shares a page proxy across renders; its cancelled task must finish
    // cleanup before another render starts. The displayed bitmap stays intact.
    pendingRender.current = pendingRender.current.then(async () => {
      renderSignal.throwIfAborted()
      const buffer = node.ownerDocument.createElement('canvas')
      try {
        const size = await renderPdfPage(document, page, buffer, renderSignal,
          windowOf(node).devicePixelRatio * zoom,
          textTask.current === undefined ? (pdfPage, viewport) => {
            newText = pdfTextRenderer(text.current as HTMLDivElement)(pdfPage, viewport)
            return newText
          } : undefined)
        renderSignal.throwIfAborted()
        const context = node.getContext('2d')
        if (context === null) throw new Error('PDF canvas has no 2D context')
        node.width = buffer.width
        node.height = buffer.height
        node.style.setProperty('--pdf-page-width', `${size.width}px`)
        node.style.setProperty('--pdf-page-height', `${size.height}px`)
        context.drawImage(buffer, 0, 0)
        textTask.current ??= newText
        newText = undefined
        renderedZoom.current = zoom
        setWidth(size.width)
        onWidth?.(size.width)
        setState('ready')
      } finally {
        buffer.width = buffer.height = 0
        newText?.cancel()
      }
    }).catch((error: unknown) => { if (!renderSignal.aborted) setFailure({ error }) })
    return () => { lifetime.abort(); newText?.cancel() }
  }, [document, page, requested, visible, zoom, signal, attempt, onWidth])
  return <div ref={host} className={css.page} data-pdf-page={page}>
    {failure === undefined && state !== 'ready' && (requested
      ? <div className={css.placeholder} role="status" aria-label={t('rendering')} />
      : <div className={css.placeholder} />)}
    {failure !== undefined && <div className={css.status} role="alert">
      <span>{failureText(failure.error, t)}</span>
      <Button size="sm" onClick={() => { setAttempt(value => value + 1) }}>{t('retry')}</Button>
    </div>}
    <div className={`${css.surface} ${zoomSurfaceClass}`} data-document-zoom-surface
      style={{ '--document-zoom-width': `${width ?? 0}px` } as CSSProperties}
      hidden={state !== 'ready'}>
      <canvas ref={canvas} className={css.canvas} role="img" aria-label={t('pageImage', { page })} />
      <div ref={text} className={css.text} data-pdf-text />
    </div>
  </div>
}

function failureText(error: unknown, t: PropsLocale<'sidebarPdf'>['t']): string {
  if (error instanceof PdfWorkerFailure) return t('workerFailed')
  if (error instanceof Error && error.name === 'PasswordException') return t('password')
  return t('failed', { message: error instanceof Error ? error.message : String(error) })
}
