/**
 * Format detection and dispatch of the ledger parsers.
 * @module @moonweaveai/cantilune-experimental-pack-life/ledger/parse
 */

import { assertNever } from '@moonweaveai/cantilune-util-values'
import { PackLifeError } from '../errors.ts'
import { parseReceiptText } from './receipts.ts'
import { parsePayExport, parseStatementCsv, parseStatementText, STATEMENT_LINE } from './statements.ts'
import type { ImportFormat, ParseOptions, ParseResult } from './types.ts'

/** Statement lines needed before text counts as a statement. */
const STATEMENT_LINES_TO_DETECT = 3

/**
 * Pick the format of a text.
 * @param text - the document text.
 * @returns the format, or `undefined` when the text matches none. A plain CSV is never detected, because bank and card
 *   exports differ in the sign of a charge; name `bank-csv` or `card-csv`.
 */
export function detectFormat(text: string): Exclude<ImportFormat, 'auto' | 'bank-csv' | 'card-csv'> | undefined {
  if (text.includes('微信支付账单') || (text.includes('交易单号') && text.includes('当前状态'))) return 'wechat'
  if (text.includes('支付宝') || (text.includes('交易订单号') && text.includes('收/支'))) return 'alipay'
  if (/^\s*(?:from|subject)\s*:/imu.test(text) || /^\s*(?:merchant|vendor|商户|商家)\s*[:：]/imu.test(text)) {
    return /invoice|发票|amount due/iu.test(text) ? 'invoice' : 'receipt'
  }
  const lines = text.split(/\r?\n/u).filter(line => STATEMENT_LINE.test(line))
  return lines.length >= STATEMENT_LINES_TO_DETECT ? 'statement-text' : undefined
}

/**
 * Parse a document in a named or detected format.
 * @param text - the document text.
 * @param format - requested format.
 * @param options - currency, date order, and entry limit.
 * @returns the parse result and the format that read it.
 * @throws PackLifeError `LEDGER_UNSUPPORTED_FORMAT` when `auto` finds no format.
 */
export function parseDocument(text: string, format: ImportFormat, options: ParseOptions): ParseResult & { readonly format: Exclude<ImportFormat, 'auto'> } {
  const resolved = format === 'auto' ? detectFormat(text) : format
  if (resolved === undefined) {
    throw new PackLifeError(
      'The text matches no supported format. Name one of bank-csv, card-csv, alipay, wechat, statement-text, receipt, or invoice.',
      'LEDGER_UNSUPPORTED_FORMAT',
    )
  }
  switch (resolved) {
    case 'bank-csv':
    case 'card-csv': return { ...parseStatementCsv(text, resolved, options), format: resolved }
    case 'alipay':
    case 'wechat': return { ...parsePayExport(text, resolved, options), format: resolved }
    case 'statement-text': return { ...parseStatementText(text, options), format: resolved }
    case 'receipt': return { ...parseReceiptText(text, 'email-receipt', options), format: resolved }
    case 'invoice': return { ...parseReceiptText(text, 'email-invoice', options), format: resolved }
    /* v8 ignore next -- closed ImportFormat union. */
    default: return assertNever(resolved, 'ImportFormat')
  }
}
