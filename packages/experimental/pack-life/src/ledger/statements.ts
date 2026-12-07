/**
 * Statement parsers: bank and card CSV, Alipay and WeChat Pay exports, and statement text extracted from a PDF.
 * Only charges become entries; income, refunds, failed payments, and totals count as skipped.
 * @module @moonweaveai/cantilune-experimental-pack-life/ledger/statements
 */

import { parseAmountMinor, parseDate } from '../money.ts'
import { cell, findHeader, readRows, type ColumnSpec } from './table.ts'
import { entryIdOf, makeEntry, type LedgerEntry, type LedgerEntryId, type ParseOptions, type ParseResult } from './types.ts'

const MAX_PROBLEMS = 10
const MERCHANT_CHARS = 80

const STATEMENT_COLUMNS = {
  date: ['date', 'transactiondate', 'posteddate', 'postingdate', 'bookingdate', 'valuedate', '交易日期', '记账日期', '日期'],
  description: ['description', 'merchant', 'payee', 'details', 'memo', 'narrative', 'name', 'transactiondescription', '摘要', '交易摘要', '对方户名', '商户名称', '交易说明'],
  amount: ['amount', 'transactionamount', '金额', '交易金额'],
  debit: ['debit', 'withdrawal', 'withdrawals', 'paidout', '支出', '借方', '支出金额'],
  currency: ['currency', '币种', '交易币种'],
  reference: ['reference', 'referencenumber', 'transactionid', '流水号', '交易流水号', '参考号'],
} as const satisfies ColumnSpec

const PAY_EXPORT_COLUMNS = {
  date: ['交易时间', '付款时间', '交易创建时间'],
  counterparty: ['交易对方'],
  goods: ['商品说明', '商品名称', '商品'],
  direction: ['收/支', '收支'],
  amount: ['金额', '金额元'],
  status: ['交易状态', '当前状态'],
  reference: ['交易订单号', '交易号', '交易单号'],
} as const satisfies ColumnSpec

/** Statuses of a payment that did not settle or was reversed. */
const UNSETTLED = /失败|关闭|退款|撤销|取消|待付款|未支付/u

class Collector {
  readonly entries: LedgerEntry[] = []
  readonly problems: string[] = []
  skipped = 0
  private readonly seen = new Map<LedgerEntryId, number>()

  constructor(private readonly options: ParseOptions) {}

  /** Whether the entry limit is reached. */
  get full(): boolean {
    return this.entries.length >= this.options.maxRows
  }

  problem(text: string): void {
    if (this.problems.length < MAX_PROBLEMS) this.problems.push(text)
  }

  add(entry: Omit<LedgerEntry, 'id'>): void {
    if (this.full) {
      this.skipped += 1
      return
    }
    const base = entryIdOf(entry)
    const occurrence = (this.seen.get(base) ?? 0) + 1
    this.seen.set(base, occurrence)
    this.entries.push(makeEntry(entry, occurrence))
  }

  result(): ParseResult {
    return { entries: this.entries, skipped: this.skipped, problems: this.problems }
  }
}

function clip(text: string): string {
  return text.replaceAll(/\s+/gu, ' ').trim().slice(0, MERCHANT_CHARS)
}

/**
 * Parse a bank or card CSV export. A bank statement lists money leaving an account as negative amounts, a card
 * statement lists purchases as positive amounts; `debit` columns always mean money spent.
 * @param text - CSV text.
 * @param source - `bank-csv` or `card-csv`.
 * @param options - currency, date order, and entry limit.
 * @returns the charges, the skipped row count, and the rows that could not be read.
 */
export function parseStatementCsv(text: string, source: 'bank-csv' | 'card-csv', options: ParseOptions): ParseResult {
  const rows = readRows(text, '')
  const header = findHeader(rows, STATEMENT_COLUMNS, [['date'], ['description'], ['amount', 'debit']])
  const out = new Collector(options)
  if (header === undefined) {
    out.problem('No header row names a date, a description, and an amount column.')
    return out.result()
  }
  const { columns } = header
  for (const [offset, row] of rows.slice(header.index + 1).entries()) {
    const line = header.index + offset + 2
    const date = parseDate(cell(row, columns.date), options.slashDateOrder)
    const code = cell(row, columns.currency).toUpperCase()
    const currency = /^[A-Z]{3}$/u.test(code) ? code : options.currency
    const debit = cell(row, columns.debit)
    const raw = debit === '' ? cell(row, columns.amount) : debit
    // A row without an amount is a note or a summary line, not a charge.
    if (raw === '') { out.skipped += 1; continue }
    const parsed = parseAmountMinor(raw, currency)
    if (date === undefined || parsed === undefined) {
      out.problem(`Row ${String(line)}: the date or the amount cannot be read.`)
      continue
    }
    // A debit column always means money spent; one signed column follows the statement's own convention.
    const spent = debit !== '' ? Math.abs(parsed) : source === 'card-csv' ? parsed : -parsed
    if (spent <= 0) { out.skipped += 1; continue }
    const description = clip(cell(row, columns.description))
    const reference = cell(row, columns.reference)
    out.add({
      kind: 'charge', source, merchant: description, description, date, amountMinor: spent, currency, paid: true,
      ...reference === '' ? {} : { reference },
    })
  }
  return out.result()
}

/**
 * Parse an Alipay or WeChat Pay bill export. Only settled payments out (`支出`) become entries.
 * @param text - the exported CSV, preamble lines included.
 * @param source - `alipay` or `wechat`.
 * @param options - date order and entry limit; amounts are CNY.
 * @returns the charges, the skipped row count, and the rows that could not be read.
 */
export function parsePayExport(text: string, source: 'alipay' | 'wechat', options: ParseOptions): ParseResult {
  const rows = readRows(text, ',')
  const header = findHeader(rows, PAY_EXPORT_COLUMNS, [['date'], ['counterparty'], ['amount'], ['direction']])
  const out = new Collector(options)
  if (header === undefined) {
    out.problem('No header row names the time, counterparty, amount, and income or expense columns.')
    return out.result()
  }
  const { columns } = header
  for (const [offset, row] of rows.slice(header.index + 1).entries()) {
    const date = parseDate(cell(row, columns.date), options.slashDateOrder)
    if (date === undefined) { out.skipped += 1; continue }
    if (cell(row, columns.direction) !== '支出' || UNSETTLED.test(cell(row, columns.status))) { out.skipped += 1; continue }
    const amount = parseAmountMinor(cell(row, columns.amount), 'CNY')
    if (amount === undefined || amount <= 0) {
      out.problem(`Row ${String(header.index + offset + 2)}: the amount cannot be read.`)
      continue
    }
    const merchant = clip(cell(row, columns.counterparty))
    const reference = cell(row, columns.reference)
    out.add({
      kind: 'charge', source, merchant, description: clip(cell(row, columns.goods)) || merchant, date, amountMinor: amount,
      currency: 'CNY', paid: true, ...reference === '' ? {} : { reference },
    })
  }
  return out.result()
}

const AMOUNT = String.raw`\(?-?[$€£¥]?\d[\d,]*\.\d{2}\)?(?:\s?(?:CR|DR))?`
const DATE = String.raw`\d{4}[-/.]\d{1,2}[-/.]\d{1,2}|\d{1,2}[/.]\d{1,2}[/.]\d{4}|\d{4}年\d{1,2}月\d{1,2}日?`
/** One statement line: date, description, amount, and an optional running balance. */
export const STATEMENT_LINE = new RegExp(`^\\s*(${DATE})\\s+(.+?)\\s+(${AMOUNT})(?:\\s+${AMOUNT})?\\s*$`, 'u')

/**
 * Parse statement text extracted from a PDF by a document parser: one transaction per line as date, description,
 * amount, and optionally a balance. Amounts are purchases when positive and credits when negative or marked `CR`.
 * @param text - extracted text; lines that are not transactions are ignored.
 * @param options - currency, date order, and entry limit.
 * @returns the charges, the skipped line count, and the lines that could not be read.
 */
export function parseStatementText(text: string, options: ParseOptions): ParseResult {
  const out = new Collector(options)
  for (const [index, line] of text.split(/\r?\n/u).entries()) {
    const match = STATEMENT_LINE.exec(line)
    if (match === null) continue
    const [, rawDate = '', rawDescription = '', rawAmount = ''] = match
    const date = parseDate(rawDate, options.slashDateOrder)
    const parsed = parseAmountMinor(rawAmount.replaceAll(/\s?(?:CR|DR)$/gu, ''), options.currency)
    if (date === undefined || parsed === undefined) {
      out.problem(`Line ${String(index + 1)}: the date or the amount cannot be read.`)
      continue
    }
    const spent = /CR$/u.test(rawAmount) ? -Math.abs(parsed) : parsed
    if (spent <= 0) { out.skipped += 1; continue }
    const description = clip(rawDescription)
    out.add({ kind: 'charge', source: 'statement-text', merchant: description, description, date, amountMinor: spent, currency: options.currency, paid: true })
  }
  return out.result()
}
