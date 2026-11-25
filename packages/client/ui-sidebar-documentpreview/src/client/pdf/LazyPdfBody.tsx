/** Load the PDF renderer only after a PDF body is mounted. */
import { lazy, Suspense, type ReactNode } from 'react'
import { LoadingIndicator } from '../LoadingIndicator.tsx'
import type { PdfBodyProps, PdfContentProps } from './pdf.tsx'

const loadPdf = () => import('./pdf.tsx')
const LoadedPdfBody = lazy(async () => ({ default: (await loadPdf()).PdfBody }))
const LoadedPdfContent = lazy(async () => ({ default: (await loadPdf()).PdfContent }))

/**
 * Suspend while the package-local PDF chunk arrives.
 * @param props - PDF body props supplied by the document slot.
 * @returns the deferred PDF renderer.
 */
export function LazyPdfBody(props: PdfBodyProps): ReactNode {
  const loading = <LoadingIndicator label={props.t('loading')} />
  return <Suspense fallback={loading}>
    <LoadedPdfBody {...props} loading={loading} />
  </Suspense>
}

/**
 * Load the shared PDF reader for an authorized byte source.
 * @param props - Loaded PDF and the caller's viewer lifetime.
 * @returns Deferred PDF content.
 */
export function LazyPdfContent(props: PdfContentProps): ReactNode {
  return <Suspense fallback={props.loading}><LoadedPdfContent {...props} /></Suspense>
}
