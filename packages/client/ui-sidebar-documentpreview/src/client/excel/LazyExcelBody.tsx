/** Load the spreadsheet renderer only when a supported workbook is opened. */
import { lazy, Suspense, type ReactNode } from 'react'
import type { FactoryComponentPropsOf, PropsLocale } from '@moonweaveai/cantilune-client-ui-slots'
import type { DocumentPreviewProps } from '../document/contract.ts'
import { excelFormat, type ExcelFormat } from './format.ts'
import type { ExcelLimits } from './model.ts'
import { hostFileOf } from '../rpc.ts'
import { LoadingIndicator } from '../LoadingIndicator.tsx'

/** Document input plus parser limits and localized copy. */
export type ExcelBodyProps = DocumentPreviewProps & PropsLocale<'sidebarExcel'> & { readonly limits: ExcelLimits }

/** Lazily loaded renderer input with the parser choice. */
export type LoadedExcelBodyProps = Pick<ExcelBodyProps, 'content' | 'limits' | 't'> & { readonly format: ExcelFormat; readonly loading: ReactNode }

const LoadedExcelBody = lazy(async () => ({ default: (await import('./excel.tsx')).ExcelBody }))

/**
 * Load the browser spreadsheet renderer for every registered format.
 * @param props - Complete file bytes and standard document seats.
 * @returns Localized loading state or Excel preview.
 */
export function LazyExcelBody(props: ExcelBodyProps): ReactNode {
  const format = excelFormat(hostFileOf(props.resourceAddress).path)
  const loading = <LoadingIndicator label={props.t('loading')} />
  return <Suspense fallback={loading}>
    <LoadedExcelBody {...props} format={format} loading={loading} />
  </Suspense>
}

/**
 * Present authorized workbook bytes using the same parser and limits as file previews.
 * @param props - borrowed bytes, source format, and registered locale and limits.
 * @returns the lazily loaded workbook surface.
 */
export function SpreadsheetContent({ data, format, limits, t }: FactoryComponentPropsOf<'document.spreadsheet'>): ReactNode {
  const loading = <LoadingIndicator label={t('loading')} />
  return <Suspense fallback={loading}>
    <LoadedExcelBody content={{ kind: 'bytes', data }} format={format} limits={limits} t={t} loading={loading} />
  </Suspense>
}
