/**
 * Receipt and invoice text parser for email bodies and extracted document text. It reads labeled lines in English and
 * Chinese and produces one entry; merchant, date, and total are required.
 * @module @moonweaveai/cantilune-experimental-pack-life/ledger/receipts
 */

import { parseAmountMinor, parseDate } from '../money.ts'
import { makeEntry, type LedgerEntry, type ParseOptions, type ParseResult, type Recurrence } from './types.ts'

const SEP = String.raw`\s*[:：#]?\s*`
const MERCHANT = new RegExp(`^\\s*(?:merchant|vendor|seller|sold by|商户|商家|销售方)${SEP}(.+)$`, 'imu')
const FROM = /^\s*from\s*:\s*(.+)$/imu
const TOTAL_LABELS = [
  'grand total', 'amount due', 'total due', 'amount paid', 'total paid', '应付金额', '实付金额', '总计', '合计', 'total', 'amount', '金额',
] as const
const DATE_LABELS = /^\s*(?:invoice date|order date|date paid|paid on|date|开票日期|下单时间|日期)\s*[:：]\s*(.+)$/imu
const DUE_LABELS = /^\s*(?:due date|payment due|due by|pay by|到期日|付款截止(?:日期)?)\s*[:：]\s*(.+)$/imu
const TRIAL_LABELS = new RegExp(
  String.raw`(?:free trial ends?|trial ends?|trial period ends?|trial until|试用(?:期)?(?:结束|到期|截止))`
  + String.raw`\s*(?:on|at)?\s*[:：]?\s*([0-9年月日./-]{8,12})`, 'imu',
)
const REFERENCE = new RegExp(
  String.raw`(?:invoice\s*(?:number|no\.?|#)|order\s*(?:number|no\.?|#|id)|receipt\s*(?:number|no\.?|#)|reference|发票号码|订单号)`
  + String.raw`\s*[:：#]?\s*([a-z0-9-]{3,40})`, 'imu',
)
const PAID_IN_FULL = /paid in full|payment received|thank you for your payment|已支付|已付款/iu
const CYCLES: readonly (readonly [RegExp, Recurrence])[] = [
  [/\b(?:per|a|each|every)\s*week|weekly|每周|按周/iu, 'weekly'],
  [/\b(?:per|a|each|every)\s*quarter|quarterly|每季度|按季/iu, 'quarterly'],
  [/\b(?:per|a|each|every)\s*year|yearly|annual(?:ly)?|每年|按年/iu, 'yearly'],
  [/\b(?:per|a|each|every)\s*month|monthly|每月|按月/iu, 'monthly'],
]
const SYMBOL_CURRENCY: Readonly<Record<string, string>> = { $: 'USD', '€': 'EUR', '£': 'GBP', '￥': 'CNY' }
const MERCHANT_CHARS = 80

function currencyOf(amountText: string, whole: string, fallback: string): string {
  const code = /\b([A-Z]{3})\b/u.exec(amountText.toUpperCase())?.[1]
  if (code !== undefined && code !== 'CR' && code !== 'DR') return code === 'RMB' ? 'CNY' : code
  if (/元/u.test(amountText)) return 'CNY'
  for (const [symbol, currency] of Object.entries(SYMBOL_CURRENCY)) if (amountText.includes(symbol)) return currency
  if (amountText.includes('¥')) return /\p{Script=Han}/u.test(whole) ? 'CNY' : 'JPY'
  return fallback
}

function merchantOf(text: string): string | undefined {
  const labeled = MERCHANT.exec(text)?.[1]
  if (labeled !== undefined) return labeled
  const from = FROM.exec(text)?.[1]
  if (from === undefined) return undefined
  const name = /^"?([^"<]+?)"?\s*(?:<[^>]*>)?$/u.exec(from.trim())?.[1]
  const domain = /@([\w.-]+)/u.exec(from)?.[1]
  return name !== undefined && name.trim() !== '' && !name.includes('@') ? name : domain
}

function totalOf(text: string): string | undefined {
  for (const label of TOTAL_LABELS) {
    const line = new RegExp(`^\\s*${label}${SEP}(.*\\d.*)$`, 'imu').exec(text)?.[1]
    if (line !== undefined) return line
  }
  return undefined
}

/**
 * Parse one receipt or invoice.
 * @param text - email body or extracted document text, with its headers when it has them.
 * @param source - `email-receipt` (paid) or `email-invoice` (open unless the text says it is paid).
 * @param options - fallback currency and date order.
 * @returns one entry, or none and a problem naming the missing field.
 */
export function parseReceiptText(text: string, source: 'email-receipt' | 'email-invoice', options: ParseOptions): ParseResult {
  const merchant = merchantOf(text)?.replaceAll(/\s+/gu, ' ').trim().slice(0, MERCHANT_CHARS)
  const totalText = totalOf(text)
  const currency = totalText === undefined ? options.currency : currencyOf(totalText, text, options.currency)
  const amount = totalText === undefined ? undefined : parseAmountMinor(totalText, currency)
  const dateText = DATE_LABELS.exec(text)?.[1]
  const date = dateText === undefined ? undefined : parseDate(dateText, options.slashDateOrder)
  const missing = [
    merchant === undefined || merchant === '' ? 'merchant' : undefined,
    amount === undefined ? 'total' : undefined,
    date === undefined ? 'date' : undefined,
  ].filter(name => name !== undefined)
  if (missing.length > 0 || merchant === undefined || amount === undefined || date === undefined) {
    return { entries: [], skipped: 0, problems: [`The text names no ${missing.join(', ')}.`] }
  }
  const dueText = DUE_LABELS.exec(text)?.[1]
  const dueDate = dueText === undefined ? undefined : parseDate(dueText, options.slashDateOrder)
  const trialText = TRIAL_LABELS.exec(text)?.[1]
  const trialEnds = trialText === undefined ? undefined : parseDate(trialText, options.slashDateOrder)
  const recurrence = CYCLES.find(([pattern]) => pattern.test(text))?.[1]
  const reference = REFERENCE.exec(text)?.[1]
  const paid = source === 'email-receipt' || PAID_IN_FULL.test(text)
  const entry: Omit<LedgerEntry, 'id'> = {
    kind: source === 'email-receipt' ? 'receipt' : 'invoice', source, merchant, description: reference === undefined ? merchant : `${merchant} ${reference}`,
    date, amountMinor: amount, currency, paid,
    ...dueDate === undefined ? {} : { dueDate },
    ...trialEnds === undefined ? {} : { trialEnds },
    ...recurrence === undefined ? {} : { recurrence },
    ...reference === undefined ? {} : { reference },
  }
  return { entries: [makeEntry(entry)], skipped: 0, problems: [] }
}
